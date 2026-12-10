/**
 * Packet ghl-ecom-2 — sibling Inngest listener on Path B `woo.order.validated`.
 *
 * Separate from `process-woocommerce-order` so a GHL API failure retries cleanly
 * and never rolls back the paid Woo Katana/QBO legs.
 *
 * Gate: GHL_ECOM_SYNC_MODE=log|live (fail-closed to log).
 *
 * Wave 3B (Packet 2.3): pipeline isolation is a HARD assert, not a soft `wrong_pipeline` no-op.
 * In live mode the run aborts (NonRetriableError -> global DLQ) when GHL_ECOM_PIPELINE_ID is
 * unset, equals the factory pipeline, or the upserted opportunity is not in the ecom pipeline,
 * so a web order can never overwrite a Path A showroom opportunity.
 */

import { NonRetriableError } from "inngest";
import { inngest } from "@/inngest/client";
import { upsertWooPaidOrderToGhl } from "@/server/ghl/ecom-order-upsert";
import { asGhlRecord, ghlGet, type GhlResult } from "@/server/ghl/private-api";
import { getGhlEcomSyncMode, type GhlEcomSyncMode } from "@/server/pipeline/ghl-ecom-sync-mode";
import { IDEMPOTENCY_BY_EVENT_ID } from "@/server/sre/idempotency";
import { WOO_ORDER_EVENT } from "@/server/woocommerce/ingress";
import {
  parseWooOrderWebhook,
  type WooOrderWebhook,
} from "@/server/woocommerce/ingress.schema";

export const WOO_GHL_ECOM_UPSERT_FN_ID = "woo-ghl-ecom-upsert";

export type WooGhlEcomUpsertStep = {
  run: <T>(id: string, fn: () => Promise<T>) => Promise<T>;
};

/**
 * Hard pipeline-isolation invariant. Log mode makes no GHL writes and is never blocked.
 * `opportunityPipelineId` is checked only when supplied (post-upsert verification).
 */
export function assertGhlEcomPipelineIsolation(input: {
  mode: GhlEcomSyncMode;
  env?: Record<string, string | undefined>;
  opportunityId?: string | null;
  opportunityPipelineId?: string | null;
}): void {
  if (input.mode !== "live") return;
  const env = input.env ?? process.env;
  const ecom = env.GHL_ECOM_PIPELINE_ID?.trim() ?? "";
  const factory = env.GHL_FACTORY_PIPELINE_ID?.trim() ?? "";
  if (!ecom) {
    throw new NonRetriableError("wrong_pipeline: GHL_ECOM_PIPELINE_ID is not configured; refusing GHL ecom writes.");
  }
  if (factory && factory === ecom) {
    throw new NonRetriableError(
      "wrong_pipeline: GHL_ECOM_PIPELINE_ID equals GHL_FACTORY_PIPELINE_ID; a web order could clobber a showroom opportunity.",
    );
  }
  if (input.opportunityPipelineId !== undefined) {
    const actual = input.opportunityPipelineId?.trim() ?? "";
    if (actual !== ecom) {
      throw new NonRetriableError(
        `wrong_pipeline: GHL opportunity ${input.opportunityId ?? "?"} is in pipeline "${actual || "unknown"}", not GHL_ECOM_PIPELINE_ID.`,
      );
    }
  }
}

export async function runWooGhlEcomUpsert(input: {
  event: { data: unknown };
  step: WooGhlEcomUpsertStep;
  deps?: {
    getGhl?: (path: string) => Promise<GhlResult>;
    upsert?: typeof upsertWooPaidOrderToGhl;
    env?: Record<string, string | undefined>;
  };
}): Promise<Record<string, unknown>> {
  const parsed = parseWooOrderWebhook(input.event.data);
  if (!parsed.ok) {
    throw new NonRetriableError(
      `Woo GHL ecom upsert: invalid order payload (${parsed.issues
        .slice(0, 3)
        .map((i) => i.message)
        .join("; ")})`,
    );
  }
  const order: WooOrderWebhook = parsed.data;
  const env = input.deps?.env ?? process.env;
  const getGhl = input.deps?.getGhl ?? ghlGet;
  const upsert = input.deps?.upsert ?? upsertWooPaidOrderToGhl;

  const mode = await input.step.run("read-ghl-ecom-sync-mode", () =>
    Promise.resolve(getGhlEcomSyncMode()),
  );

  await input.step.run("assert-ghl-ecom-pipeline-isolation", async () => {
    assertGhlEcomPipelineIsolation({ mode, env });
    return { ok: true };
  });

  const result = await input.step.run("upsert-ghl-ecom", () =>
    upsert(order, {
      getMode: () => mode,
      env,
    }),
  );

  if (mode === "live" && result.ghlOpportunityId) {
    const opportunityId = result.ghlOpportunityId;
    await input.step.run("verify-ghl-ecom-pipeline", async () => {
      const loaded = await getGhl(`/opportunities/${encodeURIComponent(opportunityId)}`);
      if (!loaded.ok) throw new Error(loaded.error);
      const root = asGhlRecord(loaded.body);
      const opp = asGhlRecord(root?.opportunity) ?? root;
      const pipelineId = typeof opp?.pipelineId === "string" ? opp.pipelineId : null;
      assertGhlEcomPipelineIsolation({ mode, env, opportunityId, opportunityPipelineId: pipelineId });
      return { pipelineId };
    });
  }

  // PR #13.1 Day-1 stamps surfaced on the run (the mirror + E-Commerce opp already carry them).
  const attribution = result.payload?.attribution;
  const assist = result.payload?.omnichannelAssist;
  return {
    functionId: WOO_GHL_ECOM_UPSERT_FN_ID,
    ...result,
    attributionSummary: attribution?.summary ?? null,
    couponCodes: attribution?.coupons ?? [],
    omnichannelShowroomAssisted: assist?.assisted === true,
    assistedByRepId: assist?.assisted ? assist.repId : null,
  };
}

export const wooGhlEcomUpsert = inngest.createFunction(
  {
    id: WOO_GHL_ECOM_UPSERT_FN_ID,
    name: "Woo → GHL E-Commerce Contact/Opportunity Upsert",
    triggers: [{ event: WOO_ORDER_EVENT }],
    idempotency: IDEMPOTENCY_BY_EVENT_ID,
    priority: { run: "100" },
    concurrency: [{ limit: 1, key: "event.data.id" }],
    throttle: { limit: 20, period: "10s" },
    retries: 4,
    // No onFailure alert: global DLQ is the single alert authority.
  },
  async ({ event, step }) =>
    runWooGhlEcomUpsert({ event, step: step as unknown as WooGhlEcomUpsertStep }),
);

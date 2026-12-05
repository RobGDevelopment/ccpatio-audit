/**
 * Packet ghl-ecom-3 — GoHighLevel E-Commerce stage push worker.
 *
 * Parallel to `ghl-factory-stage-push.ts`, but reads `ecommerce_order_mirrors`
 * exclusively (never Path A intake tables).
 *
 * Invariants:
 *  - Target stage validated against the live mirror row (monotonic).
 *  - `GHL_ECOM_SYNC_MODE !== "live"` skips mutating GHL calls (hub mirror still updates).
 *  - GHL transport errors retry via Inngest; never roll back Woo / QBO.
 */

import { NonRetriableError, RetryAfterError } from "inngest";
import { inngest } from "./client";
import {
  isEcommerceStage,
  type KatanaMoStatusInput,
} from "@/server/ecommerce/ecom-order-stage";
import {
  GHL_ECOM_STAGE_PUSH_EVENT,
  syncEcommerceOrderStage,
  type EcomStagePushEventData,
} from "@/server/ecommerce/ecom-stage-sync";
import { getGhlEcomSyncMode } from "@/server/pipeline/ghl-ecom-sync-mode";

export { GHL_ECOM_STAGE_PUSH_EVENT };

export const GHL_ECOM_STAGE_PUSH_FN_ID = "push-ghl-ecom-stage";

export type PushGhlEcomStageStepLike = {
  run: <T>(id: string, fn: () => Promise<T>) => Promise<T>;
};

function rethrowGhlTransportError(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  if (/returned 40[13]\b/.test(message)) {
    throw new NonRetriableError(message, {
      cause: error instanceof Error ? error : undefined,
    });
  }
  if (/returned 429\b/.test(message)) {
    throw new RetryAfterError(message, "30s");
  }
  throw error instanceof Error ? error : new Error(message);
}

function parseMoStatus(raw: unknown): KatanaMoStatusInput {
  if (raw == null) return null;
  const s = String(raw).trim().toUpperCase();
  if (s === "NOT_STARTED" || s === "BLOCKED" || s === "IN_PROGRESS" || s === "DONE") {
    return s;
  }
  return null;
}

export function parseEcomStagePushEventData(
  data: unknown,
): EcomStagePushEventData {
  const root =
    data && typeof data === "object" && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : {};
  const wooOrderId = String(root.wooOrderId ?? root.woo_order_id ?? "").trim();
  if (!wooOrderId) {
    throw new NonRetriableError(
      `${GHL_ECOM_STAGE_PUSH_EVENT} requires wooOrderId`,
    );
  }

  const targetRaw = root.targetStage ?? root.target_stage ?? null;
  const targetTrimmed =
    typeof targetRaw === "string" ? targetRaw.trim() : "";
  const targetStage = isEcommerceStage(targetTrimmed) ? targetTrimmed : null;

  const katanaSoIdRaw = root.katanaSoId ?? root.katana_so_id;
  const katanaSoId =
    katanaSoIdRaw != null ? Number(katanaSoIdRaw) : undefined;

  const moIdsRaw = root.katanaMoIds ?? root.katana_mo_ids;
  const katanaMoIds = Array.isArray(moIdsRaw)
    ? moIdsRaw.map((n) => Number(n)).filter((n) => Number.isFinite(n))
    : undefined;

  const trackingRaw = root.trackingOrBol ?? root.tracking_or_bol;
  const trackingOrBol =
    trackingRaw != null ? String(trackingRaw) : undefined;

  const promisedRaw = root.promisedByIso ?? root.promised_by;
  const promisedByIso =
    promisedRaw != null ? String(promisedRaw) : undefined;

  const moHintsRaw =
    root.moHints && typeof root.moHints === "object"
      ? (root.moHints as Record<string, unknown>)
      : null;

  const moHints = moHintsRaw
    ? {
        moStatus: parseMoStatus(moHintsRaw.moStatus ?? moHintsRaw.mo_status),
        operations: Array.isArray(moHintsRaw.operations)
          ? (moHintsRaw.operations as Array<{
              name?: string | null;
              status?: string | null;
              completed?: boolean | null;
            }>)
          : null,
        materialsAllocated:
          typeof moHintsRaw.materialsAllocated === "boolean"
            ? moHintsRaw.materialsAllocated
            : typeof moHintsRaw.materials_allocated === "boolean"
              ? moHintsRaw.materials_allocated
              : null,
      }
    : null;

  return {
    wooOrderId,
    targetStage,
    katanaSoId:
      katanaSoId !== undefined && Number.isFinite(katanaSoId) ? katanaSoId : undefined,
    katanaMoIds,
    trackingOrBol,
    promisedByIso,
    moHints,
  };
}

export async function runPushGhlEcomStage(input: {
  event: { data: unknown };
  step: PushGhlEcomStageStepLike;
}): Promise<Record<string, unknown>> {
  const parsed = parseEcomStagePushEventData(input.event.data);

  const mode = await input.step.run("read-ghl-ecom-sync-mode", () =>
    Promise.resolve(getGhlEcomSyncMode()),
  );

  try {
    const result = await input.step.run("sync-ecom-stage", () =>
      syncEcommerceOrderStage(parsed, {
        getMode: () => mode,
      }),
    );
    return {
      functionId: GHL_ECOM_STAGE_PUSH_FN_ID,
      ...result,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/ecommerce_order_mirrors row not found/.test(message)) {
      throw new NonRetriableError(message, {
        cause: error instanceof Error ? error : undefined,
      });
    }
    rethrowGhlTransportError(error);
  }
}

export const pushGhlEcomStage = inngest.createFunction(
  {
    id: GHL_ECOM_STAGE_PUSH_FN_ID,
    name: "Push E-Commerce stage to GoHighLevel",
    triggers: [{ event: GHL_ECOM_STAGE_PUSH_EVENT }],
    priority: { run: "100" },
    concurrency: [{ limit: 1, key: "event.data.wooOrderId" }],
    throttle: { limit: 20, period: "10s" },
    retries: 4,
    // No onFailure alert: global DLQ is the single alert authority.
  },
  async ({ event, step }) =>
    runPushGhlEcomStage({
      event: { data: event.data },
      step: step as unknown as PushGhlEcomStageStepLike,
    }),
);

/**
 * Packet ghl-ecom-2 — sibling Inngest listener on Path B `woo.order.validated`.
 *
 * Separate from `process-woocommerce-order` so a GHL API failure retries cleanly
 * and never rolls back the paid Woo Katana/QBO legs.
 *
 * Gate: GHL_ECOM_SYNC_MODE=log|live (fail-closed to log).
 */

import { NonRetriableError } from "inngest";
import { inngest } from "@/inngest/client";
import { upsertWooPaidOrderToGhl } from "@/server/ghl/ecom-order-upsert";
import { getGhlEcomSyncMode } from "@/server/pipeline/ghl-ecom-sync-mode";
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

export async function runWooGhlEcomUpsert(input: {
  event: { data: unknown };
  step: WooGhlEcomUpsertStep;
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

  const mode = await input.step.run("read-ghl-ecom-sync-mode", () =>
    Promise.resolve(getGhlEcomSyncMode()),
  );

  const result = await input.step.run("upsert-ghl-ecom", () =>
    upsertWooPaidOrderToGhl(order, {
      getMode: () => mode,
    }),
  );

  return {
    functionId: WOO_GHL_ECOM_UPSERT_FN_ID,
    ...result,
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

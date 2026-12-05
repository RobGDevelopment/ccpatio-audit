/**
 * Gate for Path B Woo → GHL E-Commerce Contact/Opportunity upsert.
 * Distinct from ORDER_PIPELINE_MODE / WOO_LEDGER_MODE / PATH_A_GHL_SYNC_MODE.
 *
 * log  — build full payload + persist ecommerce_order_mirrors; zero mutating GHL calls
 * live — resolve/create Contact, upsert E-Commerce Opportunity, notes/tags
 */

export type GhlEcomSyncMode = "log" | "live";

/** Event consumed by `push-ghl-ecom-stage` Inngest worker (safe to import from Katana-slot modules). */
export const GHL_ECOM_STAGE_PUSH_EVENT = "ghl/ecom_stage.push_requested" as const;

export function getGhlEcomSyncMode(
  env: Record<string, string | undefined> = process.env,
): GhlEcomSyncMode {
  const raw = env.GHL_ECOM_SYNC_MODE?.trim().toLowerCase();
  return raw === "live" ? "live" : "log";
}

export function canMutateGhlEcom(
  mode: GhlEcomSyncMode = getGhlEcomSyncMode(),
): boolean {
  return mode === "live";
}

/**
 * Gate for Katana → GHL E-Commerce (`WOO-*`) reverse-stage push event emission.
 * Explicit `GHL_ECOM_SYNC_MODE=log` always blocks; otherwise live when either
 * `GHL_ECOM_SYNC_MODE=live` or `KATANA_REVERSE_SYNC_MODE=live`.
 */
export function canPushWooEcomReverseStage(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const ecomRaw = env.GHL_ECOM_SYNC_MODE?.trim().toLowerCase();
  if (ecomRaw === "log") return false;
  if (ecomRaw === "live") return true;
  const reverseRaw = env.KATANA_REVERSE_SYNC_MODE?.trim().toLowerCase();
  return reverseRaw === "live";
}

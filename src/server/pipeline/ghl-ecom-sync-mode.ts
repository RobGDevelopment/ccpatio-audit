/**
 * Gate for Path B Woo → GHL E-Commerce Contact/Opportunity upsert.
 * Distinct from ORDER_PIPELINE_MODE / WOO_LEDGER_MODE / PATH_A_GHL_SYNC_MODE.
 *
 * log  — build full payload + persist ecommerce_order_mirrors; zero mutating GHL calls
 * live — resolve/create Contact, upsert E-Commerce Opportunity, notes/tags
 */

export type GhlEcomSyncMode = "log" | "live";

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

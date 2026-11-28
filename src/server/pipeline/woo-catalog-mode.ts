/**
 * WooCommerce catalog publish gate (MDM channel fan-out).
 *
 * WOO_CATALOG_PUBLISH_MODE:
 *   live  — allow REST writes (operator must explicitly opt in)
 *   log   — dry-run: block unintended Woo REST writes
 *   unset / missing / garbage — fail-closed to "log"
 *
 * Fail-closed: anything that is not exactly "live" resolves to "log".
 */
export type WooCatalogPublishMode = "unset" | "log" | "live";

/**
 * Returns the effective catalog mode. Unset/missing/garbage → "log" (fail-closed).
 */
export function getWooCatalogPublishMode(
  env: Record<string, string | undefined> = process.env,
): WooCatalogPublishMode {
  const raw = env.WOO_CATALOG_PUBLISH_MODE?.trim().toLowerCase();
  if (raw === "live") return "live";
  // Explicit log, unset, missing, or garbage → fail-closed log.
  return "log";
}

/**
 * True when Woo REST product upserts are allowed.
 * Only "live" permits mutations; unset now fails closed to log.
 */
export function canMutateWooCommerceCatalog(
  mode: WooCatalogPublishMode = getWooCatalogPublishMode(),
): boolean {
  return mode === "live";
}

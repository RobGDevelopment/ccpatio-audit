/**
 * Catalog publish mutation gate (Factory BOM + MDM master-data).
 *
 * Distinct from ORDER_PIPELINE_MODE which only gates sales-order / MTO POSTs.
 *
 * CATALOG_PUBLISH_MODE:
 *   log  — dry-run (default; also when unset, blank, or unrecognised)
 *   live — allow Katana recipe / product_operation_rows / catalog mutations
 *
 * Phase 0 P0.3: the sales-order flag is never consulted here. A deploy that wants
 * live catalog publishing must set CATALOG_PUBLISH_MODE=live explicitly.
 * KATANA_E2E_MIRROR=true always allows mutations (Playwright / qa mirror).
 */
export type CatalogPublishMode = "log" | "live";

export function getCatalogPublishMode(): CatalogPublishMode {
  return process.env.CATALOG_PUBLISH_MODE?.trim().toLowerCase() === "live" ? "live" : "log";
}

export function isKatanaE2eMirror(): boolean {
  return process.env.KATANA_E2E_MIRROR?.trim().toLowerCase() === "true";
}

/** True when Katana catalog recipe/ops/product POSTs are allowed. */
export function canMutateKatanaCatalog(
  mode: CatalogPublishMode = getCatalogPublishMode(),
): boolean {
  return mode === "live" || isKatanaE2eMirror();
}

export function catalogPublishModeLabel(
  mode: CatalogPublishMode = getCatalogPublishMode(),
): string {
  if (isKatanaE2eMirror() && mode !== "live") {
    return "e2e-mirror (catalog mutations allowed)";
  }
  return mode === "live"
    ? "live (catalog recipes + ops)"
    : "log (catalog dry-run)";
}

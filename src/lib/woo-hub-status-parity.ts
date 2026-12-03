/**
 * Hub visibility / sync flags ↔ WooCommerce stock_status equivalence.
 *
 * Hub "stock" in the discrepancy UI is NOT live inventory — it is
 * `is_web_visible` + `sync_to_woo`. Woo uses `instock` / `outofstock` /
 * `onbackorder`. Treating raw labels as unequal caused false Out-of-Sync
 * when Hub was `web_visible` and Woo was `instock`.
 */

export type HubVisibilityParityLabel =
  | "web_visible"
  | "web_hidden"
  | "hub_not_syncing";

export type WooStockParityLabel = "instock" | "outofstock" | "onbackorder";

/** Normalize Hub visibility/sync into a parity label (or null if unknown). */
export function hubVisibilityParityLabel(input: {
  isWebVisible?: boolean | null;
  syncToWoo?: boolean | null;
}): HubVisibilityParityLabel | null {
  if (input.syncToWoo === false) return "hub_not_syncing";
  if (input.isWebVisible === true) return "web_visible";
  if (input.isWebVisible === false) return "web_hidden";
  return null;
}

/** Normalize Woo stock_status / in_stock into a parity label. */
export function wooStockParityLabel(
  stockStatus: string | null | undefined,
  inStock?: boolean | null,
): WooStockParityLabel | null {
  const raw = String(stockStatus ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
  if (raw === "instock" || raw === "in") return "instock";
  if (raw === "outofstock" || raw === "outof" || raw === "out") return "outofstock";
  if (raw === "onbackorder" || raw === "backorder") return "onbackorder";
  if (inStock === true) return "instock";
  if (inStock === false) return "outofstock";
  return null;
}

/**
 * Sellable-side of the parity pair.
 * - Hub web_visible ↔ Woo instock / onbackorder
 * - Hub web_hidden ↔ Woo outofstock
 * - hub_not_syncing never equates (always flag for operator review)
 */
export function hubWooStatusEquivalent(
  hubLabel: string | null | undefined,
  wooLabel: string | null | undefined,
): boolean {
  const hub = String(hubLabel ?? "")
    .trim()
    .toLowerCase();
  const woo = String(wooLabel ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");

  if (!hub && !woo) return true;
  if (!hub || !woo) return false;
  if (hub === "hub_not_syncing") return false;

  const hubSellable = hub === "web_visible";
  const hubHidden = hub === "web_hidden";
  const wooSellable = woo === "instock" || woo === "onbackorder";
  const wooHidden = woo === "outofstock";

  if (hubSellable && wooSellable) return true;
  if (hubHidden && wooHidden) return true;
  // Same raw token after normalize (defensive)
  if (hub === woo) return true;
  return false;
}

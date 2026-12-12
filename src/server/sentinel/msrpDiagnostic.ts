/**
 * Read-only Aluminum MSRP vs live Woo variation price diagnostic (PR #43).
 * Never mutates Woo. Creds must already be resolved against www.ccpatio.com.
 */

export type MsrpParityRow = {
  sku: string;
  hubAluminumMsrp: number | null;
  wooRegularPrice: number | null;
  wooPrice: number | null;
  deltaUsd: number | null;
  variationId: number | null;
  parentProductId: number | null;
};

export function moneyDelta(
  hub: number | null | undefined,
  woo: number | null | undefined,
): number | null {
  if (hub == null || woo == null) return null;
  if (!Number.isFinite(hub) || !Number.isFinite(woo)) return null;
  return Math.round((hub - woo) * 100) / 100;
}

export function formatMsrpDeltaLine(row: MsrpParityRow): string {
  const hub = row.hubAluminumMsrp == null ? "null" : `$${row.hubAluminumMsrp.toFixed(2)}`;
  const woo =
    row.wooPrice == null && row.wooRegularPrice == null
      ? "null"
      : `$${(row.wooPrice ?? row.wooRegularPrice ?? 0).toFixed(2)}`;
  const delta =
    row.deltaUsd == null
      ? "n/a"
      : `${row.deltaUsd >= 0 ? "+" : ""}$${row.deltaUsd.toFixed(2)} (Hub − Woo)`;
  return `${row.sku}: Hub Al MSRP ${hub} vs Woo ${woo} · Δ ${delta}`;
}

/** Variation pricing editor deep-link payload for Sentinel `[✎ Fix →]`. */
export function msrpFixRoute(sku: string, variationId?: number | null, parentId?: number | null) {
  return {
    surface: "pricing",
    sku,
    variationId: variationId ?? null,
    wooProductId: parentId ?? null,
    editor: "aluminum_msrp_variation_table",
  };
}

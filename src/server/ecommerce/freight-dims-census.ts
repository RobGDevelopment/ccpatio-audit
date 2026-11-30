/**
 * Pure freight-dims census helpers — align Executive FedEx/Freight health pill
 * primary counts with active storefront catalog rows, while keeping raw
 * Katana/snapshot totals as secondary diagnostics.
 */

import { freightDimsBadge } from "@/server/ecommerce/portal-readiness";

export type FreightDimsCensusSku = {
  globalSku: string;
  productName?: string | null;
  hubWeight?: number | string | null;
  hubLength?: number | string | null;
  hubDepth?: number | string | null;
  hubHeight?: number | string | null;
  shipWeightLb?: number | string | null;
  shipLengthIn?: number | string | null;
  shipWidthIn?: number | string | null;
  shipHeightIn?: number | string | null;
};

export type FreightDimsCensusSummary = {
  /** Primary badge — active storefront rows missing build/crate dims (same rule as catalog filter). */
  storefrontMissingCount: number;
  /** Exact storefront SKUs counted in the primary badge. */
  storefrontMissingSkus: string[];
  /** Secondary — raw Katana/snapshot / unmapped rows missing ship dims. */
  rawSnapshotMissingCount: number;
  primaryLabel: string;
  secondaryLabel: string;
  censusBreakdownCta: string;
};

/** Same completeness rule as the storefront `Missing Build/Crate Dims` filter. */
export function storefrontMissingFreightDims(
  row: FreightDimsCensusSku,
): boolean {
  return (
    freightDimsBadge({
      weightLb: row.hubWeight,
      lengthIn: row.hubLength,
      widthIn: row.hubDepth,
      heightIn: row.hubHeight,
    }) === "Missing Dims"
  );
}

/**
 * Build the dual census used by the FedEx LTL health pill:
 * primary = storefront catalog alignment; secondary = raw snapshot/unmapped.
 */
export function summarizeFreightDimsCensus(input: {
  storefrontRows: FreightDimsCensusSku[];
  rawSnapshotMissingCount: number;
}): FreightDimsCensusSummary {
  const missing = input.storefrontRows.filter(storefrontMissingFreightDims);
  const storefrontMissingSkus = missing.map((r) => r.globalSku);
  const storefrontMissingCount = storefrontMissingSkus.length;
  const rawSnapshotMissingCount = Math.max(
    0,
    Math.floor(Number(input.rawSnapshotMissingCount) || 0),
  );

  return {
    storefrontMissingCount,
    storefrontMissingSkus,
    rawSnapshotMissingCount,
    primaryLabel:
      storefrontMissingCount > 0
        ? `Readiness Warning · ${storefrontMissingCount} storefront SKU(s) missing freight dims`
        : "Freight dims complete on storefront catalog",
    secondaryLabel:
      rawSnapshotMissingCount > 0
        ? `Raw Katana/snapshot · ${rawSnapshotMissingCount} unmapped/raw item(s) missing freight dims`
        : "Raw Katana/snapshot · 0 unmapped/raw items missing freight dims",
    censusBreakdownCta:
      storefrontMissingCount > 0
        ? "VIEW CENSUS BREAKDOWN"
        : rawSnapshotMissingCount > 0
          ? "VIEW CENSUS BREAKDOWN"
          : "VIEW CENSUS BREAKDOWN",
  };
}

/** Operator-facing detail line combining primary + secondary census. */
export function formatFreightDimsHealthDetail(
  summary: FreightDimsCensusSummary,
): string {
  return `${summary.primaryLabel} · ${summary.secondaryLabel}`;
}

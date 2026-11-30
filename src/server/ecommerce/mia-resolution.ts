/**
 * Mia-approval conflict detection and resolution-card helpers.
 * Pure functions — no DB, no I/O.
 */

export type MiaConflictType =
  | "price_mismatch"
  | "ambiguous_katana"
  | "ambiguous_finish_bind"
  | "duplicate_sku"
  | "recording_note_scrub";

export type MiaResolutionCard = {
  conflictType: MiaConflictType;
  sku: string;
  summary: string;
  /** Operator-facing resolution suggestion. */
  suggestedAction: string;
  /** Severity for pill coloring: amber = needs review, red = blocks publish. */
  severity: "amber" | "red";
  resolvedAt: string | null;
};

// ── Price conflict ────────────────────────────────────────────────

export type PriceConflictResult = {
  conflictType: "price_mismatch";
  sku: string;
  priceA: number;
  priceB: number;
  delta: number;
  summary: string;
};

/**
 * Detect a price conflict between two sources on the same family.
 * Returns null when prices agree within $1 tolerance.
 */
export function detectPriceConflict(
  a: { sku: string; price: number },
  b: { sku: string; price: number },
): PriceConflictResult | null {
  const delta = Math.abs(a.price - b.price);
  if (delta <= 1) return null;
  const baseSku = stripFacingForConflict(a.sku);
  return {
    conflictType: "price_mismatch",
    sku: baseSku,
    priceA: a.price,
    priceB: b.price,
    delta: Math.round(delta * 100) / 100,
    summary: `Price mismatch on ${baseSku}: $${a.price.toFixed(2)} vs $${b.price.toFixed(2)} (Δ$${delta.toFixed(2)})`,
  };
}

// ── Bogus facing pair detection ───────────────────────────────────

export type BogusFacingResult = {
  parentSku: string;
  reason: string;
};

/**
 * Detect a bogus -LS / -RS facing pair where one side is a phantom row
 * (zero price, missing dims, or orphaned Katana link).
 */
export function detectBogusFacingPair(input: {
  parentSku: string;
  ls: { exists: boolean; price: number | null; hasDims: boolean } | null;
  rs: { exists: boolean; price: number | null; hasDims: boolean } | null;
}): BogusFacingResult | null {
  const ls = input.ls;
  const rs = input.rs;
  if (!ls?.exists && !rs?.exists) return null;
  if (ls?.exists && rs?.exists) {
    // Both exist — flag when one is a phantom (no price / no dims)
    const lsPhantom = !hasPositivePrice(ls.price) || !ls.hasDims;
    const rsPhantom = !hasPositivePrice(rs.price) || !rs.hasDims;
    if (lsPhantom && !rsPhantom) {
      return {
        parentSku: input.parentSku,
        reason: `${input.parentSku}-LS is a phantom (${!hasPositivePrice(ls.price) ? "no price" : "missing dims"})`,
      };
    }
    if (rsPhantom && !lsPhantom) {
      return {
        parentSku: input.parentSku,
        reason: `${input.parentSku}-RS is a phantom (${!hasPositivePrice(rs.price) ? "no price" : "missing dims"})`,
      };
    }
    if (lsPhantom && rsPhantom) {
      return {
        parentSku: input.parentSku,
        reason: `Both ${input.parentSku}-LS and -RS are phantoms`,
      };
    }
    return null;
  }
  // Only one side exists — not necessarily bogus, but flag for review
  const missingSide = ls?.exists ? "RS" : "LS";
  return {
    parentSku: input.parentSku,
    reason: `${input.parentSku}-${missingSide} does not exist; unpaired facing`,
  };
}

/** True when price is > 0 and finite. */
export function hasPositivePrice(price: number | null | undefined): boolean {
  return price != null && Number.isFinite(price) && price > 0;
}

export type MiaReadinessFlag = "Needs Price" | "Unlinked SKU";

/**
 * Flag Mia Approved SKUs that still block live orders / Woo push:
 * `$0.00` MSRP → Needs Price; missing Katana variant → Unlinked SKU.
 */
export function miaApprovedReadinessFlags(input: {
  miaApproved: boolean;
  aluminumMsrpValue?: number | null;
  aluminumMsrpLabel?: string | null;
  katanaVariantId?: number | string | null;
  katanaMatchedSku?: string | null;
}): MiaReadinessFlag[] {
  if (!input.miaApproved) return [];
  const flags: MiaReadinessFlag[] = [];
  const label = (input.aluminumMsrpLabel ?? "").trim();
  const looksZeroLabel = /^\$?\s*0+(?:\.0+)?$/i.test(label.replace(/,/g, ""));
  const parsedLabel = Number(label.replace(/[^0-9.-]/g, ""));
  const labelPrice =
    label && Number.isFinite(parsedLabel) ? parsedLabel : null;
  const price =
    input.aluminumMsrpValue != null && Number.isFinite(input.aluminumMsrpValue)
      ? input.aluminumMsrpValue
      : labelPrice;
  if (!hasPositivePrice(price) || looksZeroLabel) {
    flags.push("Needs Price");
  }
  const linked =
    (input.katanaVariantId != null && String(input.katanaVariantId).trim() !== "") ||
    Boolean(input.katanaMatchedSku?.trim());
  if (!linked) {
    flags.push("Unlinked SKU");
  }
  return flags;
}

// ── Mia approval state ────────────────────────────────────────────

/**
 * Derive tri-state pill for Mia approval status.
 * - `green` — approved, all storefronts covered, no open conflicts.
 * - `amber` — approved but storefronts missing or open conflicts remain.
 * - `slate` — not yet approved.
 */
export function miaApprovedState(input: {
  miaApproved: boolean;
  missingStorefront: string[];
  openConflicts: number;
}): "slate" | "amber" | "green" {
  if (!input.miaApproved) return "slate";
  if (input.missingStorefront.length > 0 || input.openConflicts > 0) return "amber";
  return "green";
}

// ── Helpers ───────────────────────────────────────────────────────

/**
 * Operator-facing Mia approval pill label.
 * When Build / Crate / Price are all complete and the ONLY reason the pill is amber is an open
 * `mia_resolution_items` entry, say so (`Needs Price Review`, click jumps to Needs Review)
 * instead of the misleading `Approved · Missing (1)`.
 */
export function miaApprovedBadge(input: {
  state: "slate" | "amber" | "green";
  missingStorefrontCount: number;
  openConflicts: number;
}): { label: string; jumpToNeedsReview: boolean } {
  if (input.state === "green") return { label: "Mia Approved ✓", jumpToNeedsReview: false };
  if (input.state === "slate") return { label: "Approve", jumpToNeedsReview: false };
  if (input.openConflicts > 0 && input.missingStorefrontCount === 0) {
    return { label: "Needs Price Review", jumpToNeedsReview: true };
  }
  return {
    label: `Approved · Missing (${input.missingStorefrontCount + input.openConflicts})`,
    jumpToNeedsReview: false,
  };
}

/**
 * True when an open Mia conflict is a stale pre-split ghost that can be dismissed with a
 * non-destructive `keep_both`: the two sides already sit on distinct SKUs (Migration 0067
 * split the shared global_sku) or both sides quote the identical price.
 */
export function isGhostMiaConflict(input: {
  skuA: string | null | undefined;
  skuB: string | null | undefined;
  priceA: number | null | undefined;
  priceB: number | null | undefined;
}): { ghost: boolean; reason: "split_distinct_skus" | "identical_prices" | null } {
  const a = (input.skuA ?? "").trim().toUpperCase();
  const b = (input.skuB ?? "").trim().toUpperCase();
  if (a && b && a !== b) return { ghost: true, reason: "split_distinct_skus" };
  const pa = input.priceA;
  const pb = input.priceB;
  if (
    pa != null &&
    pb != null &&
    Number.isFinite(pa) &&
    Number.isFinite(pb) &&
    Math.abs(pa - pb) < 0.005
  ) {
    return { ghost: true, reason: "identical_prices" };
  }
  return { ghost: false, reason: null };
}

function stripFacingForConflict(sku: string): string {
  return sku.trim().toUpperCase().replace(/-(LS|RS)$/i, "");
}

/** Build a resolution card from conflict parameters. */
export function buildResolutionCard(input: {
  conflictType: MiaConflictType;
  sku: string;
  summary: string;
  suggestedAction: string;
  blocking?: boolean;
}): MiaResolutionCard {
  return {
    conflictType: input.conflictType,
    sku: input.sku.trim().toUpperCase(),
    summary: input.summary,
    suggestedAction: input.suggestedAction,
    severity: input.blocking ? "red" : "amber",
    resolvedAt: null,
  };
}

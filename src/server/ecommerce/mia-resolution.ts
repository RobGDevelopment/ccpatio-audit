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
function hasPositivePrice(price: number | null | undefined): boolean {
  return price != null && Number.isFinite(price) && price > 0;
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

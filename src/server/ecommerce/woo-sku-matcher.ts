/**
 * Multi-source Woo ↔ Hub SKU matcher with confidence tiers.
 * ≥0.92 auto-fill · ≥0.80 review · <0.80 discard.
 * Rejects generic name collisions (e.g. "Fly Table") without collection+dims support.
 */

export type WooMatchCandidate = {
  sku?: string | null;
  slug?: string | null;
  name?: string | null;
  collection?: string | null;
  lengthIn?: number | string | null;
  depthIn?: number | string | null;
  widthIn?: number | string | null;
  pieceType?: string | null;
};

export type HubMatchTarget = {
  globalSku: string;
  wooSku?: string | null;
  slug?: string | null;
  productName?: string | null;
  collectionLabel?: string | null;
  lengthIn?: number | string | null;
  depthIn?: number | string | null;
  widthIn?: number | string | null;
  pieceType?: string | null;
};

export type WooMatchResult = {
  tier: 1 | 2 | 3 | 4 | 5 | 0;
  confidence: number;
  reason: string;
  candidate: WooMatchCandidate | null;
};

const GENERIC_NAME_BLOCKLIST = [
  /^fly\s+table$/i,
  /^waterfall$/i,
  /^dining\s+table$/i,
  /^coffee\s+table$/i,
  /^side\s+table$/i,
  /^ottoman$/i,
  /^lounge\s+chair$/i,
  /^sofa$/i,
  /^loveseat$/i,
  /^chaise$/i,
  /^daybed$/i,
  /^armchair$/i,
  /^sectional$/i,
];

export function normalizeMatchToken(value: string | null | undefined): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/["'`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function stripParentSuffix(sku: string | null | undefined): string {
  return String(sku ?? "")
    .trim()
    .toUpperCase()
    .replace(/-PARENT$/i, "");
}

function toDim(value: number | string | null | undefined): number | null {
  if (value == null || value === "") return null;
  const n = Number(String(value).replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function dimsClose(
  a: number | null,
  b: number | null,
  tol = 0.6,
): boolean {
  if (a == null || b == null) return false;
  return Math.abs(a - b) <= tol;
}

export function isGenericProductName(name: string | null | undefined): boolean {
  const n = normalizeMatchToken(name);
  if (!n) return true;
  return GENERIC_NAME_BLOCKLIST.some((re) => re.test(n));
}

/**
 * Score a single Woo candidate against a Hub target.
 * Tier order: exact FIN-* → strip -PARENT → woo_sku → slug → scored collection+dims.
 */
export function scoreWooCandidate(
  target: HubMatchTarget,
  candidate: WooMatchCandidate,
): WooMatchResult {
  const hubSku = String(target.globalSku ?? "").trim().toUpperCase();
  const candSku = String(candidate.sku ?? "").trim().toUpperCase();

  if (hubSku && candSku && hubSku === candSku) {
    return { tier: 1, confidence: 1, reason: "exact_fin_sku", candidate };
  }

  const hubBare = stripParentSuffix(hubSku);
  const candBare = stripParentSuffix(candSku);
  if (hubBare && candBare && hubBare === candBare) {
    return { tier: 2, confidence: 0.99, reason: "strip_parent_sku", candidate };
  }

  const wooSku = String(target.wooSku ?? "").trim().toUpperCase();
  if (wooSku && candSku && wooSku === candSku) {
    return { tier: 3, confidence: 0.97, reason: "woo_sku", candidate };
  }

  const hubSlug = normalizeMatchToken(target.slug);
  const candSlug = normalizeMatchToken(candidate.slug);
  if (hubSlug && candSlug && hubSlug === candSlug) {
    return { tier: 4, confidence: 0.95, reason: "exact_slug", candidate };
  }

  // Tier 5: collection + dimension + piece type scored match
  const hubName = normalizeMatchToken(target.productName);
  const candName = normalizeMatchToken(candidate.name);
  if (!hubName || !candName) {
    return { tier: 0, confidence: 0, reason: "no_name", candidate: null };
  }
  if (isGenericProductName(candName) || isGenericProductName(hubName)) {
    // Generic names require collection + dims; never silent-apply on name alone.
    const hubCol = normalizeMatchToken(target.collectionLabel);
    const candCol = normalizeMatchToken(candidate.collection);
    if (!hubCol || !candCol || hubCol !== candCol) {
      return { tier: 0, confidence: 0, reason: "generic_name_blocked", candidate: null };
    }
  }

  let score = 0;
  if (hubName === candName) score += 0.55;
  else if (hubName.includes(candName) || candName.includes(hubName)) score += 0.35;
  else {
    const hubTokens = new Set(hubName.split(" "));
    const candTokens = candName.split(" ");
    const overlap = candTokens.filter((t) => hubTokens.has(t)).length;
    score += Math.min(0.4, (overlap / Math.max(candTokens.length, 1)) * 0.4);
  }

  const hubCol = normalizeMatchToken(target.collectionLabel);
  const candCol = normalizeMatchToken(candidate.collection);
  if (hubCol && candCol && hubCol === candCol) score += 0.25;

  const hubL = toDim(target.lengthIn);
  const hubD = toDim(target.depthIn) ?? toDim(target.widthIn);
  const candL = toDim(candidate.lengthIn);
  const candD = toDim(candidate.depthIn) ?? toDim(candidate.widthIn);
  if (dimsClose(hubL, candL) && dimsClose(hubD, candD)) score += 0.2;

  const hubPiece = normalizeMatchToken(target.pieceType);
  const candPiece = normalizeMatchToken(candidate.pieceType);
  if (hubPiece && candPiece && hubPiece === candPiece) score += 0.05;

  let confidence = Math.min(1, Math.round(score * 1000) / 1000);
  if (confidence < 0.8) {
    return { tier: 0, confidence, reason: "below_review_threshold", candidate: null };
  }
  // Guardrail: never auto-fill on substring/token name alone without dims.
  // Exact name OR (collection + matching dims) required for ≥0.92 auto-apply.
  const exactName = hubName === candName;
  const hasCollection = Boolean(hubCol && candCol && hubCol === candCol);
  const hasDims = dimsClose(hubL, candL) && dimsClose(hubD, candD);
  if (confidence >= 0.92 && !exactName && !(hasCollection && hasDims)) {
    confidence = 0.91;
  }
  return {
    tier: 5,
    confidence,
    reason: confidence >= 0.92 ? "scored_auto" : "scored_review",
    candidate,
  };
}

export function pickBestWooMatch(
  target: HubMatchTarget,
  candidates: WooMatchCandidate[],
): WooMatchResult {
  let best: WooMatchResult = {
    tier: 0,
    confidence: 0,
    reason: "no_candidates",
    candidate: null,
  };
  for (const c of candidates) {
    const scored = scoreWooCandidate(target, c);
    if (
      scored.confidence > best.confidence ||
      (scored.confidence === best.confidence && scored.tier > 0 && scored.tier < best.tier)
    ) {
      best = scored;
    }
  }
  return best;
}

/** Auto-fill gate: confidence ≥ 0.92 and not a generic-name collision. */
export function canAutoFillWooMatch(result: WooMatchResult): boolean {
  return result.confidence >= 0.92 && result.candidate != null && result.tier > 0;
}

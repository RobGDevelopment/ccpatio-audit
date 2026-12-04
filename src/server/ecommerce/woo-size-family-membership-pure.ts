/**
 * Explicit Woo size-family membership for Hub SSOT rows.
 * Stored on sku_mappings.attributes — no schema migration.
 * Explicit keys override title/stem heuristics when set.
 */

export const WOO_SIZE_VARIATION_OF_KEY = "woo_size_variation_of";
export const WOO_SIZE_PARENT_KEY = "woo_size_parent_key";
export const WOO_SIZE_ANCHOR_SKU_KEY = "woo_size_anchor_sku";

export type WooSizeFamilyMembership = {
  wooSizeVariationOf: boolean;
  wooSizeParentKey: string | null;
  wooSizeAnchorSku: string | null;
};

export type WooProductShapeKind =
  | "standalone_simple"
  | "size_variation"
  | "variable_parent_group";

export type DuplicateStandaloneWooFlag = {
  sku: string;
  wooProductId: number | null;
  message: string;
};

const DUPLICATE_STANDALONE_MESSAGE =
  "Duplicate standalone Woo page — archive/redirect after Variable push";

function normKey(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim().toLowerCase().replace(/\s+/g, " ");
  return s.length ? s : null;
}

function normSku(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim().toUpperCase();
  return s.length ? s : null;
}

/** Parse membership from sku_mappings.attributes (or null). */
export function parseWooSizeFamilyMembership(
  attrs: Record<string, unknown> | null | undefined,
): WooSizeFamilyMembership {
  if (!attrs || typeof attrs !== "object") {
    return {
      wooSizeVariationOf: false,
      wooSizeParentKey: null,
      wooSizeAnchorSku: null,
    };
  }
  const flag = attrs[WOO_SIZE_VARIATION_OF_KEY];
  const parentKey = normKey(attrs[WOO_SIZE_PARENT_KEY]);
  const anchor = normSku(attrs[WOO_SIZE_ANCHOR_SKU_KEY]);
  const variationOf =
    flag === true ||
    flag === "true" ||
    flag === 1 ||
    Boolean(parentKey);
  return {
    wooSizeVariationOf: variationOf,
    wooSizeParentKey: parentKey,
    wooSizeAnchorSku: anchor,
  };
}

/** Merge membership into attributes (preserves unrelated keys). */
export function applyWooSizeFamilyMembership(
  attrs: Record<string, unknown> | null | undefined,
  membership: {
    wooSizeVariationOf: boolean;
    wooSizeParentKey?: string | null;
    wooSizeAnchorSku?: string | null;
  },
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...(attrs ?? {}) };
  if (!membership.wooSizeVariationOf) {
    delete next[WOO_SIZE_VARIATION_OF_KEY];
    delete next[WOO_SIZE_PARENT_KEY];
    delete next[WOO_SIZE_ANCHOR_SKU_KEY];
    return next;
  }
  next[WOO_SIZE_VARIATION_OF_KEY] = true;
  const key = normKey(membership.wooSizeParentKey);
  if (key) next[WOO_SIZE_PARENT_KEY] = key;
  else delete next[WOO_SIZE_PARENT_KEY];
  const anchor = normSku(membership.wooSizeAnchorSku);
  if (anchor) next[WOO_SIZE_ANCHOR_SKU_KEY] = anchor;
  else delete next[WOO_SIZE_ANCHOR_SKU_KEY];
  return next;
}

/**
 * Family bucket key: explicit woo_size_parent_key wins over heuristic title/stem key.
 */
export function resolveSizeFamilyKey(input: {
  attributes?: Record<string, unknown> | null;
  heuristicFamilyKey: string;
}): string {
  const membership = parseWooSizeFamilyMembership(input.attributes);
  if (membership.wooSizeParentKey) return membership.wooSizeParentKey;
  return (input.heuristicFamilyKey ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

export function wooProductShapeLabel(kind: WooProductShapeKind): string {
  switch (kind) {
    case "size_variation":
      return "Size Variation";
    case "variable_parent_group":
      return "Variable Parent Group";
    default:
      return "Standalone Simple";
  }
}

/**
 * Resolve Hub/Woo display shape for Hub vs Woo badges.
 * - Explicit membership or -LS/-RS orientation child → Size Variation
 * - Multi-size Hub family / Woo variable (parent rows only) → Variable Parent Group
 * Facing children must never inherit Variable Parent Group from sibling counts.
 */
export function resolveWooProductShape(input: {
  membership?: WooSizeFamilyMembership | null;
  hubVariationCount?: number | null;
  wooProductType?: string | null;
  familyProductKind?: "variable_parent" | "simple" | null;
  /** When true (or SKU ends with -LS/-RS), force Size Variation. */
  isFacingChild?: boolean;
  globalSku?: string | null;
}): WooProductShapeKind {
  const membership = input.membership ?? null;
  if (membership?.wooSizeVariationOf) return "size_variation";
  const sku = (input.globalSku ?? "").trim().toUpperCase();
  const facingChild =
    input.isFacingChild === true || /-(LS|RS)$/i.test(sku);
  if (facingChild) return "size_variation";
  const hubCount = input.hubVariationCount ?? 0;
  if (
    input.familyProductKind === "variable_parent" ||
    hubCount > 1 ||
    (input.wooProductType ?? "").toLowerCase() === "variable"
  ) {
    return "variable_parent_group";
  }
  return "standalone_simple";
}

/**
 * Catalog Variations/Facing label for multi-size freestanding families.
 * Returns null when the caller should keep the legacy Simple / LS-RS label.
 */
export function formatSizeVariableFacingLabel(input: {
  sizeVariationCount?: number | null;
  familyProductKind?: "variable_parent" | "simple" | null;
}): string | null {
  const n = input.sizeVariationCount ?? 0;
  if (input.familyProductKind === "variable_parent" && n > 1) {
    return `Variable · ${n} sizes`;
  }
  if (n > 1) return `Variable · ${n} sizes`;
  return null;
}

/**
 * Flag Woo top-level simples whose SKU belongs under a Hub variable size family.
 * Operator-facing only — never auto-trashes.
 */
export function flagDuplicateStandaloneWooPages(input: {
  hubChildSkus: Iterable<string>;
  wooProducts: Array<{
    id?: number | null;
    sku?: string | null;
    type?: string | null;
    parent_id?: number | null;
    status?: string | null;
  }>;
  /** When Hub expects a variable group but Woo matched product is still a top-level simple. */
  matchedWoo?: {
    sku?: string | null;
    wooProductId?: number | null;
    productType?: string | null;
  } | null;
  hubExpectsVariable?: boolean;
}): DuplicateStandaloneWooFlag[] {
  const childSet = new Set(
    [...input.hubChildSkus].map((s) => String(s).trim().toUpperCase()).filter(Boolean),
  );
  const out: DuplicateStandaloneWooFlag[] = [];
  const seen = new Set<string>();

  const push = (sku: string, wooProductId: number | null) => {
    const key = `${sku}:${wooProductId ?? "x"}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ sku, wooProductId, message: DUPLICATE_STANDALONE_MESSAGE });
  };

  if (
    input.hubExpectsVariable &&
    input.matchedWoo &&
    (input.matchedWoo.productType ?? "").toLowerCase() === "simple"
  ) {
    const sku = normSku(input.matchedWoo.sku) || [...childSet][0] || "";
    if (sku) push(sku, input.matchedWoo.wooProductId ?? null);
  }

  for (const p of input.wooProducts) {
    const sku = normSku(p.sku);
    if (!sku || !childSet.has(sku)) continue;
    const status = (p.status ?? "").toLowerCase();
    if (status === "trash") continue;
    const parentId = typeof p.parent_id === "number" ? p.parent_id : 0;
    const type = (p.type ?? "").toLowerCase();
    if (parentId > 0 || type === "variation" || type === "variable") continue;
    if (type === "simple" || type === "external" || type === "grouped" || !type) {
      push(sku, typeof p.id === "number" ? p.id : null);
    }
  }

  return out;
}

/** Stable compare for membership audit before/after. */
export function membershipSnapshot(
  membership: WooSizeFamilyMembership,
): Record<string, unknown> {
  return {
    [WOO_SIZE_VARIATION_OF_KEY]: membership.wooSizeVariationOf,
    [WOO_SIZE_PARENT_KEY]: membership.wooSizeParentKey,
    [WOO_SIZE_ANCHOR_SKU_KEY]: membership.wooSizeAnchorSku,
  };
}

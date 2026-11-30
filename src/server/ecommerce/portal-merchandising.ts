/**
 * Pure helpers for Mia / catalog-editor merchandising edits.
 * SKU identity stays immutable; portal overrides beat heuristic fallbacks.
 */

/** Product / binding identity keys that must never be rewritten from the portal drawer. */
export const IMMUTABLE_PRODUCT_IDENTITY_KEYS = [
  "sku",
  "parentSku",
  "parent_sku",
  "globalSku",
  "global_sku",
  "wooSku",
  "woo_sku",
  "katanaVariantId",
  "katana_variant_id",
  "katanaMatchedSku",
  "katana_matched_sku",
] as const;

export type ImmutableProductIdentityKey =
  (typeof IMMUTABLE_PRODUCT_IDENTITY_KEYS)[number];

/** Strip identity keys from an arbitrary portal patch (defense in depth). */
export function stripImmutableSkuFields<T extends Record<string, unknown>>(
  patch: T,
): Omit<T, ImmutableProductIdentityKey> {
  const out = { ...patch };
  for (const key of IMMUTABLE_PRODUCT_IDENTITY_KEYS) {
    if (key in out) {
      delete (out as Record<string, unknown>)[key];
    }
  }
  return out as Omit<T, ImmutableProductIdentityKey>;
}

/** True when a save payload tries to mutate product/add-on SKU identity. */
export function detectsImmutableSkuMutation(input: {
  existingSku: string;
  attemptedSku?: string | null;
}): boolean {
  const existing = String(input.existingSku ?? "")
    .trim()
    .toUpperCase();
  const attempted = String(input.attemptedSku ?? "")
    .trim()
    .toUpperCase();
  if (!existing || !attempted) return false;
  return existing !== attempted;
}

/**
 * Operator-locked listing fields written on portal save so Woo harvest / hydrate
 * never clobber Mia's merchandising copy or freight.
 */
export function portalMerchandisingLockKeys(input: {
  title?: boolean;
  description?: boolean;
  shortDescription?: boolean;
  subheaderText?: boolean;
  freight?: boolean;
}): string[] {
  const keys: string[] = [];
  if (input.title) keys.push("storefront_display_title");
  if (input.description) keys.push("marketing_description");
  if (input.shortDescription) keys.push("seo_description");
  if (input.subheaderText) keys.push("subheader_text");
  if (input.freight) {
    keys.push(
      "freight_weight_lb",
      "freight_length_in",
      "freight_width_in",
      "freight_height_in",
      "freight_stackable",
    );
  }
  return keys;
}

/** Normalize optional Mia sub-header: trim; blank clears to null (no validation friction). */
export function normalizeOptionalSubheaderText(
  raw: string | null | undefined,
): string | null {
  if (raw == null) return null;
  const trimmed = String(raw).trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** FGC numeric/text build-dim fields locked when Mia saves build dims / net weight. */
export function portalBuildDimLockKeys(input: {
  netWeight?: boolean;
  overallDims?: boolean;
}): string[] {
  const keys: string[] = [];
  if (input.netWeight) {
    keys.push("net_weight_lbs", "weight");
  }
  if (input.overallDims) {
    keys.push(
      "overall_width_in",
      "overall_depth_in",
      "overall_height_in",
      "length",
      "depth",
      "height",
      "diameter_in",
      "radius_in",
    );
  }
  return keys;
}

/**
 * Authoritative freight weight for feeds / quotes:
 * manual portal ship profile always wins over heuristic / legacy FGC fallbacks
 * (e.g. the inflated ~70 lb ottoman heuristic).
 */
export function resolveAuthoritativeFreightWeightLb(input: {
  portalShipWeightLb?: number | string | null;
  freightAutoDerived?: boolean | null;
  legacyFgcWeightLb?: number | string | null;
  heuristicWeightLb?: number | string | null;
}): number | null {
  const portal = toPositiveNumber(input.portalShipWeightLb);
  if (portal != null) return portal;
  const legacy = toPositiveNumber(input.legacyFgcWeightLb);
  if (legacy != null) return legacy;
  return toPositiveNumber(input.heuristicWeightLb);
}

function toPositiveNumber(v: number | string | null | undefined): number | null {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[^0-9.-]+/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Serialize catalog add-on label/description/price for Woo pull-feed payloads.
 * Keeps addonSku immutable; never invents a different code.
 */
export function serializeEditableAddonForFeed(input: {
  addonSku: string;
  displayName: string;
  description: string;
  priceDelta: number;
  pricingMode?: "flat" | "per_arm" | null;
}): {
  addonSku: string;
  label: string;
  description: string;
  priceDelta: number;
  pricingMode: "flat" | "per_arm";
} {
  const addonSku = String(input.addonSku ?? "")
    .trim()
    .toUpperCase();
  const pricingMode =
    input.pricingMode === "per_arm" ? ("per_arm" as const) : ("flat" as const);
  return {
    addonSku,
    label: String(input.displayName ?? "").trim() || addonSku,
    description: String(input.description ?? "").trim(),
    priceDelta: Math.round(Math.max(0, Number(input.priceDelta) || 0) * 100) / 100,
    pricingMode,
  };
}

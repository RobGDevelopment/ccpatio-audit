/**
 * Pure helpers for Mia / catalog-editor merchandising edits.
 * SKU identity stays immutable; portal overrides beat heuristic fallbacks.
 *
 * Woo → portal (harvest / hydrate) must go through `mergeWooInboundPortalPatch`
 * so Yardi store edits never clobber locked copy, freight, add-ons, or SKUs.
 */

import {
  canonicalizeStorefrontAddonSku,
  isRemovedStorefrontAddon,
} from "@/server/ecommerce/storefront-addons";
import { deriveFreightFromBuildDims } from "@/server/ecommerce/build-dims";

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

/**
 * Portal-owned columns that inbound Woo harvest / hydrate must never overwrite,
 * even when `operator_locked_fields` is empty. Hub remains SSOT for these after
 * Mia/catalog upgrades (0071 docs, 0072 weights, welded add-ons, subheader, freight).
 */
export const WOO_INBOUND_PORTAL_OWNED_FIELDS = [
  ...IMMUTABLE_PRODUCT_IDENTITY_KEYS,
  "subheader_text",
  "assigned_addons",
  "_ccpatio_addons_json",
  "freight_weight_lb",
  "freight_length_in",
  "freight_width_in",
  "freight_height_in",
  "freight_stackable",
  "freight_auto_derived",
  "customer_documents",
  "_ccpatio_documents_json",
  "net_weight_lbs",
] as const;

export type WooInboundPortalOwnedField =
  (typeof WOO_INBOUND_PORTAL_OWNED_FIELDS)[number];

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
  /** Lock only shipping weight (operator override). */
  freightWeight?: boolean;
  /** Lock crate L×W×H without locking weight. */
  freightDims?: boolean;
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
  } else {
    if (input.freightWeight) keys.push("freight_weight_lb");
    if (input.freightDims) {
      keys.push(
        "freight_length_in",
        "freight_width_in",
        "freight_height_in",
        "freight_stackable",
      );
    }
  }
  return keys;
}

export function isWooInboundPortalOwnedField(field: string): boolean {
  return (WOO_INBOUND_PORTAL_OWNED_FIELDS as readonly string[]).includes(field);
}

/**
 * True when a field is hard-locked via `operator_locked_fields` and/or a prior
 * portal audit edit (`SKU::field` keys from `loadPortalEditedFieldLocks`).
 */
export function isOperatorFieldLocked(
  operatorLocked: string[] | null | undefined,
  field: string,
  portalEditedLocks?: Set<string> | null,
  sku?: string | null,
): boolean {
  if (Array.isArray(operatorLocked) && operatorLocked.includes(field)) {
    return true;
  }
  if (portalEditedLocks && sku) {
    const upper = String(sku).trim().toUpperCase();
    if (upper && portalEditedLocks.has(`${upper}::${field}`)) return true;
  }
  return false;
}

function isBlankInboundValue(v: unknown): boolean {
  if (v == null) return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "string") return v.trim() === "";
  return false;
}

export type WooInboundMergeSkipReason =
  | "immutable_sku"
  | "portal_owned"
  | "locked"
  | "hub_has_value"
  | "empty_inbound"
  | "removed_addon";

export type WooInboundMergeDecision =
  | { action: "apply"; field: string; value: unknown }
  | { action: "skip"; field: string; reason: WooInboundMergeSkipReason };

/**
 * Drop retired add-ons (ADD-QDR-COR, legacy 21×21 pillow) from any inbound
 * assigned_addons payload before it can touch the portal.
 */
export function sanitizeInboundAssignedAddons(
  raw: unknown,
): Array<{ addonSku: string; enabled: boolean; priceOverride?: number | null; position?: number }> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{
    addonSku: string;
    enabled: boolean;
    priceOverride?: number | null;
    position?: number;
  }> = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const sku = canonicalizeStorefrontAddonSku(
      String(row.addonSku ?? row.addon_sku ?? ""),
    );
    if (!sku || isRemovedStorefrontAddon(sku) || seen.has(sku)) continue;
    seen.add(sku);
    const priceOverride =
      row.priceOverride != null
        ? Number(row.priceOverride)
        : row.price_override != null
          ? Number(row.price_override)
          : undefined;
    // Phase 5.1: operator add-on order survives the inbound sanitizer.
    const position =
      row.position != null && row.position !== "" && Number.isFinite(Number(row.position))
        ? Math.floor(Number(row.position))
        : undefined;
    out.push({
      addonSku: sku,
      enabled: row.enabled !== false,
      ...(priceOverride != null && Number.isFinite(priceOverride)
        ? { priceOverride }
        : {}),
      ...(position != null && position >= 0 ? { position } : {}),
    });
  }
  return out;
}

/**
 * Decide whether a single Woo → portal field write is safe.
 * Defaults to fill-empty-only; portal-owned + locked fields always skip.
 */
export function decideWooInboundFieldUpdate(input: {
  field: string;
  existingValue: unknown;
  proposedValue: unknown;
  operatorLockedFields?: string[] | null;
  portalEditedLocks?: Set<string> | null;
  sku?: string | null;
  fillEmptyOnly?: boolean;
}): WooInboundMergeDecision {
  const field = input.field;
  const fillEmptyOnly = input.fillEmptyOnly !== false;

  if (
    (IMMUTABLE_PRODUCT_IDENTITY_KEYS as readonly string[]).includes(field)
  ) {
    return { action: "skip", field, reason: "immutable_sku" };
  }
  if (isWooInboundPortalOwnedField(field)) {
    return { action: "skip", field, reason: "portal_owned" };
  }
  if (
    isOperatorFieldLocked(
      input.operatorLockedFields,
      field,
      input.portalEditedLocks,
      input.sku,
    )
  ) {
    return { action: "skip", field, reason: "locked" };
  }
  if (isBlankInboundValue(input.proposedValue)) {
    return { action: "skip", field, reason: "empty_inbound" };
  }
  if (fillEmptyOnly && !isBlankInboundValue(input.existingValue)) {
    return { action: "skip", field, reason: "hub_has_value" };
  }
  return { action: "apply", field, value: input.proposedValue };
}

/**
 * Safe merge for Woo → portal listing patches. Strips SKU identity, refuses
 * portal-owned merchandising/shipping/add-on columns, honors locks, and
 * defaults to fill-empty-only for harvestable copy/media fields.
 */
export function mergeWooInboundPortalPatch(input: {
  existing: Record<string, unknown>;
  proposed: Record<string, unknown>;
  operatorLockedFields?: string[] | null;
  portalEditedLocks?: Set<string> | null;
  sku?: string | null;
  fillEmptyOnly?: boolean;
}): {
  patch: Record<string, unknown>;
  decisions: WooInboundMergeDecision[];
} {
  const decisions: WooInboundMergeDecision[] = [];
  const patch: Record<string, unknown> = {};
  const proposed = stripImmutableSkuFields({ ...input.proposed });

  for (const [field, proposedValue] of Object.entries(proposed)) {
    if (field === "assigned_addons" || field === "_ccpatio_addons_json") {
      // Portal-owned: never apply, but still expose sanitized preview decision.
      const sanitized =
        field === "assigned_addons"
          ? sanitizeInboundAssignedAddons(proposedValue)
          : proposedValue;
      void sanitized;
      decisions.push({ action: "skip", field, reason: "portal_owned" });
      continue;
    }
    const decision = decideWooInboundFieldUpdate({
      field,
      existingValue: input.existing[field],
      proposedValue,
      operatorLockedFields: input.operatorLockedFields,
      portalEditedLocks: input.portalEditedLocks,
      sku: input.sku,
      fillEmptyOnly: input.fillEmptyOnly,
    });
    decisions.push(decision);
    if (decision.action === "apply") {
      patch[field] = decision.value;
    }
  }

  return { patch, decisions };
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

/** Operator-lock keys that mean "do not overwrite shipping weight from dims". */
export const FREIGHT_WEIGHT_LOCK_KEYS = [
  "freight_weight_lb",
  "weight_lb",
  "weight",
] as const;

export function isFreightWeightOperatorLocked(
  operatorLocked: string[] | null | undefined,
): boolean {
  if (!Array.isArray(operatorLocked)) return false;
  return FREIGHT_WEIGHT_LOCK_KEYS.some((key) => operatorLocked.includes(key));
}

export type DynamicFreightRecalcInput = {
  overallWidthIn?: number | null;
  overallDepthIn?: number | null;
  overallHeightIn?: number | null;
  diameterIn?: number | null;
  netWeightLbs?: number | null;
  /** True when operator_locked_fields includes a weight key, or Mia manually edited weight. */
  weightLocked: boolean;
  currentWeightLb?: number | string | null;
};

export type DynamicFreightRecalcResult = {
  lengthIn: number;
  widthIn: number;
  heightIn: number;
  weightLb: number;
  /** Calculated crate weight from net + unit packaging tare (ignore lock). */
  calculatedWeightLb: number;
  weightPreserved: boolean;
  /** Show "Recalculate from Dimensions" when locked weight differs from formula. */
  canRecalculateWeight: boolean;
  freightAutoDerived: boolean;
};

/**
 * Derive crated L×W×H (+ shipping weight) from build dims.
 * When weight is locked, crate dims still update but weight is preserved.
 * Pass `forceRecalculateWeight: true` for the one-click snap-back button.
 */
export function recalculateFreightFromBuildDimensions(
  input: DynamicFreightRecalcInput & { forceRecalculateWeight?: boolean },
): DynamicFreightRecalcResult | null {
  const hasAny = [
    input.overallWidthIn,
    input.overallDepthIn,
    input.overallHeightIn,
    input.diameterIn,
    input.netWeightLbs,
  ].some((v) => v != null && Number.isFinite(Number(v)) && Number(v) > 0);
  if (!hasAny) return null;

  const derived = deriveFreightFromBuildDims({
    overallWidthIn: input.overallWidthIn,
    overallDepthIn: input.overallDepthIn,
    overallHeightIn: input.overallHeightIn,
    diameterIn: input.diameterIn,
    netWeightLbs: input.netWeightLbs,
  });

  const force = input.forceRecalculateWeight === true;
  const preserve = input.weightLocked && !force;
  const current = toPositiveNumber(input.currentWeightLb);
  const weightLb = preserve && current != null ? current : derived.weightLb;

  return {
    lengthIn: derived.lengthIn,
    widthIn: derived.widthIn,
    heightIn: derived.heightIn,
    weightLb,
    calculatedWeightLb: derived.weightLb,
    weightPreserved: preserve && current != null && current !== derived.weightLb,
    canRecalculateWeight:
      input.weightLocked &&
      !force &&
      current != null &&
      current !== derived.weightLb,
    freightAutoDerived: !preserve,
  };
}

/**
 * Feed / harvest path: when crate or build dims change and weight is not
 * operator-locked, snap shipping weight to net + packaging tare.
 */
export function resolveWeightAfterDimensionUpdate(input: {
  operatorLockedFields?: string[] | null;
  overallWidthIn?: number | null;
  overallDepthIn?: number | null;
  overallHeightIn?: number | null;
  diameterIn?: number | null;
  netWeightLbs?: number | null;
  currentWeightLb?: number | string | null;
}): number | null {
  const locked = isFreightWeightOperatorLocked(input.operatorLockedFields);
  if (locked) {
    return toPositiveNumber(input.currentWeightLb);
  }
  const recalc = recalculateFreightFromBuildDimensions({
    ...input,
    weightLocked: false,
  });
  return recalc?.weightLb ?? toPositiveNumber(input.currentWeightLb);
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
  requiresDektonFinish?: boolean | null;
}): {
  addonSku: string;
  label: string;
  description: string;
  priceDelta: number;
  pricingMode: "flat" | "per_arm";
  requiresDektonFinish: boolean;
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
    requiresDektonFinish: input.requiresDektonFinish === true,
  };
}

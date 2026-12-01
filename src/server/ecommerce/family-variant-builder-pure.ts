/**
 * Strike J — Mia's 1-click "+ Add Size / Configuration" builder (pure, client-safe).
 *
 * Everything here is deterministic and I/O free so the modal can preview the exact SKUs
 * the server action will mint, and unit tests can prove SKU generation, collision guards
 * and inheritance without a database.
 */

import type { FacingMode, HeightMode } from "@/server/ecommerce/auto-sku-engine";
import { deriveFreightFromBuildDims } from "@/server/ecommerce/build-dims";
import { deriveStorefrontDisplayTitle, deriveCleanFamilyTitle } from "@/server/ecommerce/title-clean";
import {
  extractConfigurationFromTitle,
  stripFinBrackets,
  websiteFamilyKeyFor,
} from "@/server/ecommerce/website-families";

export type FamilyConfigMode = "standard" | "ls" | "rs" | "ls_rs_pair" | "counter" | "bar";

export const FAMILY_CONFIG_OPTIONS: ReadonlyArray<{
  mode: FamilyConfigMode;
  label: string;
}> = [
  { mode: "standard", label: "Standard (Size Only)" },
  { mode: "ls", label: "Left-Side Facing (-LS)" },
  { mode: "rs", label: "Right-Side Facing (-RS)" },
  { mode: "ls_rs_pair", label: "Both Left & Right Pair (-LS & -RS)" },
  { mode: "counter", label: 'Counter Height (24" SH)' },
  { mode: "bar", label: 'Bar Height (30" SH)' },
];

/** Explicit N/A option for orientation / facing selectors (not a mint mode). */
export const FAMILY_ORIENTATION_NA_OPTION = {
  value: "N/A",
  label: "N/A — not handed / no orientation",
} as const;

export type AddFamilyVariantInput = {
  seedListingId: string;
  seedGlobalSku: string;
  widthIn?: number | null;
  depthIn?: number | null;
  heightIn?: number | null;
  diameterIn?: number | null;
  configMode: FamilyConfigMode;
  aluminumMsrp?: number | null;
  /** Operator-typed exact code (pair mode appends -LS / -RS). */
  customSkuOverride?: string | null;
  katanaVariantId?: number | string | null;
  katanaMatchedSku?: string | null;
  katanaMatchedName?: string | null;
  embedToken?: string | null;
};

export type PlannedFamilyVariant = {
  sku: string;
  facing: FacingMode;
  heightMode: HeightMode;
  /** Structural configuration label (`Left-Side`, `Counter Height`) or null for Standard. */
  configLabel: string | null;
  /** Physical footprint label (`108" × 34"` / `48" Round`). */
  sizeLabel: string;
  productName: string;
  storefrontDisplayTitle: string;
};

/* ───────────────────────── SKU stem + size token ───────────────────────── */

const TRAILING_RULES: ReadonlyArray<RegExp> = [
  /-V\d+$/i,
  /-(?:LS|RS)$/i,
  /-(?:BAR|CNT|DIN)$/i,
  /-\d+(?:\.\d+)?X\d+(?:\.\d+)?$/i,
  /-\d+(?:\.\d+)?$/i,
];

/**
 * Strip size / facing / height suffixes from a seed SKU to find the family stem:
 * `FIN-BRV-ARM-SOF-96X34-LS` → `FIN-BRV-ARM-SOF`.
 */
export function deriveFamilyStem(seedSku: string): string {
  let stem = seedSku.trim().toUpperCase();
  for (let i = 0; i < 6; i++) {
    let changed = false;
    for (const re of TRAILING_RULES) {
      if (re.test(stem)) {
        stem = stem.replace(re, "");
        changed = true;
      }
    }
    if (!changed) break;
  }
  return stem;
}

function digits(n: number | null | undefined): string | null {
  if (n == null || !Number.isFinite(n) || n <= 0) return null;
  return String(Math.round(n));
}

/** `108X34` for rectangles, `48` for round (diameter), null when no usable size. */
export function familyVariantSizeToken(input: {
  widthIn?: number | null;
  depthIn?: number | null;
  diameterIn?: number | null;
}): string | null {
  const dia = digits(input.diameterIn);
  if (dia) return dia;
  const w = digits(input.widthIn);
  const d = digits(input.depthIn);
  if (w && d) return `${w}X${d}`;
  return w ?? null;
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2)));
}

export function familyVariantSizeLabel(input: {
  widthIn?: number | null;
  depthIn?: number | null;
  diameterIn?: number | null;
}): string {
  if (input.diameterIn != null && input.diameterIn > 0) return `${fmt(input.diameterIn)}" Round`;
  if (input.widthIn != null && input.depthIn != null && input.widthIn > 0 && input.depthIn > 0) {
    return `${fmt(input.widthIn)}" × ${fmt(input.depthIn)}"`;
  }
  if (input.widthIn != null && input.widthIn > 0) return `${fmt(input.widthIn)}"`;
  return "";
}

type ConfigPlanItem = { facing: FacingMode; heightMode: HeightMode; label: string | null };

export function configPlanFor(mode: FamilyConfigMode): ConfigPlanItem[] {
  switch (mode) {
    case "ls":
      return [{ facing: "LS", heightMode: "standard", label: "Left-Side" }];
    case "rs":
      return [{ facing: "RS", heightMode: "standard", label: "Right-Side" }];
    case "ls_rs_pair":
      return [
        { facing: "LS", heightMode: "standard", label: "Left-Side" },
        { facing: "RS", heightMode: "standard", label: "Right-Side" },
      ];
    case "counter":
      return [{ facing: "standard", heightMode: "CNT", label: "Counter Height" }];
    case "bar":
      return [{ facing: "standard", heightMode: "BAR", label: "Bar Height" }];
    default:
      return [{ facing: "standard", heightMode: "standard", label: null }];
  }
}

/** Swap the `BAR|CNT|DIN` type-code segment (`FIN-BRK-BAR-TAB`) when minting another height tier. */
function applyHeightToStem(stem: string, heightMode: HeightMode): string {
  if (heightMode !== "BAR" && heightMode !== "CNT" && heightMode !== "DIN") return stem;
  return stem.replace(/^(FIN-[A-Z0-9]+)-(?:BAR|CNT|DIN)-/, `$1-${heightMode}-`);
}

/* ───────────────────────── planning ───────────────────────── */

export type FamilySeedListing = {
  id: string;
  globalSku: string;
  productName: string;
  storefrontDisplayTitle: string | null;
  collectionLabel: string;
  drawingSection: string;
  marketingDescription: string | null;
  constructionDetails: string | null;
  productArchetype: string | null;
  geometryShape: string | null;
  sheetOrder: number;
  aluminumMsrp: string | number | null;
  steelMsrp?: string | number | null;
  assignedAddons: Array<{ addonSku: string; enabled: boolean; priceOverride?: number | null }>;
  model3dMaterialSlots: unknown[];
  tags: string[];
};

export type FamilySeedBundle = {
  listing: FamilySeedListing;
  mapping: {
    category: string;
    attributes: Record<string, unknown>;
    katanaVariantId?: number | null;
  };
  fgc: {
    overallWidthIn?: number | null;
    overallDepthIn?: number | null;
    overallHeightIn?: number | null;
    diameterIn?: number | null;
    netWeightLbs?: number | null;
    seatHeightIn?: number | null;
    backHeightIn?: number | null;
    armHeightIn?: number | null;
    isWebVisible?: boolean | null;
  } | null;
  ship: {
    lengthIn?: number | null;
    widthIn?: number | null;
    heightIn?: number | null;
    weightLb?: number | null;
  } | null;
};

/** Clean base family name inherited from the seed (no dims, facing, brackets, risers/arms). */
export function cleanFamilyNameFromSeed(seed: {
  productName: string;
  storefrontDisplayTitle?: string | null;
}): { familyTitle: string; phrases: string[] } {
  const source = stripFinBrackets(seed.productName) || stripFinBrackets(seed.storefrontDisplayTitle);
  const extracted = extractConfigurationFromTitle(source);
  const familyTitle = deriveCleanFamilyTitle(extracted.cleaned)
    .replace(/\b(?:left|right)[- ]?side(?:\s+facing)?\b/gi, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  return { familyTitle, phrases: extracted.phrases };
}

function productNameFor(
  familyTitle: string,
  phrases: string[],
  input: { widthIn?: number | null; depthIn?: number | null; heightIn?: number | null; diameterIn?: number | null },
  cfg: ConfigPlanItem,
): string {
  const bits: string[] = [familyTitle, ...phrases];
  if (input.diameterIn != null && input.diameterIn > 0) {
    bits.push(`${fmt(input.diameterIn)}" Diameter`);
    if (input.heightIn != null && input.heightIn > 0) bits.push(`x ${fmt(input.heightIn)}"`);
  } else if (input.widthIn != null && input.depthIn != null) {
    let dim = `${fmt(input.widthIn)}" x ${fmt(input.depthIn)}"`;
    if (input.heightIn != null && input.heightIn > 0) dim += ` x ${fmt(input.heightIn)}"`;
    bits.push(dim);
  }
  if (cfg.facing === "LS") bits.push("(Left-Side Facing)");
  if (cfg.facing === "RS") bits.push("(Right-Side Facing)");
  if (cfg.heightMode === "CNT") bits.push("(Counter Height)");
  if (cfg.heightMode === "BAR") bits.push("(Bar Height)");
  return bits.filter(Boolean).join(" ").replace(/\s{2,}/g, " ").trim();
}

/** Minimum identity needed to plan a mint (a Phase1Listing satisfies this). */
export type FamilySeedRef = {
  globalSku: string;
  productName: string;
  storefrontDisplayTitle?: string | null;
};

export type PlanFamilyVariantsResult =
  | { ok: true; variants: PlannedFamilyVariant[]; stem: string; familyKey: string }
  | { ok: false; error: string; collisions?: string[] };

/**
 * Deterministically mint canonical FIN-* SKU(s) + names for a new size / configuration.
 * `existingSkus` / `existingProductNames` are UPPERCASE sets of every live SKU / name so the
 * guard can refuse duplicates (never silently suffixing `-V2`).
 */
export function planFamilyVariants(
  seed: FamilySeedRef,
  input: Pick<
    AddFamilyVariantInput,
    "widthIn" | "depthIn" | "heightIn" | "diameterIn" | "configMode" | "customSkuOverride"
  >,
  existing: { skus: ReadonlySet<string>; productNames?: ReadonlySet<string> },
): PlanFamilyVariantsResult {
  const sizeToken = familyVariantSizeToken(input);
  if (!sizeToken) {
    return { ok: false, error: "Enter a width × depth (or a diameter) for the new size." };
  }
  const stem = deriveFamilyStem(seed.globalSku);
  if (!stem.startsWith("FIN-")) {
    return { ok: false, error: `Seed ${seed.globalSku} is not a canonical FIN-* SKU.` };
  }
  const { familyTitle, phrases } = cleanFamilyNameFromSeed(seed);
  if (!familyTitle) return { ok: false, error: "Could not derive a clean family name from the seed." };

  const plan = configPlanFor(input.configMode);
  const custom = input.customSkuOverride?.trim().toUpperCase() || null;
  if (custom && !/^FIN-[A-Z0-9]+(?:-[A-Z0-9.]+)+$/.test(custom)) {
    return { ok: false, error: "Custom SKU must look like FIN-XXX-XXX-108X34." };
  }

  const variants: PlannedFamilyVariant[] = [];
  const seen = new Set<string>();
  for (const cfg of plan) {
    const heightStem = applyHeightToStem(stem, cfg.heightMode);
    // Reuse the canonical engine for suffix rules: stem + size + (-LS|-RS|-BAR|-CNT).
    const suffix: string[] = [];
    if (cfg.facing === "LS" || cfg.facing === "RS") suffix.push(cfg.facing);
    if (cfg.heightMode === "BAR" || cfg.heightMode === "CNT" || cfg.heightMode === "DIN") {
      suffix.push(cfg.heightMode);
    }
    const generated = [heightStem, sizeToken, ...suffix].join("-");
    let sku = generated;
    if (custom) {
      const facingTag = cfg.facing === "LS" || cfg.facing === "RS" ? `-${cfg.facing}` : "";
      sku = plan.length > 1 ? `${custom.replace(/-(?:LS|RS)$/i, "")}${facingTag}` : custom;
    }
    if (seen.has(sku)) return { ok: false, error: `Duplicate SKU in request: ${sku}` };
    seen.add(sku);

    const productName = productNameFor(familyTitle, phrases, input, cfg);
    variants.push({
      sku,
      facing: cfg.facing,
      heightMode: cfg.heightMode,
      configLabel: cfg.label,
      sizeLabel: familyVariantSizeLabel(input),
      productName,
      storefrontDisplayTitle: deriveStorefrontDisplayTitle(productName) || productName,
    });
  }

  const collisions = variants
    .filter(
      (v) =>
        existing.skus.has(v.sku.toUpperCase()) ||
        existing.productNames?.has(v.productName.toUpperCase()),
    )
    .map((v) => v.sku);
  if (collisions.length) {
    return {
      ok: false,
      error: `SKU already exists: ${collisions.join(", ")}. Pick a different size or edit the code.`,
      collisions,
    };
  }

  return {
    ok: true,
    variants,
    stem,
    familyKey: websiteFamilyKeyFor({
      globalSku: seed.globalSku,
      productName: seed.productName,
      storefrontDisplayTitle: seed.storefrontDisplayTitle,
    }),
  };
}

/** Live preview helper for the modal (no collision data). */
export function previewFamilyVariantSkus(
  seed: FamilySeedRef,
  input: Pick<
    AddFamilyVariantInput,
    "widthIn" | "depthIn" | "heightIn" | "diameterIn" | "configMode" | "customSkuOverride"
  >,
): string[] {
  const res = planFamilyVariants(seed, input, { skus: new Set() });
  return res.ok ? res.variants.map((v) => v.sku) : [];
}

/* ───────────────────────── row payloads (inheritance) ───────────────────────── */

const PER_SKU_ATTRIBUTE_KEYS = [
  "_ccpatio_katana_variant_id",
  "katana_variant_id",
  "size_label",
  "config_pill",
  "mia_phase1_approved",
];

export type FamilyVariantRowPayload = {
  sku: string;
  skuMapping: {
    global_sku: string;
    product_origin: "manufactured";
    category: string;
    item_type: "finished_good";
    original_name: string;
    source_file: string;
    is_active: true;
    sync_to_woo: true;
    attributes: Record<string, unknown>;
    katana_variant_id: number | null;
    katana_matched_sku: string | null;
    katana_matched_name: string | null;
  };
  finishedGood: {
    global_sku: string;
    msrp: string | null;
    length: string | null;
    depth: string | null;
    height: string | null;
    description: string | null;
    is_web_visible: boolean;
    overall_width_in: string | null;
    overall_depth_in: string | null;
    overall_height_in: string | null;
    diameter_in: string | null;
    net_weight_lbs: string | null;
    seat_height_in: string | null;
    back_height_in: string | null;
    arm_height_in: string | null;
    sit_height: string | null;
    back_height: string | null;
    operator_locked_fields: string[];
  };
  shipProfile: {
    global_sku: string;
    length_in: string | null;
    width_in: string | null;
    height_in: string | null;
    weight_lb: string | null;
    freight_auto_derived: true;
  };
  logisticsProfile: {
    katana_variant_id: number;
    variant_sku: string;
    length_in: string | null;
    width_in: string | null;
    height_in: string | null;
    weight_lb: string | null;
  } | null;
  listing: {
    global_sku: string;
    woo_sku: string;
    product_name: string;
    storefront_display_title: string;
    collection_label: string;
    drawing_section: string;
    marketing_description: string | null;
    construction_details: string | null;
    product_archetype: string | null;
    geometry_shape: string | null;
    aluminum_msrp: string | null;
    sheet_order: number;
    assigned_addons: FamilySeedListing["assignedAddons"];
    model_3d_material_slots: unknown[];
    tags: string[];
    operator_locked_fields: string[];
  };
};

const LOCKED_FIELDS = [
  "storefront_display_title",
  "overall_width_in",
  "overall_depth_in",
  "overall_height_in",
  "net_weight_lbs",
  "aluminum_msrp",
];

function fmtText(n: number | null | undefined): string | null {
  if (n == null || !Number.isFinite(n) || n <= 0) return null;
  return `${Math.round(n * 10) / 10}"`;
}

function numStr(n: number | null | undefined): string | null {
  return n == null || !Number.isFinite(n) || n <= 0 ? null : String(n);
}

/** Build every insert payload for the minted variants, inheriting the seed's family traits. */
export function buildFamilyVariantRowPayloads(
  seed: FamilySeedBundle,
  input: AddFamilyVariantInput,
  variants: PlannedFamilyVariant[],
): FamilyVariantRowPayload[] {
  const seedW = seed.fgc?.overallWidthIn ?? null;
  const seedD = seed.fgc?.overallDepthIn ?? null;
  const seedWeight = seed.fgc?.netWeightLbs ?? null;
  const newW = input.diameterIn && input.diameterIn > 0 ? input.diameterIn : (input.widthIn ?? null);
  const newD = input.diameterIn && input.diameterIn > 0 ? input.diameterIn : (input.depthIn ?? null);
  // Estimate weight by footprint-area ratio when the seed has a known weight.
  const netWeight =
    seedWeight && seedW && seedD && newW && newD
      ? Math.round(seedWeight * ((newW * newD) / (seedW * seedD)))
      : null;
  const height = input.heightIn && input.heightIn > 0 ? input.heightIn : (seed.fgc?.overallHeightIn ?? null);
  // Inherit SH / BH fabrication specs from seed (Counter/Bar modes override SH).
  const seatHeight =
    input.configMode === "counter"
      ? 24
      : input.configMode === "bar"
        ? 30
        : (seed.fgc?.seatHeightIn ?? null);
  const backHeight = seed.fgc?.backHeightIn ?? null;
  const armHeight = seed.fgc?.armHeightIn ?? null;

  const freight = deriveFreightFromBuildDims({
    overallWidthIn: newW,
    overallDepthIn: newD,
    overallHeightIn: height,
    diameterIn: input.diameterIn && input.diameterIn > 0 ? input.diameterIn : null,
    netWeightLbs: netWeight,
  });
  const katanaId =
    input.katanaVariantId != null && String(input.katanaVariantId).trim() !== ""
      ? Number(input.katanaVariantId)
      : null;
  const katanaIdOk = katanaId != null && Number.isFinite(katanaId) ? katanaId : null;
  const baseAttrs: Record<string, unknown> = { ...seed.mapping.attributes };
  for (const k of PER_SKU_ATTRIBUTE_KEYS) delete baseAttrs[k];

  return variants.map((v, i) => {
    const attributes: Record<string, unknown> = {
      ...baseAttrs, // keeps surface_profile + every other family trait
      size_label: v.sizeLabel,
      ...(v.configLabel ? { config_pill: v.configLabel } : {}),
      mia_phase1_approved: true,
      family_variant_seed_sku: seed.listing.globalSku,
      ...(katanaIdOk != null && variants.length === 1
        ? { _ccpatio_katana_variant_id: String(katanaIdOk) }
        : {}),
    };
    // A single Katana variant id can only bind one SKU — never fan it across a LS/RS pair.
    const bindKatana = katanaIdOk != null && variants.length === 1;
    return {
      sku: v.sku,
      skuMapping: {
        global_sku: v.sku,
        product_origin: "manufactured",
        category: seed.mapping.category || seed.listing.collectionLabel,
        item_type: "finished_good",
        original_name: v.productName,
        source_file: "family-variant-builder",
        is_active: true,
        sync_to_woo: true,
        attributes,
        katana_variant_id: bindKatana ? katanaIdOk : null,
        katana_matched_sku: bindKatana ? (input.katanaMatchedSku ?? null) : null,
        katana_matched_name: bindKatana ? (input.katanaMatchedName ?? null) : null,
      },
      finishedGood: {
        global_sku: v.sku,
        msrp: input.aluminumMsrp != null ? String(input.aluminumMsrp) : null,
        length: fmtText(newW),
        depth: fmtText(newD),
        height: fmtText(height),
        description: seed.listing.marketingDescription,
        is_web_visible: seed.fgc?.isWebVisible ?? true,
        overall_width_in: numStr(newW),
        overall_depth_in: numStr(newD),
        overall_height_in: numStr(height),
        diameter_in: numStr(input.diameterIn),
        net_weight_lbs: numStr(netWeight),
        seat_height_in: numStr(seatHeight),
        back_height_in: numStr(backHeight),
        arm_height_in: numStr(armHeight),
        sit_height: fmtText(seatHeight),
        back_height: fmtText(backHeight),
        operator_locked_fields: LOCKED_FIELDS,
      },
      shipProfile: {
        global_sku: v.sku,
        length_in: numStr(freight.lengthIn),
        width_in: numStr(freight.widthIn),
        height_in: numStr(freight.heightIn),
        weight_lb: numStr(freight.weightLb),
        freight_auto_derived: true,
      },
      logisticsProfile: bindKatana
        ? {
            katana_variant_id: katanaIdOk!,
            variant_sku: v.sku,
            length_in: numStr(freight.lengthIn),
            width_in: numStr(freight.widthIn),
            height_in: numStr(freight.heightIn),
            weight_lb: numStr(freight.weightLb),
          }
        : null,
      listing: {
        global_sku: v.sku,
        woo_sku: v.sku,
        product_name: v.productName,
        storefront_display_title: v.storefrontDisplayTitle,
        collection_label: seed.listing.collectionLabel,
        drawing_section: seed.listing.drawingSection,
        marketing_description: seed.listing.marketingDescription,
        construction_details: seed.listing.constructionDetails,
        product_archetype: seed.listing.productArchetype,
        geometry_shape:
          input.diameterIn && input.diameterIn > 0 ? "round" : seed.listing.geometryShape,
        aluminum_msrp: input.aluminumMsrp != null ? String(input.aluminumMsrp) : null,
        sheet_order: seed.listing.sheetOrder + 1 + i,
        assigned_addons: seed.listing.assignedAddons,
        model_3d_material_slots: seed.listing.model3dMaterialSlots,
        tags: Array.from(
          new Set([
            ...seed.listing.tags.filter((t) => !/["×]/.test(t)),
            "family-variant-builder",
            ...(v.configLabel ? [v.configLabel] : []),
          ]),
        ),
        operator_locked_fields: LOCKED_FIELDS,
      },
    };
  });
}

/** Modal header pill: `Collection · Surface Profile · Inherited Add-Ons`. */
export function inheritedFamilySummary(input: {
  collectionLabel: string | null | undefined;
  surfaceProfile: string | null | undefined;
  assignedAddons: Array<{ addonSku: string; enabled: boolean }> | null | undefined;
}): string {
  const addons = (input.assignedAddons ?? []).filter((a) => a.enabled !== false);
  const surface = input.surfaceProfile?.trim()
    ? input.surfaceProfile.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
    : "Surface not set";
  return [
    input.collectionLabel?.trim() || "No collection",
    surface,
    addons.length ? `${addons.length} add-on${addons.length === 1 ? "" : "s"}` : "No add-ons",
  ].join(" · ");
}

/** Suggested starting MSRP: the seed's own price, else the highest sibling price. */
export function suggestStartingMsrp(
  seedPrice: number | null | undefined,
  siblingPrices: Array<number | null | undefined>,
): number | null {
  if (seedPrice != null && seedPrice > 0) return seedPrice;
  const prices = siblingPrices.filter((p): p is number => p != null && p > 0);
  return prices.length ? Math.max(...prices) : null;
}

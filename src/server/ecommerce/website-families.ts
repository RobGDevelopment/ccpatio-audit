/**
 * Visual Website Family nesting for GHL Tab 3 + PrimeView Products tab.
 * Groups canonical FIN-* SKUs under clean storefront family parents with
 * Size / Configuration variation previews (1:1 LS/RS safety).
 *
 * Strike J axis model:
 *   - SIZE          = physical footprint only (`W" × D"`, length `72"`, or `48" Round`).
 *   - CONFIGURATION = structural orientation / height tier / riser / arms style
 *                     (`Left-Side`, `Counter Height`, `With 4" Risers`, `Armless`).
 *   A product with no second structural axis NEVER copies its size into configuration.
 */

import {
  deriveCleanFamilyTitle,
  normalizeSizeChildDisplayTitle,
  parseConfigFromRawTitle,
} from "@/server/ecommerce/title-clean";
import { stripFacingSuffix, facingSuffix } from "@/server/ecommerce/grouped-sku-resolve";
import { resolveSizeFamilyKey } from "@/server/ecommerce/woo-size-family-membership-pure";
import {
  formatSectionalSetBadge,
  readSectionalBundleFromListingMeta,
  type SectionalBundleConfig,
} from "@/server/ecommerce/sectional-bundle-pure";
import {
  ecommerceFinishBySku,
  resolveEcommerceFinishSku,
} from "@/server/ecommerce/ecommerce-32-finish-roster";

export type FamilyAxisMode =
  /** Exactly one SKU: static spec pill, no dropdowns. */
  | "simple"
  /** 2+ distinct sizes, ≤1 configuration: SIZE dropdown only. */
  | "size_only"
  /** ≤1 size, 2+ distinct configurations: CONFIGURATION dropdown only. */
  | "config_only"
  /** 2+ sizes AND 2+ configurations: both dropdowns. */
  | "two_axis"
  /** Several SKUs but no distinguishing axis (data needs attention). */
  | "none";

export type WebsiteFamilyChild = {
  globalSku: string;
  wooSku: string | null;
  storefrontDisplayTitle: string;
  /** Legacy pill (facing → size). Prefer `configurationLabel` / `sizeConfigLabel`. */
  configPill: string | null;
  /** Physical footprint only (never includes configuration words). */
  sizeLabel: string | null;
  facingLabel: string | null;
  /** Structural axis only: facing / height tier / risers / arms. Null when there is none. */
  configurationLabel?: string | null;
  /** Combined `SIZE / CONFIG` label for the child table (e.g. `84" · Left-Side`). */
  sizeConfigLabel?: string | null;
  aluminumMsrp: number | null;
  aluminumMsrpLabel: string | null;
  katanaVariantId: string | null;
  katanaMatchedSku?: string | null;
  katanaMatchedName?: string | null;
  buildDimsLabel: string | null;
  /** Real crated pallet / carton dims (catalog_ship_profiles) — never the raw build dims. */
  crateDimsLabel: string | null;
  hasMedia: boolean;
  imageUrl?: string | null;
  model3dGlbUrl?: string | null;
  miaApproved: boolean;
  listingId: string | null;
  sectionalBundle?: SectionalBundleConfig | null;
  sectionalSetBadge?: string | null;
};

export type WebsiteFamilyCard = {
  familyKey: string;
  familyTitle: string;
  productKind: "variable_parent" | "simple";
  variationSummary: string;
  sizeOptions: string[];
  configurationOptions: string[];
  /** Which header controls to render. */
  axisMode?: FamilyAxisMode;
  /** Static spec pill for a 1-SKU Simple Product (`48" × 34" × 31"`). */
  specLabel?: string | null;
  childCount: number;
  certifiedCount: number;
  readinessLabel: string;
  children: WebsiteFamilyChild[];
  sectionalSetBadge?: string | null;
};

export type WebsiteFamilySourceRow = {
  id?: string | null;
  globalSku: string;
  wooSku?: string | null;
  productName: string;
  storefrontDisplayTitle?: string | null;
  aluminumMsrpValue?: number | null;
  aluminumMsrp?: string | null;
  attributes?: Record<string, unknown> | null;
  model3dMaterialSlots?: unknown[] | null;
  sectionalBundle?: SectionalBundleConfig | null;
  hubWeight?: number | string | null;
  hubLength?: number | string | null;
  hubDepth?: number | string | null;
  hubHeight?: number | string | null;
  overallWidthIn?: number | string | null;
  overallDepthIn?: number | string | null;
  overallHeightIn?: number | string | null;
  diameterIn?: number | string | null;
  /** Crated pallet / carton dims from `catalog_ship_profiles`. */
  shipLengthIn?: number | string | null;
  shipWidthIn?: number | string | null;
  shipHeightIn?: number | string | null;
  shipWeightLb?: number | string | null;
  /** Optional pre-formatted overrides (server-hydrated). */
  buildDimsLabel?: string | null;
  crateDimsLabel?: string | null;
  imageUrl?: string | null;
  model3dGlbUrl?: string | null;
  miaApproved?: boolean | null;
  katanaVariantId?: string | number | null;
  katanaMatchedSku?: string | null;
  katanaMatchedName?: string | null;
  collectionLabel?: string | null;
};

/* ───────────────────────── [FIN-…] bracket scrub ───────────────────────── */

/** Case-insensitive `[FIN-…]` / `[Fin-…]` / `[fin-…]` memo bracket. */
export const FIN_BRACKET_RE = /\[fin-[^\]]*\]/gi;

/** Remove every `[FIN-…]` bracket (any casing) and collapse whitespace. */
export function stripFinBrackets(text: string | null | undefined): string {
  return (text ?? "").replace(FIN_BRACKET_RE, " ").replace(/\s{2,}/g, " ").trim();
}

/* ───────────────────────── number / dimension helpers ───────────────────────── */

function toNum(v: number | string | null | undefined): number | null {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[^\d.]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2)));
}

/** `48" × 34" × 31"` — null when nothing numeric is known. */
export function formatBuildDims(input: {
  width?: number | string | null;
  depth?: number | string | null;
  height?: number | string | null;
  diameter?: number | string | null;
}): string | null {
  const w = toNum(input.width);
  const d = toNum(input.depth);
  const h = toNum(input.height);
  const dia = toNum(input.diameter);
  if (dia != null) return h != null ? `Ø ${fmt(dia)}" × ${fmt(h)}"` : `Ø ${fmt(dia)}"`;
  const parts = [w, d, h].filter((x): x is number => x != null);
  if (parts.length === 0) return null;
  return parts.map((p) => `${fmt(p)}"`).join(" × ");
}

/** `72" × 22" × 18" · 140 lbs` — real crate/pallet dims, null when no ship profile. */
export function formatCrateDims(input: {
  length?: number | string | null;
  width?: number | string | null;
  height?: number | string | null;
  weightLb?: number | string | null;
}): string | null {
  const dims = formatBuildDims({
    width: input.length,
    depth: input.width,
    height: input.height,
  });
  if (!dims) return null;
  const wt = toNum(input.weightLb);
  return wt != null ? `${dims} · ${fmt(wt)} lbs` : dims;
}

/** Footprint-only size label from a parsed `W" × D" × H"` string. */
export function footprintFromSizeLabel(size: string | null | undefined): string | null {
  if (!size) return null;
  const nums = Array.from(size.matchAll(/(\d+(?:\.\d+)?)\s*"/g)).map((m) => m[1]!);
  if (nums.length >= 2) return `${nums[0]}" × ${nums[1]}"`;
  if (nums.length === 1) return `${nums[0]}"`;
  return size.trim() || null;
}

/* ───────────────────────── configuration extraction ───────────────────────── */

const RISER_NUM_RE = /,?\s*\b(?:W\/|WITH)\s*(\d+(?:\.\d+)?)\s*"?\s*RISERS?\b/i;
const RISER_YES_RE = /,?\s*\b(?:W\/|WITH)\s+RISERS?\b/i;
const RISER_NO_RE = /,?\s*\b(?:W\/NO|W\/O|WITHOUT|NO)\s+RISERS?\b/i;
const ARMS_NO_RE = /,?\s*\b(?:W\/NO|W\/O|WITHOUT)\s+ARMS\b/i;
const ARMS_YES_RE = /,?\s*\b(?:W\/|WITH)\s*ARMS\b/i;

export type ExtractedConfiguration = {
  /** Raw title with riser / arms phrases removed (so `4"` is not mistaken for a size). */
  cleaned: string;
  /** Structural phrases (risers, arms) pulled out of the title. */
  phrases: string[];
};

/**
 * Pull riser / arms structural phrases out of a raw title BEFORE dimension parsing so
 * `LAYLO LOUNGER W/4" RISERS` is a configuration (`With 4" Risers`), not a `4"` size.
 */
export function extractConfigurationFromTitle(raw: string): ExtractedConfiguration {
  let work = stripFinBrackets(raw);
  const phrases: string[] = [];
  const take = (re: RegExp, label: (m: RegExpExecArray) => string) => {
    const m = re.exec(work);
    if (!m) return;
    phrases.push(label(m));
    work = work.replace(re, " ");
  };
  take(RISER_NUM_RE, (m) => `With ${m[1]}" Risers`);
  take(RISER_NO_RE, () => "No Risers");
  take(RISER_YES_RE, () => "With Risers");
  take(ARMS_NO_RE, () => "Armless");
  take(ARMS_YES_RE, () => "With Arms");
  return { cleaned: work.replace(/\s{2,}/g, " ").replace(/\s+,/g, ",").trim(), phrases };
}

function stripFacingWords(title: string): string {
  return title
    .replace(/\b(?:left|right)[- ]?side(?:\s+facing)?\b/gi, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** Shared Website Family bucket key (LS/RS siblings and size variants nest together). */
export function websiteFamilyKeyFor(
  row: Pick<
    WebsiteFamilySourceRow,
    "globalSku" | "productName" | "storefrontDisplayTitle" | "attributes"
  >,
): string {
  return resolveSizeFamilyKey({
    attributes: row.attributes,
    heuristicFamilyKey: familyKeyFor(row as WebsiteFamilySourceRow),
  });
}

function cleanSource(row: Pick<WebsiteFamilySourceRow, "productName" | "storefrontDisplayTitle">) {
  const product = stripFinBrackets(row.productName);
  const storefront = stripFinBrackets(row.storefrontDisplayTitle);
  return (product || storefront).trim();
}

function familyKeyFor(row: WebsiteFamilySourceRow): string {
  // Always derive a clean family key (strip dims / facing / brackets / riser+arms phrases) so
  // seeded titles like "Bravada Ottoman 22x42" and "Bravada Ottoman 32x32" nest under one parent.
  const source = extractConfigurationFromTitle(cleanSource(row)).cleaned;
  const parsed = parseConfigFromRawTitle(source);
  const base = stripFacingWords(
    parsed.familyTitle || deriveCleanFamilyTitle(source) || stripFacingSuffix(row.globalSku),
  );
  return base
    .toLowerCase()
    .replace(/\blay['’]d\b/g, "laylo")
    .replace(/\s+/g, " ")
    .trim();
}

const ARMLESS_CHAIR_OR_STOOL_SKU_RE = /(?:^|-)(?:DIN-CHA|BST)-(?:1[6-9]|20)X\d+(?:-|$)/i;
const TITLE_WITH_ARMS_RE = /\b(?:w\/|with)\s*(?:[a-z]+\s+)*arms?\b/i;
const TITLE_ARMLESS_RE = /\b(?:armless|(?:w\/no|w\/o|without|no)\s+arms?)\b/i;

/**
 * R4 P2-2: Detect when a stale `storefront_display_title` claims `"With Arms"`
 * while the canonical SKU width (`19X23` armless dining chair / barstool) and
 * ERP `productName` indicate an armless variant (e.g. `FIN-OCN-DIN-CHA-19X23`).
 */
export function detectSkuTitleArmMismatch(input: {
  globalSku: string;
  productName?: string | null;
  storefrontDisplayTitle?: string | null;
}): { mismatched: boolean; cleanedTitle: string | null } {
  const sku = (input.globalSku ?? "").trim().toUpperCase();
  const erp = stripFinBrackets(input.productName);
  const display = stripFinBrackets(input.storefrontDisplayTitle);
  if (!display || !TITLE_WITH_ARMS_RE.test(display)) {
    return { mismatched: false, cleanedTitle: null };
  }
  const erpHasArms = TITLE_WITH_ARMS_RE.test(erp) || /(?:^|-)WARMS?(?:-|$)/.test(sku);
  if (erpHasArms) {
    return { mismatched: false, cleanedTitle: null };
  }
  const erpExplicitArmless = TITLE_ARMLESS_RE.test(erp);
  const skuNarrowArmless = ARMLESS_CHAIR_OR_STOOL_SKU_RE.test(sku);
  if (!erpExplicitArmless && !skuNarrowArmless) {
    return { mismatched: false, cleanedTitle: null };
  }
  const cleanedTitle = display
    .replace(/,?\s*\b(?:w\/|with)\s*(?:[a-z]+\s+)*arms?\b/gi, " ")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([,)])/g, "$1")
    .trim();
  return {
    mismatched: Boolean(cleanedTitle && cleanedTitle !== display),
    cleanedTitle: cleanedTitle || null,
  };
}

/**
 * R3 P1-1 & R4 P2-2: Structural configuration discriminator for family copy alignment and
 * sibling copy propagation. Keeps Woo parent variation grouping intact where
 * appropriate, while preventing structural config variants (`4" Risers` vs
 * `No Risers`, `With Arms` vs armless, `Backless` vs `With Back`) from
 * cross-seeding or overwriting each other's copy.
 *
 * Derives structural modifiers primarily from `globalSku` + ERP `productName` so
 * a stale `storefrontDisplayTitle` (e.g. `"With Arms"` on `FIN-OCN-DIN-CHA-19X23`)
 * cannot misclassify an armless SKU into the `with-arms` copy group.
 */
export function copyConfigurationSubKeyFor(input: {
  globalSku: string;
  productName?: string | null;
  storefrontDisplayTitle?: string | null;
}): string {
  const sku = (input.globalSku ?? "").trim().toUpperCase();
  const erpText = stripFinBrackets(input.productName);
  const displayText = stripFinBrackets(input.storefrontDisplayTitle);
  const hasErpText = erpText.length > 0;

  const parts: string[] = [];

  // 1. Risers vs No Risers (e.g. FIN-TJM-MIS-LAYLO-4R vs FIN-TJM-MIS-LAYLO-NR)
  // Derive primarily from globalSku + ERP productName; fall back to displayTitle only if ERP omits risers.
  const riserSkuMatch = sku.match(/(?:^|-)(\d+)R(?:-|$)/);
  const riserErpNumMatch = erpText.match(
    /\b(?:w\/|with)\s*(\d+(?:\.\d+)?)\s*(?:"|'|in\.?)?\s*risers?\b/i,
  );
  const riserDisplayNumMatch = displayText.match(
    /\b(?:w\/|with)\s*(\d+(?:\.\d+)?)\s*(?:"|'|in\.?)?\s*risers?\b/i,
  );
  if (
    /(?:^|-)NR(?:-|$)/.test(sku) ||
    /\b(?:w\/no|w\/o|without|no)\s+risers?\b/i.test(erpText)
  ) {
    parts.push("no-risers");
  } else if (riserSkuMatch || riserErpNumMatch) {
    const height = riserSkuMatch?.[1] ?? riserErpNumMatch?.[1] ?? "";
    parts.push(height ? `risers-${height}` : "risers");
  } else if (/\b(?:w\/|with)\s+risers?\b/i.test(erpText)) {
    parts.push("risers");
  } else if (/\b(?:w\/no|w\/o|without|no)\s+risers?\b/i.test(displayText)) {
    parts.push("no-risers");
  } else if (riserDisplayNumMatch) {
    const height = riserDisplayNumMatch[1] ?? "";
    parts.push(height ? `risers-${height}` : "risers");
  } else if (/\b(?:w\/|with)\s+risers?\b/i.test(displayText)) {
    parts.push("risers");
  }

  // 2. With Arms vs Armless (e.g. Taylor Chair / Barstool 24X23 w/ARMS vs armless 19X23)
  // Derive primarily from globalSku + ERP productName; NEVER let a stale displayTitle `"With Arms"`
  // override a non-arms ERP productName or narrow armless SKU (e.g. FIN-OCN-DIN-CHA-19X23).
  if (TITLE_ARMLESS_RE.test(erpText)) {
    parts.push("armless");
  } else if (TITLE_WITH_ARMS_RE.test(erpText) || /(?:^|-)WARMS?(?:-|$)/.test(sku)) {
    parts.push("with-arms");
  } else if (TITLE_ARMLESS_RE.test(displayText)) {
    parts.push("armless");
  } else if (
    TITLE_WITH_ARMS_RE.test(displayText) &&
    !hasErpText &&
    !ARMLESS_CHAIR_OR_STOOL_SKU_RE.test(sku)
  ) {
    parts.push("with-arms");
  }

  // 3. Backless / Half-Back vs With Back
  const backSource = hasErpText ? `${erpText} ${displayText}`.trim() : displayText;
  if (
    /\b(?:backless|(?:w\/no|w\/o|without|no)\s+back)\b/i.test(erpText) ||
    /(?:^|-)(?:BACKLESS|BKL)(?:-|$)/.test(sku)
  ) {
    parts.push("backless");
  } else if (
    /\bhalf[- ]?back\b/i.test(erpText) ||
    /(?:^|-)HALFBACK(?:-|$)/.test(sku)
  ) {
    parts.push("half-back");
  } else if (/\b(?:w\/|with)\s*(?:full\s+)?back\b/i.test(erpText)) {
    parts.push("with-back");
  } else if (/\b(?:backless|(?:w\/no|w\/o|without|no)\s+back)\b/i.test(backSource)) {
    parts.push("backless");
  } else if (/\bhalf[- ]?back\b/i.test(backSource)) {
    parts.push("half-back");
  } else if (/\b(?:w\/|with)\s*(?:full\s+)?back\b/i.test(backSource)) {
    parts.push("with-back");
  }

  return parts.join("|");
}

/* ───────────────────────── child derivation ───────────────────────── */

type ChildDraft = {
  child: WebsiteFamilyChild;
  heightIn: number | null;
};

function titleCaseHeightTier(label: string | null): string | null {
  return label ? label.replace(/\s+/g, " ").trim() : null;
}

function deriveChild(row: WebsiteFamilySourceRow): ChildDraft {
  const attrs = (row.attributes ?? {}) as Record<string, unknown>;
  const rawSource = cleanSource(row);
  const normalizedTitle = normalizeSizeChildDisplayTitle({
    globalSku: row.globalSku,
    title: stripFinBrackets(row.storefrontDisplayTitle) || rawSource,
    productName: stripFinBrackets(row.productName),
    widthIn: row.overallWidthIn ?? row.hubLength,
    depthIn: row.overallDepthIn ?? row.hubDepth,
    diameterIn: row.diameterIn,
  });
  const source = normalizedTitle.titleHadMismatchedSize
    ? normalizedTitle.displayTitle
    : rawSource;
  const extracted = extractConfigurationFromTitle(source);
  const parsed = parseConfigFromRawTitle(extracted.cleaned);

  const sku = facingSuffix(row.globalSku);
  const facing =
    parsed.facingLabel || (sku === "LS" ? "Left-Side" : sku === "RS" ? "Right-Side" : null);

  // ── SIZE: physical footprint only ──
  const widthN = toNum(row.overallWidthIn);
  const depthN = toNum(row.overallDepthIn);
  const diameterN = toNum(row.diameterIn);
  let sizeLabel: string | null = null;
  if (parsed.diameterLabel) {
    sizeLabel = parsed.diameterLabel.startsWith("Ø")
      ? parsed.diameterLabel
      : `${parsed.diameterLabel.replace(/"$/, "")}" Round`;
  } else if (parsed.sizeLabel) {
    sizeLabel = footprintFromSizeLabel(parsed.sizeLabel);
  } else if (diameterN != null) {
    sizeLabel = `${fmt(diameterN)}" Round`;
  } else if (widthN != null && depthN != null) {
    sizeLabel = `${fmt(widthN)}" × ${fmt(depthN)}"`;
  } else if (typeof attrs.size_label === "string" && attrs.size_label.trim()) {
    sizeLabel = footprintFromSizeLabel(attrs.size_label);
  } else if (normalizedTitle.skuPrimarySizeIn != null) {
    sizeLabel = `${fmt(normalizedTitle.skuPrimarySizeIn)}"`;
  }

  // ── CONFIGURATION: structural axis only (never the size) ──
  const configParts = [
    facing,
    titleCaseHeightTier(parsed.heightTierLabel),
    ...extracted.phrases,
  ].filter((p): p is string => Boolean(p));
  const configurationLabel = configParts.length ? configParts.join(" · ") : null;

  const configPill =
    (typeof attrs.config_pill === "string" && attrs.config_pill) ||
    facing ||
    sizeLabel ||
    null;

  const buildDimsLabel =
    row.buildDimsLabel?.trim() ||
    formatBuildDims({
      width: row.overallWidthIn,
      depth: row.overallDepthIn,
      height: row.overallHeightIn,
      diameter: row.diameterIn,
    }) ||
    formatBuildDims({ width: row.hubLength, depth: row.hubDepth, height: row.hubHeight });

  const crateDimsLabel =
    row.crateDimsLabel?.trim() ||
    formatCrateDims({
      length: row.shipLengthIn,
      width: row.shipWidthIn,
      height: row.shipHeightIn,
      weightLb: row.shipWeightLb,
    });

  const katanaVariantRaw =
    row.katanaVariantId ??
    (typeof attrs._ccpatio_katana_variant_id === "string"
      ? attrs._ccpatio_katana_variant_id
      : typeof attrs.katana_variant_id === "string"
        ? attrs.katana_variant_id
        : null);

  const sectionalBundle =
    row.sectionalBundle ??
    readSectionalBundleFromListingMeta(row.model3dMaterialSlots);
  const sectionalSetBadge = formatSectionalSetBadge(sectionalBundle);

  const child: WebsiteFamilyChild = {
    globalSku: row.globalSku,
    wooSku: row.wooSku ?? null,
    storefrontDisplayTitle:
      (normalizedTitle.titleHadMismatchedSize
        ? normalizedTitle.displayTitle
        : stripFinBrackets(row.storefrontDisplayTitle)) ||
      deriveCleanFamilyTitle(stripFinBrackets(row.productName)) ||
      stripFinBrackets(row.productName),
    configPill,
    sizeLabel,
    facingLabel: facing,
    configurationLabel,
    sizeConfigLabel: [sizeLabel, configurationLabel].filter(Boolean).join(" · ") || null,
    aluminumMsrp: row.aluminumMsrpValue ?? null,
    aluminumMsrpLabel: row.aluminumMsrp ?? null,
    katanaVariantId: katanaVariantRaw == null ? null : String(katanaVariantRaw),
    katanaMatchedSku: row.katanaMatchedSku ?? null,
    katanaMatchedName: row.katanaMatchedName ?? null,
    buildDimsLabel,
    crateDimsLabel,
    hasMedia: Boolean(row.imageUrl || row.model3dGlbUrl),
    imageUrl: row.imageUrl ?? null,
    model3dGlbUrl: row.model3dGlbUrl ?? null,
    miaApproved: Boolean(row.miaApproved),
    listingId: row.id ?? null,
    sectionalBundle,
    sectionalSetBadge,
  };
  const heightN = toNum(row.overallHeightIn) ?? toNum(row.hubHeight);
  return { child, heightIn: heightN };
}

function sizeSortKey(label: string): [number, number, string] {
  const nums = Array.from(label.matchAll(/(\d+(?:\.\d+)?)/g)).map((m) => Number(m[1]));
  return [nums[0] ?? Number.POSITIVE_INFINITY, nums[1] ?? 0, label];
}

export function compareSizeLabels(a: string, b: string): number {
  const ka = sizeSortKey(a);
  const kb = sizeSortKey(b);
  return ka[0] - kb[0] || ka[1] - kb[1] || ka[2].localeCompare(kb[2]);
}

/** Decide which header controls a family card shows. */
export function familyAxisMode(
  childCount: number,
  distinctSizes: number,
  distinctConfigs: number,
): FamilyAxisMode {
  if (childCount <= 1) return "simple";
  if (distinctSizes >= 2 && distinctConfigs >= 2) return "two_axis";
  if (distinctSizes >= 2) return "size_only";
  if (distinctConfigs >= 2) return "config_only";
  return "none";
}

/** Woo variation-axis attribute display names (emit only when option count >= 2). */
export const WOO_VARIATION_AXIS_ATTRIBUTE_NAMES = [
  "Select Size",
  "Select Facing",
  "Select Configuration",
] as const;

export type WooVariationAxisAttributeName =
  (typeof WOO_VARIATION_AXIS_ATTRIBUTE_NAMES)[number];

/**
 * Woo / pull-feed dropdown axes for a family.
 * - Size-only families never emit a Configuration dropdown (even if every child shares one label like "Armless").
 * - Single-option axes are suppressed (1 size or 1 config → no Select * dropdown).
 * - Facing still emits when 2+ options exist.
 */
export function resolveFeedVariationAxes(input: {
  axisMode?: FamilyAxisMode | null;
  sizeOptions: readonly string[];
  configurationOptions: readonly string[];
  facingOptions?: readonly string[];
}): {
  selectSizeOptions: string[];
  selectConfigurationOptions: string[];
  selectFacingOptions: string[];
  emitConfigurationAttribute: boolean;
  emitSizeAttribute: boolean;
  emitFacingAttribute: boolean;
} {
  const sizes = [...new Set(input.sizeOptions.map((s) => s.trim()).filter(Boolean))];
  const configs = [
    ...new Set(input.configurationOptions.map((s) => s.trim()).filter(Boolean)),
  ];
  const facings = [
    ...new Set((input.facingOptions ?? []).map((s) => s.trim()).filter(Boolean)),
  ];
  const mode = input.axisMode ?? null;

  const emitSizeAttribute =
    mode !== "config_only" && mode !== "simple" && sizes.length >= 2;
  // Size-only / simple / ≤1 distinct config → never show Select Configuration.
  const emitConfigurationAttribute =
    mode !== "size_only" &&
    mode !== "simple" &&
    mode !== "none" &&
    configs.length >= 2;
  const emitFacingAttribute = facings.length >= 2;

  return {
    selectSizeOptions: emitSizeAttribute ? sizes : [],
    selectConfigurationOptions: emitConfigurationAttribute ? configs : [],
    selectFacingOptions: emitFacingAttribute ? facings : [],
    emitConfigurationAttribute,
    emitSizeAttribute,
    emitFacingAttribute,
  };
}

/**
 * Drop leftover singleton (or suppressed) Size / Facing / Configuration attributes
 * from an existing Woo attribute list so pull/sync cannot leave orphan 1-option dropdowns.
 * Non-axis attributes (Build-Dims, custom) are preserved unchanged.
 */
export function pruneSingletonAxisAttributes<
  T extends { name?: string | null; options?: readonly string[] | null },
>(
  attributes: readonly T[],
  axes: {
    selectSizeOptions: readonly string[];
    selectFacingOptions: readonly string[];
    selectConfigurationOptions: readonly string[];
  },
): T[] {
  const keep = new Set<string>();
  if (axes.selectSizeOptions.length >= 2) keep.add("Select Size");
  if (axes.selectFacingOptions.length >= 2) keep.add("Select Facing");
  if (axes.selectConfigurationOptions.length >= 2) keep.add("Select Configuration");

  return attributes.filter((attr) => {
    const name = (attr.name ?? "").trim();
    if (
      name !== "Select Size" &&
      name !== "Select Facing" &&
      name !== "Select Configuration"
    ) {
      return true;
    }
    return keep.has(name);
  });
}

/**
 * Keep only variation rows whose sizeLabel is in the allowed roster (when a roster exists).
 * Drops leaked collection-table sizes that are not on this family's SKU list.
 */
export function pruneVariationsToAllowedSizes<T extends { sizeLabel?: string | null }>(
  variations: readonly T[],
  allowedSizeOptions: readonly string[],
): T[] {
  const allowed = new Set(
    allowedSizeOptions.map((s) => s.trim()).filter(Boolean),
  );
  if (allowed.size === 0) return [...variations];
  return variations.filter((v) => {
    const size = v.sizeLabel?.trim();
    // Keep rows with no size label (config/facing-only children).
    if (!size) return true;
    return allowed.has(size);
  });
}

function variationSummary(
  children: WebsiteFamilyChild[],
  sizes: string[],
  configs: string[],
): {
  kind: "variable_parent" | "simple";
  summary: string;
} {
  if (children.length <= 1) {
    const only = children[0];
    const facing = only?.facingLabel;
    if (!facing && !only?.sizeLabel) {
      return { kind: "simple", summary: "Simple Product" };
    }
  }
  // A Variable parent needs >= 2 distinct options on at least one axis (size,
  // configuration, or facing). Zero-axis families stay Simple so we never emit a
  // `variable` product with no variation attributes.
  const facings = new Set(
    children
      .map((c) => {
        const suffix = facingSuffix(c.globalSku);
        if (suffix) return suffix;
        const label = c.facingLabel?.trim();
        if (!label) return null;
        if (/^left/i.test(label)) return "LS";
        if (/^right/i.test(label)) return "RS";
        return label;
      })
      .filter((f): f is string => Boolean(f)),
  );
  const hasFacing = facings.size >= 2;
  if (hasFacing && sizes.length > 0) {
    return { kind: "variable_parent", summary: "Variable Parent · Size × Left/Right Orientation" };
  }
  if (hasFacing) {
    return { kind: "variable_parent", summary: "Variable Parent · Left/Right Orientation" };
  }
  if (sizes.length > 1 && configs.length > 1) {
    return { kind: "variable_parent", summary: "Variable Parent · Size × Configuration" };
  }
  if (sizes.length > 1) {
    return { kind: "variable_parent", summary: `Variable Parent · ${sizes.length} Sizes` };
  }
  if (configs.length > 1) {
    return { kind: "variable_parent", summary: `Variable Parent · ${configs.length} Configurations` };
  }
  return { kind: "simple", summary: "Simple Product" };
}

/** Group flat product rows into expandable Website Family cards. */
export function buildWebsiteFamilyCards(
  rows: WebsiteFamilySourceRow[],
): WebsiteFamilyCard[] {
  const buckets = new Map<string, WebsiteFamilySourceRow[]>();
  for (const row of rows) {
    // Explicit woo_size_parent_key (operator membership) overrides title heuristics.
    const key = resolveSizeFamilyKey({
      attributes: row.attributes,
      heuristicFamilyKey: familyKeyFor(row),
    });
    const list = buckets.get(key) ?? [];
    list.push(row);
    buckets.set(key, list);
  }

  const cards: WebsiteFamilyCard[] = [];
  for (const [familyKey, members] of buckets) {
    const sorted = [...members].sort((a, b) => a.globalSku.localeCompare(b.globalSku));
    const drafts = sorted.map(deriveChild);

    // Same footprint + same (empty) configuration but different heights → height is the axis.
    const byFootprint = new Map<string, ChildDraft[]>();
    for (const d of drafts) {
      const k = `${d.child.sizeLabel ?? ""}|${d.child.configurationLabel ?? ""}`;
      byFootprint.set(k, [...(byFootprint.get(k) ?? []), d]);
    }
    for (const group of byFootprint.values()) {
      const heights = new Set(group.map((g) => g.heightIn).filter((h): h is number => h != null));
      if (group.length > 1 && heights.size > 1) {
        for (const g of group) {
          if (g.heightIn == null || g.child.configurationLabel) continue;
          g.child.configurationLabel = `${fmt(g.heightIn)}" High`;
          g.child.sizeConfigLabel = [g.child.sizeLabel, g.child.configurationLabel]
            .filter(Boolean)
            .join(" · ");
        }
      }
    }

    const children = drafts.map((d) => d.child);
    const sizes = Array.from(
      new Set(children.map((c) => c.sizeLabel).filter((s): s is string => Boolean(s))),
    ).sort(compareSizeLabels);
    const configs = Array.from(
      new Set(children.map((c) => c.configurationLabel).filter((s): s is string => Boolean(s))),
    ).sort();

    // Prefer storefront_display_title (clean Woo/Hub title) over raw factory product_name.
    const titleSource =
      sorted.find((r) => stripFinBrackets(r.storefrontDisplayTitle)) ?? sorted[0]!;
    const storefrontTitle = stripFinBrackets(titleSource.storefrontDisplayTitle);
    const familyTitle =
      (storefrontTitle
        ? deriveCleanFamilyTitle(
            extractConfigurationFromTitle(storefrontTitle).cleaned,
          ) || storefrontTitle
        : null) ||
      deriveCleanFamilyTitle(extractConfigurationFromTitle(cleanSource(titleSource)).cleaned) ||
      stripFinBrackets(titleSource.productName);
    const { kind, summary } = variationSummary(children, sizes, configs);
    const certifiedCount = children.filter((c) => c.miaApproved).length;
    const readinessLabel =
      certifiedCount === children.length
        ? "Certified & Complete"
        : certifiedCount === 0
          ? "Needs Attention"
          : `${certifiedCount}/${children.length} Certified`;

    const familySetBadge =
      children.find((c) => c.sectionalSetBadge)?.sectionalSetBadge ?? null;

    cards.push({
      familyKey,
      familyTitle,
      productKind: kind,
      variationSummary: summary,
      sizeOptions: sizes,
      configurationOptions: configs,
      axisMode: familyAxisMode(children.length, sizes.length, configs.length),
      specLabel: children.length === 1 ? (children[0]!.buildDimsLabel ?? children[0]!.sizeLabel) : null,
      childCount: children.length,
      certifiedCount,
      readinessLabel,
      children,
      sectionalSetBadge: familySetBadge,
    });
  }

  return cards.sort((a, b) => a.familyTitle.localeCompare(b.familyTitle));
}

/** Assert LS and RS never collapse into one purchasable child. */
export function assertHandednessSafety(card: WebsiteFamilyCard): boolean {
  const ls = card.children.filter((c) => facingSuffix(c.globalSku) === "LS");
  const rs = card.children.filter((c) => facingSuffix(c.globalSku) === "RS");
  if (ls.length === 0 || rs.length === 0) return true;
  // Every LS must have a distinct RS sibling — never a merged L+R SKU.
  return !card.children.some((c) => /-(LSRS|LRS|BOTH)$/i.test(c.globalSku));
}

/**
 * FIN-* SKUs that belong as Variable Family child variations (not standalone Simple).
 * Used by store provisioner / catalog sync collision clearance.
 */
export function collectChildVariationSkus(
  cards: WebsiteFamilyCard[],
): Set<string> {
  const out = new Set<string>();
  for (const card of cards) {
    if (card.productKind !== "variable_parent") continue;
    for (const child of card.children) {
      const sku = child.globalSku.trim().toUpperCase();
      if (sku.startsWith("FIN-")) out.add(sku);
      const woo = (child.wooSku ?? "").trim().toUpperCase();
      if (woo.startsWith("FIN-")) out.add(woo);
    }
  }
  return out;
}

// ── Phase A3: Conditional Dekton + Hub 32 palette ─────────────────────────

/** Certified Hub 32 Dekton display names (never Adami/Cirrus/Edora/…). */
export const HUB32_DEKTON_DISPLAY_NAMES = [
  "Aldem",
  "Entzo",
  "Aura",
  "Lumina",
  "Nilium",
  "Strato",
] as const;

/** Drifted Woo/theme Dekton names that must never ship after A3. */
export const DRIFTED_DEKTON_DISPLAY_NAMES = [
  "Adami",
  "Cirrus",
  "Edora",
  "Bromo",
  "Sirocco",
  "Olimpo",
] as const;

/** Canonical Hub 32 Dekton roster (SKU key DKT-EDORA keeps display name Entzo). */
export const HUB32_DEKTON_ROSTER = [
  { sku: "DKT-ALDEM", displayName: "Aldem" },
  { sku: "DKT-EDORA", displayName: "Entzo" },
  { sku: "DKT-AURA", displayName: "Aura" },
  { sku: "DKT-LUMINA", displayName: "Lumina" },
  { sku: "DKT-NILIUM", displayName: "Nilium" },
  { sku: "DKT-STRATO", displayName: "Strato" },
] as const;

const HUB32_DEKTON_BY_SKU: ReadonlyMap<string, (typeof HUB32_DEKTON_ROSTER)[number]> = new Map(
  HUB32_DEKTON_ROSTER.map((r) => [r.sku, r] as const),
);

/** Lowercased display/alias → canonical DKT-* SKU. Edora display maps to Entzo/DKT-EDORA. */
const DEKTON_NAME_TO_SKU: ReadonlyMap<string, string> = new Map([
  ["aldem", "DKT-ALDEM"],
  ["entzo", "DKT-EDORA"],
  ["edora", "DKT-EDORA"],
  ["aura", "DKT-AURA"],
  ["lumina", "DKT-LUMINA"],
  ["nilium", "DKT-NILIUM"],
  ["strato", "DKT-STRATO"],
]);

const DEKTON_SKU_ALIASES: ReadonlyMap<string, string> = new Map([
  ["DKT-ALDEM", "DKT-ALDEM"],
  ["DKT-EDORA", "DKT-EDORA"],
  ["DKT-ENTZO", "DKT-EDORA"],
  ["DKT-AURA", "DKT-AURA"],
  ["DKT-LUMINA", "DKT-LUMINA"],
  ["DKT-NILIUM", "DKT-NILIUM"],
  ["DKT-STRATO", "DKT-STRATO"],
  ["DEC-ALDEM", "DKT-ALDEM"],
  ["DEC-EDORA", "DKT-EDORA"],
  ["DEC-ENTZO", "DKT-EDORA"],
  ["DEC-AURA", "DKT-AURA"],
  ["DEC-LUMINA", "DKT-LUMINA"],
  ["DEC-NILIUM", "DKT-NILIUM"],
  ["DEC-STRATO", "DKT-STRATO"],
]);

/** Base-product Dekton is required only for Dekton tabletop surface profiles. */
export function surfaceProfileRequiresDekton(
  surfaceProfile: string | null | undefined,
): boolean {
  return (surfaceProfile ?? "").trim() === "Dekton Tabletop + Frame";
}

/** Woo meta `_ccpatio_dekton_required` value ("1" | "0"). */
export function dektonRequiredMetaValue(
  surfaceProfile: string | null | undefined,
): "0" | "1" {
  return surfaceProfileRequiresDekton(surfaceProfile) ? "1" : "0";
}

export function buildHub32DektonSwatchesJson(): string {
  return JSON.stringify(
    HUB32_DEKTON_ROSTER.map((r) => ({
      label: r.displayName,
      display_name: r.displayName,
      name: r.displayName,
      dekton_sku: r.sku,
      sku: r.sku,
    })),
  );
}

function resolveHub32DektonSku(rawSku: string, rawName: string): string | null {
  const skuKey = rawSku.trim().toUpperCase();
  if (skuKey) {
    const viaAlias = DEKTON_SKU_ALIASES.get(skuKey);
    if (viaAlias) return viaAlias;
    // STN-DKT-ALD / STN-DKT-ALDEM1.2 style aliases
    const stn = skuKey.match(/^STN-DKT-([A-Z]+)/);
    if (stn) {
      const token = stn[1]!;
      for (const [name, sku] of DEKTON_NAME_TO_SKU) {
        if (token.startsWith(name.slice(0, 3).toUpperCase()) || token.startsWith(name.toUpperCase())) {
          return sku;
        }
      }
      if (token.startsWith("ALD")) return "DKT-ALDEM";
      if (token.startsWith("EDO") || token.startsWith("ENT")) return "DKT-EDORA";
      if (token.startsWith("AUR")) return "DKT-AURA";
      if (token.startsWith("LUM")) return "DKT-LUMINA";
      if (token.startsWith("NIL")) return "DKT-NILIUM";
      if (token.startsWith("STR")) return "DKT-STRATO";
    }
  }
  const nameKey = rawName.trim().toLowerCase();
  if (!nameKey) return null;
  // Drifted names with no Hub stone (Adami/Cirrus/Bromo/Sirocco/Olimpo) → drop.
  // Edora is rewritten to Entzo via DEKTON_NAME_TO_SKU.
  return DEKTON_NAME_TO_SKU.get(nameKey) ?? null;
}

/**
 * Rewrite Dekton swatch JSON to the certified Hub 32 roster only.
 * - Rewrites Edora → Entzo (DKT-EDORA)
 * - Drops Adami / Cirrus / Bromo / Sirocco / Olimpo
 * - When `forceFullRoster`, always emits all 6 Hub stones (tabletop products)
 */
export function sanitizeDektonSwatchesJsonToHub32(
  json: string | null | undefined,
  options: { forceFullRoster?: boolean } = {},
): string {
  if (options.forceFullRoster) {
    return buildHub32DektonSwatchesJson();
  }
  const raw = (json ?? "").trim();
  if (!raw || raw === "[]") return "[]";
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return "[]";
  }
  if (!Array.isArray(parsed)) return "[]";

  // Fast path: already Hub-safe (no drifted display names, every row maps to Hub 32).
  // Preserve original JSON shape so surgical sync fixtures stay byte-stable.
  if (!dektonJsonContainsDriftedNames(raw)) {
    let allMapped = true;
    for (const row of parsed) {
      if (!row || typeof row !== "object") continue;
      const rec = row as Record<string, unknown>;
      const rawSku = String(rec.dekton_sku ?? rec.sku ?? "");
      const rawName = String(rec.display_name ?? rec.displayName ?? rec.label ?? rec.name ?? "");
      if (!rawSku && !rawName) continue;
      if (!resolveHub32DektonSku(rawSku, rawName)) {
        allMapped = false;
        break;
      }
    }
    if (allMapped) return raw;
  }

  const seen = new Set<string>();
  const out: Array<{
    label: string;
    display_name: string;
    name: string;
    dekton_sku: string;
    sku: string;
    color?: string;
    image_url?: string | null;
  }> = [];

  for (const row of parsed) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const rawSku = String(rec.dekton_sku ?? rec.sku ?? "");
    const rawName = String(rec.display_name ?? rec.displayName ?? rec.label ?? rec.name ?? "");
    const canonicalSku = resolveHub32DektonSku(rawSku, rawName);
    if (!canonicalSku || seen.has(canonicalSku)) continue;
    const def = HUB32_DEKTON_BY_SKU.get(canonicalSku);
    if (!def) continue;
    seen.add(canonicalSku);
    const next: (typeof out)[number] = {
      label: def.displayName,
      display_name: def.displayName,
      name: def.displayName,
      dekton_sku: def.sku,
      sku: def.sku,
    };
    if (typeof rec.color === "string") next.color = rec.color;
    if (typeof rec.image_url === "string" || rec.image_url === null) {
      next.image_url = rec.image_url as string | null;
    }
    out.push(next);
  }

  return JSON.stringify(out);
}

// ── Phase A4: Finish label SSOT + fabric/coastal section meta ──────────────

/** Canonical powder-coat storefront labels (never Bone Powder Coat / Oil Rubbed Bronze). */
export const HUB_CANONICAL_POWDER_DISPLAY_NAMES = [
  "Beige",
  "Black",
  "Bone",
  "Bronze",
  "Gray",
  "White",
] as const;

/** Drifted accordion / factory powder labels that must never ship as storefront display names. */
export const DRIFTED_POWDER_DISPLAY_NAMES = [
  "Bone Powder Coat",
  "Bone Powder",
  "Oil Rubbed Bronze",
  "Oil Rub Bronze",
  "Fanuc Gray",
  "Lite Beige",
] as const;

export const HUB_CANONICAL_POWDER_ROSTER = [
  { sku: "PWD-BLACK", displayName: "Black" },
  { sku: "PWD-WHITE", displayName: "White" },
  { sku: "PWD-OIL-RUB-BRONZE", displayName: "Bronze" },
  { sku: "PWD-LITE-BEIGE", displayName: "Beige" },
  { sku: "PWD-BONE", displayName: "Bone" },
  { sku: "PWD-FANUC-GRAY", displayName: "Gray" },
] as const;

const HUB_POWDER_BY_SKU: ReadonlyMap<string, (typeof HUB_CANONICAL_POWDER_ROSTER)[number]> =
  new Map(HUB_CANONICAL_POWDER_ROSTER.map((r) => [r.sku, r] as const));

const POWDER_NAME_TO_SKU: ReadonlyMap<string, string> = new Map([
  ["black", "PWD-BLACK"],
  ["white", "PWD-WHITE"],
  ["bronze", "PWD-OIL-RUB-BRONZE"],
  ["oil rubbed bronze", "PWD-OIL-RUB-BRONZE"],
  ["oil rub bronze", "PWD-OIL-RUB-BRONZE"],
  ["beige", "PWD-LITE-BEIGE"],
  ["lite beige", "PWD-LITE-BEIGE"],
  ["light beige", "PWD-LITE-BEIGE"],
  ["bone", "PWD-BONE"],
  ["bone powder", "PWD-BONE"],
  ["bone powder coat", "PWD-BONE"],
  ["gray", "PWD-FANUC-GRAY"],
  ["grey", "PWD-FANUC-GRAY"],
  ["fanuc gray", "PWD-FANUC-GRAY"],
  ["fanuc grey", "PWD-FANUC-GRAY"],
]);

const POWDER_SKU_ALIASES: ReadonlyMap<string, string> = new Map([
  ["PWD-BLACK", "PWD-BLACK"],
  ["PWD-WHITE", "PWD-WHITE"],
  ["PWD-WILD-RICE", "PWD-WHITE"],
  ["PWD-OIL-RUB-BRONZE", "PWD-OIL-RUB-BRONZE"],
  ["PWD-BRONZE", "PWD-OIL-RUB-BRONZE"],
  ["PWD-LITE-BEIGE", "PWD-LITE-BEIGE"],
  ["PWD-BEIGE", "PWD-LITE-BEIGE"],
  ["PWD-BONE", "PWD-BONE"],
  ["PWD-FANUC-GRAY", "PWD-FANUC-GRAY"],
]);

/** Unified Powder-Coated Frames section title for Hub + storefront. */
export const FRAME_SECTION_LABEL = "Powder-Coated Frames";

/**
 * Plain-English coastal aluminum note (audit exact wording).
 * Emitted only when `_ccpatio_coastal_frame_note` is `"1"`.
 */
/** PR #18 / plugin v1.0.3 — coastal aluminum sub-note permanently removed. */
export const COASTAL_ALUMINUM_FRAME_NOTE = "";

export type UpholsterySectionLabel = "Fabric" | "Cushion" | "none";

/**
 * A0 parity matrix SSOT: upholstery section label by normalized website family key.
 * Tables / non-upholstered → "none".
 */
const UPHOLSTERY_LABEL_BY_FAMILY_KEY: ReadonlyMap<string, UpholsterySectionLabel> = new Map([
  ["bravada club chair", "Fabric"],
  ["bravada swivel chair", "Fabric"],
  ["bravada loveseat", "Fabric"],
  ["bravada sofa", "Fabric"],
  ["bravada mini loveseat", "Cushion"],
  ["bravada double chaise lounge", "Cushion"],
  ["bravada single chaise lounge", "Cushion"],
  ["bravada round daybed", "Fabric"],
  ["bravada daybed", "Fabric"],
  ["bravada corner chaise", "Fabric"],
  ["bravada coffee table", "none"],
  ["bravada ottoman", "Cushion"],
  ["brooklyn double chaise lounge", "Cushion"],
  ["brooklyn single chaise lounge", "Fabric"],
  ["brooklyn transitional double chaise", "Fabric"],
  ["brooklyn transitional single chaise", "Fabric"],
  ["ocean swivel chair", "Fabric"],
  ["ocean club chair", "Cushion"],
  ["ocean club chair with metal arm", "Cushion"],
  ["ocean mini loveseat", "Cushion"],
  ["ocean loveseat", "Fabric"],
  ["ocean double chaise lounge", "Cushion"],
  ["ocean single chaise lounge", "Cushion"],
  ["ocean coffee table", "none"],
  ["ocean ottoman", "Cushion"],
  ["milan ottoman", "Cushion"],
  ["t table", "none"],
  ["fly table", "none"],
  ["cube ottoman", "Fabric"],
]);

/** Families that show a Pillow * selector (A0 matrix). */
const PILLOW_SELECTOR_FAMILY_KEYS: ReadonlySet<string> = new Set([
  "bravada club chair",
  "bravada swivel chair",
  "bravada loveseat",
  "bravada sofa",
  "bravada mini loveseat",
  "bravada double chaise lounge",
  "bravada single chaise lounge",
  "bravada round daybed",
  "bravada daybed",
  "bravada corner chaise",
  "brooklyn double chaise lounge",
  "brooklyn single chaise lounge",
  "brooklyn transitional double chaise",
  "brooklyn transitional single chaise",
  "ocean swivel chair",
  "ocean club chair",
  "ocean club chair with metal arm",
  "ocean mini loveseat",
  "ocean loveseat",
  "ocean double chaise lounge",
  "ocean single chaise lounge",
  "cube ottoman",
]);

/** Coastal aluminum note present on these audited Online Products only. */
const COASTAL_FRAME_NOTE_FAMILY_KEYS: ReadonlySet<string> = new Set([
  "bravada club chair",
  "bravada swivel chair",
  "bravada loveseat",
  "bravada sofa",
  "bravada daybed",
  "bravada corner chaise",
  "cube ottoman",
]);

function normalizeFamilyKey(familyKey: string | null | undefined): string {
  return (familyKey ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

export function upholsterySectionLabelForFamilyKey(
  familyKey: string | null | undefined,
): UpholsterySectionLabel {
  const key = normalizeFamilyKey(familyKey);
  if (!key) return "none";
  return UPHOLSTERY_LABEL_BY_FAMILY_KEY.get(key) ?? "none";
}

/** Woo meta `_ccpatio_upholstery_label` value (empty when none). */
export function upholsteryLabelMetaValue(familyKey: string | null | undefined): string {
  const label = upholsterySectionLabelForFamilyKey(familyKey);
  return label === "none" ? "" : label;
}

/** Woo meta `_ccpatio_pillow_label` — "Pillow" when selector applies, else "". */
export function pillowSectionLabelMeta(familyKey: string | null | undefined): string {
  const key = normalizeFamilyKey(familyKey);
  return PILLOW_SELECTOR_FAMILY_KEYS.has(key) ? "Pillow" : "";
}

/** Woo meta `_ccpatio_coastal_frame_note` ("1" | "0"). Always off after PR #18. */
export function coastalFrameNoteMetaValue(
  _familyKey?: string | null,
): "0" | "1" {
  return "0";
}

/** Woo meta `_ccpatio_coastal_frame_note_text` — always empty after PR #18. */
export function coastalFrameNoteTextMeta(
  _familyKey?: string | null,
): string {
  return "";
}

function resolveHubPowderSku(rawSku: string, rawName: string): string | null {
  const skuKey = rawSku.trim().toUpperCase();
  if (skuKey) {
    const viaAlias = POWDER_SKU_ALIASES.get(skuKey);
    if (viaAlias) return viaAlias;
  }
  const nameKey = rawName.trim().toLowerCase().replace(/\s+/g, " ");
  if (!nameKey) return null;
  return POWDER_NAME_TO_SKU.get(nameKey) ?? null;
}

/**
 * Rewrite powder swatch JSON to Hub canonical short labels (Bone / Bronze / …).
 * When empty or unparseable and `forceFullRoster`, emit all 6 powders.
 */
export function sanitizePowderSwatchesJsonToHubCanonical(
  json: string | null | undefined,
  options: { forceFullRoster?: boolean } = {},
): string {
  const buildFull = () =>
    JSON.stringify(
      HUB_CANONICAL_POWDER_ROSTER.map((r) => ({
        label: r.displayName,
        display_name: r.displayName,
        name: r.displayName,
        powder_sku: r.sku,
        sku: r.sku,
        family: "powder" as const,
      })),
    );

  if (options.forceFullRoster) return buildFull();

  const raw = (json ?? "").trim();
  if (!raw || raw === "[]") return "[]";
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return "[]";
  }
  if (!Array.isArray(parsed)) return "[]";

  const seen = new Set<string>();
  const out: Array<{
    label: string;
    display_name: string;
    name: string;
    powder_sku: string;
    sku: string;
    family: "powder";
    color?: string;
    image_url?: string | null;
  }> = [];

  for (const row of parsed) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    const rawSku = String(rec.powder_sku ?? rec.sku ?? "");
    const rawName = String(rec.display_name ?? rec.displayName ?? rec.label ?? rec.name ?? "");
    const canonicalSku = resolveHubPowderSku(rawSku, rawName);
    if (!canonicalSku || seen.has(canonicalSku)) continue;
    const def = HUB_POWDER_BY_SKU.get(canonicalSku);
    if (!def) continue;
    seen.add(canonicalSku);
    const next: (typeof out)[number] = {
      label: def.displayName,
      display_name: def.displayName,
      name: def.displayName,
      powder_sku: def.sku,
      sku: def.sku,
      family: "powder",
    };
    if (typeof rec.color === "string") next.color = rec.color;
    if (typeof rec.image_url === "string" || rec.image_url === null) {
      next.image_url = rec.image_url as string | null;
    }
    out.push(next);
  }

  return JSON.stringify(out);
}

/** True when powder JSON still uses drifted long display names. */
export function powderJsonContainsDriftedNames(json: string | null | undefined): boolean {
  const raw = (json ?? "").trim();
  if (!raw) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    const drifted = new Set(DRIFTED_POWDER_DISPLAY_NAMES.map((n) => n.toLowerCase()));
    for (const m of raw.matchAll(/"(?:label|display_name|name)"\s*:\s*"([^"]+)"/gi)) {
      if (drifted.has(m[1]!.toLowerCase())) return true;
    }
    return false;
  }
  if (!Array.isArray(parsed)) return false;
  const drifted = new Set(DRIFTED_POWDER_DISPLAY_NAMES.map((n) => n.toLowerCase()));
  for (const row of parsed) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    for (const key of ["label", "display_name", "displayName", "name"] as const) {
      const val = rec[key];
      if (typeof val === "string" && drifted.has(val.trim().toLowerCase())) return true;
    }
  }
  return false;
}

/**
 * Ensure fabric swatch rows carry `family` (sunbrella | ultraleather) from Hub roster.
 * Leaves non-fabric rows untouched; drops rows that cannot resolve to a fabric SKU.
 */
export function enrichFabricSwatchesWithFamily(json: string | null | undefined): string {
  const raw = (json ?? "").trim();
  if (!raw || raw === "[]") return "[]";
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return "[]";
  }
  if (!Array.isArray(parsed)) return "[]";

  const out: unknown[] = [];
  for (const row of parsed) {
    if (!row || typeof row !== "object") continue;
    const rec = { ...(row as Record<string, unknown>) };
    const rawSku = String(rec.fabric_sku ?? rec.sku ?? "").trim().toUpperCase();
    const canonical = rawSku ? resolveEcommerceFinishSku(rawSku) ?? rawSku : "";
    const def = canonical ? ecommerceFinishBySku(canonical) : null;
    if (def && def.category === "fabric") {
      rec.fabric_sku = def.sku;
      rec.sku = def.sku;
      rec.family = def.family;
      if (!rec.label && !rec.display_name && !rec.name) {
        rec.label = def.displayName;
      }
      out.push(rec);
      continue;
    }
    // Keep rows that already declare a fabric family even without roster hit.
    const fam = String(rec.family ?? "").toLowerCase();
    if (fam === "sunbrella" || fam === "ultraleather") {
      out.push(rec);
    }
  }
  return JSON.stringify(out);
}

/** Section-label + coastal meta bag for pull-feed / surgical sync. */
export function buildFinishLabelSectionMeta(familyKey: string | null | undefined): {
  _ccpatio_upholstery_label: string;
  _ccpatio_pillow_label: string;
  _ccpatio_frame_section_label: string;
  _ccpatio_coastal_frame_note: "0" | "1";
  _ccpatio_coastal_frame_note_text: string;
} {
  return {
    _ccpatio_upholstery_label: upholsteryLabelMetaValue(familyKey),
    _ccpatio_pillow_label: pillowSectionLabelMeta(familyKey),
    _ccpatio_frame_section_label: FRAME_SECTION_LABEL,
    _ccpatio_coastal_frame_note: coastalFrameNoteMetaValue(familyKey),
    _ccpatio_coastal_frame_note_text: coastalFrameNoteTextMeta(familyKey),
  };
}

/** True when a Dekton JSON payload still uses drifted *display* names (not SKU keys). */
export function dektonJsonContainsDriftedNames(json: string | null | undefined): boolean {
  const raw = (json ?? "").trim();
  if (!raw) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Fallback: quoted display-name tokens only (avoid matching DKT-EDORA SKU).
    const drifted = new Set(DRIFTED_DEKTON_DISPLAY_NAMES.map((n) => n.toLowerCase()));
    for (const m of raw.matchAll(/"(?:label|display_name|name)"\s*:\s*"([^"]+)"/gi)) {
      if (drifted.has(m[1]!.toLowerCase())) return true;
    }
    return false;
  }
  if (!Array.isArray(parsed)) return false;
  const drifted = new Set(DRIFTED_DEKTON_DISPLAY_NAMES.map((n) => n.toLowerCase()));
  for (const row of parsed) {
    if (!row || typeof row !== "object") continue;
    const rec = row as Record<string, unknown>;
    for (const key of ["label", "display_name", "displayName", "name"] as const) {
      const val = rec[key];
      if (typeof val === "string" && drifted.has(val.trim().toLowerCase())) return true;
    }
  }
  return false;
}

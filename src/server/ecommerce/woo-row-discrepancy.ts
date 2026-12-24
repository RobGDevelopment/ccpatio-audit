/**
 * Per-row Hub vs Woo (dev2) discrepancy preview + operator-choice apply.
 * Price / aluminum_msrp defaults to Keep Hub; Accept Woo requires explicit choice.
 * Never flips ledger modes. Batch harvest stays fill-empty-only elsewhere.
 */

import { and, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import {
  ecommerce_listings,
  finished_goods_catalog,
  sku_mappings,
  third_party_sources,
} from "@/server/db/schema";
import {
  buildArchetypeSafeMaterialsAndCare,
  evaluateIntelligentPreFill,
  fixOrientationCopyForSku,
  formatWarrantySummary,
  generateCleanFriendlyProductName,
  generateCleanSeoMetadata,
  looksLikeRawSku,
  resolveWarrantyDefaults,
  scrubPolicyCopy,
  type IntelligentChoice,
} from "@/server/ecommerce/three-way-catalog-truth";
import type { LiveWebsiteProductSnapshot } from "@/server/ecommerce/three-way-harvest-store";
import {
  readSectionalBundleFromListingMeta,
  summarizeSectionalDimensions,
  type SectionalBundleConfig,
  type SectionalComponentCatalogInfo,
} from "@/server/ecommerce/sectional-bundle-pure";
import {
  decideWooInboundFieldUpdate,
  isWooInboundPortalOwnedField,
} from "@/server/ecommerce/portal-merchandising";
import { WOO_HARVEST_SSOT_DENYLIST } from "@/server/ecommerce/woo-harvest-catalog";
import {
  resolveInboundProductToHubSku,
  type HubSkuRosterEntry,
} from "@/server/ecommerce/measurement-aware-sku-normalizer";
import {
  createPortalAuditBatchId,
  writePortalAuditEntry,
  type PortalAuditActor,
} from "@/server/ecommerce/portal-audit-log";
import {
  catalogSkuLookupCandidates,
  wooV3Fetch,
} from "@/server/woocommerce/woo-catalog-sync";
import { extractWp3dMeta } from "@/server/ecommerce/woo-store-provisioner";
import { deriveFamilyStem, familyVariantSizeLabel } from "@/server/ecommerce/family-variant-builder-pure";
import {
  diffHubWooVariations,
  formatVariationDiffSummary,
  type HubWooVariationDiffRow,
  type HubWooVariationSide,
} from "@/server/ecommerce/fin-sku-dim-remint-pure";
import { joinGallerySummary } from "@/lib/photo-picker-candidates";
import {
  flagDuplicateStandaloneWooPages,
  parseWooSizeFamilyMembership,
  resolveWooProductShape,
  wooProductShapeLabel,
  type DuplicateStandaloneWooFlag,
  type WooProductShapeKind,
} from "@/server/ecommerce/woo-size-family-membership-pure";
import {
  blockChildSlugSyncChoice,
  buildParentVariationDropdownOptions,
  hubWooLiveSyncConfirmMessage,
  parentOwnedSlugNotice,
  resolveHubWooChildVariationContext,
  type HubWooVariationDropdownOption,
} from "@/server/ecommerce/hub-woo-child-variation-pure";
import {
  buildHubWooAccordionComparison,
  buildHubWooBuyerOptionsComparison,
  parseWooBuyerOptionMeta,
  type HubWooAccordionComparison,
  type HubWooBuyerOptionsComparison,
} from "@/server/ecommerce/hub-woo-buyer-options-and-accordions-pure";
import {
  parseWebsiteExtraFieldUpgrades,
  summarizeHubUpgradesAgainstWebsiteExtraFields,
  type HubUpgradeExtraFieldsSummary,
} from "@/server/ecommerce/hub-woo-upgrade-matcher-pure";
import {
  applyTopAddonMigrationAssignments,
  mergeAddonCatalogWithTopMigration,
  resolveListingStorefrontAddons,
  topAddonMigrationCatalogViews,
  type AssignedAddonEntry,
  type StorefrontAddonView,
} from "@/server/ecommerce/storefront-addons";
import {
  copyConfigurationSubKeyFor,
  surfaceProfileRequiresDekton,
  websiteFamilyKeyFor,
} from "@/server/ecommerce/website-families";
import { inferSurfaceProfile } from "@/server/ecommerce/portal-readiness";
import {
  hubVisibilityParityLabel,
  hubWooStatusEquivalent,
} from "@/lib/woo-hub-status-parity";

export type WooFieldChoice = "keep_hub" | "accept_woo" | "accept_live" | "custom";

import type { WooHubDiffField } from "@/server/ecommerce/woo-hub-comparison-fields-pure";
import { readWooSeoMeta } from "@/server/ecommerce/woo-hub-comparison-fields-pure";
import { wooDimsLookCrated } from "@/server/ecommerce/build-dims";
export type { WooHubDiffField } from "@/server/ecommerce/woo-hub-comparison-fields-pure";
export {
  WOO_HUB_COMPARISON_FIELD_SPECS,
  WOO_HUB_TEXT_BACKFILL_FIELDS,
} from "@/server/ecommerce/woo-hub-comparison-fields-pure";

export type WooHubFieldDiff = {
  field: WooHubDiffField;
  label: string;
  hubValue: string | number | null;
  wooValue: string | number | null;
  /** Live www.ccpatio.com value when available from cached harvest / Store API. */
  liveValue?: string | number | null;
  /** True ONLY when Live www.ccpatio.com actually differs from connected Staging Woo. */
  liveDiffersFromWoo?: boolean;
  differs: boolean;
  /** Default operator choice — price + SSOT denylist always keep_hub. */
  defaultChoice: WooFieldChoice;
  /** True when Accept Woo would overwrite Hub SSOT (requires explicit confirm). */
  ssotProtected: boolean;
  acceptAllowed: boolean;
  /** Intelligent Pre-Fill metadata for the upgraded Hub vs Woo modal. */
  recommendedChoice?: IntelligentChoice;
  recommendedValue?: string | null;
  recommendedReason?: string | null;
  shouldGlowRecommend?: boolean;
  cleanedForAluminumOnly?: boolean;
  cleanedNotice?: string | null;
  operatorLocked?: boolean;
  needsFriendlyName?: boolean;
  inlineEditable?: boolean;
  adminPriceOnly?: boolean;
};

export type WooVariationSnapshot = {
  id: number | null;
  sku: string;
  sizeLabel: string | null;
  regularPrice: number | null;
  imageUrl?: string | null;
};

export type WooProductSnapshot = {
  wooProductId: number | null;
  sku: string;
  name: string;
  slug: string | null;
  regularPrice: number | null;
  salePrice?: number | null;
  description: string | null;
  shortDescription: string | null;
  /** Phase 0c: rank_math_title → _ccpatio_seo_title → _yoast_wpseo_title. */
  seoTitle?: string | null;
  /** Phase 0c: rank_math_description → _ccpatio_seo_description → _yoast_wpseo_metadesc (never short_description). */
  seoDescription?: string | null;
  subheaderText?: string | null;
  imageUrl: string | null;
  galleryImageUrls?: string[];
  stockStatus?: string | null;
  categoriesSummary?: string | null;
  attributesSummary?: string | null;
  dimensionsSummary?: string | null;
  weightLb?: number | null;
  lengthIn?: number | null;
  widthIn?: number | null;
  heightIn?: number | null;
  glbUrl: string | null;
  usdzUrl: string | null;
  productVideoUrl?: string | null;
  acfMetaSummary?: string | null;
  productType?: string | null;
  variations?: WooVariationSnapshot[];
  /** Parsed buyer-option meta for Hub vs Woo option/accordion panels. */
  buyerOptionMeta?: ReturnType<typeof parseWooBuyerOptionMeta> | null;
};

export type HubRowSnapshot = {
  id: string;
  globalSku: string;
  wooSku: string | null;
  productName: string | null;
  storefrontDisplayTitle: string | null;
  marketingDescription: string | null;
  constructionDetails?: string | null;
  seoTitle?: string | null;
  seoDescription: string | null;
  warrantyTermMonths?: number | null;
  warrantyCovers?: string | null;
  productOrigin?: string | null;
  thirdPartyBrand?: string | null;
  subheaderText?: string | null;
  slug: string | null;
  aluminumMsrp: number | null;
  salePrice?: number | null;
  imageUrl: string | null;
  galleryImageUrls?: string[] | null;
  model3dPosterUrl?: string | null;
  model3dGlbUrl: string | null;
  model3dUsdzUrl: string | null;
  productVideoUrl?: string | null;
  isWebVisible?: boolean | null;
  syncToWoo?: boolean | null;
  categoryAttributesSummary?: string | null;
  collectionLabel?: string | null;
  drawingSection?: string | null;
  operatorLockedFields?: string[] | null;
  overallWidthIn?: number | null;
  overallDepthIn?: number | null;
  overallHeightIn?: number | null;
  netWeightLbs?: number | null;
  diameterIn?: number | null;
  /** sku_mappings.attributes — size-family membership overrides. */
  attributes?: Record<string, unknown> | null;
  /** ecommerce_listings.assigned_addons — Hub optional extras for buyer-options panel. */
  assignedAddons?: AssignedAddonEntry[] | null;
  /** ecommerce_listings.model_3d_material_slots — carries sectional bundle config when set. */
  model3dMaterialSlots?: unknown[] | null;
  /** Optional explicit Multi-Piece Sectional config + component metadata. */
  sectionalBundle?: SectionalBundleConfig | null;
  sectionalComponentsInfo?: SectionalComponentCatalogInfo[] | null;
};

export type WooHubRowDiscrepancy = {
  globalSku: string;
  woo: WooProductSnapshot | null;
  fields: WooHubFieldDiff[];
  /**
   * Actionable Out of Sync numerator — excludes read-only / informational rows
   * (e.g. Website Extra Fields) and simple-product Size Menu noise.
   */
  diffCount: number;
  priceConflict: boolean;
  priceConflictReason: string | null;
  /** Structured variation rows for the full-text Hub vs Woo modal. */
  variations: HubWooVariationDiffRow[];
  variationDiffCount: number;
  variationChoiceDefault: WooFieldChoice;
  /** True when parent modal should render the Size / Variation dropdown. */
  showVariationDropdown: boolean;
  /** Size / Variation selector options (All Summary + each variation). */
  variationDropdownOptions: HubWooVariationDropdownOption[];
  /** Hub/Woo product shape for operator clarity. */
  productShape: WooProductShapeKind;
  productShapeLabel: string;
  /** Top-level Woo simples that collide with Hub size-family children. */
  duplicateStandaloneWooPages: DuplicateStandaloneWooFlag[];
  /** -LS/-RS or explicit size-variation child — parent owns shared website address. */
  isChildVariation: boolean;
  isFacingChild: boolean;
  parentAnchorSku: string | null;
  slugOwnedByParent: boolean;
  /** Plain-English note when Website Address Name is locked to the parent. */
  parentSlugNotice: string | null;
  /** True when live website catalog writes are currently enabled (env read-only). */
  liveWriteActive: boolean;
  /** Plain-English Apply Choices confirmation when live writes are on (else null). */
  liveSyncConfirmMessage: string | null;
  /** Buyer selection options (frames / fabric / pillows / add-ons) for the modal. */
  buyerOptions: HubWooBuyerOptionsComparison;
  /** Bottom product-page expandable sections for the modal. */
  accordionSections: HubWooAccordionComparison;
  /** Parsed Hub vs Website upgrade comparison for Website Extra Fields & 1-click import. */
  extraFieldUpgradeSummary?: HubUpgradeExtraFieldsSummary;
  /** Live www.ccpatio.com snapshot when available. */
  liveWebsite?: LiveWebsiteProductSnapshot | null;
};

/**
 * Fields that stay visible in Hub vs Woo for context but never trap a row in
 * red Out of Sync via `diffCount`.
 */
export const HUB_WOO_DIFF_COUNT_EXCLUDED_FIELDS = new Set<WooHubDiffField>([
  "acf_meta_summary",
]);

/** Normalize curly quotes / HTML entities / whitespace for Hub↔Woo equality. */
export function normalizeHubWooCompareText(
  input: string | null | undefined,
): string | null {
  if (input == null) return null;
  const s = String(input)
    .replace(/[\u201C\u201D\u2033\u02DD]/g, '"')
    .replace(/[\u2018\u2019\u2032]/g, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ")
    .replace(/\u00A0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s.length ? s : null;
}

/** True when a field may contribute to Out of Sync `diffCount`. */
export function isActionableHubWooDiffField(
  field: WooHubDiffField,
  opts?: {
    defaultChoice?: WooFieldChoice | null;
    wooValue?: string | number | null;
    hubValue?: string | number | null;
  },
): boolean {
  if (HUB_WOO_DIFF_COUNT_EXCLUDED_FIELDS.has(field)) return false;
  // Website Categories default to Use Website — intentional preserve must not
  // keep the catalog row red after the operator accepts website categories.
  if (
    field === "category_attributes" &&
    (opts?.defaultChoice == null || opts.defaultChoice === "accept_woo")
  ) {
    return false;
  }
  // Materials / Warranty / Google Title enrich recommendations (empty Hub, no
  // Woo value) are guidance — not Hub↔Woo conflicts that should trap red status.
  if (
    (field === "construction_details" ||
      field === "warranty_summary" ||
      field === "seo_title") &&
    opts?.wooValue == null
  ) {
    return false;
  }
  return true;
}

const FIELD_LABELS: Record<WooHubDiffField, string> = {
  aluminum_msrp: "Website Price",
  sale_price: "Sale Price",
  storefront_display_title: "Product Title on Website",
  marketing_description: "Full Product Story",
  construction_details: "Materials & Care",
  warranty_summary: "Warranty",
  seo_title: "Google Search Title",
  seo_description: "Google Search Summary",
  subheader_text: "Product Subtitle / Size Line (Under Title on Website)",
  image_url: "Main Product Photo",
  gallery_images: "Extra Gallery Photos",
  sku: "Product Code",
  stock_status: "For Sale Status",
  category_attributes: "Website Categories & Options",
  dimensions_summary: "Product Sizes & Weight",
  model_3d_glb_url: "3D Preview File",
  model_3d_usdz_url: "Phone AR Preview File",
  product_video_url: "Product Video Link",
  acf_meta_summary: "Website Extra Fields (read-only)",
  slug: "Website Address Name",
  variations: "Product Sizes (Size Menu)",
};

function hubStockStatusLabel(hub: HubRowSnapshot): string | null {
  return hubVisibilityParityLabel({
    isWebVisible: hub.isWebVisible,
    syncToWoo: hub.syncToWoo,
  });
}

function summarizeWooCategories(raw: unknown): string | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const names = raw
    .map((c) => {
      if (!c || typeof c !== "object") return null;
      const name = (c as { name?: unknown }).name;
      return typeof name === "string" && name.trim() ? name.trim() : null;
    })
    .filter((n): n is string => Boolean(n));
  return names.length ? names.join(", ") : null;
}

function summarizeWooAttributes(raw: unknown): string | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const parts: string[] = [];
  for (const a of raw) {
    if (!a || typeof a !== "object") continue;
    const row = a as { name?: unknown; options?: unknown; option?: unknown };
    const name = typeof row.name === "string" ? row.name.trim() : "";
    if (!name) continue;
    let opts = "";
    if (Array.isArray(row.options)) {
      opts = row.options
        .filter((o): o is string => typeof o === "string" && o.trim().length > 0)
        .join("|");
    } else if (typeof row.option === "string" && row.option.trim()) {
      opts = row.option.trim();
    }
    parts.push(opts ? `${name}: ${opts}` : name);
  }
  return parts.length ? parts.join("; ") : null;
}

const SUBHEADER_META_KEYS = [
  "_ccpatio_subheader_text",
  "ccpatio_subheader_text",
] as const;

const ACF_META_SUMMARY_KEYS = [
  "acf_fabric_swatches_json",
  "acf_powder_swatches_json",
  "acf_dekton_swatches_json",
  "acf_3d_model_glb_url",
  "acf_3d_model_usdz_url",
  "_ccpatio_addons_json",
  "_ccpatio_surface_profile",
  "ironwood_price",
  "dekton_sidearm_price",
  "arms_price",
  "casters_price",
  "fly_tables_price",
  "umbrella_holder_price",
] as const;

function metaStringByKeys(
  meta: Array<{ key: string; value: unknown }>,
  keys: readonly string[],
): string | null {
  for (const want of keys) {
    for (const row of meta) {
      if (row.key !== want) continue;
      if (typeof row.value === "string" && row.value.trim()) return row.value.trim();
      if (row.value != null && typeof row.value !== "object") {
        const s = String(row.value).trim();
        if (s) return s;
      }
    }
  }
  return null;
}

function summarizeAcfMeta(
  meta: Array<{ key: string; value: unknown }>,
): string | null {
  const parts: string[] = [];
  for (const key of ACF_META_SUMMARY_KEYS) {
    const hit = meta.find((m) => m.key === key);
    if (!hit) continue;
    const raw = hit.value;
    if (raw == null || raw === "") continue;
    const preview =
      typeof raw === "string"
        ? raw.length > 48
          ? `${raw.slice(0, 45)}…`
          : raw
        : typeof raw === "number"
          ? String(raw)
          : "[set]";
    parts.push(`${key}=${preview}`);
  }
  return parts.length ? parts.join("; ") : null;
}

/** Normalize Hub / Woo dim+weight into a comparable plain summary. */
export function formatDimensionsSummary(input: {
  lengthIn?: number | null;
  widthIn?: number | null;
  heightIn?: number | null;
  weightLb?: number | null;
  diameterIn?: number | null;
}): string | null {
  const parts: string[] = [];
  const L = normPrice(input.lengthIn);
  const W = normPrice(input.widthIn);
  const H = normPrice(input.heightIn);
  const D = normPrice(input.diameterIn);
  const Wt = normPrice(input.weightLb);
  if (L != null || W != null || H != null) {
    parts.push(
      `L${L ?? "—"}×W${W ?? "—"}×H${H ?? "—"} in`,
    );
  }
  if (D != null) parts.push(`⌀${D} in`);
  if (Wt != null) parts.push(`${Wt} lb`);
  return parts.length ? parts.join(" · ") : null;
}

function hubCategoryAttributesSummary(hub: HubRowSnapshot): string | null {
  if (normText(hub.categoryAttributesSummary)) {
    return normText(hub.categoryAttributesSummary);
  }
  const parts = [
    normText(hub.collectionLabel),
    normText(hub.drawingSection),
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

function isHubValueEmpty(v: string | number | null | undefined): boolean {
  if (v == null) return true;
  if (typeof v === "number") return false;
  return String(v).trim().length === 0;
}

const SSOT_DENY = new Set<string>(WOO_HARVEST_SSOT_DENYLIST);

function normText(v: unknown): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  return s.length ? s : null;
}

function normPrice(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = Number(String(v).replace(/[^0-9.-]+/g, ""));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

function valuesEqual(
  a: string | number | null,
  b: string | number | null,
): boolean {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  if (typeof a === "number" || typeof b === "number") {
    return normPrice(a) === normPrice(b);
  }
  const na = normalizeHubWooCompareText(a);
  const nb = normalizeHubWooCompareText(b);
  if (na == null && nb == null) return true;
  if (na == null || nb == null) return false;
  return na === nb;
}

function stripHtml(raw: string): string {
  return raw
    .replace(/\[\/?[\w\-]+[^\]]*\]/g, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function sizeLabelFromHubDims(hub: {
  overallWidthIn?: number | null;
  overallDepthIn?: number | null;
  diameterIn?: number | null;
  productName?: string | null;
}): string | null {
  const fromDims = familyVariantSizeLabel({
    widthIn: hub.overallWidthIn,
    depthIn: hub.overallDepthIn,
    diameterIn: hub.diameterIn,
  });
  if (fromDims) return fromDims;
  return null;
}

/** Pure: build field diffs + default Keep Hub on SSOT price + 3-way Intelligent Pre-Fill. */
export function computeWooHubRowDiffs(input: {
  hub: HubRowSnapshot;
  woo: WooProductSnapshot | null;
  live?: LiveWebsiteProductSnapshot | null;
  portalEditedLocks?: Set<string> | null;
  hubVariations?: HubWooVariationSide[] | null;
  /** Optional live-write flag from the action layer (env read stays out of pure diffs). */
  liveWriteActive?: boolean;
  /** Optional database add-on catalog merged with standard upgrades. */
  catalogAddons?: StorefrontAddonView[] | null;
}): WooHubRowDiscrepancy {
  const { hub, woo } = input;
  const live = input.live ?? null;
  const locks = input.portalEditedLocks ?? null;
  const operatorLocked = hub.operatorLockedFields ?? [];
  const membershipEarly = parseWooSizeFamilyMembership(hub.attributes);
  const childCtx = resolveHubWooChildVariationContext({
    globalSku: hub.globalSku,
    attributes: hub.attributes,
    membership: membershipEarly,
  });
  const liveWriteActive = input.liveWriteActive === true;

  const hubVariations: HubWooVariationSide[] =
    input.hubVariations && input.hubVariations.length > 0
      ? input.hubVariations
      : [
          {
            sku: hub.globalSku,
            sizeLabel:
              sizeLabelFromHubDims(hub) ||
              normText(hub.storefrontDisplayTitle) ||
              normText(hub.productName),
          },
        ];
  const wooVariations: HubWooVariationSide[] = (woo?.variations ?? [])
    .filter((v) => v.sku || v.sizeLabel)
    .map((v) => ({ sku: v.sku || `woo-${v.id ?? "x"}`, sizeLabel: v.sizeLabel }));
  const wooIsSimple =
    String(woo?.productType ?? "")
      .trim()
      .toLowerCase() === "simple";
  // Simple singleton: treat the parent itself as the lone Woo variation when none listed.
  // Mirror Hub size label when present so Product Sizes does not false-positive as Hub size vs "—".
  if (woo && wooVariations.length === 0 && (woo.sku || woo.name)) {
    const hubSize = sizeLabelFromHubDims(hub);
    wooVariations.push({
      sku: woo.sku || hub.globalSku,
      sizeLabel: wooIsSimple
        ? hubSize || normText(woo.name)
        : hubSize
          ? null
          : normText(woo.name),
    });
  }
  const variationRows = diffHubWooVariations(hubVariations, wooVariations);
  const variationSummaryRaw = formatVariationDiffSummary(variationRows);
  // Simple singletons (no child variations in the family) never dirty Product Sizes (Size Menu).
  const isSimpleSingletonFamily =
    wooIsSimple && hubVariations.length <= 1 && !childCtx.isChildVariation;
  const variationSummary = isSimpleSingletonFamily
    ? {
        hubText: variationSummaryRaw.hubText,
        wooText: variationSummaryRaw.wooText,
        diffCount: 0,
      }
    : variationSummaryRaw;

  const hubPrimaryImage =
    normText(hub.imageUrl) || normText(hub.model3dPosterUrl);
  const hubGallery = joinGallerySummary(hub.galleryImageUrls ?? null);
  const wooGallery = joinGallerySummary(woo?.galleryImageUrls ?? null);
  const hubCategoryAttrs = hubCategoryAttributesSummary(hub);
  const wooCategoryAttrs =
    [normText(woo?.categoriesSummary), normText(woo?.attributesSummary)]
      .filter(Boolean)
      .join(" · ") || null;
  const hubDims = formatDimensionsSummary({
    lengthIn: hub.overallWidthIn,
    widthIn: hub.overallDepthIn,
    heightIn: hub.overallHeightIn,
    weightLb: hub.netWeightLbs,
    diameterIn: hub.diameterIn,
  });
  const wooDims =
    normText(woo?.dimensionsSummary) ||
    formatDimensionsSummary({
      lengthIn: woo?.lengthIn,
      widthIn: woo?.widthIn,
      heightIn: woo?.heightIn,
      weightLb: woo?.weightLb,
    });
  const wooDimsParsed = wooDims ? parseDimensionsSummaryForApply(wooDims) : null;
  const wooDimsAreCrate = wooDimsLookCrated({
    globalSku: hub.globalSku,
    lengthIn: woo?.lengthIn ?? wooDimsParsed?.lengthIn,
    widthIn: woo?.widthIn ?? wooDimsParsed?.widthIn,
    overallWidthIn: hub.overallWidthIn,
    overallDepthIn: hub.overallDepthIn,
  });

  const familyKeyForAddons = websiteFamilyKeyFor({
    globalSku: hub.globalSku,
    productName: hub.productName ?? "",
    storefrontDisplayTitle: hub.storefrontDisplayTitle,
    attributes: hub.attributes ?? null,
  });
  const effectiveAddonCatalog =
    input.catalogAddons && input.catalogAddons.length > 0
      ? mergeAddonCatalogWithTopMigration(input.catalogAddons)
      : topAddonMigrationCatalogViews();
  const effectiveAssignedAddons = applyTopAddonMigrationAssignments(
    Array.isArray(hub.assignedAddons) ? hub.assignedAddons : null,
    familyKeyForAddons,
  );
  const resolvedHubAddons = resolveListingStorefrontAddons(
    effectiveAssignedAddons,
    effectiveAddonCatalog,
    { globalSku: hub.globalSku },
  );
  const parsedWebsiteExtras = parseWebsiteExtraFieldUpgrades(
    woo?.acfMetaSummary ?? null,
  );
  const hubSurfaceProfile = inferSurfaceProfile({
    productName: hub.productName ?? hub.storefrontDisplayTitle ?? null,
    attributes: hub.attributes ?? null,
  });
  const hubHasFabricSwatches =
    hubSurfaceProfile === "Cushion + Frame" ||
    hubSurfaceProfile === "Cushion + Pillow + Frame" ||
    hubSurfaceProfile === "Cushion Fabric Only" ||
    hubSurfaceProfile === "Umbrella Canopy + Frame";
  const hubHasPowderSwatches =
    hubSurfaceProfile !== "Cushion Fabric Only" &&
    hubSurfaceProfile !== "Finish / Hardware Only [Heaters, Lamps, Pool]";
  const hubHasDektonSwatches =
    surfaceProfileRequiresDekton(hubSurfaceProfile) ||
    resolvedHubAddons.some((a) => a.requiresDektonFinish);
  const extraFieldUpgradeSummary = summarizeHubUpgradesAgainstWebsiteExtraFields(
    resolvedHubAddons.map((a) => ({
      addonSku: a.addonSku,
      label: a.label,
      priceDelta: a.priceDelta,
      unitPrice: a.unitPrice,
    })),
    parsedWebsiteExtras,
    {
      hasFabricSwatches: hubHasFabricSwatches,
      hasPowderSwatches: hubHasPowderSwatches,
      hasDektonSwatches: hubHasDektonSwatches,
      has3dPreview: Boolean(normText(hub.model3dGlbUrl)),
      hasPhoneArPreview: Boolean(normText(hub.model3dUsdzUrl)),
      surfaceProfile: hubSurfaceProfile,
    },
  );
  const acfHubSummaryValue =
    resolvedHubAddons.length > 0 || parsedWebsiteExtras.hasAnyEntries
      ? extraFieldUpgradeSummary.hubDisplayText
      : null;

  const activeSectional =
    hub.sectionalBundle ??
    readSectionalBundleFromListingMeta(hub.model3dMaterialSlots);
  const sectionalSummary = (() => {
    if (!activeSectional?.isMultiPieceSet || activeSectional.components.length < 2) {
      return null;
    }
    const infoMap = new Map<string, SectionalComponentCatalogInfo>();
    for (const c of hub.sectionalComponentsInfo ?? []) {
      if (c?.sku) infoMap.set(c.sku.trim().toUpperCase(), c);
    }
    return summarizeSectionalDimensions(activeSectional, infoMap);
  })();

  const hubMarketingDisplay = (() => {
    const base = normText(hub.marketingDescription);
    if (!sectionalSummary) return base;
    if (base && base.includes("Included Pieces & Dimensions")) return base;
    return base
      ? `${base}\n\n${sectionalSummary.includedPiecesPlainText}`
      : sectionalSummary.includedPiecesPlainText;
  })();

  const hubDimsDisplay = (() => {
    if (!sectionalSummary) return hubDims;
    return hubDims
      ? `${hubDims} · ${sectionalSummary.summaryText}`
      : sectionalSummary.summaryText;
  })();

  const friendlyNameResult = generateCleanFriendlyProductName(
    hub.storefrontDisplayTitle,
    [hub.productName, live?.title, woo?.name],
  );
  const warrantyDefaults = resolveWarrantyDefaults({
    globalSku: hub.globalSku,
    productOrigin: hub.productOrigin,
    thirdPartyBrand: hub.thirdPartyBrand,
    hasThirdPartySource: Boolean(hub.thirdPartyBrand),
    productName: friendlyNameResult.cleanTitle || hub.productName,
    collectionLabel: hub.collectionLabel,
    drawingSection: hub.drawingSection,
    surfaceProfile: hubSurfaceProfile,
  });
  const seoDefaults = !friendlyNameResult.needsFriendlyName
    ? generateCleanSeoMetadata({
        cleanTitle: friendlyNameResult.cleanTitle,
        globalSku: hub.globalSku,
        collectionLabel: hub.collectionLabel,
        drawingSection: hub.drawingSection,
        surfaceProfile: hubSurfaceProfile,
        marketingDescription:
          hubMarketingDisplay || live?.description || (woo?.description ? stripHtml(woo.description) : null),
        isThirdParty: warrantyDefaults.isThirdParty,
        existingSlug: hub.slug,
      })
    : null;
  const defaultMaterialsCare = buildArchetypeSafeMaterialsAndCare({
    isThirdParty: warrantyDefaults.isThirdParty,
    globalSku: hub.globalSku,
    productName: friendlyNameResult.cleanTitle || hub.productName,
    drawingSection: hub.drawingSection,
    surfaceProfile: hubSurfaceProfile,
  });
  const hubWarrantyDisplay = formatWarrantySummary(
    hub.warrantyTermMonths,
    hub.warrantyCovers,
  );
  const liveGallery = joinGallerySummary(live?.galleryImageUrls ?? null);

  const INLINE_EDITABLE_FIELDS = new Set<WooHubDiffField>([
    "storefront_display_title",
    "subheader_text",
    "marketing_description",
    "construction_details",
    "warranty_summary",
    "seo_title",
    "seo_description",
    "image_url",
    "gallery_images",
    "slug",
    "product_video_url",
  ]);

  const candidates: Array<{
    field: WooHubDiffField;
    hubValue: string | number | null;
    wooValue: string | number | null;
    liveValue?: string | number | null;
    brandDefault?: string | null;
  }> = [
    {
      field: "aluminum_msrp",
      hubValue: hub.aluminumMsrp,
      wooValue: woo?.regularPrice ?? null,
      liveValue: live?.livePrice ?? null,
    },
    {
      field: "sale_price",
      hubValue: hub.salePrice ?? null,
      wooValue: woo?.salePrice ?? null,
    },
    {
      field: "storefront_display_title",
      hubValue: normText(hub.storefrontDisplayTitle) ?? normText(hub.productName),
      wooValue: normText(woo?.name),
      liveValue: normText(live?.title),
    },
    {
      field: "marketing_description",
      hubValue: hubMarketingDisplay,
      wooValue: woo?.description ? stripHtml(woo.description) || null : null,
      liveValue: normText(live?.description),
    },
    {
      field: "construction_details",
      hubValue: normText(hub.constructionDetails),
      wooValue: null,
      liveValue: normText(live?.constructionDetails),
      brandDefault: defaultMaterialsCare,
    },
    {
      field: "warranty_summary",
      hubValue: hubWarrantyDisplay,
      wooValue: null,
      liveValue: null,
      brandDefault: warrantyDefaults.warrantyCovers,
    },
    {
      field: "seo_title",
      hubValue: normText(hub.seoTitle),
      wooValue: normText(woo?.seoTitle),
      liveValue: null,
      brandDefault: seoDefaults?.seoTitle ?? null,
    },
    {
      field: "seo_description",
      hubValue: normText(hub.seoDescription),
      // Phase 0c: Rank Math meta description, decoupled from the (empty) short_description.
      wooValue: normText(woo?.seoDescription),
      liveValue: null,
      brandDefault: seoDefaults?.seoDescription ?? null,
    },
    {
      field: "subheader_text",
      hubValue: normText(hub.subheaderText),
      wooValue: normText(woo?.subheaderText),
    },
    {
      field: "image_url",
      hubValue: hubPrimaryImage,
      wooValue: normText(woo?.imageUrl),
      liveValue: normText(live?.imageUrl),
    },
    {
      field: "gallery_images",
      hubValue: hubGallery,
      wooValue: wooGallery,
      liveValue: liveGallery,
    },
    {
      field: "sku",
      hubValue: normText(hub.wooSku) ?? normText(hub.globalSku),
      wooValue: normText(woo?.sku),
    },
    {
      field: "stock_status",
      hubValue: hubStockStatusLabel(hub),
      wooValue: normText(woo?.stockStatus),
    },
    {
      field: "category_attributes",
      hubValue: hubCategoryAttrs,
      wooValue: wooCategoryAttrs,
    },
    {
      field: "dimensions_summary",
      hubValue: hubDimsDisplay,
      wooValue: wooDims,
    },
    {
      field: "model_3d_glb_url",
      hubValue: normText(hub.model3dGlbUrl),
      wooValue: normText(woo?.glbUrl),
    },
    {
      field: "model_3d_usdz_url",
      hubValue: normText(hub.model3dUsdzUrl),
      wooValue: normText(woo?.usdzUrl),
    },
    {
      field: "product_video_url",
      hubValue: normText(hub.productVideoUrl),
      wooValue: normText(woo?.productVideoUrl),
    },
    {
      field: "acf_meta_summary",
      hubValue: acfHubSummaryValue,
      wooValue: normText(woo?.acfMetaSummary),
    },
    {
      field: "slug",
      hubValue: normText(hub.slug),
      wooValue: normText(woo?.slug),
      liveValue: normText(live?.slug),
    },
    {
      field: "variations",
      hubValue: variationSummary.hubText,
      wooValue: variationSummary.wooText === "—" ? null : variationSummary.wooText,
    },
  ];

  const fields: WooHubFieldDiff[] = candidates.map((c) => {
    const variationField = c.field === "variations";
    const skuField = c.field === "sku";
    const stockField = c.field === "stock_status";
    const slugField = c.field === "slug";
    const slugGuard = blockChildSlugSyncChoice({
      field: c.field,
      isChildVariation: childCtx.isChildVariation,
      slugOwnedByParent: childCtx.slugOwnedByParent,
    });
    const unequal = stockField
      ? !hubWooStatusEquivalent(
          c.hubValue == null ? null : String(c.hubValue),
          c.wooValue == null ? null : String(c.wooValue),
        )
      : !valuesEqual(c.hubValue, c.wooValue);
    const acfUpgradeSetMatched =
      c.field === "acf_meta_summary" &&
      (c.wooValue == null || extraFieldUpgradeSummary.allExtraFieldsMatchedInHub);
    const eitherPresent = c.hubValue != null || c.wooValue != null;
    const isEnrichOnlyField =
      c.field === "construction_details" ||
      c.field === "warranty_summary" ||
      c.field === "seo_title";
    const differs = variationField
      ? variationSummary.diffCount > 0
      : slugGuard.blocked || acfUpgradeSetMatched
        ? false
        : isEnrichOnlyField
          ? Boolean(isHubValueEmpty(c.hubValue) && (c.liveValue != null || c.brandDefault != null))
          : Boolean(woo) && unequal && eitherPresent;
    const priceField = c.field === "aluminum_msrp" || c.field === "sale_price";
    const ssotProtected =
      SSOT_DENY.has(c.field) || c.field === "aluminum_msrp" || skuField || slugGuard.blocked;
    const portalOwned = isWooInboundPortalOwnedField(c.field);
    const decision = decideWooInboundFieldUpdate({
      field: c.field,
      existingValue: c.hubValue,
      proposedValue: c.wooValue,
      operatorLockedFields: operatorLocked,
      portalEditedLocks: locks,
      sku: hub.globalSku,
      fillEmptyOnly: false,
    });
    const skipReason =
      decision.action === "skip" ? decision.reason : null;
    const fillEmptyBackfill =
      isHubValueEmpty(c.hubValue) && (c.wooValue != null || c.liveValue != null || c.brandDefault != null);
    const lockedOrOwned =
      skipReason === "immutable_sku" ||
      skipReason === "locked" ||
      (skipReason === "portal_owned" && !fillEmptyBackfill) ||
      (portalOwned && !fillEmptyBackfill);
    const categoryField = c.field === "category_attributes";
    const informationalOnly =
      c.field === "stock_status" ||
      c.field === "acf_meta_summary" ||
      slugGuard.blocked;
    // Phase 0d: Woo `dimensions` that are crate size (build/SKU + 4) never backfill net build dims.
    const dimsFillEmptyOnly =
      c.field === "dimensions_summary" && (!fillEmptyBackfill || wooDimsAreCrate);
    const canAccept = categoryField
      ? true
      : skuField || informationalOnly || dimsFillEmptyOnly || slugGuard.blocked
        ? false
        : c.field === "aluminum_msrp"
          ? c.wooValue != null
          : variationField
            ? variationSummary.diffCount > 0 && Boolean(c.wooValue)
            : Boolean(
                differs &&
                  (c.wooValue != null || c.liveValue != null || c.brandDefault != null) &&
                  !ssotProtected &&
                  !lockedOrOwned,
              );

    const hubValue =
      slugField && slugGuard.blocked
        ? (normText(woo?.slug) ??
          (childCtx.parentAnchorSku
            ? `Owned by ${childCtx.parentAnchorSku}`
            : "Owned by parent product"))
        : c.hubValue;
    const wooValue =
      slugField && slugGuard.blocked
        ? (normText(woo?.slug) ?? c.wooValue)
        : c.wooValue;
    const liveValue =
      slugField && slugGuard.blocked ? null : (c.liveValue ?? null);
    const liveDiffersFromWoo = Boolean(
      liveValue != null &&
        wooValue != null &&
        !valuesEqual(liveValue, wooValue),
    );
    const isOperatorLocked =
      operatorLocked.includes(c.field) ||
      (c.field === "warranty_summary" &&
        (operatorLocked.includes("warranty_covers") ||
          operatorLocked.includes("warranty_term_months")));

    const prefill = evaluateIntelligentPreFill({
      field: c.field,
      hubValue,
      wooValue,
      liveValue,
      brandDefaultValue: c.brandDefault ?? null,
      operatorLocked: isOperatorLocked,
    });

    return {
      field: c.field,
      label: FIELD_LABELS[c.field],
      hubValue,
      wooValue,
      liveValue,
      liveDiffersFromWoo,
      differs,
      defaultChoice: (categoryField ? "accept_woo" : "keep_hub") as WooFieldChoice,
      ssotProtected: variationField || categoryField ? false : ssotProtected,
      acceptAllowed: canAccept,
      recommendedChoice: prefill.recommendedChoice,
      recommendedValue: prefill.recommendedValue,
      recommendedReason: prefill.recommendedReason,
      shouldGlowRecommend: prefill.shouldGlowRecommend,
      cleanedForAluminumOnly: prefill.cleanedForAluminumOnly,
      cleanedNotice: prefill.cleanedNotice,
      operatorLocked: isOperatorLocked,
      needsFriendlyName: prefill.needsFriendlyName,
      inlineEditable: INLINE_EDITABLE_FIELDS.has(c.field) && !slugGuard.blocked,
      adminPriceOnly: priceField,
    };
  });

  const membership = membershipEarly;
  const hubVariationCount = hubVariations.length;
  // Facing / size children are never the variable parent shell — even when the
  // family has many siblings under the same stem.
  const hubExpectsVariable =
    !childCtx.isChildVariation &&
    (hubVariationCount > 1 || membership.wooSizeVariationOf);
  const productShape = resolveWooProductShape({
    membership,
    hubVariationCount: childCtx.isChildVariation ? 1 : hubVariationCount,
    wooProductType: childCtx.isChildVariation
      ? null
      : (woo?.productType ?? null),
    familyProductKind: hubExpectsVariable ? "variable_parent" : "simple",
    isFacingChild: childCtx.isFacingChild,
    globalSku: hub.globalSku,
  });
  const duplicateStandaloneWooPages = flagDuplicateStandaloneWooPages({
    hubChildSkus: hubVariations.map((v) => v.sku),
    wooProducts: [],
    matchedWoo: woo
      ? {
          sku: woo.sku,
          wooProductId: woo.wooProductId,
          productType: woo.productType,
        }
      : null,
    hubExpectsVariable:
      hubVariationCount > 1 ||
      membership.wooSizeVariationOf ||
      childCtx.isFacingChild,
  });

  const buyerOptionsInput = {
    globalSku: hub.globalSku,
    productName: hub.productName,
    storefrontDisplayTitle: hub.storefrontDisplayTitle,
    attributes: hub.attributes ?? null,
    assignedAddons: hub.assignedAddons ?? null,
    catalogAddons: effectiveAddonCatalog,
    woo: woo
      ? {
          ...(woo.buyerOptionMeta ?? {}),
          attributesSummary: woo.attributesSummary ?? null,
        }
      : null,
  };
  const buyerOptions = buildHubWooBuyerOptionsComparison(buyerOptionsInput);
  const accordionSections = buildHubWooAccordionComparison(buyerOptionsInput);

  const wooIdBySku = new Map<string, number | null>();
  for (const v of woo?.variations ?? []) {
    const sku = (v.sku || "").trim().toUpperCase();
    if (sku) wooIdBySku.set(sku, v.id ?? null);
  }
  const showVariationDropdown =
    !childCtx.isChildVariation &&
    !isSimpleSingletonFamily &&
    hubVariations.length > 1;
  const variationDropdownOptions = showVariationDropdown
    ? buildParentVariationDropdownOptions(
        variationRows.map((row) => ({
          ...row,
          wooVariationId: row.wooSku
            ? (wooIdBySku.get(row.wooSku.trim().toUpperCase()) ?? null)
            : null,
        })),
      )
    : [];

  const actionableDiffCount = fields.filter(
    (f) =>
      f.differs &&
      isActionableHubWooDiffField(f.field, {
        defaultChoice: f.defaultChoice,
        wooValue: f.wooValue,
        hubValue: f.hubValue,
      }),
  ).length;

  return {
    globalSku: hub.globalSku,
    woo,
    fields,
    diffCount: actionableDiffCount,
    priceConflict: false,
    priceConflictReason: null,
    variations: isSimpleSingletonFamily
      ? variationRows.map((row) =>
          row.status === "changed" && row.hubSku && row.wooSku
            ? { ...row, status: "match" as const }
            : row,
        )
      : variationRows,
    variationDiffCount: variationSummary.diffCount,
    variationChoiceDefault: "keep_hub",
    showVariationDropdown,
    variationDropdownOptions,
    productShape,
    productShapeLabel: wooProductShapeLabel(productShape),
    duplicateStandaloneWooPages,
    isChildVariation: childCtx.isChildVariation,
    isFacingChild: childCtx.isFacingChild,
    parentAnchorSku: childCtx.parentAnchorSku,
    slugOwnedByParent: childCtx.slugOwnedByParent,
    parentSlugNotice: childCtx.slugOwnedByParent
      ? parentOwnedSlugNotice(childCtx.parentAnchorSku)
      : null,
    liveWriteActive,
    liveSyncConfirmMessage: hubWooLiveSyncConfirmMessage({
      globalSku: hub.globalSku,
      isChildVariation: childCtx.isChildVariation,
      parentAnchorSku: childCtx.parentAnchorSku,
      liveWrite: liveWriteActive,
    }),
    buyerOptions,
    accordionSections,
    extraFieldUpgradeSummary,
    liveWebsite: live,
  };
}

/** Attach measurement-aware price_conflict banner (pure when roster provided). */
export function attachPriceConflictBanner(
  discrepancy: WooHubRowDiscrepancy,
  hubRoster: HubSkuRosterEntry[],
): WooHubRowDiscrepancy {
  if (!discrepancy.woo) return discrepancy;
  const guarded = resolveInboundProductToHubSku(
    {
      title: discrepancy.woo.name,
      externalSku: discrepancy.woo.sku || discrepancy.globalSku,
      slug: discrepancy.woo.slug,
      aluminumMsrp: discrepancy.woo.regularPrice,
    },
    hubRoster,
  );
  if (guarded.result.collision === "price_conflict") {
    return {
      ...discrepancy,
      variations: discrepancy.variations ?? [],
      variationDiffCount: discrepancy.variationDiffCount ?? 0,
      variationChoiceDefault: discrepancy.variationChoiceDefault ?? "keep_hub",
      priceConflict: true,
      priceConflictReason:
        guarded.result.reasons[0] ??
        "Hub price SSOT preserved — Accept Woo on price only if intentional",
    };
  }
  return discrepancy;
}

/**
 * Pure apply planner: which fields would write given operator choices.
 * aluminum_msrp only when choice === accept_woo (never implicit).
 */
/** Fields that are informational in Hub vs Woo — never written back on Accept Woo. */
const NON_WRITABLE_DIFF_FIELDS = new Set<WooHubDiffField>([
  "sku",
  "stock_status",
  "category_attributes",
  "acf_meta_summary",
]);

const PRICE_DIFF_FIELDS = new Set<WooHubDiffField>([
  "aluminum_msrp",
  "sale_price",
]);

const TEXT_SCRUB_FIELDS = new Set<WooHubDiffField>([
  "storefront_display_title",
  "marketing_description",
  "construction_details",
  "warranty_summary",
  "seo_title",
  "seo_description",
  "subheader_text",
]);

function sanitizeOutboundFieldValue(
  field: WooHubDiffField,
  raw: string | number,
): string | number | null {
  if (typeof raw === "number") return raw;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  if (field === "storefront_display_title") {
    if (looksLikeRawSku(trimmed)) return null;
    const scrubbed = scrubPolicyCopy(trimmed).cleaned;
    return scrubbed && !looksLikeRawSku(scrubbed) ? scrubbed : null;
  }
  if (field === "seo_title") {
    return scrubPolicyCopy(trimmed).cleaned.slice(0, 60).trim() || null;
  }
  if (TEXT_SCRUB_FIELDS.has(field)) {
    return scrubPolicyCopy(trimmed).cleaned || null;
  }
  return trimmed;
}

export function planWooHubFieldApplies(input: {
  fields: WooHubFieldDiff[];
  choices: Partial<Record<WooHubDiffField, WooFieldChoice>>;
  customValues?: Partial<Record<WooHubDiffField, string>>;
  /** Defaults to true for legacy direct callers; Hub vs Woo portal actions pass false (Admin-only prices). */
  allowPriceMutation?: boolean;
}): Array<{ field: WooHubDiffField; wooValue: string | number; hubBefore: string | number | null }> {
  const allowPrice = input.allowPriceMutation !== false;
  const out: Array<{
    field: WooHubDiffField;
    wooValue: string | number;
    hubBefore: string | number | null;
  }> = [];
  for (const row of input.fields) {
    if (NON_WRITABLE_DIFF_FIELDS.has(row.field)) continue;
    const isPrice = PRICE_DIFF_FIELDS.has(row.field);
    if (isPrice && !allowPrice) continue;

    const customRaw = input.customValues?.[row.field];
    const hasCustom =
      !isPrice &&
      typeof customRaw === "string" &&
      customRaw.trim().length > 0;
    const choice = input.choices[row.field] ?? row.defaultChoice;

    if (choice === "custom" || hasCustom) {
      if (isPrice) continue;
      const sanitized = sanitizeOutboundFieldValue(row.field, customRaw ?? "");
      if (sanitized == null) continue;
      if (valuesEqual(row.hubValue, sanitized)) continue;
      out.push({
        field: row.field,
        wooValue: sanitized,
        hubBefore: row.hubValue,
      });
      continue;
    }

    if (choice === "accept_live") {
      const candidate = row.liveValue ?? row.recommendedValue ?? row.wooValue;
      if (candidate == null) continue;
      const sanitized = sanitizeOutboundFieldValue(row.field, candidate);
      if (sanitized == null) continue;
      out.push({
        field: row.field,
        wooValue: sanitized,
        hubBefore: row.hubValue,
      });
      continue;
    }

    if (choice !== "accept_woo") continue;
    const candidate = row.wooValue ?? row.recommendedValue;
    if (candidate == null) continue;
    if (!row.acceptAllowed && row.field !== "aluminum_msrp") continue;
    if (row.field === "aluminum_msrp" || row.ssotProtected) {
      if (choice !== "accept_woo") continue;
    }
    const sanitized = isPrice
      ? candidate
      : sanitizeOutboundFieldValue(row.field, candidate);
    if (sanitized == null) continue;
    out.push({
      field: row.field,
      wooValue: sanitized,
      hubBefore: row.hubValue,
    });
  }
  return out;
}

function wooSizeLabelFromAttributes(attrs: unknown): string | null {
  if (!Array.isArray(attrs)) return null;
  for (const a of attrs) {
    if (!a || typeof a !== "object") continue;
    const row = a as { name?: unknown; option?: unknown; options?: unknown };
    const name = String(row.name ?? "").toLowerCase();
    if (!/size|dimension|width|depth|diameter/.test(name)) continue;
    if (typeof row.option === "string" && row.option.trim()) return row.option.trim();
    if (Array.isArray(row.options) && row.options.length === 1) {
      const only = row.options[0];
      if (typeof only === "string" && only.trim()) return only.trim();
    }
  }
  // Fall back: first attribute option on a variation.
  for (const a of attrs) {
    if (!a || typeof a !== "object") continue;
    const row = a as { option?: unknown };
    if (typeof row.option === "string" && row.option.trim()) return row.option.trim();
  }
  return null;
}

function parseWooVariationRow(raw: Record<string, unknown>): WooVariationSnapshot {
  const img =
    raw.image && typeof raw.image === "object"
      ? (raw.image as { src?: unknown }).src
      : null;
  return {
    id:
      typeof raw.id === "number"
        ? raw.id
        : Number.isFinite(Number(raw.id))
          ? Number(raw.id)
          : null,
    sku: String(raw.sku ?? "").trim().toUpperCase(),
    sizeLabel: wooSizeLabelFromAttributes(raw.attributes),
    regularPrice: normPrice(raw.regular_price ?? raw.price),
    imageUrl: typeof img === "string" ? normText(img) : null,
  };
}

function parseWooDimensions(raw: Record<string, unknown>): {
  lengthIn: number | null;
  widthIn: number | null;
  heightIn: number | null;
  weightLb: number | null;
  dimensionsSummary: string | null;
} {
  const dims =
    raw.dimensions && typeof raw.dimensions === "object"
      ? (raw.dimensions as Record<string, unknown>)
      : {};
  const lengthIn = normPrice(dims.length);
  const widthIn = normPrice(dims.width);
  const heightIn = normPrice(dims.height);
  const weightLb = normPrice(raw.weight);
  return {
    lengthIn,
    widthIn,
    heightIn,
    weightLb,
    dimensionsSummary: formatDimensionsSummary({
      lengthIn,
      widthIn,
      heightIn,
      weightLb,
    }),
  };
}

/** Exported for Vitest — parse a raw Woo REST product into Hub vs Woo snapshot. */
export function parseWooProductRowForDiff(
  raw: Record<string, unknown>,
): WooProductSnapshot {
  return parseWooProductRow(raw);
}

function parseWooProductRow(raw: Record<string, unknown>): WooProductSnapshot {
  const metaRaw = Array.isArray(raw.meta_data) ? raw.meta_data : [];
  const meta = metaRaw
    .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === "object"))
    .map((m) => ({ key: String(m.key ?? ""), value: m.value }));
  const threeD = extractWp3dMeta(meta);
  const images = Array.isArray(raw.images) ? raw.images : [];
  const imageSrcs = images
    .map((i) => {
      if (!i || typeof i !== "object") return null;
      const src = (i as { src?: unknown }).src;
      return typeof src === "string" ? normText(src) : null;
    })
    .filter((s): s is string => Boolean(s));
  const imageUrl =
    imageSrcs[0] ||
    (typeof raw.primary_image_url === "string" ? normText(raw.primary_image_url) : null);
  const galleryImageUrls = imageSrcs.slice(1);
  const dimParsed = parseWooDimensions(raw);

  return {
    wooProductId:
      typeof raw.id === "number"
        ? raw.id
        : Number.isFinite(Number(raw.id))
          ? Number(raw.id)
          : null,
    sku: String(raw.sku ?? "").trim().toUpperCase(),
    name: String(raw.name ?? ""),
    slug: normText(raw.slug),
    regularPrice: normPrice(raw.regular_price ?? raw.price),
    salePrice: normPrice(raw.sale_price),
    description: normText(raw.description),
    shortDescription: normText(raw.short_description),
    ...readWooSeoMeta(meta),
    subheaderText: metaStringByKeys(meta, SUBHEADER_META_KEYS),
    imageUrl: normText(imageUrl),
    galleryImageUrls,
    stockStatus: normText(raw.stock_status) ?? (raw.in_stock === false ? "outofstock" : null),
    categoriesSummary: summarizeWooCategories(raw.categories),
    attributesSummary: summarizeWooAttributes(raw.attributes),
    dimensionsSummary: dimParsed.dimensionsSummary,
    lengthIn: dimParsed.lengthIn,
    widthIn: dimParsed.widthIn,
    heightIn: dimParsed.heightIn,
    weightLb: dimParsed.weightLb,
    glbUrl: threeD.glbUrl,
    usdzUrl: threeD.usdzUrl,
    productVideoUrl: threeD.videoUrl,
    acfMetaSummary: summarizeAcfMeta(meta),
    productType: normText(raw.type),
    variations: [],
    buyerOptionMeta: parseWooBuyerOptionMeta(meta),
  };
}

async function fetchWooVariationsForProduct(
  productId: number,
): Promise<WooVariationSnapshot[]> {
  const res = await wooV3Fetch<unknown[]>(
    `/products/${productId}/variations?per_page=100&status=any`,
  );
  const rows = Array.isArray(res.data) ? res.data : [];
  const out: WooVariationSnapshot[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    out.push(parseWooVariationRow(row as Record<string, unknown>));
  }
  return out;
}

export async function fetchWooSnapshotForHubSku(
  globalSku: string,
): Promise<WooProductSnapshot | null> {
  const sku = globalSku.trim().toUpperCase();
  if (!sku) return null;
  const candidates = catalogSkuLookupCandidates(sku, {
    isVariable: /-PARENT$/i.test(sku),
  });
  for (const candidate of candidates) {
    const res = await wooV3Fetch<unknown[]>(
      `/products?sku=${encodeURIComponent(candidate)}&status=any&per_page=5`,
    );
    const rows = Array.isArray(res.data) ? res.data : [];
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const snap = parseWooProductRow(row as Record<string, unknown>);
      if (!snap.sku && !snap.wooProductId) continue;
      if (
        snap.wooProductId &&
        (snap.productType === "variable" || /-PARENT$/i.test(snap.sku))
      ) {
        try {
          snap.variations = await fetchWooVariationsForProduct(snap.wooProductId);
        } catch {
          snap.variations = [];
        }
      }
      return snap;
    }
  }
  return null;
}

/** Hub family size sides for variation-aware Hub vs Woo diff (stem + explicit parent key). */
export async function loadHubFamilyVariationSides(
  globalSku: string,
): Promise<HubWooVariationSide[]> {
  const sku = globalSku.trim().toUpperCase();
  if (!sku) return [];
  const stem = deriveFamilyStem(sku);
  const db = getDb();

  const [seedAttr] = await db
    .select({ attributes: sku_mappings.attributes })
    .from(sku_mappings)
    .where(eq(sku_mappings.global_sku, sku))
    .limit(1);
  const membership = parseWooSizeFamilyMembership(
    (seedAttr?.attributes as Record<string, unknown> | null) ?? null,
  );
  const parentKey = membership.wooSizeParentKey;

  const rows = await db
    .select({
      globalSku: ecommerce_listings.global_sku,
      wooSku: ecommerce_listings.woo_sku,
      productName: ecommerce_listings.product_name,
      storefrontDisplayTitle: ecommerce_listings.storefront_display_title,
      overallWidthIn: finished_goods_catalog.overall_width_in,
      overallDepthIn: finished_goods_catalog.overall_depth_in,
      diameterIn: finished_goods_catalog.diameter_in,
      attributes: sku_mappings.attributes,
    })
    .from(ecommerce_listings)
    .leftJoin(
      finished_goods_catalog,
      eq(finished_goods_catalog.global_sku, ecommerce_listings.global_sku),
    )
    .leftJoin(
      sku_mappings,
      eq(sku_mappings.global_sku, ecommerce_listings.global_sku),
    )
    .where(
      and(
        isNull(ecommerce_listings.archived_at),
        parentKey
          ? or(
              ilike(ecommerce_listings.global_sku, `${stem}%`),
              sql`lower(coalesce(${sku_mappings.attributes}->>'woo_size_parent_key', '')) = ${parentKey}`,
            )
          : ilike(ecommerce_listings.global_sku, `${stem}%`),
      ),
    );

  const seen = new Set<string>();
  const sides: HubWooVariationSide[] = [];
  for (const row of rows) {
    const rowSku = row.globalSku.trim().toUpperCase();
    if (seen.has(rowSku)) continue;
    // When an explicit parent key is set, only keep stem siblings OR same parent key.
    if (parentKey) {
      const rowMembership = parseWooSizeFamilyMembership(
        (row.attributes as Record<string, unknown> | null) ?? null,
      );
      const stemHit = rowSku.startsWith(stem);
      const keyHit = rowMembership.wooSizeParentKey === parentKey;
      if (!stemHit && !keyHit) continue;
    }
    seen.add(rowSku);
    const width = normPrice(row.overallWidthIn);
    const depth = normPrice(row.overallDepthIn);
    const diameter = normPrice(row.diameterIn);
    const sizeLabel =
      familyVariantSizeLabel({
        widthIn: width,
        depthIn: depth,
        diameterIn: diameter,
      }) || null;
    sides.push({
      sku: row.globalSku,
      sizeLabel,
    });
  }
  if (sides.length === 0) {
    sides.push({ sku, sizeLabel: null });
  }
  return sides;
}

export async function loadHubRowSnapshot(
  globalSku: string,
): Promise<HubRowSnapshot | null> {
  const sku = globalSku.trim().toUpperCase();
  const db = getDb();
  const [row] = await db
    .select({
      id: ecommerce_listings.id,
      globalSku: ecommerce_listings.global_sku,
      wooSku: ecommerce_listings.woo_sku,
      productName: ecommerce_listings.product_name,
      storefrontDisplayTitle: ecommerce_listings.storefront_display_title,
      marketingDescription: ecommerce_listings.marketing_description,
      constructionDetails: ecommerce_listings.construction_details,
      seoTitle: ecommerce_listings.seo_title,
      seoDescription: ecommerce_listings.seo_description,
      subheaderText: ecommerce_listings.subheader_text,
      slug: ecommerce_listings.slug,
      aluminumMsrp: ecommerce_listings.aluminum_msrp,
      salePrice: ecommerce_listings.sale_price,
      model3dGlbUrl: ecommerce_listings.model_3d_glb_url,
      model3dUsdzUrl: ecommerce_listings.model_3d_usdz_url,
      model3dPosterUrl: ecommerce_listings.model_3d_poster_url,
      galleryImageUrls: ecommerce_listings.gallery_image_urls,
      productVideoUrl: ecommerce_listings.product_video_url,
      collectionLabel: ecommerce_listings.collection_label,
      drawingSection: ecommerce_listings.drawing_section,
      operatorLockedFields: ecommerce_listings.operator_locked_fields,
      assignedAddons: ecommerce_listings.assigned_addons,
      model3dMaterialSlots: ecommerce_listings.model_3d_material_slots,
      imageUrl: finished_goods_catalog.image_url,
      warrantyTermMonths: finished_goods_catalog.warranty_term_months,
      warrantyCovers: finished_goods_catalog.warranty_covers,
      isWebVisible: finished_goods_catalog.is_web_visible,
      overallWidthIn: finished_goods_catalog.overall_width_in,
      overallDepthIn: finished_goods_catalog.overall_depth_in,
      overallHeightIn: finished_goods_catalog.overall_height_in,
      netWeightLbs: finished_goods_catalog.net_weight_lbs,
      diameterIn: finished_goods_catalog.diameter_in,
      attributes: sku_mappings.attributes,
      productOrigin: sku_mappings.product_origin,
      syncToWoo: sku_mappings.sync_to_woo,
    })
    .from(ecommerce_listings)
    .leftJoin(
      finished_goods_catalog,
      eq(finished_goods_catalog.global_sku, ecommerce_listings.global_sku),
    )
    .leftJoin(sku_mappings, eq(sku_mappings.global_sku, ecommerce_listings.global_sku))
    .where(
      and(
        isNull(ecommerce_listings.archived_at),
        eq(ecommerce_listings.global_sku, sku),
      ),
    )
    .limit(1);
  if (!row) return null;
  const [tpRow] = await db
    .select({ vendorName: third_party_sources.vendor_name })
    .from(third_party_sources)
    .where(eq(third_party_sources.global_sku, sku))
    .limit(1);
  return {
    id: row.id,
    globalSku: row.globalSku,
    wooSku: row.wooSku,
    productName: row.productName,
    storefrontDisplayTitle: row.storefrontDisplayTitle,
    marketingDescription: row.marketingDescription,
    constructionDetails: row.constructionDetails,
    seoTitle: row.seoTitle,
    seoDescription: row.seoDescription,
    warrantyTermMonths: row.warrantyTermMonths,
    warrantyCovers: row.warrantyCovers,
    productOrigin: row.productOrigin,
    thirdPartyBrand: tpRow?.vendorName ?? null,
    subheaderText: row.subheaderText,
    slug: row.slug,
    aluminumMsrp: normPrice(row.aluminumMsrp),
    salePrice: normPrice(row.salePrice),
    imageUrl: row.imageUrl,
    galleryImageUrls: Array.isArray(row.galleryImageUrls)
      ? (row.galleryImageUrls as string[])
      : [],
    model3dPosterUrl: row.model3dPosterUrl,
    model3dGlbUrl: row.model3dGlbUrl,
    model3dUsdzUrl: row.model3dUsdzUrl,
    productVideoUrl: row.productVideoUrl,
    isWebVisible: row.isWebVisible ?? null,
    syncToWoo: row.syncToWoo ?? null,
    collectionLabel: row.collectionLabel,
    drawingSection: row.drawingSection,
    categoryAttributesSummary: null,
    operatorLockedFields: Array.isArray(row.operatorLockedFields)
      ? (row.operatorLockedFields as string[])
      : [],
    overallWidthIn: normPrice(row.overallWidthIn),
    overallDepthIn: normPrice(row.overallDepthIn),
    overallHeightIn: normPrice(row.overallHeightIn),
    netWeightLbs: normPrice(row.netWeightLbs),
    diameterIn: normPrice(row.diameterIn),
    attributes: (row.attributes as Record<string, unknown> | null) ?? null,
    assignedAddons: Array.isArray(row.assignedAddons)
      ? (row.assignedAddons as AssignedAddonEntry[])
      : [],
    model3dMaterialSlots: Array.isArray(row.model3dMaterialSlots)
      ? (row.model3dMaterialSlots as unknown[])
      : [],
    sectionalBundle: readSectionalBundleFromListingMeta(row.model3dMaterialSlots),
    sectionalComponentsInfo: await (async () => {
      const bundle = readSectionalBundleFromListingMeta(row.model3dMaterialSlots);
      if (!bundle?.isMultiPieceSet || bundle.components.length === 0) return null;
      const compSkus = bundle.components.map((c) => c.sku);
      const compRows = await db
        .select({
          globalSku: ecommerce_listings.global_sku,
          title: ecommerce_listings.storefront_display_title,
          productName: ecommerce_listings.product_name,
          aluminumMsrp: ecommerce_listings.aluminum_msrp,
          overallWidthIn: finished_goods_catalog.overall_width_in,
          overallDepthIn: finished_goods_catalog.overall_depth_in,
          overallHeightIn: finished_goods_catalog.overall_height_in,
          netWeightLbs: finished_goods_catalog.net_weight_lbs,
        })
        .from(ecommerce_listings)
        .leftJoin(
          finished_goods_catalog,
          eq(finished_goods_catalog.global_sku, ecommerce_listings.global_sku),
        )
        .where(
          and(
            isNull(ecommerce_listings.archived_at),
            inArray(ecommerce_listings.global_sku, compSkus),
          ),
        );
      return compRows.map((c) => ({
        sku: c.globalSku,
        title: c.title || c.productName,
        aluminumMsrp: normPrice(c.aluminumMsrp),
        widthIn: normPrice(c.overallWidthIn),
        depthIn: normPrice(c.overallDepthIn),
        heightIn: normPrice(c.overallHeightIn),
        weightLb: normPrice(c.netWeightLbs),
      }));
    })(),
  };
}

/** Parse `L72×W34×H30 in · 80 lb` summaries written by formatDimensionsSummary. */
export function parseDimensionsSummaryForApply(summary: string): {
  lengthIn: number | null;
  widthIn: number | null;
  heightIn: number | null;
  weightLb: number | null;
} {
  const L = summary.match(/L([0-9.]+|—)/i)?.[1];
  const W = summary.match(/W([0-9.]+|—)/i)?.[1];
  const H = summary.match(/H([0-9.]+|—)/i)?.[1];
  const Wt = summary.match(/([0-9.]+)\s*lb/i)?.[1];
  return {
    lengthIn: L && L !== "—" ? normPrice(L) : null,
    widthIn: W && W !== "—" ? normPrice(W) : null,
    heightIn: H && H !== "—" ? normPrice(H) : null,
    weightLb: Wt ? normPrice(Wt) : null,
  };
}

export async function applyWooHubFieldChoices(input: {
  hub: HubRowSnapshot;
  fields: WooHubFieldDiff[];
  choices: Partial<Record<WooHubDiffField, WooFieldChoice>>;
  customValues?: Partial<Record<WooHubDiffField, string>>;
  allowPriceMutation?: boolean;
  actor: PortalAuditActor;
}): Promise<{
  applied: Array<{ field: WooHubDiffField; before: unknown; after: unknown }>;
  batchId: string | null;
}> {
  const planned = planWooHubFieldApplies({
    fields: input.fields,
    choices: input.choices,
    customValues: input.customValues,
    allowPriceMutation: input.allowPriceMutation,
  });
  if (planned.length === 0) {
    return { applied: [], batchId: null };
  }

  const db = getDb();
  const batchId = createPortalAuditBatchId();
  const listingSet: Record<string, unknown> = { updated_at: new Date() };
  const catalogSet: Record<string, unknown> = {};
  const beforeState: Record<string, unknown> = {};
  const afterState: Record<string, unknown> = {};
  const applied: Array<{ field: WooHubDiffField; before: unknown; after: unknown }> =
    [];

  for (const item of planned) {
    beforeState[item.field] = item.hubBefore;
    afterState[item.field] = item.wooValue;
    applied.push({
      field: item.field,
      before: item.hubBefore,
      after: item.wooValue,
    });
    switch (item.field) {
      case "aluminum_msrp":
        listingSet.aluminum_msrp = Number(item.wooValue).toFixed(2);
        break;
      case "sale_price":
        listingSet.sale_price = Number(item.wooValue).toFixed(2);
        break;
      case "storefront_display_title":
        listingSet.storefront_display_title = String(item.wooValue);
        break;
      case "marketing_description":
        listingSet.marketing_description = String(item.wooValue);
        break;
      case "construction_details":
        listingSet.construction_details = String(item.wooValue);
        break;
      case "warranty_summary": {
        const text = String(item.wooValue).trim();
        const yearMatch = text.match(/\b(\d+)\s*[- ]?year/i);
        const monthMatch = text.match(/\b(\d+)\s*[- ]?month/i);
        const termMonths = yearMatch
          ? Number(yearMatch[1]) * 12
          : monthMatch
            ? Number(monthMatch[1])
            : resolveWarrantyDefaults({
                globalSku: input.hub.globalSku,
                productOrigin: input.hub.productOrigin,
                thirdPartyBrand: input.hub.thirdPartyBrand,
                hasThirdPartySource: Boolean(input.hub.thirdPartyBrand),
                productName: input.hub.productName,
                collectionLabel: input.hub.collectionLabel,
              }).warrantyTermMonths;
        // R4 P2-1: Record canonical finished_goods_catalog columns so Undo reverts primary identically.
        beforeState.warranty_term_months = input.hub.warrantyTermMonths ?? null;
        beforeState.warranty_covers = input.hub.warrantyCovers ?? null;
        afterState.warranty_term_months = termMonths;
        afterState.warranty_covers = text;
        catalogSet.warranty_term_months = termMonths;
        catalogSet.warranty_covers = text;
        catalogSet.updated_at = new Date();
        catalogSet.updated_by = input.actor.email;
        break;
      }
      case "seo_title":
        listingSet.seo_title = String(item.wooValue).slice(0, 60);
        break;
      case "seo_description":
        listingSet.seo_description = String(item.wooValue);
        break;
      case "subheader_text":
        listingSet.subheader_text = String(item.wooValue);
        break;
      case "slug":
        listingSet.slug = String(item.wooValue);
        break;
      case "model_3d_glb_url":
        listingSet.model_3d_glb_url = String(item.wooValue);
        listingSet.model_3d_updated_at = new Date();
        break;
      case "model_3d_usdz_url":
        listingSet.model_3d_usdz_url = String(item.wooValue);
        listingSet.model_3d_updated_at = new Date();
        break;
      case "product_video_url":
        listingSet.product_video_url = String(item.wooValue);
        listingSet.model_3d_updated_at = new Date();
        break;
      case "image_url":
        catalogSet.image_url = String(item.wooValue);
        catalogSet.updated_at = new Date();
        catalogSet.updated_by = "woo-row-discrepancy";
        listingSet.model_3d_poster_url = String(item.wooValue);
        listingSet.model_3d_updated_at = new Date();
        break;
      case "gallery_images": {
        const urls = String(item.wooValue)
          .split(/\n+|\s*\|\s*/)
          .map((s) => s.trim())
          .filter(Boolean);
        // R4 P2-1: Record canonical `gallery_image_urls` array so Undo reverts primary identically to siblings.
        beforeState.gallery_image_urls = Array.isArray(input.hub.galleryImageUrls)
          ? [...input.hub.galleryImageUrls]
          : [];
        afterState.gallery_image_urls = urls;
        listingSet.gallery_image_urls = urls;
        break;
      }
      case "dimensions_summary": {
        // Fill-empty only (acceptAllowed gated): parse Woo L×W×H / weight into Hub build dims.
        const parsed = parseDimensionsSummaryForApply(String(item.wooValue));
        // Phase 0d: Woo `dimensions` that equal build/SKU size + 4 are the crate, and the Woo
        // weight beside them is crate gross. Writing them into net build dims compounds to +8 on
        // the next freight derive, so the whole dims/weight backfill is refused.
        if (
          wooDimsLookCrated({
            globalSku: input.hub.globalSku,
            lengthIn: parsed.lengthIn,
            widthIn: parsed.widthIn,
            overallWidthIn: input.hub.overallWidthIn,
            overallDepthIn: input.hub.overallDepthIn,
          })
        ) {
          applied.pop();
          afterState[item.field] = item.hubBefore;
          afterState.dimensions_summary_refused = "woo_dims_are_crate_size";
          break;
        }
        // R4 P2-1: Record canonical finished_goods_catalog dim columns so Undo reverts primary cleanly.
        if (parsed.lengthIn != null) {
          beforeState.overall_width_in =
            input.hub.overallWidthIn != null ? String(input.hub.overallWidthIn) : null;
          afterState.overall_width_in = String(parsed.lengthIn);
          catalogSet.overall_width_in = String(parsed.lengthIn);
        }
        if (parsed.widthIn != null) {
          beforeState.overall_depth_in =
            input.hub.overallDepthIn != null ? String(input.hub.overallDepthIn) : null;
          afterState.overall_depth_in = String(parsed.widthIn);
          catalogSet.overall_depth_in = String(parsed.widthIn);
        }
        if (parsed.heightIn != null) {
          beforeState.overall_height_in =
            input.hub.overallHeightIn != null ? String(input.hub.overallHeightIn) : null;
          afterState.overall_height_in = String(parsed.heightIn);
          catalogSet.overall_height_in = String(parsed.heightIn);
        }
        if (parsed.weightLb != null) {
          beforeState.net_weight_lbs =
            input.hub.netWeightLbs != null ? String(input.hub.netWeightLbs) : null;
          afterState.net_weight_lbs = String(parsed.weightLb);
          catalogSet.net_weight_lbs = String(parsed.weightLb);
        }
        catalogSet.updated_at = new Date();
        catalogSet.updated_by = "woo-row-discrepancy";
        break;
      }
      case "stock_status":
      case "category_attributes":
      case "acf_meta_summary":
      case "sku":
        // Display / sync indicators only — never mutate Hub SKU or invent stock from Woo.
        break;
      case "variations":
        // Variation Accept Woo is audited for undo; Hub size remint is operator-driven
        // via Edit Details Suggested SKU (never silent price overwrite).
        beforeState.variations_note =
          "Accepted Woo variation set snapshot; pushSkuToWoo may rebuild Hub→Woo on Keep Hub.";
        afterState.variations_woo = item.wooValue;
        // Phase 5.1: no Hub column is written for variations, so it is not an applied
        // field — keep `applied` counts honest (the audit snapshot above still records it).
        applied.pop();
        break;
      default:
        break;
    }
  }

  await db
    .update(ecommerce_listings)
    .set(listingSet)
    .where(eq(ecommerce_listings.id, input.hub.id));

  // NEW P1-4: Propagate shared family-level merchandising fields to unlocked multi-size siblings
  // (NEVER touches aluminum_msrp, sale_price, slug, variation_size, or dimensions).
  const sharedFamilyPatch: SharedFamilyFieldPatch = {};
  if ("marketing_description" in listingSet) {
    sharedFamilyPatch.marketing_description = listingSet.marketing_description as string | null;
  }
  if ("construction_details" in listingSet) {
    sharedFamilyPatch.construction_details = listingSet.construction_details as string | null;
  }
  if ("subheader_text" in listingSet) {
    sharedFamilyPatch.subheader_text = listingSet.subheader_text as string | null;
  }
  if ("seo_title" in listingSet) {
    sharedFamilyPatch.seo_title = listingSet.seo_title as string | null;
  }
  if ("seo_description" in listingSet) {
    sharedFamilyPatch.seo_description = listingSet.seo_description as string | null;
  }
  if ("gallery_image_urls" in listingSet) {
    sharedFamilyPatch.gallery_image_urls = listingSet.gallery_image_urls as string[];
  }
  let mutatedSiblings: MutatedSiblingAuditSnapshot[] = [];
  if (Object.keys(sharedFamilyPatch).length > 0) {
    const propRes = await propagateSharedFamilyFieldsToSiblings({
      sourceListingId: input.hub.id,
      sourceGlobalSku: input.hub.globalSku,
      sourceProductName: input.hub.productName ?? input.hub.globalSku,
      sourceStorefrontDisplayTitle: input.hub.storefrontDisplayTitle,
      sourceCollectionLabel: input.hub.collectionLabel,
      sharedFields: sharedFamilyPatch,
    });
    mutatedSiblings = propRes.mutatedSiblings;
  }

  if (Object.keys(catalogSet).length > 0) {
    await db
      .update(finished_goods_catalog)
      .set(catalogSet)
      .where(eq(finished_goods_catalog.global_sku, input.hub.globalSku));
  }

  await writePortalAuditEntry({
    actor: input.actor,
    actionType: "woo_discrepancy_resolved",
    entityType: "product",
    entityId: input.hub.id,
    entitySku: input.hub.globalSku,
    summary: `Accepted Woo values for ${input.hub.globalSku}: ${applied.map((a) => a.field).join(", ")}`,
    beforeState,
    afterState,
    undoable: true,
    batchId,
  });

  // R3 P1-2: Record every mutated sibling under the SAME batchId so Undo reverts primary + all siblings atomically.
  for (const sib of mutatedSiblings) {
    await writePortalAuditEntry({
      actor: input.actor,
      actionType: "woo_discrepancy_resolved",
      entityType: "product",
      entityId: sib.id,
      entitySku: sib.globalSku,
      summary: `Family copy sync from ${input.hub.globalSku} → ${sib.globalSku}: ${sib.changedFields.join(", ")}`,
      beforeState: sib.beforeState,
      afterState: sib.afterState,
      undoable: true,
      batchId,
    });
  }

  return { applied, batchId };
}

export type SharedFamilyFieldKey =
  | "marketing_description"
  | "construction_details"
  | "subheader_text"
  | "seo_title"
  | "seo_description"
  | "gallery_image_urls";

export type SharedFamilyFieldPatch = Partial<{
  marketing_description: string | null;
  construction_details: string | null;
  subheader_text: string | null;
  seo_title: string | null;
  seo_description: string | null;
  gallery_image_urls: string[];
}>;

export type MutatedSiblingAuditSnapshot = {
  id: string;
  globalSku: string;
  changedFields: SharedFamilyFieldKey[];
  beforeState: Record<string, unknown>;
  afterState: Record<string, unknown>;
  /** Full listing snapshot compatible with `portal_audit_log.before_state.listings[]`. */
  beforeListing: Record<string, unknown>;
};

const SHARED_FAMILY_LOCK_ALIASES: Record<SharedFamilyFieldKey, readonly string[]> = {
  marketing_description: ["marketing_description", "description"],
  construction_details: ["construction_details"],
  subheader_text: ["subheader_text", "subheaderText"],
  seo_title: ["seo_title"],
  seo_description: ["seo_description", "shortDescription", "short_description"],
  gallery_image_urls: ["gallery_image_urls", "gallery_images"],
};

export function familyCollectionScopeKey(input: {
  globalSku: string;
  collectionLabel?: string | null;
}): string {
  const coll = String(input.collectionLabel ?? "").trim().toLowerCase();
  if (coll && !/^(?:general|misc|miscellaneous|uncategorized|n\/a|none|other)$/i.test(coll)) {
    return coll;
  }
  const m = input.globalSku.trim().toUpperCase().match(/^FIN-([A-Z0-9]{2,5})-/);
  return m ? m[1].toLowerCase() : "";
}

/**
 * NEW P1-4 + R3 P1-1 + R3 P1-2 + R3 P2-5:
 * Propagate shared family-level merchandising fields across sibling
 * `ecommerce_listings` rows in the same parent family AND structural config sub-key.
 * - Left-joins `sku_mappings.attributes` so explicit `woo_size_parent_key` overrides match (`R3 P2-5`).
 * - Partitions by `copyConfigurationSubKeyFor` so risers/arms/back variants never cross-contaminate (`R3 P1-1`).
 * - Skips any sibling column protected in `operator_locked_fields`.
 * - NEVER touches size-specific `aluminum_msrp`, `sale_price`, `slug`, `variation_size`, or dimensions.
 * - Returns full `mutatedSiblings` `beforeState` snapshots so callers record atomic Undo audit rows (`R3 P1-2`).
 */
export async function propagateSharedFamilyFieldsToSiblings(input: {
  sourceListingId: string;
  sourceGlobalSku: string;
  sourceProductName: string;
  sourceStorefrontDisplayTitle: string | null;
  sourceCollectionLabel?: string | null;
  sourceAttributes?: Record<string, unknown> | null;
  sharedFields: SharedFamilyFieldPatch;
}): Promise<{
  updatedSiblingSkus: string[];
  mutatedSiblings: MutatedSiblingAuditSnapshot[];
}> {
  const allowedKeys: SharedFamilyFieldKey[] = [
    "marketing_description",
    "construction_details",
    "subheader_text",
    "seo_title",
    "seo_description",
    "gallery_image_urls",
  ];
  const presentKeys = allowedKeys.filter(
    (k) => input.sharedFields[k] !== undefined,
  );
  if (presentKeys.length === 0) {
    return { updatedSiblingSkus: [], mutatedSiblings: [] };
  }

  const db = getDb();
  const allActive = await db
    .select({
      id: ecommerce_listings.id,
      globalSku: ecommerce_listings.global_sku,
      productName: ecommerce_listings.product_name,
      storefrontDisplayTitle: ecommerce_listings.storefront_display_title,
      collectionLabel: ecommerce_listings.collection_label,
      aluminumMsrp: ecommerce_listings.aluminum_msrp,
      marketingDescription: ecommerce_listings.marketing_description,
      constructionDetails: ecommerce_listings.construction_details,
      subheaderText: ecommerce_listings.subheader_text,
      seoTitle: ecommerce_listings.seo_title,
      seoDescription: ecommerce_listings.seo_description,
      slug: ecommerce_listings.slug,
      galleryImageUrls: ecommerce_listings.gallery_image_urls,
      model3dGlbUrl: ecommerce_listings.model_3d_glb_url,
      model3dUsdzUrl: ecommerce_listings.model_3d_usdz_url,
      model3dPosterUrl: ecommerce_listings.model_3d_poster_url,
      productVideoUrl: ecommerce_listings.product_video_url,
      assignedAddons: ecommerce_listings.assigned_addons,
      operatorLockedFields: ecommerce_listings.operator_locked_fields,
      attributes: sku_mappings.attributes,
    })
    .from(ecommerce_listings)
    .leftJoin(
      sku_mappings,
      eq(sku_mappings.global_sku, ecommerce_listings.global_sku),
    )
    .where(isNull(ecommerce_listings.archived_at));

  const sourceRow = allActive.find((r) => r.id === input.sourceListingId);
  const sourceAttrs =
    input.sourceAttributes ??
    ((sourceRow?.attributes as Record<string, unknown> | null) ?? null);
  const targetFamilyKey = websiteFamilyKeyFor({
    globalSku: input.sourceGlobalSku,
    productName: input.sourceProductName,
    storefrontDisplayTitle: input.sourceStorefrontDisplayTitle,
    attributes: sourceAttrs,
  });
  if (!targetFamilyKey) {
    return { updatedSiblingSkus: [], mutatedSiblings: [] };
  }

  const targetCollectionScope = familyCollectionScopeKey({
    globalSku: input.sourceGlobalSku,
    collectionLabel: input.sourceCollectionLabel ?? sourceRow?.collectionLabel ?? null,
  });
  const targetConfigSubKey = copyConfigurationSubKeyFor({
    globalSku: input.sourceGlobalSku,
    productName: input.sourceProductName,
    storefrontDisplayTitle: input.sourceStorefrontDisplayTitle,
  });

  const updatedSiblingSkus: string[] = [];
  const mutatedSiblings: MutatedSiblingAuditSnapshot[] = [];
  const now = new Date();

  for (const sib of allActive) {
    if (sib.id === input.sourceListingId) continue;
    const sibFamilyKey = websiteFamilyKeyFor({
      globalSku: sib.globalSku,
      productName: sib.productName,
      storefrontDisplayTitle: sib.storefrontDisplayTitle,
      attributes: (sib.attributes as Record<string, unknown> | null) ?? null,
    });
    if (sibFamilyKey !== targetFamilyKey) continue;

    const sibCollectionScope = familyCollectionScopeKey({
      globalSku: sib.globalSku,
      collectionLabel: sib.collectionLabel,
    });
    if (
      targetCollectionScope &&
      sibCollectionScope &&
      sibCollectionScope !== targetCollectionScope
    ) {
      continue;
    }

    const sibConfigSubKey = copyConfigurationSubKeyFor({
      globalSku: sib.globalSku,
      productName: sib.productName,
      storefrontDisplayTitle: sib.storefrontDisplayTitle,
    });
    if (sibConfigSubKey !== targetConfigSubKey) {
      continue;
    }

    const lockedSet = new Set(
      (Array.isArray(sib.operatorLockedFields) ? sib.operatorLockedFields : []).map(
        (x) => String(x),
      ),
    );
    const sibPriorValues: Record<SharedFamilyFieldKey, unknown> = {
      marketing_description: sib.marketingDescription ?? null,
      construction_details: sib.constructionDetails ?? null,
      subheader_text: sib.subheaderText ?? null,
      seo_title: sib.seoTitle ?? null,
      seo_description: sib.seoDescription ?? null,
      gallery_image_urls: Array.isArray(sib.galleryImageUrls) ? sib.galleryImageUrls : [],
    };
    const sibSet: Record<string, unknown> = {};
    const changedFields: SharedFamilyFieldKey[] = [];
    const sibBeforeState: Record<string, unknown> = {};
    const sibAfterState: Record<string, unknown> = {};

    for (const key of presentKeys) {
      const aliases = SHARED_FAMILY_LOCK_ALIASES[key];
      if (aliases.some((alias) => lockedSet.has(alias))) {
        continue;
      }
      const rawVal = input.sharedFields[key];
      const nextVal =
        (key === "marketing_description" || key === "construction_details") &&
        typeof rawVal === "string"
          ? fixOrientationCopyForSku(sib.globalSku, rawVal).fixed
          : rawVal;
      sibSet[key] = nextVal;
      changedFields.push(key);
      sibBeforeState[key] = sibPriorValues[key];
      sibAfterState[key] = nextVal;
    }

    if (changedFields.length === 0) continue;
    sibSet.updated_at = now;
    await db
      .update(ecommerce_listings)
      .set(sibSet)
      .where(eq(ecommerce_listings.id, sib.id));
    updatedSiblingSkus.push(sib.globalSku);
    mutatedSiblings.push({
      id: sib.id,
      globalSku: sib.globalSku,
      changedFields,
      beforeState: sibBeforeState,
      afterState: sibAfterState,
      beforeListing: {
        id: sib.id,
        global_sku: sib.globalSku,
        product_name: sib.productName,
        storefront_display_title: sib.storefrontDisplayTitle ?? null,
        aluminum_msrp: sib.aluminumMsrp ?? null,
        marketing_description: sib.marketingDescription ?? null,
        construction_details: sib.constructionDetails ?? null,
        subheader_text: sib.subheaderText ?? null,
        seo_title: sib.seoTitle ?? null,
        seo_description: sib.seoDescription ?? null,
        slug: sib.slug ?? null,
        gallery_image_urls: Array.isArray(sib.galleryImageUrls) ? sib.galleryImageUrls : [],
        model_3d_glb_url: sib.model3dGlbUrl ?? null,
        model_3d_usdz_url: sib.model3dUsdzUrl ?? null,
        model_3d_poster_url: sib.model3dPosterUrl ?? null,
        product_video_url: sib.productVideoUrl ?? null,
        assigned_addons: Array.isArray(sib.assignedAddons) ? sib.assignedAddons : [],
        operator_locked_fields: Array.isArray(sib.operatorLockedFields)
          ? sib.operatorLockedFields
          : [],
      },
    });
  }

  return { updatedSiblingSkus, mutatedSiblings };
}

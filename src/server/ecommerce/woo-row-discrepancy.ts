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
} from "@/server/db/schema";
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
  hubWooLiveSyncConfirmMessage,
  parentOwnedSlugNotice,
  resolveHubWooChildVariationContext,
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
  surfaceProfileRequiresDekton,
  websiteFamilyKeyFor,
} from "@/server/ecommerce/website-families";
import { inferSurfaceProfile } from "@/server/ecommerce/portal-readiness";
import {
  hubVisibilityParityLabel,
  hubWooStatusEquivalent,
} from "@/lib/woo-hub-status-parity";

export type WooFieldChoice = "keep_hub" | "accept_woo";

import type { WooHubDiffField } from "@/server/ecommerce/woo-hub-comparison-fields-pure";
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
  differs: boolean;
  /** Default operator choice — price + SSOT denylist always keep_hub. */
  defaultChoice: WooFieldChoice;
  /** True when Accept Woo would overwrite Hub SSOT (requires explicit confirm). */
  ssotProtected: boolean;
  acceptAllowed: boolean;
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
  seoDescription: string | null;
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
  diffCount: number;
  priceConflict: boolean;
  priceConflictReason: string | null;
  /** Structured variation rows for the full-text Hub vs Woo modal. */
  variations: HubWooVariationDiffRow[];
  variationDiffCount: number;
  variationChoiceDefault: WooFieldChoice;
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
};

const FIELD_LABELS: Record<WooHubDiffField, string> = {
  aluminum_msrp: "Website Price",
  sale_price: "Sale Price",
  storefront_display_title: "Product Title on Website",
  marketing_description: "Full Product Story",
  seo_description: "Short Product Blurb",
  subheader_text: "Product Subtitle / Size Line (Under Title on Website)",
  image_url: "Main Product Photo",
  gallery_images: "Extra Product Photos",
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
  return String(a).trim() === String(b).trim();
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

/** Pure: build field diffs + default Keep Hub on SSOT price. */
export function computeWooHubRowDiffs(input: {
  hub: HubRowSnapshot;
  woo: WooProductSnapshot | null;
  portalEditedLocks?: Set<string> | null;
  hubVariations?: HubWooVariationSide[] | null;
  /** Optional live-write flag from the action layer (env read stays out of pure diffs). */
  liveWriteActive?: boolean;
  /** Optional database add-on catalog merged with standard upgrades. */
  catalogAddons?: StorefrontAddonView[] | null;
}): WooHubRowDiscrepancy {
  const { hub, woo } = input;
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
  // Simple products: treat the parent itself as the lone Woo variation when none listed.
  if (woo && wooVariations.length === 0 && (woo.sku || woo.name)) {
    wooVariations.push({
      sku: woo.sku || hub.globalSku,
      sizeLabel: sizeLabelFromHubDims(hub) ? null : normText(woo.name),
    });
  }
  const variationRows = diffHubWooVariations(hubVariations, wooVariations);
  const variationSummary = formatVariationDiffSummary(variationRows);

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
    Array.isArray(hub.assignedAddons) ? hub.assignedAddons : [],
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

  const candidates: Array<{
    field: WooHubDiffField;
    hubValue: string | number | null;
    wooValue: string | number | null;
  }> = [
    {
      field: "aluminum_msrp",
      hubValue: hub.aluminumMsrp,
      wooValue: woo?.regularPrice ?? null,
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
    },
    {
      field: "marketing_description",
      hubValue: hubMarketingDisplay,
      wooValue: woo?.description ? stripHtml(woo.description) || null : null,
    },
    {
      field: "seo_description",
      hubValue: normText(hub.seoDescription),
      wooValue: woo?.shortDescription
        ? stripHtml(woo.shortDescription) || null
        : null,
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
    },
    {
      field: "gallery_images",
      hubValue: hubGallery,
      wooValue: wooGallery,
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
    // Diff when either side has a value and they disagree — includes Hub-only
    // media (not yet live on Woo) so operators see red Out of Sync, not a false Match.
    // stock_status: normalize Hub web_visible ↔ Woo instock so equivalent sellability
    // is not a false Out-of-Sync.
    // Child -LS/-RS / size rows: parent owns the shared website address name — never
    // flag a variation-level Hub slug vs parent Woo slug as an Out of Sync conflict.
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
    const differs = variationField
      ? variationSummary.diffCount > 0
      : slugGuard.blocked || acfUpgradeSetMatched
        ? false
        : Boolean(woo) && unequal && eitherPresent;
    const priceField = c.field === "aluminum_msrp";
    const ssotProtected =
      SSOT_DENY.has(c.field) || priceField || skuField || slugGuard.blocked;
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
    // Hub vs Woo is an explicit operator choice: allow Use Woo fill-empty backfill
    // even for portal-owned copy fields when Hub is empty. Locked fields stay blocked.
    const fillEmptyBackfill =
      isHubValueEmpty(c.hubValue) && c.wooValue != null;
    const lockedOrOwned =
      skipReason === "immutable_sku" ||
      skipReason === "locked" ||
      (skipReason === "portal_owned" && !fillEmptyBackfill) ||
      (portalOwned && !fillEmptyBackfill);
    // Price: Accept Woo is offered but never the default (Hub SSOT).
    // Website Categories & Options: defaults to Use Website ("accept_woo") so
    // featured pages and main catalog pages stay intact unless explicitly changed.
    // Variations: Accept Woo allowed when Woo has extras/changes (dims may remint later).
    // SKU: never Accept Woo (immutable identity).
    // Child slug: never Accept Woo / never push onto shared parent address.
    // Other fields: Accept only when Woo has a differing value and field is not owned/locked.
    // Dimensions: Use Woo only when Hub dims are empty (never clobber Hub build SSOT).
    const categoryField = c.field === "category_attributes";
    const informationalOnly =
      c.field === "stock_status" ||
      c.field === "acf_meta_summary" ||
      slugGuard.blocked;
    const dimsFillEmptyOnly =
      c.field === "dimensions_summary" && !fillEmptyBackfill;
    const canAccept = categoryField
      ? true
      : skuField || informationalOnly || dimsFillEmptyOnly || slugGuard.blocked
        ? false
        : priceField
          ? c.wooValue != null
          : variationField
            ? variationSummary.diffCount > 0 && Boolean(c.wooValue)
            : Boolean(differs && c.wooValue != null && !ssotProtected && !lockedOrOwned);

    // For parent-owned slug, surface the shared Woo parent address on both sides
    // so operators see the locked parent URL — not a child-only Hub slug fight.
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

    return {
      field: c.field,
      label: FIELD_LABELS[c.field],
      hubValue,
      wooValue,
      differs,
      defaultChoice: (categoryField ? "accept_woo" : "keep_hub") as WooFieldChoice,
      ssotProtected: variationField || categoryField ? false : ssotProtected,
      acceptAllowed: canAccept,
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

  return {
    globalSku: hub.globalSku,
    woo,
    fields,
    diffCount: fields.filter((f) => f.differs).length,
    priceConflict: false,
    priceConflictReason: null,
    variations: variationRows,
    variationDiffCount: variationSummary.diffCount,
    variationChoiceDefault: "keep_hub",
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

export function planWooHubFieldApplies(input: {
  fields: WooHubFieldDiff[];
  choices: Partial<Record<WooHubDiffField, WooFieldChoice>>;
}): Array<{ field: WooHubDiffField; wooValue: string | number; hubBefore: string | number | null }> {
  const out: Array<{
    field: WooHubDiffField;
    wooValue: string | number;
    hubBefore: string | number | null;
  }> = [];
  for (const row of input.fields) {
    if (NON_WRITABLE_DIFF_FIELDS.has(row.field)) continue;
    const choice = input.choices[row.field] ?? row.defaultChoice;
    if (choice !== "accept_woo") continue;
    if (row.wooValue == null) continue;
    if (!row.acceptAllowed && row.field !== "aluminum_msrp") continue;
    // Explicit Accept Woo on price is the only path past SSOT denylist.
    if (row.field === "aluminum_msrp" || row.ssotProtected) {
      if (choice !== "accept_woo") continue;
    }
    out.push({
      field: row.field,
      wooValue: row.wooValue,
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
      isWebVisible: finished_goods_catalog.is_web_visible,
      overallWidthIn: finished_goods_catalog.overall_width_in,
      overallDepthIn: finished_goods_catalog.overall_depth_in,
      overallHeightIn: finished_goods_catalog.overall_height_in,
      netWeightLbs: finished_goods_catalog.net_weight_lbs,
      diameterIn: finished_goods_catalog.diameter_in,
      attributes: sku_mappings.attributes,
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
  return {
    id: row.id,
    globalSku: row.globalSku,
    wooSku: row.wooSku,
    productName: row.productName,
    storefrontDisplayTitle: row.storefrontDisplayTitle,
    marketingDescription: row.marketingDescription,
    seoDescription: row.seoDescription,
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
  actor: PortalAuditActor;
}): Promise<{
  applied: Array<{ field: WooHubDiffField; before: unknown; after: unknown }>;
  batchId: string | null;
}> {
  const planned = planWooHubFieldApplies({
    fields: input.fields,
    choices: input.choices,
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
        listingSet.gallery_image_urls = urls;
        break;
      }
      case "dimensions_summary": {
        // Fill-empty only (acceptAllowed gated): parse Woo L×W×H / weight into Hub build dims.
        const parsed = parseDimensionsSummaryForApply(String(item.wooValue));
        if (parsed.lengthIn != null) catalogSet.overall_width_in = String(parsed.lengthIn);
        if (parsed.widthIn != null) catalogSet.overall_depth_in = String(parsed.widthIn);
        if (parsed.heightIn != null) catalogSet.overall_height_in = String(parsed.heightIn);
        if (parsed.weightLb != null) catalogSet.net_weight_lbs = String(parsed.weightLb);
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
        break;
      default:
        break;
    }
  }

  await db
    .update(ecommerce_listings)
    .set(listingSet)
    .where(eq(ecommerce_listings.id, input.hub.id));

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

  return { applied, batchId };
}

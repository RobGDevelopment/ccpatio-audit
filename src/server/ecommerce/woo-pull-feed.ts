/**
 * SSOT bundle for GET /api/ecommerce/woo-pull-feed and the WP 1-click importer.
 * Built strictly from resolveFinishSSOT / resolveProductSSOT (+ family grouping).
 *
 * Direction is Hub → Woo only. Yardi store edits never flow back through this
 * feed: ALU10 pricing floors, Katana links, freight dims, finish swatches, and
 * `-PARENT` shell rules remain Hub-authoritative. Inbound Woo → Hub merges go
 * through woo-harvest-catalog / woo-harvest-3d with fill-empty + audit undo.
 */

/** Columns / payloads this feed emits from Hub SSOT (never inverted by Woo). */
export const WOO_PULL_FEED_HUB_SSOT_KEYS = [
  "aluminumMsrp",
  "regularPrice",
  "katanaVariantId",
  "freight",
  "acf_fabric_swatches_json",
  "acf_powder_swatches_json",
  "acf_dekton_swatches_json",
  "parentSku",
  "_ccpatio_glb_url",
  "_ccpatio_usdz_url",
  "_ccpatio_addons_json",
  "_ccpatio_addons_exclusive",
  "_ccpatio_storefront_layout",
] as const;

/**
 * When true, WP must render ONLY the add-ons listed in `_ccpatio_addons_json`
 * for that product — global / unassigned Product Add-Ons are cleared/omitted.
 */
export const WOO_ADDONS_EXCLUSIVE_META = true as const;

import { asc, eq, inArray, isNull } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import {
  ecommerce_customer_document_products,
  ecommerce_customer_documents,
  CUSTOMER_DOC_CORE_COLUMNS,
  type EcommerceCustomerDocumentCoreRow,
  ecommerce_listings,
  ecommerce_storefront_addons,
  finished_goods_catalog,
  sku_mappings,
  third_party_sources,
} from "@/server/db/schema";
import {
  familyRuleSkuAmong,
  resolveLeadTime,
  resolveLeadTimeOriginKind,
  wooLeadTimeMeta,
  type LeadTimeRuleIndex,
  type WooLeadTimeMeta,
} from "@/server/ecommerce/lead-time-rules-pure";
import { loadLeadTimeRules } from "@/server/ecommerce/lead-time-service";
import {
  dedupeGalleryImageUrls,
  formatWarrantySummary,
  normalizeLiveMediaHost,
} from "@/server/ecommerce/three-way-catalog-truth";
import {
  applyTopAddonMigrationAssignments,
  formatAddonPriceLabel,
  isRemovedStorefrontAddon,
  mergeAddonCatalogWithTopMigration,
  normalizePricingMode,
  resolveListingStorefrontAddons,
  serializeAddonsForWooFeed,
  type ResolvedStorefrontAddon,
  type StorefrontAddonView,
} from "@/server/ecommerce/storefront-addons";
import {
  normalizeOptionalSubheaderText,
  resolveAuthoritativeFreightWeightLb,
  resolveWeightAfterDimensionUpdate,
  sanitizeInboundAssignedAddons,
  serializeEditableAddonForFeed,
} from "@/server/ecommerce/portal-merchandising";
import {
  filterDocumentsForProduct,
  normalizeCustomerDocumentType,
  resolveHubPublicOrigin,
  serializeDocumentsForWooFeed,
  type CustomerDocumentRecord,
  type ResolvedCustomerDocument,
} from "@/server/ecommerce/customer-documents";
import {
  buildProductSSOTFromSources,
  loadCatalogSsotBulkMaps,
  loadCatalogSsotIndexMaps,
  loadCatalogSsotPageMaps,
  type FinishSSOT,
  type ProductSSOT,
} from "@/server/ecommerce/catalog-ssot";
import {
  ECOMMERCE_32_FINISHES,
  ECOMMERCE_32_FINISH_COUNT,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  loadStorefrontLayoutPolicy,
  storefrontLayoutMetaValue,
} from "@/server/ecommerce/storefront-layout-policy";
import {
  buildFinishLabelSectionMeta,
  buildWebsiteFamilyCards,
  dektonRequiredMetaValue,
  enrichFabricSwatchesWithFamily,
  pruneSingletonAxisAttributes,
  pruneVariationsToAllowedSizes,
  resolveFeedVariationAxes,
  sanitizeDektonSwatchesJsonToHub32,
  sanitizePowderSwatchesJsonToHubCanonical,
  surfaceProfileRequiresDekton,
  type WebsiteFamilyCard,
  type WooVariationAxisAttributeName,
} from "@/server/ecommerce/website-families";
import { deriveCleanFamilyTitle, parseConfigFromRawTitle } from "@/server/ecommerce/title-clean";
import {
  loadMiaAluminumFixture,
  resolveCanonicalStorefrontPrice,
} from "@/server/ecommerce/canonical-storefront-price";
import { withCacheBustQuery } from "@/lib/finish-physical-scale";
import {
  isParentShellSku,
  stripParentShellSuffix,
  wooFacingOptionFromSku,
  wooParentContainerSku,
} from "@/server/woocommerce/woo-catalog-sync";

export { isParentShellSku };
import { WOO_BUILD_DIM_ATTRIBUTE_NAMES } from "@/server/ecommerce/woo-store-provisioner";
import { inferSurfaceProfile, type SurfaceProfile } from "@/server/ecommerce/portal-readiness";
import {
  buildActiveDektonSwatchesJson,
  buildActiveFabricSwatchesJson,
  buildActivePowderSwatchesJson,
  filterSwatchesBySurfaceProfile,
} from "@/server/ecommerce/storefront-swatches";
import {
  isMoldedOrThirdPartyNonUpholsteredSku,
  stripUpholsteryAddonsForMoldedThirdParty,
} from "@/server/ecommerce/non-upholstered-third-party";

export type WooPullFeedFamilyVariation = {
  globalSku: string;
  wooSku: string | null;
  regularPrice: number | null;
  sizeLabel: string | null;
  configLabel?: string | null;
  facing: "Left-Side Facing" | "Right-Side Facing" | null;
  freight: ProductSSOT["freight"];
  build: ProductSSOT["build"];
  glbUrl: string | null;
  usdzUrl: string | null;
  productVideoUrl: string | null;
};

export type WooPullFeedFamily = {
  type: "variable" | "simple";
  familyKey: string;
  familyTitle: string;
  /**
   * `ecommerce` = phase_1 listing with a Hub hero photo (purchasable).
   * `showroom_inquiry` = everything else; full SSOT still emitted, plugin gates cart.
   */
  commerceMode: CommerceMode;
  /** Optional binding hints so plugin stamps FIN-* onto existing empty-SKU Woo posts in-place. */
  legacySlugMatch?: string | null;
  targetWooPostId?: number | null;
  /**
   * v1.8.1: when true, plugin must NOT adopt an existing Variable parent via child SKU
   * (Daisy oval vs round #27959). Creates/keeps a dedicated parent instead.
   */
  forceDedicatedParent?: boolean;
  /** Deterministic parent container SKU (`ANCHOR-PARENT` when variable). */
  parentSku: string;
  /**
   * Canonical featured image for the Variable/Simple parent — anchor SKU's
   * finished_goods_catalog.image_url with host normalized to www.ccpatio.com.
   */
  heroImageUrl: string | null;
  /**
   * Family gallery excluding heroImageUrl; hosts normalized and path-deduped so
   * staging/live twins never double-render in Woo.
   */
  galleryUrls: string[];
  /**
   * Family-level long description for PHP Variable importer
   * (`$family['description']` blank-only fill). Prefer listing marketing copy;
   * never invent when every child is empty.
   */
  description: string | null;
  surfaceProfile: SurfaceProfile;
  selectSizeOptions: string[];
  selectFacingOptions: string[];
  selectConfigurationOptions: string[];
  /**
   * Variation-axis attribute names that must be deleted on Woo pull when Hub
   * emits fewer than 2 options (singleton Select Size leftovers, etc.).
   */
  prunedSingletonAxes: WooVariationAxisAttributeName[];
  additionalInformation: Record<string, string | number | null>;
  allowsTableTop: boolean;
  acf_fabric_swatches_json: string;
  acf_powder_swatches_json: string;
  acf_dekton_swatches_json: string;
  /**
   * Phase A3: "1" when surface_profile is Dekton Tabletop + Frame (base Dekton
   * required). "0" for seating like Bravada Daybed — Dekton only via add-on.
   */
  _ccpatio_dekton_required: "0" | "1";
  /** Phase A4: Fabric | Cushion | "" (tables). */
  _ccpatio_upholstery_label: string;
  /** Phase A4: "Pillow" when selector applies, else "". */
  _ccpatio_pillow_label: string;
  /** Phase A4: always "Powder-Coated Frames". */
  _ccpatio_frame_section_label: string;
  /** Phase A4: coastal aluminum note flag. */
  _ccpatio_coastal_frame_note: "0" | "1";
  /** Phase A4: coastal copy when note is on. */
  _ccpatio_coastal_frame_note_text: string;
  /** Phase A6: global storefront layout key for PrimeView / theme bind. */
  _ccpatio_storefront_layout: "stacked" | "guided" | "showroom";
  storefrontAddons: ResolvedStorefrontAddon[];
  _ccpatio_addons_json: string;
  /** Hub-assigned add-ons only — WP must not merge global/unassigned add-ons. */
  _ccpatio_addons_exclusive: true;
  /** Optional Mia callout under the product title; empty string when unset. */
  subheaderText: string | null;
  _ccpatio_subheader_text: string;
  /** R3 P2-1: Pull-sync WAF fallback parity for SEO, Materials & Care, and Warranty. */
  seoTitle: string | null;
  seoDescription: string | null;
  materialsCare: string | null;
  warrantySummary: string | null;
  customerDocuments: ResolvedCustomerDocument[];
  _ccpatio_documents_json: string;
  variations: WooPullFeedFamilyVariation[];
} & WooLeadTimeMeta;

/**
 * Resolve family-level Woo product description for the pull-feed importer.
 * Precedence (first non-empty wins):
 * 1. Seed listing `marketing_description` (anchor / first child)
 * 2. Any other child listing marketing description
 * 3. Seed ProductSSOT `description` (finished_goods_catalog fallback)
 *
 * Item-level `flatSkus[].description` remains authoritative for per-SKU rows;
 * this only feeds the parent Variable/Simple product body.
 */
export function resolveFamilyDescription(input: {
  seedMarketingDescription?: string | null;
  childMarketingDescriptions?: Array<string | null | undefined>;
  seedProductDescription?: string | null;
}): string | null {
  const candidates: Array<string | null | undefined> = [
    input.seedMarketingDescription,
    ...(input.childMarketingDescriptions ?? []),
    input.seedProductDescription,
  ];
  for (const raw of candidates) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.replace(/\s+/g, " ").trim();
    if (trimmed) return trimmed;
  }
  return null;
}

export type CommerceMode = "ecommerce" | "showroom_inquiry";

/**
 * Commerce-mode SSOT (two modes). Only SKUs in
 * `WOO_PULL_FEED_FORCE_SHOWROOM_SKUS` (Kindle + launch-day empty-SKU shells)
 * resolve to `showroom_inquiry`; every other SKU is `ecommerce`.
 *
 * `launchPhase` / `heroImageUrl` are intentionally NOT commerce-mode gates:
 * launch phase and hero host remain inclusion/draft gates elsewhere
 * (`shouldInclude`, photo-gated drafts). Live /online-product/ and
 * sync_to_woo listings must never flip to showroom just because
 * `launch_phase !== "phase_1"` or the hero host is unverified.
 * Inputs are retained for call-site/signature compatibility.
 */
export function resolveCommerceMode(input: {
  launchPhase: string | null | undefined;
  heroImageUrl: string | null | undefined;
  globalSku?: string | null | undefined;
}): CommerceMode {
  const sku = String(input.globalSku ?? "").trim().toUpperCase();
  if (sku && WOO_PULL_FEED_FORCE_SHOWROOM_SKUS.has(sku)) return "showroom_inquiry";
  return "ecommerce";
}

/** Test/canary SKU — never purchasable unless CCPATIO_ALLOW_CANARY_PUBLISH=1. */
export const WOO_PULL_FEED_CANARY_SKU = "FIN-TST-CANARY-01" as const;

/** Unlaunched SKUs drafted in Woo only while their Hub hero photo is missing. */
export const WOO_PULL_FEED_PHOTO_GATED_DRAFT_SKUS = [
  "FIN-BRV-SWG-72X12",
  "FIN-WFT-DIN-CHA-18X18",
] as const;

/**
 * Duplicate Woo twins to draft BEFORE bind (v1.8.1):
 * - #31098 Woosah `-2` (keep clean slug #28334)
 * - #28315 Kindle lamp twin (keep heater #28311; both named Heater on Woo)
 * - pillow / dining-bench-w-no-arms / canary
 * Never draft the bind winners (#28334, #28311).
 */
export const WOO_PULL_FEED_DRAFT_POST_IDS: readonly number[] = [
  31098, 28315, 28296, 28136, 30724,
  // Brooklyn Single Chaise trashed twin (keep published #30439 with SKU).
  31351,
];

/**
 * Third-party / showroom SKUs that must never become ecommerce buyables.
 * Heater (`FIN-KIN-MIS-HEATER`, live #28311) and Woosah (`FIN-TJM-MIS-WOOSAH`,
 * live #28334) are intentionally NOT listed — they resolve as ecommerce.
 */
export const WOO_PULL_FEED_FORCE_SHOWROOM_SKUS: ReadonlySet<string> = new Set([
  "FIN-KIN-MIS-KINDLELIVING",
  // Launch-day empty-SKU shells → showroom inquiry (never cartable OOS).
  "FIN-WFT-FIR-TAB-56X36",
  "3P-TJM-CHA-MIBSTER",
  "FIN-ESY-MIS",
  "FIN-FLE-ZEN-NO-BAS",
]);

/**
 * Explicit Hub→Woo post binds (prevents orphan creates + twin collisions).
 * Keys are uppercase global SKUs (anchor or child).
 */
export const WOO_PULL_FEED_BIND_OVERRIDES: Readonly<Record<string, number>> = {
  "FIN-TJM-MIS-WOOSAH": 28334,
  "FIN-KIN-MIS-HEATER": 28311,
  "FIN-TJM-UMB": 28337,
  "FIN-BRV-BCH-96X34": 28202,
  "FIN-BRV-BCH-96X34-ROUNDEDBACKED": 28202,
  "FIN-BRK-COR-SOF-72X34-LS": 27767,
  "FIN-BRK-COR-SOF-72X34-RS": 27767,
  "FIN-BRK-COR-SOF-84X34-LS": 27767,
  "FIN-BRK-COR-SOF-84X34-RS": 27767,
  "FIN-BRK-COR-SOF-96X34-LS": 27767,
  "FIN-BRK-COR-SOF-96X34-RS": 27767,
  "FIN-DAI-DIN-TAB-42X30": 27959,
  "FIN-DAI-DIN-TAB-56X30": 27959,
  // Launch-day 5 stragglers — empty-SKU / twin remediation.
  "FIN-WFT-FIR-TAB-56X36": 28127,
  "3P-TJM-CHA-MIBSTER": 28333,
  "FIN-ESY-MIS": 28302,
  "FIN-FLE-ZEN-NO-BAS": 28305,
  "FIN-BRK-SGL-CHS-38X79": 30439,
};

/** Oval Daisy must never adopt round parent #27959 — force a dedicated parent. */
export const WOO_PULL_FEED_FORCE_DEDICATED_PARENT_SKUS: ReadonlySet<string> = new Set([
  "FIN-DAI-TAB-108X56",
]);

/** Correct www.ccpatio.com heroes when Hub FGC still has a cross-wired twin photo. */
export const WOO_PULL_FEED_HERO_OVERRIDES: Readonly<Record<string, string>> = {
  "FIN-KIN-MIS-HEATER":
    "https://www.ccpatio.com/wp-content/uploads/2026/05/kindle-living-heater-image-2.jpg",
  "FIN-BRV-BCH-96X34":
    "https://www.ccpatio.com/wp-content/uploads/2026/05/bravada-rounded-bench-image-1.jpg",
  "FIN-BRV-BCH-96X34-ROUNDEDBACKED":
    "https://www.ccpatio.com/wp-content/uploads/2026/05/bravada-rounded-bench-image-1.jpg",
  "FIN-WFT-FIR-TAB-56X36":
    "https://www.ccpatio.com/wp-content/uploads/2026/05/waterfall-fire-pit-table-image-1.jpg",
  "3P-TJM-CHA-MIBSTER":
    "https://www.ccpatio.com/wp-content/uploads/2026/05/mibster-chair-with-cup-holders-image-2.jpg",
  "FIN-ESY-MIS":
    "https://www.ccpatio.com/wp-content/uploads/2026/05/flexy-twin-no-base-img-1-e1780693112141.jpg",
  "FIN-FLE-ZEN-NO-BAS":
    "https://www.ccpatio.com/wp-content/uploads/2026/05/flexy-zen-shade-system-image-2.jpg",
};

/** Brooklyn Corner Sofa size/facing children share one variable family. */
export const WOO_PULL_FEED_BROOKLYN_CORNER_SOFA_PARENT_KEY = "brooklyn-corner-sofa";

/**
 * Verified hero hosts for feed emission:
 * - www.ccpatio.com / ccpatio.com WP media
 * - Hub Supabase public storage (`*.supabase.co/storage/v1/object/public/...`)
 *   so photographed phase_1 SKUs (e.g. Taylor Chair With Arms) are not dropped
 *   when Hub FGC still points at the Supabase public object URL.
 */
export function isVerifiedCcpatioHeroUrl(url: string | null | undefined): boolean {
  const raw = String(url ?? "").trim();
  if (!raw) return false;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    if (host === "www.ccpatio.com" || host === "ccpatio.com") {
      return u.pathname.length > 1;
    }
    if (
      host.endsWith(".supabase.co") &&
      u.pathname.includes("/storage/v1/object/public/")
    ) {
      return u.pathname.length > "/storage/v1/object/public/".length;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Family-level commerce mode: if ANY child resolves to ecommerce (i.e. is not
 * force-showroom), the family is ecommerce. Prevents a force-showroom sibling
 * anchor from dragging purchasable siblings into showroom_inquiry.
 */
export function resolveFamilyCommerceMode(input: {
  familyHeroImageUrl: string | null | undefined;
  children: ReadonlyArray<{
    globalSku: string;
    launchPhase?: string | null | undefined;
  }>;
  anchorSku?: string | null | undefined;
  anchorLaunchPhase?: string | null | undefined;
}): CommerceMode {
  for (const child of input.children) {
    const mode = resolveCommerceMode({
      launchPhase: child.launchPhase,
      heroImageUrl: input.familyHeroImageUrl,
      globalSku: child.globalSku,
    });
    if (mode === "ecommerce") return "ecommerce";
  }
  return resolveCommerceMode({
    launchPhase: input.anchorLaunchPhase,
    heroImageUrl: input.familyHeroImageUrl,
    globalSku: input.anchorSku,
  });
}

export function isInternalJobSku(sku: string | null | undefined): boolean {
  return /^FIN-JOB-/i.test(String(sku ?? "").trim());
}

/** Keep photographed TJM chairs; withhold other hero-less 3P-* vendor rows. */
export function isKeepStorefrontThirdPartySku(sku: string | null | undefined): boolean {
  const s = String(sku ?? "").trim().toUpperCase();
  return s === "3P-TJM-CHA-MOON" || s === "3P-TJM-CHA-MIBSTER";
}

/**
 * TitleCase SKU-as-title shells (e.g. Fin-Brk-Ott-56X34 / FIN-DAI-COF-TAB-56X42)
 * that lack a verified hero — withhold from the pull feed.
 */
export function isUncuratedSkuShellTitle(
  productName: string | null | undefined,
  globalSku: string | null | undefined,
): boolean {
  const sku = String(globalSku ?? "").trim();
  const name = String(productName ?? "").trim();
  if (!sku || !name) return true;
  if (name.toUpperCase() === sku.toUpperCase()) return true;
  // Title-cased hyphenated SKU with no human words (Fin-Job-Com, Fin-Brk-Ott-56X34).
  const titleCaseSku = sku
    .split("-")
    .map((p) => (p ? p.charAt(0).toUpperCase() + p.slice(1).toLowerCase() : p))
    .join("-");
  if (name === titleCaseSku) return true;
  return false;
}

/** v1.8.1 SYNC-FLOOD gate — decide whether a listing may enter the pull feed. */
export function shouldIncludeInWooPullFeed(input: {
  globalSku: string;
  productName?: string | null;
  heroImageUrl?: string | null;
}): boolean {
  const sku = String(input.globalSku ?? "").trim().toUpperCase();
  if (!sku) return false;
  if (isInternalJobSku(sku)) return false;
  const hero = normalizeLiveMediaHost(input.heroImageUrl) ?? input.heroImageUrl ?? null;
  const hasHero = isVerifiedCcpatioHeroUrl(hero);
  if (/^3P-/i.test(sku)) {
    if (isKeepStorefrontThirdPartySku(sku) && hasHero) return true;
    return hasHero; // photographed 3P only; hero-less vendor rows stay out
  }
  if (!hasHero && isUncuratedSkuShellTitle(input.productName, sku)) return false;
  // Explicit photo holdouts (coffee table shell, etc.)
  if (sku === "FIN-DAI-COF-TAB-56X42" && !hasHero) return false;
  return true;
}

export function resolveWooPullFeedBindTarget(input: {
  anchorSku: string;
  childSkus?: readonly string[];
  mappedWooProductId?: number | null;
}): number | null {
  const candidates = [
    input.anchorSku,
    ...(input.childSkus ?? []),
  ].map((s) => String(s ?? "").trim().toUpperCase()).filter(Boolean);
  for (const sku of candidates) {
    const override = WOO_PULL_FEED_BIND_OVERRIDES[sku];
    if (override && override > 0) return override;
  }
  const mapped = input.mappedWooProductId;
  return mapped && mapped > 0 ? mapped : null;
}

export function familyRequiresDedicatedParent(childSkus: readonly string[]): boolean {
  return childSkus.some((s) =>
    WOO_PULL_FEED_FORCE_DEDICATED_PARENT_SKUS.has(String(s ?? "").trim().toUpperCase()),
  );
}

/**
 * Enforce 1 family : 1 Woo post. First claimant wins; later families drop the
 * colliding target (become net-new / dedicated) rather than thrashing the post.
 */
export function dedupeFamilyBindTargets<T extends {
  targetWooPostId?: number | null;
  forceDedicatedParent?: boolean;
  familyKey?: string;
}>(families: T[]): T[] {
  const claimed = new Set<number>();
  return families.map((f) => {
    if (f.forceDedicatedParent) {
      return { ...f, targetWooPostId: null };
    }
    const id = f.targetWooPostId;
    if (id == null || id <= 0) return f;
    if (claimed.has(id)) {
      return { ...f, targetWooPostId: null, forceDedicatedParent: true };
    }
    claimed.add(id);
    return f;
  });
}

/** Prove bind targets never overlap draftPostIds. */
export function assertBindTargetsDisjointFromDrafts(input: {
  families: ReadonlyArray<{ targetWooPostId?: number | null }>;
  draftPostIds: readonly number[];
}): { ok: boolean; overlap: number[] } {
  const drafts = new Set(input.draftPostIds.map((n) => Number(n)).filter((n) => n > 0));
  const overlap: number[] = [];
  for (const f of input.families) {
    const id = Number(f.targetWooPostId ?? 0);
    if (id > 0 && drafts.has(id) && !overlap.includes(id)) overlap.push(id);
  }
  return { ok: overlap.length === 0, overlap };
}

/**
 * SKUs the plugin must draft in Woo. These are also excluded from
 * families / flatSkus so they never become purchasable via the feed.
 */
export function resolveWooPullFeedDraftSkus(input: {
  heroImageUrlBySku: ReadonlyMap<string, string | null>;
  allowCanaryPublish?: boolean;
}): string[] {
  const out: string[] = [];
  if (!input.allowCanaryPublish) out.push(WOO_PULL_FEED_CANARY_SKU);
  for (const sku of WOO_PULL_FEED_PHOTO_GATED_DRAFT_SKUS) {
    const hero = String(input.heroImageUrlBySku.get(sku) ?? "").trim();
    if (!hero) out.push(sku);
  }
  return out;
}

/** Woo product slug from listing.slug, else the last path segment of product_url. */
export function resolveLegacySlugMatch(input: {
  slug: string | null | undefined;
  productUrl: string | null | undefined;
}): string | null {
  const slug = String(input.slug ?? "").trim();
  if (slug) return slug;
  const rawUrl = String(input.productUrl ?? "").trim();
  if (!rawUrl) return null;
  let path = rawUrl;
  try {
    path = new URL(rawUrl, "https://www.ccpatio.com").pathname;
  } catch {
    path = rawUrl.split(/[?#]/)[0] ?? "";
  }
  const segments = path.split("/").filter(Boolean);
  const last = segments[segments.length - 1]?.trim();
  if (!last) return null;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

function parseWooPostId(raw: string | null | undefined): number | null {
  const n = Number(String(raw ?? "").trim());
  return Number.isInteger(n) && n > 0 ? n : null;
}

export type WooPullFeedBundle = {
  generatedAt: string;
  overwrite_legacy_media: boolean;
  includeUncertified: boolean;
  totalFamilies: number;
  nextOffset: number | null;
  hasMore: boolean;
  offset: number;
  limit: number | null;
  finishes32: Array<
    FinishSSOT & {
      family: string;
      patternRepeatWIn: number | null;
      patternRepeatHIn: number | null;
      textureScaleIn: number | null;
      hex: string | null;
      wooMetaKey: string;
      apf_group: string;
      sku_aliases: string[];
      display_name: string;
      vendor_sku: string | null;
    }
  >;
  storefrontAddOns: Array<{
    title: string;
    description: string;
    addonSku?: string;
    priceDelta?: number;
    pricingMode?: "flat" | "per_arm";
    imageUrl?: string | null;
    model3dGlbUrl?: string | null;
    model3dUsdzUrl?: string | null;
  }>;
  productFamilies: WebsiteFamilyCard[];
  /** Structured Variable/Simple families for PHP Variable importer (P1-3). */
  families: WooPullFeedFamily[];
  standaloneSimpleProducts: ProductSSOT[];
  /** Woo post IDs the plugin must move to draft (duplicate empty-SKU twins + canary). */
  draftPostIds: number[];
  /** SKUs the plugin must draft; never emitted in families / flatSkus. */
  draftSkus: string[];
  flatSkus: Array<{
    globalSku: string;
    wooSku: string | null;
    storefrontDisplayTitle: string;
    /** Inherits the owning family's mode so variations never diverge from the parent. */
    commerceMode: CommerceMode;
    legacySlugMatch?: string | null;
    targetWooPostId?: number | null;
    configPill: string | null;
    sizeLabel: string | null;
    facingLabel: string | null;
    aluminumMsrp: number | null;
    regularPrice: number | null;
    katanaVariantId: string | null;
    build: ProductSSOT["build"];
    freight: ProductSSOT["freight"];
    shortDescription?: string | null;
    description?: string | null;
    /** Optional Mia callout under the product title; null/empty when unset. */
    subheaderText?: string | null;
    _ccpatio_subheader_text: string;
    /** R3 P2-1: Pull-sync WAF fallback parity for SEO, Materials & Care, and Warranty. */
    seoTitle?: string | null;
    seoDescription?: string | null;
    materialsCare?: string | null;
    warrantySummary?: string | null;
    additionalInformation: Record<string, string | number | null>;
    /** Canonical featured image from catalog image_url (host-normalized). */
    heroImageUrl: string | null;
    /** Gallery URLs excluding hero; host-normalized + path-deduped. */
    highResImageUrls: string[];
    overwrite_legacy_media: boolean;
    _ccpatio_product_video_url: string | null;
    _ccpatio_glb_url: string | null;
    _ccpatio_usdz_url: string | null;
    _ccpatio_katana_variant_id: string | null;
    storefrontAddons: ResolvedStorefrontAddon[];
    _ccpatio_addons_json: string;
    _ccpatio_addons_exclusive: true;
    customerDocuments: ResolvedCustomerDocument[];
    _ccpatio_documents_json: string;
  } & WooLeadTimeMeta>;
};

const ADDONS = [
  { title: "Cushion Core/Fill", description: "Foam density, quick-dry fill, Dacron wrap options." },
  { title: "Accent Pillows", description: "Lumbar & throw pillow pairings per finish family." },
  { title: "Protective Covers", description: "All-weather covers matched to product dimensions." },
  { title: "Dekton Tabletop Rules", description: "Slab size constraints and edge-profile selections." },
  { title: "Umbrella Bases", description: "Weight & bolt-down base pairings per umbrella SKU." },
] as const;

function additionalInfo(p: ProductSSOT): Record<string, string | number | null> {
  const b = p.build;
  const overall =
    b.overallWidthIn != null && b.overallDepthIn != null && b.overallHeightIn != null
      ? `${b.overallWidthIn}" × ${b.overallDepthIn}" × ${b.overallHeightIn}"`
      : null;
  const diam =
    b.diameterIn != null
      ? `Ø ${b.diameterIn}"${b.radiusIn != null ? ` / R ${b.radiusIn}"` : ""}`
      : null;
  const out: Record<string, string | number | null> = {
    "Overall Dimensions": overall,
    "Diameter / Radius": diam,
    "Seat Height": b.seatHeightIn,
    "Back Height": b.backHeightIn,
    "Arm Height": b.armHeightIn,
    "Table Height": b.tableHeightIn,
    "Apron Clearance": null,
  };
  for (const name of WOO_BUILD_DIM_ATTRIBUTE_NAMES) {
    if (!(name in out)) out[name] = null;
  }
  return out;
}

function bustFinishUrl(url: string | null, sha: string | null): string | null {
  if (!url?.trim()) return null;
  if (!sha?.trim()) return url.trim();
  return withCacheBustQuery(url.trim(), sha.trim());
}

function canonicalPriceForProduct(p: ProductSSOT): number | null {
  return resolveCanonicalStorefrontPrice({
    sku: p.globalSku,
    wooSku: p.wooSku,
    sowName: p.productNameRaw,
    aluminumMsrp: p.aluminumMsrp,
    fixture: loadMiaAluminumFixture(),
  }).price;
}

/** Phase 7: Lead-Time Studio rules + third-party vendor names for the feed's lead-time meta. */
export type PullFeedLeadTimeContext = {
  index: LeadTimeRuleIndex;
  vendorBySku: Map<string, string>;
};

export const PULL_FEED_VENDOR_ROW_LIMIT = 5000;

/** Never throws: any read problem (incl. 0101 not applied) means built-in defaults only. */
export async function loadPullFeedLeadTimeContext(): Promise<PullFeedLeadTimeContext> {
  const vendorBySku = new Map<string, string>();
  let index: LeadTimeRuleIndex = new Map();
  try {
    index = (await loadLeadTimeRules()).index;
  } catch {
    index = new Map();
  }
  try {
    const rows = await getDb()
      .select({ globalSku: third_party_sources.global_sku, vendorName: third_party_sources.vendor_name })
      .from(third_party_sources)
      .limit(PULL_FEED_VENDOR_ROW_LIMIT);
    for (const r of rows) {
      if (typeof r.globalSku === "string" && typeof r.vendorName === "string" && r.vendorName.trim()) {
        vendorBySku.set(r.globalSku.trim().toUpperCase(), r.vendorName);
      }
    }
  } catch {
    // defaults only
  }
  return { index, vendorBySku };
}

/** Pure: lead-time meta for one SKU (global_sku → family_sku → vendor → origin default). */
export function pullFeedLeadTimeMeta(
  ctx: PullFeedLeadTimeContext,
  input: {
    globalSku: string;
    familySku?: string | null;
    familyMemberSkus?: readonly string[];
    productName?: string | null;
    collectionLabel?: string | null;
  },
): WooLeadTimeMeta {
  const vendorName = ctx.vendorBySku.get(input.globalSku.trim().toUpperCase()) ?? null;
  const originKind = resolveLeadTimeOriginKind({
    globalSku: input.globalSku,
    vendorName,
    productName: input.productName,
    collectionLabel: input.collectionLabel,
  });
  const members =
    input.familyMemberSkus && input.familyMemberSkus.length > 0
      ? input.familyMemberSkus
      : input.familySku
        ? [input.familySku]
        : [input.globalSku];
  const familySku = familyRuleSkuAmong(members, ctx.index) ?? input.familySku ?? null;
  return wooLeadTimeMeta(
    resolveLeadTime(
      { globalSku: input.globalSku, familySku, vendorName, originKind },
      ctx.index,
    ),
  );
}

export type BuildWooPullFeedOptions = {
  includeUncertified?: boolean;
  offset?: number;
  limit?: number | null;
};

/** Process-local TTL for the paginated cold-path substrate (listings/index/addons). */
const PULL_FEED_SUBSTRATE_TTL_MS = 45_000;

type PullFeedSubstrate = {
  listings: Array<typeof ecommerce_listings.$inferSelect>;
  addonRows: Array<typeof ecommerce_storefront_addons.$inferSelect>;
  documentRows: EcommerceCustomerDocumentCoreRow[];
  documentLinks: Array<typeof ecommerce_customer_document_products.$inferSelect>;
  indexMaps: Awaited<ReturnType<typeof loadCatalogSsotIndexMaps>>;
  storefrontLayoutId: "stacked" | "guided" | "showroom";
  wooProductIdBySku: Map<string, number>;
  photoGatedHeroBySku: Map<string, string | null>;
};

function selectWooProductIdRows() {
  return getDb()
    .select({
      globalSku: sku_mappings.global_sku,
      wooProductId: sku_mappings.woo_product_id,
    })
    .from(sku_mappings);
}

function indexWooProductIds(
  rows: Array<{ globalSku: string; wooProductId: string | null }>,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const row of rows) {
    const id = parseWooPostId(row.wooProductId);
    if (id != null) out.set(row.globalSku.trim().toUpperCase(), id);
  }
  return out;
}

/** Paginated path decides family membership before page FGC rows load, so fetch these heroes up front. */
async function loadPhotoGatedHeroBySku(): Promise<Map<string, string | null>> {
  const rows = await getDb()
    .select({
      globalSku: finished_goods_catalog.global_sku,
      imageUrl: finished_goods_catalog.image_url,
    })
    .from(finished_goods_catalog)
    .where(inArray(finished_goods_catalog.global_sku, [...WOO_PULL_FEED_PHOTO_GATED_DRAFT_SKUS]));
  const out = new Map<string, string | null>();
  for (const row of rows) {
    out.set(row.globalSku.trim().toUpperCase(), normalizeLiveMediaHost(row.imageUrl));
  }
  return out;
}

let pullFeedSubstrateCache: {
  expiresAt: number;
  data: PullFeedSubstrate;
} | null = null;

/** Test/ops helper — drop in-memory pull-feed substrate cache. */
export function clearWooPullFeedSubstrateCache(): void {
  pullFeedSubstrateCache = null;
}

async function loadPullFeedSubstrate(): Promise<{
  data: PullFeedSubstrate;
  cacheHit: boolean;
}> {
  const now = Date.now();
  if (pullFeedSubstrateCache && pullFeedSubstrateCache.expiresAt > now) {
    return { data: pullFeedSubstrateCache.data, cacheHit: true };
  }
  const db = getDb();
  const [
    listings,
    addonRows,
    documentRows,
    documentLinks,
    indexMaps,
    storefrontLayoutId,
    wooProductIdRows,
    photoGatedHeroBySku,
  ] = await Promise.all([
    db
      .select()
      .from(ecommerce_listings)
      .where(isNull(ecommerce_listings.archived_at)),
    db
      .select()
      .from(ecommerce_storefront_addons)
      .orderBy(asc(ecommerce_storefront_addons.sort_order)),
    db
      .select(CUSTOMER_DOC_CORE_COLUMNS)
      .from(ecommerce_customer_documents)
      .where(eq(ecommerce_customer_documents.is_published, true))
      .orderBy(asc(ecommerce_customer_documents.sort_order)),
    db.select().from(ecommerce_customer_document_products),
    loadCatalogSsotIndexMaps(),
    loadStorefrontLayoutPolicy().then((p) => storefrontLayoutMetaValue(p)),
    selectWooProductIdRows(),
    loadPhotoGatedHeroBySku(),
  ]);
  const data: PullFeedSubstrate = {
    listings,
    addonRows,
    documentRows,
    documentLinks,
    indexMaps,
    storefrontLayoutId,
    wooProductIdBySku: indexWooProductIds(wooProductIdRows),
    photoGatedHeroBySku,
  };
  pullFeedSubstrateCache = {
    expiresAt: now + PULL_FEED_SUBSTRATE_TTL_MS,
    data,
  };
  return { data, cacheHit: false };
}

/** Build the complete pull-feed SSOT bundle (DB-backed). */
export async function buildWooPullFeedBundle(
  options: BuildWooPullFeedOptions = {},
): Promise<WooPullFeedBundle> {
  const startedAt = Date.now();
  const includeUncertified = options.includeUncertified === true;
  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  const limit =
    options.limit == null || options.limit <= 0
      ? null
      : Math.max(1, Math.min(200, Math.floor(options.limit)));

  // Paginated path: substrate cache + page-scoped FGC/ship (cold <5s target).
  // Unpaginated path: retain full bulk maps (partner/tools full dump).
  const usePageScoped = limit != null;
  let listings: Array<typeof ecommerce_listings.$inferSelect>;
  let addonRows: Array<typeof ecommerce_storefront_addons.$inferSelect>;
  let documentRows: EcommerceCustomerDocumentCoreRow[];
  let documentLinks: Array<typeof ecommerce_customer_document_products.$inferSelect>;
  let storefrontLayoutId: "stacked" | "guided" | "showroom";
  let ssotMaps: Awaited<ReturnType<typeof loadCatalogSsotBulkMaps>>;
  let substrateCacheHit = false;
  let fgWarrantyRows: Array<{
    globalSku: string;
    warrantyTermMonths: number | null;
    warrantyCovers: string | null;
  }> = [];
  let wooProductIdBySku: Map<string, number>;
  const photoGatedHeroBySku = new Map<string, string | null>();

  if (usePageScoped) {
    const substrate = await loadPullFeedSubstrate();
    substrateCacheHit = substrate.cacheHit;
    listings = substrate.data.listings;
    addonRows = substrate.data.addonRows;
    documentRows = substrate.data.documentRows;
    documentLinks = substrate.data.documentLinks;
    storefrontLayoutId = substrate.data.storefrontLayoutId;
    wooProductIdBySku = substrate.data.wooProductIdBySku;
    for (const [sku, hero] of substrate.data.photoGatedHeroBySku) {
      photoGatedHeroBySku.set(sku, hero);
    }
    ssotMaps = {
      finishBySku: substrate.data.indexMaps.finishBySku,
      mappingAttrsBySku: substrate.data.indexMaps.mappingAttrsBySku,
      openConflictsBySku: substrate.data.indexMaps.openConflictsBySku,
      fgcBySku: new Map(),
      shipBySku: new Map(),
      logisticsBySku: new Map(),
    };
  } else {
    const db = getDb();
    const [
      allListings,
      allAddons,
      allDocs,
      allDocLinks,
      allWarrantyRows,
      bulkMaps,
      layoutId,
      allWooProductIdRows,
    ] = await Promise.all([
      db
        .select()
        .from(ecommerce_listings)
        .where(isNull(ecommerce_listings.archived_at)),
      db
        .select()
        .from(ecommerce_storefront_addons)
        .orderBy(asc(ecommerce_storefront_addons.sort_order)),
      db
        .select(CUSTOMER_DOC_CORE_COLUMNS)
        .from(ecommerce_customer_documents)
        .where(eq(ecommerce_customer_documents.is_published, true))
        .orderBy(asc(ecommerce_customer_documents.sort_order)),
      db.select().from(ecommerce_customer_document_products),
      db
        .select({
          globalSku: finished_goods_catalog.global_sku,
          warrantyTermMonths: finished_goods_catalog.warranty_term_months,
          warrantyCovers: finished_goods_catalog.warranty_covers,
        })
        .from(finished_goods_catalog),
      loadCatalogSsotBulkMaps(),
      loadStorefrontLayoutPolicy().then((p) => storefrontLayoutMetaValue(p)),
      selectWooProductIdRows(),
    ]);
    listings = allListings;
    addonRows = allAddons;
    documentRows = allDocs;
    documentLinks = allDocLinks;
    storefrontLayoutId = layoutId;
    ssotMaps = bulkMaps;
    fgWarrantyRows = allWarrantyRows;
    wooProductIdBySku = indexWooProductIds(allWooProductIdRows);
    for (const sku of WOO_PULL_FEED_PHOTO_GATED_DRAFT_SKUS) {
      photoGatedHeroBySku.set(
        sku,
        normalizeLiveMediaHost(bulkMaps.fgcBySku.get(sku)?.image_url ?? null),
      );
    }
  }

  const draftSkus = resolveWooPullFeedDraftSkus({
    heroImageUrlBySku: photoGatedHeroBySku,
    allowCanaryPublish: process.env.CCPATIO_ALLOW_CANARY_PUBLISH === "1",
  });
  const draftSkuSet = new Set(draftSkus);
  const draftPostIds = [...WOO_PULL_FEED_DRAFT_POST_IDS];

  const finishes32: WooPullFeedBundle["finishes32"] = [];
  for (const def of ECOMMERCE_32_FINISHES) {
    const ssot = ssotMaps.finishBySku.get(def.sku.trim().toUpperCase()) ?? null;
    const sha = ssot?.textureSha256 ?? null;
    finishes32.push({
      sku: def.sku,
      displayName: def.displayName,
      displayNameIsOperatorLocked: ssot?.displayNameIsOperatorLocked ?? false,
      finishCategory: def.category,
      texture2kUrl: bustFinishUrl(ssot?.texture2kUrl ?? null, sha),
      swatchThumbUrl: bustFinishUrl(ssot?.swatchThumbUrl ?? null, sha),
      textureSha256: ssot?.textureSha256 ?? null,
      cacheBustQuery: ssot?.cacheBustQuery ?? "",
      sourceType: ssot?.sourceType ?? null,
      qualityStatus: ssot?.qualityStatus ?? "placeholder_lowres",
      vendorSku: ssot?.vendorSku ?? null,
      operatorLockedFields: ssot?.operatorLockedFields ?? [],
      isPhotoshootOverwrite: ssot?.isPhotoshootOverwrite ?? false,
      family: def.family,
      patternRepeatWIn: def.patternRepeatIn?.w ?? null,
      patternRepeatHIn: def.patternRepeatIn?.h ?? null,
      textureScaleIn: def.patternRepeatIn?.w ?? null,
      hex: def.hex,
      wooMetaKey: def.wooMetaKey,
      // Phase A4: fabric rows use sunbrella/ultraleather so WP finish map can tier-filter.
      apf_group: def.family === "sunbrella" || def.family === "ultraleather" ? def.family : def.category,
      sku_aliases: [...def.aliases],
      display_name: def.displayName,
      vendor_sku: ssot?.vendorSku ?? null,
    });
  }

  const warrantyBySku = new Map<string, string | null>();
  for (const fg of fgWarrantyRows) {
    const summary = formatWarrantySummary(fg.warrantyTermMonths, fg.warrantyCovers);
    if (summary) {
      warrantyBySku.set(fg.globalSku.trim().toUpperCase(), summary);
    }
  }

  const skusByDocument = new Map<string, string[]>();
  for (const link of documentLinks) {
    const list = skusByDocument.get(link.document_id) ?? [];
    list.push(link.global_sku);
    skusByDocument.set(link.document_id, list);
  }
  const customerDocLibrary: CustomerDocumentRecord[] = documentRows.map((row) => ({
    id: row.id,
    title: row.title,
    documentType: normalizeCustomerDocumentType(row.document_type),
    storagePath: row.storage_path,
    originalFilename: row.original_filename,
    contentType: row.content_type,
    byteSize: row.byte_size,
    sortOrder: row.sort_order,
    isPublished: row.is_published,
    applicableTags: Array.isArray(row.applicable_tags) ? row.applicable_tags : [],
    applicableCategories: Array.isArray(row.applicable_categories)
      ? row.applicable_categories
      : [],
    assignedSkus: skusByDocument.get(row.id) ?? [],
  }));
  const hubOrigin = resolveHubPublicOrigin();

  const listingsByGlobalSku = new Map(
    listings.map((l) => [l.global_sku.trim().toUpperCase(), l] as const),
  );
  const listingsByWooSku = new Map(
    listings
      .filter((l) => Boolean(l.woo_sku?.trim()))
      .map((l) => [l.woo_sku!.trim().toUpperCase(), l] as const),
  );
  function findListing(
    globalSku: string,
    wooSku?: string | null,
  ): (typeof listings)[number] | undefined {
    const g = globalSku.trim().toUpperCase();
    const w = wooSku?.trim().toUpperCase();
    return (
      listingsByGlobalSku.get(g) ??
      (w ? listingsByWooSku.get(w) : undefined) ??
      listings.find(
        (l) =>
          l.global_sku.trim().toUpperCase() === g ||
          (w != null && l.woo_sku?.trim().toUpperCase() === w),
      )
    );
  }

  function documentsForSku(globalSku: string): ResolvedCustomerDocument[] {
    const listing = findListing(globalSku);
    const applicable = filterDocumentsForProduct(customerDocLibrary, {
      globalSku,
      tags: listing?.tags ?? [],
      collectionLabel: listing?.collection_label ?? null,
      drawingSection: listing?.drawing_section ?? null,
      productArchetype: listing?.product_archetype ?? null,
    });
    return serializeDocumentsForWooFeed(applicable, hubOrigin);
  }

  const activeAddons: StorefrontAddonView[] = mergeAddonCatalogWithTopMigration(
    addonRows
      .filter((a) => !isRemovedStorefrontAddon(a.addon_sku))
      .map((a) => ({
        addonSku: a.addon_sku,
        displayName: a.display_name,
        description: a.description,
        priceDelta: Number(a.price_delta ?? 0),
        pricingMode: normalizePricingMode(
          (a as { pricing_mode?: string | null }).pricing_mode,
          a.addon_sku,
        ),
        applicableArchetypes: Array.isArray(a.applicable_archetypes)
          ? a.applicable_archetypes
          : [],
        katanaVariantId: a.katana_variant_id != null ? Number(a.katana_variant_id) : null,
        katanaMatchedSku: a.katana_matched_sku ?? null,
        katanaMatchedName: a.katana_matched_name ?? null,
        imageUrl: a.image_url ?? null,
        model3dGlbUrl:
          (a as { model_3d_glb_url?: string | null }).model_3d_glb_url ?? null,
        model3dUsdzUrl:
          (a as { model_3d_usdz_url?: string | null }).model_3d_usdz_url ?? null,
        isActive: a.is_active,
        sortOrder: a.sort_order,
        updatedAt: a.updated_at.toISOString(),
      })),
  );

  // Every non-archived listing (phase_1 and later) is a candidate; v1.8.1 SYNC-FLOOD
  // ringfence drops FIN-JOB-*, hero-less vendor 3P-*, and uncurated SKU shells.
  // commerceMode still gates purchasability. Draft SKUs stay out even with includeUncertified.
  const products: ProductSSOT[] = [];

  // Paged path: `ssotMaps.fgcBySku` starts empty, but `shouldIncludeInWooPullFeed`
  // below keys off the FGC hero. Hydrate FGC for every candidate SKU BEFORE the
  // include gate so paged and unpaged agree and kept 3P-* / hero SKUs are never
  // dropped by an empty Map. Ship/logistics stay page-scoped (hydrated later).
  if (usePageScoped) {
    const candidateSkus = listings
      .map((l) => l.global_sku.trim().toUpperCase())
      .filter((sku) => sku.length > 0 && !draftSkuSet.has(sku));
    const candidateMaps = await loadCatalogSsotPageMaps(candidateSkus);
    ssotMaps.fgcBySku = candidateMaps.fgcBySku;
  }

  for (const row of listings) {
    const globalSku = row.global_sku.trim().toUpperCase();
    if (!globalSku) continue;
    const wooSkuUpper = row.woo_sku?.trim().toUpperCase() ?? "";
    if (draftSkuSet.has(globalSku) || (wooSkuUpper && draftSkuSet.has(wooSkuUpper))) continue;
    const fgc = ssotMaps.fgcBySku.get(globalSku) ?? null;
    const earlyHero = normalizeLiveMediaHost(fgc?.image_url ?? null);
    if (
      !shouldIncludeInWooPullFeed({
        globalSku,
        productName: row.product_name ?? fgc?.seo_title ?? globalSku,
        heroImageUrl: earlyHero,
      })
    ) {
      continue;
    }
    const ssot = buildProductSSOTFromSources({
      globalSku,
      listing: row,
      fgc,
      ship: ssotMaps.shipBySku.get(globalSku) ?? null,
      logistics: ssotMaps.logisticsBySku.get(globalSku) ?? null,
      mappingAttrs: ssotMaps.mappingAttrsBySku.get(globalSku) ?? {},
      openConflicts: ssotMaps.openConflictsBySku.get(globalSku) ?? 0,
    });
    products.push(ssot);
  }

  const familySource = products.map((p) => {
    const sku = p.globalSku.trim().toUpperCase();
    const isBrooklynCornerSofa = /^FIN-BRK-COR-SOF-/i.test(sku);
    return {
      id: p.listingId,
      globalSku: p.globalSku,
      wooSku: p.wooSku,
      productName: p.productNameRaw,
      storefrontDisplayTitle: p.storefrontDisplayTitle,
      aluminumMsrpValue: canonicalPriceForProduct(p),
      overallWidthIn: p.build.overallWidthIn,
      overallDepthIn: p.build.overallDepthIn,
      overallHeightIn: p.build.overallHeightIn,
      hubWeight: p.freight.weightLb,
      hubLength: p.freight.lengthIn,
      hubDepth: p.freight.widthIn,
      hubHeight: p.freight.heightIn,
      imageUrl: null as string | null,
      model3dGlbUrl: null as string | null,
      miaApproved: p.miaApproved,
      attributes: {
        config_pill: p.configPill,
        size_label: p.sizeLabel,
        ...(isBrooklynCornerSofa
          ? { woo_size_parent_key: WOO_PULL_FEED_BROOKLYN_CORNER_SOFA_PARENT_KEY }
          : {}),
      },
    };
  });

  const productFamiliesAll = buildWebsiteFamilyCards(familySource);
  const totalFamilies = productFamiliesAll.length;
  const productFamilies =
    limit == null
      ? productFamiliesAll.slice(offset)
      : productFamiliesAll.slice(offset, offset + limit);
  const nextOffset =
    limit == null
      ? null
      : offset + limit < totalFamilies
        ? offset + limit
        : null;

  // Paginated cold path: hydrate FGC/ship/logistics ONLY for this page's SKUs.
  if (usePageScoped) {
    const pageSkuList = [
      ...new Set(
        productFamilies.flatMap((f) =>
          f.children.map((c) => c.globalSku.trim().toUpperCase()).filter(Boolean),
        ),
      ),
    ];
    const pageMaps = await loadCatalogSsotPageMaps(pageSkuList);
    // Merge (do not replace) so early-hydrated candidate FGC rows survive.
    for (const [sku, fgc] of pageMaps.fgcBySku) ssotMaps.fgcBySku.set(sku, fgc);
    ssotMaps.shipBySku = pageMaps.shipBySku;
    ssotMaps.logisticsBySku = pageMaps.logisticsBySku;

    warrantyBySku.clear();
    for (const [sku, fgc] of pageMaps.fgcBySku) {
      const summary = formatWarrantySummary(
        fgc.warranty_term_months ?? null,
        fgc.warranty_covers ?? null,
      );
      if (summary) warrantyBySku.set(sku, summary);
    }

    // Rebuild ProductSSOT for page SKUs with real dims/freight/hero image rows.
    const pageSkuSet = new Set(pageSkuList);
    for (let i = 0; i < products.length; i += 1) {
      const prev = products[i]!;
      if (!pageSkuSet.has(prev.globalSku)) continue;
      const listing = listingsByGlobalSku.get(prev.globalSku) ?? null;
      products[i] = buildProductSSOTFromSources({
        globalSku: prev.globalSku,
        listing,
        fgc: ssotMaps.fgcBySku.get(prev.globalSku) ?? null,
        ship: ssotMaps.shipBySku.get(prev.globalSku) ?? null,
        logistics: ssotMaps.logisticsBySku.get(prev.globalSku) ?? null,
        mappingAttrs: ssotMaps.mappingAttrsBySku.get(prev.globalSku) ?? {},
        openConflicts: ssotMaps.openConflictsBySku.get(prev.globalSku) ?? 0,
      });
    }
  }

  if (typeof console !== "undefined" && console.info) {
    console.info("[woo-pull-feed]", {
      offset,
      limit,
      totalFamilies,
      pageFamilies: productFamilies.length,
      draftSkus: draftSkus.length,
      substrateCacheHit,
      elapsedMs: Date.now() - startedAt,
    });
  }

  const baseSwatchManifests = {
    fabricJson: enrichFabricSwatchesWithFamily(
      JSON.stringify(
        finishes32
          .filter((f) => f.finishCategory === "fabric")
          .map((f) => ({
            label: f.displayName,
            color: f.hex ?? "#CCCCCC",
            image_url: f.swatchThumbUrl ?? f.texture2kUrl,
            texture_2k_url: f.texture2kUrl,
            pattern_repeat_w_in: f.patternRepeatWIn,
            pattern_repeat_h_in: f.patternRepeatHIn,
            quality_status: f.qualityStatus,
            fabric_sku: f.sku,
            family: f.family,
          })),
      ) || buildActiveFabricSwatchesJson(),
    ),
    powderJson: sanitizePowderSwatchesJsonToHubCanonical(
      JSON.stringify(
        finishes32
          .filter((f) => f.finishCategory === "powder")
          .map((f) => ({
            label: f.displayName,
            color: f.hex ?? "#CCCCCC",
            image_url: f.swatchThumbUrl ?? f.texture2kUrl,
            texture_2k_url: f.texture2kUrl,
            quality_status: f.qualityStatus,
            powder_sku: f.sku,
            family: "powder" as const,
          })),
      ) || buildActivePowderSwatchesJson(),
    ),
    dektonJson: JSON.stringify(
      finishes32
        .filter((f) => f.finishCategory === "dekton")
        .map((f) => ({
          label: f.displayName,
          color: f.hex ?? "#CCCCCC",
          image_url: f.swatchThumbUrl ?? f.texture2kUrl,
          texture_2k_url: f.texture2kUrl,
          quality_status: f.qualityStatus,
          dekton_sku: f.sku,
        })),
    ) || buildActiveDektonSwatchesJson(),
  };

  const bySku = new Map(products.map((p) => [p.globalSku, p]));
  const commerceModeBySku = new Map<string, CommerceMode>();

  // Phase 7: Build & Ship lead times (Lead-Time Studio rules, else defaults) on every family / SKU.
  const leadCtx = await loadPullFeedLeadTimeContext();
  const familyAnchorBySku = new Map<string, string>();
  const familyMembersByAnchor = new Map<string, string[]>();
  const familiesMapped = productFamilies.map((card): WooPullFeedFamily | null => {
    // Exclude -PARENT / synthetic grouping shells from variations[] — parentSku stays on family.
    const purchasableChildren = card.children.filter(
      (ch) => !isParentShellSku(ch.globalSku) && !isParentShellSku(ch.wooSku),
    );
    // Allowed size roster = this family's SKU footprint labels only (never broader collection tables).
    const allowedSizeRoster = card.sizeOptions;
    const rawVariations: WooPullFeedFamilyVariation[] = purchasableChildren.map((ch) => {
      const p = bySku.get(ch.globalSku);
      const listing = findListing(ch.globalSku, ch.wooSku);
      const facing =
        wooFacingOptionFromSku(ch.globalSku, ch.facingLabel) ??
        wooFacingOptionFromSku(ch.wooSku ?? "", ch.facingLabel);
      return {
        globalSku: ch.globalSku,
        wooSku: ch.wooSku,
        regularPrice: p ? canonicalPriceForProduct(p) : ch.aluminumMsrp,
        sizeLabel: ch.sizeLabel,
        configLabel:
          !facing && ch.configurationLabel?.trim()
            ? ch.configurationLabel.trim()
            : ch.configPill && ch.configPill !== ch.sizeLabel && !facing
              ? ch.configPill
              : null,
        facing,
        freight: p?.freight ?? {
          weightLb: null,
          lengthIn: null,
          widthIn: null,
          heightIn: null,
          autoDerived: false,
        },
        build: p?.build ?? {
          overallWidthIn: null,
          overallDepthIn: null,
          overallHeightIn: null,
          netWeightLbs: null,
          diameterIn: null,
          radiusIn: null,
          seatHeightIn: null,
          backHeightIn: null,
          armHeightIn: null,
          tableHeightIn: null,
          heightTier: null,
        },
        glbUrl: listing?.model_3d_glb_url?.trim() || null,
        usdzUrl: listing?.model_3d_usdz_url?.trim() || null,
        productVideoUrl: listing?.product_video_url?.trim() || null,
      };
    });
    const prunedVariations = pruneVariationsToAllowedSizes(rawVariations, allowedSizeRoster);
    const rawFacingOptions = [
      ...new Set(
        prunedVariations
          .map((v) => v.facing)
          .filter((v): v is NonNullable<typeof v> => Boolean(v)),
      ),
    ];
    const rawConfigurationOptions = [
      ...new Set(
        prunedVariations
          .map((v) => v.configLabel?.trim())
          .filter((v): v is string => Boolean(v)),
      ),
    ];
    const axes = resolveFeedVariationAxes({
      axisMode: card.axisMode,
      sizeOptions: allowedSizeRoster,
      configurationOptions: rawConfigurationOptions,
      facingOptions: rawFacingOptions,
    });
    // When an axis is suppressed (size-only / singleton / count < 2), strip the
    // matching variation labels so Woo never re-materializes leftover dropdowns.
    const variations: WooPullFeedFamilyVariation[] = axes.emitConfigurationAttribute
      ? prunedVariations
      : prunedVariations.map((v) => ({ ...v, configLabel: null }));
    const sizeScopedVariations = axes.emitSizeAttribute
      ? variations
      : variations.map((v) => ({ ...v, sizeLabel: null }));
    const axisScopedVariations = axes.emitFacingAttribute
      ? sizeScopedVariations
      : sizeScopedVariations.map((v) => ({ ...v, facing: null }));
    // Keep-list from Hub axes → invert to names Woo must delete on pull (singleton leftovers).
    const keptAxisNames = new Set(
      pruneSingletonAxisAttributes(
        [
          { name: "Select Size" as const },
          { name: "Select Facing" as const },
          { name: "Select Configuration" as const },
        ],
        axes,
      ).map((row) => row.name),
    );
    const prunedSingletonAxes: WooVariationAxisAttributeName[] = (
      ["Select Size", "Select Facing", "Select Configuration"] as const
    ).filter((name) => !keptAxisNames.has(name));
    const isVariable = card.productKind === "variable_parent";
    // Anchor from first *purchasable* child — never a -PARENT grouping shell
    // (shell-first children previously minted ANCHOR-PARENT-PARENT / dup Simple).
    const anchorSku =
      stripParentShellSuffix(purchasableChildren[0]?.globalSku) ||
      stripParentShellSuffix(card.children[0]?.globalSku) ||
      stripParentShellSuffix(card.familyKey) ||
      card.familyKey.trim().toUpperCase();
    const seed = bySku.get(card.children[0]?.globalSku ?? "");
    const seedListing = findListing(
      card.children[0]?.globalSku ?? "",
      card.children[0]?.wooSku,
    );
    const surfaceProfile = inferSurfaceProfile({
      productName: seed?.productNameRaw ?? seedListing?.product_name ?? card.familyTitle,
      collectionLabel: seedListing?.collection_label ?? null,
      // P1-26: stored surface/material attrs outrank TABLE/DEKTON name regexes.
      attributes:
        ssotMaps.mappingAttrsBySku.get(seed?.globalSku ?? card.children[0]?.globalSku ?? "") ??
        ssotMaps.mappingAttrsBySku.get(anchorSku) ??
        null,
      globalSku: anchorSku,
    });
    const filteredSwatches = filterSwatchesBySurfaceProfile(surfaceProfile, baseSwatchManifests);
    // Phase A3: Hub 32-only Dekton palette; full roster for tabletop profiles.
    const dektonSwatchesJson = sanitizeDektonSwatchesJsonToHub32(
      filteredSwatches.dektonSwatchesJson,
      { forceFullRoster: surfaceProfileRequiresDekton(surfaceProfile) },
    );
    // Phase A4: family-tagged fabric + canonical powder labels + section/coastal meta.
    // Molded Tenjam / 3P-* never emit Hub Fabric * manifests (vendor resin WAPF stays).
    const fabricSwatchesJson = isMoldedOrThirdPartyNonUpholsteredSku(anchorSku)
      ? "[]"
      : enrichFabricSwatchesWithFamily(filteredSwatches.fabricSwatchesJson);
    const powderSwatchesJson = sanitizePowderSwatchesJsonToHubCanonical(
      filteredSwatches.powderSwatchesJson,
    );
    const dektonRequired = dektonRequiredMetaValue(surfaceProfile);
    const finishLabelMeta = isMoldedOrThirdPartyNonUpholsteredSku(anchorSku)
      ? {
          _ccpatio_upholstery_label: "",
          _ccpatio_pillow_label: "",
          _ccpatio_frame_section_label: "",
          _ccpatio_coastal_frame_note: "0" as const,
          _ccpatio_coastal_frame_note_text: "",
        }
      : buildFinishLabelSectionMeta(card.familyKey);
    // Empty `[]` is operator-owned (sticky): only null/undefined (never saved) may
    // fall back to the canonical matrix in applyTopAddonMigrationAssignments.
    const familyAssignedCandidates = [
      seedListing?.assigned_addons,
      ...card.children.map((ch) => findListing(ch.globalSku)?.assigned_addons),
    ];
    const familyAssignedRaw: unknown[] | null =
      familyAssignedCandidates.find((a) => Array.isArray(a) && a.length > 0) ??
      (familyAssignedCandidates.some((a) => Array.isArray(a)) ? [] : null);
    // Defense: never emit retired ADD-QDR-COR / legacy pillow SKUs even if stale JSON remains.
    // Phase A2: Online Product families get canonical top+optional Hub assignments.
    // Molded FIN-TJM-* / 3P-*: strip throw pillows + weather covers.
    const familyAssigned = stripUpholsteryAddonsForMoldedThirdParty(
      anchorSku,
      applyTopAddonMigrationAssignments(
        familyAssignedRaw == null ? null : sanitizeInboundAssignedAddons(familyAssignedRaw),
        card.familyKey,
      ),
    );
    const familyAddonsResolved = resolveListingStorefrontAddons(familyAssigned, activeAddons, {
      globalSku: anchorSku,
    });
    // Variable parents: serialize per_arm as unit price so WP multiplies by selected variation arms.
    const familyAddons = serializeAddonsForWooFeed(familyAddonsResolved);
    const familyDocs = documentsForSku(anchorSku);
    const familySubheader = normalizeOptionalSubheaderText(
      seedListing?.subheader_text ??
        card.children
          .map((ch) => findListing(ch.globalSku)?.subheader_text)
          .find((t) => normalizeOptionalSubheaderText(t) != null) ??
        null,
    );
    const childMarketingDescriptions = card.children.map(
      (ch) => findListing(ch.globalSku)?.marketing_description,
    );
    const familyDescription = resolveFamilyDescription({
      seedMarketingDescription: seedListing?.marketing_description,
      childMarketingDescriptions,
      seedProductDescription: seed?.description ?? null,
    });
    const firstNonEmpty = (vals: Array<string | null | undefined>): string | null => {
      for (const v of vals) {
        const s = typeof v === "string" ? v.trim() : "";
        if (s) return s;
      }
      return null;
    };
    const familySeoTitle = firstNonEmpty([
      seedListing?.seo_title,
      ...card.children.map((ch) => findListing(ch.globalSku)?.seo_title),
    ]);
    const familySeoDescription = firstNonEmpty([
      seedListing?.seo_description,
      ...card.children.map((ch) => findListing(ch.globalSku)?.seo_description),
    ]);
    const familyMaterialsCare = firstNonEmpty([
      seedListing?.construction_details,
      ...card.children.map((ch) => findListing(ch.globalSku)?.construction_details),
    ]);
    const familyWarrantySummary = firstNonEmpty([
      warrantyBySku.get(anchorSku.toUpperCase()) ?? null,
      ...card.children.map((ch) => warrantyBySku.get(ch.globalSku.toUpperCase()) ?? null),
    ]);
    // Prefer any verified www.ccpatio.com hero among children (not only alphabetical anchor).
    let familyHeroImageUrl: string | null = null;
    const heroCandidates = [
      anchorSku,
      ...card.children.map((c) => c.globalSku),
    ];
    for (const skuCand of heroCandidates) {
      const key = String(skuCand ?? "").trim().toUpperCase();
      if (!key) continue;
      const override = WOO_PULL_FEED_HERO_OVERRIDES[key];
      if (override && isVerifiedCcpatioHeroUrl(override)) {
        familyHeroImageUrl = override;
        break;
      }
      const normalized =
        normalizeLiveMediaHost(ssotMaps.fgcBySku.get(key)?.image_url ?? null) ?? null;
      // Skip known cross-wired lamp photo on the Kindle heater SKU.
      if (
        key === "FIN-KIN-MIS-HEATER" &&
        normalized &&
        /floor_lamp|ribbed_floor_lamp/i.test(normalized)
      ) {
        continue;
      }
      if (isVerifiedCcpatioHeroUrl(normalized)) {
        familyHeroImageUrl = normalized;
        break;
      }
    }
    // v1.8.1 hard gate: every emitted family (ecommerce OR showroom) needs a verified hero.
    if (!isVerifiedCcpatioHeroUrl(familyHeroImageUrl)) {
      return null;
    }
    const anchorGallery = Array.isArray(
      (findListing(anchorSku) ?? seedListing)?.gallery_image_urls,
    )
      ? ((findListing(anchorSku) ?? seedListing)!.gallery_image_urls as string[])
      : [];
    const familyGallerySource =
      anchorGallery.length > 0
        ? anchorGallery
        : card.children.flatMap((ch) => {
            const listing = findListing(ch.globalSku, ch.wooSku);
            return Array.isArray(listing?.gallery_image_urls)
              ? (listing!.gallery_image_urls as string[])
              : [];
          });
    const familyGalleryUrls = dedupeGalleryImageUrls(familyGallerySource, {
      excludeHeroUrl: familyHeroImageUrl,
    });
    const anchorListing = findListing(anchorSku) ?? seedListing;
    const childSkuList = card.children.map((c) => c.globalSku);
    const forceDedicated = familyRequiresDedicatedParent(childSkuList);
    const childLaunchPhases = card.children.map((ch) => ({
      globalSku: ch.globalSku,
      launchPhase:
        findListing(ch.globalSku)?.launch_phase ?? anchorListing?.launch_phase,
    }));
    const familyCommerceMode = resolveFamilyCommerceMode({
      familyHeroImageUrl,
      children: childLaunchPhases,
      anchorSku,
      anchorLaunchPhase: anchorListing?.launch_phase,
    });
    for (const ch of childLaunchPhases) {
      commerceModeBySku.set(
        ch.globalSku.trim().toUpperCase(),
        resolveCommerceMode({
          launchPhase: ch.launchPhase,
          heroImageUrl: familyHeroImageUrl,
          globalSku: ch.globalSku,
        }),
      );
    }
    const mappedId = wooProductIdBySku.get(anchorSku.toUpperCase()) ?? null;
    const bindTarget = forceDedicated
      ? null
      : resolveWooPullFeedBindTarget({
          anchorSku,
          childSkus: childSkuList,
          mappedWooProductId: mappedId,
        });
    // Brooklyn Corner Sofa family title normalize when grouped via parent key.
    const familyTitle =
      card.familyKey === WOO_PULL_FEED_BROOKLYN_CORNER_SOFA_PARENT_KEY
        ? "Brooklyn Corner Sofa"
        : card.familyTitle;
    for (const ch of card.children) familyAnchorBySku.set(ch.globalSku.trim().toUpperCase(), anchorSku);
    familyMembersByAnchor.set(anchorSku.trim().toUpperCase(), childSkuList);
    const familyLeadMeta = pullFeedLeadTimeMeta(leadCtx, {
      globalSku: anchorSku,
      familySku: anchorSku,
      familyMemberSkus: childSkuList,
      productName: seed?.productNameRaw ?? seedListing?.product_name ?? card.familyTitle,
      collectionLabel: seedListing?.collection_label ?? null,
    });
    const family: WooPullFeedFamily = {
      type: isVariable ? ("variable" as const) : ("simple" as const),
      familyKey: card.familyKey,
      familyTitle,
      commerceMode: familyCommerceMode,
      legacySlugMatch: resolveLegacySlugMatch({
        slug: anchorListing?.slug,
        productUrl: anchorListing?.product_url,
      }),
      targetWooPostId: bindTarget,
      ...(forceDedicated ? { forceDedicatedParent: true as const } : {}),
      parentSku: wooParentContainerSku(anchorSku, isVariable),
      heroImageUrl: familyHeroImageUrl,
      galleryUrls: familyGalleryUrls,
      description: familyDescription,
      surfaceProfile,
      selectSizeOptions: axes.selectSizeOptions,
      selectFacingOptions: axes.selectFacingOptions,
      selectConfigurationOptions: axes.selectConfigurationOptions,
      prunedSingletonAxes,
      additionalInformation: seed ? additionalInfo(seed) : {},
      allowsTableTop: seed?.allowsTableTop ?? false,
      acf_fabric_swatches_json: fabricSwatchesJson,
      acf_powder_swatches_json: powderSwatchesJson,
      acf_dekton_swatches_json: dektonSwatchesJson,
      _ccpatio_dekton_required: dektonRequired,
      _ccpatio_upholstery_label: finishLabelMeta._ccpatio_upholstery_label,
      _ccpatio_pillow_label: finishLabelMeta._ccpatio_pillow_label,
      _ccpatio_frame_section_label: finishLabelMeta._ccpatio_frame_section_label,
      _ccpatio_coastal_frame_note: finishLabelMeta._ccpatio_coastal_frame_note,
      _ccpatio_coastal_frame_note_text: finishLabelMeta._ccpatio_coastal_frame_note_text,
      _ccpatio_storefront_layout: storefrontLayoutId,
      storefrontAddons: familyAddons,
      _ccpatio_addons_json: JSON.stringify(familyAddons),
      _ccpatio_addons_exclusive: WOO_ADDONS_EXCLUSIVE_META,
      subheaderText: familySubheader,
      _ccpatio_subheader_text: familySubheader ?? "",
      seoTitle: familySeoTitle,
      seoDescription: familySeoDescription,
      materialsCare: familyMaterialsCare,
      warrantySummary: familyWarrantySummary,
      customerDocuments: familyDocs,
      _ccpatio_documents_json: JSON.stringify(familyDocs),
      variations: axisScopedVariations,
      ...familyLeadMeta,
    };
    return family;
  });

  const families = dedupeFamilyBindTargets(
    familiesMapped.filter((f): f is WooPullFeedFamily => f != null),
  );
  const bindDraftCheck = assertBindTargetsDisjointFromDrafts({
    families,
    draftPostIds,
  });
  if (!bindDraftCheck.ok) {
    // Drop colliding bind targets rather than ship an inverted twin draft.
    for (const f of families) {
      const id = Number(f.targetWooPostId ?? 0);
      if (id > 0 && bindDraftCheck.overlap.includes(id)) {
        f.targetWooPostId = null;
      }
    }
  }

  const pageSkus = new Set(
    families.flatMap((f) => f.variations.map((v) => v.globalSku)),
  );
  const pageProducts = products.filter((p) => pageSkus.has(p.globalSku));

  const standaloneSimpleProducts = pageProducts.filter((p) => {
    const card = productFamilies.find((f) =>
      f.children.some((c) => c.globalSku === p.globalSku),
    );
    return !card || card.productKind === "simple";
  });

  const anyHighResFinish = finishes32.some(
    (f) => f.qualityStatus === "photoshoot_verified" || f.isPhotoshootOverwrite,
  );
  const anyHighResProduct = pageProducts.some(
    (p) => p.overwriteLegacyMedia || p.highResMediaCount > 0,
  );
  const overwrite = anyHighResFinish || anyHighResProduct;

  const flatSkus: WooPullFeedBundle["flatSkus"] = pageProducts.map((p) => {
    const listing = findListing(p.globalSku, p.wooSku);
    const heroImageUrl =
      normalizeLiveMediaHost(
        ssotMaps.fgcBySku.get(p.globalSku.trim().toUpperCase())?.image_url ?? null,
      ) ?? null;
    const gallery = dedupeGalleryImageUrls(
      Array.isArray(listing?.gallery_image_urls) ? listing!.gallery_image_urls : [],
      { excludeHeroUrl: heroImageUrl },
    );
    const price = canonicalPriceForProduct(p);
    // Assigned-only push: unassigned / removed Hub add-ons are omitted so Woo clears them.
    // Phase A2 migration matrix applies when the SKU's website family is an Online Product.
    const skuFamilyKey =
      productFamilies.find((f) => f.children.some((c) => c.globalSku === p.globalSku))
        ?.familyKey ?? listing?.storefront_display_title ?? p.storefrontDisplayTitle ?? null;
    const skuAddons = serializeAddonsForWooFeed(
      resolveListingStorefrontAddons(
        stripUpholsteryAddonsForMoldedThirdParty(
          p.globalSku,
          applyTopAddonMigrationAssignments(
            Array.isArray(listing?.assigned_addons)
              ? sanitizeInboundAssignedAddons(listing?.assigned_addons)
              : null,
            skuFamilyKey,
          ),
        ),
        activeAddons,
        { globalSku: p.globalSku },
      ),
    );
    const skuDocs = documentsForSku(p.globalSku);
    const skuSubheader = normalizeOptionalSubheaderText(listing?.subheader_text);
    const skuKey = p.globalSku.trim().toUpperCase();
    return {
      globalSku: p.globalSku,
      wooSku: p.wooSku,
      storefrontDisplayTitle: p.storefrontDisplayTitle,
      commerceMode:
        commerceModeBySku.get(skuKey) ??
        resolveCommerceMode({
          launchPhase: listing?.launch_phase,
          heroImageUrl,
          globalSku: p.globalSku,
        }),
      legacySlugMatch: resolveLegacySlugMatch({
        slug: listing?.slug,
        productUrl: listing?.product_url,
      }),
      targetWooPostId: resolveWooPullFeedBindTarget({
        anchorSku: p.globalSku,
        mappedWooProductId: wooProductIdBySku.get(skuKey) ?? null,
      }),
      configPill: p.configPill,
      sizeLabel: p.sizeLabel,
      facingLabel: p.facingLabel,
      aluminumMsrp: price,
      regularPrice: price,
      katanaVariantId: null,
      build: p.build,
      freight: {
        ...p.freight,
        // Portal ship weight wins when operator-locked; otherwise refresh from
        // build dims (net + packaging tare) so feed/quotes stay in sync.
        weightLb:
          resolveWeightAfterDimensionUpdate({
            operatorLockedFields:
              p.freight.autoDerived === false ? ["freight_weight_lb"] : [],
            overallWidthIn: p.build.overallWidthIn,
            overallDepthIn: p.build.overallDepthIn,
            overallHeightIn: p.build.overallHeightIn,
            diameterIn: p.build.diameterIn,
            netWeightLbs: p.build.netWeightLbs,
            currentWeightLb: resolveAuthoritativeFreightWeightLb({
              portalShipWeightLb: p.freight.weightLb,
              freightAutoDerived: p.freight.autoDerived,
              legacyFgcWeightLb: p.build.netWeightLbs,
            }),
          }) ??
          resolveAuthoritativeFreightWeightLb({
            portalShipWeightLb: p.freight.weightLb,
            freightAutoDerived: p.freight.autoDerived,
            legacyFgcWeightLb: p.build.netWeightLbs,
          }),
      },
      shortDescription: listing?.seo_description?.trim() || null,
      description: listing?.marketing_description?.trim() || p.description || null,
      subheaderText: skuSubheader,
      _ccpatio_subheader_text: skuSubheader ?? "",
      seoTitle: listing?.seo_title?.trim() || null,
      seoDescription: listing?.seo_description?.trim() || null,
      materialsCare: listing?.construction_details?.trim() || null,
      warrantySummary: warrantyBySku.get(p.globalSku.toUpperCase()) ?? null,
      additionalInformation: additionalInfo(p),
      heroImageUrl,
      highResImageUrls: gallery,
      overwrite_legacy_media: overwrite || p.overwriteLegacyMedia,
      _ccpatio_product_video_url: listing?.product_video_url?.trim()
        ? listing.product_video_url.trim()
        : null,
      _ccpatio_glb_url: listing?.model_3d_glb_url?.trim()
        ? listing.model_3d_glb_url.trim()
        : null,
      _ccpatio_usdz_url: listing?.model_3d_usdz_url?.trim()
        ? listing.model_3d_usdz_url.trim()
        : null,
      _ccpatio_katana_variant_id: null,
      storefrontAddons: skuAddons,
      _ccpatio_addons_json: JSON.stringify(skuAddons),
      _ccpatio_addons_exclusive: WOO_ADDONS_EXCLUSIVE_META,
      customerDocuments: skuDocs,
      _ccpatio_documents_json: JSON.stringify(skuDocs),
      ...pullFeedLeadTimeMeta(leadCtx, {
        globalSku: p.globalSku,
        familySku: familyAnchorBySku.get(p.globalSku.trim().toUpperCase()) ?? null,
        familyMemberSkus: (() => {
          const anchor = familyAnchorBySku.get(p.globalSku.trim().toUpperCase());
          return anchor ? familyMembersByAnchor.get(anchor.trim().toUpperCase()) : undefined;
        })(),
        productName: p.productNameRaw,
        collectionLabel: p.collectionLabel,
      }),
    };
  });

  return {
    generatedAt: new Date().toISOString(),
    overwrite_legacy_media: overwrite,
    includeUncertified,
    totalFamilies,
    nextOffset,
    hasMore: nextOffset != null,
    offset,
    limit,
    finishes32,
    storefrontAddOns:
      activeAddons.length > 0
        ? activeAddons.map((a) => {
            const edited = serializeEditableAddonForFeed({
              addonSku: a.addonSku,
              displayName: a.displayName,
              description: a.description,
              priceDelta: a.priceDelta,
              pricingMode: normalizePricingMode(a.pricingMode, a.addonSku),
            });
            return {
              title: `${edited.label} ${formatAddonPriceLabel(edited.priceDelta, edited.pricingMode)}`,
              description: edited.description,
              addonSku: edited.addonSku,
              priceDelta: edited.priceDelta,
              pricingMode: edited.pricingMode,
              imageUrl: a.imageUrl ?? null,
              model3dGlbUrl: a.model3dGlbUrl ?? null,
              model3dUsdzUrl: a.model3dUsdzUrl ?? null,
            };
          })
        : ADDONS.map((a) => ({
            title: a.title,
            description: a.description,
          })),
    productFamilies,
    families,
    standaloneSimpleProducts,
    draftPostIds,
    draftSkus,
    flatSkus,
  };
}

/** Pure parity fingerprint for 7-surface tests (no I/O). */
export function ssotParityFingerprint(input: {
  title: string;
  sku: string;
  katanaVariantId?: string | null;
  msrp?: number | null;
  buildW?: number | null;
  buildD?: number | null;
  buildH?: number | null;
  crateW?: number | null;
  crateD?: number | null;
  crateH?: number | null;
  crateWeight?: number | null;
  imageUrl?: string | null;
}): string {
  const title =
    input.title.trim() ||
    deriveCleanFamilyTitle(input.title) ||
    parseConfigFromRawTitle(input.title).familyTitle;
  return [
    title,
    input.sku.trim().toUpperCase(),
    input.katanaVariantId ?? "",
    input.msrp ?? "",
    input.buildW ?? "",
    input.buildD ?? "",
    input.buildH ?? "",
    input.crateW ?? "",
    input.crateD ?? "",
    input.crateH ?? "",
    input.crateWeight ?? "",
    input.imageUrl ?? "",
  ].join("|");
}

export { ECOMMERCE_32_FINISH_COUNT };

/**
 * Surgical WooCommerce REST API v3 catalog sync for the GHL E-Commerce portal.
 * Updates only commerce-owned fields — never Brizy / Astra / RankMath / gallery
 * images unless the Hub hero URL explicitly changed.
 */
import { PARTNER_LIVE_PUSH_DENIED_MESSAGE } from "@/lib/partner-live-push-message";
import { classifyWooTargetEnvironment } from "@/server/pipeline/ledger-mode";
import { WooCommerceApiError, wooFetchTimeoutMs } from "@/lib/woocommerce-catalog";
import {
  assertCatalogWriteAllowed,
  guardWooCatalogHttpWrite,
} from "@/server/catalog/publish-guard";
import {
  assertMakeFurniturePriceFloor,
  MakeFurniturePriceFloorError,
} from "@/server/woocommerce/make-furniture-price-floor";
import { facingSuffix } from "@/server/ecommerce/grouped-sku-resolve";
import {
  buildWooImageAltText,
  buildWooImageTitle,
  cleanMediaSubject,
  resolveWooImageAlt,
  resolveWooImageName,
} from "@/server/ecommerce/three-way-catalog-truth";
import {
  WOO_BUILD_DIM_ATTRIBUTE_NAMES,
  WOO_VARIATION_ATTRIBUTE_NAMES,
  wooAttributeSlug,
} from "@/server/ecommerce/woo-store-provisioner";
import { filterSwatchesBySurfaceProfile } from "@/server/ecommerce/storefront-swatches";
import {
  buildFinishLabelSectionMeta,
  buildHub32DektonSwatchesJson,
  dektonRequiredMetaValue,
  enrichFabricSwatchesWithFamily,
  resolveFeedVariationAxes,
  sanitizeDektonSwatchesJsonToHub32,
  sanitizePowderSwatchesJsonToHubCanonical,
  surfaceProfileRequiresDekton,
} from "@/server/ecommerce/website-families";
import {
  appendIncludedPiecesToDescription,
  calculateSectionalSetPrice,
  summarizeSectionalDimensions,
  type SectionalBundleConfig,
  type SectionalComponentCatalogInfo,
} from "@/server/ecommerce/sectional-bundle-pure";
import {
  getCachedWooCredentialsOverride,
  hydrateWooConnectionFromDb,
  normalizeWooBaseUrl,
} from "@/server/woocommerce/woo-credentials-store";
import {
  evaluateParentWooPublishGate,
  sanitizeOutboundWooGalleryUrls,
  WooParentPublishGateError,
  type ParentWooPublishGateResult,
  type PublishGateListingRow,
} from "@/server/ecommerce/woo-parent-publish-gate-pure";
import type { WooLeadTimeMeta } from "@/server/ecommerce/lead-time-rules-pure";
import {
  isChaiseFamilyForHeadrest,
  normalizeWapfGroupPayload,
  sanitizeWapfFieldGroup,
} from "@/server/ecommerce/wapf-fieldgroup-sanitize-pure";

export { MakeFurniturePriceFloorError, assertMakeFurniturePriceFloor };
export {
  evaluateParentWooPublishGate,
  WooParentPublishGateError,
  type ParentWooPublishGateResult,
};
export {
  sanitizeWapfFieldGroup,
  injectHeadrestFabricSwatches,
  stripCoastalFromWapfDescription,
  isLegacyDuplicateAddonWapfField,
} from "@/server/ecommerce/wapf-fieldgroup-sanitize-pure";

/** Map LS/RS SKU suffix or parsed facing pill → Woo "Select Facing" option. */
export function wooFacingOptionFromSku(
  sku: string,
  parsedFacing?: string | null,
): "Left-Side Facing" | "Right-Side Facing" | null {
  const suffix = facingSuffix(sku);
  if (suffix === "LS") return "Left-Side Facing";
  if (suffix === "RS") return "Right-Side Facing";
  const raw = (parsedFacing ?? "").trim();
  if (!raw) return null;
  if (/right/i.test(raw)) return "Right-Side Facing";
  if (/left/i.test(raw)) return "Left-Side Facing";
  return null;
}

/**
 * Deterministic parent container SKU for Woo Variable vs Simple products.
 * Variable parents NEVER steal `variations[0].sku` — they use `${ANCHOR}-PARENT`.
 * True single-SKU Simple products own the anchor SKU directly.
 */
export function wooParentContainerSku(
  anchorSku: string,
  isVariable: boolean,
): string {
  const bare = stripParentShellSuffix(anchorSku);
  if (!bare) return "";
  return isVariable ? `${bare}-PARENT` : bare;
}

/**
 * Strip a trailing `-PARENT` shell suffix (case-insensitive). Used for
 * single-SKU Simple normalization and ANCHOR↔ANCHOR-PARENT lookup aliases.
 */
export function stripParentShellSuffix(sku: string | null | undefined): string {
  return String(sku ?? "")
    .trim()
    .toUpperCase()
    .replace(/-PARENT$/i, "");
}

/**
 * True when a SKU is a Variable parent container / synthetic grouping shell
 * (`…-PARENT`) — must NEVER appear as a child `product_variation`.
 */
export function isParentShellSku(sku: string | null | undefined): boolean {
  const s = (sku ?? "").trim();
  if (!s) return false;
  return /-PARENT$/i.test(s);
}

/**
 * Ordered Woo SKU lookup candidates so single-SKU products stamped historically
 * as `ANCHOR-PARENT` still resolve when the Hub/feed emits bare `ANCHOR`
 * (and vice versa). Deduped; empty input → [].
 *
 * - Simple families: prefer bare ANCHOR, then ANCHOR-PARENT legacy shell.
 * - Variable families: prefer ANCHOR-PARENT shell, then bare ANCHOR.
 */
export function catalogSkuLookupCandidates(
  sku: string | null | undefined,
  opts?: { isVariable?: boolean },
): string[] {
  const raw = String(sku ?? "").trim().toUpperCase();
  if (!raw) return [];
  const bare = stripParentShellSuffix(raw);
  const shell = bare ? `${bare}-PARENT` : "";
  const ordered = opts?.isVariable
    ? [raw, shell, bare]
    : [raw, bare, shell];
  return [...new Set(ordered.filter((s) => Boolean(s)))];
}

export type ListingBuildDimInput = {
  overallWidthIn?: string | number | null;
  overallDepthIn?: string | number | null;
  overallHeightIn?: string | number | null;
  hubLength?: string | number | null;
  hubDepth?: string | number | null;
  hubHeight?: string | number | null;
  diameterIn?: string | number | null;
  radiusIn?: string | number | null;
  seatHeightIn?: string | number | null;
  hubSitHeight?: string | number | null;
  backHeightIn?: string | number | null;
  armHeightIn?: string | number | null;
  hubArmHeight?: string | number | null;
  tableHeightIn?: string | number | null;
};

function dimCandidate(
  ...candidates: Array<string | number | null | undefined>
): number | string | null {
  for (const c of candidates) {
    if (c == null || c === "") continue;
    const n = Number(c);
    if (Number.isFinite(n)) return n;
    return c;
  }
  return null;
}

function formatOverallPill(input: ListingBuildDimInput): string | null {
  const w = dimCandidate(input.overallWidthIn, input.hubLength);
  const d = dimCandidate(input.overallDepthIn, input.hubDepth);
  const h = dimCandidate(input.overallHeightIn, input.hubHeight);
  if (w == null && d == null && h == null) return null;
  const parts = [w, d, h].map((v) => (v == null ? "—" : `${v}"`));
  return parts.join(" × ");
}

/**
 * Build-Dim Additional Information for REST push (parity with woo-pull-feed).
 * Populates Diameter / Radius, Back Height, and Table Height from catalog dims.
 */
export function listingBuildAdditionalInformation(
  listing: ListingBuildDimInput,
): Record<string, string | number | null> {
  const diameter = dimCandidate(listing.diameterIn);
  const radius = dimCandidate(listing.radiusIn);
  const diam =
    diameter != null
      ? `Ø ${diameter}"${radius != null ? ` / R ${radius}"` : ""}`
      : null;
  const out: Record<string, string | number | null> = {
    "Overall Dimensions": formatOverallPill(listing),
    "Diameter / Radius": diam,
    "Seat Height": dimCandidate(listing.seatHeightIn, listing.hubSitHeight),
    "Back Height": dimCandidate(listing.backHeightIn),
    "Arm Height": dimCandidate(listing.armHeightIn, listing.hubArmHeight),
    "Table Height": dimCandidate(listing.tableHeightIn),
    "Apron Clearance": null,
  };
  for (const name of WOO_BUILD_DIM_ATTRIBUTE_NAMES) {
    if (!(name in out)) out[name] = null;
  }
  return out;
}

export const LB_TO_KG = 0.45359237;
export const IN_TO_CM = 2.54;
export const PARCEL_MAX_LB = 50;

/** The 16 ACF add-on customer price meta keys (PrimeView / Phase 1). */
export const ACF_ADDON_PRICE_KEYS = [
  "ironwood_price",
  "dekton_sidearm_price",
  "arms_price",
  "arms_8_thick_textile-wrapped_price",
  "casters_price",
  "fly_tables_price",
  "fly_table_13_x_30_price",
  "fly_table_12_x_36_welded_on_back_price",
  "fly_table_12_x_48_welded_on_back_price",
  "umbrella_holder_price",
  "umbrella_cover_price",
  "coated_led_weight_price",
  "pillow_for_loungers_w_pocket_price",
  "base_w_wheels_price",
  "base_price",
  "wheels_price",
] as const;

export type AcfAddonPriceKey = (typeof ACF_ADDON_PRICE_KEYS)[number];

export type WooStoreUnits = {
  weightUnit: "lb" | "kg" | "oz" | "g";
  dimensionUnit: "in" | "cm" | "m" | "mm" | "yd";
};

export type WooSyncStatus = "synced" | "dirty" | "error" | "never";

export type HubVariationInput = {
  sku: string;
  wooVariationId?: number | null;
  regularPrice: string | number | null;
  salePrice?: string | number | null;
  weightLb: number | null;
  lengthIn: number | null;
  widthIn: number | null;
  heightIn: number | null;
  facing?: "Left-Side Facing" | "Right-Side Facing" | null;
  sizeLabel?: string | null;
  configLabel?: string | null;
  katanaSku?: string | null;
  makeOrResale?: "Make" | "Resale";
  /** Variation-level .glb override (size / -LS/-RS geometry). Inherited from parent when null. */
  model3dGlbUrl?: string | null;
  model3dUsdzUrl?: string | null;
};

export type HubParentInput = {
  wooProductId?: string | null;
  sku: string;
  slug?: string | null;
  name: string;
  shortDescription?: string | null;
  description?: string | null;
  /** Materials & Care (`ecommerce_listings.construction_details` -> `_ccpatio_materials_care`). */
  constructionDetails?: string | null;
  /** Formatted warranty summary (`finished_goods_catalog.warranty_*` -> `_ccpatio_warranty`). */
  warrantySummary?: string | null;
  /** Curated SEO title (`ecommerce_listings.seo_title` -> `_yoast_wpseo_title` + `rank_math_title` + `_ccpatio_seo_title`). */
  seoTitle?: string | null;
  /** Curated SEO meta description (`ecommerce_listings.seo_description` -> `_yoast_wpseo_metadesc` + `rank_math_description` + `_ccpatio_seo_description`). */
  seoDescription?: string | null;
  /**
   * Optional under-title subtitle / size line on the website product page.
   * Synced to Woo meta `_ccpatio_subheader_text` (Hub → Woo).
   */
  subheaderText?: string | null;
  status: "publish" | "draft";
  /**
   * When `"simple"`, push as a true Woo Simple product owning `sku` with no
   * child variations. Default / `"variable"` creates a Variable parent
   * (typically `${ANCHOR}-PARENT`) plus child FIN-* variations.
   */
  productType?: "variable" | "simple";
  /**
   * Storefront commerce mode (`_ccpatio_commerce_mode`). Always written on push;
   * defaults to `"ecommerce"` (purchasable/online) when omitted.
   */
  commerceMode?: "ecommerce" | "showroom_inquiry" | null;
  surfaceProfile?: string | null;
  /**
   * Phase A4: website family key for section-label / coastal note meta
   * (falls back to `name` when omitted).
   */
  websiteFamilyKey?: string | null;
  heroImageUrl?: string | null;
  galleryImageUrls?: string[] | null;
  /** Existing Woo gallery — preserved unless heroImageUrl is set and ownership claimed. */
  preserveExistingImages?: boolean;
  /**
   * Phase 5.1: true when an operator deleted or re-ordered gallery photos in Hub
   * (`gallery_image_urls` in `operator_locked_fields`). The push then sends Hub's
   * exact curated list, so photos deleted in Hub are removed from WooCommerce.
   */
  galleryCurated?: boolean;
  /**
   * Family listing snapshot for the fail-closed Phase-1 + Mia publish gate.
   * When provided, `pushParentToWoo` evaluates `evaluateParentWooPublishGate`
   * (dry-run returns blockReasons; live throws WooParentPublishGateError).
   */
  publishGateRows?: PublishGateListingRow[] | null;
  fabricSwatchesJson?: string | null;
  powderSwatchesJson?: string | null;
  dektonSwatchesJson?: string | null;
  /** Optional Storefront Add-Ons JSON (`_ccpatio_addons_json`). */
  storefrontAddonsJson?: string | null;
  /**
   * Phase 7: resolved Build & Ship lead time (Lead-Time Studio rule or origin default) →
   * `_ccpatio_lead_time_label`, `_ccpatio_min_handling_days`, `_ccpatio_max_handling_days`,
   * `_ccpatio_origin_kind`. Omitted when null (live Woo values are preserved).
   */
  leadTimeMeta?: WooLeadTimeMeta | null;
  /**
   * PR #20 anti-bulldozer Hub overrides. Blank/null → omit (preserve live Woo).
   * Populated → write `_ccpatio_disclaimer_html` / `_ccpatio_install_pdf_url` /
   * `_ccpatio_faqs_json` (+ description when includeCopy).
   */
  storefrontDisclaimerHtml?: string | null;
  storefrontInstallPdfUrl?: string | null;
  storefrontFaqsJson?: string | null;
  /** Optional Multi-Piece Sectional / Set configuration. */
  sectionalBundle?: SectionalBundleConfig | null;
  /** Component catalog metadata used for itemized pieces breakdown & summed set pricing. */
  sectionalComponentsInfo?: SectionalComponentCatalogInfo[] | null;
  /** When true, component SKU is set-only — draft/hide from standalone Woo catalog push. */
  suppressStandaloneBecauseSetOnly?: boolean;
  /** Saved storefront product-page layout (`_ccpatio_storefront_layout`). */
  storefrontLayout?: "stacked" | "guided" | "showroom" | null;
  /** Parent-level native WebGL model URLs. Never sent in images[]. */
  model3dGlbUrl?: string | null;
  model3dUsdzUrl?: string | null;
  /**
   * Optional Hub override for Yardi `_w3d_enabled`. When null/omitted, surgical
   * push preserves existing Woo meta (never sends blank `""`).
   * Truthy values serialize as `"yes"` (plugin contract) — never `"1"`.
   */
  w3dEnabled?: string | boolean | number | null;
  /**
   * Optional Hub override for Yardi `_w3d_model_url`. When null/omitted, surgical
   * push re-emits existing Woo meta with live same-origin host normalization.
   */
  w3dModelUrl?: string | null;
  addonPrices?: Partial<Record<AcfAddonPriceKey, string | number | null>>;
  optionBadges?: {
    fabrics24?: boolean;
    powders6?: boolean;
    steelAlu?: boolean;
    lrFacing?: boolean;
  };
  variations: HubVariationInput[];
  /**
   * Build-Dim Additional Information (non-variation). Keys match
   * `WOO_BUILD_DIM_ATTRIBUTE_NAMES` / pull-feed `additionalInformation`.
   */
  additionalInformation?: Record<string, string | number | null>;
  /** Optional Woo global attribute id map (name → id) to avoid local duplicates. */
  globalAttributeIds?: Record<string, number>;
  /** Existing Woo variation IDs keyed by SKU (upper-case or raw) to split update vs create. */
  existingVariationIdsBySku?: Record<string, number>;
  /**
   * Meta already on the Woo product. Include `id` for in-place PUT overwrite of
   * owned keys such as `_wapf_fieldgroup` (PR #22). Protected keys are omitted
   * from the outbound payload.
   */
  existingMeta?: Array<{ id?: number; key: string; value: unknown }>;
  /** Live WP gallery (Woo REST images[] carry `alt` + `name`, used to keep human alt text). */
  existingImages?: Array<{ id?: number; src?: string; alt?: string; name?: string }>;
  /**
   * Phase 0c: Hub-approved custom alt text keyed by image URL (query ignored). Highest priority
   * over existing WordPress alt and the generated default.
   */
  imageAltByUrl?: Record<string, string> | null;
  /**
   * Optional explicit WooCommerce category assignments.
   * Ignored unless `overrideCategories: true` is explicitly passed AND non-empty,
   * so existing website featured/catalog category assignments are never wiped.
   */
  categories?: Array<{ id?: number; name?: string }> | null;
};

/**
 * PR #22 — strip ADDON-HEADREST-FABRIC from outbound `_ccpatio_addons_json`.
 * Headrest Fabric must render as WAPF image swatches only (never a bottom checkbox).
 */
export function filterHeadrestFabricFromAddonsJson(raw: string): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed || trimmed === "[]") return trimmed || "[]";
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!Array.isArray(parsed)) return trimmed;
    const filtered = parsed.filter((row) => {
      if (!row || typeof row !== "object") return true;
      // PR #30: preserve pillow_fabric_config sentinel rows (no addonSku).
      if (
        "pillow_fabric_config" in (row as Record<string, unknown>) &&
        !(row as { addonSku?: unknown }).addonSku
      ) {
        return true;
      }
      const sku = String(
        (row as { addonSku?: unknown; sku?: unknown }).addonSku ??
          (row as { sku?: unknown }).sku ??
          "",
      )
        .trim()
        .toUpperCase();
      return sku !== "ADDON-HEADREST-FABRIC";
    });
    return JSON.stringify(filtered);
  } catch {
    return trimmed;
  }
}

/** Non-empty string only — empty/null must be omitted so PUT never wipes staged WP 3D URLs. */
export function nonEmptyUrl(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Lowercased basename used to match Hub media URLs to existing Woo attachments. */
export function mediaFilenameKey(url: string | null | undefined): string | null {
  const clean = nonEmptyUrl(url);
  if (!clean) return null;
  try {
    const pathname = decodeURIComponent(new URL(clean).pathname);
    const base = pathname.split("/").filter(Boolean).pop() ?? "";
    return base ? base.toLowerCase() : null;
  } catch {
    const base = clean.split("?")[0]?.split("/").filter(Boolean).pop() ?? "";
    return base ? base.toLowerCase() : null;
  }
}

export type WooParentImageRef = { id: number } | { src: string };

/**
 * Phase 5.1: decide the parent `images[]` for a Hub → Woo push (or `null` to omit
 * `images` so WordPress keeps its gallery untouched).
 *
 *  - Operator-curated gallery (deleted / re-ordered in Hub): Hub's exact list wins,
 *    even over the default preserve-WP-gallery mode, so a photo deleted in Hub is
 *    removed from WooCommerce. Never sends `[]` (no candidates → omit).
 *  - Preserve mode (default entry points): omit.
 *  - Single Hub hero + un-curated multi-image WP gallery: replace slot 0 with the
 *    Hub hero and keep every other live WP attachment by id (the old code dropped
 *    the hero here).
 *  - Otherwise: Hub hero + gallery in order.
 * Filename matches reuse existing Media Library ids (no duplicate attachments);
 * `{ src }` entries are later rewritten by `applyWooMediaReuse` to <= 2048 px WebP.
 */
export function planWooParentImages(input: {
  candidateImages: readonly string[];
  existingImages?: ReadonlyArray<{ id?: number; src?: string }> | null;
  preserveExistingImages?: boolean;
  galleryCurated?: boolean;
}): WooParentImageRef[] | null {
  const candidates = input.candidateImages.filter((u) => Boolean(nonEmptyUrl(u)));
  if (candidates.length === 0) return null;
  const curated = input.galleryCurated === true;
  if (input.preserveExistingImages === true && !curated) return null;

  const existing = input.existingImages ?? [];
  const existingByFilename = new Map<string, number>();
  for (const img of existing) {
    const id = typeof img.id === "number" && img.id > 0 ? img.id : null;
    const src = nonEmptyUrl(img.src);
    if (!id || !src) continue;
    const filename = mediaFilenameKey(src);
    if (filename && !existingByFilename.has(filename)) {
      existingByFilename.set(filename, id);
    }
  }
  const toRef = (src: string): WooParentImageRef => {
    const filename = mediaFilenameKey(src);
    const existingId = filename ? existingByFilename.get(filename) : undefined;
    return existingId ? { id: existingId } : { src };
  };
  const dedupe = (refs: WooParentImageRef[]): WooParentImageRef[] => {
    const seenIds = new Set<number>();
    const seenSrc = new Set<string>();
    return refs.filter((r) => {
      if ("id" in r) {
        if (seenIds.has(r.id)) return false;
        seenIds.add(r.id);
        return true;
      }
      if (seenSrc.has(r.src)) return false;
      seenSrc.add(r.src);
      return true;
    });
  };

  const wpHasMultiGallery = existing.length > 1;
  if (curated || !wpHasMultiGallery || candidates.length > 1) {
    return dedupe(candidates.map(toRef));
  }
  // Single Hub hero vs a live multi-image WP gallery the operator never curated in Hub.
  const keepRest = existing
    .slice(1)
    .filter((img) => typeof img.id === "number" && img.id > 0)
    .map((img) => ({ id: img.id as number }));
  return dedupe([toRef(candidates[0]!), ...keepRest]);
}

/**
 * Build Woo `dimensions` object for REST PUT.
 * Omits blank axes entirely — never send `""` which would wipe a valid Woo dim
 * when Hub has not yet populated length/width/height.
 * Returns null when no axis has a value (caller must omit `dimensions` key).
 */
export function buildNonDestructiveWooDimensions(input: {
  lengthIn?: number | null;
  widthIn?: number | null;
  heightIn?: number | null;
  units: WooStoreUnits;
}): { length?: string; width?: string; height?: string } | null {
  const out: { length?: string; width?: string; height?: string } = {};
  if (input.lengthIn != null && Number.isFinite(Number(input.lengthIn))) {
    out.length = convertDimensionForStore(Number(input.lengthIn), input.units);
  }
  if (input.widthIn != null && Number.isFinite(Number(input.widthIn))) {
    out.width = convertDimensionForStore(Number(input.widthIn), input.units);
  }
  if (input.heightIn != null && Number.isFinite(Number(input.heightIn))) {
    out.height = convertDimensionForStore(Number(input.heightIn), input.units);
  }
  return out.length != null || out.width != null || out.height != null ? out : null;
}

/**
 * Resolve effective 3D URL for a variation: variation override wins, else parent.
 * Returns null when both are empty (caller must omit the meta key).
 */
export function resolveInherited3dUrl(
  variationUrl: string | null | undefined,
  parentUrl: string | null | undefined,
): string | null {
  return nonEmptyUrl(variationUrl) ?? nonEmptyUrl(parentUrl);
}

/**
 * Non-destructive sale_price for REST PUT.
 * Returns a money string only when Hub has a real sale price; otherwise null
 * so the caller omits `sale_price` and Woo keeps any existing sale.
 * Empty string / null / NaN never emit `""` (which clears Woo sales).
 */
export function buildNonDestructiveSalePrice(
  value: string | number | null | undefined,
): string | null {
  if (value == null) return null;
  if (typeof value === "string" && !value.trim()) return null;
  const cleaned = String(value).replace(/[^0-9.-]+/g, "").trim();
  if (!cleaned || cleaned === "-" || cleaned === "." || cleaned === "-.") return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n < 0) return null;
  // Explicit 0 is a valid "on sale for free" edge — still a deliberate Hub value.
  return n.toFixed(2);
}

/**
 * Normalize `_w3d_enabled` for surgical meta (Yardi / pv-wc-3d-variation-viewer).
 * - Explicit Hub/boolean/string truthy → `"yes"` / `"no"` (NEVER `"1"` / `"0"`)
 * - Null/empty/omitted → null (omit key; never send "" which wipes Yardi flag)
 * - When Hub omits, optionally preserve a prior Woo meta value by re-emitting it
 *
 * PR #28: plugin frontend treats enabled as `"yes"`; coercing to `"1"` silently
 * disables the viewer on live www.ccpatio.com Buy Now pages.
 */
export function resolveW3dEnabledMetaValue(input: {
  hubValue?: string | boolean | number | null;
  existingMeta?: Array<{ key: string; value: unknown }>;
}): string | null {
  const normalize = (raw: unknown): string | null => {
    if (raw == null || raw === "") return null;
    if (typeof raw === "boolean") return raw ? "yes" : "no";
    if (typeof raw === "number") {
      if (!Number.isFinite(raw)) return null;
      return raw === 0 ? "no" : "yes";
    }
    if (typeof raw === "string") {
      const t = raw.trim().toLowerCase();
      if (!t) return null;
      if (t === "0" || t === "false" || t === "no" || t === "off") return "no";
      if (t === "1" || t === "true" || t === "yes" || t === "on") return "yes";
      // Preserve unknown non-empty plugin tokens as-is (non-destructive).
      return raw.trim();
    }
    return null;
  };

  const fromHub = normalize(input.hubValue);
  if (fromHub != null) return fromHub;

  const existing = (input.existingMeta ?? []).find(
    (m) => typeof m.key === "string" && m.key === "_w3d_enabled",
  );
  return existing ? normalize(existing.value) : null;
}

/** Live Supabase public cad-models prefix (Hub-hosted finished .obj for W3D viewer). */
export const W3D_SUPABASE_CAD_MODELS_PUBLIC_PREFIX =
  "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/cad-models/";

/**
 * Normalize `_w3d_model_url` for live surgical meta.
 * - Rewrites `ccpatio.com` / `ccpatiodev2.primeview.com` → `www.ccpatio.com`
 * - Allowlists Hub-hosted Supabase `cad-models` public `.obj` URLs (PR #29)
 * - Never emits staging hosts when target is live www
 * - Null/empty → null (omit; never blank-wipe an existing Yardi .obj)
 */
export function resolveW3dModelUrlMetaValue(input: {
  hubValue?: string | null;
  existingMeta?: Array<{ key: string; value: unknown }>;
  /** When true (default), force same-origin https://www.ccpatio.com for ccpatio hosts. */
  normalizeToWww?: boolean;
}): string | null {
  const normalize = (raw: unknown): string | null => {
    if (raw == null) return null;
    const trimmed = String(raw).trim();
    if (!trimmed) return null;
    if (input.normalizeToWww === false) return trimmed;
    try {
      const u = new URL(trimmed);
      const host = u.hostname.toLowerCase();
      if (
        host === "ccpatio.com" ||
        host === "www.ccpatio.com" ||
        host === "ccpatiodev2.primeview.com"
      ) {
        u.protocol = "https:";
        u.hostname = "www.ccpatio.com";
        return u.toString();
      }
      // PR #29: preserve Hub-finished .obj on public Supabase cad-models (CORS-enabled).
      if (host === "nnvxmrwazvxuojgvzxrz.supabase.co") {
        const path = u.pathname || "";
        if (
          path.startsWith("/storage/v1/object/public/cad-models/") &&
          path.toLowerCase().endsWith(".obj")
        ) {
          u.protocol = "https:";
          return u.toString();
        }
        return null;
      }
      // Refuse to push any remaining staging host as-is.
      if (/primeview\.com$/i.test(host)) return null;
      return trimmed;
    } catch {
      return trimmed;
    }
  };

  const fromHub = normalize(input.hubValue);
  if (fromHub != null) return fromHub;

  const existing = (input.existingMeta ?? []).find(
    (m) => typeof m.key === "string" && m.key === "_w3d_model_url",
  );
  return existing ? normalize(existing.value) : null;
}

export function shippingClassFromWeightLb(weightLb: number | null | undefined): "parcel" | "freight-ltl" {
  const w = Number(weightLb ?? 0);
  return Number.isFinite(w) && w >= PARCEL_MAX_LB ? "freight-ltl" : "parcel";
}

export function convertWeightForStore(weightLb: number, units: WooStoreUnits): string {
  if (!Number.isFinite(weightLb)) return "";
  if (units.weightUnit === "kg") return (Math.round(weightLb * LB_TO_KG * 100) / 100).toFixed(2);
  if (units.weightUnit === "oz") return (Math.round(weightLb * 16 * 100) / 100).toFixed(2);
  if (units.weightUnit === "g") return String(Math.round(weightLb * LB_TO_KG * 1000));
  return (Math.round(weightLb * 100) / 100).toFixed(2);
}

export function convertDimensionForStore(inches: number, units: WooStoreUnits): string {
  if (!Number.isFinite(inches)) return "";
  if (units.dimensionUnit === "cm") return (Math.round(inches * IN_TO_CM * 100) / 100).toFixed(2);
  if (units.dimensionUnit === "m") return (Math.round(inches * IN_TO_CM) / 100).toFixed(3);
  if (units.dimensionUnit === "mm") return String(Math.round(inches * IN_TO_CM * 10));
  if (units.dimensionUnit === "yd") return (Math.round((inches / 36) * 1000) / 1000).toFixed(3);
  return (Math.round(inches * 100) / 100).toFixed(2);
}

export function parseWooStoreUnits(settings: unknown): WooStoreUnits {
  const rows = Array.isArray(settings) ? settings : [];
  let weightUnit: WooStoreUnits["weightUnit"] = "lb";
  let dimensionUnit: WooStoreUnits["dimensionUnit"] = "in";
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const rec = row as { id?: string; value?: string };
    if (rec.id === "woocommerce_weight_unit" && typeof rec.value === "string") {
      const v = rec.value.toLowerCase();
      if (v === "kg" || v === "g" || v === "oz" || v === "lbs" || v === "lb") {
        weightUnit = v === "lbs" ? "lb" : (v as WooStoreUnits["weightUnit"]);
      }
    }
    if (rec.id === "woocommerce_dimension_unit" && typeof rec.value === "string") {
      const v = rec.value.toLowerCase();
      if (v === "cm" || v === "m" || v === "mm" || v === "in" || v === "yd") {
        dimensionUnit = v as WooStoreUnits["dimensionUnit"];
      }
    }
  }
  return { weightUnit, dimensionUnit };
}

const PROTECTED_META_PREFIXES = [
  "_brizy",
  "brizy",
  "astra-",
  "_astra",
  "rank_math",
  "_yoast",
  "elementor",
];

export function isProtectedMetaKey(key: string): boolean {
  const lower = key.toLowerCase();
  return PROTECTED_META_PREFIXES.some((p) => lower.startsWith(p) || lower.includes(p));
}

function moneyString(value: string | number | null | undefined): string {
  if (value == null || value === "") return "";
  const n = Number(String(value).replace(/[^0-9.-]+/g, ""));
  if (!Number.isFinite(n)) return "";
  return n.toFixed(2);
}

export class PartnerProductionWriteError extends Error {
  readonly code = "PARTNER_PRODUCTION_WRITE_DENIED";
  readonly targetHost: string | null;

  constructor(targetHost: string | null = null) {
    super(PARTNER_LIVE_PUSH_DENIED_MESSAGE);
    this.name = "PartnerProductionWriteError";
    this.targetHost = targetHost;
  }
}

export type BuildSurgicalWooPayloadOptions = {
  /**
   * When false (default), omit description/short_description so Hub price/variation
   * pushes never clobber PrimeView Brizy page-builder markup or SEO copy.
   * Set true only when creating a brand-new product or an explicit copy push.
   */
  includeCopy?: boolean;
  /**
   * When false (default), omit `categories` so WooCommerce keeps existing
   * website category assignments (featured pages and main catalog pages).
   * Only set true when an operator explicitly overrides categories AND
   * non-empty valid category entries are supplied.
   */
  overrideCategories?: boolean;
  /** Fail-closed guard: partner principals cannot build a Production write payload. */
  actor?: { partner: boolean };
  /** Optional explicit host override for payload-builder target checks. */
  targetHost?: string | null;
};

/**
 * PR #19 / Gate 4: draft pre-existing Woo variations that are NOT in the
 * phase_1 keep set (launch_phase=later orphans, e.g. #30852 42X72 / 56X72).
 * Omitting them from create/update is not enough — they stay purchasable.
 */
export function collectLaterVariationDraftUpdates(input: {
  keepSkus: string[];
  existingVariationIdsBySku?: Record<string, number> | null;
  strippedLaterSkus?: string[] | null;
}): Array<{ id: number; status: "draft"; sku?: string }> {
  const keep = new Set(
    (input.keepSkus ?? [])
      .map((s) => String(s ?? "").trim().toUpperCase())
      .filter(Boolean),
  );
  const stripped = new Set(
    (input.strippedLaterSkus ?? [])
      .map((s) => String(s ?? "").trim().toUpperCase())
      .filter(Boolean),
  );
  const out: Array<{ id: number; status: "draft"; sku?: string }> = [];
  const seen = new Set<number>();
  for (const [sku, id] of Object.entries(input.existingVariationIdsBySku ?? {})) {
    if (typeof id !== "number" || !Number.isFinite(id) || id <= 0) continue;
    if (seen.has(id)) continue;
    const upper = String(sku ?? "").trim().toUpperCase();
    if (!upper) continue;
    if (keep.has(upper)) continue;
    // Draft any orphan not in the push keep-set. Prefer strippedLater when known.
    if (stripped.size === 0 || stripped.has(upper) || !keep.has(upper)) {
      seen.add(id);
      out.push({ id, status: "draft", sku: upper });
    }
  }
  return out;
}

/**
 * Build a surgical parent PUT body + variation batch payload.
 * Never includes protected meta or gallery images unless hero ownership is claimed.
 */
/**
 * Strip size/dimension tokens from variable parent titles (#4 clean family title).
 * Variable parents must show only the clean family name (e.g. "Bravada Sofa",
 * never "Bravada Sofa 72\" x 34\"" or "Bravada Sofa 72x34"); exact sizes live on
 * child variations and the v1.7.3 dynamic selected-size subheader (#5).
 */
export function cleanVariableParentTitle(name: string): string {
  const raw = String(name ?? "").trim();
  if (!raw) return "";
  const isShadeOrCabana = /\b(?:umbrella|canopy|cabana|pergola|pavilion)\b/i.test(raw);
  const stripped = raw
    // Strip WxDxH or WxD pairs (with or without inch marks / spaces),
    // preserving compact model/canopy sizes like `2x2` / `2×2`, `8x8`, `10x10`, `12x12` on Umbrellas & Cabanas
    .replace(
      /\b(\d+(?:\.\d+)?)\s*(")?\s*[xX×]\s*(\d+(?:\.\d+)?)\s*(")?(?:\s*[xX×]\s*(\d+(?:\.\d+)?)\s*(")?)?/g,
      (
        m,
        n1: string,
        u1: string | undefined,
        n2: string,
        u2: string | undefined,
        n3: string | undefined,
        u3: string | undefined,
      ) => {
        const hasQuote = Boolean(u1 || u2 || u3);
        const maxNum = Math.max(Number(n1), Number(n2), n3 ? Number(n3) : 0);
        if (!hasQuote && !n3 && (maxNum < 10 || (isShadeOrCabana && maxNum <= 14))) {
          return m;
        }
        return " ";
      },
    )
    // Strip diameter callouts like `84" Diameter` or `Diameter 84"`
    .replace(/\b(?:\d+(?:\.\d+)?\s*"\s*Diameter|Diameter\s*\d+(?:\.\d+)?\s*")/gi, " ")
    // Strip trailing standalone furniture size like `72"` (preserve `6" Risers`, `SH`, `BH`, `AH`, and model numbers like `360`)
    .replace(/\s+\b(?:1[4-9]|[2-9]\d|1\d{2}|2[0-4]\d)(?:\.\d+)?\s*"(?!\s*(?:Riser|Risers|SH|BH|AH|Seat|Back|Arm)\b)\s*$/i, "")
    .replace(/\(\s*\)/g, " ")
    .replace(/\s*[-–—|]+\s*$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return stripped || raw;
}

/** Host a write would reach: the configured connection, else the cached / env store URL. */
function activeWooTargetHost(): string | null {
  const conn = resolveWooConnection();
  if (conn.configured) return conn.host;
  const configuredUrl =
    getCachedWooCredentialsOverride()?.baseUrl ??
    normalizeWooBaseUrl(process.env.WOOCOMMERCE_URL ?? "");
  return configuredUrl || null;
}

export function buildSurgicalWooPayload(
  parent: HubParentInput,
  units: WooStoreUnits,
  options: BuildSurgicalWooPayloadOptions = {},
): {
  product: Record<string, unknown>;
  variationBatch: { create: Record<string, unknown>[]; update: Record<string, unknown>[]; delete: number[] };
  dryRunPreview: Record<string, unknown>;
} {
  if (options.actor?.partner === true) {
    const targetHost = options.targetHost ?? activeWooTargetHost();
    if (classifyWooTargetEnvironment(targetHost) === "Production") {
      throw new PartnerProductionWriteError(targetHost);
    }
  }

  assertMakeFurniturePriceFloor({
    parentSku: parent.sku,
    parentName: parent.name,
    variations: parent.variations.map((v) => ({
      sku: v.sku,
      regularPrice: v.regularPrice,
    })),
  });

  const includeCopy = options.includeCopy === true;
  // `_wapf_fieldgroup` must be a plain object (not JSON.stringify) so Woo REST
  // stores a native PHP associative array — matching live WAPF runtime schema.
  const meta_data: Array<{ key: string; value: unknown }> = [];
  // Never blank-wipe Yardi `_w3d_enabled` / `_w3d_model_url` — omit when Hub has
  // no deliberate value and Woo has none; re-emit existing Woo value when Hub
  // omits. PR #28: truthy enabled → "yes" (never "1"); model URL → www.ccpatio.com.
  const w3dEnabled = resolveW3dEnabledMetaValue({
    hubValue: parent.w3dEnabled,
    existingMeta: parent.existingMeta,
  });
  if (w3dEnabled != null) {
    meta_data.push({ key: "_w3d_enabled", value: w3dEnabled });
  }
  const w3dModelUrl = resolveW3dModelUrlMetaValue({
    hubValue: parent.w3dModelUrl,
    existingMeta: parent.existingMeta,
  });
  if (w3dModelUrl != null) {
    meta_data.push({ key: "_w3d_model_url", value: w3dModelUrl });
  }
  if (parent.surfaceProfile) {
    const filteredSwatches = filterSwatchesBySurfaceProfile(parent.surfaceProfile, {
      fabricJson: parent.fabricSwatchesJson ?? "[]",
      powderJson: parent.powderSwatchesJson ?? "[]",
      dektonJson: parent.dektonSwatchesJson ?? "[]",
    });
    // Sanitize to Hub 32 names; only fill the full roster when tabletop would otherwise be empty.
    let dektonJson = sanitizeDektonSwatchesJsonToHub32(filteredSwatches.dektonSwatchesJson);
    if (surfaceProfileRequiresDekton(parent.surfaceProfile) && dektonJson === "[]") {
      dektonJson = buildHub32DektonSwatchesJson();
    }
    const fabricJson = enrichFabricSwatchesWithFamily(filteredSwatches.fabricSwatchesJson);
    const powderJson = sanitizePowderSwatchesJsonToHubCanonical(
      filteredSwatches.powderSwatchesJson,
    );
    meta_data.push({ key: "_ccpatio_surface_profile", value: parent.surfaceProfile });
    meta_data.push({
      key: "_ccpatio_dekton_required",
      value: dektonRequiredMetaValue(parent.surfaceProfile),
    });
    meta_data.push({ key: "acf_fabric_swatches_json", value: fabricJson });
    meta_data.push({ key: "acf_powder_swatches_json", value: powderJson });
    meta_data.push({ key: "acf_dekton_swatches_json", value: dektonJson });
  } else {
    if (parent.fabricSwatchesJson) {
      meta_data.push({
        key: "acf_fabric_swatches_json",
        value: enrichFabricSwatchesWithFamily(parent.fabricSwatchesJson),
      });
    }
    if (parent.powderSwatchesJson) {
      meta_data.push({
        key: "acf_powder_swatches_json",
        value: sanitizePowderSwatchesJsonToHubCanonical(parent.powderSwatchesJson),
      });
    }
    if (parent.dektonSwatchesJson) {
      meta_data.push({
        key: "acf_dekton_swatches_json",
        value: sanitizeDektonSwatchesJsonToHub32(parent.dektonSwatchesJson),
      });
    }
  }
  // Phase A4: unified section labels + coastal aluminum note.
  {
    const labelMeta = buildFinishLabelSectionMeta(
      parent.websiteFamilyKey?.trim() || parent.name,
    );
    meta_data.push({
      key: "_ccpatio_upholstery_label",
      value: labelMeta._ccpatio_upholstery_label,
    });
    meta_data.push({
      key: "_ccpatio_pillow_label",
      value: labelMeta._ccpatio_pillow_label,
    });
    meta_data.push({
      key: "_ccpatio_frame_section_label",
      value: labelMeta._ccpatio_frame_section_label,
    });
    meta_data.push({
      key: "_ccpatio_coastal_frame_note",
      value: labelMeta._ccpatio_coastal_frame_note,
    });
    meta_data.push({
      key: "_ccpatio_coastal_frame_note_text",
      value: labelMeta._ccpatio_coastal_frame_note_text,
    });
  }
  // Always stamp the commerce mode so a stale/missing Woo value can never flip a
  // live purchasable product to showroom. Honor an explicit Hub mode when present.
  meta_data.push({
    key: "_ccpatio_commerce_mode",
    value: parent.commerceMode === "showroom_inquiry" ? "showroom_inquiry" : "ecommerce",
  });
  // Phase 7: Build & Ship lead time for the storefront PDP badge (plugin v1.8.23).
  if (parent.leadTimeMeta) {
    meta_data.push({ key: "_ccpatio_lead_time_label", value: parent.leadTimeMeta._ccpatio_lead_time_label });
    meta_data.push({ key: "_ccpatio_min_handling_days", value: parent.leadTimeMeta._ccpatio_min_handling_days });
    meta_data.push({ key: "_ccpatio_max_handling_days", value: parent.leadTimeMeta._ccpatio_max_handling_days });
    meta_data.push({ key: "_ccpatio_origin_kind", value: parent.leadTimeMeta._ccpatio_origin_kind });
  }
  // A string (including "" / "[]") is Hub-owned: empty assigned_addons stamps a
  // CLEAR ("[]") and never re-injects the canonical ADD-PRO-COV matrix. Only
  // null/undefined (Hub has no opinion) omits the key.
  // PR #22: always strip ADDON-HEADREST-FABRIC — it renders as WAPF swatches, never a bottom checkbox.
  if (typeof parent.storefrontAddonsJson === "string") {
    const addonsJsonOutbound = filterHeadrestFabricFromAddonsJson(
      parent.storefrontAddonsJson.trim() || "[]",
    );
    meta_data.push({
      key: "_ccpatio_addons_json",
      value: addonsJsonOutbound,
    });
    // Phase A2: Hub JSON is exclusive SSOT — stamp so WP suppresses legacy ACF/APF checkboxes.
    meta_data.push({ key: "_ccpatio_addons_exclusive", value: "1" });
  }
  // PR #20 zero-WP copy controls — only write when Hub override is non-blank.
  const disclaimerHtml =
    typeof parent.storefrontDisclaimerHtml === "string"
      ? parent.storefrontDisclaimerHtml.trim()
      : "";
  if (disclaimerHtml) {
    meta_data.push({
      key: "_ccpatio_disclaimer_html",
      value: disclaimerHtml,
    });
  }
  const installPdf =
    typeof parent.storefrontInstallPdfUrl === "string"
      ? parent.storefrontInstallPdfUrl.trim()
      : "";
  if (installPdf) {
    meta_data.push({
      key: "_ccpatio_install_pdf_url",
      value: installPdf,
    });
  }
  const faqsJson =
    typeof parent.storefrontFaqsJson === "string"
      ? parent.storefrontFaqsJson.trim()
      : "";
  if (faqsJson && faqsJson !== "[]") {
    meta_data.push({ key: "_ccpatio_faqs_json", value: faqsJson });
  }

  // PR #20/#21/#22: surgically sanitize existing `_wapf_fieldgroup` (keep finish swatches,
  // strip coastal copy, prune duplicate WAPF add-ons, inject Headrest Fabric).
  // PR #21: pass plain JS object — never JSON.stringify — so Woo stores PHP array.
  // PR #22: include existing meta_data.id so wc/v3 overwrites in place (not append).
  const existingWapf = (parent.existingMeta ?? []).find(
    (m) => m.key === "_wapf_fieldgroup",
  );
  if (existingWapf) {
    const normalized = normalizeWapfGroupPayload(existingWapf.value);
    if (normalized) {
      const hubManagesAddons = typeof parent.storefrontAddonsJson === "string";
      const injectHeadrest =
        isChaiseFamilyForHeadrest({
          globalSku: parent.sku,
          productName: parent.name,
        }) ||
        (hubManagesAddons &&
          /HEADREST|ADDON-HEADREST/i.test(parent.storefrontAddonsJson ?? ""));
      const sanitized = sanitizeWapfFieldGroup(normalized, {
        hubManagesAddonsJson: hubManagesAddons,
        injectHeadrestFabric: injectHeadrest,
      });
      if (sanitized.changed || hubManagesAddons) {
        const wapfValue = sanitized.group;
        if (
          typeof wapfValue !== "object" ||
          wapfValue === null ||
          Array.isArray(wapfValue)
        ) {
          throw new Error(
            "_wapf_fieldgroup outbound meta value must be a plain object",
          );
        }
        const existingMetaId =
          typeof existingWapf.id === "number" &&
          Number.isFinite(existingWapf.id) &&
          existingWapf.id > 0
            ? existingWapf.id
            : null;
        meta_data.push({
          ...(existingMetaId != null ? { id: existingMetaId } : {}),
          key: "_wapf_fieldgroup",
          value: wapfValue,
        });
      }
    }
  }
  if (
    parent.storefrontLayout === "stacked" ||
    parent.storefrontLayout === "guided" ||
    parent.storefrontLayout === "showroom"
  ) {
    meta_data.push({
      key: "_ccpatio_storefront_layout",
      value: parent.storefrontLayout,
    });
  }
  // Native .glb/.usdz — meta_data ONLY, never images[]. Omit when null/empty
  // so PrimeView-wired WP 3D assets are never wiped by empty Hub fields.
  const parentGlb = nonEmptyUrl(parent.model3dGlbUrl);
  const parentUsdz = nonEmptyUrl(parent.model3dUsdzUrl);
  if (parentGlb) {
    meta_data.push({ key: "acf_3d_model_glb_url", value: parentGlb });
    meta_data.push({ key: "_ccpatio_glb_url", value: parentGlb });
  }
  if (parentUsdz) {
    meta_data.push({ key: "acf_3d_model_usdz_url", value: parentUsdz });
    meta_data.push({ key: "_ccpatio_usdz_url", value: parentUsdz });
  }
  // Under-title product subtitle / size line (Elementor `.price__changing-text`).
  // Always emit when Hub provides a string (including "") so clears sync Hub → Woo.
  if (typeof parent.subheaderText === "string") {
    meta_data.push({
      key: "_ccpatio_subheader_text",
      value: parent.subheaderText.trim(),
    });
  }
  // P0-4: Transmit Materials & Care, Warranty & SEO metadata whenever non-empty.
  const materialsCare =
    typeof parent.constructionDetails === "string"
      ? parent.constructionDetails.trim()
      : "";
  if (materialsCare) {
    meta_data.push({ key: "_ccpatio_materials_care", value: materialsCare });
  }
  const warrantySummary =
    typeof parent.warrantySummary === "string"
      ? parent.warrantySummary.trim()
      : "";
  if (warrantySummary) {
    meta_data.push({ key: "_ccpatio_warranty", value: warrantySummary });
  }
  const seoTitle =
    typeof parent.seoTitle === "string" ? parent.seoTitle.trim() : "";
  if (seoTitle) {
    meta_data.push({ key: "_yoast_wpseo_title", value: seoTitle });
    meta_data.push({ key: "rank_math_title", value: seoTitle });
    meta_data.push({ key: "_ccpatio_seo_title", value: seoTitle });
  }
  const seoDesc =
    typeof parent.seoDescription === "string"
      ? parent.seoDescription.trim()
      : "";
  if (seoDesc) {
    meta_data.push({ key: "_yoast_wpseo_metadesc", value: seoDesc });
    meta_data.push({ key: "rank_math_description", value: seoDesc });
    meta_data.push({ key: "_ccpatio_seo_description", value: seoDesc });
  }

  for (const key of ACF_ADDON_PRICE_KEYS) {
    const raw = parent.addonPrices?.[key];
    if (raw == null || raw === "") continue;
    meta_data.push({ key, value: moneyString(raw) });
  }

  // Preserve non-owned meta by omission — we never send protected keys.
  for (const existing of parent.existingMeta ?? []) {
    if (typeof existing.key !== "string") continue;
    if (isProtectedMetaKey(existing.key)) continue;
  }

  const bindGlobal = (name: string): Record<string, unknown> => {
    const id = parent.globalAttributeIds?.[name];
    return id != null && Number.isFinite(id) && id > 0 ? { id } : {};
  };

  const isSimple = parent.productType === "simple";

  const sizeOptions = [
    ...new Set(
      parent.variations
        .map((v) => v.sizeLabel?.trim())
        .filter((v): v is string => Boolean(v)),
    ),
  ];
  const facings = [
    ...new Set(
      parent.variations
        .map((v) => v.facing)
        .filter((v): v is NonNullable<HubVariationInput["facing"]> => Boolean(v)),
    ),
  ];
  const configOptions = [
    ...new Set(
      parent.variations
        .map((v) => v.configLabel?.trim())
        .filter((v): v is string => Boolean(v)),
    ),
  ];
  // Suppress Configuration on size-only families and suppress singleton dropdowns.
  const axes = resolveFeedVariationAxes({
    axisMode: isSimple
      ? "simple"
      : sizeOptions.length >= 2 && configOptions.length >= 2
        ? "two_axis"
        : sizeOptions.length >= 2
          ? "size_only"
          : configOptions.length >= 2
            ? "config_only"
            : "none",
    sizeOptions,
    configurationOptions: configOptions,
    facingOptions:
      facings.length > 0
        ? facings
        : parent.optionBadges?.lrFacing
          ? ["Left-Side Facing", "Right-Side Facing"]
          : [],
  });
  const attributes: Array<Record<string, unknown>> = [];
  // Emit variation axes only when count >= 2. Omitting singleton Select Size from the
  // parent attributes array is how Hub surgical sync deletes leftover 1-option dropdowns.
  if (!isSimple && axes.emitSizeAttribute && axes.selectSizeOptions.length > 0) {
    attributes.push({
      ...bindGlobal("Select Size"),
      name: "Select Size",
      visible: true,
      variation: true,
      options: axes.selectSizeOptions,
    });
  }
  if (!isSimple && axes.emitFacingAttribute && axes.selectFacingOptions.length > 0) {
    attributes.push({
      ...bindGlobal("Select Facing"),
      name: "Select Facing",
      visible: true,
      variation: true,
      options: axes.selectFacingOptions,
    });
  }
  if (
    !isSimple &&
    axes.emitConfigurationAttribute &&
    axes.selectConfigurationOptions.length > 0
  ) {
    attributes.push({
      ...bindGlobal("Select Configuration"),
      name: "Select Configuration",
      visible: true,
      variation: true,
      options: axes.selectConfigurationOptions,
    });
  }

  // 7 Build-Dim Additional Information attrs (visible, non-variation).
  const info = parent.additionalInformation ?? {};
  for (const name of WOO_BUILD_DIM_ATTRIBUTE_NAMES) {
    const raw = info[name];
    if (raw == null || raw === "") continue;
    attributes.push({
      ...bindGlobal(name),
      name,
      visible: true,
      variation: false,
      options: [String(raw)],
    });
  }

  // Multi-Piece Sectional / Set enrichment (preserves Use Website categories default).
  const activeSectional =
    parent.sectionalBundle?.isMultiPieceSet &&
    parent.sectionalBundle.components.length >= 2
      ? parent.sectionalBundle
      : null;
  let sectionalEffectivePrice: number | null = null;
  let sectionalDescriptionHtml: string | null = null;

  if (activeSectional) {
    const infoMap = new Map<string, SectionalComponentCatalogInfo>();
    for (const c of parent.sectionalComponentsInfo ?? []) {
      if (c?.sku) infoMap.set(c.sku.trim().toUpperCase(), c);
    }
    const summary = summarizeSectionalDimensions(activeSectional, infoMap);
    const seedPriceNum =
      parent.variations[0]?.regularPrice != null
        ? Number(parent.variations[0].regularPrice)
        : null;
    const priceCalc = calculateSectionalSetPrice(
      activeSectional,
      infoMap,
      Number.isFinite(seedPriceNum) ? seedPriceNum : null,
    );
    sectionalEffectivePrice = priceCalc.effectiveMsrp;
    sectionalDescriptionHtml = appendIncludedPiecesToDescription(
      parent.description,
      activeSectional,
      infoMap,
    );
    meta_data.push({
      key: "_ccpatio_sectional_bundle_json",
      value: JSON.stringify(activeSectional),
    });
    meta_data.push({
      key: "_ccpatio_included_pieces_html",
      value: summary.includedPiecesHtml,
    });
    attributes.push({
      ...bindGlobal("Included Pieces"),
      name: "Included Pieces",
      visible: true,
      variation: false,
      options: summary.pieceLines,
    });
  }

  const effectiveStatus: "publish" | "draft" =
    parent.suppressStandaloneBecauseSetOnly === true ? "draft" : parent.status;
  if (parent.suppressStandaloneBecauseSetOnly === true) {
    meta_data.push({ key: "_ccpatio_set_only_hidden", value: "1" });
  }

  const product: Record<string, unknown> = {
    name: isSimple ? parent.name : cleanVariableParentTitle(parent.name),
    sku: parent.sku,
    status: effectiveStatus,
    type: isSimple ? "simple" : "variable",
    attributes,
    meta_data,
  };
  // Protect existing WooCommerce category assignments (featured pages & main catalog pages):
  // omit `categories` by default (Use Website / no explicit override), and never emit an
  // empty `categories: []` array that would wipe existing website categories.
  const explicitCategories =
    options.overrideCategories === true && Array.isArray(parent.categories)
      ? parent.categories
          .map((cat) => {
            if (typeof cat?.id === "number" && Number.isFinite(cat.id) && cat.id > 0) {
              return { id: Math.floor(cat.id) };
            }
            if (typeof cat?.name === "string" && cat.name.trim().length > 0) {
              return { name: cat.name.trim() };
            }
            return null;
          })
          .filter((cat): cat is { id: number } | { name: string } => cat !== null)
      : [];
  if (explicitCategories.length > 0) {
    product.categories = explicitCategories;
  }
  if (includeCopy) {
    product.short_description = parent.shortDescription ?? "";
    product.description = sectionalDescriptionHtml ?? parent.description ?? "";
  } else if (sectionalDescriptionHtml) {
    product.description = sectionalDescriptionHtml;
  }
  if (parent.slug) product.slug = parent.slug;

  // Gallery preservation: never put .glb / .usdz into images[], and NEVER clobber
  // a multi-image WordPress gallery when Hub only holds a single thumbnail!
  const candidateImages: string[] = [];
  for (const rawImg of [parent.heroImageUrl, ...(parent.galleryImageUrls ?? [])]) {
    const cleanImg = nonEmptyUrl(rawImg);
    if (cleanImg && !/\.(glb|gltf|usdz)(\?|$)/i.test(cleanImg) && !candidateImages.includes(cleanImg)) {
      candidateImages.push(cleanImg);
    }
  }
  const plannedImages = planWooParentImages({
    candidateImages,
    existingImages: parent.existingImages,
    preserveExistingImages: parent.preserveExistingImages === true,
    galleryCurated: parent.galleryCurated === true,
  });
  if (plannedImages) {
    product.images = plannedImages;
  }
  // Otherwise omit `images` entirely so Woo keeps Brizy/PrimeView multi-image gallery.

  const create: Record<string, unknown>[] = [];
  const update: Record<string, unknown>[] = [];

  if (isSimple) {
    // True Simple product owns the anchor SKU — fold first variation onto parent.
    const seed = parent.variations[0];
    if (seed) {
      // Non-destructive: omit blank regular_price so "" never wipes the Woo price.
      const simpleRegular = moneyString(sectionalEffectivePrice ?? seed.regularPrice);
      if (simpleRegular) product.regular_price = simpleRegular;
      // Non-destructive: omit sale_price when Hub has none so Woo sales survive.
      const simpleSale = buildNonDestructiveSalePrice(seed.salePrice);
      if (simpleSale != null) product.sale_price = simpleSale;
      if (seed.weightLb != null) {
        const simpleWeight = convertWeightForStore(seed.weightLb, units);
        if (simpleWeight) product.weight = simpleWeight;
      }
      // Non-destructive: omit blank axes so empty Hub dims never wipe Woo dims.
      const simpleDims = buildNonDestructiveWooDimensions({
        lengthIn: seed.lengthIn,
        widthIn: seed.widthIn,
        heightIn: seed.heightIn,
        units,
      });
      if (simpleDims) product.dimensions = simpleDims;
      product.shipping_class = shippingClassFromWeightLb(seed.weightLb);
    }
  } else {
    for (const variation of parent.variations) {
      const weight =
        variation.weightLb != null ? convertWeightForStore(variation.weightLb, units) : "";
      const dims = buildNonDestructiveWooDimensions({
        lengthIn: variation.lengthIn,
        widthIn: variation.widthIn,
        heightIn: variation.heightIn,
        units,
      });
      // Gate variation attrs by the same count>=2 axis emit flags so singleton
      // Select Size is cleared on children, not just omitted from the parent.
      // Always emit a non-empty Size option when the size axis is active so Woo
      // never materializes orphan attributes:[] variations under a Size parent.
      const attrs: Array<Record<string, unknown>> = [];
      if (axes.emitSizeAttribute) {
        const sizeOption =
          variation.sizeLabel?.trim() ||
          axes.selectSizeOptions.find((o) => o.trim().length > 0) ||
          variation.sku;
        if (sizeOption) {
          attrs.push({
            ...bindGlobal("Select Size"),
            name: "Select Size",
            option: sizeOption,
          });
        }
      }
      if (axes.emitFacingAttribute && variation.facing) {
        attrs.push({
          ...bindGlobal("Select Facing"),
          name: "Select Facing",
          option: variation.facing,
        });
      }
      if (axes.emitConfigurationAttribute && variation.configLabel) {
        attrs.push({
          ...bindGlobal("Select Configuration"),
          name: "Select Configuration",
          option: variation.configLabel,
        });
      }

      const varMeta: Array<{ key: string; value: string }> = [
        ...(variation.katanaSku
          ? [{ key: "_ccpatio_katana_sku", value: variation.katanaSku }]
          : []),
        ...(variation.makeOrResale
          ? [{ key: "_ccpatio_origin", value: variation.makeOrResale }]
          : []),
      ];
      const glb = resolveInherited3dUrl(variation.model3dGlbUrl, parent.model3dGlbUrl);
      const usdz = resolveInherited3dUrl(variation.model3dUsdzUrl, parent.model3dUsdzUrl);
      if (glb) {
        varMeta.push({ key: "acf_3d_model_glb_url", value: glb });
        varMeta.push({ key: "_ccpatio_glb_url", value: glb });
      }
      if (usdz) {
        varMeta.push({ key: "acf_3d_model_usdz_url", value: usdz });
        varMeta.push({ key: "_ccpatio_usdz_url", value: usdz });
      }

      const body: Record<string, unknown> = {
        sku: variation.sku,
        shipping_class: shippingClassFromWeightLb(variation.weightLb),
        attributes: attrs,
        meta_data: varMeta,
      };
      // Non-destructive: omit blank regular_price / weight so "" never wipes Woo values.
      const varRegular = moneyString(variation.regularPrice);
      if (varRegular) body.regular_price = varRegular;
      if (weight) body.weight = weight;
      const varSale = buildNonDestructiveSalePrice(variation.salePrice);
      if (varSale != null) body.sale_price = varSale;
      // Omit dimensions entirely when Hub has no dims — blank "" axes wipe Woo.
      if (dims) body.dimensions = dims;
      const existingVarId =
        variation.wooVariationId ??
        parent.existingVariationIdsBySku?.[variation.sku.trim().toUpperCase()] ??
        parent.existingVariationIdsBySku?.[variation.sku] ??
        null;
      if (typeof existingVarId === "number" && Number.isFinite(existingVarId) && existingVarId > 0) {
        update.push({ id: existingVarId, ...body });
      } else {
        create.push(body);
      }
    }
  }

  const dryRunPreview = {
    productId: parent.wooProductId ?? null,
    product,
    variationBatch: { create, update, delete: [] as number[] },
    units,
    protectedMetaOmitted: (parent.existingMeta ?? [])
      .filter((m) => typeof m.key === "string" && isProtectedMetaKey(m.key))
      .map((m) => m.key),
    imagesOmitted: plannedImages === null,
    categoriesOmitted: !("categories" in product),
  };

  return {
    product,
    variationBatch: { create, update, delete: [] },
    dryRunPreview,
  };
}

export const WOO_WAF_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 CCPatioHub/1.4";

export const WOO_WAF_403_GUIDANCE =
  "PrimeView WAF blocked inbound Vercel IP (HTTP 403) — whitelist Hub or run WP Admin → WooCommerce → CC Patio Hub Sync → Pull & Sync (outbound from WordPress bypasses inbound WAF)";

/** Default per-URL timeout for gallery/featured image reachability probes. */
export const WOO_IMAGE_PREFLIGHT_TIMEOUT_MS = 3000;

export type WooImagePreflightResult = {
  okUrls: string[];
  warnings: string[];
  strippedUrls: string[];
};

/**
 * HEAD (with Range GET fallback) probe for a remote image URL.
 * Returns true when the URL looks reachable (2xx/3xx). 4xx → unreachable.
 * Network/timeouts are treated as soft-pass so transient CDN blips never wipe a gallery.
 */
export async function probeRemoteImageUrl(
  url: string,
  options?: { timeoutMs?: number; fetchImpl?: typeof fetch },
): Promise<{ ok: boolean; status: number | null; via: "head" | "get" | "error"; detail?: string }> {
  const timeoutMs = options?.timeoutMs ?? WOO_IMAGE_PREFLIGHT_TIMEOUT_MS;
  const fetchImpl = options?.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headRes = await fetchImpl(url, {
      method: "HEAD",
      redirect: "follow",
      signal: controller.signal,
      headers: { "User-Agent": WOO_WAF_USER_AGENT },
    });
    if (headRes.status >= 200 && headRes.status < 400) {
      return { ok: true, status: headRes.status, via: "head" };
    }
    // Some CDNs reject HEAD — fall through to Range GET.
    if (headRes.status === 405 || headRes.status === 501 || headRes.status === 403) {
      // continue to GET below
    } else if (headRes.status >= 400 && headRes.status < 500) {
      return { ok: false, status: headRes.status, via: "head", detail: `HEAD ${headRes.status}` };
    } else if (headRes.status >= 500) {
      // Soft-pass server errors — do not strip on 5xx alone.
      return { ok: true, status: headRes.status, via: "head", detail: `soft-pass HEAD ${headRes.status}` };
    }
  } catch (err) {
    // Fall through to GET on HEAD abort/network failure.
    void err;
  } finally {
    clearTimeout(timer);
  }

  const controller2 = new AbortController();
  const timer2 = setTimeout(() => controller2.abort(), timeoutMs);
  try {
    const getRes = await fetchImpl(url, {
      method: "GET",
      redirect: "follow",
      signal: controller2.signal,
      headers: {
        "User-Agent": WOO_WAF_USER_AGENT,
        Range: "bytes=0-0",
      },
    });
    if (getRes.status >= 200 && getRes.status < 400) {
      return { ok: true, status: getRes.status, via: "get" };
    }
    if (getRes.status >= 400 && getRes.status < 500) {
      return { ok: false, status: getRes.status, via: "get", detail: `GET ${getRes.status}` };
    }
    return { ok: true, status: getRes.status, via: "get", detail: `soft-pass GET ${getRes.status}` };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    // Soft-pass timeouts/network so a flaky CDN never blanks a gallery mid-sync.
    return { ok: true, status: null, via: "error", detail: `soft-pass ${detail}` };
  } finally {
    clearTimeout(timer2);
  }
}

/**
 * Strip dead (4xx) gallery/featured image URLs before Woo REST PUT/POST.
 * Non-fatal: unreachable URLs become warnings; sync continues with remaining images.
 */
export async function preflightWooImageUrls(
  urls: Array<string | null | undefined>,
  options?: { timeoutMs?: number; fetchImpl?: typeof fetch },
): Promise<WooImagePreflightResult> {
  const okUrls: string[] = [];
  const warnings: string[] = [];
  const strippedUrls: string[] = [];
  const seen = new Set<string>();
  for (const raw of urls) {
    const clean = nonEmptyUrl(raw);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    if (/\.(glb|gltf|usdz)(\?|$)/i.test(clean)) continue;
    const probe = await probeRemoteImageUrl(clean, options);
    if (probe.ok) {
      okUrls.push(clean);
    } else {
      strippedUrls.push(clean);
      warnings.push(
        `Skipped unreachable gallery image (${probe.detail ?? `HTTP ${probe.status}`}): ${clean}`,
      );
    }
  }
  return { okUrls, warnings, strippedUrls };
}

export function redactWooSecrets(
  text: string,
  consumerKey?: string,
  consumerSecret?: string,
): string {
  let out = String(text ?? "")
    .replace(/([?&]consumer_key=)[^&\s"']+/gi, "$1[REDACTED]")
    .replace(/([?&]consumer_secret=)[^&\s"']+/gi, "$1[REDACTED]");
  if (consumerKey) out = out.split(consumerKey).join("[REDACTED_KEY]");
  if (consumerSecret) out = out.split(consumerSecret).join("[REDACTED_SECRET]");
  return out;
}

function appendWooQueryAuth(
  rawUrl: string,
  consumerKey: string,
  consumerSecret: string,
): string {
  const sep = rawUrl.includes("?") ? "&" : "?";
  return `${rawUrl}${sep}consumer_key=${encodeURIComponent(consumerKey)}&consumer_secret=${encodeURIComponent(consumerSecret)}`;
}

export function resolveWooConnection():
  | {
      configured: true;
      host: string;
      baseUrl: string;
      authHeader: string;
      consumerKey: string;
      consumerSecret: string;
      source: "portal_saved" | "env_default";
    }
  | { configured: false; host: null; reason: string } {
  const dbOverride = getCachedWooCredentialsOverride();
  const source: "portal_saved" | "env_default" = dbOverride ? "portal_saved" : "env_default";
  const baseUrl = dbOverride
    ? dbOverride.baseUrl
    : normalizeWooBaseUrl(process.env.WOOCOMMERCE_URL ?? "");
  const key = dbOverride
    ? dbOverride.consumerKey
    : (process.env.WOOCOMMERCE_CONSUMER_KEY?.trim() ?? "");
  const secret = dbOverride
    ? dbOverride.consumerSecret
    : (process.env.WOOCOMMERCE_CONSUMER_SECRET?.trim() ?? "");
  if (!baseUrl || !key || !secret) {
    return {
      configured: false,
      host: null,
      reason: "REST Keys Pending — CSV & Preview Ready",
    };
  }
  let host = baseUrl;
  try {
    host = new URL(baseUrl).host;
  } catch {
    // keep raw
  }
  const token = Buffer.from(`${key}:${secret}`).toString("base64");
  return {
    configured: true,
    host,
    baseUrl,
    authHeader: `Basic ${token}`,
    consumerKey: key,
    consumerSecret: secret,
    source,
  };
}

export async function wooV3Fetch<T = unknown>(
  pathname: string,
  options: { method?: string; body?: unknown } = {},
): Promise<{ data: T; status: number }> {
  // Phase 0a chokepoint A: catalog product PUT/POST/DELETE never leaves the process in
  // Practice mode, whichever caller reached it. Reads (GET) always pass.
  guardWooCatalogHttpWrite(pathname, options.method);
  await hydrateWooConnectionFromDb();
  const conn = resolveWooConnection();
  if (!conn.configured) {
    throw new WooCommerceApiError(conn.reason, 0);
  }
  const url = `${conn.baseUrl}/wp-json/wc/v3${pathname}`;
  // Phase 1 F6: 20s GET / 45s write, matching `wooFetch`. Order reads stay on woo-rest-client.
  const timeoutMs = wooFetchTimeoutMs(options.method);
  const runRequest = (targetUrl: string, useBasicHeader: boolean) =>
    fetch(targetUrl, {
      method: options.method ?? "GET",
      headers: {
        ...(useBasicHeader ? { Authorization: conn.authHeader } : {}),
        Accept: "application/json",
        "User-Agent": WOO_WAF_USER_AGENT,
        ...(options.body ? { "Content-Type": "application/json" } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });

  let response: Response;
  try {
    response = await runRequest(url, true);
    if (
      (response.status === 401 || response.status === 403) &&
      conn.baseUrl.toLowerCase().startsWith("https://")
    ) {
      response = await runRequest(
        appendWooQueryAuth(url, conn.consumerKey, conn.consumerSecret),
        false,
      );
    }
  } catch (error: unknown) {
    const name = error instanceof Error ? error.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      throw new WooCommerceApiError(
        `WooCommerce did not answer within ${Math.round(timeoutMs / 1000)}s (${(options.method ?? "GET").toUpperCase()} ${pathname.split("?")[0]}).`,
        504,
      );
    }
    throw error;
  }

  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      parsed = { message: text };
    }
  }
  if (!response.ok) {
    const rawMsg =
      parsed &&
      typeof parsed === "object" &&
      typeof (parsed as { message?: unknown }).message === "string"
        ? (parsed as { message: string }).message
        : `WooCommerce HTTP ${response.status}`;
    const safeMsg = redactWooSecrets(rawMsg, conn.consumerKey, conn.consumerSecret);
    const apiError = new WooCommerceApiError(
      response.status === 403 ? `${safeMsg} — ${WOO_WAF_403_GUIDANCE}` : safeMsg,
      response.status,
    );
    // Phase 0b: keep Woo's machine code (e.g. woocommerce_product_invalid_image_id) for self-heal.
    const wooCode =
      parsed && typeof parsed === "object" && typeof (parsed as { code?: unknown }).code === "string"
        ? (parsed as { code: string }).code
        : null;
    if (wooCode) Object.assign(apiError, { code: wooCode });
    throw apiError;
  }
  return { data: parsed as T, status: response.status };
}

/** Fetch Woo global product attributes keyed by display name (for REST id binding). */
export async function fetchWooGlobalAttributeIds(
  fetchFn: typeof wooV3Fetch = wooV3Fetch,
): Promise<Record<string, number>> {
  try {
    const { data } = await fetchFn<Array<{ id?: number; name?: string; slug?: string }>>(
      "/products/attributes?per_page=100",
    );
    const out: Record<string, number> = {};
    if (!Array.isArray(data)) return out;
    for (const row of data) {
      if (typeof row?.id !== "number" || row.id <= 0) continue;
      if (typeof row.name === "string" && row.name.trim()) {
        const cleanName = row.name.trim();
        out[cleanName] = row.id;
        if (/^size$/i.test(cleanName) && !out["Select Size"]) {
          out["Select Size"] = row.id;
        }
        if (/^facing$/i.test(cleanName) && !out["Select Facing"]) {
          out["Select Facing"] = row.id;
        }
        if (/^(?:select\s+)?configuration$/i.test(cleanName) && !out["Select Configuration"]) {
          out["Select Configuration"] = row.id;
        }
      }
      if (typeof row.slug === "string" && row.slug.trim()) {
        const slug = row.slug.replace(/^pa_/, "").toLowerCase();
        for (const name of [...WOO_VARIATION_ATTRIBUTE_NAMES, ...WOO_BUILD_DIM_ATTRIBUTE_NAMES]) {
          if (wooAttributeSlug(name) === slug) out[name] = row.id;
        }
        if (slug === "select-size") out["Select Size"] = row.id;
        else if (slug === "size" && !out["Select Size"]) out["Select Size"] = row.id;
        if (slug === "select-facing") out["Select Facing"] = row.id;
        else if (slug === "facing" && !out["Select Facing"]) out["Select Facing"] = row.id;
        if (slug === "select-configuration") out["Select Configuration"] = row.id;
        else if (slug === "configuration" && !out["Select Configuration"]) {
          out["Select Configuration"] = row.id;
        }
      }
    }
    return out;
  } catch {
    return {};
  }
}

export type WooVariationBatchError = {
  sku: string;
  code: string;
  message: string;
};

export function collectWooVariationBatchErrors(batchData: unknown): WooVariationBatchError[] {
  if (!batchData || typeof batchData !== "object") return [];
  const rec = batchData as {
    create?: Array<{ sku?: unknown; id?: unknown; error?: { code?: unknown; message?: unknown } }>;
    update?: Array<{ sku?: unknown; id?: unknown; error?: { code?: unknown; message?: unknown } }>;
  };
  const errors: WooVariationBatchError[] = [];
  for (const list of [rec.create, rec.update]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (item && typeof item === "object" && item.error) {
        errors.push({
          sku: typeof item.sku === "string" ? item.sku : String(item.id ?? "unknown"),
          code: typeof item.error.code === "string" ? item.error.code : "variation_batch_error",
          message:
            typeof item.error.message === "string"
              ? item.error.message
              : "WooCommerce variation batch item failed",
        });
      }
    }
  }
  return errors;
}

export function assertNoWooVariationBatchErrors(batchData: unknown): void {
  const errors = collectWooVariationBatchErrors(batchData);
  if (errors.length > 0) {
    const summary = errors
      .map((e) => `${e.sku} [${e.code}]: ${e.message}`)
      .join("; ");
    throw new WooCommerceApiError(`WooCommerce variation batch failed: ${summary}`, 400);
  }
}

/**
 * PR #22 — after PUT, confirm `_wapf_fieldgroup` persisted the sanitized object
 * (pruned legacy addon checkboxes + optional Headrest Fabric fields).
 */
export function assertWapfFieldgroupPutPersisted(input: {
  productId: number;
  outboundMeta: Array<{ id?: number; key?: string; value?: unknown }>;
  responseMeta?: Array<{ id?: number; key?: string; value?: unknown }> | null;
}): void {
  const outbound = input.outboundMeta.find((m) => m.key === "_wapf_fieldgroup");
  if (!outbound) return;
  const outboundGroup = normalizeWapfGroupPayload(outbound.value);
  if (!outboundGroup) {
    throw new WooCommerceApiError(
      `Woo #${input.productId}: outbound _wapf_fieldgroup was not a valid fieldgroup object`,
      500,
    );
  }
  const responseEntry = (input.responseMeta ?? []).find(
    (m) => m.key === "_wapf_fieldgroup",
  );
  if (!responseEntry) {
    throw new WooCommerceApiError(
      `Woo #${input.productId}: PUT response missing _wapf_fieldgroup after sanitize`,
      500,
    );
  }
  const responseGroup = normalizeWapfGroupPayload(responseEntry.value);
  if (!responseGroup) {
    throw new WooCommerceApiError(
      `Woo #${input.productId}: PUT response _wapf_fieldgroup did not parse as object`,
      500,
    );
  }
  const outFields = outboundGroup.fields ?? [];
  const resFields = responseGroup.fields ?? [];
  const outIds = new Set(
    outFields.map((f) => String(f.id ?? "")).filter(Boolean),
  );
  const resIds = new Set(
    resFields.map((f) => String(f.id ?? "")).filter(Boolean),
  );
  for (const id of outIds) {
    if (!resIds.has(id)) {
      throw new WooCommerceApiError(
        `Woo #${input.productId}: PUT response _wapf_fieldgroup missing sanitized field id ${id}`,
        500,
      );
    }
  }
  // Legacy duplicate addon checkboxes must stay pruned on the response.
  const legacyLabels = resFields.filter((f) => {
    const label = String(f.label ?? "").trim();
    return /^(add-?ons?|fly\s+table(\s+quantity)?|ironwood(\s+quantity)?|arms(\s+quantity)?|casters(\s+quantity)?|dekton\s+sidearm(\s+quantity)?)$/i.test(
      label,
    );
  });
  if (legacyLabels.length > 0) {
    throw new WooCommerceApiError(
      `Woo #${input.productId}: PUT response still has legacy WAPF addon fields: ${legacyLabels
        .map((f) => f.label)
        .join(", ")}`,
      500,
    );
  }
}

/** Per-invocation memo so bulk sync never re-fetches /settings/products N times. */
let storeUnitsMemo: Promise<WooStoreUnits> | null = null;

export function resetWooStoreUnitsMemo(): void {
  storeUnitsMemo = null;
}

export async function fetchWooStoreUnits(): Promise<WooStoreUnits> {
  if (!storeUnitsMemo) {
    storeUnitsMemo = wooV3Fetch<unknown>("/settings/products")
      .then(({ data }) => parseWooStoreUnits(data))
      .catch((err) => {
        storeUnitsMemo = null;
        throw err;
      });
  }
  return storeUnitsMemo;
}

export async function testWooConnection(options?: {
  fast?: boolean;
}): Promise<
  | { ok: true; host: string }
  | {
      ok: false;
      reason: string;
      critical?: boolean;
      snippet?: string;
      /** Raw JSON/HTML for collapsed `<details>` — never dump on the main card. */
      rawBody?: string;
      httpStatus?: number;
      diagnosticReport?: string;
    }
> {
  await hydrateWooConnectionFromDb();
  const conn = resolveWooConnection();
  if (!conn.configured) return { ok: false, reason: conn.reason };
  const { baseUrl, authHeader, host, consumerKey, consumerSecret } = conn;
  const fast = options?.fast === true;
  const timeoutMs = fast ? 4_000 : 15_000;
  const {
    classifyWooProbeBody,
    buildWooDiagnosticReport,
  } = await import("@/server/ecommerce/executive-stack-health");

  async function probe(pathname: string): Promise<
    | { ok: true }
    | {
        ok: false;
        reason: string;
        critical: boolean;
        snippet: string;
        rawBody?: string;
        httpStatus: number;
      }
  > {
    const url = `${baseUrl}/wp-json/wc/v3${pathname}`;
    const doFetch = (targetUrl: string, useBasicHeader: boolean) =>
      fetch(targetUrl, {
        method: "GET",
        headers: {
          ...(useBasicHeader ? { Authorization: authHeader } : {}),
          Accept: "application/json",
          "User-Agent": WOO_WAF_USER_AGENT,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });

    let response = await doFetch(url, true);
    if (
      (response.status === 401 || response.status === 403) &&
      baseUrl.toLowerCase().startsWith("https://")
    ) {
      response = await doFetch(
        appendWooQueryAuth(url, consumerKey, consumerSecret),
        false,
      );
    }

    const bodyText = redactWooSecrets(
      await response.text(),
      consumerKey,
      consumerSecret,
    );
    const classified = classifyWooProbeBody({
      httpStatus: response.status,
      contentType: response.headers.get("content-type"),
      bodyText,
      host,
    });
    if (!classified.ok) {
      const reason =
        response.status === 403 ? WOO_WAF_403_GUIDANCE : classified.label;
      return {
        ok: false,
        reason,
        critical: /WordPress PHP Critical Error/i.test(classified.label),
        snippet: redactWooSecrets(
          classified.snippet ?? reason,
          consumerKey,
          consumerSecret,
        ),
        rawBody: classified.rawBody ?? undefined,
        httpStatus: response.status,
      };
    }
    return { ok: true };
  }

  try {
    if (fast) {
      const quick = await probe("/products?per_page=1");
      if (quick.ok) return { ok: true, host };
      return {
        ok: false,
        reason: quick.reason,
        critical: quick.critical,
        snippet: quick.snippet,
        rawBody: quick.rawBody,
        httpStatus: quick.httpStatus,
        diagnosticReport: buildWooDiagnosticReport({
          host,
          httpStatus: quick.httpStatus,
          label: quick.reason,
          snippet: quick.snippet,
        }),
      };
    }
    const primary = await probe("/system_status?_fields=environment");
    if (primary.ok) return { ok: true, host };
    const fallback = await probe("/settings/products");
    if (fallback.ok) return { ok: true, host };
    const fail = !primary.ok ? primary : fallback;
    if (!fail.ok) {
      return {
        ok: false,
        reason: fail.reason,
        critical: fail.critical,
        snippet: fail.snippet,
        rawBody: fail.rawBody,
        httpStatus: fail.httpStatus,
        diagnosticReport: buildWooDiagnosticReport({
          host,
          httpStatus: fail.httpStatus,
          label: fail.reason,
          snippet: fail.snippet,
        }),
      };
    }
    return { ok: false, reason: "Woo connection failed" };
  } catch (error: unknown) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : "Woo connection failed",
      critical: true,
    };
  }
}

export function deriveWooSyncStatus(input: {
  wooProductId: string | null | undefined;
  hubUpdatedAt?: string | null;
  lastSyncedAt?: string | null;
  lastError?: string | null;
}): WooSyncStatus {
  if (input.lastError) return "error";
  if (!input.wooProductId) return "never";
  if (
    input.hubUpdatedAt &&
    input.lastSyncedAt &&
    new Date(input.hubUpdatedAt).getTime() > new Date(input.lastSyncedAt).getTime()
  ) {
    return "dirty";
  }
  if (input.wooProductId && !input.lastSyncedAt) return "dirty";
  return "synced";
}

export type ClearedSkuCollision = {
  sku: string;
  wooProductId: number;
  glbUrl: string | null;
  usdzUrl: string | null;
};

/**
 * Clear a standalone Simple (or trash) post that holds a FIN-* SKU needed by a
 * Variable Family variation — preserves non-empty 3D meta for carry-forward.
 */
export async function clearConflictingSimpleFinSku(
  sku: string,
  options?: {
    fetch?: typeof wooV3Fetch;
    dryRun?: boolean;
  },
): Promise<ClearedSkuCollision | null> {
  const fetchFn = options?.fetch ?? wooV3Fetch;
  const list = await fetchFn<
    Array<{
      id?: number;
      sku?: string;
      type?: string;
      status?: string;
      parent_id?: number;
      meta_data?: Array<{ key: string; value: unknown }>;
    }>
  >(`/products?sku=${encodeURIComponent(sku)}&status=any&per_page=20`);
  const rows = Array.isArray(list.data) ? list.data : [];
  const collision = rows.find((r) => {
    const type = String(r.type ?? "simple").toLowerCase();
    const parentId = typeof r.parent_id === "number" ? r.parent_id : Number(r.parent_id) || 0;
    const status = String(r.status ?? "").toLowerCase();
    if (type === "variation" || parentId > 0) return false;
    if (type === "variable") return false;
    return status === "trash" || type === "simple" || type === "external" || type === "grouped";
  });
  if (!collision || typeof collision.id !== "number") return null;

  const meta = Array.isArray(collision.meta_data) ? collision.meta_data : [];
  let glbUrl: string | null = null;
  let usdzUrl: string | null = null;
  for (const m of meta) {
    const key = String(m.key ?? "");
    const val = typeof m.value === "string" ? m.value.trim() : "";
    if (!val) continue;
    if (
      !glbUrl &&
      (key === "_ccpatio_glb_url" ||
        key === "acf_3d_model_glb_url" ||
        key === "glb_url" ||
        /\.glb(\?|$)/i.test(val))
    ) {
      glbUrl = val;
    }
    if (
      !usdzUrl &&
      (key === "_ccpatio_usdz_url" ||
        key === "acf_3d_model_usdz_url" ||
        key === "usdz_url" ||
        /\.usdz(\?|$)/i.test(val))
    ) {
      usdzUrl = val;
    }
  }

  if (options?.dryRun) {
    return { sku, wooProductId: collision.id, glbUrl, usdzUrl };
  }

  const status = String(collision.status ?? "").toLowerCase();
  if (status === "trash") {
    await fetchFn(`/products/${collision.id}?force=true`, { method: "DELETE" });
  } else {
    const meta_data: Array<{ key: string; value: string }> = [
      { key: "_ccpatio_superseded_sku", value: sku },
    ];
    if (glbUrl) {
      meta_data.push({ key: "_ccpatio_glb_url", value: glbUrl });
      meta_data.push({ key: "acf_3d_model_glb_url", value: glbUrl });
    }
    if (usdzUrl) {
      meta_data.push({ key: "_ccpatio_usdz_url", value: usdzUrl });
      meta_data.push({ key: "acf_3d_model_usdz_url", value: usdzUrl });
    }
    await fetchFn(`/products/${collision.id}`, {
      method: "PUT",
      body: { sku: "", status: "draft", meta_data },
    });
  }
  return { sku, wooProductId: collision.id, glbUrl, usdzUrl };
}

/**
 * Phase 0a: the live product's gallery/meta could not be read, so the push for this
 * family is aborted rather than risking a gallery wipe.
 */
export class WooGalleryReadError extends WooCommerceApiError {
  constructor(sku: string, productId: number, cause: string) {
    super(
      `Could not read the website photos for ${sku} (#${productId}): ${cause.slice(0, 160)}. ` +
        "Push stopped so the existing website gallery is not replaced. Try again in a minute.",
      0,
    );
    this.name = "WooGalleryReadError";
  }
}

/**
 * Variable→Simple demotion guard: true when the push targets a Simple product but
 * the existing Woo post is Variable with child variations (would orphan them).
 */
export function shouldBlockVariableToSimpleDemotion(input: {
  targetType: "variable" | "simple" | null | undefined;
  existingType: string | null | undefined;
  existingVariationCount: number;
}): boolean {
  return (
    input.targetType === "simple" &&
    String(input.existingType ?? "").toLowerCase() === "variable" &&
    input.existingVariationCount > 0
  );
}

/**
 * Upsert a variable product surgically. Matches by woo_product_id, else SKU.
 * Existing products: omit description/short_description unless includeCopy=true.
 * New products (POST): always include copy so Brizy has a starting point.
 * Pre-clears standalone Simple FIN-* collisions so product_invalid_sku never fires.
 */
export async function pushParentToWoo(
  parent: HubParentInput,
  options?: {
    dryRun?: boolean;
    includeCopy?: boolean;
    overrideCategories?: boolean;
    units?: WooStoreUnits;
    /**
     * Phase 0a: `true` keeps the live WordPress gallery untouched (no `images` in the PUT).
     * Entry points default this to true and pass `false` only for an explicit
     * overwrite_legacy_media request. Omitted → the parent's own preserveExistingImages.
     */
    preserveWpImages?: boolean;
    /**
     * `partner: true` marks a Staging-only actor (any caller off the live-push allowlist, partners
     * included). A live write for such an actor is refused before any Woo I/O unless the target is
     * a verified Staging host.
     */
    actor?: { partner: boolean };
  },
): Promise<{
  dryRun: boolean;
  /** True when the Website Push Lock turned a live push into a Practice dry-run. */
  practice?: boolean;
  productId: string | null;
  preview: Record<string, unknown>;
  clearedCollisions?: ClearedSkuCollision[];
  imageWarnings?: string[];
  /** True when a Variable→Simple demotion was skipped because Woo has child variations. */
  demotionBlocked?: boolean;
  canPublish?: boolean;
  blockReasons?: string[];
  publishGate?: ParentWooPublishGateResult;
  draftedLaterVariationIds?: number[];
}> {
  // Phase 0a Website Push Lock: in Practice mode a live push becomes a dry-run before any
  // network I/O (no collision clears, no lookups, no PUT/POST/DELETE).
  const catalogLock = assertCatalogWriteAllowed();
  const practiceForced = !catalogLock.allowed && options?.dryRun !== true;
  if (practiceForced) {
    options = { ...options, dryRun: true };
  }
  // A Staging-only actor (off the live-push allowlist) is refused here, before the
  // collision-clear DELETE/PUT, the gallery reads and the product write, unless the
  // target is a verified Staging host. Entry points refuse earlier; this is the backstop.
  if (options?.dryRun !== true && options?.actor?.partner === true) {
    await hydrateWooConnectionFromDb().catch(() => undefined);
    const targetHost = activeWooTargetHost();
    if (classifyWooTargetEnvironment(targetHost) !== "Staging") {
      throw new PartnerProductionWriteError(targetHost);
    }
  }
  if (options?.preserveWpImages === true) {
    parent.preserveExistingImages = true;
  }

  // Anti-bulldozer: strip CAD placeholder URLs; never wipe live Woo with [].
  const sanitizedGallery = sanitizeOutboundWooGalleryUrls(parent.galleryImageUrls);
  if (sanitizedGallery === null) {
    parent.galleryImageUrls = null;
    parent.preserveExistingImages = true;
  } else {
    parent.galleryImageUrls = sanitizedGallery;
  }
  if (parent.heroImageUrl && /\/FIN-[A-Z0-9-]+\.(png|jpg|webp)/i.test(parent.heroImageUrl)) {
    // CAD placeholder hero must not be pushed; gate will also block live publish.
    parent.heroImageUrl = null;
  }

  // Fail-closed: every portal/API push must supply publishGateRows. Missing rows
  // hard-block live writes; dry-run still returns structured blockReasons.
  // PR #19: removed bypassPublishGate — no caller may skip the Phase-1 + Mia gate.
  const publishGate: ParentWooPublishGateResult = Array.isArray(parent.publishGateRows)
    ? evaluateParentWooPublishGate(parent.publishGateRows)
    : {
        canPublish: false,
        blockReasons: ["Blocked: Missing publish gate rows (fail-closed)"],
        checklist: [],
        phase1Rows: [],
        strippedLaterSkus: [],
      };

  // PR #26: permanently block auto-publish for launch_phase=later / 0 phase_1 rows.
  // Never trust stale mia_phase1_approved or isWebVisible alone.
  const { resolveParentOutboundWooStatus } = await import(
    "@/server/ecommerce/demo-glb-purge-pure"
  );
  parent.status = resolveParentOutboundWooStatus({
    requestedStatus: parent.status,
    canPublish: publishGate.canPublish,
    phase1RowCount: publishGate.phase1Rows.length,
    suppressStandalone: parent.suppressStandaloneBecauseSetOnly === true,
  });

  if (!publishGate.canPublish && !options?.dryRun) {
    throw new WooParentPublishGateError(publishGate);
  }

  // Hard circuit breaker: Make furniture below $250 (or <= $0) never reaches Woo.
  assertMakeFurniturePriceFloor({
    parentSku: parent.sku,
    parentName: parent.name,
    variations: parent.variations.map((v) => ({
      sku: v.sku,
      regularPrice: v.regularPrice,
    })),
  });

  const units =
    options?.units ??
    (await fetchWooStoreUnits().catch(
      (): WooStoreUnits => ({ weightUnit: "lb", dimensionUnit: "in" }),
    ));

  const clearedCollisions: ClearedSkuCollision[] = [];
  const childSkus = parent.variations.map((v) => v.sku).filter(Boolean);
  if (!options?.dryRun && resolveWooConnection().configured) {
    for (const sku of childSkus) {
      try {
        const cleared = await clearConflictingSimpleFinSku(sku);
        if (cleared) {
          clearedCollisions.push(cleared);
          // Carry preserved 3D onto variation input when Hub field empty.
          const variation = parent.variations.find((v) => v.sku === sku);
          if (variation && cleared.glbUrl && !nonEmptyUrl(variation.model3dGlbUrl)) {
            variation.model3dGlbUrl = cleared.glbUrl;
          }
          if (variation && cleared.usdzUrl && !nonEmptyUrl(variation.model3dUsdzUrl)) {
            variation.model3dUsdzUrl = cleared.usdzUrl;
          }
          if (cleared.glbUrl && !nonEmptyUrl(parent.model3dGlbUrl)) {
            parent.model3dGlbUrl = cleared.glbUrl;
          }
          if (cleared.usdzUrl && !nonEmptyUrl(parent.model3dUsdzUrl)) {
            parent.model3dUsdzUrl = cleared.usdzUrl;
          }
        }
      } catch {
        // Soft: clearance failure must not abort; Woo will surface product_invalid_sku if still blocked.
      }
    }
  }

  // Prefer explicit pull-feed bind (targetWooPostId) over a stale Hub woo_product_id
  // (e.g. trashed twin #31351 while live SKU lives on #30439), then SKU status=any.
  // Dynamic import avoids a static cycle with woo-pull-feed → woo-catalog-sync.
  const { resolveWooPullFeedBindTarget } = await import(
    "@/server/ecommerce/woo-pull-feed"
  );
  const bindTarget = resolveWooPullFeedBindTarget({
    anchorSku: parent.sku,
    childSkus: childSkus,
    mappedWooProductId: null,
  });
  let productId = bindTarget && bindTarget > 0 ? bindTarget : NaN;
  if (!Number.isFinite(productId) || productId <= 0) {
    productId = parent.wooProductId ? Number(parent.wooProductId) : NaN;
  }
  if (!Number.isFinite(productId) || productId <= 0) {
    if (!options?.dryRun && resolveWooConnection().configured) {
      const isVariable = parent.productType !== "simple";
      const candidates = catalogSkuLookupCandidates(parent.sku, { isVariable });
      for (const candidate of candidates) {
        const list = await wooV3Fetch<
          Array<{ id?: number; sku?: string; status?: string; type?: string; parent_id?: number }>
        >(
          `/products?sku=${encodeURIComponent(candidate)}&status=any&per_page=5`,
        );
        const rows = Array.isArray(list.data) ? list.data : [];
        // Prefer non-trash when SKU collides across twins.
        const existing =
          rows.find(
            (r) =>
              typeof r?.id === "number" &&
              r.id > 0 &&
              String(r.status ?? "").toLowerCase() !== "trash" &&
              String(r.type ?? "").toLowerCase() !== "variation",
          ) ??
          rows.find(
            (r) =>
              typeof r?.id === "number" &&
              r.id > 0 &&
              String(r.type ?? "").toLowerCase() !== "variation",
          ) ??
          null;
        if (existing && typeof existing.id === "number") {
          productId = existing.id;
          break;
        }
        // Variation hit → adopt its parent so we PUT instead of POSTing a SKU
        // already present in Woo's lookup table.
        const variationHit =
          rows.find(
            (r) =>
              typeof r?.id === "number" &&
              r.id > 0 &&
              String(r.type ?? "").toLowerCase() === "variation" &&
              Number(r.parent_id) > 0,
          ) ?? null;
        if (variationHit && Number(variationHit.parent_id) > 0) {
          productId = Number(variationHit.parent_id);
          break;
        }
      }
      // Final collision guard: resolve via child variation SKUs → parent_id.
      if (!(Number.isFinite(productId) && productId > 0)) {
        for (const childSku of childSkus) {
          try {
            const byChild = await wooV3Fetch<
              Array<{ id?: number; sku?: string; type?: string; parent_id?: number; status?: string }>
            >(
              `/products?sku=${encodeURIComponent(childSku)}&status=any&per_page=5`,
            );
            const childRows = Array.isArray(byChild.data) ? byChild.data : [];
            const parentFromChild =
              childRows.find(
                (r) =>
                  String(r.type ?? "").toLowerCase() === "variation" &&
                  Number(r.parent_id) > 0 &&
                  String(r.status ?? "").toLowerCase() !== "trash",
              ) ??
              childRows.find(
                (r) =>
                  String(r.type ?? "").toLowerCase() === "variation" &&
                  Number(r.parent_id) > 0,
              ) ??
              null;
            if (parentFromChild && Number(parentFromChild.parent_id) > 0) {
              productId = Number(parentFromChild.parent_id);
              break;
            }
          } catch {
            // soft — continue candidates
          }
        }
      }
    }
  } else if (
    !options?.dryRun &&
    resolveWooConnection().configured &&
    !bindTarget
  ) {
    // Stale Hub mapping to trash/missing → fall through to status=any SKU lookup.
    try {
      const probe = await wooV3Fetch<{ id?: number; status?: string }>(
        `/products/${productId}?_fields=id,status`,
      );
      const status = String(probe.data?.status ?? "").toLowerCase();
      if (probe.status === 404 || status === "trash") {
        productId = NaN;
        const isVariable = parent.productType !== "simple";
        const candidates = catalogSkuLookupCandidates(parent.sku, { isVariable });
        for (const candidate of candidates) {
          const list = await wooV3Fetch<
            Array<{ id?: number; sku?: string; status?: string }>
          >(
            `/products?sku=${encodeURIComponent(candidate)}&status=any&per_page=5`,
          );
          const rows = Array.isArray(list.data) ? list.data : [];
          const existing =
            rows.find(
              (r) =>
                typeof r?.id === "number" &&
                r.id > 0 &&
                String(r.status ?? "").toLowerCase() !== "trash",
            ) ??
            rows.find((r) => typeof r?.id === "number" && r.id > 0) ??
            null;
          if (existing && typeof existing.id === "number") {
            productId = existing.id;
            break;
          }
        }
      }
    } catch {
      // soft — keep original productId; Woo PUT will surface hard errors
    }
  }

  const isCreate = !(Number.isFinite(productId) && productId > 0);
  const includeCopy = options?.includeCopy === true || isCreate;
  if (!parent.globalAttributeIds && !options?.dryRun && resolveWooConnection().configured) {
    parent.globalAttributeIds = await fetchWooGlobalAttributeIds();
  }
  if (!isCreate && !options?.dryRun && resolveWooConnection().configured) {
    // PR #22: ALWAYS fetch live meta_data (with ids) so `_wapf_fieldgroup` sanitizer
    // runs on every pushParentToWoo / pushSkuToWoo path against the live Woo object.
    // Phase 0a gallery fail-closed: if the live gallery cannot be read (error, timeout or
    // no images[] in the body), abort this family. Falling through used to leave
    // existingImages undefined → wpHasMultiGallery=false → a single Hub image replaced a
    // live multi-photo gallery.
    let galleryReadError: string | null = null;
    try {
      const existingProd = await wooV3Fetch<{
        id?: number;
        images?: Array<{ id?: number; src?: string; alt?: string; name?: string }>;
        meta_data?: Array<{ id?: number; key?: string; value?: unknown }>;
      }>(`/products/${productId}?_fields=id,images,meta_data`);
      if (!parent.existingImages) {
        if (Array.isArray(existingProd.data?.images)) {
          parent.existingImages = existingProd.data.images;
        } else {
          galleryReadError = "response had no images[]";
        }
      }
      if (Array.isArray(existingProd.data?.meta_data)) {
        parent.existingMeta = existingProd.data.meta_data
          .filter(
            (m): m is { id?: number; key: string; value: unknown } =>
              typeof m?.key === "string" && m.key.length > 0,
          )
          .map((m) => ({
            ...(typeof m.id === "number" ? { id: m.id } : {}),
            key: m.key,
            value: m.value,
          }));
      }
    } catch (err) {
      galleryReadError = err instanceof Error ? err.message : String(err);
    }
    if (galleryReadError) {
      throw new WooGalleryReadError(parent.sku, productId, galleryReadError);
    }
    if (parent.productType !== "simple" && !parent.existingVariationIdsBySku) {
      const varMap: Record<string, number> = {};
      try {
        const existingVars = await wooV3Fetch<Array<{ id?: number; sku?: string }>>(
          `/products/${productId}/variations?per_page=100`,
        );
        if (Array.isArray(existingVars.data)) {
          for (const v of existingVars.data) {
            if (typeof v?.id === "number" && v.id > 0 && typeof v.sku === "string" && v.sku.trim()) {
              varMap[v.sku.trim().toUpperCase()] = v.id;
            }
          }
        }
      } catch {
        // soft
      }
      for (const sku of childSkus) {
        const upper = sku.trim().toUpperCase();
        if (varMap[upper]) continue;
        try {
          const bySku = await wooV3Fetch<
            Array<{ id?: number; sku?: string; type?: string; parent_id?: number }>
          >(`/products?sku=${encodeURIComponent(sku)}&status=any&per_page=5`);
          if (Array.isArray(bySku.data)) {
            const match = bySku.data.find(
              (r) =>
                typeof r?.id === "number" &&
                r.id > 0 &&
                String(r.type ?? "").toLowerCase() === "variation" &&
                Number(r.parent_id) === productId,
            );
            if (match?.id) varMap[upper] = match.id;
          }
        } catch {
          // soft
        }
      }
      parent.existingVariationIdsBySku = varMap;
    }
  }
  // v1.8.5: pre-flight gallery/featured URLs so a single 404 cannot abort the whole product sync.
  const imageWarnings: string[] = [];
  if (!options?.dryRun && resolveWooConnection().configured) {
    const candidate = [parent.heroImageUrl, ...(parent.galleryImageUrls ?? [])];
    const hasRemoteSrc = candidate.some((u) => Boolean(nonEmptyUrl(u)));
    if (hasRemoteSrc) {
      const preflight = await preflightWooImageUrls(candidate);
      imageWarnings.push(...preflight.warnings);
      if (preflight.strippedUrls.length > 0) {
        const okSet = new Set(preflight.okUrls);
        const hero = nonEmptyUrl(parent.heroImageUrl);
        parent.heroImageUrl = hero && okSet.has(hero) ? hero : (preflight.okUrls[0] ?? null);
        parent.galleryImageUrls = (parent.galleryImageUrls ?? []).filter((u) => {
          const clean = nonEmptyUrl(u);
          return Boolean(clean && okSet.has(clean));
        });
        if (typeof console !== "undefined" && typeof console.warn === "function") {
          for (const w of preflight.warnings) console.warn(`[woo-catalog-sync] ${w}`);
        }
      }
    }
  }

  const built = buildSurgicalWooPayload(parent, units, {
    includeCopy,
    overrideCategories: options?.overrideCategories === true,
    actor: options?.actor,
  });
  // PR #19: draft pre-existing later/orphan variations already sitting on the Woo parent
  // (e.g. #30852 FIN-BRV-COF-TAB-42X72 / 56X72) — omit-from-payload alone leaves them live.
  const laterDrafts = collectLaterVariationDraftUpdates({
    keepSkus: parent.variations.map((v) => v.sku),
    existingVariationIdsBySku: parent.existingVariationIdsBySku,
    strippedLaterSkus: publishGate.strippedLaterSkus,
  });
  if (laterDrafts.length > 0) {
    const existingUpdateIds = new Set(
      built.variationBatch.update
        .map((u) => (typeof u.id === "number" ? u.id : null))
        .filter((id): id is number => id != null),
    );
    for (const draft of laterDrafts) {
      if (existingUpdateIds.has(draft.id)) continue;
      built.variationBatch.update.push({ id: draft.id, status: "draft" });
    }
    (built.dryRunPreview as Record<string, unknown>).draftedLaterVariations =
      laterDrafts;
  }
  if (imageWarnings.length > 0) {
    (built.dryRunPreview as Record<string, unknown>).imageWarnings = imageWarnings;
  }

  const draftedLaterVariationIds = laterDrafts.map((d) => d.id);
  const gateFields = {
    canPublish: publishGate.canPublish,
    blockReasons: publishGate.blockReasons,
    publishGate,
    draftedLaterVariationIds,
  };

  if (options?.dryRun || !resolveWooConnection().configured) {
    return {
      dryRun: true,
      ...(practiceForced ? { practice: true } : {}),
      productId: parent.wooProductId ?? null,
      preview: {
        ...built.dryRunPreview,
        ...gateFields,
        ...(practiceForced ? { practice: true, practiceReasons: catalogLock.reasons } : {}),
      },
      clearedCollisions,
      imageWarnings: imageWarnings.length ? imageWarnings : undefined,
      ...gateFields,
    };
  }

  if (!isCreate) {
    // P1-21: never demote a live Variable parent to Simple while Woo still has child
    // variations — the type flip orphans them and the anchor SKU collides with the
    // child variation SKU. Skip the push entirely and keep the Variable product.
    if (parent.productType === "simple") {
      let existingType = "";
      let existingVariationCount = 0;
      try {
        const probe = await wooV3Fetch<{ id?: number; type?: string }>(
          `/products/${productId}?_fields=id,type`,
        );
        existingType = String(probe.data?.type ?? "").toLowerCase();
        if (existingType === "variable") {
          const vars = await wooV3Fetch<Array<{ id?: number }>>(
            `/products/${productId}/variations?per_page=1&_fields=id`,
          );
          existingVariationCount = Array.isArray(vars.data) ? vars.data.length : 0;
        }
      } catch {
        // soft — probe failure keeps legacy behavior (Woo surfaces hard errors on PUT)
      }
      if (
        shouldBlockVariableToSimpleDemotion({
          targetType: parent.productType,
          existingType,
          existingVariationCount,
        })
      ) {
        if (typeof console !== "undefined" && typeof console.warn === "function") {
          console.warn(
            `[woo-catalog-sync] Skipped Variable→Simple demotion for ${parent.sku} (#${productId}): Woo still has child variations.`,
          );
        }
        return {
          dryRun: false,
          productId: String(productId),
          preview: { ...built.dryRunPreview, demotionBlocked: true },
          clearedCollisions,
          imageWarnings: imageWarnings.length ? imageWarnings : undefined,
          demotionBlocked: true,
        };
      }
    }
    // Phase 0b: SHA-256 media reuse ({ id }) / woo-web derivative sideload ({ src }).
    const wooHost = resolveWooConnection().host ?? "";
    const sourceImages = snapshotWooImages(built.product);
    const mediaPlan = await applyWooMediaReuse(built.product, wooHost);
    // Phase 0c: { id|src, alt, name } on every image in the ordered gallery.
    applyWooImageSeo(built.product, {
      productName: parent.name,
      sourceImages,
      existingImages: parent.existingImages,
      altOverrides: parent.imageAltByUrl,
    });
    // Single PUT parent + single variations/batch per parent (no 3N serial timeout).
    const putRes = await writeWooProductWithMedia<{
      id?: number;
      images?: Array<{ id?: number }>;
      meta_data?: Array<{ id?: number; key?: string; value?: unknown }>;
    }>(`/products/${productId}`, "PUT", built.product, mediaPlan, wooHost);
    assertWapfFieldgroupPutPersisted({
      productId,
      outboundMeta: (built.product.meta_data ?? []) as Array<{
        id?: number;
        key?: string;
        value?: unknown;
      }>,
      responseMeta: putRes.data?.meta_data,
    });
    if (
      built.variationBatch.create.length > 0 ||
      built.variationBatch.update.length > 0
    ) {
      const batchRes = await wooV3Fetch(`/products/${productId}/variations/batch`, {
        method: "POST",
        body: built.variationBatch,
      });
      assertNoWooVariationBatchErrors(batchRes.data);
    }
    return {
      dryRun: false,
      productId: String(productId),
      preview: { ...built.dryRunPreview, ...gateFields },
      clearedCollisions,
      imageWarnings: imageWarnings.length ? imageWarnings : undefined,
      ...gateFields,
    };
  }

  const createHost = resolveWooConnection().host ?? "";
  const createSourceImages = snapshotWooImages(built.product);
  const createMediaPlan = await applyWooMediaReuse(built.product, createHost);
  applyWooImageSeo(built.product, {
    productName: parent.name,
    sourceImages: createSourceImages,
    existingImages: parent.existingImages,
    altOverrides: parent.imageAltByUrl,
  });
  const created = await writeWooProductWithMedia<{ id?: number; images?: Array<{ id?: number }> }>(
    "/products",
    "POST",
    built.product,
    createMediaPlan,
    createHost,
  );
  const id = created.data?.id;
  if (id == null) throw new WooCommerceApiError("Woo product create returned no id", created.status);
  if (
    built.variationBatch.create.length > 0 ||
    built.variationBatch.update.length > 0
  ) {
    const batchRes = await wooV3Fetch(`/products/${id}/variations/batch`, {
      method: "POST",
      body: built.variationBatch,
    });
    assertNoWooVariationBatchErrors(batchRes.data);
  }
  return {
    dryRun: false,
    productId: String(id),
    preview: { ...built.dryRunPreview, ...gateFields },
    clearedCollisions,
    imageWarnings: imageWarnings.length ? imageWarnings : undefined,
    ...gateFields,
  };
}

// ── Phase 0b: SHA-256 Woo media reuse (0094) ────────────────────────────────

type WooMediaPlanEntry = {
  index: number;
  sha256: string;
  /** "" for a 0094 `{ id }` hit until the self-heal retry materializes a derivative. */
  webPath: string;
  webUrl: string;
  reused: boolean;
  /** The Hub URL this slot came from (last-resort `{ src }` if no derivative can be built). */
  sourceUrl: string;
  identity: import("@/server/assets/photo-pipeline").WooWebIdentity;
  naming: import("@/server/assets/photo-pipeline").WooWebNaming | null;
};

type WooImageEntry = { id?: number; src?: string; alt?: string; name?: string };

/** Keeps `alt` / `name` (and anything else) while swapping the `{ id }` / `{ src }` reference. */
function withImageRef(img: WooImageEntry | null | undefined, ref: { id: number } | { src: string }): WooImageEntry {
  const rest: WooImageEntry = { ...(img ?? {}) };
  delete rest.id;
  delete rest.src;
  return { ...ref, ...rest };
}

/** Shallow copy of `product.images` before media reuse rewrites them (keeps the Hub URLs). */
export function snapshotWooImages(product: Record<string, unknown>): WooImageEntry[] {
  return Array.isArray(product.images)
    ? (product.images as WooImageEntry[]).map((img) => (img && typeof img === "object" ? { ...img } : img))
    : [];
}

const imageUrlKey = (url: string | null | undefined) => String(url ?? "").split("?")[0]!.trim();

/**
 * Phase 0c: deterministic `alt` (<= 125) + clean `name` on EVERY image already in
 * `product.images`, in order. Priority for alt: Hub-approved custom alt → genuine human alt on
 * the live WP attachment → generated. Never adds, drops or reorders images, and is a no-op when
 * the push omits `images` (Phase 0a preserve mode) or the product has no name.
 */
export function applyWooImageSeo(
  product: Record<string, unknown>,
  ctx: {
    productName?: string | null;
    sourceImages?: ReadonlyArray<WooImageEntry | null | undefined>;
    existingImages?: ReadonlyArray<WooImageEntry> | null;
    altOverrides?: Record<string, string> | null;
    collectionLabel?: string | null;
  } = {},
): void {
  const images = Array.isArray(product.images) ? (product.images as Array<WooImageEntry | null>) : null;
  const productName = cleanMediaSubject(ctx.productName ?? (typeof product.name === "string" ? product.name : ""));
  if (!images || images.length === 0 || !productName) return;
  const existingById = new Map<number, WooImageEntry>();
  for (const e of ctx.existingImages ?? []) {
    if (typeof e?.id === "number" && e.id > 0 && !existingById.has(e.id)) existingById.set(e.id, e);
  }
  const overrides = new Map<string, string>();
  for (const [url, alt] of Object.entries(ctx.altOverrides ?? {})) {
    if (typeof alt === "string" && alt.trim()) overrides.set(imageUrlKey(url), alt);
  }
  product.images = images.map((img, index) => {
    if (!img || typeof img !== "object") return img;
    const source = ctx.sourceImages?.[index] ?? img;
    const wp = typeof img.id === "number" ? existingById.get(img.id) : undefined;
    const { alt } = resolveWooImageAlt({
      hubAlt: overrides.get(imageUrlKey(source?.src)) ?? overrides.get(imageUrlKey(img.src)) ?? null,
      wpAlt: wp?.alt ?? null,
      generated: buildWooImageAltText({ productName, collectionLabel: ctx.collectionLabel, index }),
    });
    const name = resolveWooImageName({
      wpName: wp?.name ?? null,
      generated: buildWooImageTitle({ productName, index }),
    });
    return { ...img, alt, name };
  });
}

export function isWooInvalidImageIdError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "woocommerce_product_invalid_image_id") return true;
  return /invalid image id/i.test(error instanceof Error ? error.message : "");
}

/**
 * Rewrites `product.images` in place: every Hub image (`{ src }` on this project's Supabase)
 * becomes `{ id }` when 0094 already maps its sha256 on this Woo host (no storage write), otherwise
 * `{ src }` of its <= 2048 px GPS-free derivative. Phase 0c: when the product has a slug (or name)
 * that derivative is materialized as `woo-web/{slug}-{index}-{sha8}.webp` so WordPress ingests a
 * clean filename. `alt` / `name` on an entry are kept. `{ id }` entries from filename reuse and
 * non-Hub URLs are left untouched. No-op under CATALOG_DERIVATIVE_PIPELINE=legacy.
 */
export async function applyWooMediaReuse(
  product: Record<string, unknown>,
  host: string,
): Promise<WooMediaPlanEntry[]> {
  const images = Array.isArray(product.images) ? (product.images as WooImageEntry[]) : null;
  if (!images || images.length === 0 || !host) return [];
  const media = await import("@/server/assets/photo-pipeline");
  if (media.catalogDerivativePipeline() === "legacy") return [];
  const identities = await Promise.all(
    images.map((img) =>
      img && typeof img.src === "string" && !(typeof img.id === "number" && img.id > 0)
        ? media.identifyWooWebSource(img.src).catch(() => null)
        : Promise.resolve(null),
    ),
  );
  const known = await media.lookupWooMediaAttachments(
    host,
    identities.flatMap((r) => (r ? [r.sha256] : [])),
  );
  const slugSource =
    typeof product.slug === "string" && product.slug.trim()
      ? product.slug
      : typeof product.name === "string"
        ? product.name
        : "";
  const plan: WooMediaPlanEntry[] = [];
  const next = await Promise.all(
    images.map(async (img, index): Promise<WooImageEntry> => {
      const identity = identities[index];
      if (!identity) return img;
      const naming = slugSource ? { slug: slugSource, galleryIndex: index } : null;
      const sourceUrl = String(img.src ?? "");
      const id = known.get(identity.sha256);
      if (id) {
        plan.push({ index, sha256: identity.sha256, webPath: "", webUrl: "", reused: true, sourceUrl, identity, naming });
        return withImageRef(img, { id });
      }
      const web = await media.materializeWooWebDerivative(identity, naming).catch(() => null);
      if (!web) return img;
      plan.push({
        index,
        sha256: identity.sha256,
        webPath: web.webPath,
        webUrl: web.webUrl,
        reused: false,
        sourceUrl,
        identity,
        naming,
      });
      return withImageRef(img, { src: web.webUrl });
    }),
  );
  product.images = next;
  return plan.sort((a, b) => a.index - b.index);
}

/**
 * PUT/POST the parent product. On `woocommerce_product_invalid_image_id` (a cached attachment was
 * deleted in WordPress) the stale 0094 rows are dropped and the write is retried ONCE with
 * `{ src }`. Successful sideloads are cached back into 0094. Practice mode still applies: this
 * only ever calls wooV3Fetch, which refuses catalog writes unless both publish switches are live.
 */
export async function writeWooProductWithMedia<T extends { id?: number; images?: Array<{ id?: number }> }>(
  pathname: string,
  method: "PUT" | "POST",
  product: Record<string, unknown>,
  plan: WooMediaPlanEntry[],
  host: string,
): Promise<{ data: T; status: number }> {
  let res: { data: T; status: number };
  try {
    res = await wooV3Fetch<T>(pathname, { method, body: product });
  } catch (error: unknown) {
    const reused = plan.filter((p) => p.reused);
    if (!isWooInvalidImageIdError(error) || reused.length === 0) throw error;
    const media = await import("@/server/assets/photo-pipeline");
    const images = product.images as WooImageEntry[];
    for (const p of reused) {
      await media.forgetWooMediaAttachment(host, p.sha256).catch(() => undefined);
      if (!p.webUrl) {
        const web = await media.materializeWooWebDerivative(p.identity, p.naming).catch(() => null);
        if (web) {
          p.webPath = web.webPath;
          p.webUrl = web.webUrl;
        }
      }
      // Phase 0c: the retry keeps the slot's alt + name ({ src, alt, name }).
      images[p.index] = withImageRef(images[p.index], { src: p.webUrl || p.sourceUrl });
      p.reused = false;
    }
    res = await wooV3Fetch<T>(pathname, { method, body: product });
  }
  const fresh = plan.filter((p) => !p.reused);
  const returned = Array.isArray(res.data?.images) ? res.data.images : [];
  const sent = Array.isArray(product.images) ? (product.images as unknown[]) : [];
  if (fresh.length > 0 && returned.length === sent.length) {
    const media = await import("@/server/assets/photo-pipeline");
    for (const p of fresh) {
      const id = returned[p.index]?.id;
      if (typeof id === "number" && id > 0) {
        await media
          .rememberWooMediaAttachment({ host, sha256: p.sha256, wpAttachmentId: id, wooWebPath: p.webPath })
          .catch(() => false);
      }
    }
  }
  return res;
}

/** Bounded-concurrency helper for bulk parent sync (default 4). */
export async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const limit = Math.max(1, Math.floor(concurrency));
  const results: R[] = new Array(items.length);
  let next = 0;
  async function run(): Promise<void> {
    while (next < items.length) {
      const i = next;
      next += 1;
      results[i] = await worker(items[i]!, i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()));
  return results;
}

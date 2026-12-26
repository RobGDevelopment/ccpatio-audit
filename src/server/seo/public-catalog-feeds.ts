/**
 * Phase 6 public catalog feeds (docs/plans/FINAL_VERIFIED_BUILD_PLAN.md §6.3, ADR-6.2, ADR-6.4).
 *
 * ONE allow-listed public view of the catalog (`PublicCatalogItem`) feeds every public output:
 * Google Merchant XML, `llms.txt`, `llms-full.txt` and the JSON-LD graph. The SQL selects explicit
 * columns only (never a cost, margin, wholesale, supplier SKU, inventory, internal note or Katana
 * column; `third_party_sources` contributes `vendor_name` and nothing else) and is bounded by LIMIT.
 *
 * Fail-closed exclusion (ADR-6.2): archived, soft-inactive, internal test/canary SKUs, an open
 * Phase 4 review card in the price / MSRP / size buckets, no public image, no price, no product
 * link, an unresolved curated-3P brand, or any text that would leak an internal brand term.
 *
 * Dimensions: product_* are NET (`resolveRosterNetDims`); shipping_* are the crated ship profile and
 * are emitted only when that profile really is crated. A crated size is never used as a net size.
 * Stand-in 3D models are never emitted at all (this phase publishes no 3D fields).
 *
 * Brand boundary: customer output says "CC Patio" (or the curated 3P `vendor_name`, normalised by
 * `normalizePublicVendorBrandName` so every "Tenjam Baja ..." spelling prints "Tenjam") and never an
 * internal staff-platform term; this module does not import the internal brand config.
 *
 * Phase 7 strict live gate (Workstream 3): a row is published only when it is live on
 * www.ccpatio.com (`launch_phase = phase_1`). A former showroom / holding item reaches the feeds
 * only after it is complete, Mia-certified (`ecommerce_listings.mia_approval_status = approved`)
 * and pushed live from the Hub, because that successful live push promotes it to `phase_1`
 * (`promoteHoldingListingsAfterLivePush`). Stage 4 QC: a holding row is never published on its
 * Woo id + `channel_sync` success alone; that row may come from an older showroom push.
 * Lead times (Workstream 2) come from `resolveLeadTime` (Lead-Time Studio rules, else defaults).
 * Zero network egress: Postgres only.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import {
  catalog_ship_profiles,
  channel_sync,
  ecommerce_listings,
  finished_goods_catalog,
  hub_attribution_shadow_log,
  sentinel_issues,
  sku_mappings,
  third_party_sources,
} from "@/server/db/schema";
import { parseFgcTextDim, parseWeightLb, resolveRosterNetDims } from "@/server/ecommerce/build-dims";
import {
  loadReviewQueue,
  type LoadedReviewQueue,
  type ReviewBucket,
} from "@/server/ecommerce/catalog-review-queue";
import { isPhase1Launch } from "@/server/ecommerce/launch-phase";
import {
  DEFAULT_LEAD_TIMES,
  formatBusinessDays,
  familyRuleSkuAmong,
  resolveLeadTime,
  resolveLeadTimeOriginKind,
  type LeadTimeOriginKind,
  type LeadTimeRuleIndex,
} from "@/server/ecommerce/lead-time-rules-pure";
import { loadLeadTimeRules } from "@/server/ecommerce/lead-time-service";
import { describeRosterLoadFailure } from "@/server/ecommerce/roster-load-error";
import { M_COPY } from "@/lib/m/m-copy";
import {
  ALL_EO_SENTINEL_CHECK_CODES,
  SENTINEL_HARD_BLOCK_CHECK_CODES,
  type SentinelCheckCode,
} from "@/server/sentinel/checkCodes";
import { STAND_IN_WOO_PRODUCT_IDS } from "@/server/sentinel/standIns";
import {
  allEoMode,
  buildEntityGraph,
  isCompleteVideo,
  isValidIsoDate,
  NAP,
  STOREFRONT_BRAND_NAME,
  STOREFRONT_ORIGIN,
  type AllEoMode,
  type PublicCatalogItem,
  type PublicDims,
  type PublicLeadTime,
  type PublicVideo,
} from "@/server/seo/all-eo-entity-graph";
import { probeAttributionTable } from "@/server/ghl/first-touch-attribution";
import { containsBannedBrandTerm, normalizePublicVendorBrandName } from "@/server/seo/public-vendor-brand";

export { containsBannedBrandTerm, normalizePublicVendorBrandName };

/* -------------------------------------------------------------------------- */
/* Constants                                                                  */
/* -------------------------------------------------------------------------- */

export const PUBLIC_FEED_ROW_LIMIT = 3000;
export const DIAGNOSTICS_EXCLUDED_LIST_LIMIT = 200;

/** Buckets whose open Phase 4 card keeps a SKU out of every public feed (ADR-6.2). */
export const FEED_BLOCKING_REVIEW_BUCKETS: readonly ReviewBucket[] = [
  "price_major",
  "msrp_blank_aluminum",
  "dims_typo",
  "dims_height_plus4",
];

/**
 * Per-brand Merchant handling time overrides (business days), keyed by public brand. Empty: Phase 7
 * moved per-brand windows to Lead-Time Studio (`catalog_lead_time_rules` scope `vendor`).
 */
export const MERCHANT_HANDLING_BUSINESS_DAYS: Readonly<Record<string, { min: number; max: number }>> = {};

export type FeedExclusionReason =
  | "not_sold_online"
  | "open_review_card"
  | "no_image"
  | "no_price"
  | "no_link"
  | "brand_unresolved"
  | "internal_test_sku"
  | "brand_text_leak";

/** Plain-English staff label for each exclusion reason (diagnostics route and /m/apps card). */
export const FEED_EXCLUSION_REASON_COPY: Record<FeedExclusionReason, string> = {
  not_sold_online: M_COPY.feedsReasonNotOnline,
  open_review_card: M_COPY.feedsReasonOpenReview,
  no_image: M_COPY.feedsReasonNoImage,
  no_price: M_COPY.feedsReasonNoPrice,
  no_link: M_COPY.feedsReasonNoLink,
  brand_unresolved: M_COPY.feedsReasonBrand,
  internal_test_sku: M_COPY.feedsReasonTest,
  brand_text_leak: M_COPY.feedsReasonText,
};

export interface FeedExclusion {
  sku: string;
  reason: FeedExclusionReason;
}

const CANARY_TITLE_PATTERN = /DO NOT (PURCHASE|BUILD)/i;

/** Internal test / canary listings (`CANARY-*` SKUs or "DO NOT PURCHASE / DO NOT BUILD" titles). */
export function isInternalTestSku(sku: string, titles: readonly (string | null | undefined)[]): boolean {
  if (/^CANARY[-_]/i.test(sku.trim())) return true;
  return titles.some((t) => CANARY_TITLE_PATTERN.test(t ?? ""));
}

/**
 * Default Merchant handling window (business days). Phase 7: in-house CC Patio builds are 30–40
 * business days (never 20); third-party brands are 20. A brand argument means a third-party item
 * unless `origin` says otherwise. `env` is kept for call-site compatibility and no longer read:
 * the order-side `ECOM_DEFAULT_LEAD_TIME_DAYS` must not shorten a public build window.
 */
export function merchantHandlingDays(
  _env: Record<string, string | undefined> = process.env,
  brandKey?: string | null,
  origin?: LeadTimeOriginKind,
): { min: number; max: number } {
  const override = brandKey ? MERCHANT_HANDLING_BUSINESS_DAYS[normalizePublicVendorBrandName(brandKey)] : undefined;
  if (override) return override;
  const kind: LeadTimeOriginKind = origin ?? (brandKey ? "third_party" : "in_house");
  const d = DEFAULT_LEAD_TIMES[kind];
  return { min: d.minBusinessDays, max: d.maxBusinessDays };
}

/** The resolved lead time of a public item (falls back to the origin default). */
export function itemLeadTime(item: PublicCatalogItem): PublicLeadTime {
  if (item.leadTime) return item.leadTime;
  const kind: LeadTimeOriginKind = item.isThirdParty ? "third_party" : "in_house";
  return { ...DEFAULT_LEAD_TIMES[kind], originKind: kind };
}

/* -------------------------------------------------------------------------- */
/* Pure helpers                                                               */
/* -------------------------------------------------------------------------- */

function posNum(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = Number(String(value).replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * A size in inches from a numeric column or free FGC text (`42`, `42"`, `42 in`). Anything else
 * (`42 1/2`, `42 x 36`, `approx 40`) is unknown and omitted, never digit-squashed into a wrong size.
 */
export function feedDimIn(value: unknown): number | null {
  if (value == null || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) && value > 0 ? value : null;
  return parseFgcTextDim(String(value));
}

/** A weight in pounds (leading number of `73 lbs`); null when absent. */
export function feedWeightLb(value: unknown): number | null {
  if (value == null || value === "") return null;
  return parseWeightLb(value);
}

function cleanText(raw: string | null | undefined, max: number): string {
  const text = (raw ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

const PRIVATE_URL_MARKERS = ["/object/sign/", "customer-specs", "photo-intake", "/private", "token=", "x-amz-"];

/** Only https image URLs on a public path; never a signed, private-bucket or token URL. */
export function isPublicImageUrl(raw: string | null | undefined): raw is string {
  const value = (raw ?? "").trim();
  if (!value) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  const lower = value.toLowerCase();
  if (PRIVATE_URL_MARKERS.some((m) => lower.includes(m))) return false;
  if (url.hostname.endsWith("supabase.co") && !url.pathname.includes("/storage/v1/object/public/")) return false;
  return true;
}

export function resolveProductLink(productUrl: string | null, slug: string | null): string | null {
  const direct = productUrl?.trim() ?? "";
  if (direct.startsWith(`${STOREFRONT_ORIGIN}/`)) return direct;
  const s = slug?.trim() ?? "";
  return s && /^[a-z0-9][a-z0-9-]*$/i.test(s) ? `${STOREFRONT_ORIGIN}/product/${s}/` : null;
}

export interface PublicCatalogRow {
  globalSku: string;
  wooSku: string | null;
  productName: string;
  storefrontDisplayTitle: string | null;
  slug: string | null;
  productUrl: string | null;
  collectionLabel: string | null;
  aluminumMsrp: string | number | null;
  /** `phase_1` = sold online (buy-online cohort); anything else is a showroom quote. */
  launchPhase: string | null;
  marketingDescription: string | null;
  seoDescription: string | null;
  galleryImageUrls: unknown;
  faqs: unknown;
  videoUrl: string | null;
  productVideoMeta?: unknown;
  isActive: boolean | null;
  archivedAt: Date | null;
  wooProductId: string | null;
  vendorName: string | null;
  fgcImageUrl: string | null;
  /** Phase 7: Mia certification (`ecommerce_listings.mia_approval_status`). */
  miaApprovalStatus?: string | null;
  /** Phase 7: last Hub → Woo push result (`channel_sync` woocommerce `status`). */
  wooSyncStatus?: string | null;
  /** Phase 7: when that push result was recorded (`channel_sync.updated_at`). */
  wooSyncedAt?: Date | string | null;
  /** Phase 7: `sku_mappings.product_origin` (`manufactured` | `third_party`). */
  productOrigin?: string | null;
  /** Phase 7: Hub `.glb` (counts as Hi-Res media for the certified-holding path). */
  model3dGlbUrl?: string | null;
  legacyLength: string | null;
  legacyDepth: string | null;
  legacyHeight: string | null;
  legacyWeight: string | null;
  overallWidthIn: string | number | null;
  overallDepthIn: string | number | null;
  overallHeightIn: string | number | null;
  diameterIn: string | number | null;
  netWeightLbs: string | number | null;
  shipLengthIn: string | number | null;
  shipWidthIn: string | number | null;
  shipHeightIn: string | number | null;
  shipWeightLb: string | number | null;
  freightAutoDerived: boolean | null;
}

function parseFaqs(raw: unknown): Array<{ question: string; answer: string }> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{ question: string; answer: string }> = [];
  for (const entry of raw.slice(0, 12)) {
    const e = entry as { question?: unknown; answer?: unknown } | null;
    const question = cleanText(typeof e?.question === "string" ? e.question : "", 300);
    const answer = cleanText(typeof e?.answer === "string" ? e.answer : "", 1200);
    if (question && answer) out.push({ question, answer });
  }
  return out;
}

export type PublicFeedPath = "live_on_website";

/**
 * A former showroom / holding row that Mia certified and that has a mapped Woo product id plus a
 * successful woocommerce `channel_sync` row. Stage 4 QC: reported only ("awaiting promotion"),
 * never published by itself: the `channel_sync` success may come from an older showroom push, so
 * the row goes public only once a live Hub push promotes it to `phase_1`.
 */
export function isCertifiedPushedHolding(
  row: Pick<PublicCatalogRow, "miaApprovalStatus" | "wooProductId" | "wooSyncStatus" | "wooSyncedAt">,
): boolean {
  const mia = String(row.miaApprovalStatus ?? "").trim().toLowerCase() === "approved";
  const wooId = Number(String(row.wooProductId ?? "").trim());
  const mapped = Number.isInteger(wooId) && wooId > 0;
  const synced = String(row.wooSyncStatus ?? "").trim().toLowerCase() === "success" && row.wooSyncedAt != null;
  return mia && mapped && synced;
}

/** Which publish condition a row meets before data checks (null = not live on the website yet). */
export function publicFeedPath(row: PublicCatalogRow): PublicFeedPath | null {
  return isPhase1Launch(row.launchPhase) ? "live_on_website" : null;
}

export interface BuiltPublicItem {
  item: PublicCatalogItem | null;
  exclusion: FeedExclusion | null;
  standIn3dSuppressed: boolean;
}

/**
 * Fail-closed product video metadata resolver. Emits a complete `PublicVideo` only for live
 * `phase_1` rows with a public `https://` video URL, a public `https://` thumbnail URL, and a
 * valid ISO `uploadDate`.
 */
export function resolvePublicVideo(
  row: Pick<PublicCatalogRow, "launchPhase" | "videoUrl" | "productVideoMeta">,
  fallbackTitle: string,
  fallbackDescription: string,
): PublicVideo | null {
  if (!isPhase1Launch(row.launchPhase)) return null;
  if (!isPublicImageUrl(row.videoUrl)) return null;
  const rawMeta = row.productVideoMeta;
  if (!rawMeta || typeof rawMeta !== "object" || Array.isArray(rawMeta)) return null;
  const meta = rawMeta as Record<string, unknown>;
  const thumbnailUrl = typeof meta.thumbnailUrl === "string" ? meta.thumbnailUrl.trim() : "";
  if (!isPublicImageUrl(thumbnailUrl)) return null;
  const uploadDate = typeof meta.uploadDate === "string" ? meta.uploadDate.trim() : "";
  if (!isValidIsoDate(uploadDate)) return null;
  const name = cleanText(typeof meta.name === "string" ? meta.name : "", 200) || fallbackTitle;
  const description = cleanText(typeof meta.description === "string" ? meta.description : "", 2000) || fallbackDescription;
  const candidate: PublicVideo = {
    name,
    description,
    thumbnailUrl,
    uploadDate,
    contentUrl: row.videoUrl.trim(),
  };
  if (!isCompleteVideo(candidate)) return null;
  if (containsBannedBrandTerm([candidate.name, candidate.description, candidate.thumbnailUrl, candidate.contentUrl].join(" "))) {
    return null;
  }
  return candidate;
}

/** Pure: one DB row → a public item, or the reason it is excluded. */
export function toPublicCatalogItem(
  row: PublicCatalogRow,
  blockedSkus: ReadonlySet<string>,
  leadRules: LeadTimeRuleIndex = new Map(),
  /** Stage 4 QC: the family (Woo parent) SKU whose `family_sku` rule applies, when one does. */
  familySku: string | null = null,
): BuiltPublicItem {
  const sku = (row.wooSku?.trim() || row.globalSku).trim();
  const exclude = (reason: FeedExclusionReason): BuiltPublicItem => ({
    item: null,
    exclusion: { sku, reason },
    standIn3dSuppressed: false,
  });
  const title = cleanText(row.storefrontDisplayTitle?.trim() || row.productName, 200);

  if (isInternalTestSku(row.globalSku, [row.productName, row.storefrontDisplayTitle]) || isInternalTestSku(sku, [])) {
    return exclude("internal_test_sku");
  }
  // Phase 7 strict live gate: live on the website (phase_1) only. A certified holding row joins once
  // its live Hub push promotes it to phase_1. Anything else is "Not live on website yet".
  const path = publicFeedPath(row);
  if (!path) return exclude("not_sold_online");
  if (!title) return exclude("brand_text_leak");
  if (blockedSkus.has(row.globalSku.trim().toUpperCase())) return exclude("open_review_card");

  const price = posNum(row.aluminumMsrp);
  if (price == null) return exclude("no_price");

  const gallery = Array.isArray(row.galleryImageUrls) ? (row.galleryImageUrls as unknown[]) : [];
  const image = [row.fgcImageUrl, ...gallery.map((g) => (typeof g === "string" ? g : null))].find(isPublicImageUrl);
  if (!image) return exclude("no_image");

  const link = resolveProductLink(row.productUrl, row.slug);
  if (!link) return exclude("no_link");

  const isThirdParty = row.globalSku.toUpperCase().startsWith("3P-") || Boolean(row.vendorName?.trim());
  const vendor = normalizePublicVendorBrandName(cleanText(row.vendorName, 120));
  if (isThirdParty && !vendor) return exclude("brand_unresolved");
  const brand = isThirdParty ? vendor : STOREFRONT_BRAND_NAME;

  const curatedCopy = cleanText(row.marketingDescription, 4000) || cleanText(row.seoDescription, 4000);
  const description = curatedCopy || title;

  const net = resolveRosterNetDims({
    legacyLength: row.legacyLength,
    legacyDepth: row.legacyDepth,
    legacyHeight: row.legacyHeight,
    legacyWeight: row.legacyWeight,
    overallWidthIn: row.overallWidthIn,
    overallDepthIn: row.overallDepthIn,
    overallHeightIn: row.overallHeightIn,
    diameterIn: row.diameterIn,
    netWeightLbs: row.netWeightLbs,
    shipLengthIn: row.shipLengthIn,
    shipWidthIn: row.shipWidthIn,
    shipHeightIn: row.shipHeightIn,
    shipWeightLb: row.shipWeightLb,
    freightAutoDerived: row.freightAutoDerived,
    globalSku: row.globalSku,
  });
  const netDims: PublicDims = {
    lengthIn: feedDimIn(net.length),
    widthIn: feedDimIn(net.depth),
    heightIn: feedDimIn(net.height),
    weightLb: feedWeightLb(net.weight),
  };
  // Crated shipping dimensions only when the ship profile really is crated (never as a net size).
  const shipL = feedDimIn(row.shipLengthIn);
  const shipW = feedDimIn(row.shipWidthIn);
  const shipH = feedDimIn(row.shipHeightIn);
  const crated: PublicDims | null =
    net.basis === "crated" && shipL != null && shipW != null && shipH != null
      ? { lengthIn: shipL, widthIn: shipW, heightIn: shipH, weightLb: feedWeightLb(row.shipWeightLb) }
      : null;

  const wooId = posNum(row.wooProductId);
  const wooProductId = wooId != null && Number.isInteger(wooId) ? wooId : null;
  const standIn = wooProductId != null && STAND_IN_WOO_PRODUCT_IDS.has(wooProductId);

  const originKind: LeadTimeOriginKind = isThirdParty
    ? "third_party"
    : resolveLeadTimeOriginKind({
        globalSku: row.globalSku,
        vendorName: row.vendorName,
        productOrigin: row.productOrigin,
        productName: row.productName,
        collectionLabel: row.collectionLabel,
      });
  const lead = resolveLeadTime(
    { globalSku: row.globalSku, familySku, vendorName: isThirdParty ? vendor : null, originKind },
    leadRules,
  );

  const built: PublicCatalogItem = {
    sku,
    wooProductId,
    title,
    description,
    link,
    imageLink: image,
    priceUsd: price,
    brand,
    isThirdParty,
    collection: cleanText(row.collectionLabel, 120) || null,
    net: netDims,
    crated,
    faqs: parseFaqs(row.faqs),
    video: resolvePublicVideo(row, title, description),
    leadTime: {
      minBusinessDays: lead.minBusinessDays,
      maxBusinessDays: lead.maxBusinessDays,
      customerLabel: lead.customerLabel,
      originKind: lead.originKind,
    },
  };
  const everyText = [built.title, built.description, built.brand, built.collection ?? "", ...built.faqs.flatMap((f) => [f.question, f.answer])].join(" ");
  if (containsBannedBrandTerm(everyText)) return exclude("brand_text_leak");
  return { item: built, exclusion: null, standIn3dSuppressed: standIn };
}

export interface PublicCatalogView {
  items: PublicCatalogItem[];
  excluded: FeedExclusion[];
  standIn3dSuppressed: number;
}

/** Pure: apply the exclusion rules to the loaded rows (deterministic order, unique SKUs). */
export function buildPublicCatalogView(
  rows: readonly PublicCatalogRow[],
  blockedSkus: ReadonlySet<string>,
  leadRules: LeadTimeRuleIndex = new Map(),
): PublicCatalogView {
  const items: PublicCatalogItem[] = [];
  const excluded: FeedExclusion[] = [];
  const seen = new Set<string>();
  let standIn = 0;
  // Stage 4 QC: family_sku rules apply in the feeds too (same precedence as the Woo push and the
  // pull feed): the members of one Woo parent share the family rule of whichever member anchors it.
  const membersByWooParent = new Map<string, string[]>();
  for (const row of rows) {
    const parent = String(row.wooProductId ?? "").trim();
    if (!parent) continue;
    const list = membersByWooParent.get(parent) ?? [];
    list.push(row.globalSku);
    membersByWooParent.set(parent, list);
  }
  for (const row of rows) {
    if (row.archivedAt != null || row.isActive === false) continue;
    const parent = String(row.wooProductId ?? "").trim();
    const familySku = familyRuleSkuAmong(parent ? membersByWooParent.get(parent) ?? [row.globalSku] : [row.globalSku], leadRules);
    const built = toPublicCatalogItem(row, blockedSkus, leadRules, familySku);
    const key = (built.item?.sku ?? built.exclusion?.sku ?? row.globalSku).toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (built.item) {
      items.push(built.item);
      if (built.standIn3dSuppressed) standIn += 1;
    } else if (built.exclusion) {
      excluded.push(built.exclusion);
    }
  }
  items.sort((a, b) => a.sku.localeCompare(b.sku));
  excluded.sort((a, b) => a.sku.localeCompare(b.sku));
  return { items, excluded, standIn3dSuppressed: standIn };
}

/** Pure: SKUs with an open blocking review card (ADR-6.2). */
export function blockedSkusFromQueue(loaded: LoadedReviewQueue): Set<string> | null {
  if (loaded.status !== "ok") return null;
  const out = new Set<string>();
  for (const bucket of FEED_BLOCKING_REVIEW_BUCKETS) {
    for (const card of loaded.queue.cards[bucket]) out.add(card.globalSku.trim().toUpperCase());
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Loader (bounded, read-only, zero egress)                                   */
/* -------------------------------------------------------------------------- */

type FeedDb = ReturnType<typeof getDb>;

export async function loadPublicCatalogRows(db: FeedDb = getDb()): Promise<PublicCatalogRow[]> {
  const rows = await db
    .select({
      globalSku: ecommerce_listings.global_sku,
      wooSku: ecommerce_listings.woo_sku,
      productName: ecommerce_listings.product_name,
      storefrontDisplayTitle: ecommerce_listings.storefront_display_title,
      slug: ecommerce_listings.slug,
      productUrl: ecommerce_listings.product_url,
      collectionLabel: ecommerce_listings.collection_label,
      aluminumMsrp: ecommerce_listings.aluminum_msrp,
      launchPhase: ecommerce_listings.launch_phase,
      marketingDescription: ecommerce_listings.marketing_description,
      seoDescription: ecommerce_listings.seo_description,
      galleryImageUrls: ecommerce_listings.gallery_image_urls,
      faqs: ecommerce_listings.storefront_faqs_json,
      videoUrl: ecommerce_listings.product_video_url,
      productVideoMeta: sql<unknown>`${sku_mappings.attributes} -> 'product_video'`,
      isActive: ecommerce_listings.is_active,
      archivedAt: ecommerce_listings.archived_at,
      wooProductId: sku_mappings.woo_product_id,
      productOrigin: sku_mappings.product_origin,
      miaApprovalStatus: ecommerce_listings.mia_approval_status,
      model3dGlbUrl: ecommerce_listings.model_3d_glb_url,
      wooSyncStatus: channel_sync.status,
      wooSyncedAt: channel_sync.updated_at,
      vendorName: third_party_sources.vendor_name,
      fgcImageUrl: finished_goods_catalog.image_url,
      legacyLength: finished_goods_catalog.length,
      legacyDepth: finished_goods_catalog.depth,
      legacyHeight: finished_goods_catalog.height,
      legacyWeight: finished_goods_catalog.weight,
      overallWidthIn: finished_goods_catalog.overall_width_in,
      overallDepthIn: finished_goods_catalog.overall_depth_in,
      overallHeightIn: finished_goods_catalog.overall_height_in,
      diameterIn: finished_goods_catalog.diameter_in,
      netWeightLbs: finished_goods_catalog.net_weight_lbs,
      shipLengthIn: catalog_ship_profiles.length_in,
      shipWidthIn: catalog_ship_profiles.width_in,
      shipHeightIn: catalog_ship_profiles.height_in,
      shipWeightLb: catalog_ship_profiles.weight_lb,
      freightAutoDerived: catalog_ship_profiles.freight_auto_derived,
    })
    .from(ecommerce_listings)
    .leftJoin(sku_mappings, eq(sku_mappings.global_sku, ecommerce_listings.global_sku))
    .leftJoin(
      channel_sync,
      and(eq(channel_sync.global_sku, ecommerce_listings.global_sku), eq(channel_sync.channel, "woocommerce")),
    )
    .leftJoin(third_party_sources, eq(third_party_sources.global_sku, ecommerce_listings.global_sku))
    .leftJoin(finished_goods_catalog, eq(finished_goods_catalog.global_sku, ecommerce_listings.global_sku))
    .leftJoin(catalog_ship_profiles, eq(catalog_ship_profiles.global_sku, ecommerce_listings.global_sku))
    .where(and(isNull(ecommerce_listings.archived_at), eq(ecommerce_listings.is_active, true)))
    .orderBy(ecommerce_listings.product_name, ecommerce_listings.global_sku)
    .limit(PUBLIC_FEED_ROW_LIMIT);
  return rows as PublicCatalogRow[];
}

export type PublicCatalogLoad =
  | ({ status: "ok" } & PublicCatalogView)
  | { status: "unavailable" };

export type PublicCatalogDeps = {
  loadRows?: () => Promise<PublicCatalogRow[]>;
  loadQueue?: () => Promise<LoadedReviewQueue>;
  /** Phase 7: Lead-Time Studio rules (defaults only when absent or pre-0101). */
  loadLeadRules?: () => Promise<LeadTimeRuleIndex>;
};

async function defaultLeadRules(): Promise<LeadTimeRuleIndex> {
  return (await loadLeadTimeRules()).index;
}

/** Fail closed: when the review queue or the rows cannot be read, nothing is published. */
export async function loadPublicCatalog(deps: PublicCatalogDeps = {}): Promise<PublicCatalogLoad> {
  try {
    const [rows, queue, leadRules] = await Promise.all([
      (deps.loadRows ?? (() => loadPublicCatalogRows()))(),
      (deps.loadQueue ?? (() => loadReviewQueue()))(),
      (deps.loadLeadRules ?? (deps.loadRows ? async () => new Map() as LeadTimeRuleIndex : defaultLeadRules))().catch(
        () => new Map() as LeadTimeRuleIndex,
      ),
    ]);
    const blocked = blockedSkusFromQueue(queue);
    if (!blocked) return { status: "unavailable" };
    return { status: "ok", ...buildPublicCatalogView(rows, blocked, leadRules) };
  } catch {
    return { status: "unavailable" };
  }
}

/** Items sharing one Woo parent product (the JSON-LD `ProductGroup` variants). */
export function variantsForWooProduct(
  items: readonly PublicCatalogItem[],
  wooProductId: number,
): PublicCatalogItem[] {
  return items.filter((i) => i.wooProductId === wooProductId);
}

export function buildJsonLdForWooProduct(
  items: readonly PublicCatalogItem[],
  wooProductId: number,
): Record<string, unknown> | null {
  const variants = variantsForWooProduct(items, wooProductId);
  return variants.length > 0 ? buildEntityGraph(variants) : null;
}

/* -------------------------------------------------------------------------- */
/* Google Merchant XML (RSS 2.0, `g:` namespace)                              */
/* -------------------------------------------------------------------------- */

export function xmlEscape(raw: string): string {
  return raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function num(n: number): string {
  return String(Number(n.toFixed(2)));
}

function tag(name: string, value: string): string {
  return `      <${name}>${xmlEscape(value)}</${name}>`;
}

export function buildMerchantXml(
  items: readonly PublicCatalogItem[],
  opts: { env?: Record<string, string | undefined> } = {},
): string {
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">',
    "  <channel>",
    `    <title>${xmlEscape(STOREFRONT_BRAND_NAME)}</title>`,
    `    <link>${xmlEscape(`${STOREFRONT_ORIGIN}/`)}</link>`,
    `    <description>${xmlEscape(`${STOREFRONT_BRAND_NAME} made-to-order outdoor furniture`)}</description>`,
  ];
  void opts;
  for (const item of items) {
    const lead = itemLeadTime(item);
    const handling = { min: lead.minBusinessDays, max: lead.maxBusinessDays };
    const group = String(item.wooProductId ?? item.sku);
    lines.push("    <item>");
    lines.push(tag("g:id", item.sku));
    lines.push(tag("g:item_group_id", group));
    lines.push(tag("title", item.title));
    lines.push(tag("description", item.description));
    lines.push(tag("link", item.link));
    lines.push(tag("g:image_link", item.imageLink));
    if (isCompleteVideo(item.video)) lines.push(tag("g:video_link", item.video.contentUrl));
    lines.push(tag("g:condition", "new"));
    lines.push(tag("g:availability", "in_stock"));
    lines.push(tag("g:min_handling_time", String(handling.min)));
    lines.push(tag("g:max_handling_time", String(handling.max)));
    lines.push(tag("g:price", `${item.priceUsd.toFixed(2)} USD`));
    lines.push(tag("g:brand", item.brand));
    lines.push(tag("g:identifier_exists", "no"));
    if (item.collection) lines.push(tag("g:product_type", item.collection));
    const n = item.net;
    if (n.lengthIn != null) lines.push(tag("g:product_length", `${num(n.lengthIn)} in`));
    if (n.widthIn != null) lines.push(tag("g:product_width", `${num(n.widthIn)} in`));
    if (n.heightIn != null) lines.push(tag("g:product_height", `${num(n.heightIn)} in`));
    if (n.weightLb != null) lines.push(tag("g:product_weight", `${num(n.weightLb)} lb`));
    const c = item.crated;
    if (c) {
      if (c.lengthIn != null) lines.push(tag("g:shipping_length", `${num(c.lengthIn)} in`));
      if (c.widthIn != null) lines.push(tag("g:shipping_width", `${num(c.widthIn)} in`));
      if (c.heightIn != null) lines.push(tag("g:shipping_height", `${num(c.heightIn)} in`));
      if (c.weightLb != null) lines.push(tag("g:shipping_weight", `${num(c.weightLb)} lb`));
    }
    lines.push("    </item>");
  }
  lines.push("  </channel>", "</rss>", "");
  return lines.join("\n");
}

/* -------------------------------------------------------------------------- */
/* llms.txt / llms-full.txt (Markdown)                                        */
/* -------------------------------------------------------------------------- */

function groupByCollection(items: readonly PublicCatalogItem[]): Array<[string, PublicCatalogItem[]]> {
  const map = new Map<string, PublicCatalogItem[]>();
  for (const item of items) {
    const key = item.collection ?? "More furniture";
    map.set(key, [...(map.get(key) ?? []), item]);
  }
  return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

function dimsLine(n: PublicDims): string | null {
  const parts = [
    n.lengthIn != null ? `${num(n.lengthIn)}" W` : null,
    n.widthIn != null ? `${num(n.widthIn)}" D` : null,
    n.heightIn != null ? `${num(n.heightIn)}" H` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" x ") : null;
}

function showroomSection(): string[] {
  return [
    "## Showrooms",
    "",
    `- ${STOREFRONT_BRAND_NAME} Scottsdale: ${NAP.scottsdale.street}, ${NAP.scottsdale.locality}, ${NAP.scottsdale.region}`,
    `- ${STOREFRONT_BRAND_NAME} Solana Beach: ${NAP.solanaBeach.street}, ${NAP.solanaBeach.locality}`,
    `- Phone: ${NAP.phoneDisplay}`,
    "",
  ];
}

function aboutSection(env?: Record<string, string | undefined>): string[] {
  const inHouse = merchantHandlingDays(env, null, "in_house");
  const thirdParty = merchantHandlingDays(env, null, "third_party");
  return [
    `# ${STOREFRONT_BRAND_NAME}`,
    "",
    `> ${STOREFRONT_BRAND_NAME} designs and builds made-to-order outdoor furniture, sold online at ${STOREFRONT_ORIGIN} and through two showrooms.`,
    "",
    "## About",
    "",
    `${STOREFRONT_BRAND_NAME} furniture is made to order. Each piece is built after the order is placed, so the ship date depends on the build queue rather than on shelf stock. Furniture built by ${STOREFRONT_BRAND_NAME} typically ships in ${inHouse.min}–${inHouse.max} business days (about 6–8 weeks). Partner-brand pieces typically ship in ${thirdParty.max} business days. Each product below lists its own build and ship window.`,
    "",
    "Prices on the website are in US dollars and are shown before sales tax. The sizes listed for each product are the size of the finished furniture. Shipping crates are larger than the furniture inside them, and crate sizes are listed separately for freight only.",
    "",
    "Large pieces ship by freight carrier. Customers who prefer to collect an order can arrange factory will-call in Phoenix. For help choosing a size, finish or layout, call or visit a showroom.",
    "",
    "How to order: choose a product on the website, pick the size and finish, and check out online, or call a showroom and a design specialist will place the order with you. Orders are confirmed by email with the expected build and ship window, and the team stays in touch until the furniture is delivered.",
    "",
    "Questions about sizes, materials, finishes, delivery or pickup are welcome by phone or in person at either showroom. The product list below shows the current online catalog with prices before tax and the size of each finished piece.",
    "",
    ...showroomSection(),
  ];
}

export function buildLlmsTxt(
  items: readonly PublicCatalogItem[],
  opts: { env?: Record<string, string | undefined> } = {},
): string {
  const lines = aboutSection(opts.env);
  lines.push("## Collections", "");
  for (const [collection, group] of groupByCollection(items)) {
    lines.push(`### ${collection}`, "");
    for (const item of group.slice(0, 12)) {
      lines.push(
        `- [${item.title}](${item.link}): ${item.brand}, $${item.priceUsd.toFixed(2)}, ${itemLeadTime(item).customerLabel}`,
      );
    }
    if (group.length > 12) lines.push(`- ...and ${group.length - 12} more in this collection.`);
    lines.push("");
  }
  lines.push(
    "## Optional",
    "",
    `- [Full product list](${STOREFRONT_ORIGIN}/llms-full.txt): every product with its description, net size and price.`,
    `- [Website](${STOREFRONT_ORIGIN}/): browse and order online.`,
    "",
  );
  return lines.join("\n");
}

export function buildLlmsFullTxt(
  items: readonly PublicCatalogItem[],
  opts: { env?: Record<string, string | undefined> } = {},
): string {
  const lines = aboutSection(opts.env);
  lines.push("## Products", "");
  for (const [collection, group] of groupByCollection(items)) {
    lines.push(`### ${collection}`, "");
    for (const item of group) {
      lines.push(`#### ${item.title}`, "");
      lines.push(`- Link: ${item.link}`);
      lines.push(`- Brand: ${item.brand}`);
      lines.push(`- Price (USD, before tax): ${item.priceUsd.toFixed(2)}`);
      const lead = itemLeadTime(item);
      lines.push(`- Build and ship time: ${lead.customerLabel} (${formatBusinessDays(lead)})`);
      const size = dimsLine(item.net);
      if (size) lines.push(`- Size of the furniture: ${size}`);
      if (item.net.weightLb != null) lines.push(`- Furniture weight: ${num(item.net.weightLb)} lb`);
      lines.push("", item.description, "");
    }
  }
  return lines.join("\n");
}

/* -------------------------------------------------------------------------- */
/* Internal diagnostics (staff only; never public)                            */
/* -------------------------------------------------------------------------- */

export type FeedsDiagnostics = {
  status: "ok";
  mode: AllEoMode;
  ready: number;
  excluded: number;
  excludedByReason: Partial<Record<FeedExclusionReason, number>>;
  excludedList: FeedExclusion[];
  standIn3dSuppressed: number;
  seo: { open: number; hardBlocks: number; byCode: Partial<Record<SentinelCheckCode, number>> } | null;
  attribution: { status: "ok"; rows: number } | { status: "pending_migration" } | { status: "unavailable" };
};

export type FeedsDiagnosticsResult = FeedsDiagnostics | { status: "unavailable" };

export function summarizeExclusions(excluded: readonly FeedExclusion[]): Partial<Record<FeedExclusionReason, number>> {
  const out: Partial<Record<FeedExclusionReason, number>> = {};
  for (const e of excluded) out[e.reason] = (out[e.reason] ?? 0) + 1;
  return out;
}

async function loadSeoCounts(db: FeedDb): Promise<FeedsDiagnostics["seo"]> {
  try {
    const rows = await db
      .select({ code: sentinel_issues.check_code, n: sql<number>`count(*)::int` })
      .from(sentinel_issues)
      .where(
        and(
          eq(sentinel_issues.status, "open"),
          inArray(sentinel_issues.check_code, [...ALL_EO_SENTINEL_CHECK_CODES]),
        ),
      )
      .groupBy(sentinel_issues.check_code)
      .limit(20);
    const byCode: Partial<Record<SentinelCheckCode, number>> = {};
    let open = 0;
    let hardBlocks = 0;
    for (const r of rows) {
      const code = r.code as SentinelCheckCode;
      byCode[code] = r.n;
      open += r.n;
      if (SENTINEL_HARD_BLOCK_CHECK_CODES.has(code)) hardBlocks += r.n;
    }
    return { open, hardBlocks, byCode };
  } catch {
    return null;
  }
}

async function loadAttributionCount(db: FeedDb): Promise<FeedsDiagnostics["attribution"]> {
  try {
    const ready = await probeAttributionTable(db);
    if (ready === "pending_migration") return { status: "pending_migration" };
    if (ready !== "ready") return { status: "unavailable" };
    const [row] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(hub_attribution_shadow_log)
      .limit(1);
    return { status: "ok", rows: row?.n ?? 0 };
  } catch (error) {
    return describeRosterLoadFailure(error).code === "schema_drift"
      ? { status: "pending_migration" }
      : { status: "unavailable" };
  }
}

export async function loadFeedsDiagnostics(
  deps: PublicCatalogDeps & { db?: FeedDb; env?: Record<string, string | undefined> } = {},
): Promise<FeedsDiagnosticsResult> {
  const loaded = await loadPublicCatalog(deps);
  if (loaded.status !== "ok") return { status: "unavailable" };
  let db: FeedDb | null = null;
  try {
    db = deps.db ?? getDb();
  } catch {
    db = null;
  }
  const [seo, attribution] = db
    ? await Promise.all([loadSeoCounts(db), loadAttributionCount(db)])
    : [null, { status: "unavailable" } as const];
  return {
    status: "ok",
    mode: allEoMode(deps.env),
    ready: loaded.items.length,
    excluded: loaded.excluded.length,
    excludedByReason: summarizeExclusions(loaded.excluded),
    excludedList: loaded.excluded.slice(0, DIAGNOSTICS_EXCLUDED_LIST_LIMIT),
    standIn3dSuppressed: loaded.standIn3dSuppressed,
    seo,
    attribution,
  };
}

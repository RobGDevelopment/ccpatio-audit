/**
 * Phase 4 catalog review queue (docs/plans/FINAL_VERIFIED_BUILD_PLAN.md §4.2 ADR-4.3 / ADR-4.4).
 *
 * One queue service, two surfaces, one audit trail:
 * - Hub truth: bounded, read-only Drizzle reads of `ecommerce_listings` + `finished_goods_catalog`
 *   + `catalog_ship_profiles`.
 * - Website truth: `loadCachedHarvestTruth()` (the local harvest file, else the committed
 *   `snapshots/three-way-harvest.snapshot.json`). ZERO live WooCommerce HTTP.
 * - Comparison math comes only from the existing pure helpers (`shouldRegenerateSeoDescription`,
 *   `isLegacyTruncatedSeoDescription`, `generateCleanSeoMetadata`, `wooDimsLookCrated`,
 *   `netSideFromCratedIn`, `resolveRosterNetDims`).
 *
 * Decisions: `canApproveCatalogProducts` on the VERIFIED identity, `assertNoPriceFieldsInDecision`
 * on every payload and audit state (the 3 price buckets record a decision only, never a price),
 * `operator_locked_fields` → 409, `casToken = sha256(before)` → 409, one `portal_audit_log` row per
 * card (`action_type = "catalog_review_decision"`) sharing one `batch_id`, so the existing
 * `undoPortalAuditBatch` reverses the batch. Only the Hub SEO bucket changes Hub data (a CAS update
 * of `seo_description`); push-time buckets are marked for the next website push and nothing calls
 * WooCommerce while `assertCatalogWriteAllowed()` reports Practice mode (nor in live mode: this
 * module has no website client at all).
 */
import { createHash } from "node:crypto";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { isPartnerPrincipalForInternalRoutes } from "@/lib/internal-route-guard";
import { assertCatalogWriteAllowed, type CatalogWriteDecision } from "@/server/catalog/publish-guard";
import { getDb } from "@/server/db/client";
import {
  catalog_ship_profiles,
  ecommerce_listings,
  finished_goods_catalog,
  portal_audit_log,
} from "@/server/db/schema";
import {
  netSideFromCratedIn,
  resolveRosterNetDims,
  wooDimsLookCrated,
} from "@/server/ecommerce/build-dims";
import { canApproveCatalogProducts } from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  createPortalAuditBatchId,
  resolvePortalActorLabel,
  undoPortalAuditBatch,
  writePortalAuditEntry,
} from "@/server/ecommerce/portal-audit-log";
import {
  assertNoPriceFieldsInDecision,
  generateCleanFriendlyProductName,
  generateCleanSeoMetadata,
  isLegacyTruncatedSeoDescription,
  isThirdPartyBrandProduct,
  PriceMutationForbiddenError,
  SEO_DESCRIPTION_MIN,
  SEO_DESCRIPTION_TARGET_MAX,
  shouldRegenerateSeoDescription,
  stripHtmlToPlainText,
} from "@/server/ecommerce/three-way-catalog-truth";
import { loadCachedHarvestTruth } from "@/server/ecommerce/three-way-harvest-store";

/* -------------------------------------------------------------------------- */
/* Buckets, flags, decisions                                                  */
/* -------------------------------------------------------------------------- */

export type ReviewBucket =
  | "seo_hub_truncated" // 206, batch, Hub-applied
  | "seo_woo_blank" // 10, batch, push-time
  | "seo_woo_ellipsis" // 39, informational
  | "body_copy_duplicate" // 2 groups, individual
  | "msrp_blank_aluminum" // 11, individual, record-only
  | "price_rounding" // 19 (<= $28), batch record-only
  | "price_major" // 4 (>= $90), individual record-only
  | "dims_site_crate" // 38 (section a), batch, push-time
  | "dims_crate_plus4" // 24 of 34, batch, push-time
  | "dims_height_plus4" // 7 of 34, individual
  | "dims_typo"; // 3 of 34, individual

export const REVIEW_BUCKETS: readonly ReviewBucket[] = [
  "seo_hub_truncated",
  "seo_woo_blank",
  "seo_woo_ellipsis",
  "body_copy_duplicate",
  "msrp_blank_aluminum",
  "price_rounding",
  "price_major",
  "dims_site_crate",
  "dims_crate_plus4",
  "dims_height_plus4",
  "dims_typo",
];

export const BATCH_ELIGIBLE: ReadonlySet<ReviewBucket> = new Set<ReviewBucket>([
  "seo_hub_truncated",
  "seo_woo_blank",
  "price_rounding",
  "dims_site_crate",
  "dims_crate_plus4",
]);

/** Price buckets record a decision only; they never write a price (ADR-4.2 price decision). */
export const RECORD_ONLY_BUCKETS: ReadonlySet<ReviewBucket> = new Set<ReviewBucket>([
  "msrp_blank_aluminum",
  "price_rounding",
  "price_major",
]);

/** Shown for context only; fixed by the Hub SEO bucket once pushed. */
export const INFORMATIONAL_BUCKETS: ReadonlySet<ReviewBucket> = new Set<ReviewBucket>(["seo_woo_ellipsis"]);

/** Website-side changes that ride the next supervised website push (never sent from the deck). */
export const PUSH_TIME_BUCKETS: ReadonlySet<ReviewBucket> = new Set<ReviewBucket>([
  "seo_woo_blank",
  "dims_site_crate",
  "dims_crate_plus4",
  "dims_height_plus4",
  "dims_typo",
]);

export const PRICE_ROUNDING_MAX_GAP = 28;
export const MAX_DECISION_CARDS = 25;
export const MAX_CARDS_PAGE = 25;
export const REVIEW_DECISION_ACTION_TYPE = "catalog_review_decision";
export const HUB_REVIEW_ROW_LIMIT = 3000;
export const DECIDED_ROW_LIMIT = 5000;

export function isReviewBucket(value: unknown): value is ReviewBucket {
  return typeof value === "string" && (REVIEW_BUCKETS as readonly string[]).includes(value);
}

export type ReviewDeckWritesMode = "on" | "readonly";

/** `REVIEW_DECK_WRITES`: only the exact (trimmed, case-insensitive) value `on` accepts decisions. */
export function reviewDeckWritesMode(
  env: Record<string, string | undefined> = process.env,
): ReviewDeckWritesMode {
  return env.REVIEW_DECK_WRITES?.trim().toLowerCase() === "on" ? "on" : "readonly";
}

export type ReviewDecision = "approve" | "reject" | "hold" | "website_right" | "hub_right" | "needs_rob";

const PRICE_DECISIONS: readonly ReviewDecision[] = ["website_right", "hub_right", "needs_rob", "hold"];
const CONTENT_DECISIONS: readonly ReviewDecision[] = ["approve", "reject", "hold"];

export function decisionsForBucket(bucket: ReviewBucket): readonly ReviewDecision[] {
  if (INFORMATIONAL_BUCKETS.has(bucket)) return [];
  return RECORD_ONLY_BUCKETS.has(bucket) ? PRICE_DECISIONS : CONTENT_DECISIONS;
}

export type PriceGapKind = "none" | "rounding" | "major";

/** Rounding gaps are at most $28; anything larger is a major gap reviewed one by one. */
export function priceGapKind(hub: number | null, site: number | null): PriceGapKind {
  if (hub == null || site == null) return "none";
  const gap = Math.abs(hub - site);
  if (gap < 0.01) return "none";
  return gap <= PRICE_ROUNDING_MAX_GAP ? "rounding" : "major";
}

/* -------------------------------------------------------------------------- */
/* Cards                                                                      */
/* -------------------------------------------------------------------------- */

export interface ReviewCard {
  /** `${bucket}:${globalSku}:${field}` — matches the `${globalSku}::${field}` edit key shape. */
  cardId: string;
  bucket: ReviewBucket;
  globalSku: string;
  field: string;
  before: unknown;
  proposed: unknown;
  liveValue: unknown | null;
  operatorLocked: boolean;
  /** sha256(before) — compare-and-set on decide. */
  casToken: string;
  listingId: string | null;
  title: string;
  /** Display helpers (pure, client-safe). */
  meta: {
    proposedChars?: number;
    proposedEllipsis?: boolean;
    priceGap?: number;
    priceGapKind?: PriceGapKind;
    netDims?: string | null;
    crateDims?: string | null;
    groupSkus?: string[];
  };
}

export interface ReviewDecisionInput {
  bucket: ReviewBucket;
  /** More than one only for BATCH_ELIGIBLE buckets. */
  cardIds: string[];
  decision: ReviewDecision;
  note?: string;
  casTokens: Record<string, string>;
}

function stableStringify(value: unknown): string {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

export function reviewCasToken(before: unknown): string {
  return createHash("sha256").update(stableStringify(before ?? null)).digest("hex");
}

export function reviewCardId(bucket: ReviewBucket, globalSku: string, field: string): string {
  return `${bucket}:${globalSku}:${field}`;
}

export function bucketOfCardId(cardId: string): ReviewBucket | null {
  const head = String(cardId ?? "").split(":")[0];
  return isReviewBucket(head) ? head : null;
}

/* -------------------------------------------------------------------------- */
/* Inputs                                                                     */
/* -------------------------------------------------------------------------- */

type Dims3 = [number, number, number];

export interface HubReviewRow {
  listingId: string;
  globalSku: string;
  wooSku: string | null;
  productName: string;
  storefrontDisplayTitle: string | null;
  slug: string | null;
  collectionLabel: string | null;
  drawingSection: string | null;
  productArchetype: string | null;
  marketingDescription: string | null;
  seoDescription: string | null;
  aluminumMsrp: string | number | null;
  /** `ecommerce_listings.is_active` (0084 soft-inactive twin flag); omitted/null counts as active. */
  isActive?: boolean | null;
  operatorLockedFields: string[];
  overallWidthIn: string | number | null;
  overallDepthIn: string | number | null;
  overallHeightIn: string | number | null;
  diameterIn: string | number | null;
  legacyLength: string | null;
  legacyDepth: string | null;
  legacyHeight: string | null;
  shipLengthIn: string | number | null;
  shipWidthIn: string | number | null;
  shipHeightIn: string | number | null;
  freightAutoDerived: boolean | null;
}

export interface SiteReviewItem {
  globalSku: string;
  name: string | null;
  price: number | null;
  dims: Dims3 | null;
  bodyText: string | null;
  seoDescription?: string | null;
  /** Set only for SKUs present in the scheduled snapshot: the Woo product page this SKU belongs to. */
  seoGroupKey?: string;
  /** True when this SKU is the parent product itself (or an untagged snapshot row). */
  seoIsParent?: boolean;
}

/** One Woo product page in the snapshot: the description shown on it decides its SEO card. */
interface SnapshotSeoGroup {
  description: string | null;
}

export type ReviewSiteTruthSource = "harvest" | "snapshot";
const WOO_SITE_TRUTH_SNAPSHOT_ACTION = "woo_site_truth_snapshot";
export const SNAPSHOT_MAX_AGE_MS = 36 * 60 * 60 * 1000;
/**
 * Share of Woo parent products that must carry a Rank Math description before the website SEO
 * buckets open. A sanity guard against an empty or broken REST meta read, not a quality target.
 */
const SNAPSHOT_PARENT_SEO_COVERAGE_THRESHOLD = 0.5;
/**
 * Snapshot rows written before items carried parent tags cannot be measured per parent, so they
 * keep the earlier all-SKU rule. An older row therefore never opens a gate it kept shut before.
 */
const UNTAGGED_SNAPSHOT_SEO_COVERAGE_THRESHOLD = 0.8;

export interface WooSiteTruthSnapshotItem {
  sku: string;
  regular_price?: string | number | null;
  rank_math_description?: string | null;
  /** Woo product id (parents) or variation id (variations). Absent on older rows. */
  woo_id?: number | null;
  /** Woo parent product id for a variation; 0 or null for a parent. Absent on older rows. */
  parent_id?: number | null;
  /** Absent on older rows, which are then read as untagged. */
  is_variation?: boolean;
}

export interface WooSiteTruthSnapshotPayload {
  generatedAt: string | null;
  items: WooSiteTruthSnapshotItem[];
}

export function resolveReviewSiteTruthSource(
  env: Record<string, string | undefined> = process.env,
): ReviewSiteTruthSource {
  return env.REVIEW_SITE_TRUTH_SOURCE?.trim().toLowerCase() === "snapshot" ? "snapshot" : "harvest";
}

function isSiteTruthSnapshotFresh(
  generatedAt: string | null | undefined,
  nowMs: number = Date.now(),
  maxAgeMs: number = SNAPSHOT_MAX_AGE_MS,
): boolean {
  if (!generatedAt) return false;
  const ts = new Date(generatedAt).getTime();
  if (!Number.isFinite(ts)) return false;
  return nowMs - ts <= maxAgeMs;
}

export interface SiteTruth {
  items: Map<string, SiteReviewItem>;
  /** The harvest snapshot carries no website meta descriptions; those 2 buckets wait for it. */
  seoMetaAvailable: boolean;
  generatedAt: string | null;
  /** Snapshot product pages keyed by `SiteReviewItem.seoGroupKey`; absent for harvest truth. */
  seoGroups?: ReadonlyMap<string, SnapshotSeoGroup>;
}

type HarvestTruth = NonNullable<ReturnType<typeof loadCachedHarvestTruth>>;

function posNum(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = Number(String(v).replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** `36" × 36" × 42"` / `36.00" W × 36.00" D × 42.00" H` → [36, 36, 42]. */
export function parseDimsText(raw: unknown): Dims3 | null {
  if (raw == null) return null;
  if (typeof raw === "object" && !Array.isArray(raw)) {
    const o = raw as Record<string, unknown>;
    const l = posNum(o.length);
    const w = posNum(o.width);
    const h = posNum(o.height);
    return l != null && w != null && h != null ? [l, w, h] : null;
  }
  const nums = String(raw).match(/\d+(?:\.\d+)?/g);
  if (!nums || nums.length < 3) return null;
  const out = nums.slice(0, 3).map(Number);
  return out.every((n) => Number.isFinite(n) && n > 0) ? (out as Dims3) : null;
}

const near = (a: number, b: number) => Math.abs(a - b) <= 0.51;

function sameFootprint(a: [number, number], b: [number, number]): boolean {
  return (near(a[0], b[0]) && near(a[1], b[1])) || (near(a[0], b[1]) && near(a[1], b[0]));
}

function sameDims(a: Dims3, b: Dims3): boolean {
  return sameFootprint([a[0], a[1]], [b[0], b[1]]) && near(a[2], b[2]);
}

export function formatDims(d: Dims3 | null): string | null {
  if (!d) return null;
  const n = (x: number) => (x % 1 === 0 ? String(x) : String(Number(x.toFixed(2))));
  return `${n(d[0])}" × ${n(d[1])}" × ${n(d[2])}"`;
}

function textOrNull(v: unknown): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  return s || null;
}

/** Website-side values per SKU from the cached harvest (read-only file / committed snapshot). */
export function siteTruthFromHarvest(harvest: HarvestTruth | null): SiteTruth {
  const items = new Map<string, SiteReviewItem>();
  const get = (sku: string): SiteReviewItem => {
    const key = sku.trim().toUpperCase();
    let item = items.get(key);
    if (!item) {
      item = { globalSku: key, name: null, price: null, dims: null, bodyText: null };
      items.set(key, item);
    }
    return item;
  };
  for (const row of harvest?.tab3CatalogRows ?? []) {
    if (!row?.globalSku) continue;
    const item = get(row.globalSku);
    if (item.price == null) item.price = posNum(row.livePrice);
  }
  for (const c of harvest?.tab2Conflicts ?? []) {
    if (!c?.globalSku) continue;
    const item = get(c.globalSku);
    const website = c.liveValue ?? c.stagingValue;
    if (c.field === "dimensions") item.dims = item.dims ?? parseDimsText(website);
    if (c.field === "marketing_description") item.bodyText = item.bodyText ?? textOrNull(website);
    if (c.readOnlyPrices && item.price == null) item.price = posNum(c.readOnlyPrices.livePrice);
  }
  return { items, seoMetaAvailable: false, generatedAt: harvest?.generatedAt ?? null };
}

function positiveIdOrNull(raw: unknown): number | null {
  return typeof raw === "number" && Number.isInteger(raw) && raw > 0 ? raw : null;
}

type SnapshotIdentity = { groupKey: string; isParent: boolean };

/**
 * The Woo product page a tagged snapshot row belongs to: a parent groups under its own id, a
 * variation under its parent's id. Null when the row does not carry a complete, valid tag.
 */
function taggedSnapshotIdentity(row: WooSiteTruthSnapshotItem): SnapshotIdentity | null {
  if (typeof row.is_variation !== "boolean") return null;
  if (row.is_variation) {
    const parentId = positiveIdOrNull(row.parent_id);
    return parentId === null ? null : { groupKey: `woo:${parentId}`, isParent: false };
  }
  const ownId = positiveIdOrNull(row.woo_id);
  const parentIdBlank = row.parent_id == null || row.parent_id === 0;
  return ownId === null || !parentIdBlank ? null : { groupKey: `woo:${ownId}`, isParent: true };
}

type SnapshotSkuEntry = SnapshotIdentity & { sku: string; description: string | null };

/**
 * Website-side values per SKU from the scheduled WooCommerce snapshot row, layered onto harvest truth.
 *
 * A payload is read as parent-tagged only when every row carries a valid tag. Then SEO coverage is
 * measured across parent products only (variations share the parent's product page) and must reach
 * 50%. Any other payload (rows written before the tags existed, or a partly tagged row) is read
 * conservatively as untagged: each SKU is its own product page and the earlier all-SKU 80% rule
 * applies, so such a row can never open a gate it kept shut before.
 */
export function siteTruthFromSnapshot(
  snapshot: WooSiteTruthSnapshotPayload | null,
  baseHarvest?: SiteTruth | null,
): SiteTruth {
  const items = new Map<string, SiteReviewItem>();
  if (baseHarvest) {
    for (const [key, item] of baseHarvest.items) {
      items.set(key, { ...item });
    }
  }
  const rows = (snapshot?.items ?? []).filter(
    (row): row is WooSiteTruthSnapshotItem =>
      typeof row?.sku === "string" && row.sku.trim().length > 0,
  );
  const tagged = rows.length > 0 && rows.every((row) => taggedSnapshotIdentity(row) !== null);

  const snapshotSkus = new Map<string, SnapshotSkuEntry>();
  for (const row of rows) {
    const key = row.sku.trim().toUpperCase();
    const price = posNum(row.regular_price);
    const seoDesc = textOrNull(row.rank_math_description);
    const seen = snapshotSkus.get(key);
    if (!seen) {
      const identity = tagged
        ? (taggedSnapshotIdentity(row) as SnapshotIdentity)
        : { groupKey: `sku:${key}`, isParent: true };
      snapshotSkus.set(key, { ...identity, sku: key, description: seoDesc });
    } else if (seoDesc && !seen.description) {
      seen.description = seoDesc;
    }
    const prev = items.get(key);
    if (!prev) {
      items.set(key, {
        globalSku: key,
        name: null,
        price,
        dims: null,
        bodyText: null,
        seoDescription: seoDesc,
      });
    } else if (!seen) {
      // Layer snapshot price & SEO description onto harvest truth while preserving dims & bodyText.
      if (price != null) prev.price = price;
      if (seoDesc != null) prev.seoDescription = seoDesc;
    } else {
      if (prev.price == null) prev.price = price;
      if (!prev.seoDescription && seoDesc) prev.seoDescription = seoDesc;
    }
  }

  // A product page shows its parent's description. Without the parent row, the first variation
  // (by SKU) that carries one stands in.
  const seoGroups = new Map<string, SnapshotSeoGroup>();
  const entries = [...snapshotSkus.values()].sort((a, b) => a.sku.localeCompare(b.sku));
  for (const entry of entries) {
    if (!entry.isParent) continue;
    const group = seoGroups.get(entry.groupKey);
    if (!group) seoGroups.set(entry.groupKey, { description: entry.description });
    else if (!group.description && entry.description) group.description = entry.description;
  }
  const parentPages = new Set(seoGroups.keys());
  for (const entry of entries) {
    if (entry.isParent || parentPages.has(entry.groupKey)) continue;
    const group = seoGroups.get(entry.groupKey);
    if (!group) seoGroups.set(entry.groupKey, { description: entry.description });
    else if (!group.description && entry.description) group.description = entry.description;
  }

  let parents = 0;
  let parentsWithDescription = 0;
  for (const entry of entries) {
    const item = items.get(entry.sku);
    if (item) {
      item.seoGroupKey = entry.groupKey;
      item.seoIsParent = entry.isParent;
      const inherited = seoGroups.get(entry.groupKey)?.description ?? null;
      if (!entry.isParent && !textOrNull(item.seoDescription) && inherited) {
        item.seoDescription = inherited;
      }
    }
    if (entry.isParent) {
      parents += 1;
      if (entry.description) parentsWithDescription += 1;
    }
  }
  const threshold = tagged
    ? SNAPSHOT_PARENT_SEO_COVERAGE_THRESHOLD
    : UNTAGGED_SNAPSHOT_SEO_COVERAGE_THRESHOLD;
  const seoMetaAvailable = parents > 0 && parentsWithDescription / parents >= threshold;
  return {
    items,
    seoMetaAvailable,
    generatedAt: snapshot?.generatedAt ?? null,
    seoGroups,
  };
}

function proposeSeoDescription(row: HubReviewRow): string {
  const name = generateCleanFriendlyProductName(row.storefrontDisplayTitle ?? row.productName, [
    row.productName,
    row.globalSku,
  ]);
  const third = isThirdPartyBrandProduct({
    globalSku: row.globalSku,
    productName: name.cleanTitle,
    collectionLabel: row.collectionLabel,
  });
  return generateCleanSeoMetadata({
    cleanTitle: name.cleanTitle || row.productName,
    collectionLabel: row.collectionLabel,
    drawingSection: row.drawingSection,
    productArchetype: row.productArchetype,
    marketingDescription: row.marketingDescription,
    isThirdParty: third.isThirdParty,
    globalSku: row.globalSku,
    existingSlug: row.slug,
  }).seoDescription;
}

function hubNetDims(row: HubReviewRow): { net: Dims3 | null; netText: string | null; basis: "net" | "crated" } {
  const resolved = resolveRosterNetDims({
    legacyLength: row.legacyLength,
    legacyDepth: row.legacyDepth,
    legacyHeight: row.legacyHeight,
    overallWidthIn: row.overallWidthIn,
    overallDepthIn: row.overallDepthIn,
    overallHeightIn: row.overallHeightIn,
    diameterIn: row.diameterIn,
    shipLengthIn: row.shipLengthIn,
    shipWidthIn: row.shipWidthIn,
    shipHeightIn: row.shipHeightIn,
    freightAutoDerived: row.freightAutoDerived,
    globalSku: row.globalSku,
  });
  const net = parseDimsText([resolved.length, resolved.depth, resolved.height].join(" "));
  return { net, netText: formatDims(net), basis: resolved.basis };
}

function hubBuildDims(row: HubReviewRow): Dims3 | null {
  const w = posNum(row.overallWidthIn) ?? posNum(row.diameterIn);
  const d = posNum(row.overallDepthIn) ?? posNum(row.diameterIn);
  const h = posNum(row.overallHeightIn);
  return w != null && d != null && h != null ? [w, d, h] : null;
}

/** Size-mismatch class for website vs Hub build size (null when they match). */
export function classifySizeMismatch(site: Dims3, build: Dims3): "dims_crate_plus4" | "dims_height_plus4" | "dims_typo" | null {
  if (sameDims(site, build)) return null;
  const pad = 4;
  if (sameFootprint([site[0], site[1]], [build[0] + pad, build[1] + pad])) return "dims_crate_plus4";
  if (sameFootprint([site[0], site[1]], [build[0], build[1]]) && near(site[2], build[2] + pad)) {
    return "dims_height_plus4";
  }
  return "dims_typo";
}

export type ReviewQueue = {
  cards: Record<ReviewBucket, ReviewCard[]>;
  available: Record<ReviewBucket, boolean>;
};

function emptyBuckets<T>(make: () => T): Record<ReviewBucket, T> {
  return Object.fromEntries(REVIEW_BUCKETS.map((b) => [b, make()])) as Record<ReviewBucket, T>;
}

function makeCard(input: Omit<ReviewCard, "cardId" | "casToken">): ReviewCard {
  return {
    ...input,
    cardId: reviewCardId(input.bucket, input.globalSku, input.field),
    casToken: reviewCasToken(input.before),
  };
}

type SeoCardCandidate = {
  row: HubReviewRow;
  sku: string;
  title: string;
  locked: ReadonlySet<string>;
  isParent: boolean;
  siteSeo: string | null;
};

/**
 * Which Hub row carries the single SEO card for a Woo product page: the row mapped to the parent
 * product wins; when only variations map to Hub rows, the lead variation (first by SKU) does.
 */
function preferSeoCandidate(next: SeoCardCandidate, held: SeoCardCandidate): boolean {
  if (next.isParent !== held.isParent) return next.isParent;
  return next.sku.localeCompare(held.sku) < 0;
}

/** Pure: Hub rows + website truth → cards per bucket. Re-implements no comparison math. */
export function buildReviewQueue(input: {
  hubRows: readonly HubReviewRow[];
  site: SiteTruth;
  decidedKeys?: ReadonlySet<string>;
}): ReviewQueue {
  const cards = emptyBuckets<ReviewCard[]>(() => []);
  const available = emptyBuckets<boolean>(() => true);
  available.seo_woo_blank = input.site.seoMetaAvailable;
  available.seo_woo_ellipsis = input.site.seoMetaAvailable;
  // A harvest without website prices cannot prove "no price gaps": those lists wait for the next
  // read-only website check instead of showing an empty (falsely clean) list.
  // "Blank Hub Aluminum MSRP" is a HUB fact (`aluminum_msrp` blank on an active, website-linked
  // listing), so it is always available and never waits for website data (Stage 4 R2).
  const sitePricesAvailable = [...input.site.items.values()].some((i) => i.price != null);
  available.msrp_blank_aluminum = true;
  available.price_rounding = sitePricesAvailable;
  available.price_major = sitePricesAvailable;

  const seen = new Set<string>();
  const seoCandidates = new Map<string, SeoCardCandidate>();
  for (const row of input.hubRows) {
    const sku = row.globalSku.trim().toUpperCase();
    if (!sku || seen.has(sku)) continue;
    seen.add(sku);
    const locked = new Set(row.operatorLockedFields.map(String));
    const title = row.storefrontDisplayTitle?.trim() || row.productName || sku;

    // (b) Hub descriptions cut off with "..."
    if (isLegacyTruncatedSeoDescription(row.seoDescription) && shouldRegenerateSeoDescription(row.seoDescription)) {
      const proposed = proposeSeoDescription(row);
      cards.seo_hub_truncated.push(
        makeCard({
          bucket: "seo_hub_truncated",
          globalSku: sku,
          field: "seo_description",
          before: row.seoDescription,
          proposed,
          liveValue: null,
          operatorLocked: locked.has("seo_description"),
          listingId: row.listingId,
          title,
          meta: {
            proposedChars: proposed.length,
            proposedEllipsis: isLegacyTruncatedSeoDescription(proposed),
          },
        }),
      );
    }

    const site = input.site.items.get(sku) ?? (row.wooSku ? input.site.items.get(row.wooSku.trim().toUpperCase()) : undefined);

    // (c) price sign-off (record-only). Blank Hub Aluminum MSRP comes from the Hub row itself:
    // an active listing linked to the website (a Woo SKU, or present in the website harvest).
    const hubPrice = posNum(row.aluminumMsrp);
    if (hubPrice == null && row.isActive !== false && (Boolean(row.wooSku?.trim()) || site != null)) {
      cards.msrp_blank_aluminum.push(
        makeCard({
          bucket: "msrp_blank_aluminum",
          globalSku: sku,
          field: "price_check",
          before: null,
          proposed: null,
          liveValue: site?.price ?? null,
          operatorLocked: false,
          listingId: row.listingId,
          title,
          meta: {},
        }),
      );
    }
    if (!site) continue;
    if (hubPrice != null) {
      const kind = priceGapKind(hubPrice, site.price);
      if (kind !== "none" && hubPrice != null && site.price != null) {
        const bucket: ReviewBucket = kind === "rounding" ? "price_rounding" : "price_major";
        cards[bucket].push(
          makeCard({
            bucket,
            globalSku: sku,
            field: "price_check",
            before: hubPrice,
            proposed: null,
            liveValue: site.price,
            operatorLocked: false,
            listingId: row.listingId,
            title,
            meta: { priceGap: Math.round(Math.abs(hubPrice - site.price) * 100) / 100, priceGapKind: kind },
          }),
        );
      }
    }

    // (b2) website SEO meta descriptions: only SKUs present in the scheduled snapshot, one Hub row
    // per Woo product page (cards are emitted after this loop).
    if (input.site.seoMetaAvailable && site.seoGroupKey) {
      const candidate: SeoCardCandidate = {
        row,
        sku,
        title,
        locked,
        isParent: site.seoIsParent === true,
        siteSeo: site.seoDescription ?? null,
      };
      const held = seoCandidates.get(site.seoGroupKey);
      if (!held || preferSeoCandidate(candidate, held)) seoCandidates.set(site.seoGroupKey, candidate);
    }

    // (a) website shows crate size + size mismatches
    if (site.dims) {
      const { netText, basis } = hubNetDims(row);
      const build = hubBuildDims(row);
      const crateShown = wooDimsLookCrated({
        globalSku: sku,
        lengthIn: site.dims[0],
        widthIn: site.dims[1],
        overallWidthIn: row.overallWidthIn,
        overallDepthIn: row.overallDepthIn,
        ship: { lengthIn: row.shipLengthIn, widthIn: row.shipWidthIn, basis },
      });
      const siteText = formatDims(site.dims);
      const netFromCrate: Dims3 = [
        netSideFromCratedIn(site.dims[0]),
        netSideFromCratedIn(site.dims[1]),
        netSideFromCratedIn(site.dims[2]),
      ];
      if (crateShown) {
        cards.dims_site_crate.push(
          makeCard({
            bucket: "dims_site_crate",
            globalSku: sku,
            field: "dimensions",
            before: siteText,
            proposed: netText ?? formatDims(netFromCrate),
            liveValue: siteText,
            operatorLocked: locked.has("dimensions"),
            listingId: row.listingId,
            title,
            meta: { netDims: netText ?? formatDims(netFromCrate), crateDims: siteText },
          }),
        );
      }
      if (build) {
        const mismatch = classifySizeMismatch(site.dims, build);
        if (mismatch) {
          cards[mismatch].push(
            makeCard({
              bucket: mismatch,
              globalSku: sku,
              field: "dimensions",
              before: formatDims(build),
              proposed: formatDims(build),
              liveValue: siteText,
              operatorLocked: locked.has("dimensions"),
              listingId: row.listingId,
              title,
              meta: { netDims: formatDims(build), crateDims: siteText },
            }),
          );
        }
      }
    }
  }

  for (const [groupKey, candidate] of seoCandidates) {
    const group = input.site.seoGroups?.get(groupKey);
    const siteSeo = textOrNull(group ? group.description : candidate.siteSeo);
    const bucket: ReviewBucket | null = !siteSeo
      ? "seo_woo_blank"
      : isLegacyTruncatedSeoDescription(siteSeo)
        ? "seo_woo_ellipsis"
        : null;
    if (!bucket) continue;
    const proposed = proposeSeoDescription(candidate.row);
    cards[bucket].push(
      makeCard({
        bucket,
        globalSku: candidate.sku,
        field: "seo_description",
        before: siteSeo,
        proposed,
        liveValue: siteSeo,
        operatorLocked: candidate.locked.has("seo_description"),
        listingId: candidate.row.listingId,
        title: candidate.title,
        meta: {
          proposedChars: proposed.length,
          proposedEllipsis: isLegacyTruncatedSeoDescription(proposed),
        },
      }),
    );
  }

  // Duplicate website body copy: one card per group of 2+ SKUs sharing the same long description.
  const groups = new Map<string, string[]>();
  for (const item of input.site.items.values()) {
    const body = stripHtmlToPlainText(item.bodyText ?? "").replace(/\s+/g, " ").trim().toLowerCase();
    if (body.length < 40) continue;
    groups.set(body, [...(groups.get(body) ?? []), item.globalSku]);
  }
  for (const skus of groups.values()) {
    if (skus.length < 2) continue;
    const sorted = [...new Set(skus)].sort();
    if (sorted.length < 2) continue;
    cards.body_copy_duplicate.push(
      makeCard({
        bucket: "body_copy_duplicate",
        globalSku: sorted[0]!,
        field: "body_copy",
        before: sorted,
        proposed: null,
        liveValue: null,
        operatorLocked: false,
        listingId: null,
        title: sorted.join(", "),
        meta: { groupSkus: sorted },
      }),
    );
  }

  const decided = input.decidedKeys;
  for (const bucket of REVIEW_BUCKETS) {
    cards[bucket].sort((a, b) => a.globalSku.localeCompare(b.globalSku));
    if (decided && decided.size > 0) {
      cards[bucket] = cards[bucket].filter((c) => !decided.has(`${c.cardId}|${c.casToken}`));
    }
  }
  return { cards, available };
}

/* -------------------------------------------------------------------------- */
/* Loaders (bounded, read-only)                                               */
/* -------------------------------------------------------------------------- */

type QueueDb = ReturnType<typeof getDb>;

export async function loadHubReviewRows(db: QueueDb = getDb()): Promise<HubReviewRow[]> {
  const rows = await db
    .select({
      listingId: ecommerce_listings.id,
      globalSku: ecommerce_listings.global_sku,
      wooSku: ecommerce_listings.woo_sku,
      productName: ecommerce_listings.product_name,
      storefrontDisplayTitle: ecommerce_listings.storefront_display_title,
      slug: ecommerce_listings.slug,
      collectionLabel: ecommerce_listings.collection_label,
      drawingSection: ecommerce_listings.drawing_section,
      productArchetype: ecommerce_listings.product_archetype,
      marketingDescription: ecommerce_listings.marketing_description,
      seoDescription: ecommerce_listings.seo_description,
      aluminumMsrp: ecommerce_listings.aluminum_msrp,
      isActive: ecommerce_listings.is_active,
      operatorLockedFields: ecommerce_listings.operator_locked_fields,
      overallWidthIn: finished_goods_catalog.overall_width_in,
      overallDepthIn: finished_goods_catalog.overall_depth_in,
      overallHeightIn: finished_goods_catalog.overall_height_in,
      diameterIn: finished_goods_catalog.diameter_in,
      legacyLength: finished_goods_catalog.length,
      legacyDepth: finished_goods_catalog.depth,
      legacyHeight: finished_goods_catalog.height,
      shipLengthIn: catalog_ship_profiles.length_in,
      shipWidthIn: catalog_ship_profiles.width_in,
      shipHeightIn: catalog_ship_profiles.height_in,
      freightAutoDerived: catalog_ship_profiles.freight_auto_derived,
    })
    .from(ecommerce_listings)
    .leftJoin(finished_goods_catalog, eq(finished_goods_catalog.global_sku, ecommerce_listings.global_sku))
    .leftJoin(catalog_ship_profiles, eq(catalog_ship_profiles.global_sku, ecommerce_listings.global_sku))
    .where(isNull(ecommerce_listings.archived_at))
    .orderBy(ecommerce_listings.product_name, ecommerce_listings.global_sku)
    .limit(HUB_REVIEW_ROW_LIMIT);
  return rows.map((r) => ({
    ...r,
    operatorLockedFields: Array.isArray(r.operatorLockedFields) ? r.operatorLockedFields.map(String) : [],
  }));
}

/** `${cardId}|${casToken}` of every non-reverted review decision (bounded). */
export async function loadDecidedCardKeys(db: QueueDb = getDb()): Promise<Set<string>> {
  const rows = await db
    .select({ card: sql<unknown>`${portal_audit_log.after_state} -> 'review_card'` })
    .from(portal_audit_log)
    .where(and(eq(portal_audit_log.action_type, REVIEW_DECISION_ACTION_TYPE), isNull(portal_audit_log.reverted_at)))
    .orderBy(desc(portal_audit_log.created_at))
    .limit(DECIDED_ROW_LIMIT);
  const out = new Set<string>();
  for (const row of rows) {
    const card = row.card as { cardId?: unknown; casToken?: unknown } | null;
    if (card && typeof card.cardId === "string" && typeof card.casToken === "string") {
      out.add(`${card.cardId}|${card.casToken}`);
    }
  }
  return out;
}

async function loadLatestSiteTruthSnapshot(
  db: QueueDb = getDb(),
): Promise<WooSiteTruthSnapshotPayload | null> {
  const [row] = await db
    .select({
      createdAt: portal_audit_log.created_at,
      afterState: portal_audit_log.after_state,
    })
    .from(portal_audit_log)
    .where(eq(portal_audit_log.action_type, WOO_SITE_TRUTH_SNAPSHOT_ACTION))
    .orderBy(desc(portal_audit_log.created_at))
    .limit(1);
  if (!row) return null;
  const state = (row.afterState ?? {}) as Record<string, unknown>;
  const generatedAt =
    typeof state.generatedAt === "string" && state.generatedAt.trim()
      ? state.generatedAt.trim()
      : row.createdAt?.toISOString?.() ?? null;
  const rawItems = Array.isArray(state.items) ? state.items : [];
  const items: WooSiteTruthSnapshotItem[] = [];
  for (const entry of rawItems) {
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Record<string, unknown>;
    const sku = typeof rec.sku === "string" ? rec.sku.trim() : "";
    if (!sku) continue;
    items.push({
      sku,
      regular_price:
        typeof rec.regular_price === "string" || typeof rec.regular_price === "number"
          ? rec.regular_price
          : null,
      rank_math_description:
        typeof rec.rank_math_description === "string" ? rec.rank_math_description : null,
      // Older rows carry no tags; they stay absent here so the reader treats them as untagged.
      ...(typeof rec.woo_id === "number" ? { woo_id: rec.woo_id } : {}),
      ...(typeof rec.parent_id === "number" || rec.parent_id === null
        ? { parent_id: rec.parent_id }
        : {}),
      ...(typeof rec.is_variation === "boolean" ? { is_variation: rec.is_variation } : {}),
    });
  }
  return { generatedAt, items };
}

export type ReviewQueueDeps = {
  loadHubRows?: () => Promise<HubReviewRow[]>;
  loadHarvest?: () => HarvestTruth | null;
  loadSnapshot?: () => Promise<WooSiteTruthSnapshotPayload | null>;
  loadDecided?: () => Promise<Set<string>>;
  env?: Record<string, string | undefined>;
  nowMs?: number;
};

export type LoadedReviewQueue =
  | { status: "ok"; queue: ReviewQueue; harvestGeneratedAt: string | null }
  | { status: "unavailable" };

export async function loadReviewQueue(deps: ReviewQueueDeps = {}): Promise<LoadedReviewQueue> {
  try {
    const source = resolveReviewSiteTruthSource(deps.env);
    const [hubRows, decided, snapshot] = await Promise.all([
      (deps.loadHubRows ?? (() => loadHubReviewRows()))(),
      (deps.loadDecided ?? (() => loadDecidedCardKeys()))(),
      source === "snapshot"
        ? (deps.loadSnapshot ?? (() => loadLatestSiteTruthSnapshot()))()
        : Promise.resolve(null),
    ]);
    const nowMs = deps.nowMs ?? Date.now();
    const useSnapshot =
      source === "snapshot" &&
      snapshot !== null &&
      isSiteTruthSnapshotFresh(snapshot.generatedAt, nowMs);
    const harvestSite = siteTruthFromHarvest((deps.loadHarvest ?? loadCachedHarvestTruth)());
    const site = useSnapshot
      ? siteTruthFromSnapshot(snapshot, harvestSite)
      : harvestSite;
    return {
      status: "ok",
      queue: buildReviewQueue({ hubRows, site, decidedKeys: decided }),
      harvestGeneratedAt: site.generatedAt,
    };
  } catch {
    return { status: "unavailable" };
  }
}

export type ReviewBucketSummary = {
  bucket: ReviewBucket;
  count: number;
  available: boolean;
  batchEligible: boolean;
  recordOnly: boolean;
  informational: boolean;
};

export function summarizeBuckets(queue: ReviewQueue): ReviewBucketSummary[] {
  return REVIEW_BUCKETS.map((bucket) => ({
    bucket,
    count: queue.cards[bucket].length,
    available: queue.available[bucket],
    batchEligible: BATCH_ELIGIBLE.has(bucket),
    recordOnly: RECORD_ONLY_BUCKETS.has(bucket),
    informational: INFORMATIONAL_BUCKETS.has(bucket),
  }));
}

/** Open cards that still need a person (informational and unavailable buckets excluded). */
export function pendingReviewCount(summaries: readonly ReviewBucketSummary[]): number {
  return summaries.reduce((n, s) => (s.available && !s.informational ? n + s.count : n), 0);
}

export async function listReviewBuckets(
  deps: ReviewQueueDeps = {},
): Promise<{ status: "ok"; buckets: ReviewBucketSummary[] } | { status: "unavailable" }> {
  const loaded = await loadReviewQueue(deps);
  if (loaded.status !== "ok") return loaded;
  return { status: "ok", buckets: summarizeBuckets(loaded.queue) };
}

export function pageReviewCards(
  queue: ReviewQueue,
  bucket: ReviewBucket,
  cursor: string | null | undefined,
  limit = MAX_CARDS_PAGE,
): { cards: ReviewCard[]; nextCursor: string | null; total: number } {
  const all = queue.cards[bucket];
  const raw = cursor?.trim() ?? "";
  const start = raw !== "" && /^\d{1,6}$/.test(raw) ? Number(raw) : 0;
  const size = Math.min(Math.max(1, Math.floor(limit)), MAX_CARDS_PAGE);
  const cards = all.slice(start, start + size);
  const next = start + size;
  return { cards, nextCursor: next < all.length ? String(next) : null, total: all.length };
}

export async function listReviewCards(
  bucket: ReviewBucket,
  cursor: string | null,
  limit = MAX_CARDS_PAGE,
  deps: ReviewQueueDeps = {},
): Promise<{ status: "ok"; cards: ReviewCard[]; nextCursor: string | null; total: number } | { status: "unavailable" }> {
  const loaded = await loadReviewQueue(deps);
  if (loaded.status !== "ok") return loaded;
  return { status: "ok", ...pageReviewCards(loaded.queue, bucket, cursor, limit) };
}

/* -------------------------------------------------------------------------- */
/* Decide + undo                                                              */
/* -------------------------------------------------------------------------- */

export type ReviewActor = { staffId: string; email: string; displayName: string };

export type WebsitePreviewItem = {
  globalSku: string;
  field: string;
  from: unknown;
  to: unknown;
  when: "hub_now" | "next_website_push" | "decision_only";
};

export type WebsitePreview = { mode: "practice" | "live"; items: WebsitePreviewItem[] };

export type DecideErrorCode =
  | "not_approver"
  | "partner_isolated"
  | "invalid_request"
  | "price_fields_forbidden"
  | "batch_not_allowed"
  | "decision_not_allowed"
  | "card_not_found"
  | "cas_conflict"
  | "operator_locked";

export type DecideResult =
  | { ok: true; status: 200; batchId: string; recorded: number; applied: number; preview: WebsitePreview }
  | { ok: false; status: 403 | 404 | 409 | 422; error: DecideErrorCode; fresh?: ReviewCard[]; batchId?: string; recorded?: number };

export type DecideDeps = {
  loadCards?: (bucket: ReviewBucket) => Promise<ReviewCard[]>;
  writeAudit?: typeof writePortalAuditEntry;
  applyHubSeo?: (input: { listingId: string; before: string; proposed: string }) => Promise<boolean>;
  newBatchId?: () => string;
  catalogWriteDecision?: () => CatalogWriteDecision;
};

/** CAS update of Hub `seo_description` only; refuses archived rows and operator-locked fields. */
export async function applyHubSeoDescription(input: {
  listingId: string;
  before: string;
  proposed: string;
}): Promise<boolean> {
  const rows = await getDb()
    .update(ecommerce_listings)
    .set({
      seo_description: input.proposed,
      updated_at: new Date(),
      version: sql`${ecommerce_listings.version} + 1`,
    })
    .where(
      and(
        eq(ecommerce_listings.id, input.listingId),
        eq(ecommerce_listings.seo_description, input.before),
        isNull(ecommerce_listings.archived_at),
        sql`not (coalesce(${ecommerce_listings.operator_locked_fields}, '[]'::jsonb) @> '["seo_description"]'::jsonb)`,
      ),
    )
    .returning({ id: ecommerce_listings.id });
  return rows.length === 1;
}

async function defaultLoadCards(bucket: ReviewBucket): Promise<ReviewCard[]> {
  const loaded = await loadReviewQueue();
  if (loaded.status !== "ok") throw new Error("review_queue_unavailable");
  return loaded.queue.cards[bucket];
}

const DECISION_AUDIT_LABELS: Record<ReviewDecision, string> = {
  approve: "Approved",
  reject: "Rejected",
  hold: "Held for later",
  website_right: "Website price is right",
  hub_right: "Hub price is right",
  needs_rob: "Needs Rob",
};

const BUCKET_AUDIT_LABELS: Record<ReviewBucket, string> = {
  seo_hub_truncated: "cut-off Hub description",
  seo_woo_blank: "missing website description",
  seo_woo_ellipsis: "website description ending in ...",
  body_copy_duplicate: "duplicate body copy",
  msrp_blank_aluminum: "blank Aluminum MSRP",
  price_rounding: "price rounding gap",
  price_major: "major price gap",
  dims_site_crate: "website shows crate size",
  dims_crate_plus4: "size mismatch (crate +4)",
  dims_height_plus4: "size mismatch (height +4)",
  dims_typo: "size mismatch (typo)",
};

function previewFor(card: ReviewCard, decision: ReviewDecision): WebsitePreviewItem {
  if (RECORD_ONLY_BUCKETS.has(card.bucket) || decision !== "approve") {
    return { globalSku: card.globalSku, field: card.field, from: card.before, to: card.before, when: "decision_only" };
  }
  if (card.bucket === "seo_hub_truncated") {
    return { globalSku: card.globalSku, field: card.field, from: card.before, to: card.proposed, when: "hub_now" };
  }
  return {
    globalSku: card.globalSku,
    field: card.field,
    from: card.liveValue ?? card.before,
    to: card.proposed,
    when: PUSH_TIME_BUCKETS.has(card.bucket) ? "next_website_push" : "decision_only",
  };
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

/**
 * Decide one card, or a batch of cards in a BATCH_ELIGIBLE bucket. Every rule is checked for
 * every card BEFORE anything is written (all-or-nothing validation); then each card gets one
 * audit row sharing one `batch_id`.
 */
export async function decideReviewCard(
  rawInput: unknown,
  actor: ReviewActor,
  deps: DecideDeps = {},
): Promise<DecideResult> {
  try {
    assertNoPriceFieldsInDecision(rawInput);
  } catch (error) {
    if (error instanceof PriceMutationForbiddenError) {
      return { ok: false, status: 422, error: "price_fields_forbidden" };
    }
    throw error;
  }
  if (!isPlainRecord(rawInput)) return { ok: false, status: 422, error: "invalid_request" };
  const input = rawInput as Partial<ReviewDecisionInput>;
  const bucket = input.bucket;
  const decision = input.decision;
  const cardIds = Array.isArray(input.cardIds) ? input.cardIds.filter((id): id is string => typeof id === "string") : [];
  const casTokens = isPlainRecord(input.casTokens) ? (input.casTokens as Record<string, unknown>) : {};
  const note = typeof input.note === "string" ? input.note.trim().slice(0, 500) : "";

  if (!isReviewBucket(bucket) || typeof decision !== "string" || cardIds.length === 0) {
    return { ok: false, status: 422, error: "invalid_request" };
  }
  if (cardIds.length > MAX_DECISION_CARDS || new Set(cardIds).size !== cardIds.length) {
    return { ok: false, status: 422, error: "invalid_request" };
  }
  if (cardIds.length > 1 && !BATCH_ELIGIBLE.has(bucket)) {
    return { ok: false, status: 422, error: "batch_not_allowed" };
  }
  if (cardIds.some((id) => bucketOfCardId(id) !== bucket)) {
    return { ok: false, status: 422, error: "invalid_request" };
  }
  if (!(decisionsForBucket(bucket) as readonly string[]).includes(decision)) {
    return { ok: false, status: 422, error: "decision_not_allowed" };
  }

  // Approve gate on the VERIFIED identity; partners never decide here (desktop Partner Portal only).
  if (isPartnerPrincipalForInternalRoutes({ email: actor.email })) {
    return { ok: false, status: 403, error: "partner_isolated" };
  }
  if (!canApproveCatalogProducts({ email: actor.email, role: null, embedSession: false, partnerSession: false })) {
    return { ok: false, status: 403, error: "not_approver" };
  }

  const current = await (deps.loadCards ?? defaultLoadCards)(bucket);
  const byId = new Map(current.map((c) => [c.cardId, c]));
  const selected: ReviewCard[] = [];
  for (const id of cardIds) {
    const card = byId.get(id);
    if (!card) return { ok: false, status: 404, error: "card_not_found" };
    selected.push(card);
  }
  const stale = selected.filter((c) => casTokens[c.cardId] !== c.casToken);
  if (stale.length > 0) return { ok: false, status: 409, error: "cas_conflict", fresh: stale };
  if (decision === "approve" && selected.some((c) => c.operatorLocked)) {
    return { ok: false, status: 409, error: "operator_locked", fresh: selected.filter((c) => c.operatorLocked) };
  }

  const writeAudit = deps.writeAudit ?? writePortalAuditEntry;
  const applySeo = deps.applyHubSeo ?? applyHubSeoDescription;
  const batchId = (deps.newBatchId ?? createPortalAuditBatchId)();
  const auditActor = { email: actor.email, label: resolvePortalActorLabel(actor.email, actor.displayName) };
  const mode = (deps.catalogWriteDecision ?? (() => assertCatalogWriteAllowed()))().mode;
  const preview: WebsitePreview = { mode, items: [] };

  let recorded = 0;
  let applied = 0;
  for (const card of selected) {
    const reviewCard = {
      cardId: card.cardId,
      bucket: card.bucket,
      field: card.field,
      casToken: card.casToken,
      decision,
      note: note || null,
      recordOnly: RECORD_ONLY_BUCKETS.has(card.bucket),
      hubValue: card.before ?? null,
      websiteValue: card.liveValue ?? null,
    };
    const appliesHubSeo =
      card.bucket === "seo_hub_truncated" &&
      decision === "approve" &&
      card.listingId != null &&
      typeof card.before === "string" &&
      typeof card.proposed === "string";
    const beforeState: Record<string, unknown> = appliesHubSeo
      ? { seo_description: card.before, review_card: { ...reviewCard, status: "open" } }
      : { review_card: { ...reviewCard, status: "open" } };
    const afterState: Record<string, unknown> = appliesHubSeo
      ? { seo_description: card.proposed, review_card: reviewCard }
      : { review_card: reviewCard };
    assertNoPriceFieldsInDecision(beforeState);
    assertNoPriceFieldsInDecision(afterState);

    if (appliesHubSeo) {
      const ok = await applySeo({
        listingId: card.listingId!,
        before: card.before as string,
        proposed: card.proposed as string,
      });
      if (!ok) {
        return { ok: false, status: 409, error: "cas_conflict", fresh: [card], batchId, recorded };
      }
      applied += 1;
    }
    await writeAudit({
      actor: auditActor,
      actionType: REVIEW_DECISION_ACTION_TYPE,
      entityType: "ecommerce_listing",
      entityId: card.listingId,
      entitySku: card.globalSku,
      summary: `Review deck: ${DECISION_AUDIT_LABELS[decision]} — ${BUCKET_AUDIT_LABELS[card.bucket]} for ${card.globalSku}`,
      beforeState,
      afterState,
      batchId,
      undoable: true,
    });
    recorded += 1;
    preview.items.push(previewFor(card, decision));
  }
  return { ok: true, status: 200, batchId, recorded, applied, preview };
}

export type UndoReviewResult =
  | { ok: true; status: 200; undone: number }
  | { ok: false; status: 403 | 404 | 422; error: "not_approver" | "partner_isolated" | "invalid_request" | "batch_not_found" | "not_owner" };

export type UndoDeps = {
  batchIsReviewBatch?: (batchId: string) => Promise<boolean>;
  undoBatch?: typeof undoPortalAuditBatch;
};

async function defaultBatchIsReviewBatch(batchId: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ id: portal_audit_log.id })
    .from(portal_audit_log)
    .where(and(eq(portal_audit_log.batch_id, batchId), eq(portal_audit_log.action_type, REVIEW_DECISION_ACTION_TYPE)))
    .limit(1);
  return Boolean(row);
}

/** 8 s Undo toast: reverses only the caller's own review-deck batch through `undoPortalAuditBatch`. */
export async function undoReviewBatch(rawBatchId: unknown, actor: ReviewActor, deps: UndoDeps = {}): Promise<UndoReviewResult> {
  const batchId = typeof rawBatchId === "string" ? rawBatchId.trim().toLowerCase() : "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(batchId)) {
    return { ok: false, status: 422, error: "invalid_request" };
  }
  if (isPartnerPrincipalForInternalRoutes({ email: actor.email })) {
    return { ok: false, status: 403, error: "partner_isolated" };
  }
  if (!canApproveCatalogProducts({ email: actor.email, role: null, embedSession: false, partnerSession: false })) {
    return { ok: false, status: 403, error: "not_approver" };
  }
  if (!(await (deps.batchIsReviewBatch ?? defaultBatchIsReviewBatch)(batchId))) {
    return { ok: false, status: 404, error: "batch_not_found" };
  }
  const out = await (deps.undoBatch ?? undoPortalAuditBatch)(
    batchId,
    { email: actor.email, label: resolvePortalActorLabel(actor.email, actor.displayName) },
    { requireActorEmail: actor.email },
  );
  if (out.ok) return { ok: true, status: 200, undone: out.undone };
  if (/only undo changes made from their own session/i.test(out.error)) {
    return { ok: false, status: 403, error: "not_owner" };
  }
  return { ok: false, status: 404, error: "batch_not_found" };
}

/** Plain-English proposal quality check used by the cards (120–155 characters, no "..."). */
export function proposalLengthOk(text: unknown): boolean {
  if (typeof text !== "string") return false;
  return (
    text.length >= SEO_DESCRIPTION_MIN &&
    text.length <= SEO_DESCRIPTION_TARGET_MAX &&
    !isLegacyTruncatedSeoDescription(text)
  );
}

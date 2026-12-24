/**
 * Server-only 3-Way Harvest & Live Website Store.
 *
 * Reads the cached 3-way snapshot (`tmp/three-way-harvest/harvest-truth.json`)
 * when available, enriches with live Hub Postgres truth, and provides optional
 * live `www.ccpatio.com` Store API fallback for individual products.
 *
 * ZERO price mutations. ZERO Inngest events. ZERO developer jargon in returned copy.
 */

import fs from "node:fs";
import path from "node:path";
import { and, asc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import {
  catalog_ship_profiles,
  ecommerce_listings,
  finished_goods_catalog,
  sku_mappings,
  third_party_sources,
} from "@/server/db/schema";
import {
  buildArchetypeSafeDescription,
  buildArchetypeSafeMaterialsAndCare,
  calmScrubNotice,
  detectSkuTitleSizeMismatch,
  fixOrientationCopyForSku,
  formatWarrantySummary,
  generateCleanFriendlyProductName,
  generateCleanSeoMetadata,
  looksLikeRawSku,
  plainEnglishReadinessPills,
  resolveWarrantyDefaults,
  sanitizeGeneratedCopyForArchetype,
  scrubPolicyCopy,
  shouldRegenerateSeoDescription,
  slugifyClean,
  stripHtmlToPlainText,
  dedupeGalleryImageUrls,
  upgradeStagingMediaUrlToLive,
  type PlainReadinessPill,
} from "@/server/ecommerce/three-way-catalog-truth";
import {
  ecommerceFinishBySku,
  resolveEcommerceFinishSku,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  copyConfigurationSubKeyFor,
  detectSkuTitleArmMismatch,
  websiteFamilyKeyFor,
} from "@/server/ecommerce/website-families";
import { familyCollectionScopeKey } from "@/server/ecommerce/woo-row-discrepancy";
import bundledHarvestSnapshot from "@/server/ecommerce/snapshots/three-way-harvest.snapshot.json";

export type LiveWebsiteProductSnapshot = {
  title: string | null;
  description: string | null;
  shortDescription: string | null;
  constructionDetails: string | null;
  imageUrl: string | null;
  galleryImageUrls: string[];
  slug: string | null;
  url: string | null;
  livePrice: number | null;
  source: "cached_harvest" | "live_store_api";
};

export type NeedsReviewBlankFieldItem = {
  field:
    | "storefront_display_title"
    | "marketing_description"
    | "construction_details"
    | "image_url"
    | "gallery_image_urls"
    | "warranty_summary"
    | "seo_title"
    | "seo_description"
    | "slug";
  plainLabel: string;
  proposedValue: string;
  galleryUrls?: string[];
  warrantyTermMonths?: number;
  warrantyCovers?: string;
  sourceLabel: string;
  cleanedNotice: string | null;
  reason: string;
};

export type NeedsReviewProductBackfill = {
  listingId: string;
  globalSku: string;
  friendlyName: string;
  needsFriendlyName: boolean;
  heroImageUrl: string | null;
  isThirdParty: boolean;
  fields: NeedsReviewBlankFieldItem[];
};

export type StandaloneUncuratedItem = {
  globalSku: string;
  friendlyName: string;
  originalName: string;
  currentlyOnWebsite: boolean;
  reason: string;
};

export type ActiveChildVariationNote = {
  globalSku: string;
  parentName: string;
  sizeLabel: string;
};

export type NeedsReviewBackfillSummary = {
  generatedAt: string | null;
  productsWithBlankFields: number;
  totalBlankFieldsReady: number;
  countsByCategory: {
    photos: number;
    descriptions: number;
    materialsAndCare: number;
    warranty: number;
    googleSearch: number;
  };
  items: NeedsReviewProductBackfill[];
  standaloneUncurated: StandaloneUncuratedItem[];
  activeChildVariationsCount: number;
  activeChildVariations: ActiveChildVariationNote[];
};

export type OffWebsiteFactoryCatalogRow = {
  globalSku: string;
  listingId: string | null;
  friendlyName: string;
  needsFriendlyName: boolean;
  category: string;
  imageUrl: string | null;
  hasListing: boolean;
  syncToWoo: boolean;
  hubPriceUsd: number | null;
  readyForWebsite: boolean;
  readinessPills: PlainReadinessPill[];
};

export type WebsitePageCleanupItem = {
  id: string;
  priority: "High" | "Medium" | "Low";
  issueType: string;
  pageUrl: string;
  productCode: string | null;
  summary: string;
  detail: string;
  suggestedFix: string;
};

// ── File Cache for tmp/three-way-harvest/harvest-truth.json ───────────────────

type RawHarvestJson = {
  generatedAt?: string;
  tab1Families?: Array<{
    familyKey: string;
    cleanFamilyTitle: string;
    collectionLabel: string;
    globalSkus: string[];
    heroImageUrl: string | null;
    sharedProposals: Array<{
      field: string;
      proposedValue: unknown;
      source: string;
      safeFill: boolean;
      operatorLocked: boolean;
      scrubDiffs?: Array<{ rule: string; original: string; replacement: string }>;
    }>;
    perSkuProposals: Array<{
      globalSku: string;
      proposals: Array<{
        field: string;
        proposedValue: unknown;
        source: string;
        safeFill: boolean;
        operatorLocked: boolean;
      }>;
    }>;
  }>;
  tab2Conflicts?: Array<{
    globalSku: string;
    field: string;
    hubValue: unknown;
    stagingValue: unknown;
    liveValue: unknown;
    readOnlyPrices?: {
      livePrice?: number | null;
      stagingPrice?: number | null;
    };
  }>;
  tab3CatalogRows?: Array<{
    globalSku: string;
    livePrice?: number | null;
    stagingPrice?: number | null;
    imageUrl?: string | null;
  }>;
  tab3UnlistedSynced12?: Array<{
    globalSku: string;
    originalName: string;
    classification: "active_child_variation" | "standalone_uncurated";
    stagingParentName: string | null;
    stagingAttributes: string[];
    recommendedAction: string;
  }>;
  tab4Contradictions?: Array<{
    id: string;
    severity: "critical" | "warning" | "info";
    category: string;
    url: string;
    sku: string | null;
    summary: string;
    evidence: string;
    recommendedFix: string;
  }>;
};

let cachedTruth: { key: string; mtimeMs: number; data: RawHarvestJson } | null = null;

/** Clear in-memory snapshot cache (used by tests verifying tmp/ absence fallback). */
export function resetHarvestTruthCacheForTests(): void {
  cachedTruth = null;
}

function readJsonWithMtime(filePath: string): { mtimeMs: number; data: RawHarvestJson } | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const stat = fs.statSync(filePath);
    if (cachedTruth && cachedTruth.key === filePath && cachedTruth.mtimeMs === stat.mtimeMs) {
      return { mtimeMs: stat.mtimeMs, data: cachedTruth.data };
    }
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as RawHarvestJson;
    cachedTruth = { key: filePath, mtimeMs: stat.mtimeMs, data: parsed };
    return { mtimeMs: stat.mtimeMs, data: parsed };
  } catch {
    return null;
  }
}

/**
 * Load 3-way harvest truth snapshot:
 *  1. In local dev, prefer `tmp/three-way-harvest/harvest-truth.json` when present
 *     and at least as fresh as the committed snapshot.
 *  2. On Vercel Serverless (where git-ignored `tmp/` is absent), seamlessly fall
 *     back to the committed `src/server/ecommerce/snapshots/three-way-harvest.snapshot.json`
 *     (via disk read or statically bundled import).
 */
export function loadCachedHarvestTruth(): RawHarvestJson | null {
  const tmpPath = path.join(
    process.cwd(),
    "tmp",
    "three-way-harvest",
    "harvest-truth.json",
  );
  const committedPath = path.join(
    process.cwd(),
    "src",
    "server",
    "ecommerce",
    "snapshots",
    "three-way-harvest.snapshot.json",
  );

  try {
    const tmpExists = fs.existsSync(tmpPath);
    const committedExists = fs.existsSync(committedPath);

    if (tmpExists && committedExists) {
      const tmpStat = fs.statSync(tmpPath);
      const committedStat = fs.statSync(committedPath);
      const chosen = tmpStat.mtimeMs >= committedStat.mtimeMs ? tmpPath : committedPath;
      const loaded = readJsonWithMtime(chosen);
      if (loaded) return loaded.data;
    } else if (tmpExists) {
      const loaded = readJsonWithMtime(tmpPath);
      if (loaded) return loaded.data;
    } else if (committedExists) {
      const loaded = readJsonWithMtime(committedPath);
      if (loaded) return loaded.data;
    }
  } catch {
    // Fall through to bundled snapshot below
  }

  return (bundledHarvestSnapshot as unknown as RawHarvestJson) ?? null;
}

function normMoney(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = Number(String(v).replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function normText(v: unknown): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  return s || null;
}

// Optional live Store API lookup (cached 10 minutes, short 2.5s timeout)
const liveStoreApiCache = new Map<
  string,
  { expiresAt: number; snap: LiveWebsiteProductSnapshot | null }
>();

async function fetchLiveStoreApiBySlug(
  slug: string,
): Promise<LiveWebsiteProductSnapshot | null> {
  const cleanSlug = slug.trim().toLowerCase();
  if (!cleanSlug) return null;
  const now = Date.now();
  const hit = liveStoreApiCache.get(cleanSlug);
  if (hit && hit.expiresAt > now) return hit.snap;

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2500);
    const res = await fetch(
      `https://www.ccpatio.com/wp-json/wc/store/v1/products?slug=${encodeURIComponent(cleanSlug)}&per_page=1`,
      {
        signal: ctrl.signal,
        headers: { Accept: "application/json" },
        cache: "no-store",
      },
    );
    clearTimeout(timer);
    if (!res.ok) {
      liveStoreApiCache.set(cleanSlug, { expiresAt: now + 300_000, snap: null });
      return null;
    }
    const arr = (await res.json()) as Array<Record<string, unknown>>;
    const p = Array.isArray(arr) ? arr[0] : null;
    if (!p) {
      liveStoreApiCache.set(cleanSlug, { expiresAt: now + 600_000, snap: null });
      return null;
    }
    const imgs = Array.isArray(p.images)
      ? (p.images as Array<{ src?: unknown }>)
          .map((i) => (typeof i?.src === "string" ? i.src.trim() : ""))
          .filter(Boolean)
      : [];
    const prices = (p.prices ?? {}) as { price?: unknown; currency_minor_unit?: unknown };
    const minor = Number(prices.currency_minor_unit ?? 2);
    const rawMinorPrice = Number(prices.price);
    const livePrice =
      Number.isFinite(rawMinorPrice) && rawMinorPrice > 0
        ? rawMinorPrice / Math.pow(10, Number.isFinite(minor) ? minor : 2)
        : null;

    const snap: LiveWebsiteProductSnapshot = {
      title: normText(stripHtmlToPlainText(String(p.name ?? ""))),
      description: normText(stripHtmlToPlainText(String(p.description ?? ""))),
      shortDescription: normText(stripHtmlToPlainText(String(p.short_description ?? ""))),
      constructionDetails: null,
      imageUrl: imgs[0] ?? null,
      galleryImageUrls: imgs.slice(1),
      slug: normText(p.slug),
      url: normText(p.permalink),
      livePrice,
      source: "live_store_api",
    };
    liveStoreApiCache.set(cleanSlug, { expiresAt: now + 600_000, snap });
    return snap;
  } catch {
    liveStoreApiCache.set(cleanSlug, { expiresAt: now + 180_000, snap: null });
    return null;
  }
}

/**
 * Look up Live `www.ccpatio.com` field values for one Hub SKU from cached harvest
 * (and optional live Store API fallback when slug is provided).
 */
export async function lookupLiveWebsiteSnapshotForSku(
  globalSku: string,
  options?: {
    slug?: string | null;
    title?: string | null;
    productName?: string | null;
    allowNetworkFallback?: boolean;
  },
): Promise<LiveWebsiteProductSnapshot | null> {
  const sku = globalSku.trim().toUpperCase();
  const truth = loadCachedHarvestTruth();

  let title: string | null = null;
  let description: string | null = null;
  let shortDescription: string | null = null;
  let constructionDetails: string | null = null;
  let imageUrl: string | null = null;
  let galleryImageUrls: string[] = [];
  let slug: string | null = null;
  let url: string | null = null;
  let livePrice: number | null = null;
  let foundAny = false;

  if (truth) {
    for (const c of truth.tab2Conflicts ?? []) {
      if (c.globalSku.toUpperCase() !== sku) continue;
      if (c.readOnlyPrices?.livePrice != null) {
        livePrice = c.readOnlyPrices.livePrice;
      }
      if (c.liveValue != null) {
        foundAny = true;
        if (c.field === "storefront_display_title") title = normText(c.liveValue);
        if (c.field === "marketing_description") description = normText(c.liveValue);
        if (c.field === "image_url") imageUrl = normText(c.liveValue);
        if (c.field === "gallery_image_urls" && Array.isArray(c.liveValue)) {
          galleryImageUrls = c.liveValue.map(String).filter(Boolean);
        }
      }
    }

    for (const fam of truth.tab1Families ?? []) {
      if (!fam.globalSkus.some((s) => s.toUpperCase() === sku)) continue;
      for (const p of fam.sharedProposals ?? []) {
        if (!p.source.includes("live") && !p.source.includes("ccpatio")) continue;
        if (p.field === "marketing_description" && !description && typeof p.proposedValue === "string") {
          description = p.proposedValue;
          foundAny = true;
        }
        if (p.field === "construction_details" && !constructionDetails && typeof p.proposedValue === "string") {
          constructionDetails = p.proposedValue;
          foundAny = true;
        }
        if (p.field === "image_url" && !imageUrl && typeof p.proposedValue === "string") {
          imageUrl = p.proposedValue;
          foundAny = true;
        }
        if (p.field === "gallery_image_urls" && galleryImageUrls.length === 0 && Array.isArray(p.proposedValue)) {
          galleryImageUrls = p.proposedValue.map(String).filter(Boolean);
          foundAny = true;
        }
        if (p.field === "product_url" && !url && typeof p.proposedValue === "string") {
          url = p.proposedValue;
          foundAny = true;
        }
        if (p.field === "slug" && !slug && typeof p.proposedValue === "string") {
          slug = p.proposedValue;
          foundAny = true;
        }
      }
      for (const sk of fam.perSkuProposals ?? []) {
        if (sk.globalSku.toUpperCase() !== sku) continue;
        for (const p of sk.proposals ?? []) {
          if (!p.source.includes("live") && !p.source.includes("ccpatio")) continue;
          if (p.field === "image_url" && !imageUrl && typeof p.proposedValue === "string") {
            imageUrl = p.proposedValue;
            foundAny = true;
          }
          if (p.field === "product_url" && !url && typeof p.proposedValue === "string") {
            url = p.proposedValue;
            foundAny = true;
          }
        }
      }
    }

    const row = (truth.tab3CatalogRows ?? []).find(
      (r) => r.globalSku.toUpperCase() === sku,
    );
    if (row?.livePrice != null && livePrice == null) {
      livePrice = row.livePrice;
      foundAny = true;
    }
  }

  if (foundAny) {
    return {
      title,
      description,
      shortDescription,
      constructionDetails,
      imageUrl,
      galleryImageUrls,
      slug,
      url,
      livePrice,
      source: "cached_harvest",
    };
  }

  if (options?.allowNetworkFallback) {
    let candidateSlug = normText(options.slug);
    if (!candidateSlug && (options.title || options.productName)) {
      const cleaned = generateCleanFriendlyProductName(options.title, [
        options.productName,
      ]);
      if (!cleaned.needsFriendlyName && cleaned.cleanTitle) {
        candidateSlug = slugifyClean(cleaned.cleanTitle) || null;
      }
    }
    if (candidateSlug) {
      return fetchLiveStoreApiBySlug(candidateSlug);
    }
  }
  return null;
}

// ── Needs Review 1-Click Blank Hub Fields & 3 Standalone Uncurated Items ──────

/**
 * Partner-facing hide candidates. `FIN-TST-*` (e.g. the $1.00 smoke-order
 * `FIN-TST-CANARY-01` "Test Piece") must never be offered here.
 */
const STANDALONE_FRIENDLY_LABELS: Record<
  string,
  { friendlyName: string; reason: string }
> = {
  "FIN-KIN-MIS": {
    friendlyName: "Kindle Heater",
    reason: "Third-party heater marked visible without a full website listing.",
  },
  "FIN-TJM-CHA": {
    friendlyName: "Freelo Chair",
    reason: "Third-party lounge chair marked visible without a full website listing.",
  },
  "FIN-TJM-MIS": {
    friendlyName: "Laylo Lounger",
    reason: "Third-party pool lounger marked visible without a full website listing.",
  },
};

/** True only for the curated standalone hide candidates (never `FIN-TST-*`). */
export function isStandaloneHideCandidateSku(sku: string | null | undefined): boolean {
  const clean = (sku ?? "").trim().toUpperCase();
  if (!clean || clean.startsWith("FIN-TST-")) return false;
  return Object.prototype.hasOwnProperty.call(STANDALONE_FRIENDLY_LABELS, clean);
}

/**
 * R3 P1-1: Canonical narrative quality gate for family copy alignment.
 * Rejects ALL-CAPS ERP memos (e.g. `BRAVADA DAYBED 84" x 72" x 27" BH`),
 * short title-echoes (`< 80` chars for `marketing_description`, `< 50` chars
 * for `construction_details`), and copy embedding specific `WxD` SKU dimensions
 * (`84" x 72"`, `72x34`, etc.) — even when the source row is operator-locked.
 */
export function isQualifiedCanonicalFamilyCopy(
  field: "marketing_description" | "construction_details",
  value: string | null | undefined,
): boolean {
  const text = String(value ?? "").trim();
  if (!text) return false;
  const minLen = field === "marketing_description" ? 80 : 50;
  if (text.length < minLen) return false;

  // Reject ALL-CAPS ERP memos (ignoring standalone dimension separator "x")
  const alphaOnly = text.replace(/\b[x×]\b/gi, "").replace(/[^a-zA-Z]/g, "");
  if (alphaOnly.length >= 6) {
    const upperCount = (alphaOnly.match(/[A-Z]/g) ?? []).length;
    if (upperCount / alphaOnly.length >= 0.85) {
      return false;
    }
  }
  if (text === text.toUpperCase() && /[A-Z]{3,}/.test(text)) {
    return false;
  }

  // Reject specific WxD (or WxDxH) SKU dimension strings such as `84" x 72"` or `72" x 34" x 27"`
  const dimMatches = text.matchAll(
    /\b(\d+(?:\.\d+)?)\s*(?:"|''|in\.?|inch(?:es)?)?\s*(?:[wldh]\s*)?[x×]\s*(\d+(?:\.\d+)?)\s*(?:"|''|in\.?|inch(?:es)?)?(?:\s*[x×]\s*(\d+(?:\.\d+)?)\s*(?:"|''|in\.?|inch(?:es)?)?)?/gi,
  );
  for (const m of dimMatches) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const hasThird = Boolean(m[3]);
    if (hasThird || Math.max(a, b) >= 10) {
      return false;
    }
  }

  return true;
}

export async function buildNeedsReviewBackfillSummary(): Promise<NeedsReviewBackfillSummary> {
  const db = getDb();
  const truth = loadCachedHarvestTruth();

  // Map cached live proposals by SKU for fast lookup
  const cachedBySku = new Map<
    string,
    {
      liveTitle?: string;
      liveDesc?: string;
      liveImage?: string;
      liveGallery?: string[];
      liveConstruction?: string;
      liveSlug?: string;
      sourceHint?: string;
    }
  >();

  for (const fam of truth?.tab1Families ?? []) {
    for (const sku of fam.globalSkus) {
      const key = sku.toUpperCase();
      const entry = cachedBySku.get(key) ?? {};
      for (const p of fam.sharedProposals ?? []) {
        if (p.field === "marketing_description" && typeof p.proposedValue === "string") {
          entry.liveDesc = p.proposedValue;
          entry.sourceHint = p.source;
        }
        if (p.field === "construction_details" && typeof p.proposedValue === "string") {
          entry.liveConstruction = p.proposedValue;
        }
        if (p.field === "image_url" && typeof p.proposedValue === "string") {
          entry.liveImage = p.proposedValue;
        }
        if (p.field === "gallery_image_urls" && Array.isArray(p.proposedValue)) {
          entry.liveGallery = p.proposedValue.map(String).filter(Boolean);
        }
        if (p.field === "slug" && typeof p.proposedValue === "string") {
          entry.liveSlug = p.proposedValue;
        }
      }
      for (const sk of fam.perSkuProposals ?? []) {
        if (sk.globalSku.toUpperCase() !== key) continue;
        for (const p of sk.proposals ?? []) {
          if (p.field === "slug" && typeof p.proposedValue === "string" && !entry.liveSlug) {
            entry.liveSlug = p.proposedValue;
          }
          if (p.field === "image_url" && typeof p.proposedValue === "string" && !entry.liveImage) {
            entry.liveImage = p.proposedValue;
          }
        }
      }
      cachedBySku.set(key, entry);
    }
  }
  for (const c of truth?.tab2Conflicts ?? []) {
    const key = c.globalSku.toUpperCase();
    const entry = cachedBySku.get(key) ?? {};
    if (c.field === "storefront_display_title" && typeof c.liveValue === "string") {
      entry.liveTitle = c.liveValue;
    }
    if (c.field === "marketing_description" && typeof c.liveValue === "string" && !entry.liveDesc) {
      entry.liveDesc = c.liveValue;
    }
    if (c.field === "image_url" && typeof c.liveValue === "string" && !entry.liveImage) {
      entry.liveImage = c.liveValue;
    }
    if (c.field === "gallery_image_urls" && Array.isArray(c.liveValue) && !entry.liveGallery?.length) {
      entry.liveGallery = c.liveValue.map(String).filter(Boolean);
    }
    cachedBySku.set(key, entry);
  }

  // Load active ecommerce_listings + finished_goods_catalog + third_party_sources
  const [rows, tpRows] = await Promise.all([
    db
      .select({
        listingId: ecommerce_listings.id,
        globalSku: ecommerce_listings.global_sku,
        productName: ecommerce_listings.product_name,
        storefrontDisplayTitle: ecommerce_listings.storefront_display_title,
        marketingDescription: ecommerce_listings.marketing_description,
        constructionDetails: ecommerce_listings.construction_details,
        galleryImageUrls: ecommerce_listings.gallery_image_urls,
        seoTitle: ecommerce_listings.seo_title,
        seoDescription: ecommerce_listings.seo_description,
        slug: ecommerce_listings.slug,
        collectionLabel: ecommerce_listings.collection_label,
        drawingSection: ecommerce_listings.drawing_section,
        productArchetype: ecommerce_listings.product_archetype,
        operatorLockedFields: ecommerce_listings.operator_locked_fields,
        imageUrl: finished_goods_catalog.image_url,
        warrantyTermMonths: finished_goods_catalog.warranty_term_months,
        warrantyCovers: finished_goods_catalog.warranty_covers,
        productOrigin: sku_mappings.product_origin,
        skuAttributes: sku_mappings.attributes,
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
      .where(isNull(ecommerce_listings.archived_at))
      .orderBy(asc(ecommerce_listings.global_sku)),
    db
      .select({
        globalSku: third_party_sources.global_sku,
        vendorName: third_party_sources.vendor_name,
      })
      .from(third_party_sources),
  ]);

  const tpBrandBySku = new Map<string, string>();
  for (const tp of tpRows) {
    if (tp.globalSku) {
      tpBrandBySku.set(tp.globalSku.toUpperCase(), tp.vendorName || "Partner Brand");
    }
  }

  const items: NeedsReviewProductBackfill[] = [];
  const itemByListingId = new Map<string, NeedsReviewProductBackfill>();
  const familyAlignmentEntries: Array<{
    listingId: string;
    globalSku: string;
    friendlyName: string;
    needsFriendlyName: boolean;
    heroImageUrl: string | null;
    isThirdParty: boolean;
    familyGroupKey: string;
    locked: Set<string>;
    currentDesc: string | null;
    currentConstruction: string | null;
    effectiveDesc: string | null;
    effectiveConstruction: string | null;
  }> = [];
  const counts = {
    photos: 0,
    descriptions: 0,
    materialsAndCare: 0,
    warranty: 0,
    googleSearch: 0,
  };
  let totalBlankFieldsReady = 0;

  for (const row of rows) {
    const sku = row.globalSku.toUpperCase();
    const locked = new Set(
      (Array.isArray(row.operatorLockedFields) ? row.operatorLockedFields : []).map(
        (x) => String(x),
      ),
    );
    const cached = cachedBySku.get(sku);
    const hasLaydOrMissingRiser =
      /\bLay'd\b/i.test(row.storefrontDisplayTitle ?? "") ||
      (/\bW\/\s*Risers?\b/i.test(row.storefrontDisplayTitle ?? "") &&
        /\b\d+"\s*Risers?\b/i.test(row.productName ?? ""));
    const nameCheck = hasLaydOrMissingRiser
      ? generateCleanFriendlyProductName(row.productName, [
          row.storefrontDisplayTitle,
          cached?.liveTitle,
          sku,
        ])
      : generateCleanFriendlyProductName(row.storefrontDisplayTitle, [
          row.productName,
          cached?.liveTitle,
          sku,
        ]);
    const archetypeCtx = {
      globalSku: sku,
      productName: nameCheck.cleanTitle || row.productName,
      drawingSection: row.drawingSection,
      productArchetype: row.productArchetype,
    };
    const warranty = resolveWarrantyDefaults({
      ...archetypeCtx,
      productOrigin: row.productOrigin,
      thirdPartyBrand: tpBrandBySku.get(sku) ?? null,
      hasThirdPartySource: tpBrandBySku.has(sku),
      collectionLabel: row.collectionLabel,
    });

    const fields: NeedsReviewBlankFieldItem[] = [];

    // 0. Product Name cleanup (embedded size mismatch like 36"x36" on 42X42, Lay'd/riser repair, or orientation mismatch)
    const currentDisplayTitle = normText(row.storefrontDisplayTitle);
    if (!locked.has("storefront_display_title") && !locked.has("title")) {
      if (currentDisplayTitle) {
        const sizeMismatch = detectSkuTitleSizeMismatch(sku, currentDisplayTitle);
        const titleClean = hasLaydOrMissingRiser
          ? generateCleanFriendlyProductName(row.productName, [
              currentDisplayTitle,
              cached?.liveTitle,
              sku,
            ])
          : generateCleanFriendlyProductName(currentDisplayTitle, [
              row.productName,
              cached?.liveTitle,
              sku,
            ]);
        const orientTitle = fixOrientationCopyForSku(sku, currentDisplayTitle);
        const armMismatch = detectSkuTitleArmMismatch({
          globalSku: sku,
          productName: row.productName,
          storefrontDisplayTitle: currentDisplayTitle,
        });
        const targetTitle = armMismatch.mismatched && armMismatch.cleanedTitle
          ? generateCleanFriendlyProductName(armMismatch.cleanedTitle).cleanTitle ||
            armMismatch.cleanedTitle
          : orientTitle.changed
            ? generateCleanFriendlyProductName(orientTitle.fixed).cleanTitle || orientTitle.fixed
            : titleClean.cleanTitle;
        if (
          targetTitle &&
          !looksLikeRawSku(targetTitle) &&
          (sizeMismatch.mismatched ||
            titleClean.hadDimensions ||
            orientTitle.changed ||
            hasLaydOrMissingRiser ||
            armMismatch.mismatched) &&
          targetTitle !== currentDisplayTitle
        ) {
          fields.push({
            field: "storefront_display_title",
            plainLabel: "Product Name",
            proposedValue: targetTitle,
            sourceLabel: "CC Patio Naming Standard",
            cleanedNotice: armMismatch.mismatched
              ? 'Removed Erroneous "With Arms"'
              : hasLaydOrMissingRiser
                ? "Fixed Name / Risers"
                : "Fixed Size/Orientation",
            reason: armMismatch.mismatched
              ? 'SKU/ERP specs indicate an armless chair/stool, not "With Arms"'
              : hasLaydOrMissingRiser
                ? "Restored canonical Laylo name and riser specification"
                : sizeMismatch.mismatched
                  ? `Title size (${sizeMismatch.titleSize}) did not match SKU (${sizeMismatch.skuSize})`
                  : orientTitle.changed
                    ? "Aligned Left/Right orientation wording with SKU"
                    : "Removed embedded size from main title (shown dynamically under title)",
          });
          counts.descriptions += 1;
        }
      }
    }

    // 1. Main Photo (blank or staging ccpatiodev2 URL)
    const currentImage = normText(row.imageUrl);
    if (!locked.has("image_url")) {
      if (currentImage && /ccpatiodev2\.primeview\.com/i.test(currentImage)) {
        const upgraded = upgradeStagingMediaUrlToLive(currentImage);
        if (upgraded) {
          fields.push({
            field: "image_url",
            plainLabel: "Main Product Photo",
            proposedValue: upgraded,
            sourceLabel: "Live Website (ccpatio.com)",
            cleanedNotice: "Upgraded to Live Photo",
            reason: "Upgraded staging media URL to live ccpatio.com photo",
          });
          counts.photos += 1;
        }
      } else if (!currentImage && cached?.liveImage) {
        const upgraded = upgradeStagingMediaUrlToLive(cached.liveImage) ?? cached.liveImage;
        fields.push({
          field: "image_url",
          plainLabel: "Main Product Photo",
          proposedValue: upgraded,
          sourceLabel: "Live Website (ccpatio.com)",
          cleanedNotice: null,
          reason: "Hub photo is blank; pre-filled from Live Website",
        });
        counts.photos += 1;
      }
    }

    // 2. Extra Gallery Photos (blank OR containing staging ccpatiodev2 URLs)
    const currentGallery = Array.isArray(row.galleryImageUrls)
      ? (row.galleryImageUrls as string[]).filter(Boolean)
      : [];
    const heroForGalleryExclude =
      upgradeStagingMediaUrlToLive(currentImage) ?? currentImage ?? null;
    if (!locked.has("gallery_image_urls")) {
      if (currentGallery.length === 0 && cached?.liveGallery?.length) {
        const upgradedUrls = dedupeGalleryImageUrls(
          cached.liveGallery.map((u) => upgradeStagingMediaUrlToLive(u) ?? u),
          { excludeHeroUrl: heroForGalleryExclude },
        );
        fields.push({
          field: "gallery_image_urls",
          plainLabel: "Extra Gallery Photos",
          proposedValue: upgradedUrls.join("\n"),
          galleryUrls: upgradedUrls,
          sourceLabel: "Live Website (ccpatio.com)",
          cleanedNotice: null,
          reason: `Hub gallery is blank; ${upgradedUrls.length} photo${upgradedUrls.length === 1 ? "" : "s"} ready from Live Website`,
        });
        counts.photos += 1;
      } else if (
        currentGallery.some((u) => /ccpatiodev2\.primeview\.com/i.test(u)) ||
        // Also propose when path-duplicates already exist after a prior staging rewrite.
        dedupeGalleryImageUrls(currentGallery, {
          excludeHeroUrl: heroForGalleryExclude,
        }).length !== currentGallery.length
      ) {
        const hadStaging = currentGallery.some((u) =>
          /ccpatiodev2\.primeview\.com/i.test(u),
        );
        const upgradedUrls = dedupeGalleryImageUrls(currentGallery, {
          excludeHeroUrl: heroForGalleryExclude,
        });
        fields.push({
          field: "gallery_image_urls",
          plainLabel: "Extra Gallery Photos",
          proposedValue: upgradedUrls.join("\n"),
          galleryUrls: upgradedUrls,
          sourceLabel: "Live Website (ccpatio.com)",
          cleanedNotice: hadStaging ? "Upgraded to Live Photo" : "Deduped Gallery Photos",
          reason: hadStaging
            ? "Upgraded staging gallery URLs to live ccpatio.com photos"
            : "Removed duplicate gallery URLs (and hero repeats) after host normalize",
        });
        counts.photos += 1;
      }
    }

    // 3. Product Description (blank OR existing e-com copy with legacy steel / orientation mismatch)
    const currentDesc = normText(row.marketingDescription);
    if (!locked.has("marketing_description") && !nameCheck.needsFriendlyName) {
      if (!currentDesc) {
        const rawCandidate =
          cached?.liveDesc ||
          buildArchetypeSafeDescription({
            ...archetypeCtx,
            cleanTitle: nameCheck.cleanTitle,
            collectionLabel: row.collectionLabel,
            isThirdParty: warranty.isThirdParty,
          });
        const scrubbed = scrubPolicyCopy(rawCandidate);
        const orientFixed = fixOrientationCopyForSku(sku, scrubbed.cleaned);
        const safeDesc = sanitizeGeneratedCopyForArchetype(orientFixed.fixed, {
          ...archetypeCtx,
          field: "marketing_description",
          cleanTitle: nameCheck.cleanTitle,
          isThirdParty: warranty.isThirdParty,
        });
        if (safeDesc) {
          fields.push({
            field: "marketing_description",
            plainLabel: "Product Description",
            proposedValue: safeDesc,
            sourceLabel: cached?.liveDesc ? "Live Website (ccpatio.com)" : "CC Patio Brand Copy",
            cleanedNotice: orientFixed.changed
              ? "Fixed Size/Orientation"
              : calmScrubNotice(scrubbed.diffs),
            reason: cached?.liveDesc
              ? "Hub description is blank; pre-filled from Live Website"
              : "Hub description is blank; pre-filled from CC Patio brand copy",
          });
          counts.descriptions += 1;
        }
      } else {
        // Strictly E-Commerce layer (`ecommerce_listings.marketing_description`) — NEVER finished_goods_catalog.description (Rule #4)
        const scrubbed = scrubPolicyCopy(currentDesc);
        const orientFixed = fixOrientationCopyForSku(sku, scrubbed.cleaned);
        const hasSteelFix = scrubbed.diffs.some((d) => d.rule === "aluminum_only");
        if (
          (hasSteelFix && orientFixed.fixed !== currentDesc) ||
          orientFixed.changed
        ) {
          fields.push({
            field: "marketing_description",
            plainLabel: "Product Description",
            proposedValue: orientFixed.fixed,
            sourceLabel: "Aluminum-Only E-Com Cleanup",
            cleanedNotice: hasSteelFix
              ? "Cleaned for Aluminum-Only"
              : "Fixed Size/Orientation",
            reason: hasSteelFix
              ? "Existing e-commerce description mentions steel framing"
              : "Aligned Left/Right orientation copy with SKU",
          });
          counts.descriptions += 1;
        }
      }
    }

    // 4. Materials & Care (blank OR existing e-com copy with legacy steel / orientation mismatch)
    const currentConstruction = normText(row.constructionDetails);
    if (!locked.has("construction_details")) {
      if (!currentConstruction) {
        const rawCandidate =
          cached?.liveConstruction ||
          buildArchetypeSafeMaterialsAndCare({
            ...archetypeCtx,
            isThirdParty: warranty.isThirdParty,
          });
        const scrubbed = scrubPolicyCopy(rawCandidate);
        const safeConstruction = sanitizeGeneratedCopyForArchetype(scrubbed.cleaned, {
          ...archetypeCtx,
          field: "construction_details",
          cleanTitle: nameCheck.cleanTitle,
          isThirdParty: warranty.isThirdParty,
        });
        if (safeConstruction) {
          fields.push({
            field: "construction_details",
            plainLabel: "Materials & Care",
            proposedValue: safeConstruction,
            sourceLabel: cached?.liveConstruction ? "Live Website (ccpatio.com)" : "CC Patio Care Defaults",
            cleanedNotice: calmScrubNotice(scrubbed.diffs),
            reason: "Hub Materials & Care is blank; pre-filled for Aluminum-Only care",
          });
          counts.materialsAndCare += 1;
        }
      } else {
        const scrubbed = scrubPolicyCopy(currentConstruction);
        const orientFixed = fixOrientationCopyForSku(sku, scrubbed.cleaned);
        const hasSteelFix = scrubbed.diffs.some((d) => d.rule === "aluminum_only");
        if (
          (hasSteelFix && orientFixed.fixed !== currentConstruction) ||
          orientFixed.changed
        ) {
          fields.push({
            field: "construction_details",
            plainLabel: "Materials & Care",
            proposedValue: orientFixed.fixed,
            sourceLabel: "Aluminum-Only E-Com Cleanup",
            cleanedNotice: hasSteelFix
              ? "Cleaned for Aluminum-Only"
              : "Fixed Size/Orientation",
            reason: hasSteelFix
              ? "Existing e-commerce Materials & Care mentions steel framing"
              : "Aligned Left/Right orientation wording with SKU",
          });
          counts.materialsAndCare += 1;
        }
      }
    }

    // 5. Warranty (blank only — using 3rd-party & archetype stone/non-stone detection!)
    const currentWarranty = formatWarrantySummary(
      row.warrantyTermMonths,
      row.warrantyCovers,
    );
    if (!locked.has("warranty_covers") && !locked.has("warranty_term_months") && !currentWarranty) {
      fields.push({
        field: "warranty_summary",
        plainLabel: "Warranty",
        proposedValue: warranty.warrantyLabel,
        warrantyTermMonths: warranty.warrantyTermMonths,
        warrantyCovers: warranty.warrantyCovers,
        sourceLabel: warranty.isThirdParty ? "3rd-Party Brand Policy" : "CC Patio Warranty Policy",
        cleanedNotice: null,
        reason: `Hub warranty is blank; matched ${warranty.brandReason}`,
      });
      counts.warranty += 1;
    }

    // 6. Google Search Title, Summary & Deterministic URL Slug
    const currentSeoTitle = normText(row.seoTitle);
    const currentSeoDesc = normText(row.seoDescription);
    const currentSlug = normText(row.slug);
    // Phase 0c: a pre-0c "..."-truncated summary is regenerated (whole sentences); human copy is kept.
    const seoDescNeedsRegen = shouldRegenerateSeoDescription(currentSeoDesc);
    if (!nameCheck.needsFriendlyName && (!currentSeoTitle || seoDescNeedsRegen || !currentSlug)) {
      const seo = generateCleanSeoMetadata({
        cleanTitle: nameCheck.cleanTitle,
        globalSku: sku,
        collectionLabel: row.collectionLabel,
        drawingSection: row.drawingSection,
        productArchetype: row.productArchetype,
        marketingDescription: currentDesc || cached?.liveDesc || null,
        isThirdParty: warranty.isThirdParty,
        existingSlug: currentSlug || cached?.liveSlug || null,
      });
      if (!locked.has("slug") && !currentSlug && seo.slug) {
        fields.push({
          field: "slug",
          plainLabel: "Website Address Slug",
          proposedValue: seo.slug,
          sourceLabel: cached?.liveSlug ? "Live Website (ccpatio.com)" : "CC Patio Search Defaults",
          cleanedNotice: null,
          reason: "Hub website slug is blank; pre-filled cleanly for Store API & permalink sync",
        });
        counts.googleSearch += 1;
      }
      if (!locked.has("seo_title") && !currentSeoTitle && seo.seoTitle) {
        fields.push({
          field: "seo_title",
          plainLabel: "Google Search Title",
          proposedValue: seo.seoTitle,
          sourceLabel: "CC Patio Search Defaults",
          cleanedNotice: null,
          reason: "Hub Google Search Title is blank; pre-filled cleanly under 60 characters",
        });
        counts.googleSearch += 1;
      }
      if (
        !locked.has("seo_description") &&
        seoDescNeedsRegen &&
        seo.seoDescription &&
        seo.seoDescription !== currentSeoDesc
      ) {
        fields.push({
          field: "seo_description",
          plainLabel: "Google Search Summary",
          proposedValue: seo.seoDescription,
          sourceLabel: "CC Patio Search Defaults",
          cleanedNotice: currentSeoDesc ? "Rewrote Cut-Off Summary" : null,
          reason: currentSeoDesc
            ? 'Hub Google Search Summary was cut off with "..."; rewritten as whole sentences (120–155 characters)'
            : "Hub Google Search Summary is blank; pre-filled cleanly for search results",
        });
        counts.googleSearch += 1;
      }
    }

    const proposedDescField = fields.find((f) => f.field === "marketing_description");
    const proposedConsField = fields.find((f) => f.field === "construction_details");
    const resolvedHeroUrl =
      upgradeStagingMediaUrlToLive(currentImage) ??
      currentImage ??
      cached?.liveImage ??
      null;
    const friendlyName = nameCheck.needsFriendlyName
      ? `Needs Friendly Name (${sku})`
      : nameCheck.cleanTitle;

    const famKey = websiteFamilyKeyFor({
      globalSku: sku,
      productName: row.productName,
      storefrontDisplayTitle: row.storefrontDisplayTitle,
      attributes: (row.skuAttributes as Record<string, unknown> | null) ?? null,
    });
    const collScope = familyCollectionScopeKey({
      globalSku: sku,
      collectionLabel: row.collectionLabel,
    });
    const configSubKey = copyConfigurationSubKeyFor({
      globalSku: sku,
      productName: row.productName,
      storefrontDisplayTitle: row.storefrontDisplayTitle,
    });
    familyAlignmentEntries.push({
      listingId: row.listingId,
      globalSku: sku,
      friendlyName,
      needsFriendlyName: nameCheck.needsFriendlyName,
      heroImageUrl: resolvedHeroUrl,
      isThirdParty: warranty.isThirdParty,
      familyGroupKey: `${famKey}::${collScope}::${configSubKey}`,
      locked,
      currentDesc,
      currentConstruction,
      effectiveDesc: proposedDescField?.proposedValue ?? currentDesc,
      effectiveConstruction: proposedConsField?.proposedValue ?? currentConstruction,
    });

    if (fields.length > 0) {
      totalBlankFieldsReady += fields.length;
      const item: NeedsReviewProductBackfill = {
        listingId: row.listingId,
        globalSku: sku,
        friendlyName,
        needsFriendlyName: nameCheck.needsFriendlyName,
        heroImageUrl: resolvedHeroUrl,
        isThirdParty: warranty.isThirdParty,
        fields,
      };
      items.push(item);
      itemByListingId.set(row.listingId, item);
    }
  }

  // NEW P1-4 + R3 P1-1: Surface drifted multi-size family copy in Needs Review so a 1-click fill
  // brings all unlocked siblings (in the same structural config sub-key) into 100% copy harmony,
  // while blocking ALL-CAPS ERP memos, short title-echoes, and WxD SKU dims from seeding.
  const byFamilyGroup = new Map<string, typeof familyAlignmentEntries>();
  for (const entry of familyAlignmentEntries) {
    if (!entry.familyGroupKey || entry.familyGroupKey.startsWith("::")) continue;
    const list = byFamilyGroup.get(entry.familyGroupKey) ?? [];
    list.push(entry);
    byFamilyGroup.set(entry.familyGroupKey, list);
  }
  const normalizeForFacingCompare = (text: string) =>
    text
      .replace(/\b(?:left|right)[- ]?(?:side|hand)?(?:\s+arm)?(?:\s+facing)?\b/gi, "<FACING>")
      .replace(/\s+/g, " ")
      .trim();

  for (const members of byFamilyGroup.values()) {
    if (members.length < 2) continue;

    for (const spec of [
      {
        field: "marketing_description" as const,
        plainLabel: "Product Description",
        lockKeys: ["marketing_description", "description"],
        getCurrent: (m: (typeof familyAlignmentEntries)[number]) => m.currentDesc,
        getEffective: (m: (typeof familyAlignmentEntries)[number]) => m.effectiveDesc,
        countKey: "descriptions" as const,
      },
      {
        field: "construction_details" as const,
        plainLabel: "Materials & Care",
        lockKeys: ["construction_details"],
        getCurrent: (m: (typeof familyAlignmentEntries)[number]) => m.currentConstruction,
        getEffective: (m: (typeof familyAlignmentEntries)[number]) => m.effectiveConstruction,
        countKey: "materialsAndCare" as const,
      },
    ]) {
      const nonEmpty = members
        .map((m) => ({
          member: m,
          val: spec.getEffective(m)?.trim() ?? "",
          locked: spec.lockKeys.some((k) => m.locked.has(k)),
        }))
        .filter((x) => x.val.length > 0);
      if (nonEmpty.length === 0) continue;

      const distinctAcrossMembers = new Set(
        members.map((m) => normalizeForFacingCompare(spec.getEffective(m)?.trim() ?? "")),
      );
      if (distinctAcrossMembers.size <= 1) continue;

      // R3 P1-1: Never allow an ALL-CAPS ERP memo, short title-echo, or specific WxD SKU
      // dimension string to win as the canonical family copy seed — even if operator-locked!
      const qualified = nonEmpty.filter((x) =>
        isQualifiedCanonicalFamilyCopy(spec.field, x.val),
      );
      if (qualified.length === 0) continue;

      // Pick canonical family copy from qualified candidates only:
      // prefer operator-locked qualified sibling (longest), else mode (tie-break longest)
      const lockedCandidates = qualified.filter((x) => x.locked);
      let canonicalRaw: string;
      if (lockedCandidates.length > 0) {
        lockedCandidates.sort((a, b) => b.val.length - a.val.length);
        canonicalRaw = lockedCandidates[0]!.val;
      } else {
        const freq = new Map<string, { count: number; sample: string }>();
        for (const cand of qualified) {
          const normKey = normalizeForFacingCompare(cand.val);
          const prev = freq.get(normKey);
          if (prev) {
            prev.count += 1;
            if (cand.val.length > prev.sample.length) prev.sample = cand.val;
          } else {
            freq.set(normKey, { count: 1, sample: cand.val });
          }
        }
        const ranked = [...freq.values()].sort(
          (a, b) => b.count - a.count || b.sample.length - a.sample.length,
        );
        canonicalRaw = ranked[0]!.sample;
      }

      const canonicalClean = scrubPolicyCopy(canonicalRaw).cleaned;
      if (!canonicalClean) continue;

      for (const m of members) {
        const isLocked = spec.lockKeys.some((k) => m.locked.has(k));
        if (isLocked) continue;
        const targetVal = fixOrientationCopyForSku(m.globalSku, canonicalClean).fixed;
        const currentEff = spec.getEffective(m)?.trim() ?? "";
        if (normalizeForFacingCompare(currentEff) === normalizeForFacingCompare(targetVal)) {
          continue;
        }
        const currentDb = spec.getCurrent(m)?.trim() ?? "";
        if (currentDb === targetVal) continue;

        let item = itemByListingId.get(m.listingId);
        if (!item) {
          item = {
            listingId: m.listingId,
            globalSku: m.globalSku,
            friendlyName: m.friendlyName,
            needsFriendlyName: m.needsFriendlyName,
            heroImageUrl: m.heroImageUrl,
            isThirdParty: m.isThirdParty,
            fields: [],
          };
          items.push(item);
          itemByListingId.set(m.listingId, item);
        }

        const existingIdx = item.fields.findIndex((f) => f.field === spec.field);
        const proposal: NeedsReviewBlankFieldItem = {
          field: spec.field,
          plainLabel: spec.plainLabel,
          proposedValue: targetVal,
          sourceLabel: "Family Copy Alignment",
          cleanedNotice: "Aligned Family Copy",
          reason: "Aligns sibling copy across multi-size family for storefront consistency",
        };
        if (existingIdx >= 0) {
          item.fields[existingIdx] = proposal;
        } else {
          item.fields.push(proposal);
          totalBlankFieldsReady += 1;
          counts[spec.countKey] += 1;
        }
      }
    }
  }

  // Live DB check on the standalone uncurated SKUs
  const standaloneSkus = Object.keys(STANDALONE_FRIENDLY_LABELS).filter(
    isStandaloneHideCandidateSku,
  );
  const standaloneRows = await db
    .select({
      globalSku: sku_mappings.global_sku,
      originalName: sku_mappings.original_name,
      syncToWoo: sku_mappings.sync_to_woo,
      isWebVisible: finished_goods_catalog.is_web_visible,
    })
    .from(sku_mappings)
    .leftJoin(
      finished_goods_catalog,
      eq(finished_goods_catalog.global_sku, sku_mappings.global_sku),
    )
    .where(inArray(sku_mappings.global_sku, standaloneSkus));

  const standaloneMap = new Map(
    standaloneRows.map((r) => [r.globalSku.toUpperCase(), r]),
  );

  const standaloneUncurated: StandaloneUncuratedItem[] = standaloneSkus
    .filter((sku) => standaloneMap.has(sku))
    .map((sku) => {
      const r = standaloneMap.get(sku)!;
      const meta = STANDALONE_FRIENDLY_LABELS[sku];
      return {
        globalSku: sku,
        friendlyName: meta.friendlyName,
        originalName: r.originalName || meta.friendlyName,
        currentlyOnWebsite: Boolean(r.syncToWoo),
        reason: meta.reason,
      };
    });

  const activeChildVariations: ActiveChildVariationNote[] = (
    truth?.tab3UnlistedSynced12 ?? []
  )
    .filter((x) => x.classification === "active_child_variation")
    .map((x) => ({
      globalSku: x.globalSku,
      parentName: x.stagingParentName || generateCleanFriendlyProductName(x.originalName).cleanTitle || x.globalSku,
      sizeLabel: (x.stagingAttributes ?? []).join(" · ") || "Size variation",
    }));

  return {
    generatedAt: truth?.generatedAt ?? null,
    productsWithBlankFields: items.length,
    totalBlankFieldsReady,
    countsByCategory: counts,
    items,
    standaloneUncurated,
    activeChildVariationsCount: activeChildVariations.length,
    activeChildVariations,
  };
}

// ── Off-Website / Factory Catalog (Katana Finished Goods Without Website Listing)

export async function listOffWebsiteFactoryCatalog(input: {
  q?: string;
  limit?: number;
  offset?: number;
}): Promise<{
  totalCount: number;
  rows: OffWebsiteFactoryCatalogRow[];
}> {
  const db = getDb();
  const q = (input.q ?? "").trim();
  const limit = Math.min(Math.max(input.limit ?? 60, 1), 150);
  const offset = Math.max(input.offset ?? 0, 0);

  const searchCond = q
    ? or(
        ilike(finished_goods_catalog.global_sku, `%${q}%`),
        ilike(sku_mappings.original_name, `%${q}%`),
        ilike(sku_mappings.category, `%${q}%`),
      )
    : undefined;

  // Finished goods without an active ecommerce_listings row (the 968 Katana finished-goods pool)
  const baseWhere = and(
    isNull(ecommerce_listings.id),
    eq(sku_mappings.item_type, "finished_good"),
    searchCond,
  );

  const [countRows, dataRows] = await Promise.all([
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(finished_goods_catalog)
      .leftJoin(
        sku_mappings,
        eq(sku_mappings.global_sku, finished_goods_catalog.global_sku),
      )
      .leftJoin(
        ecommerce_listings,
        and(
          eq(ecommerce_listings.global_sku, finished_goods_catalog.global_sku),
          isNull(ecommerce_listings.archived_at),
        ),
      )
      .where(baseWhere),
    db
      .select({
        globalSku: finished_goods_catalog.global_sku,
        imageUrl: finished_goods_catalog.image_url,
        fgMsrp: finished_goods_catalog.msrp,
        fgCost: finished_goods_catalog.cost,
        originalName: sku_mappings.original_name,
        category: sku_mappings.category,
        katanaVariantId: sku_mappings.katana_variant_id,
        syncToWoo: sku_mappings.sync_to_woo,
        baseCost: sku_mappings.base_cost,
        shipLength: catalog_ship_profiles.length_in,
        shipWidth: catalog_ship_profiles.width_in,
        shipHeight: catalog_ship_profiles.height_in,
        shipWeight: catalog_ship_profiles.weight_lb,
      })
      .from(finished_goods_catalog)
      .leftJoin(
        sku_mappings,
        eq(sku_mappings.global_sku, finished_goods_catalog.global_sku),
      )
      .leftJoin(
        ecommerce_listings,
        and(
          eq(ecommerce_listings.global_sku, finished_goods_catalog.global_sku),
          isNull(ecommerce_listings.archived_at),
        ),
      )
      .leftJoin(
        catalog_ship_profiles,
        eq(catalog_ship_profiles.global_sku, finished_goods_catalog.global_sku),
      )
      .where(baseWhere)
      .orderBy(asc(finished_goods_catalog.global_sku))
      .limit(limit)
      .offset(offset),
  ]);

  const rows: OffWebsiteFactoryCatalogRow[] = dataRows.map((r) => {
    const nameRes = generateCleanFriendlyProductName(r.originalName, [r.globalSku]);
    const msrp = normMoney(r.fgMsrp);
    const cost = normMoney(r.fgCost) ?? normMoney(r.baseCost);
    const hasBoxSize =
      Number(r.shipLength ?? 0) > 0 &&
      Number(r.shipWidth ?? 0) > 0 &&
      Number(r.shipHeight ?? 0) > 0 &&
      Number(r.shipWeight ?? 0) > 0;
    const hasKatanaLink = r.katanaVariantId != null && Number(r.katanaVariantId) > 0;
    const hasAdminPrice = msrp != null && msrp > 0;
    const hasFactoryCost = cost != null && cost > 0;
    const hasPositiveMargin =
      hasAdminPrice && hasFactoryCost ? msrp! > cost! : false;

    const readiness = plainEnglishReadinessPills({
      hasKatanaLink,
      hasBoxSize,
      hasAdminPrice,
      hasFactoryCost,
      hasPositiveMargin,
    });

    return {
      globalSku: r.globalSku,
      listingId: null,
      friendlyName: nameRes.needsFriendlyName
        ? "Needs Friendly Name"
        : nameRes.cleanTitle,
      needsFriendlyName: nameRes.needsFriendlyName,
      category:
        r.category && !/^finished good$/i.test(r.category.trim())
          ? r.category.trim()
          : "Factory Catalog",
      imageUrl: upgradeStagingMediaUrlToLive(r.imageUrl) ?? normText(r.imageUrl),
      hasListing: false,
      syncToWoo: Boolean(r.syncToWoo),
      hubPriceUsd: msrp,
      readyForWebsite: readiness.ready,
      readinessPills: readiness.pills,
    };
  });

  return {
    totalCount: countRows[0]?.count ?? rows.length,
    rows,
  };
}

// ── Website Page Cleanup (For Web Team) — Plain English, Zero snake_case ─────

const COASTAL_ALUMINUM_PDP_REPLACEMENT =
  "Online orders are crafted exclusively in rust-proof, marine-grade powder-coated aluminum for coastal marine-layer and all-climate warranty protection. Custom steel-frame builds are available through our showrooms.";

function isEcommerceProductUrl(url: string | null | undefined): boolean {
  const raw = String(url ?? "").trim();
  if (!raw) return false;
  try {
    return /^\/product\/[^/]+/i.test(new URL(raw).pathname);
  } catch {
    return /\/product\/[^/]+/i.test(raw);
  }
}

function isTrackingPixelAsset(value: string | null | undefined): boolean {
  const raw = String(value ?? "").trim().toLowerCase();
  if (!raw) return false;
  return (
    /bat\.bing\.com/i.test(raw) ||
    /facebook\.com\/tr\b/i.test(raw) ||
    /google-analytics\.com/i.test(raw) ||
    /googletagmanager\.com/i.test(raw) ||
    /doubleclick\.net/i.test(raw) ||
    /analytics\.google\.com/i.test(raw)
  );
}

const CLEANUP_CATEGORY_MAP: Record<
  string,
  { issueType: string; priority: "High" | "Medium" | "Low"; defaultFix: string }
> = {
  legacy_steel_claim: {
    issueType: "Mentions Steel Frames",
    priority: "High",
    defaultFix: "Replace steel wording with marine-grade powder-coated aluminum on this online product page.",
  },
  humid_climate_holdover: {
    issueType: "Coastal / Humid Climate Holdover Copy",
    priority: "Medium",
    defaultFix: COASTAL_ALUMINUM_PDP_REPLACEMENT,
  },
  stale_pu_price_popup: {
    issueType: "Outdated Gallery Popup Price",
    priority: "High",
    defaultFix: "Remove hardcoded dollar price from the gallery popup card.",
  },
  broken_image: {
    issueType: "Broken Website Photo",
    priority: "High",
    defaultFix: "Replace the broken image link with the active product photo.",
  },
  stray_sitemap_url: {
    issueType: "Duplicate / Draft Product URL",
    priority: "Medium",
    defaultFix: "Redirect or remove the extra draft URL from the sitemap.",
  },
  hub_copy_typo: {
    issueType: "Wording Typo",
    priority: "Low",
    defaultFix: "Approve scrubbed replacement in Needs Review.",
  },
  stale_storefront_price: {
    issueType: "Website Price Differs from Hub",
    priority: "Medium",
    defaultFix: "Verify approved Hub price (Admin Only) and sync Hub to Website.",
  },
};

export function isActionableFinishSwatchSku(sku: string | null | undefined): boolean {
  const s = String(sku ?? "").trim().toUpperCase();
  if (!s) return false;
  // Always keep any of the 32 canonical e-commerce finishes
  if (ecommerceFinishBySku(s) != null) return true;
  // Drop retired aliases whose canonical 32 finish already owns the swatch (e.g. PWD-WILD-RICE, DEC-NILIUM)
  if (resolveEcommerceFinishSku(s) != null) return false;
  // Drop junk ("f"), legacy STN-*/DEC-* slab codes, and cutlist tabletop DKT-* codes with numeric dimensions
  if (/^(?:FAB|PWD)-[A-Z0-9]{2,}(?:-[A-Z0-9]{2,})+$/.test(s)) return true;
  if (/^DKT-[A-Z]{3,}$/.test(s)) return true;
  return false;
}

export function sanitizeCleanupPlainEnglish(
  text: string | null | undefined,
  skuToNameMap?: ReadonlyMap<string, string>,
): string {
  let out = String(text ?? "");
  if (!out.trim()) return "";
  // Replace "Hub SSOT" BEFORE standalone "SSOT" so "Hub Hub" can NEVER appear
  out = out
    .replace(/\bHub\s+SSOT\b/gi, "Hub")
    .replace(/\.pu-price/gi, "gallery popup")
    .replace(/\bElementor\b/gi, "page builder")
    .replace(/\bSSOT\b/gi, "Hub")
    .replace(/\bHub\s+Hub\b/gi, "Hub")
    .replace(/\bsync_to_woo\b/gi, "website visibility")
    .replace(/\bin Tab 1\b/gi, "in Needs Review")
    .replace(/`4" Risers`/g, '4" Risers');

  if (skuToNameMap && skuToNameMap.size > 0) {
    out = out.replace(/\b(?:FIN|3P)-[A-Z0-9]+(?:-[A-Z0-9]+)+\b/gi, (rawSku) => {
      const friendly = skuToNameMap.get(rawSku.toUpperCase());
      return friendly ? friendly : rawSku;
    });
  }
  return out.replace(/\s{2,}/g, " ").trim();
}

export function loadWebsitePageCleanupList(): {
  generatedAt: string | null;
  items: WebsitePageCleanupItem[];
  countsByIssue: Array<{ issueType: string; count: number }>;
} {
  const truth = loadCachedHarvestTruth();
  const raw = truth?.tab4Contradictions ?? [];

  // Build SKU -> friendly product name lookup from snapshot families & catalog rows
  const skuToFriendlyName = new Map<string, string>();
  for (const fam of truth?.tab1Families ?? []) {
    const cleanFam = generateCleanFriendlyProductName(fam.cleanFamilyTitle).cleanTitle || fam.cleanFamilyTitle;
    for (const s of fam.globalSkus ?? []) {
      if (s && cleanFam && !looksLikeRawSku(cleanFam)) {
        skuToFriendlyName.set(String(s).toUpperCase(), cleanFam);
      }
    }
    for (const ps of fam.perSkuProposals ?? []) {
      const psName = (ps as { productName?: string | null }).productName ?? null;
      const clean = generateCleanFriendlyProductName(psName, [cleanFam, ps.globalSku]).cleanTitle;
      if (ps.globalSku && clean && !looksLikeRawSku(clean)) {
        skuToFriendlyName.set(String(ps.globalSku).toUpperCase(), clean);
      }
    }
  }
  for (const row of truth?.tab3CatalogRows ?? []) {
    const key = String(row.globalSku ?? "").toUpperCase();
    if (!key || skuToFriendlyName.has(key)) continue;
    const extra = row as { cleanTitle?: string | null; productName?: string | null };
    const clean = generateCleanFriendlyProductName(extra.cleanTitle ?? null, [extra.productName ?? null, key]).cleanTitle;
    if (clean && !looksLikeRawSku(clean)) {
      skuToFriendlyName.set(key, clean);
    }
  }

  const items: WebsitePageCleanupItem[] = [];
  const counts = new Map<string, number>();
  const seenKeys = new Set<string>();
  const swatchGapsByFamily = new Map<
    string,
    Array<{ sku: string; displayName: string; isRoster32: boolean; missingDesc: string }>
  >();
  const seenSwatchSkus = new Set<string>();

  for (const r of raw) {
    if (r.category === "swatch_hover_gap") {
      const sku = String(r.sku ?? "").trim().toUpperCase();
      if (!isActionableFinishSwatchSku(sku) || seenSwatchSkus.has(sku)) {
        continue;
      }
      seenSwatchSkus.add(sku);
      const rosterDef = ecommerceFinishBySku(sku);
      const nameMatch = r.summary.match(/\(([^)]+)\)/);
      const rawDisplay = rosterDef?.displayName || nameMatch?.[1]?.trim() || sku;
      const displayName = rawDisplay.toUpperCase() === sku ? sku : `${rawDisplay} (${sku})`;
      const familyLabel = sku.startsWith("PWD-")
        ? "Powder Coat"
        : sku.startsWith("DKT-")
          ? "Dekton"
          : "Fabric";
      const missingDesc = /swatch_thumb_url/.test(r.summary) && /texture_2k_url/.test(r.summary)
        ? "thumbnail & 2K hover-zoom"
        : /texture_2k_url/.test(r.summary)
          ? "2K hover-zoom"
          : "swatch thumbnail";
      const bucket = swatchGapsByFamily.get(familyLabel) ?? [];
      bucket.push({
        sku,
        displayName,
        isRoster32: rosterDef != null,
        missingDesc,
      });
      swatchGapsByFamily.set(familyLabel, bucket);
      continue;
    }
    const mapped = CLEANUP_CATEGORY_MAP[r.category];
    if (!mapped) continue;

    // Owner Rule #4: Restrict "Mentions Steel Frames" & PDP humid-climate alerts strictly to /product/* e-commerce pages
    if (
      (r.category === "legacy_steel_claim" || r.category === "humid_climate_holdover") &&
      !isEcommerceProductUrl(r.url)
    ) {
      continue;
    }

    // Exclude analytics/ad tracking pixels from Broken Website Photo checks
    if (
      r.category === "broken_image" &&
      (isTrackingPixelAsset(r.evidence) || isTrackingPixelAsset(r.url))
    ) {
      continue;
    }

    const normUrl = String(r.url ?? "")
      .trim()
      .toLowerCase()
      .replace(/\/+$/, "");
    const dedupKey = `${r.category}::${normUrl}::${(r.sku ?? "").toUpperCase()}::${
      r.category === "stale_pu_price_popup" ? r.evidence.slice(0, 60) : ""
    }`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    const cleanSummary = sanitizeCleanupPlainEnglish(r.summary, skuToFriendlyName);
    const rawFix =
      r.category === "humid_climate_holdover"
        ? COASTAL_ALUMINUM_PDP_REPLACEMENT
        : r.recommendedFix || mapped.defaultFix;
    const cleanFix = sanitizeCleanupPlainEnglish(rawFix, skuToFriendlyName);
    const cleanDetail = sanitizeCleanupPlainEnglish(r.evidence, skuToFriendlyName).slice(0, 220);

    items.push({
      id: r.id,
      priority: mapped.priority,
      issueType: mapped.issueType,
      pageUrl: r.url,
      productCode: r.sku && !looksLikeRawSku(r.sku) ? r.sku : null,
      summary: cleanSummary,
      detail: cleanDetail,
      suggestedFix: cleanFix,
    });
    counts.set(mapped.issueType, (counts.get(mapped.issueType) ?? 0) + 1);
  }

  // Emit actionable Finish Swatch Preview Gaps:
  // - Individual rows for any active 32 e-commerce finish missing assets
  // - Clean family-grouped rows listing exact finish names + codes for extended showroom finishes
  const swatchIssueType = "Finish Swatch Preview Gaps";
  for (const [familyLabel, entries] of swatchGapsByFamily.entries()) {
    const roster32Entries = entries.filter((e) => e.isRoster32);
    const showroomEntries = entries
      .filter((e) => !e.isRoster32)
      .sort((a, b) => a.sku.localeCompare(b.sku));

    for (const entry of roster32Entries) {
      items.push({
        id: `C-SWATCH-${entry.sku}`,
        priority: "High",
        issueType: swatchIssueType,
        pageUrl: "https://www.ccpatio.com/online-product/",
        productCode: entry.sku,
        summary: `Active ${familyLabel} swatch ${entry.displayName} is missing ${entry.missingDesc}`,
        detail: `${entry.displayName} (${familyLabel}) requires a high-resolution swatch thumbnail and 2K hover-zoom texture in Finishes Studio.`,
        suggestedFix: "Upload high-resolution swatch thumbnail and 2K hover-zoom texture in Finishes.",
      });
      counts.set(swatchIssueType, (counts.get(swatchIssueType) ?? 0) + 1);
    }

    if (showroomEntries.length > 0) {
      const codeList = showroomEntries.map((e) => e.displayName).join(", ");
      items.push({
        id: `C-SWATCH-FAMILY-${familyLabel.toUpperCase().replace(/\s+/g, "-")}`,
        priority: "Low",
        issueType: swatchIssueType,
        pageUrl: "https://www.ccpatio.com/online-product/",
        productCode: null,
        summary: `${showroomEntries.length} ${familyLabel} finish swatch${showroomEntries.length === 1 ? "" : "es"} missing 2K hover-zoom textures`,
        detail: `${familyLabel} finishes needing 2K hover textures (${showroomEntries.length}): ${codeList}`,
        suggestedFix: "Upload 2K hover-zoom textures and thumbnails for these finishes in Finishes Studio.",
      });
      counts.set(swatchIssueType, (counts.get(swatchIssueType) ?? 0) + 1);
    }
  }

  return {
    generatedAt: truth?.generatedAt ?? null,
    items,
    countsByIssue: [...counts.entries()].map(([issueType, count]) => ({
      issueType,
      count,
    })),
  };
}

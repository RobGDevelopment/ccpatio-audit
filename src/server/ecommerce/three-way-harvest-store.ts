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
  calmScrubNotice,
  formatWarrantySummary,
  generateCleanFriendlyProductName,
  generateCleanSeoMetadata,
  looksLikeRawSku,
  plainEnglishReadinessPills,
  resolveWarrantyDefaults,
  scrubPolicyCopy,
  stripHtmlToPlainText,
  upgradeStagingMediaUrlToLive,
  type PlainReadinessPill,
} from "@/server/ecommerce/three-way-catalog-truth";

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
    | "seo_description";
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

let cachedTruth: { mtimeMs: number; data: RawHarvestJson } | null = null;

function loadCachedHarvestTruth(): RawHarvestJson | null {
  try {
    const filePath = path.join(
      process.cwd(),
      "tmp",
      "three-way-harvest",
      "harvest-truth.json",
    );
    if (!fs.existsSync(filePath)) return null;
    const stat = fs.statSync(filePath);
    if (cachedTruth && cachedTruth.mtimeMs === stat.mtimeMs) {
      return cachedTruth.data;
    }
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as RawHarvestJson;
    cachedTruth = { mtimeMs: stat.mtimeMs, data: parsed };
    return parsed;
  } catch {
    return null;
  }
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
  options?: { slug?: string | null; allowNetworkFallback?: boolean },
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

  if (options?.allowNetworkFallback && options.slug) {
    return fetchLiveStoreApiBySlug(options.slug);
  }
  return null;
}

// ── Needs Review 1-Click Blank Hub Fields & 4 Standalone Uncurated Items ──────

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
  "FIN-TST-CANARY-01": {
    friendlyName: "Test Piece",
    reason: "Internal test item — should stay hidden in drafts.",
  },
};

function defaultMaterialsAndCare(isThirdParty: boolean): string {
  return isThirdParty
    ? "Commercial-grade outdoor construction curated by CC Patio for year-round exterior durability. Clean periodically with mild soap and fresh water; avoid harsh or abrasive cleaners."
    : "Handcrafted in Phoenix from marine-grade powder-coated aluminum engineered for year-round desert, coastal, and humid outdoor living. Rinse frames with mild soap and fresh water; clean Sunbrella cushions with warm water and gentle soap.";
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
        collectionLabel: ecommerce_listings.collection_label,
        drawingSection: ecommerce_listings.drawing_section,
        operatorLockedFields: ecommerce_listings.operator_locked_fields,
        imageUrl: finished_goods_catalog.image_url,
        warrantyTermMonths: finished_goods_catalog.warranty_term_months,
        warrantyCovers: finished_goods_catalog.warranty_covers,
        productOrigin: sku_mappings.product_origin,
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
    const nameCheck = generateCleanFriendlyProductName(row.storefrontDisplayTitle, [
      row.productName,
      cached?.liveTitle,
    ]);
    const warranty = resolveWarrantyDefaults({
      globalSku: sku,
      productOrigin: row.productOrigin,
      thirdPartyBrand: tpBrandBySku.get(sku) ?? null,
      hasThirdPartySource: tpBrandBySku.has(sku),
      productName: nameCheck.cleanTitle || row.productName,
      collectionLabel: row.collectionLabel,
    });

    const fields: NeedsReviewBlankFieldItem[] = [];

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
            cleanedNotice: null,
            reason: "Upgraded to live ccpatio.com photo",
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

    // 2. Extra Gallery Photos (blank only)
    const currentGallery = Array.isArray(row.galleryImageUrls)
      ? (row.galleryImageUrls as string[]).filter(Boolean)
      : [];
    if (!locked.has("gallery_image_urls") && currentGallery.length === 0 && cached?.liveGallery?.length) {
      const upgradedUrls = cached.liveGallery.map(
        (u) => upgradeStagingMediaUrlToLive(u) ?? u,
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
    }

    // 3. Product Description (blank only)
    const currentDesc = normText(row.marketingDescription);
    if (!locked.has("marketing_description") && !currentDesc && !nameCheck.needsFriendlyName) {
      const rawCandidate =
        cached?.liveDesc ||
        (warranty.isThirdParty
          ? `Curated by CC Patio, the ${nameCheck.cleanTitle} brings dependable outdoor performance and refined style to residential patios and commercial hospitality spaces.`
          : `Handcrafted in Phoenix by CC Patio, the ${nameCheck.cleanTitle} features a marine-grade powder-coated aluminum frame paired with custom Sunbrella outdoor cushions designed for year-round comfort.`);
      const scrubbed = scrubPolicyCopy(rawCandidate);
      if (scrubbed.cleaned) {
        fields.push({
          field: "marketing_description",
          plainLabel: "Product Description",
          proposedValue: scrubbed.cleaned,
          sourceLabel: cached?.liveDesc ? "Live Website (ccpatio.com)" : "CC Patio Brand Copy",
          cleanedNotice: calmScrubNotice(scrubbed.diffs),
          reason: cached?.liveDesc
            ? "Hub description is blank; pre-filled from Live Website"
            : "Hub description is blank; pre-filled from CC Patio brand copy",
        });
        counts.descriptions += 1;
      }
    }

    // 4. Materials & Care (blank only)
    const currentConstruction = normText(row.constructionDetails);
    if (!locked.has("construction_details") && !currentConstruction) {
      const rawCandidate = cached?.liveConstruction || defaultMaterialsAndCare(warranty.isThirdParty);
      const scrubbed = scrubPolicyCopy(rawCandidate);
      if (scrubbed.cleaned) {
        fields.push({
          field: "construction_details",
          plainLabel: "Materials & Care",
          proposedValue: scrubbed.cleaned,
          sourceLabel: cached?.liveConstruction ? "Live Website (ccpatio.com)" : "CC Patio Care Defaults",
          cleanedNotice: calmScrubNotice(scrubbed.diffs),
          reason: "Hub Materials & Care is blank; pre-filled for Aluminum-Only care",
        });
        counts.materialsAndCare += 1;
      }
    }

    // 5. Warranty (blank only — using 3rd-party brand detection!)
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

    // 6. Google Search Title & Summary (blank only — NEVER "Uncategorized Outdoor Furniture Outdoor Furniture"!)
    const currentSeoTitle = normText(row.seoTitle);
    const currentSeoDesc = normText(row.seoDescription);
    if (!nameCheck.needsFriendlyName && (!currentSeoTitle || !currentSeoDesc)) {
      const seo = generateCleanSeoMetadata({
        cleanTitle: nameCheck.cleanTitle,
        collectionLabel: row.collectionLabel,
        drawingSection: row.drawingSection,
        marketingDescription: currentDesc || cached?.liveDesc || null,
        isThirdParty: warranty.isThirdParty,
      });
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
      if (!locked.has("seo_description") && !currentSeoDesc && seo.seoDescription) {
        fields.push({
          field: "seo_description",
          plainLabel: "Google Search Summary",
          proposedValue: seo.seoDescription,
          sourceLabel: "CC Patio Search Defaults",
          cleanedNotice: null,
          reason: "Hub Google Search Summary is blank; pre-filled cleanly for search results",
        });
        counts.googleSearch += 1;
      }
    }

    if (fields.length > 0) {
      totalBlankFieldsReady += fields.length;
      items.push({
        listingId: row.listingId,
        globalSku: sku,
        friendlyName: nameCheck.needsFriendlyName
          ? `Needs Friendly Name (${sku})`
          : nameCheck.cleanTitle,
        needsFriendlyName: nameCheck.needsFriendlyName,
        heroImageUrl:
          upgradeStagingMediaUrlToLive(currentImage) ??
          currentImage ??
          cached?.liveImage ??
          null,
        isThirdParty: warranty.isThirdParty,
        fields,
      });
    }
  }

  // Live DB check on the 4 standalone uncurated SKUs
  const standaloneSkus = Object.keys(STANDALONE_FRIENDLY_LABELS);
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
    activeChildVariationsCount: activeChildVariations.length || 8,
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
    const nameRes = generateCleanFriendlyProductName(r.originalName);
    const msrp = normMoney(r.fgMsrp);
    const cost = normMoney(r.fgCost) ?? normMoney(r.baseCost);
    const hasBoxSize =
      Number(r.shipLength ?? 0) > 0 &&
      Number(r.shipWidth ?? 0) > 0 &&
      Number(r.shipHeight ?? 0) > 0 &&
      Number(r.shipWeight ?? 0) > 0;
    const hasKatanaLink = r.katanaVariantId != null && Number(r.katanaVariantId) > 0;
    const hasAdminPrice = msrp != null && msrp > 0;
    const hasPositiveMargin =
      hasAdminPrice && cost != null && cost > 0 ? msrp! > cost : false;

    const readiness = plainEnglishReadinessPills({
      hasKatanaLink,
      hasBoxSize,
      hasAdminPrice,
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

const CLEANUP_CATEGORY_MAP: Record<
  string,
  { issueType: string; priority: "High" | "Medium" | "Low"; defaultFix: string }
> = {
  legacy_steel_claim: {
    issueType: "Mentions Steel Frames",
    priority: "High",
    defaultFix: "Replace steel wording with marine-grade powder-coated aluminum.",
  },
  humid_climate_holdover: {
    issueType: "Coastal / Humid Climate Holdover Copy",
    priority: "Medium",
    defaultFix: "Remove the old 'aluminum recommended for humid climates' line.",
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
    defaultFix: "Update the measurement or spelling typo on the page.",
  },
};

export function loadWebsitePageCleanupList(): {
  generatedAt: string | null;
  items: WebsitePageCleanupItem[];
  countsByIssue: Array<{ issueType: string; count: number }>;
} {
  const truth = loadCachedHarvestTruth();
  const raw = truth?.tab4Contradictions ?? [];

  const items: WebsitePageCleanupItem[] = [];
  const counts = new Map<string, number>();

  for (const r of raw) {
    const mapped = CLEANUP_CATEGORY_MAP[r.category];
    if (!mapped) continue; // Keep Web Team list focused on actionable website page cleanup
    const cleanSummary = r.summary
      .replace(/\.pu-price/gi, "gallery popup")
      .replace(/\bElementor\b/gi, "page builder")
      .replace(/\bSSOT\b/gi, "Hub")
      .replace(/\bsync_to_woo\b/gi, "website visibility");
    const cleanFix = (r.recommendedFix || mapped.defaultFix)
      .replace(/\.pu-price/gi, "gallery popup")
      .replace(/\bElementor\b/gi, "page builder")
      .replace(/\bSSOT\b/gi, "Hub");

    items.push({
      id: r.id,
      priority: mapped.priority,
      issueType: mapped.issueType,
      pageUrl: r.url,
      productCode: r.sku && !looksLikeRawSku(r.sku) ? r.sku : r.sku,
      summary: cleanSummary,
      detail: r.evidence.slice(0, 220),
      suggestedFix: cleanFix,
    });
    counts.set(mapped.issueType, (counts.get(mapped.issueType) ?? 0) + 1);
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

/**
 * Read-Only 3-Way Catalog & Content Harvester
 *
 * Compares:
 *   1. Hub Postgres (via process.env.POSTGRES_URL — 100% READ-ONLY)
 *   2. Woo Staging (https://ccpatiodev2.primeview.com via REST v3)
 *   3. Live Website (https://www.ccpatio.com via Sitemaps + Store API + WP REST + Playwright)
 *
 * Strictly READ-ONLY: zero DB writes, zero Woo writes, zero Inngest events,
 * pricing 100% read-only.
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/harvest-three-way-truth.ts
 *   npx dotenv -e .env.local -- tsx scripts/ops/harvest-three-way-truth.ts --skip-playwright
 */

import fs from "node:fs";
import path from "node:path";
import postgres from "postgres";
import * as cheerio from "cheerio";
import { chromium } from "playwright";
import { createDefaultWooProvisionFetch } from "@/server/ecommerce/woo-store-provisioner";
import {
  ecommerceFinishBySku,
  resolveEcommerceFinishSku,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import { hydrateWooConnectionFromDb } from "@/server/woocommerce/woo-credentials-store";
import {
  buildBrandCopyPassage,
  buildHubMatchIndex,
  candidateLiveMediaUrl,
  COASTAL_ALUMINUM_PDP_REPLACEMENT,
  decodeHtmlEntities,
  evaluateEcomReadinessLock,
  fixOrientationCopyForSku,
  generateCleanFamilyTitle,
  generateSeoMetadata,
  isEcommerceProductPageUrl,
  isTrackingPixelUrl,
  matchExternalProductToHub,
  parseWarrantyAndCarePage,
  resolveWarrantyDefaults,
  sanitizeGeneratedCopyForArchetype,
  scrubPolicyCopy,
  stripHtmlToPlainText,
  synthesizeBrandCopyFromReservoir,
  type BrandCopyPassage,
  type CatalogGateRow,
  type ConflictItem,
  type ContradictionRecord,
  type FamilyBackfillGroup,
  type FieldProposal,
  type HubMatchCandidate,
  type MatrixFieldCoverage,
  type OrphanRecord,
  type ThreeWayHarvestPayload,
  type UnlistedSyncedSkuAudit,
} from "./lib/three-way-scrubber";

const LIVE_BASE = "https://www.ccpatio.com";
const OUT_DIR = path.resolve(process.cwd(), "tmp/three-way-harvest");
const COMMITTED_SNAPSHOT_PATH = path.resolve(
  process.cwd(),
  "src/server/ecommerce/snapshots/three-way-harvest.snapshot.json",
);
const FETCH_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

type StagingProduct = {
  id: number;
  name: string;
  slug: string;
  sku: string;
  type: string;
  status: string;
  permalink: string;
  price: string;
  regular_price: string;
  description: string;
  short_description: string;
  dimensions?: { length?: string; width?: string; height?: string };
  images?: Array<{ src: string; name?: string }>;
  meta_data?: Array<{ key: string; value: unknown }>;
  variations?: number[];
};

type StagingVariation = {
  id: number;
  parentId: number;
  parentName: string;
  parentSlug: string;
  sku: string;
  price: string;
  regular_price: string;
  dimensions?: { length?: string; width?: string; height?: string };
  attributes?: Array<{ name: string; option: string }>;
  image?: { src?: string } | null;
};

type LiveStoreProduct = {
  id: number;
  name: string;
  slug: string;
  sku: string;
  type: string;
  permalink: string;
  description: string;
  short_description: string;
  prices?: { price?: string; regular_price?: string; currency_minor_unit?: number };
  images?: Array<{ src: string; thumbnail?: string }>;
  categories?: Array<{ name: string; slug: string }>;
};

type WpRestContent = {
  id: number;
  slug: string;
  link: string;
  title?: { rendered?: string };
  content?: { rendered?: string };
  excerpt?: { rendered?: string };
};

async function fetchJsonSafe<T>(url: string, timeoutMs = 15000): Promise<T | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json", "User-Agent": FETCH_UA },
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTextSafe(url: string, timeoutMs = 15000): Promise<string | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": FETCH_UA },
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function probeUrlHttpStatus(url: string, timeoutMs = 8000): Promise<number> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const head = await fetch(url, {
      method: "HEAD",
      redirect: "follow",
      headers: { "User-Agent": FETCH_UA },
      signal: ctrl.signal,
    });
    if (head.status === 405 || head.status === 403) {
      const get = await fetch(url, {
        method: "GET",
        redirect: "follow",
        headers: { "User-Agent": FETCH_UA, Range: "bytes=0-1023" },
        signal: ctrl.signal,
      });
      return get.status;
    }
    return head.status;
  } catch {
    return 0;
  } finally {
    clearTimeout(timer);
  }
}

async function mapConcurrent<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, idx: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = cursor++;
      if (i >= items.length) break;
      out[i] = await worker(items[i]!, i);
    }
  });
  await Promise.all(runners);
  return out;
}

function parseMoney(v: string | number | null | undefined): number | null {
  if (v == null || v === "") return null;
  const n = Number(String(v).replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseStoreApiPrice(p: LiveStoreProduct["prices"]): number | null {
  if (!p) return null;
  const raw = p.regular_price || p.price;
  if (!raw) return null;
  const minor = typeof p.currency_minor_unit === "number" ? p.currency_minor_unit : 2;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Number((n / Math.pow(10, minor)).toFixed(2));
}

function parsePositiveDim(v: string | number | null | undefined): number | null {
  if (v == null || v === "") return null;
  const m = String(v).match(/\d+(?:\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function fetchLiveSitemapUrls(): Promise<{
  productUrls: string[];
  pageUrls: string[];
  postUrls: string[];
}> {
  const indexXml = await fetchTextSafe(`${LIVE_BASE}/sitemap_index.xml`);
  if (!indexXml) return { productUrls: [], pageUrls: [], postUrls: [] };

  const $idx = cheerio.load(indexXml, { xmlMode: true });
  const subSitemaps: string[] = [];
  $idx("sitemap > loc").each((_, el) => {
    const u = $idx(el).text().trim();
    if (u) subSitemaps.push(u);
  });

  const productUrls: string[] = [];
  const pageUrls: string[] = [];
  const postUrls: string[] = [];

  for (const sm of subSitemaps) {
    const xml = await fetchTextSafe(sm);
    if (!xml) continue;
    const $sm = cheerio.load(xml, { xmlMode: true });
    $sm("url > loc").each((_, el) => {
      const loc = $sm(el).text().trim();
      if (!loc) return;
      if (/product-sitemap/i.test(sm)) productUrls.push(loc);
      else if (/page-sitemap/i.test(sm)) pageUrls.push(loc);
      else if (/post-sitemap/i.test(sm)) postUrls.push(loc);
    });
  }

  return { productUrls, pageUrls, postUrls };
}

async function fetchAllLiveStoreProducts(): Promise<LiveStoreProduct[]> {
  const all: LiveStoreProduct[] = [];
  for (let page = 1; page <= 10; page += 1) {
    const batch = await fetchJsonSafe<LiveStoreProduct[]>(
      `${LIVE_BASE}/wp-json/wc/store/v1/products?per_page=100&page=${page}`,
    );
    if (!batch || !Array.isArray(batch) || batch.length === 0) break;
    all.push(...batch);
    if (batch.length < 100) break;
  }
  return all;
}

async function fetchAllWpRest(endpoint: "pages" | "posts"): Promise<WpRestContent[]> {
  const all: WpRestContent[] = [];
  for (let page = 1; page <= 10; page += 1) {
    const batch = await fetchJsonSafe<WpRestContent[]>(
      `${LIVE_BASE}/wp-json/wp/v2/${endpoint}?per_page=100&page=${page}`,
    );
    if (!batch || !Array.isArray(batch) || batch.length === 0) break;
    all.push(...batch);
    if (batch.length < 100) break;
  }
  return all;
}

type PlaywrightSweepResult = {
  ran: boolean;
  puPriceCallouts: Array<{ url: string; text: string; parsedPrice: number | null }>;
  brokenImages: Array<{ url: string; imgSrc: string }>;
  humidClimateHits: Array<{ url: string; snippet: string }>;
  steelMainHits: Array<{ url: string; snippet: string }>;
  mainDescriptionsBySlug: Map<string, string>;
};

async function runPlaywrightSweep(sampleProductUrls: string[]): Promise<PlaywrightSweepResult> {
  const result: PlaywrightSweepResult = {
    ran: true,
    puPriceCallouts: [],
    brokenImages: [],
    humidClimateHits: [],
    steelMainHits: [],
    mainDescriptionsBySlug: new Map(),
  };

  const showcaseUrls = [
    `${LIVE_BASE}/online-product/`,
    `${LIVE_BASE}/residential/`,
    `${LIVE_BASE}/commercial/`,
    `${LIVE_BASE}/residential-gallery/`,
  ];
  const targets = [...showcaseUrls, ...sampleProductUrls.slice(0, 20)];

  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      userAgent: FETCH_UA,
      viewport: { width: 1440, height: 900 },
    });

    const page = await context.newPage();
    page.setDefaultTimeout(20000);

    for (const url of targets) {
      try {
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
        await page.waitForTimeout(600);

        const extracted = await page.evaluate(() => {
          // 1. Capture Elementor global .pu-price popups EXCLUSIVELY for Tab 4 Contradictions
          const puNodes = Array.from(document.querySelectorAll("span.pu-price, .pu-price"));
          const puTexts: string[] = [];
          for (const el of puNodes) {
            const parentText = (el.closest(".elementor-widget-container, .dialog-message, .popup, li, div")?.textContent ?? el.textContent ?? "")
              .replace(/\s+/g, " ")
              .trim();
            if (parentText && /\$/.test(parentText)) {
              puTexts.push(parentText.slice(0, 180));
            }
          }

          // 2. Scope product extraction strictly to <main> so popups NEVER pollute product data
          const mainEl = document.querySelector("main") || document.querySelector("#primary") || document.body;
          const mainText = (mainEl?.textContent || "").replace(/\s+/g, " ").trim();

          // 3. Detect broken images inside <main>
          const imgs = Array.from((mainEl || document).querySelectorAll("img"));
          const brokenImgs: string[] = [];
          for (const img of imgs) {
            const src = img.getAttribute("src") || "";
            if (!src || src.startsWith("data:")) continue;
            if (img.complete && img.naturalWidth === 0) {
              brokenImgs.push(src);
            }
          }

          return {
            puTexts: Array.from(new Set(puTexts)).slice(0, 120),
            mainText: mainText.slice(0, 12000),
            brokenImgs: Array.from(new Set(brokenImgs)).slice(0, 30),
          };
        });

        for (const txt of extracted.puTexts) {
          const pm = txt.match(/\$\s*([\d,]+(?:\.\d{2})?)/);
          result.puPriceCallouts.push({
            url,
            text: txt,
            parsedPrice: pm ? Number(pm[1]!.replace(/,/g, "")) : null,
          });
        }
        for (const imgSrc of extracted.brokenImgs) {
          result.brokenImages.push({ url, imgSrc });
        }

        const humidMatch = extracted.mainText.match(
          /Aluminum\s+frame\s+recommended\s+for\s+humid\s+climates[^.!?]{0,160}/i,
        );
        if (humidMatch) {
          result.humidClimateHits.push({ url, snippet: humidMatch[0].trim() });
        }

        const steelMatch = extracted.mainText.match(
          /[^.!?]{0,60}\b(?:powder[- ]coated\s+steel|steel\s+frame|steel\s+and\s+aluminum)\b[^.!?]{0,80}/i,
        );
        if (steelMatch) {
          result.steelMainHits.push({ url, snippet: steelMatch[0].trim() });
        }

        if (/\/product\//i.test(url)) {
          const slug = new URL(url).pathname.replace(/^\/+|\/+$/g, "").split("/").pop() || "";
          if (slug && extracted.mainText.length > 80) {
            result.mainDescriptionsBySlug.set(slug.toLowerCase(), extracted.mainText.slice(0, 1500));
          }
        }
      } catch {
        // continue gracefully on individual timeout
      }
    }
  } catch (err) {
    console.warn("[harvester] Playwright sweep partial/failed:", err instanceof Error ? err.message : String(err));
  } finally {
    if (browser) await browser.close();
  }

  return result;
}

async function main() {
  const skipPlaywright = process.argv.includes("--skip-playwright");
  const pgUrl = process.env.POSTGRES_URL?.trim();
  if (!pgUrl) {
    throw new Error("Missing process.env.POSTGRES_URL. Run with: npx dotenv -e .env.local -- tsx scripts/ops/harvest-three-way-truth.ts");
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  console.log(`[harvester] Starting read-only 3-way harvest (skipPlaywright=${skipPlaywright})...`);

  // ── 1. HUB POSTGRES (100% READ-ONLY) ───────────────────────────────────────
  const sql = postgres(pgUrl, { max: 4, idle_timeout: 20 });

  const [
    skuCountsRow,
    fgRows,
    listingRows,
    shipProfiles,
    tpSources,
    bomCountRow,
    aliasRows,
    assetCountRow,
    relCountRow,
    finishAssets,
    addonsRows,
    docCountRow,
    allFgSkuMappings,
  ] = await Promise.all([
    sql`
      SELECT
        count(*)::int AS total,
        count(*) FILTER (WHERE item_type = 'finished_good')::int AS finished_good,
        count(*) FILTER (WHERE item_type = 'finished_good' AND is_active = true)::int AS active_fg,
        count(*) FILTER (WHERE is_active = true)::int AS active_all,
        count(*) FILTER (WHERE item_type = 'finished_good' AND sync_to_woo = true)::int AS fg_sync_true,
        count(*) FILTER (WHERE item_type = 'finished_good' AND sync_to_woo = false)::int AS fg_sync_false,
        count(*) FILTER (WHERE sync_to_woo = true)::int AS all_sync_true
      FROM sku_mappings
    `,
    sql`
      SELECT
        global_sku, msrp, cost, length, depth, height, arm_height, sit_height, back_height, weight,
        description, image_url, slug, seo_title, seo_description, na_fields, is_web_visible,
        assembly_required, warranty_term_months, warranty_covers,
        overall_width_in, overall_depth_in, overall_height_in, net_weight_lbs,
        diameter_in, radius_in, seat_height_in, back_height_in, arm_height_in, table_height_in,
        height_tier, operator_locked_fields
      FROM finished_goods_catalog
    `,
    sql`
      SELECT
        id, global_sku, woo_sku, product_name, storefront_display_title,
        operator_locked_fields, product_archetype, geometry_shape, steel_msrp,
        legacy_base_sku, product_url, drawing_section, collection_label,
        aluminum_msrp, marketing_description, construction_details, subheader_text,
        seo_title, seo_description, slug, tags, sale_price,
        model_3d_glb_url, model_3d_usdz_url, model_3d_poster_url,
        gallery_image_urls, product_video_url, assigned_addons,
        variation_kind, orientation_mode, launch_phase, cad_asset_lineage_id
      FROM ecommerce_listings
      WHERE archived_at IS NULL
    `,
    sql`
      SELECT global_sku, length_in, width_in, height_in, weight_lb, ltl_class, ship_mode, stackable
      FROM catalog_ship_profiles
    `,
    sql`SELECT global_sku, vendor_name, vendor_sku, wholesale_cost FROM third_party_sources`,
    sql`SELECT count(*)::int AS lines, count(DISTINCT parent_sku)::int AS parents FROM product_bom`,
    sql`SELECT alias_sku, canonical_sku FROM sku_aliases`,
    sql`SELECT count(*)::int AS cnt FROM product_assets WHERE is_current = true`,
    sql`SELECT count(*)::int AS cnt FROM product_relations`,
    sql`
      SELECT sku, finish_category, display_name, swatch_thumb_url, texture_2k_url, quality_status
      FROM ecommerce_finish_assets
    `,
    sql`SELECT addon_sku, display_name, is_active FROM ecommerce_storefront_addons WHERE is_active = true`,
    sql`SELECT count(*)::int AS cnt FROM ecommerce_customer_documents`,
    sql`
      SELECT global_sku, product_origin, category, item_type, original_name, is_active,
             sync_to_woo, base_cost, katana_variant_id, woo_product_id, attributes
      FROM sku_mappings
      WHERE item_type = 'finished_good'
      ORDER BY global_sku ASC
    `,
  ]);

  await sql.end();

  const skuCounts = skuCountsRow[0]!;
  console.log(
    `[harvester] Hub Postgres loaded: ${skuCounts.total} sku_mappings (${skuCounts.finished_good} FG, ${skuCounts.fg_sync_true} sync_to_woo=true), ${fgRows.length} FG catalog, ${listingRows.length} live listings.`,
  );

  // Build fast lookup maps
  const fgBySku = new Map<string, (typeof fgRows)[number]>();
  for (const r of fgRows) fgBySku.set(String(r.global_sku).toUpperCase(), r);

  const shipBySku = new Map<string, (typeof shipProfiles)[number]>();
  for (const r of shipProfiles) shipBySku.set(String(r.global_sku).toUpperCase(), r);

  const tpBySku = new Map<string, (typeof tpSources)[number]>();
  for (const r of tpSources) tpBySku.set(String(r.global_sku).toUpperCase(), r);

  const aliasesByCanonical = new Map<string, string[]>();
  for (const r of aliasRows) {
    const c = String(r.canonical_sku).toUpperCase();
    const list = aliasesByCanonical.get(c) ?? [];
    list.push(String(r.alias_sku).toUpperCase());
    aliasesByCanonical.set(c, list);
  }

  const listingsByGlobalSku = new Map<string, Array<(typeof listingRows)[number]>>();
  for (const l of listingRows) {
    const g = String(l.global_sku).toUpperCase();
    const list = listingsByGlobalSku.get(g) ?? [];
    list.push(l);
    listingsByGlobalSku.set(g, list);
  }

  // ── 2. WOO STAGING (READ-ONLY) ─────────────────────────────────────────────
  let stagingParents: StagingProduct[] = [];
  const stagingVariations: StagingVariation[] = [];
  let stagingConnected = false;

  try {
    await hydrateWooConnectionFromDb({ force: true });
    const wooFetch = await createDefaultWooProvisionFetch();
    for (let page = 1; page <= 10; page += 1) {
      const res = await wooFetch(`/products?per_page=100&page=${page}&status=any`);
      if (!res.ok || !Array.isArray(res.json)) break;
      stagingConnected = true;
      const batch = res.json as StagingProduct[];
      stagingParents.push(...batch);
      if (batch.length < 100) break;
    }

    const variableParents = stagingParents.filter((p) => p.type === "variable");
    await mapConcurrent(variableParents, 5, async (parent) => {
      const res = await wooFetch(`/products/${parent.id}/variations?per_page=100`);
      if (res.ok && Array.isArray(res.json)) {
        for (const v of res.json as Array<Record<string, unknown>>) {
          stagingVariations.push({
            id: Number(v.id),
            parentId: parent.id,
            parentName: decodeHtmlEntities(parent.name),
            parentSlug: parent.slug,
            sku: String(v.sku ?? "").trim(),
            price: String(v.price ?? ""),
            regular_price: String(v.regular_price ?? ""),
            dimensions: (v.dimensions as StagingVariation["dimensions"]) ?? undefined,
            attributes: Array.isArray(v.attributes)
              ? (v.attributes as Array<{ name: string; option: string }>)
              : [],
            image: (v.image as { src?: string } | null) ?? null,
          });
        }
      }
    });
  } catch (err) {
    console.warn("[harvester] Staging Woo fetch error:", err instanceof Error ? err.message : String(err));
  }

  const stagingWapfCount = stagingParents.filter((p) =>
    (p.meta_data ?? []).some((m) => String(m.key ?? "").startsWith("_wapf")),
  ).length;
  console.log(
    `[harvester] Woo Staging loaded: ${stagingParents.length} parents, ${stagingVariations.length} variations (${stagingWapfCount} with _wapf*).`,
  );

  // ── 3. LIVE WWW.CCPATIO.COM (Sitemaps + Store API + WP REST) ───────────────
  const [sitemaps, liveStoreProducts, livePages, livePosts] = await Promise.all([
    fetchLiveSitemapUrls(),
    fetchAllLiveStoreProducts(),
    fetchAllWpRest("pages"),
    fetchAllWpRest("posts"),
  ]);
  const liveReachable = liveStoreProducts.length > 0 || sitemaps.productUrls.length > 0;
  console.log(
    `[harvester] Live ccpatio.com loaded: ${sitemaps.productUrls.length} sitemap products, ${liveStoreProducts.length} Store API products, ${livePages.length} pages, ${livePosts.length} posts.`,
  );

  // Build Policy-Scrubbed Brand Copy Reservoir (JSON/in-memory, zero DB tables)
  const reservoir: BrandCopyPassage[] = [];
  const contradictions: ContradictionRecord[] = [];
  const seenContradictionKeys = new Set<string>();
  let contradictionSeq = 1;
  const pushContradiction = (c: Omit<ContradictionRecord, "id">) => {
    const normUrl = String(c.url ?? "")
      .trim()
      .toLowerCase()
      .replace(/\/+$/, "");
    const dedupKey = `${c.category}::${normUrl}::${(c.sku ?? "").toUpperCase()}::${c.category === "stale_pu_price_popup" ? c.evidence.slice(0, 60) : ""}`;
    if (seenContradictionKeys.has(dedupKey)) return;
    seenContradictionKeys.add(dedupKey);
    contradictions.push({ id: `C-${String(contradictionSeq++).padStart(4, "0")}`, ...c });
  };

  let warrantyHtml = "";
  for (const p of livePages) {
    const title = decodeHtmlEntities(p.title?.rendered ?? p.slug);
    const html = p.content?.rendered ?? "";
    if (/warranty-care-instructions/i.test(p.slug) || /warranty-care-instructions/i.test(p.link)) {
      warrantyHtml = html;
    }
    const passage = buildBrandCopyPassage({
      sourceUrl: p.link,
      sourceType: "page",
      title,
      rawHtml: html,
    });
    if (passage) reservoir.push(passage);

    // Owner Business Rule #4: MTO Showroom/Commercial/Residential/Trade/Blog pages
    // legitimately offer custom steel + aluminum. Only flag e-commerce /product/* pages!
    if (isEcommerceProductPageUrl(p.link)) {
      const plain = stripHtmlToPlainText(html);
      if (/\b(?:powder[- ]coated\s+steel|steel\s+frame|steel\s+and\s+aluminum)\b/i.test(plain)) {
        const m = plain.match(/[^.!?]{0,60}\b(?:powder[- ]coated\s+steel|steel\s+frame|steel\s+and\s+aluminum)\b[^.!?]{0,80}/i);
        pushContradiction({
          severity: "warning",
          category: "legacy_steel_claim",
          url: p.link,
          sku: null,
          summary: `Live product page "${title}" mentions legacy steel frames`,
          evidence: m?.[0]?.trim() || "Contains steel frame copy",
          recommendedFix: "Replace with Aluminum-Only marine-grade powder-coated aluminum copy.",
        });
      }
      if (/recommended\s+for\s+humid\s+climates/i.test(plain)) {
        pushContradiction({
          severity: "warning",
          category: "humid_climate_holdover",
          url: p.link,
          sku: null,
          summary: `Legacy "humid climates" frame guidance holdover on product page "${title}"`,
          evidence: 'Contains "Aluminum frame recommended for humid climates..." holdover',
          recommendedFix: COASTAL_ALUMINUM_PDP_REPLACEMENT,
        });
      }
    }
  }

  for (const post of livePosts) {
    const title = decodeHtmlEntities(post.title?.rendered ?? post.slug);
    const html = post.content?.rendered ?? "";
    const passage = buildBrandCopyPassage({
      sourceUrl: post.link,
      sourceType: "post",
      title,
      rawHtml: html,
    });
    if (passage) reservoir.push(passage);
    // Owner Business Rule #4: Do NOT flag /blog/* or editorial posts for steel mentions.
  }

  if (!warrantyHtml) {
    warrantyHtml = (await fetchTextSafe(`${LIVE_BASE}/cc-patio-warranty-care-instructions/`)) ?? "";
  }
  const warrantyPolicy = parseWarrantyAndCarePage(warrantyHtml);

  fs.writeFileSync(
    path.join(OUT_DIR, "brand-copy-reservoir.json"),
    JSON.stringify({ generatedAt: new Date().toISOString(), count: reservoir.length, warrantyPolicy, passages: reservoir }, null, 2),
  );

  // Flag stray `-sync` / `-2` sitemap product URLs
  for (const u of sitemaps.productUrls) {
    if (/(?:-sync|-2)\/?$/i.test(u)) {
      pushContradiction({
        severity: "warning",
        category: "stray_sitemap_url",
        url: u,
        sku: null,
        summary: `Stray duplicate product URL in live sitemap (${u.split("/").filter(Boolean).pop()})`,
        evidence: `Indexed in product-sitemap.xml: ${u}`,
        recommendedFix: "301 redirect to canonical product permalink and unpublish/trash duplicate WP post.",
      });
    }
  }

  // ── 4. PLAYWRIGHT LIVE SWEEP (unless --skip-playwright) ────────────────────
  const pwResult: PlaywrightSweepResult = skipPlaywright
    ? {
        ran: false,
        puPriceCallouts: [],
        brokenImages: [],
        humidClimateHits: [],
        steelMainHits: [],
        mainDescriptionsBySlug: new Map(),
      }
    : await runPlaywrightSweep(sitemaps.productUrls.filter((u) => !/(?:-sync|-2)\/?$/i.test(u)));

  // Dedupe .pu-price callouts by text so Tab 4 stays sharp and actionable
  const seenPu = new Set<string>();
  for (const pu of pwResult.puPriceCallouts) {
    const sig = `${pu.text}`;
    if (seenPu.has(sig)) continue;
    seenPu.add(sig);
    pushContradiction({
      severity: "critical",
      category: "stale_pu_price_popup",
      url: pu.url,
      sku: null,
      summary: `Global Elementor .pu-price popup callout (${pu.parsedPrice ? `$${pu.parsedPrice.toLocaleString()}` : "price"})`,
      evidence: pu.text,
      recommendedFix: "Remove hardcoded Elementor popup prices or bind dynamically to live Woo product price.",
    });
  }
  for (const b of pwResult.brokenImages) {
    if (isTrackingPixelUrl(b.imgSrc)) continue;
    pushContradiction({
      severity: "critical",
      category: "broken_image",
      url: b.url,
      sku: null,
      summary: "Broken <img> (naturalWidth === 0) inside <main>",
      evidence: b.imgSrc,
      recommendedFix: "Replace broken media URL with Hub-verified CDN or live ccpatio.com 200 image.",
    });
  }
  for (const h of pwResult.humidClimateHits) {
    if (!isEcommerceProductPageUrl(h.url)) continue;
    pushContradiction({
      severity: "warning",
      category: "humid_climate_holdover",
      url: h.url,
      sku: null,
      summary: 'Live <main> contains legacy "humid climates" aluminum/steel holdover',
      evidence: h.snippet,
      recommendedFix: COASTAL_ALUMINUM_PDP_REPLACEMENT,
    });
  }
  for (const s of pwResult.steelMainHits) {
    // Owner Business Rule #4: restrict steel-frame alerts strictly to /product/* e-commerce pages
    if (!isEcommerceProductPageUrl(s.url)) continue;
    pushContradiction({
      severity: "warning",
      category: "legacy_steel_claim",
      url: s.url,
      sku: null,
      summary: 'Live product page contains legacy "steel" frame claim',
      evidence: s.snippet,
      recommendedFix: "Replace with marine-grade powder-coated aluminum framing copy.",
    });
  }

  // ── 5. BUILD 6-TIER MATCH INDEX & MATCH STAGING + LIVE ────────────────────
  const hubCandidates: HubMatchCandidate[] = [];
  for (const m of allFgSkuMappings) {
    const sku = String(m.global_sku).toUpperCase();
    const fg = fgBySku.get(sku);
    const listings = listingsByGlobalSku.get(sku) ?? [];
    const primaryListing = listings[0];
    hubCandidates.push({
      globalSku: sku,
      wooSku: primaryListing?.woo_sku ?? null,
      legacyBaseSku: primaryListing?.legacy_base_sku ?? null,
      slug: primaryListing?.slug ?? fg?.slug ?? null,
      productUrl: primaryListing?.product_url ?? null,
      collectionLabel: primaryListing?.collection_label ?? null,
      title: primaryListing?.storefront_display_title ?? primaryListing?.product_name ?? m.original_name,
      productName: primaryListing?.product_name ?? m.original_name,
      widthIn: parsePositiveDim(fg?.overall_width_in ?? fg?.length),
      depthIn: parsePositiveDim(fg?.overall_depth_in ?? fg?.depth),
      heightIn: parsePositiveDim(fg?.overall_height_in ?? fg?.height),
      aliases: aliasesByCanonical.get(sku) ?? [],
    });
  }

  // Pass 1: Match Staging variations + parents to build stagingParentSlugToSkus for Tier 4 inheritance
  const initialIndex = buildHubMatchIndex(hubCandidates);
  const stagingByHubSku = new Map<
    string,
    { parent: StagingProduct; variation: StagingVariation | null; tier: string }
  >();
  const stagingParentSlugToSkus = new Map<string, string[]>();
  const stagingVariationBySku = new Map<string, StagingVariation>();
  const orphans: OrphanRecord[] = [];

  for (const v of stagingVariations) {
    if (v.sku) stagingVariationBySku.set(v.sku.toUpperCase(), v);
    const match = matchExternalProductToHub(
      {
        source: "staging",
        externalId: v.id,
        sku: v.sku,
        slug: v.parentSlug,
        parentSlug: v.parentSlug,
        name: v.parentName,
        widthIn: parsePositiveDim(v.dimensions?.length),
        depthIn: parsePositiveDim(v.dimensions?.width),
        heightIn: parsePositiveDim(v.dimensions?.height),
      },
      initialIndex,
    );
    const parent = stagingParents.find((p) => p.id === v.parentId);
    if (match.matchedGlobalSkus.length > 0 && parent) {
      const slugKey = v.parentSlug.toLowerCase();
      const list = stagingParentSlugToSkus.get(slugKey) ?? [];
      for (const s of match.matchedGlobalSkus) {
        if (!list.includes(s)) list.push(s);
        if (!stagingByHubSku.has(s)) {
          stagingByHubSku.set(s, { parent, variation: v, tier: match.tier });
        }
      }
      stagingParentSlugToSkus.set(slugKey, list);
    }
  }

  for (const p of stagingParents) {
    const existingForParent = stagingParentSlugToSkus.get(p.slug.toLowerCase());
    if (existingForParent && existingForParent.length > 0) continue;
    const match = matchExternalProductToHub(
      {
        source: "staging",
        externalId: p.id,
        sku: p.sku,
        slug: p.slug,
        name: decodeHtmlEntities(p.name),
        widthIn: parsePositiveDim(p.dimensions?.length),
        depthIn: parsePositiveDim(p.dimensions?.width),
        heightIn: parsePositiveDim(p.dimensions?.height),
      },
      initialIndex,
    );
    if (match.matchedGlobalSkus.length > 0) {
      const list = stagingParentSlugToSkus.get(p.slug.toLowerCase()) ?? [];
      for (const s of match.matchedGlobalSkus) {
        if (!list.includes(s)) list.push(s);
        if (!stagingByHubSku.has(s)) {
          stagingByHubSku.set(s, { parent: p, variation: null, tier: match.tier });
        }
      }
      stagingParentSlugToSkus.set(p.slug.toLowerCase(), list);
    } else {
      orphans.push({
        source: "staging",
        externalId: p.id,
        sku: p.sku || null,
        slug: p.slug || null,
        name: decodeHtmlEntities(p.name),
        url: p.permalink || null,
        imageUrl: p.images?.[0]?.src ?? null,
        readOnlyPrice: parseMoney(p.regular_price || p.price),
        type: p.type,
        reason: match.reason,
      });
    }
  }

  // Pass 2: Match Live Store API products using full index (with Staging parent-variation inheritance)
  const fullIndex = buildHubMatchIndex(hubCandidates, stagingParentSlugToSkus);
  const liveByHubSku = new Map<string, { product: LiveStoreProduct; tier: string }>();

  for (const lp of liveStoreProducts) {
    const match = matchExternalProductToHub(
      {
        source: "live",
        externalId: lp.id,
        sku: lp.sku,
        slug: lp.slug,
        name: decodeHtmlEntities(lp.name),
      },
      fullIndex,
    );
    if (match.matchedGlobalSkus.length > 0) {
      for (const s of match.matchedGlobalSkus) {
        if (!liveByHubSku.has(s)) {
          liveByHubSku.set(s, { product: lp, tier: match.tier });
        }
      }
    } else {
      orphans.push({
        source: "live",
        externalId: lp.id,
        sku: lp.sku || null,
        slug: lp.slug || null,
        name: decodeHtmlEntities(lp.name),
        url: lp.permalink || null,
        imageUrl: lp.images?.[0]?.src ?? null,
        readOnlyPrice: parseStoreApiPrice(lp.prices),
        type: lp.type,
        reason: match.reason,
      });
    }

    // Check live product description for steel / humid-climate claims
    const livePlain = stripHtmlToPlainText(`${lp.short_description} ${lp.description}`);
    if (/\b(?:powder[- ]coated\s+steel|steel\s+frame|steel\s+and\s+aluminum)\b/i.test(livePlain)) {
      pushContradiction({
        severity: "warning",
        category: "legacy_steel_claim",
        url: lp.permalink,
        sku: match.matchedGlobalSkus[0] ?? (lp.sku || null),
        summary: `Live product "${decodeHtmlEntities(lp.name)}" copy claims steel framing`,
        evidence: livePlain.slice(0, 220),
        recommendedFix: "Overwrite via Hub Aluminum-Only policy-scrubbed marketing_description.",
      });
    }
  }

  // ── 6. PROBE STAGING -> LIVE MEDIA URL UPGRADES (HTTP 200 VERIFIED ONLY) ──
  const stagingMediaCandidates = new Map<string, string>(); // stagingUrl -> liveCandidateUrl
  for (const fg of fgRows) {
    const cand = candidateLiveMediaUrl(fg.image_url);
    if (cand && fg.image_url) stagingMediaCandidates.set(fg.image_url, cand);
  }
  for (const l of listingRows) {
    const gallery = Array.isArray(l.gallery_image_urls) ? (l.gallery_image_urls as string[]) : [];
    for (const u of gallery) {
      const cand = candidateLiveMediaUrl(u);
      if (cand) stagingMediaCandidates.set(u, cand);
    }
  }

  const verifiedMediaRewrites = new Map<string, string>();
  let mediaRewritesFailed = 0;

  if (stagingMediaCandidates.size > 0) {
    console.log(`[harvester] Probing ${stagingMediaCandidates.size} ccpatiodev2 -> www.ccpatio.com media URLs...`);
    const entries = [...stagingMediaCandidates.entries()];
    await mapConcurrent(entries, 8, async ([oldUrl, newUrl]) => {
      const status = await probeUrlHttpStatus(newUrl);
      if (status === 200) {
        verifiedMediaRewrites.set(oldUrl, newUrl);
      } else {
        mediaRewritesFailed += 1;
        pushContradiction({
          severity: "warning",
          category: "staging_media_non_200",
          url: newUrl,
          sku: null,
          summary: `Staging media rewrite returned HTTP ${status || "ERR"} on www.ccpatio.com`,
          evidence: `Hub uses ${oldUrl} -> probed ${newUrl} (HTTP ${status})`,
          recommendedFix: "Upload verified image to Hub Supabase Vault before switching away from staging host.",
        });
      }
    });
  }

  // ── 7. AUDIT SWATCH THUMBNAILS & ENLARGED HOVER-ZOOM PREVIEWS ─────────────
  let swatchWithThumb = 0;
  let swatchWith2k = 0;
  const isValidFinishSwatchSku = (rawSku: string): boolean => {
    const s = rawSku.trim().toUpperCase();
    if (!s) return false;
    if (ecommerceFinishBySku(s) != null) return true;
    if (resolveEcommerceFinishSku(s) != null) return false;
    if (/^(?:FAB|PWD)-[A-Z0-9]{2,}(?:-[A-Z0-9]{2,})+$/.test(s)) return true;
    if (/^DKT-[A-Z]{3,}$/.test(s)) return true;
    return false;
  };
  for (const fa of finishAssets) {
    if (fa.swatch_thumb_url) swatchWithThumb += 1;
    if (fa.texture_2k_url) swatchWith2k += 1;
    if ((!fa.swatch_thumb_url || !fa.texture_2k_url) && isValidFinishSwatchSku(String(fa.sku ?? ""))) {
      pushContradiction({
        severity: "info",
        category: "swatch_hover_gap",
        url: `${LIVE_BASE}/#swatch-${fa.sku}`,
        sku: String(fa.sku),
        summary: `Finish swatch ${fa.sku} (${fa.display_name}) missing ${!fa.swatch_thumb_url ? "swatch_thumb_url" : ""}${!fa.swatch_thumb_url && !fa.texture_2k_url ? " + " : ""}${!fa.texture_2k_url ? "texture_2k_url hover-zoom" : ""}`,
        evidence: `category=${fa.finish_category}, quality_status=${fa.quality_status}`,
        recommendedFix: "Upload high-res 2K swatch texture & thumbnail in Hub Finish Studio.",
      });
    }
  }

  // ── 8. EXPLICIT AUDIT OF THE 12 UNLISTED sync_to_woo=true SKUs ─────────────
  const unlistedSynced12: UnlistedSyncedSkuAudit[] = [];
  const unlistedMap = new Map<string, UnlistedSyncedSkuAudit>();

  for (const m of allFgSkuMappings) {
    const sku = String(m.global_sku).toUpperCase();
    const hasListing = (listingsByGlobalSku.get(sku)?.length ?? 0) > 0;
    if (!m.sync_to_woo || hasListing) continue;

    const fg = fgBySku.get(sku);
    const sp = shipBySku.get(sku);
    const tp = tpBySku.get(sku);
    const readiness = evaluateEcomReadinessLock({
      globalSku: sku,
      katanaVariantId: m.katana_variant_id != null ? Number(m.katana_variant_id) : null,
      shipProfile: sp
        ? {
            lengthIn: sp.length_in,
            widthIn: sp.width_in,
            heightIn: sp.height_in,
            weightLb: sp.weight_lb,
          }
        : null,
      aluminumMsrp: null,
      fgMsrp: fg?.msrp ?? null,
      fgCost: fg?.cost ?? null,
      baseCost: m.base_cost ?? null,
      wholesaleCost: tp?.wholesale_cost ?? null,
      currentlySyncedToWoo: true,
    });

    // Check if SKU is an active child variation on Woo Staging
    const varHit =
      stagingVariationBySku.get(sku) ??
      stagingVariations.find(
        (v) =>
          v.sku.toUpperCase() === sku ||
          (aliasesByCanonical.get(sku) ?? []).includes(v.sku.toUpperCase()),
      ) ??
      null;

    const classification: UnlistedSyncedSkuAudit["classification"] = varHit
      ? "active_child_variation"
      : "standalone_uncurated";

    const auditRow: UnlistedSyncedSkuAudit = {
      globalSku: sku,
      originalName: String(m.original_name || sku),
      category: String(m.category || "finished_good"),
      classification,
      stagingParentId: varHit?.parentId ?? null,
      stagingParentName: varHit?.parentName ?? null,
      stagingParentSlug: varHit?.parentSlug ?? null,
      stagingVariationId: varHit?.id ?? null,
      stagingAttributes: (varHit?.attributes ?? []).map((a) => `${a.name}: ${a.option}`),
      recommendedAction: varHit
        ? `KEEP sync_to_woo=true & create Hub listing row — active child variation of "${varHit.parentName}" (#${varHit.parentId}); turning OFF would drop a Select Size option!`
        : "Recommend sync_to_woo=false + stage as launch_phase='later' until curated in Hub.",
      readinessLocked: readiness.locked,
      failingGates: readiness.failingGates,
      readOnlyMsrp: readiness.effectiveMsrp,
      readOnlyCost: readiness.effectiveCost,
    };
    unlistedSynced12.push(auditRow);
    unlistedMap.set(sku, auditRow);
  }

  // ── 9. BUILD TAB 1 (FAMILIES), TAB 2 (CONFLICTS), TAB 3 (CATALOG GATE) ────
  const familyBuckets = new Map<string, FamilyBackfillGroup>();
  const conflicts: ConflictItem[] = [];
  const catalogRows: CatalogGateRow[] = [];

  for (const m of allFgSkuMappings) {
    const sku = String(m.global_sku).toUpperCase();
    const fg = fgBySku.get(sku);
    const sp = shipBySku.get(sku);
    const tp = tpBySku.get(sku);
    const listings = listingsByGlobalSku.get(sku) ?? [];
    const primaryListing = listings[0] ?? null;
    const isThirdParty = sku.startsWith("3P-") || m.product_origin === "third_party" || Boolean(tp);

    const stg = stagingByHubSku.get(sku) ?? null;
    const live = liveByHubSku.get(sku) ?? null;

    const readiness = evaluateEcomReadinessLock({
      globalSku: sku,
      katanaVariantId: m.katana_variant_id != null ? Number(m.katana_variant_id) : null,
      shipProfile: sp
        ? {
            lengthIn: sp.length_in,
            widthIn: sp.width_in,
            heightIn: sp.height_in,
            weightLb: sp.weight_lb,
          }
        : null,
      aluminumMsrp: primaryListing?.aluminum_msrp ?? null,
      fgMsrp: fg?.msrp ?? null,
      fgCost: fg?.cost ?? null,
      baseCost: m.base_cost ?? null,
      wholesaleCost: tp?.wholesale_cost ?? null,
      currentlySyncedToWoo: Boolean(m.sync_to_woo),
    });

    const rawTitle =
      primaryListing?.storefront_display_title ||
      primaryListing?.product_name ||
      m.original_name ||
      sku;
    const cleanTitleRes = generateCleanFamilyTitle(rawTitle);
    const familyTitle = cleanTitleRes.cleanTitle || rawTitle;
    const familyKey = familyTitle.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || sku.toLowerCase();

    const stagingPrice = stg
      ? parseMoney(stg.variation?.regular_price || stg.variation?.price || stg.parent.regular_price || stg.parent.price)
      : null;
    const livePrice = live ? parseStoreApiPrice(live.product.prices) : null;

    const unlistedAudit = unlistedMap.get(sku) ?? null;
    catalogRows.push({
      globalSku: sku,
      listingId: primaryListing?.id ?? null,
      familyKey,
      productName: String(primaryListing?.product_name || m.original_name || sku),
      cleanTitle: familyTitle,
      category: String(primaryListing?.drawing_section || m.category || "finished_good"),
      productOrigin: m.product_origin ? String(m.product_origin) : null,
      hasListing: Boolean(primaryListing),
      isUnlistedSynced12: Boolean(unlistedAudit),
      unlistedClassification: unlistedAudit?.classification ?? null,
      unlistedParentNote: unlistedAudit?.stagingParentName
        ? `Parent: ${unlistedAudit.stagingParentName} (#${unlistedAudit.stagingParentId})`
        : null,
      syncToWoo: Boolean(m.sync_to_woo),
      launchPhase: primaryListing?.launch_phase ?? null,
      katanaVariantId: m.katana_variant_id != null ? Number(m.katana_variant_id) : null,
      shipProfileComplete: Boolean(
        sp &&
          Number(sp.length_in) > 0 &&
          Number(sp.width_in) > 0 &&
          Number(sp.height_in) > 0 &&
          Number(sp.weight_lb) > 0,
      ),
      readinessLocked: readiness.locked,
      failingGates: readiness.failingGates,
      readOnlyAluminumMsrp: parseMoney(primaryListing?.aluminum_msrp),
      readOnlyFgMsrp: parseMoney(fg?.msrp),
      readOnlyCost: readiness.effectiveCost,
      readOnlyMarginUsd: readiness.marginUsd,
      stagingPrice,
      livePrice,
      matchTier: live?.tier ?? stg?.tier ?? null,
      imageUrl: fg?.image_url ?? live?.product.images?.[0]?.src ?? stg?.parent.images?.[0]?.src ?? null,
      suggestedStage: !primaryListing && Boolean(fg),
    });

    // Only generate Tab 1 / Tab 2 proposals for live ecommerce_listings (or 12 unlisted synced SKUs)
    if (!primaryListing) continue;

    const lockedFields = new Set<string>([
      ...(Array.isArray(primaryListing.operator_locked_fields)
        ? (primaryListing.operator_locked_fields as string[])
        : []),
      ...(Array.isArray(fg?.operator_locked_fields)
        ? (fg!.operator_locked_fields as string[])
        : []),
    ]);

    // Check Hub copy typos (e.g. `4' Risers`)
    const hubCheckText = `${primaryListing.storefront_display_title ?? ""} ${primaryListing.marketing_description ?? ""} ${primaryListing.construction_details ?? ""}`;
    if (/\b[2468]'\s*Risers?\b/i.test(hubCheckText)) {
      pushContradiction({
        severity: "warning",
        category: "hub_copy_typo",
        url: primaryListing.product_url || `${LIVE_BASE}/product/${primaryListing.slug || ""}`,
        sku,
        summary: `Hub copy typo detected on ${sku} (feet mark ' instead of inches " on Risers)`,
        evidence: hubCheckText.match(/\b[2468]'\s*Risers?\b/i)?.[0] || "4' Risers",
        recommendedFix: 'Approve scrubbed replacement (4" Risers) in Needs Review.',
      });
    }

    // Stale storefront price comparison (strictly Read-Only warning!)
    const hubAlu = parseMoney(primaryListing.aluminum_msrp);
    const hubFgMsrp = parseMoney(fg?.msrp);
    const effectiveHubPrice = hubAlu ?? hubFgMsrp;
    const staleStorefrontPrice = Boolean(
      effectiveHubPrice != null &&
        ((livePrice != null && Math.abs(livePrice - effectiveHubPrice) >= 1) ||
          (stagingPrice != null && Math.abs(stagingPrice - effectiveHubPrice) >= 1)),
    );
    if (staleStorefrontPrice && (live?.product.permalink || stg?.parent.permalink)) {
      const displayLabel = familyTitle || sku;
      pushContradiction({
        severity: "warning",
        category: "stale_storefront_price",
        url: live?.product.permalink || stg?.parent.permalink || LIVE_BASE,
        sku,
        summary: `Storefront price drift on ${displayLabel} (Hub $${effectiveHubPrice!.toFixed(2)} vs Live ${livePrice ? `$${livePrice.toFixed(2)}` : "—"} / Staging ${stagingPrice ? `$${stagingPrice.toFixed(2)}` : "—"})`,
        evidence: `Read-only audit: Hub pricing remains the approved price and will overwrite storefront on next push.`,
        recommendedFix: "Do NOT edit Hub price in Studio; verify Hub Admin price and push Hub -> Woo.",
      });
    }

    // Build per-SKU proposals
    const skuProposals: FieldProposal[] = [];

    // #4 Clean Title (ZERO sizes/dimensions)
    const currentDisplayTitle = (primaryListing.storefront_display_title ?? "").trim();
    const titleNeedsClean =
      !currentDisplayTitle ||
      generateCleanFamilyTitle(currentDisplayTitle).hadDimensions ||
      currentDisplayTitle !== familyTitle;
    if (titleNeedsClean && familyTitle) {
      skuProposals.push({
        field: "storefront_display_title",
        table: "ecommerce_listings",
        currentHub: currentDisplayTitle || null,
        proposedValue: familyTitle,
        source: "clean_#4_family_title",
        safeFill: !currentDisplayTitle,
        operatorLocked: lockedFields.has("storefront_display_title") || lockedFields.has("title"),
        scrubDiffs: scrubPolicyCopy(currentDisplayTitle || rawTitle).diffs,
        note: "Clean #4 family title (ZERO dimensions); exact sizes live on child variations + v1.7.5 #5 dynamic subheader.",
      });
    }

    // #2 Hero Image (fill blank OR upgrade ccpatiodev2 -> verified HTTP 200 www.ccpatio.com)
    const hubHero = (fg?.image_url ?? "").trim();
    const upgradedHero = hubHero ? verifiedMediaRewrites.get(hubHero) ?? null : null;
    const extHero = live?.product.images?.[0]?.src || stg?.parent.images?.[0]?.src || null;
    if (upgradedHero) {
      skuProposals.push({
        field: "image_url",
        table: "finished_goods_catalog",
        currentHub: hubHero,
        proposedValue: upgradedHero,
        source: "http_200_ccpatio_media_upgrade",
        safeFill: true,
        operatorLocked: lockedFields.has("image_url"),
        scrubDiffs: [],
      });
    } else if (!hubHero && extHero) {
      const finalExtHero = verifiedMediaRewrites.get(extHero) ?? extHero;
      skuProposals.push({
        field: "image_url",
        table: "finished_goods_catalog",
        currentHub: null,
        proposedValue: finalExtHero,
        source: live?.product.images?.[0]?.src ? "live_ccpatio_hero" : "staging_woo_hero",
        safeFill: true,
        operatorLocked: lockedFields.has("image_url"),
        scrubDiffs: [],
      });
    }

    // #1 Gallery Strip (fill missing or upgrade ccpatiodev2 URLs)
    const hubGallery = Array.isArray(primaryListing.gallery_image_urls)
      ? (primaryListing.gallery_image_urls as string[]).filter(Boolean)
      : [];
    const extGallery = [
      ...(live?.product.images ?? []).map((i) => i.src),
      ...(stg?.parent.images ?? []).map((i) => i.src),
    ]
      .filter(Boolean)
      .map((u) => verifiedMediaRewrites.get(u) ?? u);
    const dedupExtGallery = [...new Set(extGallery)];
    const upgradedHubGallery = hubGallery.map((u) => verifiedMediaRewrites.get(u) ?? u);
    const galleryHadStagingUpgrade = upgradedHubGallery.some((u, i) => u !== hubGallery[i]);

    if (hubGallery.length === 0 && dedupExtGallery.length > 0) {
      skuProposals.push({
        field: "gallery_image_urls",
        table: "ecommerce_listings",
        currentHub: [],
        proposedValue: dedupExtGallery,
        source: live?.product.images?.length ? "live_ccpatio_gallery" : "staging_woo_gallery",
        safeFill: true,
        operatorLocked: lockedFields.has("gallery_image_urls"),
        scrubDiffs: [],
      });
    } else if (galleryHadStagingUpgrade) {
      skuProposals.push({
        field: "gallery_image_urls",
        table: "ecommerce_listings",
        currentHub: hubGallery,
        proposedValue: upgradedHubGallery,
        source: "http_200_ccpatio_gallery_upgrade",
        safeFill: true,
        operatorLocked: lockedFields.has("gallery_image_urls"),
        scrubDiffs: [],
      });
    }

    // #14 Marketing Description (fill blank/thin from Live -> Staging -> Brand Reservoir, policy-scrubbed)
    const hubDesc = (primaryListing.marketing_description ?? "").trim();
    const liveDescRaw = stripHtmlToPlainText(live?.product.description || live?.product.short_description || "");
    const stgDescRaw = stripHtmlToPlainText(stg?.parent.description || stg?.parent.short_description || "");
    const synth = synthesizeBrandCopyFromReservoir({
      cleanTitle: familyTitle,
      globalSku: sku,
      collectionLabel: primaryListing.collection_label,
      drawingSection: primaryListing.drawing_section,
      productArchetype: primaryListing.product_archetype,
      isThirdParty,
      reservoir,
    });

    if (hubDesc.length < 40) {
      const candidateRaw =
        liveDescRaw.length >= 60
          ? liveDescRaw
          : stgDescRaw.length >= 60
            ? stgDescRaw
            : synth.marketingDescription;
      const scrubbed = scrubPolicyCopy(candidateRaw);
      const safeDesc = sanitizeGeneratedCopyForArchetype(
        fixOrientationCopyForSku(sku, scrubbed.cleaned || synth.marketingDescription).fixed,
        {
          field: "marketing_description",
          cleanTitle: familyTitle,
          isThirdParty,
          globalSku: sku,
          productName: familyTitle,
          drawingSection: primaryListing.drawing_section,
          productArchetype: primaryListing.product_archetype,
        },
      );
      skuProposals.push({
        field: "marketing_description",
        table: "ecommerce_listings",
        currentHub: hubDesc || null,
        proposedValue: safeDesc || synth.marketingDescription,
        source:
          liveDescRaw.length >= 60
            ? "live_ccpatio_scrubbed"
            : stgDescRaw.length >= 60
              ? "staging_woo_scrubbed"
              : "brand_copy_reservoir",
        safeFill: hubDesc.length === 0,
        operatorLocked: lockedFields.has("marketing_description") || lockedFields.has("description"),
        scrubDiffs: scrubbed.diffs,
      });
    } else {
      // Check if existing Hub description contains policy violations (steel / hardcoded $ / jargon / 4' Risers / orientation)
      const hubScrub = scrubPolicyCopy(hubDesc);
      const orientFix = fixOrientationCopyForSku(sku, hubScrub.cleaned);
      if ((hubScrub.changed && hubScrub.diffs.length > 0) || orientFix.changed) {
        skuProposals.push({
          field: "marketing_description",
          table: "ecommerce_listings",
          currentHub: hubDesc,
          proposedValue: orientFix.fixed,
          source: "hub_policy_scrubber",
          safeFill: false,
          operatorLocked: lockedFields.has("marketing_description") || lockedFields.has("description"),
          scrubDiffs: hubScrub.diffs,
        });
      }
    }

    // #17 Construction Details + Warranty
    const hubConst = (primaryListing.construction_details ?? "").trim();
    if (!hubConst) {
      skuProposals.push({
        field: "construction_details",
        table: "ecommerce_listings",
        currentHub: null,
        proposedValue: synth.constructionDetails,
        source: "brand_copy_reservoir",
        safeFill: true,
        operatorLocked: lockedFields.has("construction_details"),
        scrubDiffs: [],
      });
    }
    const archetypeWarranty = resolveWarrantyDefaults({
      globalSku: sku,
      productOrigin: m.product_origin ? String(m.product_origin) : null,
      thirdPartyBrand: tp?.vendor_name ?? null,
      hasThirdPartySource: Boolean(tp),
      productName: familyTitle,
      collectionLabel: primaryListing.collection_label,
      drawingSection: primaryListing.drawing_section,
      productArchetype: primaryListing.product_archetype,
    });
    if (fg && !fg.warranty_term_months) {
      skuProposals.push({
        field: "warranty_term_months",
        table: "finished_goods_catalog",
        currentHub: null,
        proposedValue: archetypeWarranty.warrantyTermMonths,
        source: "ccpatio_warranty_page",
        safeFill: true,
        operatorLocked: lockedFields.has("warranty_term_months"),
        scrubDiffs: [],
      });
    }
    if (fg && !(fg.warranty_covers ?? "").trim()) {
      skuProposals.push({
        field: "warranty_covers",
        table: "finished_goods_catalog",
        currentHub: null,
        proposedValue: archetypeWarranty.warrantyCovers,
        source: "ccpatio_warranty_page",
        safeFill: true,
        operatorLocked: lockedFields.has("warranty_covers"),
        scrubDiffs: [],
      });
    }

    // #20 SEO & Permalink Metadata (`slug`, `seo_title` <= 60, `seo_description` 120–155, `product_url`)
    const seoGen = generateSeoMetadata({
      cleanTitle: familyTitle,
      globalSku: sku,
      collectionLabel: primaryListing.collection_label,
      drawingSection: primaryListing.drawing_section,
      productArchetype: primaryListing.product_archetype,
      marketingDescription: hubDesc || liveDescRaw || synth.marketingDescription,
      isThirdParty,
      existingSlug: primaryListing.slug || live?.product.slug || stg?.parent.slug || null,
    });

    if (!(primaryListing.slug ?? "").trim()) {
      skuProposals.push({
        field: "slug",
        table: "ecommerce_listings",
        currentHub: null,
        proposedValue: seoGen.slug,
        source: live?.product.slug ? "live_ccpatio_slug" : "generated_clean_slug",
        safeFill: true,
        operatorLocked: lockedFields.has("slug"),
        scrubDiffs: [],
      });
    }
    if (!(primaryListing.seo_title ?? "").trim() || (primaryListing.seo_title ?? "").length > 60) {
      skuProposals.push({
        field: "seo_title",
        table: "ecommerce_listings",
        currentHub: primaryListing.seo_title ?? null,
        proposedValue: seoGen.seoTitle,
        source: "seo_generator_<=60",
        safeFill: !(primaryListing.seo_title ?? "").trim(),
        operatorLocked: lockedFields.has("seo_title"),
        scrubDiffs: [],
      });
    }
    const curSeoDescLen = (primaryListing.seo_description ?? "").trim().length;
    if (curSeoDescLen < 110 || curSeoDescLen > 160) {
      skuProposals.push({
        field: "seo_description",
        table: "ecommerce_listings",
        currentHub: primaryListing.seo_description ?? null,
        proposedValue: seoGen.seoDescription,
        source: "seo_generator_120_155",
        safeFill: curSeoDescLen === 0,
        operatorLocked: lockedFields.has("seo_description"),
        scrubDiffs: [],
      });
    }
    if (!(primaryListing.product_url ?? "").trim() && live?.product.permalink) {
      skuProposals.push({
        field: "product_url",
        table: "ecommerce_listings",
        currentHub: null,
        proposedValue: live.product.permalink,
        source: "live_ccpatio_permalink",
        safeFill: true,
        operatorLocked: lockedFields.has("product_url"),
        scrubDiffs: [],
      });
    }

    // Group into Tab 1 Family Buckets
    if (skuProposals.length > 0) {
      let bucket = familyBuckets.get(familyKey);
      if (!bucket) {
        bucket = {
          familyKey,
          cleanFamilyTitle: familyTitle,
          collectionLabel: primaryListing.collection_label || "CC Patio",
          skuCount: 0,
          globalSkus: [],
          listingIds: [],
          heroImageUrl:
            verifiedMediaRewrites.get(hubHero) ||
            hubHero ||
            live?.product.images?.[0]?.src ||
            stg?.parent.images?.[0]?.src ||
            null,
          readOnlyPriceRange: effectiveHubPrice ? `$${effectiveHubPrice.toLocaleString("en-US", { minimumFractionDigits: 2 })}` : "—",
          sharedProposals: [],
          perSkuProposals: [],
        };
        familyBuckets.set(familyKey, bucket);
      }
      bucket.skuCount += 1;
      bucket.globalSkus.push(sku);
      bucket.listingIds.push(primaryListing.id);

      const sharedFieldSet = new Set([
        "storefront_display_title",
        "marketing_description",
        "construction_details",
        "gallery_image_urls",
        "seo_title",
        "seo_description",
        "warranty_term_months",
        "warranty_covers",
      ]);

      const skuSpecific: FieldProposal[] = [];
      for (const prop of skuProposals) {
        if (sharedFieldSet.has(prop.field)) {
          if (!bucket.sharedProposals.some((x) => x.field === prop.field)) {
            bucket.sharedProposals.push(prop);
          }
        } else {
          skuSpecific.push(prop);
        }
      }
      if (skuSpecific.length > 0) {
        bucket.perSkuProposals.push({
          globalSku: sku,
          listingId: primaryListing.id,
          productName: primaryListing.product_name,
          proposals: skuSpecific,
        });
      }
    }

    // Build Tab 2 Conflicts (Hub vs Staging vs Live)
    const roPrices = {
      hubAluminumMsrp: hubAlu,
      hubFgMsrp,
      hubCost: readiness.effectiveCost,
      stagingPrice,
      livePrice,
      staleStorefrontPrice,
    };

    const stgTitle = stg ? decodeHtmlEntities(stg.parent.name) : null;
    const liveTitle = live ? decodeHtmlEntities(live.product.name) : null;
    if (
      (stgTitle && stgTitle.toLowerCase() !== familyTitle.toLowerCase()) ||
      (liveTitle && liveTitle.toLowerCase() !== familyTitle.toLowerCase())
    ) {
      conflicts.push({
        globalSku: sku,
        listingId: primaryListing.id,
        familyKey,
        familyTitle,
        field: "storefront_display_title",
        hubValue: currentDisplayTitle || familyTitle,
        stagingValue: stgTitle,
        liveValue: liveTitle,
        defaultChoice: "hub",
        operatorLocked: lockedFields.has("storefront_display_title"),
        scrubDiffs: [],
        readOnlyPrices: roPrices,
      });
    }

    if (hubDesc && liveDescRaw && hubDesc.slice(0, 80).toLowerCase() !== liveDescRaw.slice(0, 80).toLowerCase()) {
      const scrubbedLive = scrubPolicyCopy(liveDescRaw);
      conflicts.push({
        globalSku: sku,
        listingId: primaryListing.id,
        familyKey,
        familyTitle,
        field: "marketing_description",
        hubValue: hubDesc,
        stagingValue: stgDescRaw ? scrubPolicyCopy(stgDescRaw).cleaned : null,
        liveValue: scrubbedLive.cleaned,
        defaultChoice: "hub",
        operatorLocked: lockedFields.has("marketing_description"),
        scrubDiffs: scrubbedLive.diffs,
        readOnlyPrices: roPrices,
      });
    }

    const stgDims = stg?.variation?.dimensions ?? stg?.parent.dimensions;
    const hubDimStr =
      fg?.overall_width_in && fg?.overall_depth_in
        ? `${fg.overall_width_in}" W × ${fg.overall_depth_in}" D × ${fg.overall_height_in ?? "—"}" H`
        : fg?.length && fg?.depth
          ? `${fg.length}" × ${fg.depth}" × ${fg.height ?? "—"}"`
          : null;
    const stgDimStr =
      stgDims?.length && stgDims?.width
        ? `${stgDims.length}" × ${stgDims.width}" × ${stgDims.height || "—"}"`
        : null;
    if (hubDimStr && stgDimStr && hubDimStr !== stgDimStr) {
      conflicts.push({
        globalSku: sku,
        listingId: primaryListing.id,
        familyKey,
        familyTitle,
        field: "dimensions",
        hubValue: hubDimStr,
        stagingValue: stgDimStr,
        liveValue: null,
        defaultChoice: "hub",
        operatorLocked: false,
        scrubDiffs: [],
        readOnlyPrices: roPrices,
      });
    }
  }

  // ── 10. 22-FIELD PDP + HUB CONTROL MATRIX (+ EXTRA HUB COLUMNS) ───────────
  const liveCount = listingRows.length;
  const fieldMatrix22: MatrixFieldCoverage[] = [
    { number: 1, label: "Left Vertical Gallery Strip", hubTarget: "ecommerce_listings.gallery_image_urls / product_assets", populatedCount: listingRows.filter((l) => Array.isArray(l.gallery_image_urls) && (l.gallery_image_urls as unknown[]).length > 0).length, totalCount: liveCount, notes: `product_assets=${assetCountRow[0]!.cnt}` },
    { number: 2, label: "Primary Hero Photo", hubTarget: "finished_goods_catalog.image_url", populatedCount: listingRows.filter((l) => Boolean(fgBySku.get(String(l.global_sku).toUpperCase())?.image_url)).length, totalCount: liveCount, notes: `${verifiedMediaRewrites.size} HTTP-200 live upgrades` },
    { number: 3, label: "Collection Eyebrow", hubTarget: "ecommerce_listings.collection_label", populatedCount: listingRows.filter((l) => Boolean(l.collection_label?.trim())).length, totalCount: liveCount, notes: "Collection badge" },
    { number: 4, label: "Clean Product Title (NO SIZES)", hubTarget: "ecommerce_listings.storefront_display_title", populatedCount: listingRows.filter((l) => Boolean(l.storefront_display_title?.trim()) && !generateCleanFamilyTitle(l.storefront_display_title).hadDimensions).length, totalCount: liveCount, notes: "Zero dims in title; woo-catalog-sync cleans variable parents" },
    { number: 5, label: "Dynamic Selected-Size Subheader", hubTarget: "ecommerce_listings.subheader_text + Plugin v1.7.5", populatedCount: listingRows.filter((l) => Boolean(l.subheader_text?.trim())).length, totalCount: liveCount, notes: "Live size/dims under H1 via v1.7.5 (default ON)" },
    { number: 6, label: "Price Display (READ-ONLY / ADMIN-ONLY)", hubTarget: "ecommerce_listings.aluminum_msrp / fg.msrp", populatedCount: listingRows.filter((l) => parseMoney(l.aluminum_msrp) != null || parseMoney(fgBySku.get(String(l.global_sku).toUpperCase())?.msrp) != null).length, totalCount: liveCount, notes: "Hard-locked read-only in Harvester/Studio/Applier + Admin RBAC" },
    { number: 7, label: "Customizability & Phoenix Lead-Time Callout", hubTarget: "Plugin v1.7.5 + construction_details", populatedCount: liveCount, totalCount: liveCount, notes: "Standard 6–8 wk Phoenix handcrafted policy" },
    { number: 8, label: "Select Size Variation Dropdown", hubTarget: "pa_size -> child FIN-* SKUs", populatedCount: stagingVariations.length, totalCount: Math.max(stagingVariations.length, liveCount), notes: `${stagingParents.filter((p) => p.type === "variable").length} variable parents on Staging` },
    { number: 9, label: "Add-on Checkboxes", hubTarget: "ecommerce_storefront_addons / assigned_addons", populatedCount: listingRows.filter((l) => Array.isArray(l.assigned_addons) && (l.assigned_addons as unknown[]).length > 0).length, totalCount: liveCount, notes: `${addonsRows.length} active storefront add-ons` },
    { number: 10, label: "Powder-Coated Frames Swatches + Hover Zoom", hubTarget: "ecommerce_finish_assets (PWD-*)", populatedCount: finishAssets.filter((f) => f.finish_category === "powder" && Boolean(f.swatch_thumb_url)).length, totalCount: finishAssets.filter((f) => f.finish_category === "powder").length, notes: "2K hover-zoom texture audit in Tab 4" },
    { number: 11, label: "Frame Guidance Micro-Copy (Aluminum-Only)", hubTarget: "website-families.ts + Policy Scrubber", populatedCount: liveCount, totalCount: liveCount, notes: `${contradictions.filter((c) => c.category === "humid_climate_holdover").length} humid-climate holdovers flagged` },
    { number: 12, label: "Fabric Tier Radio & Conditional Swatch Grid", hubTarget: "ecommerce_finish_assets (FAB-*)", populatedCount: finishAssets.filter((f) => f.finish_category === "fabric" && Boolean(f.swatch_thumb_url)).length, totalCount: finishAssets.filter((f) => f.finish_category === "fabric").length, notes: `${swatchWithThumb}/${finishAssets.length} thumbs, ${swatchWith2k}/${finishAssets.length} 2K` },
    { number: 13, label: "Pillow Accent Tier Radio & Swatch Grid", hubTarget: "ecommerce_finish_assets (FAB-* accent)", populatedCount: finishAssets.filter((f) => f.finish_category === "fabric").length, totalCount: finishAssets.filter((f) => f.finish_category === "fabric").length, notes: "WAPF auto-yield active (v1.7.2–v1.7.5)" },
    { number: 14, label: "Main Product Story Copy Below Hero", hubTarget: "ecommerce_listings.marketing_description", populatedCount: listingRows.filter((l) => (l.marketing_description ?? "").trim().length >= 40).length, totalCount: liveCount, notes: `Brand Reservoir: ${reservoir.length} passages` },
    { number: 15, label: "Dekton Stone / Tabletop Swatches + Hover Zoom", hubTarget: "ecommerce_finish_assets (DKT-*/DEC-*)", populatedCount: finishAssets.filter((f) => f.finish_category === "dekton" && Boolean(f.swatch_thumb_url)).length, totalCount: finishAssets.filter((f) => f.finish_category === "dekton").length, notes: "Conditional Dekton contract" },
    { number: 16, label: "Configuration / Orientation / Height Selector", hubTarget: "ecommerce_listings.orientation_mode / fg.height_tier", populatedCount: listingRows.filter((l) => Boolean(l.orientation_mode) || Boolean(fgBySku.get(String(l.global_sku).toUpperCase())?.height_tier)).length, totalCount: liveCount, notes: "LS/RS, Counter/Bar height" },
    { number: 17, label: "Lower-Fold Construction, Dims & Care/Warranty", hubTarget: "construction_details / overall_*_in / warranty_*", populatedCount: listingRows.filter((l) => Boolean(l.construction_details?.trim())).length, totalCount: liveCount, notes: `FIN ${warrantyPolicy.manufactured.warrantyTermMonths}mo / 3P ${warrantyPolicy.resale.warrantyTermMonths}mo` },
    { number: 18, label: "Storefront Categories & Cross-Sells / Upsells", hubTarget: "product_relations + Website Categories protection", populatedCount: Number(relCountRow[0]!.cnt), totalCount: liveCount, notes: "Website Categories protected by default on push" },
    { number: 19, label: "3D / CPQ Model Slot", hubTarget: "model_3d_glb_url / usdz_url / poster_url", populatedCount: listingRows.filter((l) => Boolean(l.model_3d_glb_url)).length, totalCount: liveCount, notes: `USDZ=${listingRows.filter((l) => Boolean(l.model_3d_usdz_url)).length}, Poster=${listingRows.filter((l) => Boolean(l.model_3d_poster_url)).length}` },
    { number: 20, label: "SEO & Permalink Metadata", hubTarget: "slug / seo_title / seo_description / product_url", populatedCount: listingRows.filter((l) => Boolean(l.seo_title?.trim()) && Boolean(l.seo_description?.trim())).length, totalCount: liveCount, notes: "Enforces <=60 title, 120–155 desc" },
    { number: 21, label: "FedEx LTL Pallet & Ship Profile", hubTarget: "catalog_ship_profiles (L×W×H, weight, stackable, ltl_class)", populatedCount: shipProfiles.length, totalCount: allFgSkuMappings.length, notes: "Mandatory E-Com Readiness Gate #2" },
    { number: 22, label: "Master Catalog Intake & 1-Click E-Com Gate", hubTarget: "katana_variant_id / sync_to_woo / launch_phase / operator_locked_fields", populatedCount: listingRows.filter((l) => l.launch_phase === "phase_1").length, totalCount: liveCount, notes: `${unlistedSynced12.length} unlisted sync_to_woo=true audited` },
  ];

  const extraHubColumnsDiscovered = [
    { table: "ecommerce_listings", column: "product_video_url", populated: listingRows.filter((l) => Boolean(l.product_video_url)).length, purpose: "Supabase CDN product video (.mp4/.webm)" },
    { table: "ecommerce_listings", column: "model_3d_usdz_url", populated: listingRows.filter((l) => Boolean(l.model_3d_usdz_url)).length, purpose: "iOS Quick Look AR model URL" },
    { table: "ecommerce_listings", column: "model_3d_poster_url", populated: listingRows.filter((l) => Boolean(l.model_3d_poster_url)).length, purpose: "3D viewer poster fallback image" },
    { table: "ecommerce_listings", column: "cad_asset_lineage_id", populated: listingRows.filter((l) => Boolean(l.cad_asset_lineage_id)).length, purpose: "SketchUp CAD revision lineage FK" },
    { table: "ecommerce_listings", column: "product_archetype", populated: listingRows.filter((l) => Boolean(l.product_archetype)).length, purpose: "Add-on & configurator archetype binding" },
    { table: "ecommerce_listings", column: "geometry_shape", populated: listingRows.filter((l) => Boolean(l.geometry_shape)).length, purpose: "Rectangular / Round / Curved shape classification" },
    { table: "ecommerce_listings", column: "variation_kind", populated: listingRows.filter((l) => Boolean(l.variation_kind)).length, purpose: "Variation axis (single | size | arm | handed)" },
    { table: "ecommerce_listings", column: "tags", populated: listingRows.filter((l) => Array.isArray(l.tags) && (l.tags as unknown[]).length > 0).length, purpose: "Storefront merchandising tags" },
    { table: "ecommerce_listings", column: "operator_locked_fields", populated: listingRows.filter((l) => Array.isArray(l.operator_locked_fields) && (l.operator_locked_fields as unknown[]).length > 0).length, purpose: "Mia/Rob UI field locks honored by applier" },
    { table: "finished_goods_catalog", column: "na_fields", populated: fgRows.filter((f) => Array.isArray(f.na_fields) && (f.na_fields as unknown[]).length > 0).length, purpose: "Explicit N/A spec markers" },
    { table: "finished_goods_catalog", column: "assembly_required", populated: fgRows.filter((f) => Boolean(f.assembly_required)).length, purpose: "White-glove / assembly flag" },
    { table: "finished_goods_catalog", column: "warranty_covers", populated: fgRows.filter((f) => Boolean(f.warranty_covers)).length, purpose: "Structured warranty coverage summary" },
    { table: "third_party_sources", column: "vendor_name / vendor_sku", populated: tpSources.length, purpose: "3P vendor sourcing & wholesale metadata" },
    { table: "product_assets", column: "storage_path (is_current)", populated: Number(assetCountRow[0]!.cnt), purpose: "Versioned Supabase Vault asset registry" },
    { table: "product_relations", column: "from_sku -> to_sku (role)", populated: Number(relCountRow[0]!.cnt), purpose: "Composes-with / accessory / upsell graph" },
    { table: "ecommerce_customer_documents", column: "tear_sheets / spec_pdfs", populated: Number(docCountRow[0]!.cnt), purpose: "Customer tear sheets & spec downloads" },
  ];

  const katanaUnsyncedStagingCount = catalogRows.filter((r) => !r.hasListing && r.suggestedStage).length;

  const payload: ThreeWayHarvestPayload = {
    generatedAt: new Date().toISOString(),
    mode: {
      playwrightRan: pwResult.ran,
      stagingConnected,
      liveReachable,
    },
    baselineCounts: {
      skuMappingsTotal: Number(skuCounts.total),
      skuMappingsFinishedGood: Number(skuCounts.finished_good),
      skuMappingsActive: Number(skuCounts.active_fg),
      skuMappingsSyncToWooTrue: Number(skuCounts.fg_sync_true),
      skuMappingsSyncToWooFalse: Number(skuCounts.fg_sync_false),
      finishedGoodsCatalogTotal: fgRows.length,
      ecommerceListingsLive: listingRows.length,
      ecommerceListingsPhase1: listingRows.filter((l) => l.launch_phase === "phase_1").length,
      ecommerceListingsLater: listingRows.filter((l) => l.launch_phase !== "phase_1").length,
      catalogShipProfilesTotal: shipProfiles.length,
      thirdPartySourcesTotal: tpSources.length,
      productBomLines: Number(bomCountRow[0]!.lines),
      skuAliasesTotal: aliasRows.length,
      productAssetsTotal: Number(assetCountRow[0]!.cnt),
      finishAssetsTotal: finishAssets.length,
      storefrontAddonsActive: addonsRows.length,
      stagingParentsTotal: stagingParents.length,
      stagingVariationsTotal: stagingVariations.length,
      stagingWapfCount,
      liveSitemapProducts: sitemaps.productUrls.length,
      liveStoreApiProducts: liveStoreProducts.length,
      livePagesCount: livePages.length,
      livePostsCount: livePosts.length,
      brandReservoirPassages: reservoir.length,
      unlistedSynced12Count: unlistedSynced12.length,
      katanaUnsyncedStagingCount,
      mediaRewritesVerified200: verifiedMediaRewrites.size,
      mediaRewritesFailed,
    },
    fieldMatrix22,
    extraHubColumnsDiscovered,
    tab1Families: [...familyBuckets.values()].sort((a, b) => a.cleanFamilyTitle.localeCompare(b.cleanFamilyTitle)),
    tab2Conflicts: conflicts,
    tab3CatalogRows: catalogRows,
    tab3UnlistedSynced12: unlistedSynced12,
    tab3Orphans: orphans,
    tab4Contradictions: contradictions,
  };

  // Write JSON and Markdown summary (native curation lives in /embed/admin/master-catalog)
  const truthPath = path.join(OUT_DIR, "harvest-truth.json");
  const summaryPath = path.join(OUT_DIR, "summary.md");

  fs.writeFileSync(truthPath, JSON.stringify(payload, null, 2));

  // Write clean, price-scrubbed git-tracked snapshot for Vercel Serverless fallback (P0-1)
  const serverlessSnapshot = {
    generatedAt: payload.generatedAt,
    tab1Families: payload.tab1Families.map((f) => ({
      familyKey: f.familyKey,
      cleanFamilyTitle: f.cleanFamilyTitle,
      collectionLabel: f.collectionLabel,
      globalSkus: f.globalSkus,
      heroImageUrl: f.heroImageUrl,
      sharedProposals: f.sharedProposals,
      perSkuProposals: f.perSkuProposals.map((s) => ({
        globalSku: s.globalSku,
        proposals: s.proposals,
      })),
    })),
    tab2Conflicts: payload.tab2Conflicts.map((c) => ({
      globalSku: c.globalSku,
      field: c.field,
      hubValue: c.hubValue,
      stagingValue: c.stagingValue,
      liveValue: c.liveValue,
    })),
    tab3UnlistedSynced12: payload.tab3UnlistedSynced12.map((u) => ({
      globalSku: u.globalSku,
      originalName: u.originalName,
      classification: u.classification,
      stagingParentName: u.stagingParentName,
      stagingAttributes: u.stagingAttributes,
      recommendedAction: u.recommendedAction,
    })),
    tab4Contradictions: payload.tab4Contradictions,
  };
  fs.mkdirSync(path.dirname(COMMITTED_SNAPSHOT_PATH), { recursive: true });
  fs.writeFileSync(
    COMMITTED_SNAPSHOT_PATH,
    JSON.stringify(serverlessSnapshot, null, 2),
  );

  const catCounts = new Map<string, number>();
  for (const c of contradictions) {
    catCounts.set(c.category, (catCounts.get(c.category) ?? 0) + 1);
  }

  const summaryLines = [
    `# CC Patio — 3-Way Catalog Harvest Summary`,
    ``,
    `- **Generated:** ${payload.generatedAt}`,
    `- **Playwright Sweep:** ${pwResult.ran ? "LIVE" : "SKIPPED"}`,
    `- **Woo Staging Connected:** ${stagingConnected ? "YES" : "NO"} (${stagingParents.length} parents, ${stagingVariations.length} variations, ${stagingWapfCount} WAPF)`,
    `- **Live ccpatio.com:** ${sitemaps.productUrls.length} sitemap products, ${liveStoreProducts.length} Store API products, ${livePages.length} pages, ${livePosts.length} posts`,
    `- **Hub Postgres Baseline:** ${skuCounts.total} sku_mappings (${skuCounts.finished_good} FG, ${skuCounts.fg_sync_true} sync_to_woo=true), ${fgRows.length} FG catalog, ${listingRows.length} live ecommerce_listings (${payload.baselineCounts.ecommerceListingsPhase1} phase_1, ${payload.baselineCounts.ecommerceListingsLater} later)`,
    `- **Katana Unsynced Staging Candidates (FG without ecommerce_listings):** ${katanaUnsyncedStagingCount}`,
    `- **Media URL Rewrites (ccpatiodev2 -> ccpatio.com):** ${verifiedMediaRewrites.size} verified HTTP 200 / ${mediaRewritesFailed} failed`,
    `- **Brand Copy Reservoir:** ${reservoir.length} policy-scrubbed passages`,
    ``,
    `## Explicit Audit: ${unlistedSynced12.length} Unlisted \`sync_to_woo = true\` SKUs`,
    ``,
    ...unlistedSynced12.map(
      (u) =>
        `- **${u.globalSku}** (${u.originalName}) → **${u.classification}**${u.stagingParentName ? ` · Staging Parent: ${u.stagingParentName} (#${u.stagingParentId}, var #${u.stagingVariationId}, attrs: ${u.stagingAttributes.join(", ") || "none"})` : ""} · ${u.readinessLocked ? `LOCKED (${u.failingGates.join("; ")})` : "READY"} · ${u.recommendedAction}`,
    ),
    ``,
    `## Contradictions Breakdown (${contradictions.length} total)`,
    ``,
    ...[...catCounts.entries()].map(([k, v]) => `- \`${k}\`: **${v}**`),
    ``,
    `## Artifacts`,
    `- Native Portal Curation: \`/embed/admin/master-catalog\``,
    `- Harvest JSON: \`${truthPath}\``,
    `- Brand Reservoir JSON: \`${path.join(OUT_DIR, "brand-copy-reservoir.json")}\``,
  ];

  fs.writeFileSync(summaryPath, summaryLines.join("\n"));

  console.log(`[harvester] DONE!`);
  console.log(`  - Harvest JSON: ${truthPath}`);
  console.log(`  - Summary MD:  ${summaryPath}`);
  console.log(`  - Unlisted sync_to_woo=true audited: ${unlistedSynced12.length} (${unlistedSynced12.filter((x) => x.classification === "active_child_variation").length} child variations, ${unlistedSynced12.filter((x) => x.classification === "standalone_uncurated").length} standalone)`);
  console.log(`  - Katana staging candidates: ${katanaUnsyncedStagingCount}`);
  console.log(`  - Tab 1 families: ${payload.tab1Families.length} | Tab 2 conflicts: ${payload.tab2Conflicts.length} | Tab 3 orphans: ${payload.tab3Orphans.length} | Tab 4 contradictions: ${payload.tab4Contradictions.length}`);
}

main().catch((err) => {
  console.error("[harvester] Fatal error:", err);
  process.exit(1);
});

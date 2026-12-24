/**
 * Full-catalog Hub Postgres SSOT hydration (phase full-catalog-hub-hydration-and-v180).
 *
 *   A. Daisy Phase 1 hydration (listings, Mia approval, ship profiles)
 *   B. Known SSOT defect fixes (titles, TJM umbrella phase, Ocean warranty copy,
 *      Marina construction, swivel gallery, launch_phase <-> Mia reconcile,
 *      Brooklyn Corner Chaise binding hint)
 *   C. Phase 2 / showroom hydration from Woo + live www.ccpatio.com
 *   D. Duplicate twin draft list (report only — drafting is plugin-side)
 *   E. Media host hygiene (www.ccpatio.com only, never staging)
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/hydrate-full-catalog-ssot-v180.ts
 *   npx dotenv -e .env.local -- tsx scripts/ops/hydrate-full-catalog-ssot-v180.ts --rehearse
 *   npx dotenv -e .env.local -- tsx scripts/ops/hydrate-full-catalog-ssot-v180.ts --apply
 *
 * Default is a read-only dry-run. --rehearse executes the full write set plus the
 * AFTER invariants and a second-pass re-plan inside one transaction, then rolls
 * back. --apply commits the same write set in a single sql.begin transaction.
 * --no-probe skips HTTP verification of staging-derived media on www.ccpatio.com.
 * --demote-roster also demotes non-approved listings inside Mia's 23 launch-roster
 * families (launch-phase.ts); by default those are reported, not demoted.
 *
 * Zero DDL. Never deletes rows. Respects operator_locked_fields everywhere except
 * the B.1 named title-clone defects (reported as lock overrides; the lock stays).
 * Prices are only written when filling a NULL aluminum_msrp / steel_msrp on a
 * listing this script inserts or a Daisy listing it hydrates.
 */
import postgres from "postgres";
import {
  applyHeroAndGalleryInvariant,
  buildArchetypeSafeDescription,
  buildArchetypeSafeMaterialsAndCare,
  decodeHtmlEntities,
  dedupeGalleryImageUrls,
  isStagingMediaUrl,
  isThirdPartyBrandProduct,
  looksLikeRawSku,
  mediaUrlPathKey,
  normalizeLiveMediaHost,
  scrubPolicyCopy,
  slugifyClean,
  stripHtmlToPlainText,
} from "../../src/server/ecommerce/three-way-catalog-truth";
import {
  deriveCleanFamilyTitle,
  parseConfigFromRawTitle,
} from "../../src/server/ecommerce/title-clean";
import {
  deriveFreightFromBuildDims,
  inferGeometryShape,
  inferProductArchetype,
  netSideFromCratedIn,
  netWeightFromDerivedFreightLb,
  parseFgcTextDim,
  parseWeightLb,
  wooDimsLookCrated,
  type ProductArchetype,
} from "../../src/server/ecommerce/build-dims";
import { isMiaPhase1LaunchListing } from "../../src/server/ecommerce/launch-phase";
import { generateFinishedGoodSku } from "../../src/lib/sku-engine";

const APPLY = process.argv.includes("--apply");
const REHEARSE = process.argv.includes("--rehearse");
const PROBE = !process.argv.includes("--no-probe");
const DEMOTE_ROSTER = process.argv.includes("--demote-roster");
const SCRIPT_TAG = "hydrate-full-catalog-ssot-v180";
const LIVE_ORIGIN = "https://www.ccpatio.com";
const LIVE_UPLOADS_PREFIX = `${LIVE_ORIGIN}/wp-content/uploads/`;
const DIM_WEIGHT_DIVISOR = 139;

type Db = postgres.Sql;
type Json = Record<string, unknown>;

// ── Generic helpers ───────────────────────────────────────────────────────────

function num(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function fmtIn(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(1)));
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function asStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((x) => String(x ?? "").trim()).filter(Boolean);
}

function same(a: unknown, b: unknown): boolean {
  const norm = (v: unknown) => (v === undefined || v === "" ? null : v);
  const na = norm(a);
  const nb = norm(b);
  if (typeof na === "string" && typeof nb === "string") return na === nb;
  if (num(na) != null && num(nb) != null && typeof na !== "object" && typeof nb !== "object") {
    return Math.abs((num(na) as number) - (num(nb) as number)) < 0.005;
  }
  return JSON.stringify(na) === JSON.stringify(nb);
}

function isBlank(v: unknown): boolean {
  if (v == null) return true;
  if (Array.isArray(v)) return v.length === 0;
  return String(v).trim() === "";
}

function upper(s: string | null | undefined): string {
  return String(s ?? "").trim().toUpperCase();
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function getJson<T>(
  url: string,
  headers: Record<string, string> = {},
  attempts = 3,
): Promise<{ body: T; headers: Headers }> {
  let lastErr: unknown = null;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 160)}`);
      return { body: (await res.json()) as T, headers: res.headers };
    } catch (e) {
      lastErr = e;
      await sleep(750 * (i + 1));
    }
  }
  throw new Error(`GET ${url} failed after ${attempts} attempts: ${String(lastErr)}`);
}

async function getText(url: string, attempts = 3): Promise<string> {
  let lastErr: unknown = null;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (e) {
      lastErr = e;
      await sleep(750 * (i + 1));
    }
  }
  throw new Error(`GET ${url} failed after ${attempts} attempts: ${String(lastErr)}`);
}

async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const idx = next++;
      out[idx] = await fn(items[idx]!);
    }
  });
  await Promise.all(workers);
  return out;
}

// ── Copy / media helpers ──────────────────────────────────────────────────────

function dropSentences(text: string, re: RegExp): string {
  const parts = text.match(/[^.!?]+(?:[.!?]+|$)/g) ?? [text];
  return parts
    .filter((s) => !re.test(s))
    .join("")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/** Ingest scrub for Woo/live copy: aluminum-only, no staging hosts, no bare 10-year structural claims. */
function scrubIngestCopy(raw: string | null | undefined): string {
  let text = stripHtmlToPlainText(raw ?? "");
  text = text
    .replace(/\S*@ccpatiodev2\.primeview\.com\S*/gi, "")
    .replace(/https?:\/\/ccpatiodev2\.primeview\.com/gi, LIVE_ORIGIN)
    .replace(/\bsteel\s*\|\s*aluminum\b/gi, "aluminum")
    .replace(/\baluminum\s*\|\s*steel\b/gi, "aluminum");
  text = dropSentences(text, /\b10[- ]?(?:yr|year)\b[^.!?]*\b(?:warrant|structur|frame)/i);
  text = dropSentences(text, /\b(?:warrant|structur)[^.!?]*\b10[- ]?(?:yr|year)\b/i);
  return scrubPolicyCopy(text).cleaned.replace(/[ \t]{2,}/g, " ").trim();
}

function stripTwentyFiveYearClaims(text: string): string {
  let out = dropSentences(text, /\b25[- ]?year\b[^.!?]*warrant/i);
  out = dropSentences(out, /warrant[^.!?]*\b25[- ]?year\b/i);
  return out;
}

const MEDIA_PLACEHOLDER_RE = /placeholder|product-thumb/i;

/** Host-normalize; only www.ccpatio.com uploads survive (never staging, never placeholders). */
function cleanLiveImage(url: string | null | undefined): string | null {
  const normalized = normalizeLiveMediaHost(url);
  if (!normalized) return null;
  if (MEDIA_PLACEHOLDER_RE.test(normalized)) return null;
  if (isStagingMediaUrl(normalized)) return null;
  if (!normalized.startsWith(LIVE_UPLOADS_PREFIX)) return null;
  return normalized;
}

function mediaBasenameKey(url: string | null | undefined): string | null {
  const key = mediaUrlPathKey(url);
  if (!key) return null;
  const base = key.split("/").pop() ?? "";
  return base
    .replace(/-scaled(?=\.[a-z0-9]+$)/, "")
    .replace(/-e\d{9,}(?=\.[a-z0-9]+$)/, "")
    .replace(/-\d{2,4}x\d{2,4}(?=\.[a-z0-9]+$)/, "");
}

/** dedupeGalleryImageUrls + exclude the hero even when it was re-uploaded under another month. */
function cleanGallery(urls: string[], hero: string | null): string[] {
  const heroBase = mediaBasenameKey(hero);
  return dedupeGalleryImageUrls(urls, { excludeHeroUrl: hero }).filter(
    (u) => !heroBase || mediaBasenameKey(u) !== heroBase,
  );
}

function parsePrice(v: unknown): number | null {
  return num(v);
}

// ── Lock vocabulary ───────────────────────────────────────────────────────────

const LOCK_ALIASES: Record<string, string[]> = {
  storefront_display_title: ["storefront_display_title", "title", "display_title"],
  marketing_description: ["marketing_description", "description"],
  construction_details: ["construction_details", "materials_care"],
  gallery_image_urls: ["gallery_image_urls", "gallery", "images", "gallery_images"],
  image_url: ["image_url", "image", "hero", "hero_image_url"],
  launch_phase: ["launch_phase"],
  model_3d_glb_url: ["model_3d_glb_url", "glb", "model_3d"],
  model_3d_usdz_url: ["model_3d_usdz_url", "usdz", "model_3d"],
  model_3d_poster_url: ["model_3d_poster_url", "model_3d"],
  aluminum_msrp: ["aluminum_msrp", "msrp", "price"],
  steel_msrp: ["steel_msrp", "msrp", "price"],
  collection_label: ["collection_label"],
};

function lockList(raw: unknown): string[] {
  return asStringArray(raw).map((s) => s.toLowerCase());
}

function isLocked(locks: string[], field: string): boolean {
  return (LOCK_ALIASES[field] ?? [field]).some((k) => locks.includes(k));
}

// ── Hub snapshot ──────────────────────────────────────────────────────────────

type ListingRow = {
  id: string;
  version: number;
  global_sku: string;
  product_name: string;
  storefront_display_title: string | null;
  launch_phase: string;
  woo_sku: string | null;
  slug: string | null;
  collection_label: string;
  drawing_section: string;
  marketing_description: string | null;
  construction_details: string | null;
  gallery_image_urls: unknown;
  model_3d_glb_url: string | null;
  model_3d_usdz_url: string | null;
  model_3d_poster_url: string | null;
  product_video_url: string | null;
  aluminum_msrp: string | null;
  steel_msrp: string | null;
  product_url: string | null;
  operator_locked_fields: unknown;
};

type CatalogRow = {
  global_sku: string;
  msrp: string | null;
  length: string | null;
  depth: string | null;
  height: string | null;
  weight: string | null;
  description: string | null;
  image_url: string | null;
  overall_width_in: string | null;
  overall_depth_in: string | null;
  overall_height_in: string | null;
  net_weight_lbs: string | null;
  diameter_in: string | null;
  assembly_required: boolean;
  fgc_locked: unknown;
  has_ship: boolean;
};

type MappingRow = {
  global_sku: string;
  original_name: string;
  category: string;
  product_origin: string | null;
  attributes: Json | null;
  woo_product_id: string | null;
};

type HubSnapshot = {
  listings: ListingRow[];
  listingsBySku: Map<string, ListingRow[]>;
  catalog: Map<string, CatalogRow>;
  mappings: Map<string, MappingRow>;
  aliases: Map<string, string>;
  allProductNames: Set<string>;
  maxSheetOrder: number;
  counts: Json;
};

async function loadHub(db: Db): Promise<HubSnapshot> {
  const listings = (await db`
    SELECT id, version, global_sku, product_name, storefront_display_title, launch_phase,
           woo_sku, slug, collection_label, drawing_section, marketing_description,
           construction_details, gallery_image_urls, model_3d_glb_url, model_3d_usdz_url,
           model_3d_poster_url, product_video_url, aluminum_msrp::text AS aluminum_msrp,
           steel_msrp::text AS steel_msrp, product_url, operator_locked_fields
    FROM ecommerce_listings
    WHERE archived_at IS NULL
    ORDER BY sheet_order, global_sku
  `) as unknown as ListingRow[];
  const catalogRows = (await db`
    SELECT c.global_sku, c.msrp, c.length, c.depth, c.height, c.weight, c.description, c.image_url,
           c.overall_width_in::text AS overall_width_in, c.overall_depth_in::text AS overall_depth_in,
           c.overall_height_in::text AS overall_height_in, c.net_weight_lbs::text AS net_weight_lbs,
           c.diameter_in::text AS diameter_in, c.assembly_required,
           COALESCE(c.operator_locked_fields, '[]'::jsonb) AS fgc_locked,
           EXISTS (SELECT 1 FROM catalog_ship_profiles s WHERE s.global_sku = c.global_sku) AS has_ship
    FROM finished_goods_catalog c
  `) as unknown as CatalogRow[];
  const mappingRows = (await db`
    SELECT global_sku, original_name, category, product_origin::text AS product_origin,
           attributes, woo_product_id
    FROM sku_mappings
    WHERE global_sku LIKE 'FIN-%' OR global_sku LIKE '3P-%'
  `) as unknown as MappingRow[];
  const aliasRows = (await db`SELECT alias_sku, canonical_sku FROM sku_aliases`) as unknown as Array<{
    alias_sku: string;
    canonical_sku: string;
  }>;
  const nameRows = (await db`SELECT lower(product_name) AS n FROM ecommerce_listings`) as unknown as Array<{
    n: string;
  }>;
  const [mx] = (await db`SELECT COALESCE(MAX(sheet_order), 0)::int AS mx FROM ecommerce_listings`) as unknown as Array<{
    mx: number;
  }>;
  const [counts] = (await db`
    SELECT
      (SELECT COUNT(*)::int FROM ecommerce_listings WHERE archived_at IS NULL) AS listings_active,
      (SELECT COUNT(*)::int FROM ecommerce_listings WHERE archived_at IS NULL AND launch_phase = 'phase_1') AS phase_1,
      (SELECT COUNT(*)::int FROM ecommerce_listings WHERE archived_at IS NULL AND launch_phase <> 'phase_1') AS later,
      (SELECT COUNT(*)::int FROM finished_goods_catalog WHERE global_sku LIKE 'FIN-%') AS fgc_fin,
      (SELECT COUNT(*)::int FROM finished_goods_catalog WHERE global_sku LIKE 'FIN-DAI-%') AS fgc_dai,
      (SELECT COUNT(*)::int FROM ecommerce_listings WHERE archived_at IS NULL AND global_sku LIKE 'FIN-DAI-%') AS list_dai,
      (SELECT COUNT(*)::int FROM catalog_ship_profiles) AS ship_rows,
      (SELECT COUNT(*)::int FROM sku_mappings WHERE (attributes->>'mia_phase1_approved') = 'true') AS mia_approved
  `) as unknown as Json[];

  const listingsBySku = new Map<string, ListingRow[]>();
  for (const l of listings) {
    const key = upper(l.global_sku);
    listingsBySku.set(key, [...(listingsBySku.get(key) ?? []), l]);
  }
  return {
    listings,
    listingsBySku,
    catalog: new Map(catalogRows.map((r) => [upper(r.global_sku), r])),
    mappings: new Map(mappingRows.map((r) => [upper(r.global_sku), r])),
    aliases: new Map(aliasRows.map((r) => [upper(r.alias_sku), upper(r.canonical_sku)])),
    allProductNames: new Set(nameRows.map((r) => r.n)),
    maxSheetOrder: mx?.mx ?? 0,
    counts: counts ?? {},
  };
}

// ── Woo / live discovery ──────────────────────────────────────────────────────

type WooNode = {
  source: "staging" | "live";
  id: number;
  parentId: number | null;
  type: string;
  status: string;
  sku: string;
  slug: string;
  name: string;
  permalink: string | null;
  descriptionHtml: string;
  shortDescriptionHtml: string;
  images: string[];
  glbUrls: string[];
  usdzUrls: string[];
  w3dModelUrl: string | null;
  materialsCare: string | null;
  weight: number | null;
  dims: { l: number | null; w: number | null; h: number | null };
  regularPrice: string | null;
  categories: string[];
};

type Discovery = {
  stagingProducts: WooNode[];
  stagingVariations: WooNode[];
  liveProducts: WooNode[];
  liveVariations: WooNode[];
  sitemapSlugs: string[];
  verifiedMedia: Map<string, boolean>;
};

type RawWooMeta = { key?: string; value?: unknown };
type RawWoo = {
  id: number;
  parent_id?: number;
  parent?: number;
  type?: string;
  status?: string;
  sku?: string;
  slug?: string;
  name?: string;
  permalink?: string;
  description?: string;
  short_description?: string;
  images?: Array<{ src?: string }>;
  image?: { src?: string } | null;
  meta_data?: RawWooMeta[];
  weight?: string;
  dimensions?: { length?: string; width?: string; height?: string };
  regular_price?: string;
  prices?: { regular_price?: string; currency_minor_unit?: number };
  categories?: Array<{ slug?: string }>;
  variations?: unknown[];
};

function metaString(meta: RawWooMeta[] | undefined, key: string): string | null {
  const hit = (meta ?? []).find((m) => m.key === key);
  return typeof hit?.value === "string" && hit.value.trim() ? hit.value.trim() : null;
}

function toWooNode(raw: RawWoo, source: "staging" | "live", parentId: number | null): WooNode {
  const meta = raw.meta_data;
  const glb = [metaString(meta, "_ccpatio_glb_url"), metaString(meta, "acf_3d_model_glb_url")];
  const usdz = [metaString(meta, "_ccpatio_usdz_url"), metaString(meta, "acf_3d_model_usdz_url")];
  const images = [
    ...(raw.images ?? []).map((i) => i?.src ?? ""),
    ...(raw.image?.src ? [raw.image.src] : []),
  ].filter(Boolean);
  let regularPrice: string | null = raw.regular_price?.trim() || null;
  if (!regularPrice && raw.prices?.regular_price) {
    const minor = raw.prices.currency_minor_unit ?? 2;
    const n = Number(raw.prices.regular_price) / 10 ** minor;
    regularPrice = Number.isFinite(n) && n > 0 ? n.toFixed(2) : null;
  }
  return {
    source,
    id: raw.id,
    parentId: parentId ?? (raw.parent_id || raw.parent || null),
    type: raw.type ?? "simple",
    status: raw.status ?? (source === "live" ? "publish" : "unknown"),
    sku: (raw.sku ?? "").trim(),
    slug: raw.slug ?? "",
    name: decodeHtmlEntities(raw.name ?? ""),
    permalink: raw.permalink ?? null,
    descriptionHtml: raw.description ?? "",
    shortDescriptionHtml: raw.short_description ?? "",
    images,
    glbUrls: glb.filter((u): u is string => Boolean(u) && /\.glb(?:$|\?)/i.test(u as string)),
    usdzUrls: usdz.filter((u): u is string => Boolean(u) && /\.usdz(?:$|\?)/i.test(u as string)),
    w3dModelUrl: metaString(meta, "_w3d_model_url"),
    materialsCare: metaString(meta, "_ccpatio_materials_care"),
    weight: num(raw.weight),
    dims: {
      l: num(raw.dimensions?.length),
      w: num(raw.dimensions?.width),
      h: num(raw.dimensions?.height),
    },
    regularPrice,
    categories: (raw.categories ?? []).map((c) => c.slug ?? "").filter(Boolean),
  };
}

async function discover(): Promise<Discovery> {
  const base = process.env.WOOCOMMERCE_URL?.trim().replace(/\/$/, "");
  const key = process.env.WOOCOMMERCE_CONSUMER_KEY?.trim();
  const secret = process.env.WOOCOMMERCE_CONSUMER_SECRET?.trim();
  if (!base || !key || !secret) {
    throw new Error("Missing WOOCOMMERCE_URL / WOOCOMMERCE_CONSUMER_KEY / WOOCOMMERCE_CONSUMER_SECRET");
  }
  const auth = { Authorization: `Basic ${Buffer.from(`${key}:${secret}`).toString("base64")}` };

  const stagingRaw: RawWoo[] = [];
  for (let page = 1; ; page++) {
    const { body, headers } = await getJson<RawWoo[]>(
      `${base}/wp-json/wc/v3/products?per_page=100&page=${page}&status=any&orderby=id&order=asc`,
      auth,
    );
    stagingRaw.push(...body);
    const totalPages = Number(headers.get("x-wp-totalpages") ?? "1");
    if (page >= totalPages || body.length === 0) break;
  }
  const stagingProducts = stagingRaw.map((p) => toWooNode(p, "staging", null));

  const variableIds = stagingRaw
    .filter((p) => p.type === "variable" && Array.isArray(p.variations) && p.variations.length > 0)
    .map((p) => p.id);
  const variationBatches = await mapPool(variableIds, 6, async (pid) => {
    const out: WooNode[] = [];
    for (let page = 1; ; page++) {
      const { body, headers } = await getJson<RawWoo[]>(
        `${base}/wp-json/wc/v3/products/${pid}/variations?per_page=100&page=${page}`,
        auth,
      );
      out.push(...body.map((v) => toWooNode({ ...v, type: "variation" }, "staging", pid)));
      const totalPages = Number(headers.get("x-wp-totalpages") ?? "1");
      if (page >= totalPages || body.length === 0) break;
    }
    return out;
  });
  const stagingVariations = variationBatches.flat();

  const liveProducts: WooNode[] = [];
  for (let page = 1; ; page++) {
    const { body, headers } = await getJson<RawWoo[]>(
      `${LIVE_ORIGIN}/wp-json/wc/store/v1/products?per_page=100&page=${page}`,
    );
    liveProducts.push(...body.map((p) => toWooNode(p, "live", null)));
    const totalPages = Number(headers.get("x-wp-totalpages") ?? "1");
    if (page >= totalPages || body.length === 0) break;
  }
  const liveVariations: WooNode[] = [];
  for (let page = 1; ; page++) {
    const { body, headers } = await getJson<RawWoo[]>(
      `${LIVE_ORIGIN}/wp-json/wc/store/v1/products?type=variation&per_page=100&page=${page}`,
    );
    liveVariations.push(...body.map((p) => toWooNode(p, "live", p.parent ?? null)));
    const totalPages = Number(headers.get("x-wp-totalpages") ?? "1");
    if (page >= totalPages || body.length === 0) break;
  }

  const index = await getText(`${LIVE_ORIGIN}/sitemap_index.xml`);
  const productSitemaps = [...index.matchAll(/<loc>([^<]*product-sitemap\d*\.xml)<\/loc>/g)].map((m) => m[1]!);
  const sitemapSlugs = new Set<string>();
  for (const sm of productSitemaps.length ? productSitemaps : [`${LIVE_ORIGIN}/product-sitemap.xml`]) {
    const xml = await getText(sm);
    for (const m of xml.matchAll(/<loc>[^<]*\/product\/([^/<]+)\/?<\/loc>/g)) sitemapSlugs.add(m[1]!);
  }

  // Verify staging-derived media actually exists on www before it can be written.
  const toProbe = new Set<string>();
  for (const n of [...stagingProducts, ...stagingVariations]) {
    for (const src of n.images) {
      const live = cleanLiveImage(src);
      if (live) toProbe.add(live);
    }
    for (const u of [...n.glbUrls, ...n.usdzUrls]) {
      const norm = normalizeLiveMediaHost(u);
      if (norm) toProbe.add(norm);
    }
  }
  const verifiedMedia = new Map<string, boolean>();
  if (PROBE) {
    const urls = [...toProbe];
    const results = await mapPool(urls, 8, async (u) => {
      for (let i = 0; i < 2; i++) {
        try {
          const res = await fetch(u, { method: "HEAD", signal: AbortSignal.timeout(20_000) });
          if (res.ok) return true;
          if (res.status === 404 || res.status === 410) return false;
        } catch {
          await sleep(500);
        }
      }
      return false;
    });
    urls.forEach((u, i) => verifiedMedia.set(u, results[i]!));
  }

  return {
    stagingProducts,
    stagingVariations,
    liveProducts,
    liveVariations,
    sitemapSlugs: [...sitemapSlugs],
    verifiedMedia,
  };
}

function isVerified(d: Discovery, url: string): boolean {
  if (!PROBE) return true;
  return d.verifiedMedia.get(url) === true;
}

// ── SKU ↔ Woo index ───────────────────────────────────────────────────────────

function canonicalWooSku(raw: string | null | undefined): string {
  return upper(raw).replace(/-PARENT(?:-\d+)?$/, "");
}

type WooRef = {
  staging?: WooNode;
  stagingParent?: WooNode;
  live?: WooNode;
  liveParent?: WooNode;
  via: string[];
  /** True only for a purchasable Woo SKU (simple product or variation) — never a variable parent or legacy binding. */
  createEligible?: boolean;
  /** Woo product title when the binding is a simple product (curated storefront name). */
  simpleName?: string;
};

type WooIndex = {
  bySku: Map<string, WooRef>;
  skusByProductId: Map<number, Set<string>>;
  stagingById: Map<number, WooNode>;
  liveById: Map<number, WooNode>;
  /** normName(product title) → published product (live preferred), media fallback for unbound SKUs. */
  byName: Map<string, WooRef>;
  unmappedVariationSkus: Array<{ productId: number; sku: string }>;
};

function resolveSku(hub: HubSnapshot, raw: string, extraKnown?: Set<string>): string | null {
  const s = canonicalWooSku(raw);
  if (!s) return null;
  if (hub.catalog.has(s) || hub.mappings.has(s) || extraKnown?.has(s)) return s;
  const alias = hub.aliases.get(s);
  if (alias && (hub.catalog.has(alias) || hub.mappings.has(alias))) return alias;
  return null;
}

function buildWooIndex(hub: HubSnapshot, d: Discovery): WooIndex {
  const stagingById = new Map(d.stagingProducts.map((p) => [p.id, p]));
  const liveById = new Map(d.liveProducts.map((p) => [p.id, p]));
  const liveVarById = new Map(d.liveVariations.map((v) => [v.id, v]));
  const bySku = new Map<string, WooRef>();
  const skusByProductId = new Map<number, Set<string>>();
  const unmappedVariationSkus: Array<{ productId: number; sku: string }> = [];

  const bind = (sku: string, productId: number, patch: Partial<WooRef>, via: string) => {
    const ref = bySku.get(sku) ?? { via: [] };
    for (const [k, v] of Object.entries(patch)) {
      const key = k as keyof WooRef;
      if (v && !ref[key]) (ref as Record<string, unknown>)[key] = v;
    }
    if (!ref.via.includes(via)) ref.via.push(via);
    bySku.set(sku, ref);
    skusByProductId.set(productId, new Set([...(skusByProductId.get(productId) ?? []), sku]));
  };

  const stagingVarCount = new Map<number, number>();
  for (const v of d.stagingVariations) {
    if (v.parentId != null) stagingVarCount.set(v.parentId, (stagingVarCount.get(v.parentId) ?? 0) + 1);
  }
  const isSimpleLike = (p: WooNode) => p.type !== "variable" || (stagingVarCount.get(p.id) ?? 0) === 0;

  for (const p of d.stagingProducts) {
    const sku = resolveSku(hub, p.sku);
    if (!sku) continue;
    const simple = isSimpleLike(p);
    bind(
      sku,
      p.id,
      { staging: p, live: liveById.get(p.id), createEligible: simple && p.status === "publish", simpleName: simple ? p.name : undefined },
      "staging_sku",
    );
  }
  for (const v of d.stagingVariations) {
    const parent = v.parentId != null ? stagingById.get(v.parentId) : undefined;
    if (!parent) continue;
    if (!v.sku || canonicalWooSku(v.sku) === canonicalWooSku(parent.sku)) continue;
    const sku = resolveSku(hub, v.sku);
    if (!sku) {
      unmappedVariationSkus.push({ productId: parent.id, sku: v.sku });
      continue;
    }
    bind(
      sku,
      parent.id,
      {
        staging: v,
        stagingParent: parent,
        live: liveVarById.get(v.id),
        liveParent: liveById.get(parent.id),
        createEligible: parent.status === "publish",
      },
      "staging_variation_sku",
    );
  }
  for (const p of d.liveProducts) {
    const sku = resolveSku(hub, p.sku);
    if (!sku) continue;
    const simple = p.type !== "variable";
    bind(sku, p.id, { live: p, staging: stagingById.get(p.id), createEligible: simple, simpleName: simple ? p.name : undefined }, "live_sku");
  }
  for (const v of d.liveVariations) {
    const parent = v.parentId != null ? liveById.get(v.parentId) : undefined;
    if (!parent) continue;
    if (!v.sku || canonicalWooSku(v.sku) === canonicalWooSku(parent.sku)) continue;
    const sku = resolveSku(hub, v.sku);
    if (sku) bind(sku, parent.id, { live: v, liveParent: parent, createEligible: true }, "live_variation_sku");
  }
  for (const m of hub.mappings.values()) {
    const wid = Number(m.woo_product_id);
    if (!Number.isFinite(wid) || wid <= 0) continue;
    const staging = stagingById.get(wid);
    const live = liveById.get(wid);
    if (!staging && !live) continue;
    bind(upper(m.global_sku), wid, { staging, live }, "sku_mappings.woo_product_id");
  }
  const byName = new Map<string, WooRef>();
  for (const p of d.liveProducts) {
    const k = normName(p.name);
    if (k && !byName.has(k)) byName.set(k, { live: p, staging: stagingById.get(p.id), via: ["name"] });
  }
  for (const p of d.stagingProducts) {
    const k = normName(p.name);
    if (k && p.status === "publish" && !byName.has(k)) byName.set(k, { staging: p, via: ["name"] });
  }
  return { bySku, skusByProductId, stagingById, liveById, byName, unmappedVariationSkus };
}

type HarvestedMedia = {
  hero: string | null;
  gallery: string[];
  source: "live" | "staging_verified" | "none";
  glb: string | null;
  usdz: string | null;
  permalink: string | null;
  urlSource: "row" | "sibling" | null;
  descriptionHtml: string;
  materialsCare: string | null;
};

function harvestMedia(d: Discovery, ref: WooRef | undefined, sku: string, skuCountForProduct: number): HarvestedMedia {
  const empty: HarvestedMedia = {
    hero: null,
    gallery: [],
    source: "none",
    glb: null,
    usdz: null,
    permalink: null,
    urlSource: null,
    descriptionHtml: "",
    materialsCare: null,
  };
  if (!ref) return empty;
  const liveImgs = [...(ref.live?.images ?? []), ...(ref.liveParent?.images ?? [])]
    .map(cleanLiveImage)
    .filter((u): u is string => Boolean(u));
  const stagingImgs = [...(ref.staging?.images ?? []), ...(ref.stagingParent?.images ?? [])]
    .map(cleanLiveImage)
    .filter((u): u is string => Boolean(u) && isVerified(d, u as string));
  const imgs = dedupeGalleryImageUrls(liveImgs.length ? liveImgs : stagingImgs);

  const skuLower = sku.toLowerCase();
  const pick3d = (urls: string[]): string | null => {
    for (const raw of urls) {
      const u = normalizeLiveMediaHost(raw);
      if (!u || isStagingMediaUrl(u)) continue;
      if (PROBE && d.verifiedMedia.get(u) !== true) continue;
      const file = (u.split("/").pop() ?? "").toLowerCase();
      if (file.includes(skuLower) || skuCountForProduct === 1) return u;
    }
    return null;
  };
  const glbPool = [...(ref.staging?.glbUrls ?? []), ...(ref.stagingParent?.glbUrls ?? [])];
  const usdzPool = [...(ref.staging?.usdzUrls ?? []), ...(ref.stagingParent?.usdzUrls ?? [])];

  const livePage = ref.liveParent ?? ref.live;
  const permalink = livePage?.permalink ? normalizeLiveMediaHost(livePage.permalink.split("?")[0]) : null;
  const isRow = Boolean(ref.live && !ref.liveParent && ref.live.type !== "variation");
  const descriptionHtml =
    ref.liveParent?.descriptionHtml ||
    ref.live?.descriptionHtml ||
    ref.stagingParent?.descriptionHtml ||
    ref.staging?.descriptionHtml ||
    "";
  return {
    hero: imgs[0] ?? null,
    gallery: imgs,
    source: imgs.length ? (liveImgs.length ? "live" : "staging_verified") : "none",
    glb: pick3d(glbPool),
    usdz: pick3d(usdzPool),
    permalink: permalink && permalink.startsWith(LIVE_ORIGIN) ? permalink : null,
    urlSource: permalink ? (isRow ? "row" : "sibling") : null,
    descriptionHtml,
    materialsCare: ref.stagingParent?.materialsCare ?? ref.staging?.materialsCare ?? null,
  };
}

// ── Catalog-derived dims / titles ─────────────────────────────────────────────

type Dims = { w: number | null; d: number | null; h: number | null; dia: number | null; net: number | null };

function skuDims(sku: string): { w: number | null; d: number | null } {
  const m = upper(sku).match(/-(\d{2,3}(?:\.\d+)?)X(\d{2,3}(?:\.\d+)?)(?:-|$)/);
  return m ? { w: Number(m[1]), d: Number(m[2]) } : { w: null, d: null };
}

function catalogDims(sku: string, cat: CatalogRow | undefined): Dims {
  const fromSku = skuDims(sku);
  return {
    w: num(cat?.overall_width_in) ?? parseFgcTextDim(cat?.length) ?? fromSku.w,
    d: num(cat?.overall_depth_in) ?? parseFgcTextDim(cat?.depth) ?? fromSku.d,
    h: num(cat?.overall_height_in) ?? parseFgcTextDim(cat?.height),
    dia: num(cat?.diameter_in),
    net: num(cat?.net_weight_lbs) ?? parseWeightLb(cat?.weight),
  };
}

const CATEGORY_LABELS: Record<string, string> = {
  "COF-TAB": "Coffee Table",
  "DIN-TAB": "Dining Table",
  "BAR-TAB": "Bar Table",
  "CNT-TAB": "Counter Table",
  "FIR-TAB": "Fire Pit Table",
  "SID-TAB": "Side Table",
  "RND-TAB": "Round Table",
  TAB: "Table",
  SOF: "Sofa",
  OTT: "Ottoman",
  CHA: "Chair",
  BST: "Barstool",
  BCH: "Bench",
  UMB: "Umbrella",
};

function synthesizedName(sku: string): string {
  const parts = upper(sku).split("-");
  const code = parts[1] ?? "";
  const cat = parts.slice(2).filter((p) => /^[A-Z]{3}$/.test(p)).join("-");
  const collection = COLLECTION_BY_CODE[code] ?? "";
  const label = CATEGORY_LABELS[cat] ?? CATEGORY_LABELS[cat.split("-").pop() ?? ""] ?? "";
  if (!collection || !label) return sku;
  return `${collection}${code === "DAI" ? " Base" : ""} ${label}`;
}

/** Workbook names → parseable titles: inch marks on bare `42 X 120`, parenthesized height tiers, facing labels. */
function normalizeRawName(raw: string, sku: string): string {
  const trimmed = raw.replace(/\s*\[FIN-[^\]]*\]\s*/gi, " ").trim();
  if (!trimmed || looksLikeRawSku(trimmed) || upper(trimmed) === upper(sku)) return synthesizedName(sku);
  return trimmed
    .replace(/\b(\d{2,3}(?:\.\d+)?)\s*[xX]\s*(\d{2,3}(?:\.\d+)?)\b(?!\s*["'])/g, '$1" x $2"')
    .replace(/(?<!\(\s*)\b(DINING|COUNTER|BAR)\s+HEIGHT\b(?!\s*\))/gi, "($1 HEIGHT)")
    .replace(/\(\s*(LEFT|RIGHT)\s+FACING\s*\)/gi, "($1-side Facing)");
}

function rawNameFor(hub: HubSnapshot, sku: string): string {
  const m = hub.mappings.get(sku);
  const c = hub.catalog.get(sku);
  return normalizeRawName((m?.original_name || c?.description || sku).trim(), sku);
}

type TitleParts = {
  family: string;
  tier: string | null;
  size: string | null;
  sizeKey: string;
  facing: string | null;
};

function titleParts(hub: HubSnapshot, sku: string, familyOverride?: string): TitleParts {
  const parsed = parseConfigFromRawTitle(rawNameFor(hub, sku));
  const dims = catalogDims(sku, hub.catalog.get(sku));
  const family = (familyOverride || parsed.familyTitle || sku)
    .replace(/\b\d{2,3}(?:\.\d+)?\b(?!\s*["'])/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
  const tier =
    parsed.heightTierLabel && !family.toLowerCase().includes(parsed.heightTierLabel.toLowerCase())
      ? parsed.heightTierLabel
      : null;
  const parsedDia = num(String(parsed.diameterLabel ?? "").replace(/[^0-9.]/g, ""));
  const round = /\bround\b/i.test(family);
  let size: string | null = null;
  let sizeKey = "";
  const dia = dims.dia ?? parsedDia ?? (round ? dims.w : null);
  if (dia && (round || parsed.diameterLabel || !dims.d)) {
    size = `${fmtIn(dia)}" Diameter`;
    sizeKey = `d${fmtIn(dia)}`;
  } else if (dims.w && dims.d) {
    size = `${fmtIn(dims.w)}" × ${fmtIn(dims.d)}"`;
    sizeKey = [dims.w, dims.d].sort((a, b) => a - b).map(fmtIn).join("x");
  } else if (dims.w) {
    size = `${fmtIn(dims.w)}"`;
    sizeKey = fmtIn(dims.w);
  }
  return { family, tier, size, sizeKey, facing: parsed.facingLabel };
}

/** `Family (Height Tier) W" × D"` from FGC dims — never `X`. */
function buildSizeTitle(hub: HubSnapshot, sku: string, familyOverride?: string): string {
  const p = titleParts(hub, sku, familyOverride);
  return [p.family, p.tier ? `(${p.tier})` : null, p.size, p.facing ? `(${p.facing})` : null]
    .filter(Boolean)
    .join(" ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** Same physical product key: family + height tier + orientation-free size + facing. */
function twinKey(hub: HubSnapshot, sku: string): string {
  const p = titleParts(hub, sku);
  return [p.family.toLowerCase(), (p.tier ?? "").toLowerCase(), p.sizeKey, (p.facing ?? "").toLowerCase()].join("|");
}

function isDaisySku(hub: HubSnapshot, sku: string): boolean {
  const m = hub.mappings.get(sku);
  return sku.startsWith("FIN-DAI-") || m?.category === "Daisy" || /^DAISY\b/i.test(m?.original_name ?? "");
}

function eqIn(a: number | null, b: number | null): boolean {
  return a != null && b != null && Math.abs(a - b) < 0.5;
}

/** Detect a size token in a storefront title that conflicts with FGC overall dims. */
function detectTitleDimConflict(title: string, dims: Dims): { token: string; fixed: string } | null {
  const { w, d, h, dia } = dims;
  if (w == null && d == null && dia == null) return null;
  const pairRe = /(\d{2,3}(?:\.\d+)?)\s*"?\s*[xX×]\s*(\d{2,3}(?:\.\d+)?)\s*"?/;
  const pair = pairRe.exec(title);
  if (pair) {
    const a = Number(pair[1]);
    const b = Number(pair[2]);
    const ok =
      (eqIn(a, w) && eqIn(b, d)) ||
      (eqIn(a, d) && eqIn(b, w)) ||
      (dia != null && eqIn(a, dia) && eqIn(b, dia));
    if (ok || w == null || d == null) return null;
    const fixed = title.replace(pairRe, `${fmtIn(w)}" × ${fmtIn(d)}"`).replace(/\s{2,}/g, " ").trim();
    return fixed === title ? null : { token: pair[0], fixed };
  }
  const singleRe = /\b(\d{2,3}(?:\.\d+)?)\s*"(?!\s*(?:Risers?|SH|BH|AH|Seat|Back|Arm)\b)/gi;
  let m: RegExpExecArray | null;
  while ((m = singleRe.exec(title)) !== null) {
    const v = Number(m[1]);
    if (v < 14) continue;
    if ([w, d, h, dia].some((x) => eqIn(v, x))) continue;
    const target = dia ?? w;
    if (target == null) return null;
    const fixed = (title.slice(0, m.index) + `${fmtIn(target)}"` + title.slice(m.index + m[0].length))
      .replace(/\s{2,}/g, " ")
      .trim();
    return { token: m[0], fixed };
  }
  return null;
}

// ── Ship profile derivation ───────────────────────────────────────────────────

const ARCHETYPE_SHIP_DEFAULTS: Record<ProductArchetype, { w: number; d: number; h: number; net: number }> = {
  seating: { w: 34, d: 34, h: 31, net: 75 },
  sectional: { w: 84, d: 34, h: 31, net: 150 },
  daybed: { w: 84, d: 78, h: 27, net: 200 },
  lounger: { w: 30, d: 72, h: 14, net: 40 },
  table: { w: 42, d: 42, h: 30, net: 100 },
  fire_table: { w: 56, d: 42, h: 24, net: 150 },
  pool: { w: 30, d: 30, h: 12, net: 25 },
  heater_lamp: { w: 20, d: 20, h: 84, net: 45 },
  umbrella: { w: 12, d: 12, h: 100, net: 55 },
  pillow_accessory: { w: 18, d: 18, h: 6, net: 3 },
};

type ShipRow = {
  global_sku: string;
  length_in: number;
  width_in: number;
  height_in: number;
  weight_lb: number;
  dim_weight_lb: number;
  billable_weight_lb: number;
  ship_mode: "ltl" | "parcel";
  stackable: boolean;
  assembly_required: boolean;
  freight_auto_derived: boolean;
};

function deriveShip(
  hub: HubSnapshot,
  sku: string,
  archetype: ProductArchetype,
  woo?: WooNode,
): { row: ShipRow; basis: string } {
  const cat = hub.catalog.get(sku);
  const dims = catalogDims(sku, cat);
  const def = ARCHETYPE_SHIP_DEFAULTS[archetype];
  const basis: string[] = [];
  // Phase 0d: Woo `dimensions` were pushed from crated ship profiles (build + 4). Used as build
  // input they derive +8 freight, so a crate-shaped Woo size is rebased to net (− 4) first, and
  // its weight (net + carton tare) loses the tare.
  const wooCrated = Boolean(
    woo &&
      wooDimsLookCrated({
        globalSku: sku,
        lengthIn: woo.dims.l,
        widthIn: woo.dims.w,
        overallWidthIn: dims.w,
        overallDepthIn: dims.d,
      }),
  );
  const wooNet = (v: number | null | undefined) =>
    v == null ? null : wooCrated ? netSideFromCratedIn(v) : v;
  let w = dims.w ?? wooNet(woo?.dims.l);
  let d = dims.d ?? wooNet(woo?.dims.w);
  let h = dims.h ?? wooNet(woo?.dims.h);
  let net =
    dims.net ??
    (woo?.weight != null ? (wooCrated ? netWeightFromDerivedFreightLb(woo.weight) : woo.weight) : null);
  basis.push(
    dims.w != null || dims.d != null
      ? "fgc_dims"
      : woo?.dims.l
        ? wooCrated
          ? "woo_dims_crate_rebased_to_net"
          : "woo_dims"
        : "archetype_default_dims",
  );
  if (w == null && d == null && dims.dia == null) {
    w = def.w;
    d = def.d;
  }
  if (h == null) h = def.h;
  if (net == null) {
    if ((archetype === "table" || archetype === "fire_table") && (w ?? dims.dia) && (d ?? dims.dia)) {
      const area = (w ?? dims.dia ?? 0) * (d ?? dims.dia ?? 0);
      net = Math.round(Math.min(150, Math.max(80, 80 + (70 * (area - 900)) / (6720 - 900))));
      basis.push("table_size_weight_default");
    } else {
      net = def.net;
      basis.push("archetype_default_weight");
    }
  } else {
    basis.push(dims.net != null ? "fgc_weight" : "woo_weight");
  }
  const f = deriveFreightFromBuildDims({
    overallWidthIn: w,
    overallDepthIn: d,
    overallHeightIn: h,
    diameterIn: dims.dia,
    netWeightLbs: net,
  });
  const dimWeight = round2((f.lengthIn * f.widthIn * f.heightIn) / DIM_WEIGHT_DIVISOR);
  return {
    row: {
      global_sku: sku,
      length_in: f.lengthIn,
      width_in: f.widthIn,
      height_in: f.heightIn,
      weight_lb: f.weightLb,
      dim_weight_lb: dimWeight,
      billable_weight_lb: round2(Math.max(f.weightLb, dimWeight)),
      ship_mode: f.weightLb >= 50 ? "ltl" : "parcel",
      stackable: false,
      assembly_required: Boolean(cat?.assembly_required),
      freight_auto_derived: true,
    },
    basis: basis.join("+"),
  };
}

// ── Plan model ────────────────────────────────────────────────────────────────

type FieldChange = { before: unknown; after: unknown };

type ListingUpdate = {
  id: string;
  version: number;
  sku: string;
  changes: Record<string, FieldChange>;
  reasons: string[];
  lockOverrides: string[];
};

type ListingInsert = {
  section: string;
  reason: string;
  row: {
    global_sku: string;
    woo_sku: string | null;
    product_name: string;
    storefront_display_title: string;
    drawing_section: string;
    collection_label: string;
    sheet_order: number;
    launch_phase: string;
    marketing_description: string | null;
    construction_details: string | null;
    gallery_image_urls: string[];
    aluminum_msrp: number | null;
    steel_msrp: number | null;
    slug: string;
    product_archetype: string;
    geometry_shape: string;
    variation_kind: string;
    orientation_mode: string;
    model_3d_glb_url: string | null;
    model_3d_usdz_url: string | null;
    product_url: string | null;
    url_source: string;
  };
};

type MappingPatch = {
  sku: string;
  mergeAttributes: Json | null;
  wooProductId: string | null;
  reasons: string[];
};

type FgcPatch = { sku: string; field: "image_url"; before: string | null; after: string; reason: string };

type Mint = {
  sku: string;
  origin: "manufactured" | "third_party";
  wooProductId: number;
  name: string;
  collection: string;
  description: string;
  hero: string | null;
  slug: string;
};

type Note = { section: string; sku?: string; wooId?: number; message: string };

class Plan {
  listingUpdates = new Map<string, ListingUpdate>();
  listingInserts: ListingInsert[] = [];
  mappingPatches = new Map<string, MappingPatch>();
  fgcPatches = new Map<string, FgcPatch>();
  shipInserts = new Map<string, { row: ShipRow; basis: string }>();
  mints: Mint[] = [];
  lockedSkips: Array<{ sku: string; field: string; wanted: unknown; reason: string }> = [];
  notes: Note[] = [];
  /** Working (post-plan) state so later rules see earlier planned values. */
  working = new Map<string, ListingRow>();
  workingAttrs = new Map<string, Json>();
  workingHero = new Map<string, string | null>();
  takenSlugs = new Set<string>();
  takenWooSkus = new Set<string>();
  takenNames = new Set<string>();
  nextSheetOrder = 0;
  twinSkipped = new Map<string, string>();
  plannedTwinKeys = new Map<string, string>();
  rosterProtected: Array<{ sku: string; title: string | null }> = [];

  total(): number {
    let n = this.listingInserts.length + this.mints.length + this.fgcPatches.size + this.shipInserts.size;
    for (const u of this.listingUpdates.values()) n += Object.keys(u.changes).length;
    for (const p of this.mappingPatches.values()) n += (p.mergeAttributes ? 1 : 0) + (p.wooProductId ? 1 : 0);
    return n;
  }
}

function initPlan(hub: HubSnapshot): Plan {
  const plan = new Plan();
  for (const l of hub.listings) {
    plan.working.set(l.id, { ...l, gallery_image_urls: asStringArray(l.gallery_image_urls) });
    if (l.slug) plan.takenSlugs.add(l.slug.toLowerCase());
    if (l.woo_sku) plan.takenWooSkus.add(upper(l.woo_sku));
  }
  for (const m of hub.mappings.values()) plan.workingAttrs.set(upper(m.global_sku), { ...(m.attributes ?? {}) });
  for (const c of hub.catalog.values()) plan.workingHero.set(upper(c.global_sku), c.image_url);
  plan.takenNames = new Set(hub.allProductNames);
  plan.nextSheetOrder = hub.maxSheetOrder + 1;
  for (const sku of hub.listingsBySku.keys()) {
    const key = twinKey(hub, sku);
    if (!plan.plannedTwinKeys.has(key)) plan.plannedTwinKeys.set(key, sku);
  }
  return plan;
}

function setListingField(
  plan: Plan,
  listingId: string,
  field: keyof ListingRow,
  after: unknown,
  reason: string,
  opts: { allowLockOverride?: boolean } = {},
): boolean {
  const row = plan.working.get(listingId);
  if (!row) return false;
  const current = row[field];
  if (same(current, after)) return false;
  const locks = lockList(row.operator_locked_fields);
  const locked = isLocked(locks, String(field));
  if (locked && !opts.allowLockOverride) {
    plan.lockedSkips.push({ sku: row.global_sku, field: String(field), wanted: after, reason });
    return false;
  }
  const upd =
    plan.listingUpdates.get(listingId) ??
    ({ id: listingId, version: row.version, sku: row.global_sku, changes: {}, reasons: [], lockOverrides: [] } as ListingUpdate);
  const prior = upd.changes[String(field)];
  upd.changes[String(field)] = { before: prior ? prior.before : current, after };
  if (!upd.reasons.includes(reason)) upd.reasons.push(reason);
  if (locked && !upd.lockOverrides.includes(String(field))) upd.lockOverrides.push(String(field));
  plan.listingUpdates.set(listingId, upd);
  (row as unknown as Record<string, unknown>)[field] = after;
  return true;
}

function mergeMappingAttrs(plan: Plan, sku: string, attrs: Json, reason: string) {
  const current = plan.workingAttrs.get(sku) ?? {};
  const delta: Json = {};
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "mia_approved_at" && current.mia_phase1_approved === true) continue;
    if (!same(current[k], v)) delta[k] = v;
  }
  if (Object.keys(delta).length === 0) return;
  const patch = plan.mappingPatches.get(sku) ?? { sku, mergeAttributes: null, wooProductId: null, reasons: [] };
  patch.mergeAttributes = { ...(patch.mergeAttributes ?? {}), ...delta };
  if (!patch.reasons.includes(reason)) patch.reasons.push(reason);
  plan.mappingPatches.set(sku, patch);
  plan.workingAttrs.set(sku, { ...current, ...delta });
}

function setHero(plan: Plan, hub: HubSnapshot, sku: string, hero: string, reason: string) {
  const cat = hub.catalog.get(sku);
  if (!cat) return;
  if (isLocked(lockList(cat.fgc_locked), "image_url")) {
    plan.lockedSkips.push({ sku, field: "finished_goods_catalog.image_url", wanted: hero, reason });
    return;
  }
  const current = plan.workingHero.get(sku) ?? null;
  if (same(current, hero)) return;
  plan.fgcPatches.set(sku, { sku, field: "image_url", before: cat.image_url, after: hero, reason });
  plan.workingHero.set(sku, hero);
}

function uniqueSlug(plan: Plan, base: string, sku: string): string {
  let slug = slugifyClean(base) || slugifyClean(sku);
  if (plan.takenSlugs.has(slug)) slug = slugifyClean(`${base} ${sku}`);
  let i = 2;
  const root = slug;
  while (plan.takenSlugs.has(slug)) slug = `${root}-${i++}`;
  plan.takenSlugs.add(slug);
  return slug;
}

function uniqueProductName(plan: Plan, raw: string, sku: string): string {
  const candidates = [`${raw.replace(/\s*\[FIN-[^\]]*\]\s*/gi, " ").trim()} [${sku}]`, sku, `${sku} (${SCRIPT_TAG})`];
  for (const c of candidates) {
    if (!plan.takenNames.has(c.toLowerCase())) {
      plan.takenNames.add(c.toLowerCase());
      return c;
    }
  }
  throw new Error(`Could not derive a unique product_name for ${sku}`);
}

function desiredPhase(hub: HubSnapshot, sku: string, attrs: Json | undefined): "phase_1" | "later" {
  if (sku === "FIN-TJM-UMB") return "later";
  if (isDaisySku(hub, sku)) return "phase_1";
  return attrs?.mia_phase1_approved === true ? "phase_1" : "later";
}

function resolveAluminumPrice(
  hub: HubSnapshot,
  plan: Plan,
  sku: string,
  section: string,
): { aluminum: number | null; steel: number | null } {
  const attrs = hub.mappings.get(sku)?.attributes ?? {};
  const steel = parsePrice(hub.catalog.get(sku)?.msrp);
  const mia = num(attrs.mia_pdf_price) ?? num(attrs.woo_alu_msrp);
  if (mia != null && (steel == null || mia >= steel)) return { aluminum: mia, steel };
  if (mia != null && steel != null && mia < steel) {
    plan.notes.push({
      section,
      sku,
      message: `price anomaly: Mia aluminum ${mia} < fgc steel msrp ${steel}; aluminum_msrp left NULL for Mia review`,
    });
    return { aluminum: null, steel };
  }
  plan.notes.push({
    section,
    sku,
    message: `no Mia aluminum price (fgc.msrp=${hub.catalog.get(sku)?.msrp ?? "NULL"} is the steel base); aluminum_msrp left NULL`,
  });
  return { aluminum: null, steel };
}

const COLLECTION_BY_CODE: Record<string, string> = {
  BRV: "Bravada",
  BRK: "Brooklyn",
  OCN: "Ocean",
  MLN: "Milan",
  TJM: "Tenjam",
  TAY: "Taylor",
  WFT: "Waterfall",
  DAI: "Daisy",
  CAB: "Cabana",
  CAN: "Cantilever",
  CUS: "Custom",
  FLY: "Fly",
  ESY: "Flexy",
};

function collectionFor(hub: HubSnapshot, sku: string): { collection: string; drawingSection: string } {
  const code = upper(sku).split("-")[1] ?? "";
  const stem = upper(sku).replace(/-\d{2,3}(?:\.\d+)?X\d{2,3}(?:\.\d+)?(?:-.*)?$/, "");
  const sibling =
    hub.listings.find((l) => upper(l.global_sku).startsWith(`${stem}-`) && l.collection_label !== "Uncategorized") ??
    hub.listings.find((l) => (upper(l.global_sku).split("-")[1] ?? "") === code && l.collection_label !== "Uncategorized");
  return {
    collection: sibling?.collection_label ?? COLLECTION_BY_CODE[code] ?? "Uncategorized",
    drawingSection:
      sibling && upper(sibling.global_sku).startsWith(`${stem}-`) ? sibling.drawing_section : "Uncategorized",
  };
}

/** Woo binding for a SKU, falling back to a published product whose title matches the SKU's family. */
function wooRefFor(hub: HubSnapshot, woo: WooIndex, sku: string): WooRef | undefined {
  const direct = woo.bySku.get(sku);
  if (direct) return direct;
  const family = titleParts(hub, sku).family;
  return woo.byName.get(normName(family));
}

function buildListingInsert(
  hub: HubSnapshot,
  plan: Plan,
  d: Discovery,
  woo: WooIndex,
  sku: string,
  section: string,
  reason: string,
  opts: { marketing?: string | null; title?: string; familyOverride?: string } = {},
): ListingInsert {
  const title = opts.title ?? buildSizeTitle(hub, sku, opts.familyOverride);
  const raw = rawNameFor(hub, sku);
  const archetype = inferProductArchetype({ productName: title, globalSku: sku });
  const dims = catalogDims(sku, hub.catalog.get(sku));
  const ref = wooRefFor(hub, woo, sku);
  const productId = ref?.stagingParent?.id ?? ref?.staging?.id ?? ref?.liveParent?.id ?? ref?.live?.id;
  const media = harvestMedia(d, ref, sku, productId != null ? woo.skusByProductId.get(productId)?.size ?? 1 : 1);
  const { collection, drawingSection } = collectionFor(hub, sku);
  plan.plannedTwinKeys.set(twinKey(hub, sku), sku);

  const hero = plan.workingHero.get(sku) ?? null;
  if (isBlank(hero) && media.hero) setHero(plan, hub, sku, media.hero, `${section}: fill empty hero from ${media.source}`);
  const effectiveHero = plan.workingHero.get(sku) ?? null;
  const gallery = media.gallery.length
    ? applyHeroAndGalleryInvariant({ nextHeroUrl: effectiveHero, galleryUrls: media.gallery }).galleryUrls
    : [];

  const wooCopy = scrubIngestCopy(media.descriptionHtml);
  const marketing =
    opts.marketing ??
    (wooCopy.length >= 60 ? wooCopy : null) ??
    buildArchetypeSafeDescription({ cleanTitle: title, globalSku: sku, productName: title, productArchetype: archetype });
  const construction =
    (media.materialsCare && scrubIngestCopy(media.materialsCare)) ||
    buildArchetypeSafeMaterialsAndCare({ globalSku: sku, productName: title, productArchetype: archetype });
  const prices = resolveAluminumPrice(hub, plan, sku, section);
  const wooSku = plan.takenWooSkus.has(sku) ? null : sku;
  if (wooSku) plan.takenWooSkus.add(sku);
  const facing = /-(LS|RS)$/.exec(sku)?.[1] ?? null;

  return {
    section,
    reason,
    row: {
      global_sku: sku,
      woo_sku: wooSku,
      product_name: uniqueProductName(plan, raw, sku),
      storefront_display_title: title,
      drawing_section: drawingSection,
      collection_label: collection,
      sheet_order: plan.nextSheetOrder++,
      launch_phase: desiredPhase(hub, sku, plan.workingAttrs.get(sku)),
      marketing_description: marketing || null,
      construction_details: construction || null,
      gallery_image_urls: gallery,
      aluminum_msrp: prices.aluminum,
      steel_msrp: prices.steel,
      slug: uniqueSlug(plan, title, sku),
      product_archetype: archetype,
      geometry_shape: inferGeometryShape({
        productName: `${title} ${raw}`,
        globalSku: sku,
        diameterIn: dims.dia,
        widthIn: dims.w,
        depthIn: dims.d,
      }),
      variation_kind: dims.w && dims.d ? "size" : "single",
      orientation_mode: facing ?? "standard",
      model_3d_glb_url: media.glb,
      model_3d_usdz_url: media.usdz,
      product_url: media.permalink,
      url_source: media.urlSource ?? "missing",
    },
  };
}

// ── Section A: Daisy ──────────────────────────────────────────────────────────

function isFinishVariant(hub: HubSnapshot, sku: string): boolean {
  return /-\d{2,3}X\d{2,3}-[A-Z]{2}$/.test(sku) && hub.catalog.has(sku.replace(/-[A-Z]{2}$/, ""));
}

function twinScore(hub: HubSnapshot, woo: WooIndex, sku: string): number {
  const attrs = hub.mappings.get(sku)?.attributes ?? {};
  const cat = hub.catalog.get(sku);
  return (
    (hub.listingsBySku.has(sku) ? 1000 : 0) +
    (woo.bySku.get(sku)?.createEligible ? 500 : woo.bySku.has(sku) ? 200 : 0) +
    (num(attrs.mia_pdf_price) != null ? 100 : 0) +
    (attrs.sow_phase != null ? 50 : 0) +
    (parseWeightLb(cat?.weight) != null ? 10 : 0) +
    (parsePrice(cat?.msrp) != null ? 8 : 0) +
    (cat?.image_url ? 5 : 0) -
    (/^(?:FIN|3P)-MIS-/.test(sku) ? 20 : 0)
  );
}

/** Pick one canonical SKU per twin group (42X120 vs 120X42, or the same table under two engine codes). */
function resolveMirrorTwins(hub: HubSnapshot, woo: WooIndex, skus: string[]): { keep: string[]; skipped: Map<string, string> } {
  const groups = new Map<string, string[]>();
  for (const s of skus) groups.set(twinKey(hub, s), [...(groups.get(twinKey(hub, s)) ?? []), s]);
  const keep: string[] = [];
  const skipped = new Map<string, string>();
  for (const members of groups.values()) {
    const sorted = [...members].sort((a, b) => twinScore(hub, woo, b) - twinScore(hub, woo, a) || a.localeCompare(b));
    keep.push(sorted[0]!);
    for (const s of sorted.slice(1)) skipped.set(s, sorted[0]!);
  }
  return { keep: keep.sort(), skipped };
}

function planDaisy(hub: HubSnapshot, plan: Plan, d: Discovery, woo: WooIndex) {
  const all = [...hub.catalog.keys()].filter((s) => s.startsWith("FIN-") && isDaisySku(hub, s)).sort();
  const finishVariants = all.filter((s) => isFinishVariant(hub, s));
  for (const s of finishVariants) {
    plan.notes.push({ section: "A", sku: s, message: `finish/colorway variant of ${s.replace(/-[A-Z]{2}$/, "")}; no standalone listing` });
  }
  const candidates = all.filter((s) => !finishVariants.includes(s));
  const { keep, skipped } = resolveMirrorTwins(hub, woo, candidates);
  for (const [s, canonical] of skipped) {
    plan.twinSkipped.set(s, canonical);
    const listed = hub.listingsBySku.has(s) ? " (HAS an active listing — review for archive; not touched)" : "";
    plan.notes.push({ section: "A", sku: s, message: `same-product twin of ${canonical}; no duplicate storefront listing${listed}` });
  }

  const siblingDaisy = hub.listings.find(
    (l) => /daisy/i.test(l.collection_label) && !isBlank(l.marketing_description) && l.storefront_display_title,
  );
  const daisyTitleCounts = new Map<string, number>();
  for (const l of hub.listings) {
    if (!isDaisySku(hub, upper(l.global_sku)) || !l.storefront_display_title) continue;
    daisyTitleCounts.set(l.storefront_display_title, (daisyTitleCounts.get(l.storefront_display_title) ?? 0) + 1);
  }
  for (const sku of keep) {
    mergeMappingAttrs(
      plan,
      sku,
      { mia_phase1_approved: true, mia_approved_at: new Date().toISOString() },
      "A: Daisy Phase 1 approval",
    );
    const existing = hub.listingsBySku.get(sku) ?? [];
    if (existing.length === 0) {
      const title = buildSizeTitle(hub, sku);
      const family = title.replace(/\s+\d[\d.]*"\s*(?:×\s*\d[\d.]*")?.*$/, "").trim();
      const siblingFamily = siblingDaisy?.storefront_display_title?.replace(/\s+\d[\d.]*".*$/, "").trim();
      const siblingCopy =
        siblingDaisy?.marketing_description && siblingFamily && siblingDaisy.marketing_description.includes(siblingFamily)
          ? scrubIngestCopy(siblingDaisy.marketing_description.split(siblingFamily).join(family))
          : null;
      const ref = wooRefFor(hub, woo, sku);
      const wooCopy = scrubIngestCopy(ref?.liveParent?.descriptionHtml || ref?.live?.descriptionHtml || "");
      plan.listingInserts.push(
        buildListingInsert(hub, plan, d, woo, sku, "A", "Daisy Phase 1 listing", {
          marketing: wooCopy.length >= 60 ? wooCopy : siblingCopy,
        }),
      );
      continue;
    }
    for (const l of existing) {
      const row = plan.working.get(l.id)!;
      const current = row.storefront_display_title;
      if (isBlank(current)) {
        setListingField(plan, l.id, "storefront_display_title", buildSizeTitle(hub, sku), "A: Daisy title fill");
      } else if (!/\d\s*"/.test(current!) && (daisyTitleCounts.get(current!) ?? 0) > 1) {
        setListingField(plan, l.id, "storefront_display_title", buildSizeTitle(hub, sku), "A: Daisy size-true title (duplicate sizeless sibling titles)");
      }
      const ref = woo.bySku.get(sku) ?? wooRefFor(hub, woo, sku);
      const productId = ref?.stagingParent?.id ?? ref?.staging?.id ?? ref?.liveParent?.id ?? ref?.live?.id;
      const media = harvestMedia(d, ref, sku, productId != null ? woo.skusByProductId.get(productId)?.size ?? 1 : 1);
      if (isBlank(plan.workingHero.get(sku)) && media.hero) setHero(plan, hub, sku, media.hero, `A: fill empty hero from ${media.source}`);
      if (asStringArray(row.gallery_image_urls).length === 0 && media.gallery.length) {
        const gallery = cleanGallery(media.gallery, plan.workingHero.get(sku) ?? null);
        if (gallery.length) setListingField(plan, l.id, "gallery_image_urls", gallery, `A: fill empty Daisy gallery from ${media.source}`);
      }
      if (row.collection_label === "Uncategorized") {
        setListingField(plan, l.id, "collection_label", "Daisy", "A: Daisy collection label");
      }
      if (isBlank(row.marketing_description)) {
        const title = (plan.working.get(l.id)!.storefront_display_title ?? buildSizeTitle(hub, sku)) as string;
        const archetype = inferProductArchetype({ productName: title, globalSku: sku });
        setListingField(
          plan,
          l.id,
          "marketing_description",
          buildArchetypeSafeDescription({ cleanTitle: title, globalSku: sku, productName: title, productArchetype: archetype }),
          "A: Daisy marketing fill",
        );
      }
      if (row.aluminum_msrp == null) {
        const prices = resolveAluminumPrice(hub, plan, sku, "A");
        if (prices.aluminum != null) setListingField(plan, l.id, "aluminum_msrp", prices.aluminum.toFixed(2), "A: fill NULL aluminum_msrp");
      }
    }
  }
}

// ── Section B: known defects ──────────────────────────────────────────────────

const MARINA_CONSTRUCTION =
  "Commercial center-pole umbrella with a marine-grade aluminum pole and ribs in an Inox powder-coated finish, engineered to resist corrosion in coastal, desert, and humid climates. The solution-dyed canopy fabric resists fading, mildew, and UV degradation. Care: brush off loose debris and rinse the canopy and frame with mild soap and fresh water; let the canopy dry fully open before closing. Close the umbrella in high winds and cover or store it during extended non-use. Base sold separately.";

function isB1Named(sku: string): boolean {
  return (
    sku.startsWith("FIN-BRV-COF-TAB-") ||
    sku === "FIN-BRV-SOF-84X34" ||
    sku === "FIN-BRV-SOF-96X34" ||
    sku === "FIN-WFT-FLY-BST-18X18-CNT"
  );
}

function planKnownDefects(hub: HubSnapshot, plan: Plan, d: Discovery, woo: WooIndex) {
  for (const l of hub.listings) {
    const sku = upper(l.global_sku);
    const row = plan.working.get(l.id)!;
    const dims = catalogDims(sku, hub.catalog.get(sku));
    const title = row.storefront_display_title;

    // B.1 named title-clone defects (audited lock override; lock is preserved).
    if (sku.startsWith("FIN-BRV-COF-TAB-") && dims.w && dims.d) {
      setListingField(plan, l.id, "storefront_display_title", `Bravada Coffee Table ${fmtIn(dims.w)}" × ${fmtIn(dims.d)}"`, "B1: coffee table title from FGC dims", { allowLockOverride: true });
    } else if ((sku === "FIN-BRV-SOF-84X34" || sku === "FIN-BRV-SOF-96X34") && dims.w) {
      setListingField(plan, l.id, "storefront_display_title", `Bravada Sofa ${fmtIn(dims.w)}"`, "B1: sofa title size-true", { allowLockOverride: true });
    } else if (sku === "FIN-WFT-FLY-BST-18X18-CNT") {
      const base = title || "Fly Leg Barstool (Counter Height)";
      const fixed = base.replace(/\bBar\s+Height\b/i, "Counter Height").replace(/Barstool\s*\(/i, "Barstool (");
      setListingField(plan, l.id, "storefront_display_title", fixed, "B1: counter-height title", { allowLockOverride: true });
    } else if (title && !isB1Named(sku)) {
      const conflict = detectTitleDimConflict(title, dims);
      const fromSku = skuDims(sku);
      const skuAgrees =
        fromSku.w == null ||
        (eqIn(fromSku.w, dims.w) && eqIn(fromSku.d, dims.d)) ||
        (eqIn(fromSku.w, dims.d) && eqIn(fromSku.d, dims.w));
      if (conflict && !skuAgrees) {
        plan.notes.push({ section: "B1", sku, message: `title "${title}" has size ${conflict.token} but SKU dims and FGC dims disagree; not auto-fixed` });
      } else if (conflict) {
        setListingField(plan, l.id, "storefront_display_title", conflict.fixed, `B1: title size token ${conflict.token} conflicts with FGC dims`);
      }
    }

    // B.3 Ocean side tables: strip 25-year warranty sentences.
    if ((sku === "FIN-OCN-SID-TAB-36X17" || sku === "FIN-OCN-SID-TAB-36X36") && row.marketing_description) {
      setListingField(plan, l.id, "marketing_description", stripTwentyFiveYearClaims(row.marketing_description), "B3: strip 25-year warranty claim");
    }

    // B.4 Marina umbrella construction.
    if (sku === "FIN-MLN-UMB" && /umbrella\s+cover|<span|data-sheets/i.test(row.construction_details ?? "")) {
      setListingField(plan, l.id, "construction_details", MARINA_CONSTRUCTION, "B4: Marina commercial umbrella materials/care");
    }

    // B.5 Bravada swivel chair: hero must not repeat in gallery.
    if (sku === "FIN-BRV-SWV-CHA-34X34") {
      const hero = plan.workingHero.get(sku) ?? null;
      const gallery = cleanGallery(asStringArray(row.gallery_image_urls), hero).filter(
        (u) => mediaBasenameKey(u) !== "bravada-swivel-chair-img-5.jpg",
      );
      setListingField(plan, l.id, "gallery_image_urls", gallery, "B5: exclude bravada-swivel-chair-img-5 hero from gallery");
    }
  }

  // B.7 Brooklyn Corner Chaise empty-SKU Woo #27780.
  const brooklyn = woo.stagingById.get(27780);
  const brkFamily = [...hub.catalog.keys()].filter((s) => s.startsWith("FIN-BRK-COR-CHS")).sort();
  const brvFamily = [...hub.catalog.keys()].filter((s) => s.startsWith("FIN-BRV-COR-CHS")).sort();
  const family = brkFamily.length ? brkFamily : brvFamily;
  const varSkus = d.stagingVariations.filter((v) => v.parentId === 27780).map((v) => v.sku || "(empty)");
  plan.notes.push({
    section: "B7",
    wooId: 27780,
    message: `Brooklyn Corner Chaise (${brooklyn?.status ?? "not found"}, sku=${JSON.stringify(brooklyn?.sku ?? null)}, variation skus=${JSON.stringify(varSkus)}) → canonical family ${family.length ? family.join(", ") : "NONE in Hub"}${brkFamily.length ? "" : " (no FIN-BRK-COR-CHS in Hub; Bravada family shown as hint only)"}`,
  });
  if (brkFamily.length) {
    for (const s of brkFamily) {
      const m = hub.mappings.get(s);
      if (m && isBlank(m.woo_product_id)) {
        const patch = plan.mappingPatches.get(s) ?? { sku: s, mergeAttributes: null, wooProductId: null, reasons: [] };
        patch.wooProductId = "27780";
        patch.reasons.push("B7: bind empty woo_product_id to Brooklyn Corner Chaise #27780");
        plan.mappingPatches.set(s, patch);
      }
    }
  }
}

// ── Section C: Phase 2 / showroom hydration ───────────────────────────────────

function normName(raw: string): string {
  return decodeHtmlEntities(raw)
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/\s+w\/.*$/, " ")
    .replace(/\b(?:with|no)\s+base\b/g, " ")
    .replace(/^two\s+/, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const PROTECTED_SHOWROOM_RE = /\b(?:freelo|laylo|shayz|moon|mibster|ripple)\b/i;

function hydrateExistingListing(
  hub: HubSnapshot,
  plan: Plan,
  d: Discovery,
  woo: WooIndex,
  listing: ListingRow,
  section: string,
) {
  const sku = upper(listing.global_sku);
  const row = plan.working.get(listing.id)!;
  const ref = woo.bySku.get(sku);
  if (!ref) return;
  const productId = ref.stagingParent?.id ?? ref.staging?.id ?? ref.liveParent?.id ?? ref.live?.id;
  const media = harvestMedia(d, ref, sku, productId != null ? woo.skusByProductId.get(productId)?.size ?? 1 : 1);

  const hero = plan.workingHero.get(sku) ?? null;
  if (!cleanLiveImage(hero) && isBlank(hero) && media.hero) setHero(plan, hub, sku, media.hero, `${section}: fill empty hero from ${media.source}`);
  if (asStringArray(row.gallery_image_urls).length === 0 && media.gallery.length) {
    const effHero = plan.workingHero.get(sku) ?? null;
    const gallery = cleanGallery(media.gallery, effHero);
    if (gallery.length) setListingField(plan, listing.id, "gallery_image_urls", gallery, `${section}: fill empty gallery from ${media.source}`);
  }
  if (isBlank(row.model_3d_glb_url) && media.glb) setListingField(plan, listing.id, "model_3d_glb_url", media.glb, `${section}: fill empty GLB`);
  if (isBlank(row.model_3d_usdz_url) && media.usdz) setListingField(plan, listing.id, "model_3d_usdz_url", media.usdz, `${section}: fill empty USDZ`);
  if (isBlank(row.marketing_description)) {
    const copy = scrubIngestCopy(media.descriptionHtml);
    if (copy.length >= 60) setListingField(plan, listing.id, "marketing_description", copy, `${section}: fill empty marketing from Woo (scrubbed)`);
  }
  if (isBlank(row.construction_details)) {
    const archetype = inferProductArchetype({ productName: row.storefront_display_title ?? row.product_name, globalSku: sku });
    const copy =
      (media.materialsCare && scrubIngestCopy(media.materialsCare)) ||
      buildArchetypeSafeMaterialsAndCare({ globalSku: sku, productName: row.storefront_display_title ?? row.product_name, productArchetype: archetype });
    setListingField(plan, listing.id, "construction_details", copy, `${section}: fill empty construction`);
  }
}

function planShowroomHydration(hub: HubSnapshot, plan: Plan, d: Discovery, woo: WooIndex, draftTargets: Set<number>) {
  const listingNameIndex = new Map<string, Set<string>>();
  for (const l of hub.listings) {
    for (const t of [l.storefront_display_title, deriveCleanFamilyTitle(l.product_name)]) {
      const k = t ? normName(deriveCleanFamilyTitle(t) || t) : "";
      if (k) listingNameIndex.set(k, new Set([...(listingNameIndex.get(k) ?? []), upper(l.global_sku)]));
    }
  }
  const fgcNameIndex = new Map<string, Set<string>>();
  for (const sku of hub.catalog.keys()) {
    if (!sku.startsWith("FIN-")) continue;
    const k = normName(deriveCleanFamilyTitle(rawNameFor(hub, sku)));
    if (k) fgcNameIndex.set(k, new Set([...(fgcNameIndex.get(k) ?? []), sku]));
  }

  const createdSkus = new Set(plan.listingInserts.map((i) => i.row.global_sku));
  const products = new Map<number, WooNode>();
  for (const p of d.stagingProducts) if (p.status === "publish") products.set(p.id, p);
  for (const p of d.liveProducts) if (!products.has(p.id)) products.set(p.id, p);
  const stagingVarCount = new Map<number, number>();
  for (const v of d.stagingVariations) {
    if (v.parentId != null) stagingVarCount.set(v.parentId, (stagingVarCount.get(v.parentId) ?? 0) + 1);
  }
  const isSimpleLike = (p: WooNode) => p.type !== "variable" || (stagingVarCount.get(p.id) ?? 0) === 0;

  const activeStems = new Map<string, string[]>();
  for (const s of hub.listingsBySku.keys()) {
    const m = /^(.*?-\d{2,3}(?:\.\d+)?X\d{2,3}(?:\.\d+)?)(?:-(.+))?$/.exec(s);
    if (m) activeStems.set(m[1]!, [...(activeStems.get(m[1]!) ?? []), s]);
  }

  const handledSkus = new Set<string>();
  const ensureListing = (
    sku: string,
    reason: string,
    opts: { allowCreate: boolean; title?: string; familyOverride?: string },
  ) => {
    if (isDaisySku(hub, sku)) return;
    if (handledSkus.has(sku)) return;
    handledSkus.add(sku);
    const listings = hub.listingsBySku.get(sku) ?? [];
    if (listings.length) {
      for (const l of listings) hydrateExistingListing(hub, plan, d, woo, l, "C");
      return;
    }
    if (createdSkus.has(sku)) return;
    if (!opts.allowCreate) {
      plan.notes.push({ section: "C", sku, message: `bound only via variable parent / legacy woo_product_id (${reason}); no listing created` });
      return;
    }
    if (!hub.catalog.has(sku)) {
      plan.notes.push({ section: "C", sku, message: "mapped Woo SKU has sku_mappings but no finished_goods_catalog row; skipped" });
      return;
    }
    const twin = plan.plannedTwinKeys.get(twinKey(hub, sku));
    if (twin && twin !== sku) {
      plan.twinSkipped.set(sku, twin);
      plan.notes.push({ section: "C", sku, message: `same-product twin of ${twin} (family/tier/size match); no duplicate listing` });
      return;
    }
    const stem = /^(.*?-\d{2,3}(?:\.\d+)?X\d{2,3}(?:\.\d+)?)(?:-(.+))?$/.exec(sku);
    if (stem && !/^(?:LS|RS)$/.test(stem[2] ?? "") && (activeStems.get(stem[1]!) ?? []).length) {
      const sibling = activeStems.get(stem[1]!)![0]!;
      plan.twinSkipped.set(sku, sibling);
      plan.notes.push({ section: "C", sku, message: `stem twin of active listing ${sibling}; no duplicate listing` });
      return;
    }
    createdSkus.add(sku);
    plan.listingInserts.push(
      buildListingInsert(hub, plan, d, woo, sku, "C", reason, { title: opts.title, familyOverride: opts.familyOverride }),
    );
  };
  const rawIsSkuLike = (sku: string) => {
    const raw = (hub.mappings.get(sku)?.original_name ?? "").trim();
    return !raw || looksLikeRawSku(raw) || upper(raw) === sku;
  };

  for (const p of [...products.values()].sort((a, b) => a.id - b.id)) {
    if (draftTargets.has(p.id)) continue;
    const mapped = [...(woo.skusByProductId.get(p.id) ?? [])].sort();
    if (mapped.length) {
      for (const sku of mapped) {
        const ref = woo.bySku.get(sku);
        const parentName = ref?.stagingParent?.name ?? ref?.liveParent?.name;
        ensureListing(sku, `showroom hydration from Woo #${p.id} ${p.name}`, {
          allowCreate: Boolean(ref?.createEligible),
          title: ref?.simpleName ? decodeHtmlEntities(ref.simpleName).trim() : undefined,
          familyOverride: rawIsSkuLike(sku) && parentName ? decodeHtmlEntities(parentName).trim() : undefined,
        });
      }
      continue;
    }

    // Empty-SKU product: prefer MATCH over mint.
    const key = normName(p.name);
    const tokens = new Set(key.split(" ").filter(Boolean));
    let matched: string[] = [];
    let via = "";
    if (listingNameIndex.has(key)) {
      matched = [...listingNameIndex.get(key)!];
      via = "listing_title";
    } else if (fgcNameIndex.has(key)) {
      matched = [...fgcNameIndex.get(key)!];
      via = "fgc_family";
    } else {
      const fuzzy = [...listingNameIndex.entries(), ...fgcNameIndex.entries()]
        .filter(([k]) => {
          const kt = k.split(" ").filter(Boolean);
          return kt.length >= 2 && kt.every((t) => tokens.has(t));
        })
        .sort((a, b) => b[0].length - a[0].length);
      if (fuzzy.length && (fuzzy.length === 1 || fuzzy[0]![0].length > fuzzy[1]![0].length || fuzzy[0]![0] === fuzzy[1]![0])) {
        matched = [...fuzzy[0]![1]];
        via = `fuzzy:${fuzzy[0]![0]}`;
      }
    }

    if (matched.length) {
      const bindRef = (s: string) => {
        if (!woo.bySku.has(s)) {
          woo.bySku.set(s, { live: woo.liveById.get(p.id), staging: woo.stagingById.get(p.id), via: [`name_match:${via}`] });
        }
      };
      const daisy = matched.filter((s) => isDaisySku(hub, s));
      const active = matched.filter((s) => hub.listingsBySku.has(s) && !isDaisySku(hub, s));
      if (active.length) {
        plan.notes.push({ section: "C", wooId: p.id, message: `empty-SKU "${p.name}" matched (${via}) → hydrate ${active.join(", ")}` });
        for (const s of active) {
          bindRef(s);
          for (const l of hub.listingsBySku.get(s) ?? []) hydrateExistingListing(hub, plan, d, woo, l, "C");
        }
        continue;
      }
      const candidates = matched.filter((s) => !isDaisySku(hub, s) && !isFinishVariant(hub, s) && hub.catalog.has(s));
      if (daisy.length || !candidates.length) {
        plan.notes.push({ section: "C", wooId: p.id, message: `empty-SKU "${p.name}" matched (${via}) only Daisy rows (${daisy.join(", ")}); handled by section A` });
        continue;
      }
      // Closest single FIN-*: SKU sized like the Woo 3D model / media filenames wins, then twinScore.
      const stagingNode = woo.stagingById.get(p.id);
      const hintText = [stagingNode?.w3dModelUrl ?? "", ...(stagingNode?.images ?? [])].join(" ").toLowerCase();
      const hint = /(\d{2,3})-x-(\d{2,3})/.exec(hintText);
      const hintKey = hint ? [Number(hint[1]), Number(hint[2])].sort((a, b) => a - b).join("x") : null;
      const best = [...candidates].sort((a, b) => {
        const ha = hintKey && titleParts(hub, a).sizeKey === hintKey ? 300 : 0;
        const hb = hintKey && titleParts(hub, b).sizeKey === hintKey ? 300 : 0;
        return hb + twinScore(hub, woo, b) - (ha + twinScore(hub, woo, a)) || a.localeCompare(b);
      })[0]!;
      plan.notes.push({
        section: "C",
        wooId: p.id,
        message: `empty-SKU "${p.name}" matched (${via}) ${candidates.length} FIN-* rows; reusing closest ${best}${hintKey ? ` (media size hint ${hintKey})` : ""}`,
      });
      bindRef(best);
      ensureListing(best, `showroom hydration (closest name match ${via}) from Woo #${p.id} ${p.name}`, {
        allowCreate: true,
        title: isSimpleLike(p) ? decodeHtmlEntities(p.name).trim() : undefined,
      });
      continue;
    }

    // Genuinely absent: mint only for products published on www.
    const live = woo.liveById.get(p.id);
    if (!live) {
      plan.notes.push({ section: "C", wooId: p.id, message: `empty-SKU "${p.name}" unmatched and not live on www; no mint` });
      continue;
    }
    const collectionSlug = live.categories.find((c) => c.endsWith("-collections")) ?? "";
    const collection = live.categories.includes("baja-furniture")
      ? "Tenjam"
      : collectionSlug
        ? collectionSlug.replace(/-collections$/, "").replace(/^\w/, (c) => c.toUpperCase())
        : "";
    const tp = isThirdPartyBrandProduct({ productName: p.name, collectionLabel: collection });
    const origin = tp.isThirdParty ? "third_party" : "manufactured";
    const nameToken =
      normName(p.name)
        .split(" ")
        .find((w) => w.length >= 3 && w !== collection.toLowerCase())
        ?.toUpperCase() ?? "";
    const stagingNode = woo.stagingById.get(p.id);
    const length = String(stagingNode?.dims.l ?? "");
    const depth = String(stagingNode?.dims.w ?? "");
    let minted = upper(generateFinishedGoodSku(p.name, collection, length, depth, undefined, origin, nameToken));
    // Sizeless engine SKUs collide across products (FIN-TJM-CHA); follow the FIN-TJM-CHA-FREELO name-token convention.
    if (origin === "manufactured" && !/\d/.test(minted) && nameToken && !minted.endsWith(`-${nameToken}`)) {
      minted = `${minted}-${nameToken}`;
    }
    if (hub.catalog.has(minted) || hub.mappings.has(minted)) {
      plan.notes.push({ section: "C", wooId: p.id, message: `empty-SKU "${p.name}" → sku-engine ${minted} already in Hub (match, not mint)` });
      woo.bySku.set(minted, { live, staging: stagingNode, via: ["sku_engine_match"] });
      ensureListing(minted, `showroom hydration (sku-engine match) from Woo #${p.id} ${p.name}`, {
        allowCreate: true,
        title: decodeHtmlEntities(p.name).trim(),
      });
      continue;
    }
    if (plan.mints.some((m) => m.sku === minted)) {
      plan.notes.push({ section: "C", wooId: p.id, message: `empty-SKU "${p.name}" → ${minted} collides with another mint in this run; skipped` });
      continue;
    }
    const media = harvestMedia(d, { live, staging: stagingNode, via: ["mint"] }, minted, 1);
    plan.mints.push({
      sku: minted,
      origin,
      wooProductId: p.id,
      name: p.name,
      collection: collection ? collection.replace(/^\w/, (c) => c.toUpperCase()) : "Uncategorized",
      description: scrubIngestCopy(live.descriptionHtml).slice(0, 2000),
      hero: media.hero,
      slug: live.slug,
    });
    plan.notes.push({ section: "C", wooId: p.id, message: `empty-SKU "${p.name}" genuinely absent → mint ${minted} (${origin})` });
  }

  for (const v of woo.unmappedVariationSkus) {
    plan.notes.push({ section: "C", wooId: v.productId, message: `Woo variation SKU ${v.sku} has no Hub row (not minted; variation-level)` });
  }
}

function planMintListings(hub: HubSnapshot, plan: Plan, d: Discovery, woo: WooIndex) {
  for (const m of plan.mints) {
    const live = woo.liveById.get(m.wooProductId);
    const title = decodeHtmlEntities(m.name).trim();
    const archetype = inferProductArchetype({ productName: title, globalSku: m.sku });
    const media = harvestMedia(d, { live, staging: woo.stagingById.get(m.wooProductId), via: ["mint"] }, m.sku, 1);
    const gallery = media.gallery.length
      ? applyHeroAndGalleryInvariant({ nextHeroUrl: m.hero, galleryUrls: media.gallery }).galleryUrls
      : [];
    const wooSku = plan.takenWooSkus.has(m.sku) ? null : m.sku;
    if (wooSku) plan.takenWooSkus.add(m.sku);
    const sibling = hub.listings.find((l) => (upper(l.global_sku).split("-")[1] ?? "") === (m.sku.split("-")[1] ?? ""));
    plan.listingInserts.push({
      section: "C",
      reason: `mint for genuinely absent live product Woo #${m.wooProductId}`,
      row: {
        global_sku: m.sku,
        woo_sku: wooSku,
        product_name: uniqueProductName(plan, title, m.sku),
        storefront_display_title: title,
        drawing_section: sibling?.drawing_section ?? "Uncategorized",
        collection_label: m.collection,
        sheet_order: plan.nextSheetOrder++,
        launch_phase: "later",
        marketing_description: m.description || null,
        construction_details: buildArchetypeSafeMaterialsAndCare({ isThirdParty: m.origin === "third_party", globalSku: m.sku, productName: title, productArchetype: archetype }),
        gallery_image_urls: gallery,
        aluminum_msrp: null,
        steel_msrp: null,
        slug: uniqueSlug(plan, m.slug || title, m.sku),
        product_archetype: archetype,
        geometry_shape: inferGeometryShape({ productName: title, globalSku: m.sku }),
        variation_kind: "single",
        orientation_mode: "standard",
        model_3d_glb_url: media.glb,
        model_3d_usdz_url: media.usdz,
        product_url: media.permalink,
        url_source: media.urlSource ?? "missing",
      },
    });
  }
}

// ── B.6 phase reconcile, ship profiles, media hygiene ─────────────────────────

function isRosterProtected(l: ListingRow, sku: string): boolean {
  return (
    sku !== "FIN-TJM-UMB" &&
    isMiaPhase1LaunchListing({ globalSku: sku, productName: l.product_name, storefrontDisplayTitle: l.storefront_display_title })
  );
}

function planPhaseReconcile(hub: HubSnapshot, plan: Plan) {
  for (const l of hub.listings) {
    const sku = upper(l.global_sku);
    const row = plan.working.get(l.id)!;
    const want = desiredPhase(hub, sku, plan.workingAttrs.get(sku));
    if (want === "later" && row.launch_phase === "phase_1" && !DEMOTE_ROSTER && isRosterProtected(row, sku)) {
      plan.rosterProtected.push({ sku, title: row.storefront_display_title });
      continue;
    }
    setListingField(plan, l.id, "launch_phase", want, want === "phase_1" ? "B6: Mia approved/Daisy → phase_1" : "B6: not Mia approved (or FIN-TJM-UMB) → later");
  }
}

function planShipProfiles(hub: HubSnapshot, plan: Plan, woo: WooIndex) {
  const skus = new Set<string>([
    ...hub.listings.map((l) => upper(l.global_sku)),
    ...plan.listingInserts.map((i) => i.row.global_sku),
  ]);
  const createdThisRun = new Set(plan.listingInserts.map((i) => i.row.global_sku));
  for (const sku of [...skus].sort()) {
    const cat = hub.catalog.get(sku);
    if (cat?.has_ship) continue;
    if (!hub.mappings.has(sku) && !plan.mints.some((m) => m.sku === sku)) continue;
    if (/^FIN-(?:JOB|WIP)-/.test(sku)) {
      plan.notes.push({ section: "C", sku, message: "non-physical service/WIP SKU; no ship profile" });
      continue;
    }
    const name = hub.listingsBySku.get(sku)?.[0]?.storefront_display_title ?? rawNameFor(hub, sku);
    const archetype = inferProductArchetype({ productName: name, globalSku: sku });
    const ref = woo.bySku.get(sku);
    const derived = deriveShip(hub, sku, archetype, ref?.staging ?? ref?.live);
    if (!createdThisRun.has(sku) && derived.basis.startsWith("archetype_default_dims")) {
      plan.notes.push({ section: "C", sku, message: "active listing lacks a ship profile and has no build dims (FGC/Woo); not guessed — needs freight dims" });
      continue;
    }
    plan.shipInserts.set(sku, derived);
  }
}

function planMediaHygiene(hub: HubSnapshot, plan: Plan) {
  for (const l of hub.listings) {
    const sku = upper(l.global_sku);
    const row = plan.working.get(l.id)!;
    const hero = plan.workingHero.get(sku) ?? null;
    const normHero = normalizeLiveMediaHost(hero);
    if (hero && normHero && normHero !== hero) setHero(plan, hub, sku, normHero, "E: hero host normalize");
    const gallery = asStringArray(row.gallery_image_urls);
    const cleaned = cleanGallery(gallery, plan.workingHero.get(sku) ?? null).filter((u) => !MEDIA_PLACEHOLDER_RE.test(u));
    setListingField(plan, l.id, "gallery_image_urls", cleaned, "E: gallery host-normalize/dedupe/exclude hero");
    for (const f of ["model_3d_glb_url", "model_3d_usdz_url", "model_3d_poster_url", "product_video_url"] as const) {
      const v = row[f];
      const n = normalizeLiveMediaHost(v);
      if (v && n && n !== v) setListingField(plan, l.id, f, n, `E: ${f} host normalize`);
    }
  }
}

// ── Section D: duplicate twin draft list (report only) ────────────────────────

type DraftTarget = { draftId: number; keepId: number | null; reason: string; draftStatus: string; draftSku: string };

function planDraftTwins(hub: HubSnapshot, plan: Plan, d: Discovery, woo: WooIndex): DraftTarget[] {
  const byId = new Map(d.stagingProducts.map((p) => [p.id, p]));
  const out = new Map<number, DraftTarget>();
  const isProtected = (p: WooNode) =>
    PROTECTED_SHOWROOM_RE.test(p.name) || (/kindle/i.test(p.name) && Boolean(p.sku));
  const add = (draftId: number, keepId: number | null, reason: string) => {
    const p = byId.get(draftId);
    if (!p) {
      plan.notes.push({ section: "D", wooId: draftId, message: `twin draft candidate not found in Woo (${reason})` });
      return;
    }
    if (isProtected(p) && !reason.startsWith("explicit")) return;
    if (!out.has(draftId)) out.set(draftId, { draftId, keepId, reason, draftStatus: p.status, draftSku: p.sku });
  };

  const explicit: Array<[number, number, string]> = [
    [28311, 28315, "explicit: Kindle Living Heater empty-SKU twin of SKU'd Kindle"],
    [28334, 31098, "explicit: Two Woosah Chairs empty-SKU twin"],
    [28136, 31079, "explicit: Dining Bench w/ No Arms superseded by Dining Bench"],
  ];
  for (const [draft, keep, reason] of explicit) {
    if (byId.has(keep)) add(draft, keep, reason);
    else plan.notes.push({ section: "D", wooId: draft, message: `keep product #${keep} missing; not drafting #${draft}` });
  }
  const square = byId.get(30367);
  if (square && square.sku && square.status === "publish") add(28296, 30367, "explicit: Pillow superseded by canonical Square Pillow (SKU'd)");

  // -N slug clones where a clean-slug winner exists.
  const publish = d.stagingProducts.filter((p) => p.status === "publish");
  const bySlug = new Map(publish.map((p) => [p.slug, p]));
  for (const p of publish) {
    const m = /^(.*)-(\d+)$/.exec(p.slug);
    if (!m) continue;
    const clean = bySlug.get(m[1]!);
    if (!clean || clean.id === p.id) continue;
    const loser = p.sku && !clean.sku ? clean : p;
    const winner = loser === p ? clean : p;
    add(loser.id, winner.id, `slug clone: ${p.slug} vs ${clean.slug} (keep the SKU'd / clean-slug winner)`);
  }

  // Empty-SKU name twins of a SKU'd product.
  const byName = new Map<string, WooNode[]>();
  for (const p of publish) byName.set(normName(p.name), [...(byName.get(normName(p.name)) ?? []), p]);
  for (const group of byName.values()) {
    const skud = group.filter((p) => p.sku);
    if (group.length < 2 || skud.length === 0) continue;
    for (const p of group) if (!p.sku) add(p.id, skud[0]!.id, `empty-SKU name twin of #${skud[0]!.id} ${skud[0]!.sku}`);
  }

  // Sitemap-only clones on www (not in the Store API, so not in the Woo REST list either).
  const liveSlugs = new Set(d.liveProducts.map((p) => p.slug));
  for (const slug of d.sitemapSlugs) {
    if (liveSlugs.has(slug)) continue;
    const base = slug.replace(/-(?:\d+|sync)$/, "");
    if (base !== slug && liveSlugs.has(base)) {
      plan.notes.push({ section: "D", message: `www sitemap clone /product/${slug}/ (winner /product/${base}/ is live); draft by slug in WP admin — no Woo ID visible` });
    }
  }

  // Canary.
  for (const p of d.stagingProducts) {
    if (upper(p.sku) === "FIN-TST-CANARY-01" || p.id === 30724) add(p.id, null, "test canary FIN-TST-CANARY-01");
  }

  // Zero-photo SKUs (only if still zero after harvest).
  for (const sku of ["FIN-BRV-SWG-72X12", "FIN-WFT-DIN-CHA-18X18"]) {
    const listings = hub.listingsBySku.get(sku) ?? [];
    const hero = plan.workingHero.get(sku);
    const anyGallery = listings.some((l) => asStringArray(plan.working.get(l.id)?.gallery_image_urls).length > 0);
    const ref = woo.bySku.get(sku);
    const wooImgs = [...(ref?.live?.images ?? []), ...(ref?.staging?.images ?? [])].length;
    const wooId = ref?.staging?.id ?? ref?.live?.id ?? null;
    if (!cleanLiveImage(hero) && !anyGallery && wooImgs === 0) {
      if (wooId != null) add(wooId, null, `${sku} still has zero photos after harvest`);
      else plan.notes.push({ section: "D", sku, message: "zero photos after harvest but no Woo product bound" });
    } else {
      plan.notes.push({ section: "D", sku, message: "has photos after harvest; NOT a draft target" });
    }
  }
  return [...out.values()].sort((a, b) => a.draftId - b.draftId);
}

// ── Plan builder ──────────────────────────────────────────────────────────────

function buildPlan(hub: HubSnapshot, d: Discovery): { plan: Plan; woo: WooIndex; drafts: DraftTarget[] } {
  const plan = initPlan(hub);
  const woo = buildWooIndex(hub, d);
  planDaisy(hub, plan, d, woo);
  planKnownDefects(hub, plan, d, woo);
  const preliminaryDrafts = new Set<number>([28311, 28334, 28296, 28136, 30724]);
  planShowroomHydration(hub, plan, d, woo, preliminaryDrafts);
  planMintListings(hub, plan, d, woo);
  planPhaseReconcile(hub, plan);
  planMediaHygiene(hub, plan);
  planShipProfiles(hub, plan, woo);
  const drafts = planDraftTwins(hub, plan, d, woo);
  return { plan, woo, drafts };
}

// ── Apply ─────────────────────────────────────────────────────────────────────

const JSONB_LISTING_FIELDS = new Set(["gallery_image_urls"]);

async function applyPlan(tx: Db, plan: Plan) {
  for (const m of plan.mints) {
    await tx`
      INSERT INTO sku_mappings (global_sku, product_origin, category, item_type, original_name, source_file, attributes, woo_product_id, updated_by)
      VALUES (${m.sku}, ${m.origin}, ${m.collection}, 'finished_good', ${m.name}, ${SCRIPT_TAG},
              ${tx.json({ minted_by: SCRIPT_TAG, woo_product_id: m.wooProductId })}, ${String(m.wooProductId)}, ${SCRIPT_TAG})
      ON CONFLICT (global_sku) DO NOTHING
    `;
    await tx`
      INSERT INTO finished_goods_catalog (global_sku, description, image_url, slug, updated_by)
      VALUES (${m.sku}, ${m.description || null}, ${m.hero}, ${m.slug || null}, ${SCRIPT_TAG})
      ON CONFLICT (global_sku) DO NOTHING
    `;
  }
  for (const p of plan.mappingPatches.values()) {
    if (p.mergeAttributes) {
      const res = await tx`
        UPDATE sku_mappings
        SET attributes = COALESCE(attributes, '{}'::jsonb) || ${tx.json(p.mergeAttributes as postgres.JSONValue)}::jsonb,
            updated_by = ${SCRIPT_TAG}, updated_at = NOW(), version = version + 1
        WHERE global_sku = ${p.sku}
      `;
      if (res.count !== 1) throw new Error(`sku_mappings attribute merge touched ${res.count} rows for ${p.sku}`);
    }
    if (p.wooProductId) {
      await tx`
        UPDATE sku_mappings
        SET woo_product_id = ${p.wooProductId}, updated_by = ${SCRIPT_TAG}, updated_at = NOW(), version = version + 1
        WHERE global_sku = ${p.sku} AND (woo_product_id IS NULL OR woo_product_id = '')
      `;
    }
  }
  for (const f of plan.fgcPatches.values()) {
    const res = await tx`
      UPDATE finished_goods_catalog
      SET image_url = ${f.after}, updated_by = ${SCRIPT_TAG}, updated_at = NOW()
      WHERE global_sku = ${f.sku} AND image_url IS NOT DISTINCT FROM ${f.before}
    `;
    if (res.count !== 1) throw new Error(`finished_goods_catalog.image_url for ${f.sku} changed concurrently`);
  }
  for (const ins of plan.listingInserts) {
    const r = ins.row;
    await tx`
      INSERT INTO ecommerce_listings (
        global_sku, woo_sku, product_name, storefront_display_title, drawing_section, collection_label,
        sheet_order, launch_phase, marketing_description, construction_details, gallery_image_urls,
        aluminum_msrp, steel_msrp, slug, product_archetype, geometry_shape, variation_kind,
        orientation_mode, model_3d_glb_url, model_3d_usdz_url, product_url, url_source
      ) VALUES (
        ${r.global_sku}, ${r.woo_sku}, ${r.product_name}, ${r.storefront_display_title}, ${r.drawing_section},
        ${r.collection_label}, ${r.sheet_order}, ${r.launch_phase}, ${r.marketing_description},
        ${r.construction_details}, ${tx.json(r.gallery_image_urls)}, ${r.aluminum_msrp}, ${r.steel_msrp},
        ${r.slug}, ${r.product_archetype}, ${r.geometry_shape}, ${r.variation_kind}, ${r.orientation_mode},
        ${r.model_3d_glb_url}, ${r.model_3d_usdz_url}, ${r.product_url}, ${r.url_source}
      )
    `;
  }
  for (const u of plan.listingUpdates.values()) {
    const patch: Record<string, unknown> = {};
    for (const [field, change] of Object.entries(u.changes)) {
      patch[field] = JSONB_LISTING_FIELDS.has(field) ? tx.json(change.after as postgres.JSONValue) : change.after;
    }
    const cols = Object.keys(patch);
    const res = await tx`
      UPDATE ecommerce_listings
      SET ${tx(patch as unknown as Record<string, string>, cols)}, updated_at = NOW(), version = version + 1
      WHERE id = ${u.id} AND version = ${u.version} AND archived_at IS NULL
    `;
    if (res.count !== 1) throw new Error(`ecommerce_listings ${u.sku} (${u.id}) changed concurrently (version ${u.version})`);
  }
  for (const [sku, s] of plan.shipInserts) {
    const r = s.row;
    await tx`
      INSERT INTO catalog_ship_profiles (
        global_sku, length_in, width_in, height_in, weight_lb, dim_weight_lb, billable_weight_lb,
        ship_mode, stackable, assembly_required, freight_auto_derived
      ) VALUES (
        ${sku}, ${r.length_in}, ${r.width_in}, ${r.height_in}, ${r.weight_lb}, ${r.dim_weight_lb},
        ${r.billable_weight_lb}, ${r.ship_mode}, ${r.stackable}, ${r.assembly_required}, ${r.freight_auto_derived}
      )
      ON CONFLICT (global_sku) DO NOTHING
    `;
  }
}

// ── Invariants ────────────────────────────────────────────────────────────────

type Invariant = { name: string; pass: boolean; detail: unknown };

async function runInvariants(db: Db, hydratedSkus: string[]): Promise<Invariant[]> {
  const out: Invariant[] = [];
  const [staging] = (await db`
    SELECT COUNT(*)::int AS n FROM ecommerce_listings l
    LEFT JOIN finished_goods_catalog c ON c.global_sku = l.global_sku
    WHERE l.archived_at IS NULL AND (
      l.gallery_image_urls::text ILIKE '%ccpatiodev2%' OR c.image_url ILIKE '%ccpatiodev2%' OR
      l.model_3d_glb_url ILIKE '%ccpatiodev2%' OR l.model_3d_usdz_url ILIKE '%ccpatiodev2%' OR
      l.model_3d_poster_url ILIKE '%ccpatiodev2%' OR l.product_video_url ILIKE '%ccpatiodev2%')
  `) as unknown as Array<{ n: number }>;
  out.push({ name: "0 staging hostnames in active listing media/heroes", pass: staging!.n === 0, detail: staging!.n });

  const [daisy] = (await db`
    SELECT COUNT(*)::int AS n,
           COUNT(*) FILTER (WHERE l.launch_phase = 'phase_1')::int AS phase_1,
           COUNT(*) FILTER (WHERE (m.attributes->>'mia_phase1_approved') = 'true')::int AS mia
    FROM ecommerce_listings l JOIN sku_mappings m ON m.global_sku = l.global_sku
    WHERE l.archived_at IS NULL
      AND (l.global_sku LIKE 'FIN-DAI-%' OR m.category = 'Daisy' OR m.original_name ILIKE 'DAISY%')
  `) as unknown as Array<{ n: number; phase_1: number; mia: number }>;
  out.push({ name: "Daisy listings phase_1 + Mia approved", pass: daisy!.n > 1 && daisy!.n === daisy!.phase_1 && daisy!.n === daisy!.mia, detail: daisy });

  const tjm = (await db`
    SELECT l.launch_phase, m.attributes->>'mia_phase1_approved' AS mia
    FROM ecommerce_listings l JOIN sku_mappings m ON m.global_sku = l.global_sku
    WHERE l.archived_at IS NULL AND l.global_sku = 'FIN-TJM-UMB'
  `) as unknown as Array<{ launch_phase: string; mia: string | null }>;
  out.push({ name: "FIN-TJM-UMB later, not Mia approved", pass: tjm.every((r) => r.launch_phase === "later" && r.mia !== "true"), detail: tjm });

  const titles = (await db`
    SELECT l.global_sku, l.storefront_display_title AS t, c.overall_width_in::float AS w, c.overall_depth_in::float AS d
    FROM ecommerce_listings l LEFT JOIN finished_goods_catalog c ON c.global_sku = l.global_sku
    WHERE l.archived_at IS NULL AND (l.global_sku LIKE 'FIN-BRV-COF-TAB-%' OR l.global_sku IN ('FIN-BRV-SOF-84X34','FIN-BRV-SOF-96X34','FIN-WFT-FLY-BST-18X18-CNT'))
    ORDER BY 1
  `) as unknown as Array<{ global_sku: string; t: string | null; w: number | null; d: number | null }>;
  const badTitles = titles.filter((r) => {
    if (r.global_sku.startsWith("FIN-BRV-COF-TAB-")) return r.w && r.d ? r.t !== `Bravada Coffee Table ${fmtIn(r.w)}" × ${fmtIn(r.d)}"` : false;
    if (r.global_sku.startsWith("FIN-BRV-SOF-")) return r.w ? r.t !== `Bravada Sofa ${fmtIn(r.w)}"` : false;
    return !/Counter Height/i.test(r.t ?? "") || /Bar Height/i.test(r.t ?? "");
  });
  out.push({ name: "B1 title clone defects fixed", pass: badTitles.length === 0, detail: badTitles.length ? badTitles : titles.map((r) => `${r.global_sku}: ${r.t}`) });

  const ocean = (await db`
    SELECT global_sku, marketing_description FROM ecommerce_listings
    WHERE archived_at IS NULL AND global_sku IN ('FIN-OCN-SID-TAB-36X17','FIN-OCN-SID-TAB-36X36')
  `) as unknown as Array<{ global_sku: string; marketing_description: string | null }>;
  out.push({ name: "Ocean side tables: 25-year claim stripped", pass: ocean.every((r) => !/\b25[- ]?year/i.test(r.marketing_description ?? "")), detail: ocean });

  const marina = (await db`
    SELECT global_sku, construction_details FROM ecommerce_listings WHERE archived_at IS NULL AND global_sku = 'FIN-MLN-UMB'
  `) as unknown as Array<{ global_sku: string; construction_details: string | null }>;
  out.push({
    name: "Marina construction is commercial umbrella materials/care",
    pass: marina.every((r) => !/umbrella\s+cover|<span/i.test(r.construction_details ?? "") && /aluminum/i.test(r.construction_details ?? "")),
    detail: marina.map((r) => (r.construction_details ?? "").slice(0, 120)),
  });

  const swivel = (await db`
    SELECT l.gallery_image_urls AS g, c.image_url AS hero FROM ecommerce_listings l
    LEFT JOIN finished_goods_catalog c ON c.global_sku = l.global_sku
    WHERE l.archived_at IS NULL AND l.global_sku = 'FIN-BRV-SWV-CHA-34X34'
  `) as unknown as Array<{ g: unknown; hero: string | null }>;
  out.push({
    name: "Swivel chair gallery excludes img-5 hero",
    pass: swivel.every((r) => !asStringArray(r.g).some((u) => /swivel-chair-img-5/i.test(u))),
    detail: swivel.map((r) => ({ hero: r.hero, gallery: asStringArray(r.g) })),
  });

  const phaseRows = (await db`
    SELECT l.global_sku, l.product_name, l.storefront_display_title, l.launch_phase,
           (l.operator_locked_fields ? 'launch_phase') AS phase_locked,
           (l.global_sku LIKE 'FIN-DAI-%' OR m.category = 'Daisy' OR m.original_name ILIKE 'DAISY%') AS daisy,
           (m.attributes->>'mia_phase1_approved') = 'true' AS mia
    FROM ecommerce_listings l JOIN sku_mappings m ON m.global_sku = l.global_sku
    WHERE l.archived_at IS NULL
  `) as unknown as Array<{
    global_sku: string;
    product_name: string;
    storefront_display_title: string | null;
    launch_phase: string;
    phase_locked: boolean;
    daisy: boolean;
    mia: boolean;
  }>;
  const mismatched = phaseRows.filter((r) => {
    if (r.phase_locked) return false;
    const want = r.global_sku === "FIN-TJM-UMB" ? "later" : r.daisy || r.mia ? "phase_1" : "later";
    return r.launch_phase !== want;
  });
  const rosterExceptions = mismatched.filter(
    (r) =>
      !DEMOTE_ROSTER &&
      r.launch_phase === "phase_1" &&
      r.global_sku !== "FIN-TJM-UMB" &&
      isMiaPhase1LaunchListing({ globalSku: r.global_sku, productName: r.product_name, storefrontDisplayTitle: r.storefront_display_title }),
  );
  const strict = mismatched.filter((r) => !rosterExceptions.includes(r));
  out.push({
    name: "launch_phase ↔ mia_phase1_approved reconciled (roster-protected exceptions reported)",
    pass: strict.length === 0,
    detail: { mismatches: strict.map((r) => r.global_sku), roster_protected_unapproved_phase_1: rosterExceptions.map((r) => r.global_sku) },
  });

  const noShip = (await db`
    SELECT DISTINCT l.global_sku FROM ecommerce_listings l
    WHERE l.archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM catalog_ship_profiles s WHERE s.global_sku = l.global_sku)
    ORDER BY 1
  `) as unknown as Array<{ global_sku: string }>;
  const hydratedNoShip = noShip.filter((r) => hydratedSkus.includes(upper(r.global_sku)));
  out.push({
    name: "every Daisy / hydrated / inserted SKU has a ship profile",
    pass: hydratedNoShip.length === 0,
    detail: { hydrated_missing: hydratedNoShip.map((r) => r.global_sku), other_active_missing_needs_freight_dims: noShip.map((r) => r.global_sku).filter((s) => !hydratedSkus.includes(upper(s))) },
  });

  const heroInGallery = (await db`
    SELECT l.global_sku, c.image_url AS hero, l.gallery_image_urls AS g FROM ecommerce_listings l
    JOIN finished_goods_catalog c ON c.global_sku = l.global_sku
    WHERE l.archived_at IS NULL AND c.image_url IS NOT NULL
  `) as unknown as Array<{ global_sku: string; hero: string; g: unknown }>;
  const dupHero = heroInGallery.filter((r) => {
    const hb = mediaBasenameKey(r.hero);
    return asStringArray(r.g).some((u) => mediaUrlPathKey(u) === mediaUrlPathKey(r.hero) || (hb && mediaBasenameKey(u) === hb));
  });
  out.push({ name: "no active gallery repeats its hero", pass: dupHero.length === 0, detail: dupHero.map((r) => r.global_sku) });

  const [counts] = (await db`
    SELECT
      (SELECT COUNT(*)::int FROM ecommerce_listings WHERE archived_at IS NULL) AS listings_active,
      (SELECT COUNT(*)::int FROM ecommerce_listings WHERE archived_at IS NULL AND launch_phase = 'phase_1') AS phase_1,
      (SELECT COUNT(*)::int FROM ecommerce_listings WHERE archived_at IS NULL AND launch_phase <> 'phase_1') AS later,
      (SELECT COUNT(*)::int FROM ecommerce_listings WHERE archived_at IS NULL AND global_sku LIKE 'FIN-DAI-%') AS list_dai,
      (SELECT COUNT(*)::int FROM catalog_ship_profiles) AS ship_rows,
      (SELECT COUNT(*)::int FROM finished_goods_catalog WHERE global_sku LIKE 'FIN-%') AS fgc_fin
  `) as unknown as Json[];
  out.push({ name: "Hub counts (informational)", pass: true, detail: counts });
  return out;
}

// ── Reporting ─────────────────────────────────────────────────────────────────

function printSection(title: string, body: unknown) {
  console.log(`\n=== ${title} ===`);
  console.log(typeof body === "string" ? body : JSON.stringify(body, null, 2));
}

function summarizePlan(plan: Plan) {
  const bySection = (prefix: string) =>
    [...plan.listingUpdates.values()]
      .filter((u) => u.reasons.some((r) => r.startsWith(prefix)))
      .map((u) => ({
        sku: u.sku,
        reasons: u.reasons.filter((r) => r.startsWith(prefix)),
        changes: u.changes,
        lockOverrides: u.lockOverrides.length ? u.lockOverrides : undefined,
      }));
  const phaseChanges = [...plan.listingUpdates.values()].filter((u) => u.changes.launch_phase);
  return {
    totals: {
      planned_changes: plan.total(),
      listing_inserts: plan.listingInserts.length,
      listing_updates: plan.listingUpdates.size,
      listing_field_changes: [...plan.listingUpdates.values()].reduce((n, u) => n + Object.keys(u.changes).length, 0),
      mapping_patches: plan.mappingPatches.size,
      fgc_hero_patches: plan.fgcPatches.size,
      ship_profile_inserts: plan.shipInserts.size,
      mints: plan.mints.length,
      locked_skips: plan.lockedSkips.length,
    },
    A_daisy: {
      inserts: plan.listingInserts.filter((i) => i.section === "A").map((i) => ({
        sku: i.row.global_sku,
        title: i.row.storefront_display_title,
        launch_phase: i.row.launch_phase,
        aluminum_msrp: i.row.aluminum_msrp,
        steel_msrp: i.row.steel_msrp,
        gallery: i.row.gallery_image_urls.length,
        slug: i.row.slug,
      })),
      mia_approvals: [...plan.mappingPatches.values()].filter((p) => p.reasons.some((r) => r.startsWith("A"))).map((p) => p.sku),
      existing_listing_updates: bySection("A"),
      twin_skipped: Object.fromEntries([...plan.twinSkipped].filter(([s]) => s.startsWith("FIN-DAI-"))),
    },
    B_known_defects: {
      titles: bySection("B1").map((u) => ({ sku: u.sku, title: u.changes.storefront_display_title, lockOverrides: u.lockOverrides })),
      ocean_25yr: bySection("B3").map((u) => ({ sku: u.sku, marketing: u.changes.marketing_description })),
      marina: bySection("B4").map((u) => ({ sku: u.sku, construction: u.changes.construction_details })),
      swivel: bySection("B5").map((u) => ({ sku: u.sku, gallery: u.changes.gallery_image_urls })),
      phase_reconcile: {
        to_phase_1: phaseChanges.filter((u) => u.changes.launch_phase!.after === "phase_1").map((u) => u.sku),
        to_later: phaseChanges.filter((u) => u.changes.launch_phase!.after === "later").map((u) => u.sku),
        roster_protected_not_demoted: DEMOTE_ROSTER ? [] : plan.rosterProtected,
      },
      woo_bindings: [...plan.mappingPatches.values()].filter((p) => p.wooProductId).map((p) => ({ sku: p.sku, woo_product_id: p.wooProductId })),
    },
    C_showroom: {
      inserts: plan.listingInserts.filter((i) => i.section === "C").map((i) => ({
        sku: i.row.global_sku,
        title: i.row.storefront_display_title,
        launch_phase: i.row.launch_phase,
        gallery: i.row.gallery_image_urls.length,
        glb: Boolean(i.row.model_3d_glb_url),
        reason: i.reason,
      })),
      listing_fills: bySection("C").map((u) => ({ sku: u.sku, fields: Object.keys(u.changes).filter((f) => f !== "launch_phase"), reasons: u.reasons.filter((r) => r.startsWith("C")) })),
      hero_fills: [...plan.fgcPatches.values()].map((f) => ({ sku: f.sku, after: f.after, reason: f.reason })),
      mints: plan.mints.map((m) => ({ sku: m.sku, origin: m.origin, woo: m.wooProductId, name: m.name })),
      ship_profiles: [...plan.shipInserts].map(([sku, s]) => ({ sku, basis: s.basis, L: s.row.length_in, W: s.row.width_in, H: s.row.height_in, lb: s.row.weight_lb, mode: s.row.ship_mode })),
    },
    E_media_hygiene: bySection("E").map((u) => ({ sku: u.sku, fields: Object.keys(u.changes) })),
    locked_skips: plan.lockedSkips,
    notes: plan.notes,
  };
}

// ── Main ──────────────────────────────────────────────────────────────────────

class RehearsalRollback extends Error {
  constructor(public readonly payload: unknown) {
    super("rehearsal rollback");
  }
}

async function main() {
  const pgUrl = process.env.POSTGRES_URL?.trim();
  if (!pgUrl) {
    throw new Error(
      "Missing POSTGRES_URL. Run with: npx dotenv -e .env.local -- tsx scripts/ops/hydrate-full-catalog-ssot-v180.ts [--rehearse|--apply]",
    );
  }
  if (APPLY && REHEARSE) throw new Error("Use either --apply or --rehearse, not both.");
  const sql = postgres(pgUrl, { max: 1, idle_timeout: 20, prepare: false });

  try {
    console.log(`Mode: ${APPLY ? "APPLY (commit)" : REHEARSE ? "REHEARSE (transaction + rollback)" : "DRY-RUN (read-only)"}; media probe: ${PROBE ? "on" : "off"}`);
    const [hub, d] = await Promise.all([loadHub(sql), discover()]);

    const stagingPublish = d.stagingProducts.filter((p) => p.status === "publish");
    const liveSlugs = new Set(d.liveProducts.map((p) => p.slug));
    printSection("1. DISCOVERY", {
      woo_staging: {
        host: new URL(process.env.WOOCOMMERCE_URL!).host,
        products_total: d.stagingProducts.length,
        publish: stagingPublish.length,
        draft: d.stagingProducts.filter((p) => p.status === "draft").length,
        publish_empty_sku: stagingPublish.filter((p) => !p.sku).map((p) => `${p.id} ${p.slug}`),
        variations: d.stagingVariations.length,
        variations_empty_sku: d.stagingVariations.filter((v) => !v.sku).length,
        with_glb_meta: d.stagingProducts.filter((p) => p.glbUrls.length).length,
      },
      live_www: {
        store_api_products: d.liveProducts.length,
        store_api_variations: d.liveVariations.length,
        sitemap_product_urls: d.sitemapSlugs.length,
        sitemap_not_in_store_api: d.sitemapSlugs.filter((s) => !liveSlugs.has(s)),
        store_api_not_in_sitemap: [...liveSlugs].filter((s) => !d.sitemapSlugs.includes(s)),
        media_probed: d.verifiedMedia.size,
        media_verified: [...d.verifiedMedia.values()].filter(Boolean).length,
      },
      hub_before: hub.counts,
    });

    const { plan, drafts } = buildPlan(hub, d);
    printSection("2. PLANNED MUTATIONS (BEFORE → AFTER)", summarizePlan(plan));
    printSection(
      "2b. FULL FIELD-LEVEL PLAN (audit trail)",
      [...plan.listingUpdates.values()].map((u) => ({ sku: u.sku, id: u.id, version: u.version, changes: u.changes, reasons: u.reasons, lockOverrides: u.lockOverrides })),
    );
    printSection("3. DUPLICATE TWIN DRAFT IDS (plugin-side; report only)", {
      draft_ids: drafts.map((t) => t.draftId),
      detail: drafts,
      notes: plan.notes.filter((n) => n.section === "D"),
    });

    if (!APPLY && !REHEARSE) {
      console.log(`\nDry-run only: ${plan.total()} planned changes. Re-run with --rehearse (rollback) or --apply (commit).`);
      return;
    }
    const hydratedSkus = [
      ...new Set([
        ...plan.listingInserts.map((i) => i.row.global_sku),
        ...plan.shipInserts.keys(),
        ...hub.listings.map((l) => upper(l.global_sku)).filter((s) => isDaisySku(hub, s)),
      ]),
    ];

    if (REHEARSE) {
      try {
        await sql.begin(async (tx) => {
          await applyPlan(tx as unknown as Db, plan);
          const invariants = await runInvariants(tx as unknown as Db, hydratedSkus);
          const hub2 = await loadHub(tx as unknown as Db);
          const second = buildPlan(hub2, d);
          throw new RehearsalRollback({ invariants, second_pass: summarizePlan(second.plan).totals });
        });
      } catch (e) {
        if (!(e instanceof RehearsalRollback)) throw e;
        const payload = e.payload as { invariants: Invariant[]; second_pass: unknown };
        printSection("4. AFTER (REHEARSED, ROLLED BACK) — INVARIANTS", payload.invariants);
        printSection("4b. SECOND-PASS PLAN (idempotency)", payload.second_pass);
        const failed = payload.invariants.filter((i) => !i.pass);
        console.log(`\nRehearsal complete (rolled back). Invariants failed: ${failed.length}`);
        if (failed.length) process.exitCode = 2;
      }
      return;
    }

    await sql.begin(async (tx) => {
      await applyPlan(tx as unknown as Db, plan);
    });
    console.log(`\nCOMMITTED ${plan.total()} changes.`);
    const invariants = await runInvariants(sql, hydratedSkus);
    printSection("4. AFTER (COMMITTED) — INVARIANTS", invariants);
    const hub2 = await loadHub(sql);
    const second = buildPlan(hub2, d);
    printSection("4b. SECOND-PASS PLAN (idempotency)", summarizePlan(second.plan).totals);
    const failed = invariants.filter((i) => !i.pass);
    console.log(`\nInvariants failed: ${failed.length}`);
    if (failed.length) process.exitCode = 2;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

/**
 * READ-ONLY "All-EO" (SEO / AEO / GEO) forensic audit of ccpatio.com + Woo/WP/GHL metadata.
 *
 *   AUDIT_OUT=<scratch dir> npx dotenv -e .env.local -- npx tsx scripts/audit/all-eo-forensic-audit.ts <stage...>
 *   stages: guard | crawl | links | woo | db | schema | browser | ghl | ghlattr   (default: all, in that order)
 *
 * Guarantees:
 *  - HTTP is GET only, on an exact host allowlist; anything else throws before a socket opens.
 *  - Postgres: one connection, every query inside BEGIN READ ONLY.
 *  - No secret, auth header or customer detail is printed or saved. GHL output is aggregates only.
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import * as cheerio from "cheerio";
import postgres from "postgres";
import { readGhlConfig } from "@/server/ghl/private-api";
import {
  decryptWooCredentials,
  normalizeWooBaseUrl,
  WOO_CREDENTIALS_SERVICE_NAME,
} from "@/server/woocommerce/woo-credentials-store";

/* ---------------------------------------------------------------- guards */

const SITE = "https://www.ccpatio.com";
const GHL = "https://services.leadconnectorhq.com";
const ALLOWED_HOSTS = new Set(["www.ccpatio.com", "ccpatio.com", "services.leadconnectorhq.com"]);
const UA = "CCPatio-ReadOnly-Audit/1.0 (GET only)";

let outDirCache = "";
function getOutDir(): string {
  if (outDirCache) return outDirCache;
  const out = process.env.AUDIT_OUT?.trim() ?? "";
  if (!out) throw new Error("Set AUDIT_OUT to a scratch directory outside the repo.");
  mkdirSync(join(out, "html"), { recursive: true });
  outDirCache = out;
  return outDirCache;
}

const realFetch = globalThis.fetch;
function installFetchGuard(): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const isReq = typeof input === "object" && input !== null && "url" in input;
    const url = new URL(isReq ? (input as Request).url : String(input));
    const method = (init?.method ?? (isReq ? (input as Request).method : "GET")).toUpperCase();
    if (method !== "GET") throw new Error(`AUDIT GUARD: ${method} refused`);
    if (url.protocol !== "https:" && url.hostname !== "ccpatio.com") throw new Error("AUDIT GUARD: https only");
    if (!ALLOWED_HOSTS.has(url.hostname)) throw new Error(`AUDIT GUARD: host ${url.hostname} refused`);
    appendFileSync(join(getOutDir(), "requests.log"), `${method} ${url.hostname}${url.hostname.includes("leadconnector") ? url.pathname.replace(/\/contacts\/.+/, "/contacts/{id}") : url.pathname}\n`);
    return realFetch(input, init);
  }) as typeof fetch;
}

const writeLine = (line: string) => {
  process.stdout.write(`${line}\n`);
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Got = { url: string; finalUrl: string; status: number; chain: Array<{ status: number; to: string }>; headers: Headers; text: string };

async function safeGet(url: string, headers: Record<string, string> = {}, follow = true): Promise<Got> {
  const chain: Got["chain"] = [];
  let current = url;
  for (let hop = 0; hop < 8; hop++) {
    let res: Response | null = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        res = await fetch(current, { method: "GET", redirect: "manual", headers: { "User-Agent": UA, ...headers }, signal: AbortSignal.timeout(8000) });
      } catch (e) {
        if (String(e).includes("AUDIT GUARD") || attempt === 3) throw e;
        await sleep(1500 * 2 ** attempt);
        continue;
      }
      if (![429, 502, 503, 504].includes(res.status)) break;
      await sleep(Math.min(30_000, (Number(res.headers.get("retry-after")) || 2 * 2 ** attempt) * 1000));
    }
    const r = res!;
    const loc = r.headers.get("location");
    if (follow && r.status >= 300 && r.status < 400 && loc) {
      const next = new URL(loc, current);
      chain.push({ status: r.status, to: next.href });
      // Never carry credentials across a redirect to another host.
      if (next.hostname !== new URL(current).hostname) headers = {};
      current = next.href;
      continue;
    }
    return { url, finalUrl: current, status: r.status, chain, headers: r.headers, text: await r.text() };
  }
  throw new Error(`Redirect loop: ${url}`);
}

async function pool<T, R>(items: T[], n: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]!, i); await sleep(250); }
  }));
  return out;
}

const save = (name: string, data: unknown) => writeFileSync(join(getOutDir(), `${name}.json`), JSON.stringify(data, null, 1));
const load = <T = any>(name: string): T => JSON.parse(readFileSync(join(getOutDir(), `${name}.json`), "utf8")) as T;
const htmlFile = (url: string) => join(getOutDir(), "html", createHash("sha1").update(url).digest("hex").slice(0, 16) + ".html");
const norm = (s: string) => s.replace(/\s+/g, " ").trim();
const stripTags = (h: string) => norm(cheerio.load(`<div>${(h ?? "").replace(/</g, " <")}</div>`).text());
const canonUrl = (u: string) => { const x = new URL(u); return `https://${x.hostname.replace(/^ccpatio/, "www.ccpatio")}${x.pathname.replace(/\/?$/, "/")}`; };

let sqlClient: ReturnType<typeof postgres> | null = null;
async function readOnly<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
  sqlClient ??= postgres(process.env.POSTGRES_URL ?? "", { max: 1, prepare: false, connect_timeout: 15, ssl: "require", onnotice: () => {} });
  return (await sqlClient.begin("read only", fn as any)) as T;
}

let wooAuth: string | null = null;
async function wooHeaders(): Promise<Record<string, string>> {
  if (!wooAuth) {
    const rows = await readOnly((tx) => tx`select encrypted_token from vendor_credentials where service_name = ${WOO_CREDENTIALS_SERVICE_NAME} limit 1`);
    const creds = decryptWooCredentials(String(rows[0]?.encrypted_token ?? "").trim());
    if (!creds) throw new Error("Woo credentials missing or undecryptable");
    const host = new URL(normalizeWooBaseUrl(creds.baseUrl)).hostname;
    if (host !== "www.ccpatio.com" && host !== "ccpatio.com") throw new Error("Woo credentials do not point at production");
    wooAuth = "Basic " + Buffer.from(`${creds.consumerKey}:${creds.consumerSecret}`).toString("base64");
  }
  return { Authorization: wooAuth, Accept: "application/json" };
}

async function getAll(base: string, auth: boolean): Promise<{ rows: any[]; total: number }> {
  const rows: any[] = [];
  let total = 0;
  for (let page = 1; page < 100; page++) {
    const r = await safeGet(`${SITE}${base}${base.includes("?") ? "&" : "?"}per_page=100&page=${page}`, auth ? await wooHeaders() : {});
    if (r.status !== 200) throw new Error(`${base.split("?")[0]} HTTP ${r.status}`);
    rows.push(...JSON.parse(r.text));
    total = Number(r.headers.get("x-wp-total"));
    if (page >= Number(r.headers.get("x-wp-totalpages"))) break;
  }
  return { rows, total };
}

/* ---------------------------------------------------------------- stages */

async function guard() {
  const refuse = async (name: string, fn: () => Promise<unknown>, re: RegExp) => {
    try { await fn(); } catch (e) {
      const msg = String((e as Error).message);
      if (re.test(msg)) { writeLine(`PASS ${name}: ${msg.slice(0, 90)}`); return; }
      throw e;
    }
    throw new Error(`GUARD FAILED: ${name} was allowed`);
  };
  for (const m of ["POST", "PUT", "PATCH", "DELETE"]) await refuse(`${m} refused`, () => fetch(`${SITE}/wp-json/`, { method: m, signal: AbortSignal.timeout(8000) }), /AUDIT GUARD/);
  await refuse("other host refused", () => fetch("https://example.com/", { signal: AbortSignal.timeout(8000) }), /AUDIT GUARD/);
  const [ro] = await readOnly((tx) => tx`show transaction_read_only`);
  if (ro?.transaction_read_only !== "on") throw new Error("GUARD FAILED: DB transaction is not read only");
  writeLine("PASS transaction_read_only = on");
  const apex = await safeGet("https://ccpatio.com/", {}, false);
  writeLine(`PASS apex GET allowed: ${apex.status} -> ${apex.headers.get("location")}`);
}

const NAMED = ["/", "/showrooms/", "/our-showrooms/", "/all-products/", "/online-products/", "/sofas/", "/seating/", "/commercial-gallery/", "/commercial-outdoor-furniture-manufacturers/", "/blog/", "/sitemap/"];

function parsePage(html: string, url: string) {
  const $ = cheerio.load(html);
  const jsonld = $('script[type="application/ld+json"]').toArray().map((el) => ({ cls: $(el).attr("class") ?? "", id: $(el).attr("id") ?? "", raw: $(el).text() }));
  const heads: Array<{ tag: string; text: string }> = [];
  const body = $("body").clone();
  body.find("script,style,noscript,template,svg").remove();
  const allLinks = body.find("a[href]").toArray().map((a) => $(a).attr("href")!);
  body.find("h1,h2,h3").each((_, el) => { heads.push({ tag: el.tagName, text: norm($(el).text()) }); });
  const main = body.clone();
  main.find("header,footer,nav,[role=navigation],[data-elementor-type=header],[data-elementor-type=footer],.elementor-location-header,.elementor-location-footer,[data-elementor-type=popup]").remove();
  const toInternal = (hs: string[]) => [...new Set(hs.flatMap((h) => { try { const u = new URL(h, url); return /(^|\.)ccpatio\.com$/.test(u.hostname) && u.protocol.startsWith("http") ? [canonUrl(u.href)] : []; } catch { return []; } }))];
  const mainHrefs = main.find("a[href]").toArray().map((a) => $(a).attr("href")!);
  const spaced = cheerio.load((main.html() ?? "").replace(/</g, " <"));
  const text = norm(spaced.root().text());
  const imgs = main.find("img").toArray().map((i) => ({ src: $(i).attr("src") ?? "", alt: $(i).attr("alt") ?? null }));
  return {
    title: norm($("title").first().text()), titleCount: $("head title").length,
    description: $('meta[name="description"]').attr("content") ?? null, descriptionCount: $('meta[name="description"]').length,
    canonical: $('link[rel="canonical"]').attr("href") ?? null, canonicalCount: $('link[rel="canonical"]').length,
    robots: $('meta[name="robots"]').attr("content") ?? null,
    ogImage: $('meta[property="og:image"]').attr("content") ?? null,
    heads, h1: heads.filter((h) => h.tag === "h1").map((h) => h.text),
    words: text ? text.split(" ").length : 0, text,
    internalLinks: toInternal(allLinks), mainInternalLinks: toInternal(mainHrefs),
    externalMainLinks: [...new Set(mainHrefs.filter((h) => /^https?:/.test(h) && !/ccpatio\.com/.test(h)))],
    imgCount: imgs.length, imgNoAlt: imgs.filter((i) => i.alt === null || !i.alt.trim()).length,
    videos: $("video, iframe[src*=youtube], iframe[src*=vimeo], iframe[data-src*=youtube], [data-settings*=youtube_url], [data-settings*=vimeo_url]").length,
    jsonld,
  };
}

async function crawl() {
  const files: Record<string, unknown> = {};
  for (const p of ["/robots.txt", "/sitemap_index.xml", "/wp-sitemap.xml", "/llms.txt", "/llms-full.txt", "/wp-json/ccpatio-hub/v1"]) {
    const r = await safeGet(SITE + p);
    files[p] = { status: r.status, chain: r.chain, bytes: Buffer.byteLength(r.text), type: r.headers.get("content-type"), lastModified: r.headers.get("last-modified"), body: r.text.slice(0, 6000) };
  }
  for (const u of ["https://ccpatio.com/", "http://ccpatio.com/", "https://ccpatio.com/our-showrooms/"]) {
    const r = await safeGet(u);
    files[u] = { status: r.status, chain: r.chain };
  }
  const idx = await safeGet(`${SITE}/sitemap_index.xml`);
  const locs = (x: string) => { const $ = cheerio.load(x, { xml: true }); return $("sitemap,url").toArray().map((e) => ({ loc: $(e).children("loc").text(), lastmod: $(e).children("lastmod").text() })); };
  const sitemaps: any[] = [];
  for (const s of locs(idx.text)) { const r = await safeGet(s.loc); sitemaps.push({ ...s, status: r.status, urls: locs(r.text) }); }
  const inSitemap = new Map<string, string>();
  for (const s of sitemaps) for (const u of s.urls) inSitemap.set(canonUrl(u.loc), new URL(s.loc).pathname);
  const urls = [...new Set([...NAMED.map((p) => canonUrl(SITE + p)), ...inSitemap.keys()])];
  writeLine(`crawl: ${urls.length} URLs`);
  const pages = await pool(urls, 2, async (url) => {
    try {
      const r = await safeGet(url);
      writeFileSync(htmlFile(url), r.text);
      return { url, status: r.status, chain: r.chain, finalUrl: r.finalUrl, xRobots: r.headers.get("x-robots-tag"), bytes: Buffer.byteLength(r.text), sitemap: inSitemap.get(url) ?? null, ...parsePage(r.text, url) };
    } catch (e) { return { url, status: 0, error: String(e).slice(0, 200), sitemap: inSitemap.get(url) ?? null }; }
  });
  save("files", files); save("sitemaps", sitemaps); save("pages", pages);
}

const SEO_META = /^_?(rank_math|yoast|aioseo|saswp|ccpatio_seo|ccpatio_subheader|ccpatio_product_video|ccpatio_glb)|wpseo/;
async function woo() {
  const p = await getAll("/wp-json/wc/v3/products?status=publish", true);
  const variations: any[] = [];
  await pool(p.rows.filter((x) => x.type === "variable"), 2, async (parent) => {
    const v = await getAll(`/wp-json/wc/v3/products/${parent.id}/variations`, true);
    variations.push(...v.rows.map((x) => ({ id: x.id, parentId: parent.id, sku: x.sku, status: x.status, price: x.price, regular: x.regular_price, sale: x.sale_price, dims: x.dimensions, weight: x.weight, attrs: (x.attributes ?? []).map((a: any) => `${a.name}=${a.option}`), metaKeys: (x.meta_data ?? []).map((m: any) => m.key) })));
  });
  const metaKeys: Record<string, { present: number; filled: number }> = {};
  for (const x of p.rows) for (const k of new Set<string>((x.meta_data ?? []).map((m: any) => m.key))) {
    const v = x.meta_data.find((m: any) => m.key === k)?.value;
    metaKeys[k] ??= { present: 0, filled: 0 };
    metaKeys[k].present++;
    if (v !== "" && v != null && !(Array.isArray(v) && !v.length)) metaKeys[k].filled++;
  }
  const products = p.rows.map((x) => ({
    id: x.id, name: x.name, slug: x.slug, type: x.type, sku: x.sku, url: x.permalink, visibility: x.catalog_visibility, price: x.price, regular: x.regular_price, sale: x.sale_price,
    dims: x.dimensions, weight: x.weight, cats: (x.categories ?? []).map((c: any) => c.name), attrs: (x.attributes ?? []).map((a: any) => ({ name: a.name, options: a.options })),
    description: x.description, shortDescription: x.short_description, modified: x.date_modified_gmt, created: x.date_created_gmt, purchasable: x.purchasable,
    globalUniqueId: x.global_unique_id ?? null, brands: x.brands ?? null,
    images: (x.images ?? []).map((i: any) => ({ id: i.id, src: i.src, name: i.name, alt: i.alt })),
    meta: Object.fromEntries((x.meta_data ?? []).filter((m: any) => SEO_META.test(m.key)).map((m: any) => [m.key, m.value])),
  }));
  const posts = await getAll("/wp-json/wp/v2/posts?_fields=id,link,date,modified,title,content,excerpt,meta,featured_media,author", false);
  const pages = await getAll("/wp-json/wp/v2/pages?_fields=id,link,date,modified,title,meta,parent", false);
  const ids = [...new Set(products.flatMap((x) => x.images.map((i: any) => i.id as number)))].filter(Boolean);
  const media: any[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const r = await safeGet(`${SITE}/wp-json/wp/v2/media?per_page=100&include=${ids.slice(i, i + 100).join(",")}&_fields=id,source_url,alt_text,title,mime_type,media_details,modified`);
    if (r.status === 200) media.push(...JSON.parse(r.text).map((m: any) => ({ id: m.id, src: m.source_url, alt: m.alt_text, title: m.title?.rendered, mime: m.mime_type, w: m.media_details?.width, h: m.media_details?.height, bytes: m.media_details?.filesize, original: m.media_details?.original_image ?? null, modified: m.modified })));
  }
  const rest = JSON.parse((await safeGet(`${SITE}/wp-json/`)).text);
  save("woo", { total: p.total, products, variations, metaKeys, mediaIds: ids.length, media });
  save("wp", {
    postsTotal: posts.total, pagesTotal: pages.total, posts: posts.rows, pages: pages.rows, namespaces: rest.namespaces,
    routes: Object.entries<any>(rest.routes).filter(([r]) => /rankmath|saswp|ccpatio|wp\/v2\/(media|pages|posts)(\/|$)|redirection|mcp/.test(r)).map(([r, v]) => ({ route: r, methods: v.methods })),
  });
  writeLine(`woo: ${products.length}/${p.total} products, ${variations.length} variations, posts ${posts.rows.length}/${posts.total}, pages ${pages.rows.length}/${pages.total}, media ${media.length}/${ids.length}`);
}

async function db() {
  const listings = await readOnly((tx) => tx`
    select l.global_sku, l.woo_sku, l.product_name, l.storefront_display_title, l.slug, l.product_url, l.collection_label, l.drawing_section, l.launch_phase, l.is_active,
      l.aluminum_msrp, l.steel_msrp, l.sale_price, l.sale_ends_at, l.seo_title, l.seo_description, l.variation_kind, l.orientation_mode, l.updated_at,
      jsonb_array_length(l.storefront_faqs_json) as faqs, (l.product_video_url is not null or l.product_video_external_url is not null) as has_video,
      f.msrp, f.overall_width_in, f.overall_depth_in, f.overall_height_in, f.diameter_in, f.net_weight_lbs, f.is_web_visible
    from ecommerce_listings l left join finished_goods_catalog f on f.global_sku = l.global_sku
    where l.archived_at is null order by l.product_name limit 3000`);
  save("db", [...listings]);
  writeLine(`db: ${listings.length} active listings`);
}

function flatten(node: any, out: any[] = []): any[] {
  if (Array.isArray(node)) node.forEach((n) => flatten(n, out));
  else if (node && typeof node === "object") { if (node["@type"]) out.push(node); for (const v of Object.values(node)) if (v && typeof v === "object") flatten(v, out); }
  return out;
}
const typesOf = (n: any): string[] => ([] as string[]).concat(n["@type"] ?? []);

function digestSchema(blocks: Array<{ cls: string; id?: string; raw: string }>) {
  const emitters: any[] = [];
  const nodes: any[] = [];
  for (const b of blocks) {
    try {
      const f = flatten(JSON.parse(b.raw));
      nodes.push(...f);
      emitters.push({ cls: b.cls || b.id || "(none)", types: f.flatMap(typesOf) });
    } catch (e) { emitters.push({ cls: b.cls || b.id || "(none)", error: String(e).slice(0, 120), bytes: b.raw.length }); }
  }
  const pick = (re: RegExp) => nodes.filter((n) => typesOf(n).some((t) => re.test(t)));
  return {
    emitters, types: [...new Set(nodes.flatMap(typesOf))].sort(),
    products: pick(/^Product(Group)?$/).map((p) => ({ name: p.name, sku: p.sku ?? null, mpn: p.mpn ?? null, gtin: p.gtin ?? p.gtin13 ?? null, brand: p.brand?.name ?? p.brand ?? null, image: !!p.image, description: !!p.description, dims: { width: p.width ?? null, depth: p.depth ?? null, height: p.height ?? null, weight: p.weight ?? null }, additionalProperty: Array.isArray(p.additionalProperty) ? p.additionalProperty.length : 0, offers: p.offers ?? null, rating: p.aggregateRating ?? null, reviews: Array.isArray(p.review) ? p.review.length : p.review ? 1 : 0 })),
    businesses: pick(/^(LocalBusiness|FurnitureStore|Store|Organization|HomeGoodsStore)$/).map((b) => ({ type: b["@type"], id: b["@id"] ?? null, name: b.name ?? null, address: b.address ?? null, telephone: b.telephone ?? null, geo: !!b.geo, hours: b.openingHours ?? b.openingHoursSpecification ?? null, sameAs: b.sameAs ?? null, url: b.url ?? null })),
    faqs: pick(/^FAQPage$/).map((f) => ([] as any[]).concat(f.mainEntity ?? []).length),
    videos: pick(/^VideoObject$/).map((v) => ({ name: v.name ?? null, uploadDate: v.uploadDate ?? null, thumbnail: !!v.thumbnailUrl, contentUrl: v.contentUrl ?? null, embedUrl: v.embedUrl ?? null })),
    articles: pick(/Article$|^BlogPosting$/).map((a) => ({ type: a["@type"], headline: a.headline ?? null, author: a.author?.name ?? a.author ?? null, published: a.datePublished ?? null, modified: a.dateModified ?? null })),
  };
}

async function schema() {
  const pages = load<any[]>("pages");
  save("schema", pages.filter((p) => p.jsonld).map((p) => ({ url: p.url, sitemap: p.sitemap, status: p.status, ...digestSchema(p.jsonld) })));
  writeLine(`schema: ${pages.length} pages digested`);
}

const BEACON = /\/g\/collect|\/collect(\?|$)|google-analytics\.com|analytics\.google\.com|doubleclick\.net|googleadservices\.com|googlesyndication|google\.com\/(pagead|ccm|ads)|connect\.facebook\.net|facebook\.com\/tr|clarity\.ms|hotjar|bat\.bing|tiktok|pinterest|pinimg|podium|callrail|klaviyo|cdn-cgi\/rum|nitropack.*(beacon|telemetry)|leadconnector|msgsndr|linkedin|licdn|snapchat|adsrvr/i;
async function browser() {
  const { chromium } = await import("playwright");
  const s = load<any[]>("schema");
  const products = s.filter((p) => p.sitemap === "/product-sitemap.xml").map((p) => p.url);
  const posts = load<any>("wp").posts.sort((a: any, b: any) => b.date.localeCompare(a.date)).slice(0, 10).map((p: any) => canonUrl(p.link));
  const targets = [...new Set([...NAMED.slice(0, 9).map((p) => canonUrl(SITE + p)), ...sampleProducts(products), ...posts])] as string[];
  const b = await chromium.launch({ headless: true });
  const stats = { aborted: 0, abortedNonGet: 0, gtmLoaded: 0, collectAllowed: 0 };
  const out: any[] = [];
  try {
    const ctx = await b.newContext({ userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140 Safari/537.36 ${UA}`, serviceWorkers: "block" });
    await ctx.addInitScript(() => { Object.defineProperty(navigator, "sendBeacon", { value: () => true }); });
    await ctx.route("**/*", (route) => {
      const r = route.request();
      if (r.method() !== "GET") { stats.abortedNonGet++; return route.abort(); }
      if (BEACON.test(r.url())) { stats.aborted++; return route.abort(); }
      if (["image", "media", "font"].includes(r.resourceType())) return route.abort();
      if (/googletagmanager\.com/.test(r.url())) stats.gtmLoaded++;
      return route.continue();
    });
    await ctx.routeWebSocket(/.*/, () => {});
    ctx.on("requestfinished", (r) => { if (/\/collect(\?|$)|\/g\/collect/.test(r.url())) stats.collectAllowed++; });
    await pool(targets, 5, async (url) => {
      const page = await ctx.newPage();
      try {
        for (let attempt = 1; attempt <= 2; attempt += 1) {
          try {
            await page.goto(url, { waitUntil: "domcontentloaded", timeout: 8000 });
            break;
          } catch (navErr) {
            if (attempt === 2) throw navErr;
          }
        }
        // NitroPack defers scripts until the first interaction, so nudge it.
        await page.mouse.move(200, 200); await page.mouse.wheel(0, 1200); await page.waitForTimeout(7000);
        const blocks = await page.$$eval('script[type="application/ld+json"]', (els) => els.map((e) => ({ cls: e.className, id: e.id, raw: e.textContent ?? "" })));
        const videos = await page.$$eval("video, iframe[src*=youtube], iframe[src*=vimeo]", (e) => e.length);
        out.push({ url, domVideos: videos, ...digestSchema(blocks) });
      } catch (e) { out.push({ url, error: String(e).slice(0, 160) }); }
      await page.close();
    });
  } finally { await b.close(); }
  save("browser", { stats, pages: out });
  writeLine(`browser: ${JSON.stringify(stats)} ${out.length} pages`);
}

export function sampleProducts(urls: string[]): string[] {
  const want = [/waterfall/, /bravada/, /bravada/, /brooklyn/, /brooklyn/, /ocean/, /ocean/];
  const picked: string[] = [];
  for (const re of want) { const u = urls.find((x) => re.test(x) && !picked.includes(x)); if (u) picked.push(u); }
  for (const u of urls) { if (picked.length >= 10) break; if (!picked.includes(u) && !/waterfall|bravada|brooklyn|ocean/.test(u)) picked.push(u); }
  return picked;
}

function resolveGhlLocationId(cfgLocationId: string): string {
  const envLocationId = process.env.GHL_LOCATION_ID?.trim() ?? "";
  const locationId = envLocationId || cfgLocationId.trim();
  if (!locationId) throw new Error("GHL_LOCATION_ID is not configured; stopping.");
  if (cfgLocationId !== locationId) throw new Error("GHL location does not match GHL_LOCATION_ID; stopping.");
  return locationId;
}

async function fetchGhlContactsMap(
  get: (path: string) => Promise<{ status: number; body: any }>,
  locationId: string,
  neededIds: ReadonlySet<string>,
): Promise<Map<string, any>> {
  const out = new Map<string, any>();
  if (neededIds.size === 0) return out;
  const base = `/contacts/?locationId=${encodeURIComponent(locationId)}&limit=100`;
  let next: string | null = base;
  const MAX_PAGES = 100;
  for (let page = 0; page < MAX_PAGES && next && out.size < neededIds.size; page += 1) {
    const r = await get(next);
    if (r.status !== 200) break;
    const batch: any[] = Array.isArray(r.body?.contacts) ? r.body.contacts : [];
    if (batch.length === 0) break;
    for (const c of batch) {
      const cid = String(c?.id ?? "");
      if (cid && neededIds.has(cid)) out.set(cid, c);
    }
    const m = r.body?.meta ?? {};
    next =
      batch.length === 100 && m.startAfterId
        ? `${base}&startAfter=${encodeURIComponent(String(m.startAfter ?? ""))}&startAfterId=${encodeURIComponent(String(m.startAfterId))}`
        : null;
  }
  return out;
}

async function ghl() {
  const cfg = readGhlConfig();
  if ("error" in cfg) throw new Error(cfg.error);
  const locationId = resolveGhlLocationId(cfg.locationId);
  const headers = { Authorization: `Bearer ${cfg.token}`, Version: "2021-07-28", Accept: "application/json" };
  let minRemaining = Infinity;
  const get = async (path: string) => {
    const r = await safeGet(GHL + path, headers);
    const rem = Number(r.headers.get("x-ratelimit-remaining") ?? NaN);
    if (Number.isFinite(rem)) { minRemaining = Math.min(minRemaining, rem); if (rem < 40) await sleep(10_000); }
    await sleep(250); // at most ~4 requests/s = 40 per 10s
    return { status: r.status, body: r.text ? JSON.parse(r.text) : null };
  };
  const pipes = await get(`/opportunities/pipelines?locationId=${encodeURIComponent(locationId)}`);
  const cfAll = await get(`/locations/${encodeURIComponent(locationId)}/customFields?model=all`);
  const pipelines = (pipes.body?.pipelines ?? []).map((p: any) => ({ id: p.id, name: p.name, stages: (p.stages ?? []).map((s: any) => s.name) }));
  const customFields = (cfAll.body?.customFields ?? []).map((f: any) => ({ name: f.name, key: f.fieldKey, type: f.dataType, model: f.model, options: f.picklistOptions ?? null }));

  const opps: any[] = [];
  let next: string | null = `/opportunities/search?location_id=${encodeURIComponent(locationId)}&limit=100&status=all&date=01-01-2026&endDate=12-31-2026`;
  const seen = new Set<string>();
  let total: number | null = null;
  let searchStatus = 0;
  while (next) {
    const r = await get(next);
    searchStatus = r.status;
    if (r.status !== 200) { writeLine(`ghl search HTTP ${r.status}: ${String(r.body?.message ?? "").slice(0, 160)}`); break; }
    total ??= r.body?.meta?.total ?? null;
    const batch = r.body?.opportunities ?? [];
    const before = seen.size;
    for (const o of batch) if (!seen.has(o.id)) { seen.add(o.id); opps.push(o); }
    const m = r.body?.meta ?? {};
    next = batch.length && seen.size > before && m.startAfterId ? `/opportunities/search?location_id=${encodeURIComponent(locationId)}&limit=100&status=all&date=01-01-2026&endDate=12-31-2026&startAfter=${encodeURIComponent(m.startAfter)}&startAfterId=${encodeURIComponent(m.startAfterId)}` : null;
  }
  const y2026 = opps.filter((o) => String(o.createdAt).startsWith("2026"));
  const tally = <T,>(xs: T[], f: (x: T) => string) => Object.fromEntries(Object.entries(xs.reduce((a: Record<string, number>, x) => { const k = f(x); a[k] = (a[k] ?? 0) + 1; return a; }, {})).sort((a, b) => b[1] - a[1]));
  // Free-text sources may hold names or phone numbers: anything seen fewer than 3 times is bucketed.
  const rawSources = tally(y2026, (o) => norm(String(o.source ?? "")) || "(empty)");
  const sources: Record<string, number> = {};
  for (const [k, n] of Object.entries(rawSources)) { const key = n < 3 && !/google|gbp|ads|organic|seo|chatgpt|ai\b|search/i.test(k) ? "(other, seen <3 times each)" : k; sources[key] = (sources[key] ?? 0) + n; } // hygiene-allow

  const isGoogle = (o: any) => /google/i.test(String(o.source ?? ""));
  const exactGoogle = (o: any) => /^google$/i.test(norm(String(o.source ?? "")));
  const google = y2026.filter(isGoogle);
  const money = (xs: any[]) => Math.round(xs.reduce((s, o) => s + Number(o.monetaryValue ?? 0), 0) * 100) / 100;
  const month = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", timeZone: "America/Phoenix" });
  const won = (f: (o: any) => boolean) => { const w = y2026.filter((o) => f(o) && o.status === "won" && month(o.createdAt) !== "Dec"); const by: any = {}; for (const o of w) { const k = month(o.createdAt); by[k] ??= { n: 0, value: 0 }; by[k].n++; by[k].value += Number(o.monetaryValue ?? 0); } return { deals: w.length, value: money(w), byMonth: by }; };

  const FIELDS = ["gclid", "gbraid", "wbraid", "fbclid", "utmSource", "utmMedium", "utmCampaign", "utmTerm", "utmContent", "utmGclid", "utmSessionSource", "sessionSource", "medium", "referrer", "url", "campaign", "campaignId", "adGroupId", "adId"];
  const attrKeys: Record<string, number> = {};
  type Ev = { gclid: boolean; utm: boolean; session: string; medium: string; any: boolean; ok: boolean };
  const contactIds = new Set(google.map((o) => String(o.contactId ?? o.contact?.id ?? "")).filter(Boolean));
  writeLine(`ghl: ${opps.length} opps (total ${total}), ${google.length} Google in 2026, ${contactIds.size} unique contacts to read`);
  const digest = (sources: any[]): Ev => {
    const ev: Ev = { gclid: false, utm: false, session: "", medium: "", any: false, ok: true };
    for (const a of sources.filter((x) => x && typeof x === "object")) for (const [k, v] of Object.entries<any>(a)) {
      if (v === null || v === "" || typeof v === "object") continue;
      if (FIELDS.includes(k) || /utm|clid/i.test(k)) { attrKeys[k] = (attrKeys[k] ?? 0) + 1; ev.any = true; }
      if (/gclid|gbraid|wbraid/i.test(k) || /[?&](gclid|gbraid|wbraid)=/.test(String(v))) ev.gclid = true;
      if (/^utm(Source|Medium|Campaign|Term|Content)$|^utm_/i.test(k) || /[?&]utm_/.test(String(v))) ev.utm = true;
      if (/sessionSource/i.test(k) && !ev.session) ev.session = String(v).slice(0, 40);
      if (k === "medium" && !ev.medium) ev.medium = String(v).slice(0, 40);
    }
    return ev;
  };
  const batchedContacts = await fetchGhlContactsMap(get, locationId, contactIds);
  const contactEv = new Map<string, Ev>();
  for (const id of contactIds) {
    const c = batchedContacts.get(id);
    contactEv.set(
      id,
      c
        ? digest([c.attributionSource, c.lastAttributionSource])
        : { gclid: false, utm: false, session: "", medium: "", any: false, ok: false },
    );
  }
  const joined = google.map((o) => {
    const c = contactEv.get(String(o.contactId ?? o.contact?.id ?? ""));
    const own = digest(Array.isArray(o.attributions) ? o.attributions : []);
    return { won: o.status === "won", jan_nov: month(o.createdAt) !== "Dec", exact: exactGoogle(o), value: Number(o.monetaryValue ?? 0), readable: !!c?.ok,
      gclid: own.gclid || !!c?.gclid, utm: own.utm || !!c?.utm, any: own.any || !!c?.any, session: c?.session || own.session || "(none)", medium: c?.medium || own.medium || "(none)" };
  });
  const cut = (xs: typeof joined) => ({ n: xs.length, value: Math.round(xs.reduce((s, x) => s + x.value, 0) * 100) / 100, contactReadable: xs.filter((x) => x.readable).length, gclid: xs.filter((x) => x.gclid).length, utm: xs.filter((x) => x.utm).length, gclidOrUtm: xs.filter((x) => x.gclid || x.utm).length, gclidValue: Math.round(xs.filter((x) => x.gclid).reduce((s, x) => s + x.value, 0) * 100) / 100, noAttribution: xs.filter((x) => !x.any).length, session: tally(xs, (x) => x.session), medium: tally(xs, (x) => x.medium) });
  save("ghl", {
    pipelineStatus: pipes.status, customFieldStatus: cfAll.status, searchStatus, pipelines, customFields, oppsFetched: opps.length, reportedTotal: total, opps2026: y2026.length, sources,
    oppKeys: [...new Set(y2026.slice(0, 200).flatMap((o) => Object.keys(o)))], attributionKeysSeen: attrKeys, minRateLimitRemaining: Number.isFinite(minRemaining) ? minRemaining : null,
    wonExactGoogle: won(exactGoogle), wonAnyGoogle: won(isGoogle), googleAll: cut(joined), googleExact: cut(joined.filter((x) => x.exact)), googleWonJanNov: cut(joined.filter((x) => x.won && x.jan_nov)), googleExactWonJanNov: cut(joined.filter((x) => x.won && x.jan_nov && x.exact)),
  });
  writeLine(`ghl: done, lowest rate-limit remaining ${minRemaining}`);
}

/** Second GHL pass: attribution VALUES (channel labels and hostnames only) and Google evidence on every 2026 opportunity. */
async function ghlattr() {
  const cfg = readGhlConfig();
  if ("error" in cfg) throw new Error("GHL config not usable; stopping.");
  const locationId = resolveGhlLocationId(cfg.locationId);
  const headers = { Authorization: `Bearer ${cfg.token}`, Version: "2021-07-28", Accept: "application/json" };
  const get = async (path: string) => {
    const r = await safeGet(GHL + path, headers);
    if (r.status !== 200) throw new Error(`GHL HTTP ${r.status}`);
    if (Number(r.headers.get("x-ratelimit-remaining") ?? 99) < 40) await sleep(10_000);
    await sleep(250);
    return { status: r.status, body: r.text ? JSON.parse(r.text) : null };
  };
  const defs = (await get(`/locations/${encodeURIComponent(locationId)}/customFields?model=all`)).body?.customFields ?? [];
  const attrDefs = new Map<string, string>(defs.filter((f: any) => /utm|attribution_source|opportunity_source|where_did_you_hear|campaign_id/i.test(f.fieldKey)).map((f: any) => [f.id, f.fieldKey]));
  const base = `/opportunities/search?location_id=${encodeURIComponent(locationId)}&limit=100&status=all&date=01-01-2026&endDate=12-31-2026`;
  const opps: any[] = [];
  for (let next: string | null = base; next; ) {
    const b: any = (await get(next)).body ?? {};
    opps.push(...(b.opportunities ?? []));
    next = b.opportunities?.length === 100 && b.meta?.startAfterId ? `${base}&startAfter=${encodeURIComponent(b.meta.startAfter)}&startAfterId=${encodeURIComponent(b.meta.startAfterId)}` : null;
  }
  const host = (v: unknown) => { try { return new URL(String(v)).hostname; } catch { return "(not a url)"; } };
  const label = (v: unknown) => { const s = norm(String(v ?? "")).toLowerCase(); return !s ? "(empty)" : /@|\d{7}/.test(s) ? "(redacted)" : s.slice(0, 48); };
  const inc = (o: Record<string, number>, k: string) => { o[k] = (o[k] ?? 0) + 1; };
  // Only non-empty VALUES count: GHL may return `"gclid": null` keys.
  const signals = (a: any): string[] => Object.entries<any>(a ?? {}).flatMap(([k, v]) => (v == null || v === "" || typeof v === "object" ? [] : [...(/^(utm)?_?(gclid|gbraid|wbraid)$/i.test(k) ? ["click id field"] : []), ...(String(v).match(/[?&](gclid|gbraid|wbraid|gad_source|gad_campaignid)=[^&]/gi) ?? []).map((m) => m.replace(/[?&=].?$|[?&]/g, "").toLowerCase())]));
  const paid = (a: any) => signals(a).length > 0 || /paid search|adwords|google ads/i.test(String(a?.utmSessionSource ?? a?.sessionSource ?? "")) || (/google|adwords/i.test(String(a?.utmSource ?? "")) && /cpc|ppc|paid/i.test(String(a?.utmMedium ?? "")));
  const cfVals = (list: any[], into: Record<string, Record<string, number>>) => { for (const f of list ?? []) { const k = attrDefs.get(f.id); if (!k) continue; const v = f.value ?? f.fieldValue ?? f.fieldValueString ?? f.fieldValueArray; if (v == null || v === "") continue; inc((into[k] ??= {}), label(Array.isArray(v) ? v.join(",") : v)); } };

  const all = { n: opps.length, session: {} as Record<string, number>, withPaidGoogle: 0, paidGoogleBySource: {} as Record<string, number>, paidGoogleWon: 0, paidGoogleWonValue: 0, organic: 0, organicBySource: {} as Record<string, number>, organicWon: 0, organicWonValue: 0, wonTotal: 0, wonValue: 0 };
  for (const o of opps) {
    const at: any[] = o.attributions ?? [];
    const value = Number(o.monetaryValue ?? 0);
    const isWon = o.status === "won";
    if (isWon) { all.wonTotal++; all.wonValue += value; }
    inc(all.session, label((at.find((a) => a.isFirst) ?? at[0])?.utmSessionSource));
    const src = label(o.source);
    const bucket = /google|facebook|consultation|inquiry|walk|empty/.test(src) ? src : "(other)";
    if (at.some(paid)) { all.withPaidGoogle++; inc(all.paidGoogleBySource, bucket); if (isWon) { all.paidGoogleWon++; all.paidGoogleWonValue += value; } }
    if (at.some((a) => /organic/i.test(String(a.utmSessionSource ?? "")))) { all.organic++; inc(all.organicBySource, bucket); if (isWon) { all.organicWon++; all.organicWonValue += value; } }
  }
  const google = opps.filter((o) => /google/i.test(String(o.source ?? "")));
  const g = { utmSource: {} as Record<string, number>, utmMedium: {} as Record<string, number>, referrerHost: {} as Record<string, number>, contactFields: {}, oppFields: {}, signalKinds: {} as Record<string, number>, paidEvidence: 0, wonPaidEvidence: 0, wonPaidValue: 0 };
  const neededContactIds = new Set(google.map((o) => String(o.contactId ?? "")).filter(Boolean));
  const contacts = await fetchGhlContactsMap(get, locationId, neededContactIds);
  for (const o of google) {
    cfVals(o.customFields, g.oppFields);
    const c = contacts.get(String(o.contactId ?? "")) ?? {};
    if ([c.attributionSource, c.lastAttributionSource, ...(o.attributions ?? [])].some(paid)) { g.paidEvidence++; if (o.status === "won") { g.wonPaidEvidence++; g.wonPaidValue += Number(o.monetaryValue ?? 0); } }
  }
  for (const c of contacts.values()) {
    cfVals(c.customFields, g.contactFields);
    for (const k of new Set([c.attributionSource, c.lastAttributionSource].flatMap(signals))) inc(g.signalKinds, k);
    for (const a of [c.attributionSource, c.lastAttributionSource].filter(Boolean)) { if (a.utmSource) inc(g.utmSource, label(a.utmSource)); if (a.utmMedium) inc(g.utmMedium, label(a.utmMedium)); if (a.referrer) inc(g.referrerHost, host(a.referrer)); }
  }
  save("ghlattr", { all, google: { opportunities: google.length, contacts: contacts.size, ...g } });
}

/** First-hop status of every internal link target the crawl saw but did not fetch (sitewide menu links included). */
async function links() {
  const pages = load<any[]>("pages").filter((p) => p.status === 200);
  const crawled = new Set(pages.map((p) => p.url));
  const inbound = new Map<string, number>();
  for (const p of pages) for (const l of p.internalLinks as string[]) if (!crawled.has(l) && !/wp-content|wp-json|cdn-cgi|\/(cart|checkout|my-account|wp-admin|wp-login)/.test(l)) inbound.set(l, (inbound.get(l) ?? 0) + 1);
  const out = await pool([...inbound.keys()], 3, async (url) => {
    try {
      const r = await safeGet(url, {}, false);
      const pg = r.status === 200 ? parsePage(r.text, url) : null;
      if (pg) writeFileSync(htmlFile(url), r.text);
      return { url, inbound: inbound.get(url), status: r.status, to: r.headers.get("location"), title: pg?.title ?? null, description: pg?.description ?? null, canonical: pg?.canonical ?? null, robots: pg?.robots ?? null, words: pg?.words ?? null, internalLinks: pg?.internalLinks ?? [], schemaTypes: pg ? digestSchema(pg.jsonld).types : [] };
    } catch (e) { return { url, inbound: inbound.get(url), status: 0, to: null, title: String(e).slice(0, 80) }; }
  });
  save("links", out);
  writeLine(`links: ${out.length} targets`);
}

const STAGES: Record<string, () => Promise<void>> = { guard, crawl, links, woo, db, schema, browser, ghl, ghlattr };
async function main() {
  installFetchGuard();
  const outDir = getOutDir();
  const want = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(STAGES);
  let failed = false;
  for (const s of want) {
    const t = Date.now();
    try { await STAGES[s]!(); writeLine(`[${s}] ok ${Math.round((Date.now() - t) / 1000)}s`); }
    catch (e) { failed = true; process.stderr.write(`[${s}] FAILED ${String((e as Error).message ?? e).slice(0, 300)}\n`); if (s === "guard") break; }
  }
  await sqlClient?.end({ timeout: 5 });
  if (!existsSync(join(outDir, "requests.log"))) writeFileSync(join(outDir, "requests.log"), "");
  process.exit(failed ? 1 : 0);
}

const isCliEntrypoint =
  !process.env.VITEST &&
  Boolean(process.argv[1]) &&
  pathToFileURL(resolve(process.argv[1]!)).href.toLowerCase() === import.meta.url.toLowerCase();

if (isCliEntrypoint) {
  void main();
}

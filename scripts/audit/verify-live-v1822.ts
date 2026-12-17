/**
 * Live read-only acceptance verifier for ccpatio-hub-shipping v1.8.22.
 *
 * GET/HEAD only. Never clicks Add to cart. Never writes WordPress/Woo/DB.
 * Output: reports/hub-shipping-v1822/ (+ screenshots/).
 *
 * V21-B note: Hub HMAC dynamic swatch push / wp_options overlay is server-side;
 * this verifier still proves storefront tags + native/legacy meta only (no POST).
 *
 * Usage (after Rob uploads the v1.8.22-rc1 zip):
 *   npx tsx scripts/audit/verify-live-v1822.ts
 *   npx tsx scripts/audit/verify-live-v1822.ts --html-only
 *   npx tsx scripts/audit/verify-live-v1822.ts --playwright-only
 *   npx tsx scripts/audit/verify-live-v1822.ts --limit=3
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Locator, type Page, type Route } from "playwright";
import {
  MOLDED_UNREGISTERED_LABELS,
  MOLDED_WHITE_STRIP_PRODUCT_IDS,
  W3D_SWATCH_REGISTRY,
  w3dSwatchRegistryByLabel,
} from "../../src/server/shipping/w3d-swatch-registry-v1821";

const ROOT = process.cwd();
const LIVE = "https://www.ccpatio.com";
const OUT_DIR = join(ROOT, "reports", "hub-shipping-v1822");
const SHOT_DIR = join(OUT_DIR, "screenshots");
const AUDIT_52 = join(ROOT, "reports", "hub-shipping-v1819", "live-v1818-audit-52pdp.json");
const OUT_JSON = join(OUT_DIR, "live-v1822-acceptance.json");
const OUT_MATRIX = join(OUT_DIR, "live-52pdp-apf-swatch-matrix.json");

const BUILD_META = "1.8.22-airgap-a2-ux-polish";
const REQUIRED_TAG_IDS = [
  "ccpatio-legacy-w3d-swatch-guard",
  "ccpatio-v1816-ux-polish-css",
  "ccpatio-v1816-ux-polish",
] as const;

const POISON_TEXTURE_RE = /metallic_single_map|fabric_seamless_1024_lowcontrast/i;

export const ROUND_DAYBED_WOO_ID = 30749;
const PLAYWRIGHT_FOCUS_IDS = [27660, ROUND_DAYBED_WOO_ID, 30852, 30777] as const;
const PACE_MS = 900;

const REGISTRY_BY_LABEL = w3dSwatchRegistryByLabel();
const ALLOWED_LABELS = new Set([
  ...W3D_SWATCH_REGISTRY.map((r) => r.label),
  ...MOLDED_UNREGISTERED_LABELS,
]);

type CacheHeaderSnap = {
  "cf-cache-status"?: string;
  "cf-apo-via"?: string;
  "x-litespeed-cache"?: string;
  age?: string;
};

type AuditRow = {
  id: number;
  slug: string;
  commerceMode?: string;
  w3dEnabledMeta?: string;
};

type HtmlGateRow = {
  id: number;
  slug: string;
  url: string;
  status: number | null;
  buildMeta: string;
  w3dMode: string;
  tags: Record<(typeof REQUIRED_TAG_IDS)[number], boolean>;
  tagCounts: Record<(typeof REQUIRED_TAG_IDS)[number], number>;
  tagCount: number;
  isNative: boolean;
  isLegacy: boolean;
  hubScriptForbiddenHits: number;
  nitroHeaders: Record<string, string>;
  cacheHeaders: CacheHeaderSnap;
  pvEnqueued: boolean;
  htmlFetchRetried: boolean;
  w3dEnabledMeta: string;
  commerceMode: string;
  swatches: Array<{
    fieldLabel: string;
    target: string;
    label: string;
    hires: string;
    scale: string;
  }>;
  moldedWhiteOk: boolean | null;
  error?: string;
};

function countTagId(html: string, id: string): number {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`id=["']${escaped}["']`, "gi");
  return (html.match(re) ?? []).length;
}

/** Count W3DViewer / applySwatchTexture inside Hub #ccpatio-* script blocks only. */
function countForbiddenInCcpatioScripts(html: string): number {
  const blocks = html.match(/<script[^>]*\bid=["']ccpatio-[^"']+["'][^>]*>[\s\S]*?<\/script>/gi) ?? [];
  let hits = 0;
  for (const b of blocks) {
    hits += (b.match(/W3DViewer/g) ?? []).length;
    hits += (b.match(/applySwatchTexture/g) ?? []).length;
  }
  return hits;
}

function argFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function argValue(name: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : "";
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function sha256(s: string | Buffer): string {
  return createHash("sha256").update(s).digest("hex");
}

function loadProducts(): AuditRow[] {
  if (!existsSync(AUDIT_52)) throw new Error(`Missing 52-PDP audit: ${AUDIT_52}`);
  const doc = JSON.parse(readFileSync(AUDIT_52, "utf8")) as { rows: AuditRow[] };
  const byId = new Map<number, AuditRow>();
  for (const r of doc.rows) {
    if (!byId.has(r.id)) {
      byId.set(r.id, {
        id: r.id,
        slug: r.slug,
        commerceMode: r.commerceMode,
        w3dEnabledMeta: r.w3dEnabledMeta,
      });
    }
  }
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

function pickNitroHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    if (key.toLowerCase().startsWith("x-nitro")) out[key.toLowerCase()] = value;
  });
  return out;
}

function pickCacheHeaders(headers: Headers): CacheHeaderSnap {
  return {
    "cf-cache-status": headers.get("cf-cache-status") ?? undefined,
    "cf-apo-via": headers.get("cf-apo-via") ?? undefined,
    "x-litespeed-cache": headers.get("x-litespeed-cache") ?? undefined,
    age: headers.get("age") ?? undefined,
  };
}

function cacheHitServesStaleBuild(snap: CacheHeaderSnap, buildMeta: string): boolean {
  if (buildMeta === BUILD_META) return false;
  const cf = (snap["cf-cache-status"] || "").toUpperCase();
  const ls = (snap["x-litespeed-cache"] || "").toLowerCase();
  const age = Number(snap.age || "0");
  const cacheHit =
    cf === "HIT" ||
    ls === "hit" ||
    (age > 0 && cf !== "MISS" && cf !== "BYPASS" && cf !== "DYNAMIC" && cf !== "EXPIRED");
  return cacheHit;
}

function pvEnqueuedFromHtml(html: string): boolean {
  return /pv-wc-3d-variation-viewer\/assets\/js/i.test(html);
}

function parseSwatches(html: string): HtmlGateRow["swatches"] {
  const out: HtmlGateRow["swatches"] = [];
  const re =
    /<[^>]*class="[^"]*wapf-swatch--image[^"]*"[^>]*>[\s\S]*?<input([^>]+)>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const attrs = m[1] || "";
    const get = (name: string) => {
      const hit = attrs.match(new RegExp(`${name}=["']([^"']*)["']`, "i"));
      return hit?.[1] ?? "";
    };
    const label = get("data-wapf-label") || get("value");
    if (!label) continue;
    out.push({
      fieldLabel: "",
      target: "",
      label,
      hires: get("data-w3d-hires"),
      scale: get("data-w3d-scale") || get("data-w3d-texture-scale"),
    });
  }
  const wrapRe =
    /data-wapf-label=["']([^"']+)["'][^>]*data-w3d-hires=["']([^"']*)["']/gi;
  while ((m = wrapRe.exec(html))) {
    const label = m[1]!;
    if (out.some((s) => s.label === label && s.hires === (m![2] || ""))) continue;
    out.push({
      fieldLabel: "",
      target: "",
      label,
      hires: m[2] || "",
      scale: "",
    });
  }
  return out;
}

function moldedWhiteClean(html: string, productId: number): boolean {
  if (!(MOLDED_WHITE_STRIP_PRODUCT_IDS as readonly number[]).includes(productId)) return true;
  const whiteBlocks = html.match(
    /data-wapf-label=["']White["'][^>]*>|<[^>]*data-wapf-label=["']White["'][^>]*>/gi,
  );
  if (!whiteBlocks) return true;
  return !whiteBlocks.some(
    (b) => /data-w3d-hires=/.test(b) || /data-w3d-scale=/.test(b) || /data-w3d-texture-scale=/.test(b),
  );
}

async function fetchPdpHtml(slug: string, nocache: number): Promise<{
  status: number;
  html: string;
  nitroHeaders: Record<string, string>;
  cacheHeaders: CacheHeaderSnap;
}> {
  const url = `${LIVE}/product/${slug}/?nocache=${nocache}`;
  const res = await fetch(url, {
    method: "GET",
    redirect: "follow",
    headers: {
      "user-agent":
        "Mozilla/5.0 (compatible; CCPatio-Hub-v1822-acceptance/1.0; +https://hub.ccpatio.com)",
      accept: "text/html",
      "cache-control": "no-cache",
      pragma: "no-cache",
    },
  });
  const html = await res.text();
  return {
    status: res.status,
    html,
    nitroHeaders: pickNitroHeaders(res.headers),
    cacheHeaders: pickCacheHeaders(res.headers),
  };
}

function fillHtmlRowFromHtml(row: HtmlGateRow, html: string, p: AuditRow): void {
  const meta = html.match(
    /<meta[^>]+name=["']x-ccpatio-hub-build["'][^>]+content=["']([^"']+)["']/i,
  );
  row.buildMeta = meta?.[1] ?? "";
  const mode = html.match(
    /<meta[^>]+name=["']x-ccpatio-w3d-mode["'][^>]+content=["']([^"']+)["']/i,
  );
  row.w3dMode = mode?.[1] ?? "";
  row.isNative = row.w3dMode === "native";
  row.isLegacy = row.w3dMode.startsWith("legacy");
  for (const id of REQUIRED_TAG_IDS) {
    const n = countTagId(html, id);
    row.tagCounts[id] = n;
    row.tags[id] = n === 1;
  }
  row.hubScriptForbiddenHits = countForbiddenInCcpatioScripts(html);
  row.tagCount = REQUIRED_TAG_IDS.reduce((acc, t) => acc + row.tagCounts[t], 0);
  row.swatches = parseSwatches(html);
  row.moldedWhiteOk = moldedWhiteClean(html, p.id);
  row.pvEnqueued = pvEnqueuedFromHtml(html);
}

async function rawHtmlGate(products: AuditRow[]): Promise<HtmlGateRow[]> {
  const rows: HtmlGateRow[] = [];
  for (const p of products) {
    const url = `${LIVE}/product/${p.slug}/`;
    const row: HtmlGateRow = {
      id: p.id,
      slug: p.slug,
      url,
      status: null,
      buildMeta: "",
      w3dMode: "",
      tags: Object.fromEntries(REQUIRED_TAG_IDS.map((id) => [id, false])) as HtmlGateRow["tags"],
      tagCounts: Object.fromEntries(REQUIRED_TAG_IDS.map((id) => [id, 0])) as HtmlGateRow["tagCounts"],
      tagCount: 0,
      isNative: false,
      isLegacy: false,
      hubScriptForbiddenHits: 0,
      nitroHeaders: {},
      cacheHeaders: {},
      pvEnqueued: false,
      htmlFetchRetried: false,
      w3dEnabledMeta: String(p.w3dEnabledMeta ?? ""),
      commerceMode: String(p.commerceMode ?? ""),
      swatches: [],
      moldedWhiteOk: null,
    };
    try {
      await sleep(PACE_MS + Math.floor(Math.random() * 250));
      let nocache = Date.now();
      let fetched = await fetchPdpHtml(p.slug, nocache);
      row.status = fetched.status;
      row.nitroHeaders = fetched.nitroHeaders;
      row.cacheHeaders = fetched.cacheHeaders;
      fillHtmlRowFromHtml(row, fetched.html, p);
      if (cacheHitServesStaleBuild(row.cacheHeaders, row.buildMeta)) {
        row.htmlFetchRetried = true;
        nocache = Date.now();
        fetched = await fetchPdpHtml(p.slug, nocache);
        row.status = fetched.status;
        row.nitroHeaders = fetched.nitroHeaders;
        row.cacheHeaders = fetched.cacheHeaders;
        fillHtmlRowFromHtml(row, fetched.html, p);
      }
      console.log(
        `[html] #${p.id} ${p.slug} status=${row.status} build=${row.buildMeta || "(none)"} ` +
          `mode=${row.w3dMode || "(none)"} cf=${row.cacheHeaders["cf-cache-status"] || "-"} ` +
          `pv=${row.pvEnqueued} retried=${row.htmlFetchRetried} ` +
          `counts=${REQUIRED_TAG_IDS.map((t) => `${t.split("-").pop()}:${row.tagCounts[t]}`).join(",")} ` +
          `swatches=${row.swatches.length}`,
      );
    } catch (e) {
      row.error = e instanceof Error ? e.message : String(e);
      console.log(`[html] #${p.id} ${p.slug} ERR=${row.error}`);
    }
    rows.push(row);
  }
  return rows;
}

async function urlGate(): Promise<Array<{ url: string; status: number | null; type: string; ok: boolean }>> {
  const out: Array<{ url: string; status: number | null; type: string; ok: boolean }> = [];
  for (const row of W3D_SWATCH_REGISTRY) {
    await sleep(120);
    try {
      const res = await fetch(row.url, { method: "HEAD", redirect: "follow" });
      const type = res.headers.get("content-type") || "";
      const ok = res.status === 200 && type.startsWith("image/");
      out.push({ url: row.url, status: res.status, type, ok });
      if (!ok) console.log(`[url] FAIL ${row.label} ${res.status} ${type}`);
    } catch (e) {
      out.push({
        url: row.url,
        status: null,
        type: e instanceof Error ? e.message : String(e),
        ok: false,
      });
    }
  }
  return out;
}

/** Any GET/HEAD that would add to cart (e.g. `?add-to-cart=30749`) is a write in disguise. */
export const ADD_TO_CART_QUERY_RE = /[?&]add-to-cart=/i;

/** Benign Woo cart-fragment refresh (POST) — read-only; must not trip hubErrors via abort. */
export const WC_AJAX_CART_FRAGMENTS_RE = /[?&]wc-ajax=get_refreshed_fragments(?:&|$)/i;

export function isFirewallBlocked(method: string, url: string): boolean {
  const m = method.toUpperCase();
  if (ADD_TO_CART_QUERY_RE.test(url)) return true;
  if (m === "GET" || m === "HEAD") return false;
  // Allow Woo's background cart-fragment POST so the theme never surfaces
  // bare `TypeError: Failed to fetch` from our own blockedbyclient abort.
  if (WC_AJAX_CART_FRAGMENTS_RE.test(url)) return false;
  return true;
}

async function abortNonGet(route: Route): Promise<void> {
  const req = route.request();
  if (!isFirewallBlocked(req.method(), req.url())) return route.continue();
  return route.abort("blockedbyclient");
}

/** Field-label fallbacks for #30749; `\s*` tolerates leading HTML whitespace in WAPF labels. */
export const ROUND_DAYBED_CUSHION_LABEL_RE = /^\s*(Fabric|Cushion)\b/i;
export const ROUND_DAYBED_PILLOW_LABEL_RE = /^\s*Pillow\b/i;
const NOT_PILLOW_RE = /\bPillow\b/i;

/**
 * #30749 cushion/pillow locator. Prefers PrimeView's explicit target wrappers, then
 * falls back to WAPF field containers by label. Pillow takes the second swatch when
 * present so the click changes the default selection. Returns null on a miss.
 */
async function pickRoundDaybedSwatch(page: Page, kind: "cushion" | "pillow"): Promise<Locator | null> {
  const candidates: Locator[] = [];
  if (kind === "cushion") {
    candidates.push(page.locator(".w3d-target-cushion .wapf-swatch--image:visible"));
    candidates.push(
      page
        .locator(".wapf-field-container")
        .filter({ has: page.locator(".wapf-field-label, .wapf-label").filter({ hasText: ROUND_DAYBED_CUSHION_LABEL_RE }) })
        .filter({ hasNot: page.locator(".wapf-field-label, .wapf-label").filter({ hasText: NOT_PILLOW_RE }) })
        .filter({ hasNot: page.locator(".w3d-target-pillow, .w3d-target-pillows") })
        .locator(".wapf-swatch--image:visible"),
    );
  } else {
    candidates.push(
      page.locator(
        ".w3d-target-pillows .wapf-swatch--image:visible, .w3d-target-pillow .wapf-swatch--image:visible",
      ),
    );
    candidates.push(
      page
        .locator(".wapf-field-container")
        .filter({ has: page.locator(".wapf-field-label, .wapf-label").filter({ hasText: ROUND_DAYBED_PILLOW_LABEL_RE }) })
        .locator(".wapf-swatch--image:visible"),
    );
  }
  for (const set of candidates) {
    const count = await set.count().catch(() => 0);
    if (count === 0) continue;
    if (kind === "pillow" && count > 1) return set.nth(1);
    return set.first();
  }
  return null;
}

async function installFirewall(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const isBlockedAddToCart = (el: Element | null) =>
      !!el?.closest?.(
        'button[name="add-to-cart"], .single_add_to_cart_button, a[href*="add-to-cart"], .add_to_cart_button',
      );
    document.addEventListener(
      "submit",
      (ev) => {
        const t = ev.target as Element | null;
        if (t?.closest?.("form.cart, form.variations_form")) {
          ev.preventDefault();
          ev.stopPropagation();
        }
      },
      true,
    );
    document.addEventListener(
      "click",
      (ev) => {
        const t = ev.target as Element | null;
        if (isBlockedAddToCart(t)) {
          ev.preventDefault();
          ev.stopPropagation();
        }
      },
      true,
    );
  });
}

/** WAPF (free or `-extended` directory) plugin script path. */
const WAPF_PLUGIN_PATH_RE = /\/wp-content\/plugins\/advanced-product-fields-for-woocommerce(-extended)?\//i;

/** First stack frame (`at …` line); falls back to the first line that names a URL. */
function topStackFrame(message: string, stack?: string): string {
  const lines = `${stack || ""}\n${message}`.split(/\r?\n/).map((l) => l.trim());
  return lines.find((l) => /^at\s/.test(l)) ?? lines.find((l) => /https?:\/\//.test(l)) ?? "";
}

function isThirdPartyPageError(message: string, stack?: string): boolean {
  const blob = `${message}\n${stack || ""}`;
  // WAPF 3.5.1 frontend.min.js image-load TypeError on #30749: third-party when WAPF's own
  // code is the throwing (top) frame. A Hub inline script that merely calls through WAPF stays a hubError.
  if (WAPF_PLUGIN_PATH_RE.test(topStackFrame(message, stack))) return true;
  // Bare fetch failures are almost always the harness firewall aborting non-GET
  // XHRs (cart-fragments / theme ajax). Do not count them as hubErrors.
  if (/^(TypeError:\s*)?Failed to fetch$/i.test(message.trim())) return true;
  if (/Failed to fetch/i.test(blob) && /blockedbyclient|net::ERR_FAILED|AbortError/i.test(blob)) {
    return true;
  }
  if (/podium\.com|mind-flayer\.podium/i.test(blob)) return true;
  if (/NitroPack/i.test(blob) && /Failed to fetch/i.test(blob) && /heartbeat/i.test(blob)) return true;
  if (/Failed to fetch/i.test(blob) && /nitro/i.test(blob)) return true;
  if (/\boaiq\b/i.test(blob)) return true;
  if (/google-analytics|googletagmanager|gtag\/|gtm\.js|facebook\.net|fbevents|hotjar|clarity\.ms|doubleclick|tiktok|klaviyo|pinimg|bat\.bing|cdn-cgi\/rum/i.test(blob)) {
    return true;
  }
  if (/analytics/i.test(blob) && !/ccpatio|w3d|wapf/i.test(blob)) return true;
  return false;
}

type ApplyLog = { textureUrl: string; scale: number | null; materialName: string; raw: string };

type PwResult = {
  id: number;
  slug: string;
  ua: "desktop" | "mobile";
  hubErrors: string[];
  thirdPartyErrors: string[];
  /** @deprecated Prefer hubErrors for gate failures; union of hub + third-party for telemetry. */
  pageErrors: string[];
  applyLogs: ApplyLog[];
  clicksTested: number;
  applyPerClick: number[];
  swatchClickIssues: string[];
  w3dReady: boolean;
  guardAbsentNative: boolean | null;
  hubW3dViewerCalls: number;
  pillowIsolation: { pillowLogged: boolean; cushionAfterPillow: boolean } | null;
  mobileGallery: { skipped?: string } | null;
  screenshots: string[];
  error?: string;
};

function parseApplyLog(text: string): ApplyLog | null {
  if (!/Applying swatch texture:/i.test(text)) return null;
  const url =
    text.match(/https?:\/\/[^\s"']+/i)?.[0] ||
    text.match(/textureUrl[=:]\s*["']?([^\s"']+)/i)?.[1] ||
    "";
  const scaleHit = text.match(/scale[=:]\s*([0-9.]+)/i);
  const mat =
    text.match(/material(?:Name)?[=:]\s*["']?([A-Za-z0-9_ -]+)/i)?.[1] ||
    text.match(/\b(Pillow|Cushion|Frame|Top)\b/)?.[1] ||
    "";
  return {
    textureUrl: url,
    scale: scaleHit ? Number(scaleHit[1]) : null,
    materialName: mat.trim(),
    raw: text,
  };
}

async function waitFor3dReady(page: Page): Promise<boolean> {
  try {
    await page.waitForFunction(
      `(() => {
        if (!window.W3DViewer) return false;
        const bootMarker = document.querySelector('[data-w3d-booted]');
        const canvas = document.querySelector(
          bootMarker
            ? '[data-w3d-booted] canvas, .w3d-viewer--product-gallery[data-w3d-booted] canvas, .w3d-viewer--product-gallery canvas'
            : '.w3d-viewer--product-gallery canvas, [data-w3d-config] canvas',
        );
        if (!canvas) return false;
        const r = canvas.getBoundingClientRect();
        const cs = getComputedStyle(canvas);
        const visible =
          cs.display !== 'none' &&
          cs.visibility !== 'hidden' &&
          Number(cs.opacity) > 0 &&
          r.width > 40 &&
          r.height > 40;
        return visible;
      })()`,
      null,
      { timeout: 30_000 },
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Park the swatch in the unobstructed viewport band:
 *   top ≥ stickyBottom + 24 (mobile: ≥ max(stickyBottom + 24, 460)), bottom ≤ innerHeight − 60.
 * stickyBottom = lowest bottom edge of any fixed/sticky layer that horizontally overlaps the
 * swatch — Desktop 1440×900: Elementor sticky header (`DIV.e-con-inner`); Mobile 390×844:
 * PrimeView's sticky hero (`IMG.wp-post-image`). Re-measured after every scroll step because
 * sticky headers shrink / heroes pin once the page scrolls.
 */
async function scrollSwatchClearOfGallery(page: Page, locator: Locator): Promise<void> {
  await locator.evaluate(async (el) => {
    const swatch =
      (el.closest(".wapf-swatch--image") as HTMLElement | null) || (el as HTMLElement);
    const frame = () => new Promise<void>((res) => requestAnimationFrame(() => res()));
    const isPinned = (node: Element): boolean => {
      for (let n: Element | null = node, d = 0; n && d < 10; n = n.parentElement, d++) {
        const pos = getComputedStyle(n).position;
        if (pos === "fixed" || pos === "sticky") return true;
      }
      return false;
    };
    const stickyBottom = (): number => {
      const sw = swatch.getBoundingClientRect();
      let bottom = 0;
      const cands = document.querySelectorAll(
        "DIV.e-con-inner, IMG.wp-post-image, header, .elementor-sticky--active, .site-header, #masthead, .woocommerce-product-gallery",
      );
      for (const c of Array.from(cands)) {
        if (c === swatch || c.contains(swatch) || !isPinned(c)) continue;
        const r = c.getBoundingClientRect();
        if (r.height < 2 || r.bottom <= 0 || r.top >= window.innerHeight * 0.75) continue;
        if (r.right <= sw.left || r.left >= sw.right) continue; // not over the swatch column
        bottom = Math.max(bottom, r.bottom);
      }
      return bottom;
    };
    const mobile = window.innerWidth < 768;
    for (let i = 0; i < 8; i++) {
      const sb = stickyBottom();
      const yMin = mobile ? Math.max(sb + 24, 460) : sb + 24;
      const yMax = window.innerHeight - 60;
      const r = swatch.getBoundingClientRect();
      if (r.top >= yMin && r.bottom <= yMax) break;
      // Swatch taller than the band → pin its top to yMin; otherwise centre it in the band.
      const targetTop = r.height >= yMax - yMin ? yMin : yMin + (yMax - yMin - r.height) / 2;
      window.scrollBy(0, Math.round(r.top - targetTop));
      await frame();
      await frame();
    }
  });
  await page.waitForTimeout(120);
}

async function clickSwatchHitTested(page: Page, locator: Locator): Promise<string | null> {
  await locator.scrollIntoViewIfNeeded({ timeout: 8000 }).catch(() => undefined);
  await scrollSwatchClearOfGallery(page, locator);
  const occluded = await locator.evaluate((el) => {
    const swatch =
      (el.closest(".wapf-swatch--image") as HTMLElement | null) || (el as HTMLElement);
    // No re-scroll here: scrollSwatchClearOfGallery already parked the swatch in the clear band.
    const r = swatch.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return "zero-size swatch";
    const x = Math.min(window.innerWidth - 2, Math.max(1, r.left + r.width / 2));
    const y = Math.min(window.innerHeight - 2, Math.max(1, r.top + r.height / 2));
    const hit = document.elementFromPoint(x, y);
    if (!hit) return "occluded by (none)";
    if (swatch === hit || swatch.contains(hit)) return null;
    const swatchAncestor = hit.closest?.(".wapf-swatch--image");
    if (swatchAncestor === swatch) return null;
    const zoom = hit.closest?.(".zoomImg");
    if (zoom) {
      const cls = String(zoom.className || "zoomImg").split(/\s+/)[0] || "zoomImg";
      return `occluded by ${zoom.tagName}.${cls}`;
    }
    const tag = hit.tagName;
    const cls = String(hit.className || "").split(/\s+/).filter(Boolean)[0] || "(no-class)";
    return `occluded by ${tag}.${cls}`;
  });
  if (occluded) return occluded;
  await locator.click({ force: false, timeout: 20_000 });
  return null;
}

/**
 * Multi-tier WAPF PDPs (#30749 Round Daybed etc.): expand the Premium Sunbrella radio
 * for Fabric/Cushion and Pillow so the image-swatch grids are visible before isolation.
 */
async function expandPremiumSunbrellaTiers(page: Page): Promise<void> {
  await page.evaluate(`(() => {
    const fields = Array.from(document.querySelectorAll('.wapf-field-container'));
    const heading = (f) =>
      ((f.querySelector('.wapf-field-label,.wapf-label,label') || f).textContent || '')
        .replace(/\\s+/g, ' ')
        .trim();
    const expandIn = (field) => {
      if (!field) return;
      const radios = Array.from(field.querySelectorAll('input[type=radio]'));
      const sun = radios.find((r) =>
        /premium\\s*sunbrella|sunbrella/i.test(
          r.getAttribute('data-wapf-label') || r.value || r.parentElement?.textContent || '',
        ),
      );
      if (!sun) return;
      if (!sun.checked) {
        sun.checked = true;
        sun.dispatchEvent(new Event('input', { bubbles: true }));
        sun.dispatchEvent(new Event('change', { bubbles: true }));
        if (window.jQuery) window.jQuery(sun).trigger('change');
        try { sun.click(); } catch (e) {}
      }
    };
    let fabric = null;
    let pillow = null;
    for (const f of fields) {
      const h = heading(f);
      if (!fabric && /^\\s*(Fabric|Cushion)\\b/i.test(h) && !/Pillow/i.test(h)) fabric = f;
      if (!pillow && /^\\s*Pillow\\b/i.test(h)) pillow = f;
    }
    // Also expand nested tier radios that sit above the swatch grids.
    for (const f of fields) {
      const h = heading(f);
      if (/Premium Sunbrella|Fabric Tier|Cushion Fabric|Pillow Fabric/i.test(h)) expandIn(f);
    }
    expandIn(fabric);
    expandIn(pillow);
    // Click visible "Premium Sunbrella" labels as a last resort (collapsed accordion/tier).
    for (const el of Array.from(document.querySelectorAll('label, .wapf-swatch'))) {
      const t = (el.textContent || '').replace(/\\s+/g, ' ').trim();
      if (/^Premium Sunbrella/i.test(t)) {
        try { el.click(); } catch (e) {}
      }
    }
  })()`);
  await page.waitForTimeout(600);
}

async function playwrightProbe(
  browser: Browser,
  product: AuditRow,
  ua: "desktop" | "mobile",
  expectNative: boolean,
): Promise<PwResult> {
  const url = `${LIVE}/product/${product.slug}/?nocache=${Date.now()}`;
  const result: PwResult = {
    id: product.id,
    slug: product.slug,
    ua,
    hubErrors: [],
    thirdPartyErrors: [],
    pageErrors: [],
    applyLogs: [],
    clicksTested: 0,
    applyPerClick: [],
    swatchClickIssues: [],
    w3dReady: false,
    guardAbsentNative: null,
    hubW3dViewerCalls: 0,
    pillowIsolation: null,
    mobileGallery: null,
    screenshots: [],
  };
  const ctx = await browser.newContext(
    ua === "mobile"
      ? {
          viewport: { width: 390, height: 844 },
          userAgent:
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
          isMobile: true,
          hasTouch: true,
        }
      : {
          viewport: { width: 1440, height: 900 },
          userAgent:
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        },
  );
  await ctx.route("**/*", abortNonGet);
  const page = await ctx.newPage();
  await page.addInitScript({
    content: "globalThis.__name=globalThis.__name||function(f){return f};",
  });
  await installFirewall(page);
  page.on("pageerror", (err) => {
    const msg = err.message || String(err);
    const stack = err.stack || "";
    if (/verifier-origin|CCPatio-Hub-v1822/i.test(msg)) return;
    if (isThirdPartyPageError(msg, stack)) {
      result.thirdPartyErrors.push(msg);
    } else {
      result.hubErrors.push(msg);
    }
    result.pageErrors = [...result.hubErrors, ...result.thirdPartyErrors];
  });
  page.on("console", (msg) => {
    const text = msg.text();
    const parsed = parseApplyLog(text);
    if (parsed) result.applyLogs.push(parsed);
    if (/W3DViewer/i.test(text) && /ccpatio|hub/i.test(text)) result.hubW3dViewerCalls += 1;
  });

  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90_000 });
    await page.waitForTimeout(1_200);

    const shot = async (label: string) => {
      const file = join(SHOT_DIR, `${product.id}-${ua}-${label}.png`);
      await page.screenshot({ path: file, fullPage: false });
      result.screenshots.push(file.replace(/\\/g, "/"));
    };
    await shot("load");

    if (expectNative) {
      result.guardAbsentNative = (await page.locator("#ccpatio-legacy-w3d-swatch-guard").count()) === 0;
    }

    if (ua === "mobile") {
      const thumbs = page.locator(".flex-control-thumbs");
      const thumbsVisible = (await thumbs.count()) > 0 && (await thumbs.first().isVisible().catch(() => false));
      if (!thumbsVisible) {
        const next = page.locator(".flex-direction-nav .flex-next");
        const view3d = page.locator(".cc-v1816-view-3d-btn, .ccpatio-mobile-3d-toggle");
        if ((await next.count()) > 0 && (await next.first().isVisible().catch(() => false))) {
          await next.first().click({ force: false }).catch(() => undefined);
        } else if ((await page.locator(".flex-viewport").count()) > 0) {
          const box = await page.locator(".flex-viewport").first().boundingBox();
          if (box) {
            await page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2);
            await page.mouse.down();
            await page.mouse.move(box.x + box.width * 0.2, box.y + box.height / 2, { steps: 8 });
            await page.mouse.up();
          }
        } else if ((await view3d.count()) > 0 && (await view3d.first().isVisible().catch(() => false))) {
          await view3d.first().click({ force: false }).catch(() => undefined);
        } else {
          result.mobileGallery = { skipped: "no-visible-mobile-gallery-control" };
        }
      }
    }

    result.w3dReady = await waitFor3dReady(page);

    const swatches = page.locator(".wapf-swatch--image");
    const n = Math.min(await swatches.count(), 3);
    for (let i = 0; i < n; i++) {
      const before = result.applyLogs.length;
      const loc = swatches.nth(i);
      const issue = await clickSwatchHitTested(page, loc);
      if (issue) result.swatchClickIssues.push(`swatch[${i}]: ${issue}`);
      await page.waitForTimeout(800);
      const delta = result.applyLogs.length - before;
      result.clicksTested += 1;
      result.applyPerClick.push(delta);
    }

    if (product.id === ROUND_DAYBED_WOO_ID) {
      await expandPremiumSunbrellaTiers(page);
      let cushion = await pickRoundDaybedSwatch(page, "cushion");
      let pillow = await pickRoundDaybedSwatch(page, "pillow");
      if (!cushion || !pillow) {
        // Tier radio may gate visibility — expand again after a short settle.
        await expandPremiumSunbrellaTiers(page);
        cushion = cushion ?? (await pickRoundDaybedSwatch(page, "cushion"));
        pillow = pillow ?? (await pickRoundDaybedSwatch(page, "pillow"));
      }
      if (cushion && pillow) {
        const cIssue = await clickSwatchHitTested(page, cushion);
        if (cIssue) result.swatchClickIssues.push(`cushion: ${cIssue}`);
        await page.waitForTimeout(700);
        const afterCushion = result.applyLogs.length;
        const pIssue = await clickSwatchHitTested(page, pillow);
        if (pIssue) result.swatchClickIssues.push(`pillow: ${pIssue}`);
        await page.waitForTimeout(900);
        const after = result.applyLogs.slice(afterCushion);
        const pillowLogged = after.some((l) => /pillow/i.test(l.materialName) || /pillow/i.test(l.raw));
        const cushionAfterPillow = after.some(
          (l) => /cushion/i.test(l.materialName) && !/pillow/i.test(l.materialName),
        );
        result.pillowIsolation = { pillowLogged, cushionAfterPillow };
      }
    }
  } catch (e) {
    result.error = e instanceof Error ? e.message : String(e);
  } finally {
    await ctx.close().catch(() => undefined);
  }
  return result;
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  mkdirSync(SHOT_DIR, { recursive: true });

  const htmlOnly = argFlag("html-only");
  const pwOnly = argFlag("playwright-only");
  const limit = Number(argValue("limit") || "0");
  let products = loadProducts();
  if (limit > 0) products = products.slice(0, limit);

  let htmlRows: HtmlGateRow[] = [];
  if (!pwOnly) htmlRows = await rawHtmlGate(products);

  const urlRows = pwOnly ? [] : await urlGate();

  const matrix = htmlRows.flatMap((r) =>
    r.swatches.map((s) => ({
      id: r.id,
      slug: r.slug,
      fieldLabel: s.fieldLabel,
      target: s.target,
      label: s.label,
      hires: s.hires,
      scale: s.scale,
    })),
  );
  writeFileSync(OUT_MATRIX, JSON.stringify({ generatedAt: new Date().toISOString(), rows: matrix }, null, 2));

  const modeFamilies = new Set(
    htmlRows.map((r) => (r.isNative ? "native" : r.isLegacy ? "legacy" : r.w3dMode || "unknown")),
  );
  const allNative = htmlRows.length > 0 && htmlRows.every((r) => r.isNative);
  const pwRows: PwResult[] = [];
  if (!htmlOnly) {
    const focus = products.filter((p) => (PLAYWRIGHT_FOCUS_IDS as readonly number[]).includes(p.id));
    const browser = await chromium.launch({ headless: true });
    try {
      for (const ua of ["desktop", "mobile"] as const) {
        for (const p of focus) {
          await sleep(PACE_MS);
          const htmlRow = htmlRows.find((h) => h.id === p.id);
          const expectNative = htmlRow ? htmlRow.isNative : allNative;
          const row = await playwrightProbe(browser, p, ua, expectNative);
          pwRows.push(row);
          console.log(
            `[pw] ${ua} #${p.id} w3d=${row.w3dReady} clicks=${row.clicksTested} applies=${row.applyPerClick.join(",")} ` +
              `hubErr=${row.hubErrors.length} thirdErr=${row.thirdPartyErrors.length}` +
              (row.error ? ` ERR=${row.error}` : ""),
          );
        }
      }
    } finally {
      await browser.close().catch(() => undefined);
    }
  }

  const failures: string[] = [];

  if (!pwOnly) {
    if (limit === 0 && htmlRows.length !== 52) {
      failures.push(`expected 52 HTML rows, got ${htmlRows.length} (HARD FAIL)`);
    }
    const modePresent = htmlRows.filter((r) => r.w3dMode).length;
    if (modePresent !== htmlRows.length) {
      failures.push(`x-ccpatio-w3d-mode missing on ${htmlRows.length - modePresent}/${htmlRows.length}`);
    }
    if (modeFamilies.size > 1) {
      failures.push(
        `mixed w3d modes across ${htmlRows.length} PDPs (HARD FAIL): ${[...modeFamilies].join(",")}`,
      );
    }
    const buildOk = htmlRows.filter((r) => r.buildMeta === BUILD_META).length;
    if (buildOk !== htmlRows.length) {
      failures.push(`build meta ${BUILD_META} on ${buildOk}/${htmlRows.length}`);
    }

    for (const r of htmlRows) {
      const g = r.tagCounts["ccpatio-legacy-w3d-swatch-guard"];
      const css = r.tagCounts["ccpatio-v1816-ux-polish-css"];
      const polish = r.tagCounts["ccpatio-v1816-ux-polish"];
      if (r.isNative) {
        if (g !== 0) {
          failures.push(`#${r.id} native guard count=${g} want 0 (HARD FAIL)`);
        }
        if (css !== 1) {
          failures.push(`#${r.id} native css count=${css} want 1 (HARD FAIL)`);
        }
        if (polish !== 1) {
          failures.push(`#${r.id} native polish count=${polish} want 1 (HARD FAIL)`);
        }
        if (r.hubScriptForbiddenHits > 0) {
          failures.push(
            `#${r.id} native #ccpatio-* scripts contain W3DViewer/applySwatchTexture hits=${r.hubScriptForbiddenHits} (HARD FAIL)`,
          );
        }
        for (const s of r.swatches) {
          const reg = REGISTRY_BY_LABEL[s.label];
          if (reg) {
            if (s.hires && s.hires !== reg.url) {
              failures.push(`#${r.id} native hires mismatch ${s.label}`);
            }
            if (s.scale) {
              if (reg.scale == null) {
                failures.push(`#${r.id} dekton ${s.label} has scale attr`);
              } else if (Number(s.scale) !== reg.scale) {
                failures.push(`#${r.id} scale mismatch ${s.label}`);
              }
            }
          }
        }
        if (r.moldedWhiteOk === false) failures.push(`#${r.id} molded White still has hires/scale`);
      } else if (r.isLegacy) {
        if (g !== 1 || css !== 1 || polish !== 1) {
          failures.push(
            `#${r.id} legacy tag counts guard=${g} css=${css} polish=${polish} (each must be ===1 HARD FAIL)`,
          );
        }
      } else {
        failures.push(`#${r.id} unrecognized w3d mode "${r.w3dMode}" (HARD FAIL)`);
      }
      for (const s of r.swatches) {
        if (s.hires && !ALLOWED_LABELS.has(s.label)) {
          failures.push(`#${r.id} unknown image-swatch label "${s.label}"`);
        }
      }
    }

    const urlFail = urlRows.filter((u) => !u.ok).length;
    if (urlFail) failures.push(`URL gate: ${urlFail}/${urlRows.length} non-200 image/*`);
  }

  if (!htmlOnly) {
    for (const r of pwRows) {
      const htmlRow = htmlRows.find((h) => h.id === r.id);
      const expectNative = htmlRow ? htmlRow.isNative : allNative;
      if (r.clicksTested < 1) failures.push(`#${r.id} ${r.ua} no swatch click tested`);
      for (const issue of r.swatchClickIssues) {
        failures.push(`#${r.id} ${r.ua} ${issue}`);
      }
      for (let i = 0; i < r.applyPerClick.length; i++) {
        if (r.applyPerClick[i] !== 1) {
          failures.push(
            `#${r.id} ${r.ua} click ${i + 1} apply count ${r.applyPerClick[i]} (want exactly 1)`,
          );
        }
      }
      for (const log of r.applyLogs) {
        if (log.textureUrl && POISON_TEXTURE_RE.test(log.textureUrl)) {
          failures.push(`#${r.id} ${r.ua} poison texture in apply log: ${log.textureUrl}`);
        }
      }
      if (r.hubErrors.length) {
        failures.push(`#${r.id} ${r.ua} hub page errors (${r.hubErrors.length}): ${r.hubErrors.join(" | ")}`);
      }
      if (r.id === ROUND_DAYBED_WOO_ID && r.pillowIsolation === null) {
        failures.push(
          `#30749 ${r.ua} pillow isolation not exercised (cushion/pillow locator miss) (HARD FAIL)`,
        );
      }
      if (r.pillowIsolation) {
        if (!r.pillowIsolation.pillowLogged) failures.push(`#${r.id} pillow click missing Pillow log`);
        if (r.pillowIsolation.cushionAfterPillow) {
          failures.push(`#${r.id} cushion retargeted after pillow click`);
        }
      }
      if (expectNative && r.guardAbsentNative === false) {
        failures.push(`#${r.id} ${r.ua} native but guard in DOM`);
      }
      if (expectNative && r.hubW3dViewerCalls > 0) {
        failures.push(`#${r.id} ${r.ua} Hub-origin W3DViewer calls=${r.hubW3dViewerCalls}`);
      }
      if (expectNative) {
        for (const log of r.applyLogs) {
          if (!log.textureUrl) continue;
          const reg = W3D_SWATCH_REGISTRY.find((x) => x.url === log.textureUrl);
          if (reg && reg.scale != null && log.scale != null && log.scale !== reg.scale) {
            failures.push(`#${r.id} apply scale ${log.scale} != registry ${reg.scale} for ${reg.label}`);
          }
        }
      }
    }
    if (limit === 0) {
      const hasDesktop30749 = pwRows.some((r) => r.id === ROUND_DAYBED_WOO_ID && r.ua === "desktop");
      const hasMobile30749 = pwRows.some((r) => r.id === ROUND_DAYBED_WOO_ID && r.ua === "mobile");
      if (!hasDesktop30749) {
        failures.push(`#30749 desktop probe missing (HARD FAIL)`);
      }
      if (!hasMobile30749) {
        failures.push(`#30749 mobile probe missing (HARD FAIL)`);
      }
    }
  }

  const report = {
    generatedAt: new Date().toISOString(),
    live: LIVE,
    buildMetaExpected: BUILD_META,
    failures,
    htmlGate: { productCount: htmlRows.length, rows: htmlRows },
    urlGate: { count: urlRows.length, ok: urlRows.filter((u) => u.ok).length, rows: urlRows },
    playwrightGate: { focusIds: [...PLAYWRIGHT_FOCUS_IDS], rows: pwRows },
    audit52Sha256: sha256(readFileSync(AUDIT_52)),
  };
  writeFileSync(OUT_JSON, JSON.stringify(report, null, 2), "utf8");
  console.log(`[v1822] wrote ${OUT_JSON}`);

  if (failures.length) {
    console.error("[v1822] ACCEPTANCE FAILED");
    for (const f of failures) console.error(" -", f);
    process.exit(1);
  }
  if (limit > 0) {
    console.log(`[v1822] PARTIAL ACCEPTANCE OK (limit=${limit})`);
  } else {
    console.log("[v1822] ACCEPTANCE OK");
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
/**
 * v1.8.18 two-context pre-upload gate — read-only against www.ccpatio.com (Woo REST GET + public GET only).
 *
 * For every published PDP:
 *  1. renders each storefront hook of the live v1.8.16 plugin (git 43ac47e) and of the v1.8.18 working tree through
 *     scripts/ops/plugin-php-harness-v1818.php with the live meta snapshot (real PHP, one process per product);
 *  2. swaps into the live HTML only the plugin output that differs (exact v1.8.16 bytes, else by element id),
 *     runs v1.8.18's elementor/frontend/the_content filter over the Elementor single-product region, and renders
 *     PrimeView's viewer for #30777 / #27660 / #30852 from the post-self-heal _w3d_* meta;
 *  3. serves that HTML through Playwright route interception — Desktop 1440×900 (mouse) + Mobile 390×844 (touch).
 *
 *   npx dotenv -e .env.local -- npx tsx scripts/audit/verify-pre-upload-v1818.ts --php=C:\path\to\php.exe [--only=slug,slug]
 */
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { loadSentinelWooCredentialsFromHub, sentinelWooGetJson } from "../../src/server/sentinel/wooReadonly";
import { buildCcpatioHubShippingPhp, V1818_FAB_ASSETS } from "../../src/server/shipping/woo-shipping-plugin-zip";

const execFileP = promisify(execFile);
const ROOT = process.cwd();
const LIVE = "https://www.ccpatio.com";
const LIVE_PLUGIN_REF = "43ac47e";
const WORK = join(tmpdir(), "ccpatio-v1818-gate");
const OUT = join(ROOT, "reports", "hub-shipping-v1818", "gate");
const HARNESS = join(ROOT, "scripts", "ops", "plugin-php-harness-v1818.php");
const UA = "CCPatio-ReadOnly-Audit/1.0 (+GET only; v1.8.18 pre-upload gate)";
const PHP = (process.argv.find((a) => a.startsWith("--php=")) || "").slice(6) || process.env.CCPATIO_PHP_BIN || "php";
const ONLY = new Set(((process.argv.find((a) => a.startsWith("--only=")) || "").slice(7) || "").split(",").filter(Boolean));
const SELF_HEAL_IDS = [30777, 27660, 30852];
const DONOR_3D_SLUG = "ocean-coffee-table";
// Analytics / chat only. AccessiBe stays live: blocking its loader makes it throw `acsbJS is not defined`.
const THIRD_PARTY_BLOCK =
  /podium|googletagmanager|google-analytics|googleadservices|doubleclick|connect\.facebook|facebook\.net|hotjar|clarity\.ms|tiktok|pinimg|bat\.bing|klaviyo|cdn-cgi\/rum/i;
const NOISE = /podium|nitro|googletag|gtag|facebook|fbevents|hotjar|clarity|doubleclick|acsb|accessibe|cloudflare|cdn-cgi|recaptcha|klaviyo|tiktok|pinterest|bing/i;

mkdirSync(WORK, { recursive: true });
mkdirSync(OUT, { recursive: true });

type Meta = { key: string; value: unknown };
type WooProduct = {
  id: number; slug: string; name: string; sku: string; type: string; status: string; permalink: string;
  price: string; regular_price: string; short_description: string; description: string; variations: number[]; meta_data: Meta[];
};
type SnapProduct = Omit<WooProduct, "meta_data"> & { meta: Record<string, unknown> };
type Cb = { priority: number; fn: string; html: string };
type Rendered = { id: number; slug: string; wp_head: Cb[]; before_atc: Cb[]; wp_footer: Cb[]; errors: string[] };
type Swap = { hook: string; fn: string; mode: "exact" | "byId" | "insert" | "missing" | "no-anchor" | "removed" };

async function pool<T, R>(items: T[], n: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!, i);
      }
    }),
  );
  return out;
}

/* ------------------------------------------------------------------ */
/* 1. Snapshot + plugins + harness renders                             */
/* ------------------------------------------------------------------ */

async function liveSnapshot(): Promise<SnapProduct[]> {
  const conn = await loadSentinelWooCredentialsFromHub(process.env.POSTGRES_URL || "");
  const fields = "id,slug,name,sku,type,status,permalink,price,regular_price,short_description,description,variations,meta_data";
  const all: WooProduct[] = [];
  for (let page = 1; page <= 3; page++) {
    const r = await sentinelWooGetJson<WooProduct[]>(conn, `/products?status=publish&per_page=100&page=${page}&_fields=${fields}`);
    if (r.status !== 200 || !Array.isArray(r.data) || !r.data.length) break;
    all.push(...r.data);
    if (r.data.length < 100) break;
  }
  return all.map(({ meta_data, ...p }) => ({ ...p, meta: Object.fromEntries((meta_data || []).map((m) => [m.key, m.value])) }));
}

async function buildLivePluginPhp(): Promise<string> {
  const src = execFileSync("git", ["show", `${LIVE_PLUGIN_REF}:src/server/shipping/woo-shipping-plugin-zip.ts`], {
    cwd: ROOT,
    maxBuffer: 64 * 1024 * 1024,
  }).toString("utf8");
  const tsPath = join(WORK, "live-v1816-woo-shipping-plugin-zip.ts");
  writeFileSync(tsPath, src);
  const mod = (await import(pathToFileURL(tsPath).href)) as { buildCcpatioHubShippingPhp: (b: object) => string; HUB_SHIPPING_PLUGIN_VERSION: string };
  if (mod.HUB_SHIPPING_PLUGIN_VERSION !== "1.8.16") throw new Error(`${LIVE_PLUGIN_REF} is ${mod.HUB_SHIPPING_PLUGIN_VERSION}, not live 1.8.16`);
  return mod.buildCcpatioHubShippingPhp({ hubUrl: "https://hub.ccpatio.com", sharedSecret: "gate" });
}

async function harness(plugin: string, snap: string, mode: string, extra: string[]): Promise<{ products: unknown[]; errors: string[] } & Record<string, unknown>> {
  const out = join(WORK, `h-${mode}-${Math.random().toString(36).slice(2)}.json`);
  await execFileP(PHP, [HARNESS, `--plugin=${plugin}`, `--products=${snap}`, `--out=${out}`, `--mode=${mode}`, ...extra], {
    timeout: 180_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(readFileSync(out, "utf8"));
}

/* ------------------------------------------------------------------ */
/* 2. Compose the v1.8.18 page                                          */
/* ------------------------------------------------------------------ */

function diffs(v16: Cb[], v18: Cb[]): Array<{ fn: string; v16: string; v18: string }> {
  const out: Array<{ fn: string; v16: string; v18: string }> = [];
  const fns = [...new Set([...v16.map((c) => c.fn), ...v18.map((c) => c.fn)])];
  for (const fn of fns) {
    const a = v16.filter((c) => c.fn === fn).map((c) => c.html).join("");
    const b = v18.filter((c) => c.fn === fn).map((c) => c.html).join("");
    if (a !== b) out.push({ fn, v16: a, v18: b });
  }
  return out;
}

function idElements(html: string): Array<{ id: string; tag: string; full: string }> {
  return [...html.matchAll(/<(script|style)\b[^>]*\bid="([^"]+)"[^>]*>[\s\S]*?<\/\1>/g)].map((m) => ({ tag: m[1]!, id: m[2]!, full: m[0]! }));
}

function swapInto(html: string, hook: string, d: { fn: string; v16: string; v18: string }, anchor: (h: string) => number): { html: string; swap: Swap } {
  if (d.v16 && html.includes(d.v16)) {
    const i = html.indexOf(d.v16);
    return { html: html.slice(0, i) + d.v18 + html.slice(i + d.v16.length), swap: { hook, fn: d.fn, mode: d.v18 ? "exact" : "removed" } };
  }
  if (d.v16) {
    const olds = idElements(d.v16);
    const news = idElements(d.v18);
    let replaced = 0;
    let lastEnd = -1;
    const pending: string[] = [];
    for (const o of olds) {
      const n = news.find((x) => x.id === o.id);
      const m = new RegExp(`<${o.tag}\\b[^>]*\\bid="${o.id}"[^>]*>[\\s\\S]*?<\\/${o.tag}>`).exec(html);
      if (m) {
        html = html.slice(0, m.index) + (n ? n.full : "") + html.slice(m.index + m[0].length);
        lastEnd = m.index + (n ? n.full.length : 0);
        replaced++;
      } else if (n && lastEnd >= 0) {
        // The live v1.8.16 copy never reached the page (e.g. UX polish on 3D PDPs); v1.8.18 prints it after its sibling.
        html = html.slice(0, lastEnd) + n.full + html.slice(lastEnd);
        lastEnd += n.full.length;
      } else if (n) {
        pending.push(n.full);
      }
    }
    for (const n of news.filter((x) => !olds.some((o) => o.id === x.id))) pending.push(n.full);
    for (const full of pending) {
      const at = lastEnd >= 0 ? lastEnd : anchor(html);
      if (at < 0) continue;
      html = html.slice(0, at) + full + html.slice(at);
      lastEnd = at + full.length;
    }
    return { html, swap: { hook, fn: d.fn, mode: replaced ? "byId" : "missing" } };
  }
  const at = anchor(html);
  if (at < 0) return { html, swap: { hook, fn: d.fn, mode: "no-anchor" } };
  return { html: html.slice(0, at) + d.v18 + html.slice(at), swap: { hook, fn: d.fn, mode: "insert" } };
}

const headAnchor = (h: string) => h.indexOf("</head>");
const footerAnchor = (h: string) => h.lastIndexOf("</body>");
const atcAnchor = (h: string) => h.indexOf('<div class="ccpatio-conditional-dekton"');

function htmlAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function primeViewAssets(donorHtml: string) {
  const start = donorHtml.indexOf('<div id="w3d-gallery-viewer-source"');
  const err = donorHtml.indexOf("w3d-viewer__error", start);
  if (start < 0 || err < 0) throw new Error("donor PrimeView block not found");
  let pos = donorHtml.indexOf("</div>", err) + 6;
  for (let k = 0; k < 3; k++) pos = donorHtml.indexOf("</div>", pos) + 6;
  const pick = (re: RegExp) => {
    const m = re.exec(donorHtml);
    if (!m) throw new Error("donor asset missing: " + re);
    return m[0];
  };
  return {
    block: donorHtml.slice(start, pos),
    viewerJs: pick(/<script type="module" id="w3d-viewer-js"[^>]*><\/script>/),
    frontendJs: pick(/<script id="w3d-gallery-js"[^>]*><\/script>/),
    css: pick(/<link rel='stylesheet' id='w3d-frontend-css'[^>]*\/>/),
  };
}

function primeViewConfig(id: number, w3d: Record<string, string>, thumbs: Record<string, string>) {
  return {
    productId: id,
    thumbnailUrl: thumbs[w3d._w3d_thumbnail_id || ""] || "",
    modelUrl: w3d._w3d_model_url,
    modelType: w3d._w3d_model_type || "auto",
    background: w3d._w3d_background || "#f7f7f7",
    height: Number(w3d._w3d_viewer_height || 520),
    camera: String(w3d._w3d_camera_position || "").split(",").map(Number),
    baseMaterials: JSON.parse(w3d._w3d_base_materials || "{}"),
    swatchMaterial: w3d._w3d_swatch_material || "",
    materialTargets: {
      cushion: w3d._w3d_swatch_material || "",
      frame: w3d._w3d_frame_material || "",
      pillows: w3d._w3d_pillow_material || "",
      top: w3d._w3d_top_material || "",
    },
    swatchTextureScale: Number(w3d._w3d_swatch_texture_scale || 1),
  };
}

function injectPrimeView(html: string, assets: ReturnType<typeof primeViewAssets>, config: object): string {
  if (html.includes('id="w3d-gallery-viewer-source"')) return html;
  const block = assets.block.replace(/data-w3d-config="[^"]*"/, `data-w3d-config="${htmlAttr(JSON.stringify(config))}"`);
  const page = html.indexOf("<!-- #page -->");
  const blockAt = page >= 0 ? page + "<!-- #page -->".length : footerAnchor(html);
  html = html.slice(0, blockAt) + block + html.slice(blockAt);
  if (!html.includes("id='w3d-frontend-css'")) html = html.replace("</head>", `${assets.css}\n</head>`);
  const bodyEnd = footerAnchor(html);
  return html.slice(0, bodyEnd) + assets.viewerJs + assets.frontendJs + html.slice(bodyEnd);
}

/* ------------------------------------------------------------------ */
/* 3. Browser checks                                                    */
/* ------------------------------------------------------------------ */

const FAB_THUMBS = Object.fromEntries(Object.entries(V1818_FAB_ASSETS).map(([sku, a]) => [sku, a.thumb]));
const FAB_TEXTURES = Object.fromEntries(Object.entries(V1818_FAB_ASSETS).map(([sku, a]) => [sku, a.texture]));

type PageResult = Record<string, unknown> & { slug: string; id: number; context: string };

async function newContext(browser: Browser, kind: "desktop" | "mobile", pages: Map<string, string>): Promise<BrowserContext> {
  const ctx =
    kind === "desktop"
      ? await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
      : await browser.newContext({
          viewport: { width: 390, height: 844 },
          deviceScaleFactor: 3,
          isMobile: true,
          hasTouch: true,
          userAgent:
            "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
        });
  await ctx.route("**/*", async (route) => {
    const req = route.request();
    const url = req.url();
    if (req.resourceType() === "document" && url.startsWith(`${LIVE}/product/`)) {
      const slug = url.slice(`${LIVE}/product/`.length).split(/[/?#]/)[0]!;
      const html = pages.get(slug);
      if (html) return route.fulfill({ status: 200, contentType: "text/html; charset=UTF-8", body: html });
    }
    if (THIRD_PARTY_BLOCK.test(url)) {
      const type = req.resourceType();
      return route.fulfill({ status: 200, contentType: type === "script" ? "application/javascript" : "text/plain", body: "" });
    }
    return route.continue();
  });
  return ctx;
}

async function openPage(ctx: BrowserContext, slug: string) {
  const page = await ctx.newPage();
  const consoleErrors: Array<{ t: number; text: string }> = [];
  const pageErrors: Array<{ t: number; text: string }> = [];
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push({ t: Date.now(), text: m.text().slice(0, 300) });
  });
  page.on("pageerror", (e) => pageErrors.push({ t: Date.now(), text: String(e && e.message).slice(0, 300) }));
  await page.goto(`${LIVE}/product/${slug}/?v1818gate=${Date.now()}`, { waitUntil: "domcontentloaded", timeout: 90_000 });
  await page.waitForLoadState("load", { timeout: 30_000 }).catch(() => undefined);
  await page.waitForTimeout(2600);
  return { page, consoleErrors, pageErrors };
}

async function tagAccordion(page: Page) {
  return page.evaluate(() => {
    const items = Array.from(document.querySelectorAll("details.e-n-accordion-item")).filter((d) => !d.closest("header,footer,nav"));
    return items.map((d, i) => {
      const t = (d.querySelector("summary")?.textContent || "").replace(/\s+/g, " ").trim();
      const key = /product details/i.test(t) ? "pd" : /care/i.test(t) ? "care" : /warrant/i.test(t) ? "warranty" : `other${i}`;
      d.setAttribute("data-gate-item", key);
      return { key, title: t };
    });
  });
}

async function checkAccordion(page: Page, key: string, mobile: boolean, errs: { consoleErrors: Array<{ t: number }>; pageErrors: Array<{ t: number }> }) {
  const sum = page.locator(`details[data-gate-item="${key}"] > summary`).first();
  if (!(await sum.count())) return { present: false };
  const c0 = errs.consoleErrors.length;
  const p0 = errs.pageErrors.length;
  let realClick = "ok";
  try {
    await sum.scrollIntoViewIfNeeded({ timeout: 8000 });
    if (mobile) await sum.tap({ timeout: 8000 });
    else await sum.click({ timeout: 8000 });
  } catch (e) {
    realClick = "failed: " + String((e as Error).message).split("\n")[0]!.slice(0, 160);
  }
  await page.waitForTimeout(950);
  const state = await page.evaluate((k) => {
    const d = document.querySelector(`details[data-gate-item="${k}"]`) as HTMLDetailsElement | null;
    if (!d) return null;
    const region = Array.from(d.children).find((c) => c.tagName !== "SUMMARY") as HTMLElement | undefined;
    const text = region ? region.innerText.replace(/\s+/g, " ").trim() : "";
    const r = region ? region.getBoundingClientRect() : null;
    return {
      open: d.open,
      ariaExpanded: d.querySelector("summary")?.getAttribute("aria-expanded"),
      textLen: text.length,
      head: text.slice(0, 120),
      literalP: /<\/?p\b/i.test(text),
      regionHeight: r ? Math.round(r.height) : 0,
      hiddenRegion: region ? region.hidden || getComputedStyle(region).display === "none" : true,
    };
  }, key);
  const newConsole = errs.consoleErrors.length - c0;
  const newPage = errs.pageErrors.length - p0;
  const pass = !!state && realClick === "ok" && state.open && state.textLen >= 20 && !state.literalP && !state.hiddenRegion && state.regionHeight > 0 && newConsole === 0 && newPage === 0;
  return { present: true, realClick, ...state, newConsoleErrors: newConsole, newPageErrors: newPage, pass };
}

async function visibleStaleCopy(page: Page, keys: string[], mobile: boolean) {
  const texts: string[] = [];
  for (const key of keys) {
    const sum = page.locator(`details[data-gate-item="${key}"] > summary`).first();
    if (!(await sum.count())) continue;
    const isOpen = await page.evaluate((k) => !!(document.querySelector(`details[data-gate-item="${k}"]`) as HTMLDetailsElement | null)?.open, key);
    if (!isOpen) {
      try {
        if (mobile) await sum.tap({ timeout: 6000 });
        else await sum.click({ timeout: 6000 });
      } catch {
        await page.evaluate((k) => (document.querySelector(`details[data-gate-item="${k}"] > summary`) as HTMLElement | null)?.click(), key);
      }
      await page.waitForTimeout(700);
    }
    texts.push(await page.evaluate((k) => {
      const d = document.querySelector(`details[data-gate-item="${k}"]`);
      const region = d ? (Array.from(d.children).find((c) => c.tagName !== "SUMMARY") as HTMLElement | undefined) : undefined;
      return region ? region.innerText : "";
    }, key));
  }
  texts.push(await page.evaluate(() => document.body.innerText));
  const all = texts.join("\n");
  const sentences = all.split(/(?<=[.!?])\s+|\n+/);
  const hits = {
    steelOrAluminum: sentences.filter((s) => /\bsteel\s+or\s+aluminum\b|\baluminum\s+or\s+steel\b|\bsteel\s*\|\s*aluminum\b/i.test(s)),
    tenYearNonDekton: sentences.filter((s) => /\b(?:10|ten)[\s-]*(?:year|yr)s?\b/i.test(s) && /warrant/i.test(s) && !/dekton/i.test(s)),
    fifteenMiles: sentences.filter((s) => /\b(?:15|fifteen)\s+miles?\b/i.test(s)),
    literalP: (all.match(/<\/?p\b[^>]*>/gi) || []).length,
  };
  return {
    steelOrAluminum: hits.steelOrAluminum.length,
    tenYearNonDekton: hits.tenYearNonDekton.length,
    fifteenMiles: hits.fifteenMiles.length,
    literalP: hits.literalP,
    samples: [...hits.steelOrAluminum, ...hits.tenYearNonDekton, ...hits.fifteenMiles].slice(0, 4).map((s) => s.slice(0, 160)),
  };
}

/** Equivalent of the shopper scrolling to the swatches: lazy chip images must actually load before we measure them. */
async function forceLoadChips(page: Page) {
  await page.evaluate(async () => {
    const imgs = Array.from(document.querySelectorAll(".wapf-swatch--image img")) as HTMLImageElement[];
    imgs.forEach((img) => img.setAttribute("loading", "eager"));
    await Promise.race([
      Promise.all(imgs.map((img) => (img.complete && img.naturalWidth ? Promise.resolve() : img.decode().catch(() => undefined)))),
      new Promise((r) => setTimeout(r, 12000)),
    ]);
  });
}

async function addonsAndChips(page: Page, fabThumbs: Record<string, string>) {
  await forceLoadChips(page);
  return page.evaluate((thumbs) => {
    const tray = document.querySelector(".ccpatio-storefront-addons") as HTMLElement | null;
    const visible = !!tray && tray.getBoundingClientRect().height > 0 && getComputedStyle(tray).display !== "none";
    const rows = tray ? tray.querySelectorAll(".ccpatio-addon-row").length : 0;
    const subtitle = !!document.querySelector(".ccpatio-addons-pillow-subtitle");
    const dupHidden = document.querySelectorAll("[data-ccpatio-dup-addon]").length;
    const thumbSet = new Set(Object.values(thumbs));
    const chips = Array.from(document.querySelectorAll(".wapf-swatch--image")).map((sw) => {
      const img = sw.querySelector("img") as HTMLImageElement | null;
      const input = sw.querySelector("input") as HTMLInputElement | null;
      const tex = (input && input.getAttribute("data-w3d-hires")) || "";
      const fab = /\/finishes\/(FAB-[A-Z]{3}-[A-Z]{3})\/texture-2048-[0-9a-f]{8}\.jpg$/.exec(tex);
      return {
        label: (input && input.getAttribute("data-wapf-label")) || "",
        fabSku: fab ? fab[1] : "",
        src: img ? img.currentSrc || img.src : "",
        srcset: img ? img.getAttribute("srcset") || "" : "",
        loaded: !!img && img.complete && img.naturalWidth > 0,
        naturalWidth: img ? img.naturalWidth : 0,
        crossOrigin: img ? img.crossOrigin : null,
      };
    });
    const fabChips = chips.filter((c) => c.fabSku);
    const fabOk = fabChips.filter((c) => thumbSet.has(c.src) && c.src === thumbs[c.fabSku] && !c.srcset && c.crossOrigin === "anonymous" && (c.loaded ? c.naturalWidth === 512 : true));
    const fabLoaded = fabChips.filter((c) => c.loaded && c.naturalWidth === 512);
    const wpFabLeft = chips.filter((c) => !c.fabSku && /ritsy|ritzy|canvas|cabana|sunbrella|crush ash|dumont|heritage|kindle|metamorphic|posh|precise|rue coastal|shelter|beacon|black moor|savanna|snow ?cap/i.test(c.label));
    return {
      tray: !!tray,
      trayVisible: visible,
      rows,
      subtitle,
      dupHidden,
      fabChips: fabChips.length,
      fabChipsOnSupabase: fabOk.length,
      fabChipsLoaded512: fabLoaded.length,
      fabSkus: [...new Set(fabChips.map((c) => c.fabSku))],
      fabLabelsNotBound: wpFabLeft.map((c) => c.label).slice(0, 6),
    };
  }, fabThumbs);
}

async function open3d(page: Page, mobile: boolean): Promise<boolean> {
  const selectors = mobile
    ? [".ccpatio-mobile-3d-toggle", ".cc-v1816-view-3d-btn", ".w3d-gallery-thumb__button"]
    : [".cc-v1816-view-3d-btn", ".w3d-gallery-thumb__button", ".w3d-gallery-thumb"];
  for (const sel of selectors) {
    const loc = page.locator(sel).filter({ visible: true }).first();
    if (!(await loc.count())) continue;
    try {
      if (mobile) await loc.tap({ timeout: 8000 });
      else await loc.click({ timeout: 8000 });
      break;
    } catch {
      /* next */
    }
  }
  try {
    await page.waitForFunction(() => !!document.querySelector(".w3d-viewer--product-gallery.is-loaded"), null, { timeout: 120_000 });
    await page.waitForTimeout(1800);
    return true;
  } catch {
    return false;
  }
}

/** Best-effort evidence capture: software WebGL can keep the compositor busy past Playwright's screenshot timeout. */
async function shot(page: Page, path: string): Promise<void> {
  await page.screenshot({ path, timeout: 45_000, animations: "disabled" }).catch(() => undefined);
}

/** Runs one deep check; a thrown error is recorded on the report instead of aborting the gate. */
async function deepCheck(deep: Record<string, unknown>, key: string, fn: () => Promise<unknown>): Promise<void> {
  try {
    deep[key] = await fn();
  } catch (e) {
    deep[key] = { error: String((e as Error).message).split("\n")[0]!.slice(0, 300) };
  }
}

const VIEWER_STATE = `(() => {
  const v = document.querySelector(".w3d-viewer--product-gallery.is-loaded");
  if (!v || !window.W3DViewer) return null;
  const inst = window.W3DViewer.boot(v);
  if (!inst || !inst.model) return null;
  inst.model.updateMatrixWorld(true);
  let box = null;
  inst.model.traverse((o) => { if (!o.isMesh || !o.geometry) return; if (!o.geometry.boundingBox) o.geometry.computeBoundingBox(); const b = o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld); box = box ? box.union(b) : b; });
  const half = Math.max(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z) / 2;
  const t = inst.controls.target, p = inst.camera.position;
  const inside = p.x > box.min.x && p.x < box.max.x && p.y > box.min.y && p.y < box.max.y && p.z > box.min.z && p.z < box.max.z;
  const mats = {};
  inst.materialIndex.forEach((entries, name) => {
    const m = entries && entries[0] && entries[0].material;
    const img = m && m.map && m.map.image;
    mats[name] = { map: img ? (img.currentSrc || img.src || "") : "", w: img ? (img.naturalWidth || img.width || 0) : 0, color: m && m.color && m.color.getHexString ? m.color.getHexString() : "" };
  });
  return { minDistance: inst.controls.minDistance, maxHalfExtent: half, ratio: inst.controls.minDistance / half, camDistance: Math.hypot(p.x - t.x, p.y - t.y, p.z - t.z), cameraInsideModel: inside, attr: v.getAttribute("data-cc-min-distance"), targets: inst.materialTargets, materials: mats };
})()`;

/** Picks a WAPF radio option (e.g. "Fabric *" → Premium Sunbrella) so its conditional swatch field opens. */
async function selectRadio(page: Page, fieldRe: RegExp, optionRe: RegExp) {
  const ok = await page.evaluate(
    ([fieldSrc, optSrc]) => {
      const fre = new RegExp(fieldSrc, "i");
      const ore = new RegExp(optSrc, "i");
      const field = Array.from(document.querySelectorAll(".wapf-field-container")).find((c) => {
        const l = c.querySelector(".wapf-field-label");
        return l && fre.test(l.textContent || "") && (c as HTMLElement).offsetParent !== null && c.querySelector("input[type=radio]");
      });
      if (!field) return false;
      const radio = Array.from(field.querySelectorAll("input[type=radio]")).find((r) =>
        ore.test(((r as HTMLInputElement).getAttribute("data-wapf-label") || "") + " " + ((r.closest("label") && r.closest("label")!.textContent) || "")),
      ) as HTMLInputElement | undefined;
      if (!radio) return false;
      radio.setAttribute("data-gate-radio", "1");
      return true;
    },
    [fieldRe.source, optionRe.source],
  );
  if (!ok) return false;
  const target = page.locator('[data-gate-radio="1"]').first();
  const label = page.locator('label:has([data-gate-radio="1"])').first();
  if (await label.count()) await label.click({ timeout: 8000 });
  else await target.check({ timeout: 8000, force: true });
  await page.waitForTimeout(900);
  return true;
}

async function clickSwatch(page: Page, fieldRe: RegExp, pick: (labels: string[]) => number, mobile: boolean) {
  const info = await page.evaluate((src) => {
    const re = new RegExp(src, "i");
    const field = Array.from(document.querySelectorAll(".wapf-field-container")).find((c) => {
      const l = c.querySelector(".wapf-field-label");
      return l && re.test(l.textContent || "") && (c as HTMLElement).offsetParent !== null;
    });
    if (!field) return null;
    field.setAttribute("data-gate-field", "1");
    return Array.from(field.querySelectorAll(".wapf-swatch--image input")).map((i) => (i as HTMLInputElement).getAttribute("data-wapf-label") || "");
  }, fieldRe.source);
  if (!info || !info.length) return null;
  const idx = Math.max(0, pick(info));
  const sw = page.locator('[data-gate-field="1"] .wapf-swatch--image').nth(idx);
  const hires = await sw.locator("input").getAttribute("data-w3d-hires");
  if (mobile) await sw.tap({ timeout: 8000 });
  else await sw.click({ timeout: 8000 });
  await page.evaluate(() => document.querySelector('[data-gate-field="1"]')?.removeAttribute("data-gate-field"));
  await page.waitForTimeout(3200);
  return { label: info[idx], hires: hires || "" };
}

/* ------------------------------------------------------------------ */
/* main                                                                 */
/* ------------------------------------------------------------------ */

async function main() {
  const t0 = Date.now();
  console.log(`[gate] php=${PHP}`);
  execFileSync(PHP, ["-v"], { stdio: "pipe" });

  const products = (await liveSnapshot()).filter((p) => !ONLY.size || ONLY.has(p.slug) || p.slug === DONOR_3D_SLUG);
  const snapPath = join(WORK, "snapshot.json");
  writeFileSync(snapPath, JSON.stringify({ capturedAt: new Date().toISOString(), products }));
  console.log(`[gate] live snapshot: ${products.length} published products (Woo REST GET)`);

  const v18Php = buildCcpatioHubShippingPhp({ hubUrl: "https://hub.ccpatio.com", sharedSecret: "gate" });
  const v16Php = await buildLivePluginPhp();
  const v18Path = join(WORK, "v1818.php");
  const v16Path = join(WORK, "v1816.php");
  writeFileSync(v18Path, v18Php);
  writeFileSync(v16Path, v16Php);
  const lint = execFileSync(PHP, ["-l", v18Path], { encoding: "utf8" }).trim();
  console.log(`[gate] php -l v1.8.18: ${lint}`);

  const render = async (plugin: string) => {
    const map = new Map<number, Rendered>();
    await pool(products, 6, async (p) => {
      const r = await harness(plugin, snapPath, "render", [`--ids=${p.id}`]);
      map.set(p.id, { ...(r.products[0] as Rendered), errors: r.errors });
    });
    return map;
  };
  const [r16, r18] = [await render(v16Path), await render(v18Path)];
  const harnessErrors = [...r16.values(), ...r18.values()].flatMap((r) => r.errors);
  console.log(`[gate] harness renders: ${r16.size} + ${r18.size}, harness errors=${harnessErrors.length}`);

  const heal = await harness(v18Path, snapPath, "selfheal", []);
  const healMeta = heal.meta as Record<string, Record<string, string>>;

  const live = new Map<number, string>();
  await pool(products, 4, async (p) => {
    const res = await fetch(`${p.permalink}?v1818gate=${Date.now()}`, { headers: { "User-Agent": UA, Accept: "text/html" } });
    live.set(p.id, await res.text());
  });
  const donor = products.find((p) => p.slug === DONOR_3D_SLUG);
  const assets = primeViewAssets(live.get(donor!.id)!);
  const thumbs: Record<string, string> = {};
  for (const id of ["28904", "29283", "29345"]) {
    try {
      const r = await fetch(`${LIVE}/wp-json/wp/v2/media/${id}`, { headers: { "User-Agent": UA } });
      if (r.ok) thumbs[id] = ((await r.json()) as { source_url: string }).source_url;
    } catch {
      /* frontend.js falls back to its own 3D icon */
    }
  }

  // Compose: before_atc swaps → the_content filter → head/footer swaps → PrimeView for self-heal ids.
  const swaps: Record<number, Swap[]> = {};
  const htmlDir = join(WORK, "html");
  mkdirSync(htmlDir, { recursive: true });
  for (const p of products) {
    let html = live.get(p.id)!;
    swaps[p.id] = [];
    const hookFired = atcAnchor(html) >= 0;
    for (const d of diffs(r16.get(p.id)!.before_atc, r18.get(p.id)!.before_atc)) {
      if (!hookFired) {
        swaps[p.id].push({ hook: "before_atc", fn: d.fn, mode: "no-anchor" });
        continue;
      }
      const s = swapInto(html, "before_atc", d, atcAnchor);
      html = s.html;
      swaps[p.id].push(s.swap);
    }
    writeFileSync(join(htmlDir, `${p.id}.html`), html);
  }
  const filtered = await harness(v18Path, snapPath, "filter", [`--html-dir=${htmlDir}`, `--ids=${products.map((p) => p.id).join(",")}`]);
  const filterStats = Object.fromEntries((filtered.products as Array<{ id: number }>).map((f) => [f.id, f]));
  const finalPages = new Map<string, string>();
  for (const p of products) {
    let html = readFileSync(join(htmlDir, `${p.id}.filtered.html`), "utf8");
    for (const d of diffs(r16.get(p.id)!.wp_head, r18.get(p.id)!.wp_head)) {
      const s = swapInto(html, "wp_head", d, headAnchor);
      html = s.html;
      swaps[p.id]!.push(s.swap);
    }
    for (const d of diffs(r16.get(p.id)!.wp_footer, r18.get(p.id)!.wp_footer)) {
      const s = swapInto(html, "wp_footer", d, footerAnchor);
      html = s.html;
      swaps[p.id]!.push(s.swap);
    }
    if (SELF_HEAL_IDS.includes(p.id) && healMeta[String(p.id)]) {
      html = injectPrimeView(html, assets, primeViewConfig(p.id, healMeta[String(p.id)]!, thumbs));
    }
    finalPages.set(p.slug, html);
    writeFileSync(join(htmlDir, `${p.id}.final.html`), html);
  }
  const swapSummary: Record<string, number> = {};
  for (const list of Object.values(swaps)) for (const s of list) swapSummary[`${s.hook}:${s.mode}`] = (swapSummary[`${s.hook}:${s.mode}`] || 0) + 1;
  console.log(`[gate] composed ${finalPages.size} pages; swaps ${JSON.stringify(swapSummary)}`);

  const browser = await chromium.launch({ headless: true, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  const results: PageResult[] = [];
  const targets = products.filter((p) => !ONLY.size || ONLY.has(p.slug));
  for (const kind of ["desktop", "mobile"] as const) {
    const ctx = await newContext(browser, kind, finalPages);
    const mobile = kind === "mobile";
    await pool(targets, 3, async (p) => {
      const res: PageResult = { slug: p.slug, id: p.id, context: kind };
      let opened: Awaited<ReturnType<typeof openPage>> | null = null;
      try {
        opened = await openPage(ctx, p.slug);
        const { page } = opened;
        res.build = await page.evaluate(() => document.querySelector('meta[name="x-ccpatio-hub-build"]')?.getAttribute("content") || "");
        res.uxPolish = await page.evaluate(() => String((window as unknown as { __ccpatioUxPolish?: string }).__ccpatioUxPolish || ""));
        const loadPageErrors = opened.pageErrors.map((e) => e.text);
        res.loadPageErrorsOurs = loadPageErrors.filter((t) => !NOISE.test(t));
        res.loadConsoleErrorsOurs = opened.consoleErrors.map((e) => e.text).filter((t) => /ccpatio|offsetHeight|e-n-accordion|w3d|wapf/i.test(t));
        const items = await tagAccordion(page);
        res.accordionTitles = items.map((i) => i.title);
        res.pd = await checkAccordion(page, "pd", mobile, opened);
        res.care = await checkAccordion(page, "care", mobile, opened);
        res.warranty = await checkAccordion(page, "warranty", mobile, opened);
        res.stale = await visibleStaleCopy(page, items.map((i) => i.key), mobile);
        res.addons = await addonsAndChips(page, FAB_THUMBS);
      } catch (e) {
        res.error = String((e as Error).message).slice(0, 300);
      } finally {
        await opened?.page.close().catch(() => undefined);
      }
      results.push(res);
      process.stdout.write(`.`);
    });
    process.stdout.write(`\n[gate] ${kind}: ${targets.length} PDPs done\n`);
    await ctx.close();
  }

  // Deep 3D / add-on behavior checks (desktop + one mobile). Each check is isolated: a failure is recorded, never fatal.
  const deep: Record<string, unknown> = {};
  const ctx = await newContext(browser, "desktop", finalPages);
  const want = (slug: string) => targets.some((p) => p.slug === slug);
  const withPage = async <T>(c: BrowserContext, slug: string, fn: (o: Awaited<ReturnType<typeof openPage>>) => Promise<T>) => {
    const o = await openPage(c, slug);
    try {
      return await fn(o);
    } finally {
      await o.page.close().catch(() => undefined);
    }
  };
  if (want("bravada-sofa")) {
    await deepCheck(deep, "bravadaSofa", () =>
      withPage(ctx, "bravada-sofa", async (o) => {
        const page = o.page;
        const loaded = await open3d(page, false);
        const fabricRadio = loaded ? await selectRadio(page, /^fabric/i, /sunbrella/i) : false;
        const swatch = loaded ? await clickSwatch(page, /^premium sunbrella/i, (labels) => labels.findIndex((l) => /canvas navy/i.test(l)), false) : null;
        const afterCushion = (loaded ? await page.evaluate(VIEWER_STATE) : null) as { targets?: Record<string, string>; materials?: Record<string, unknown> } | null;
        let accent: unknown = null;
        if (loaded) {
          await page.locator('.ccpatio-addon-cb[data-throw-pillow="1"]').first().check({ timeout: 8000 });
          await page.locator('.ccpatio-pillow-mode-btn[data-mode="accent"]').first().click({ timeout: 8000 });
          const preferred = page.locator('.ccpatio-pillow-swatch[data-sku="FAB-RIT-NEC"]').first();
          const sku = (await preferred.count()) ? "FAB-RIT-NEC" : await page.locator(".ccpatio-pillow-swatch").first().getAttribute("data-sku");
          await page.locator(`.ccpatio-pillow-swatch[data-sku="${sku}"]`).first().click({ timeout: 8000 });
          await page.waitForTimeout(3500);
          const st = (await page.evaluate(VIEWER_STATE)) as { targets: Record<string, string>; materials: Record<string, { map: string; w: number }> } | null;
          const pillowName = st?.targets?.pillows || "Pillow";
          accent = { sku, expected: FAB_TEXTURES[sku || ""], pillowMaterial: pillowName, pillowMap: st?.materials?.[pillowName] };
        }
        const cushionName = afterCushion?.targets?.cushion || "Cushion";
        await shot(page, join(OUT, "desktop-bravada-sofa-3d-accent.png"));
        return {
          loaded,
          fabricRadio,
          swatch,
          expectedCushionTexture: FAB_TEXTURES["FAB-CAN-NAV"],
          cushionMaterial: cushionName,
          cushionMap: afterCushion?.materials?.[cushionName],
          accent,
          pageErrorsOurs: o.pageErrors.map((e) => e.text).filter((t) => !NOISE.test(t)),
        };
      }),
    );
  }
  if (want("bravada-corner-chaise")) {
    await deepCheck(deep, "cornerChaiseClamp", () =>
      withPage(ctx, "bravada-corner-chaise", async (o) => {
        const page = o.page;
        const loaded = await open3d(page, false);
        const before = loaded ? await page.evaluate(VIEWER_STATE) : null;
        if (loaded) {
          const box = await page.locator(".w3d-viewer--product-gallery.is-loaded canvas").first().boundingBox();
          if (box) {
            await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            for (let i = 0; i < 45; i++) {
              await page.mouse.wheel(0, -600);
              await page.waitForTimeout(40);
            }
            await page.waitForTimeout(1500);
          }
        }
        const after = loaded ? await page.evaluate(VIEWER_STATE) : null;
        await shot(page, join(OUT, "desktop-corner-chaise-max-zoom.png"));
        return { loaded, before, afterZoomIn: after };
      }),
    );
  }
  if (want("bravada-coffee-table")) {
    await deepCheck(deep, "coffeeTable30852", () =>
      withPage(ctx, "bravada-coffee-table", async (o) => {
        const page = o.page;
        const loaded = await open3d(page, false);
        type St = { targets?: unknown; materials?: Record<string, unknown> } | null;
        const boot = (loaded ? await page.evaluate(VIEWER_STATE) : null) as St;
        const dekton = loaded ? await clickSwatch(page, /^dekton/i, () => 0, false) : null;
        const afterTop = (loaded ? await page.evaluate(VIEWER_STATE) : null) as St;
        const powder = loaded ? await clickSwatch(page, /powder-coated frames/i, (l) => l.findIndex((x) => /bronze/i.test(x)), false) : null;
        const afterFrame = (loaded ? await page.evaluate(VIEWER_STATE) : null) as St;
        await shot(page, join(OUT, "desktop-coffee-table-3d.png"));
        return {
          loaded,
          targetsAtBoot: boot?.targets,
          materialsAtBoot: boot?.materials,
          dekton,
          topAfterDekton: afterTop?.materials?.["_Carrera_Marble_14"],
          powder,
          frameAfterPowder: afterFrame?.materials?.["_Color_M06_4"],
          pageErrorsOurs: o.pageErrors.map((e) => e.text).filter((t) => !NOISE.test(t)),
        };
      }),
    );
  }
  for (const slug of ["dining-bench", "bravada-armless-sofa"]) {
    if (!want(slug)) continue;
    await deepCheck(deep, slug, () =>
      withPage(ctx, slug, async (o) => {
        const loaded = await open3d(o.page, false);
        const st = (loaded ? await o.page.evaluate(VIEWER_STATE) : null) as { materials: object; ratio: number; targets: unknown } | null;
        await shot(o.page, join(OUT, `desktop-${slug}-3d.png`));
        return { loaded, materials: st ? Object.keys(st.materials) : [], targets: st?.targets, clampRatio: st?.ratio };
      }),
    );
  }
  if (want("bravada-club-chair")) {
    await deepCheck(deep, "clubChair9449", () =>
      withPage(ctx, "bravada-club-chair", async (o) => {
        const page = o.page;
        const cb = page.locator('.ccpatio-addon-cb[data-sku="ADDON-DEKTON-SIDEARM"]').first();
        const present = (await cb.count()) > 0;
        if (!present) return { present };
        const before = await page.evaluate(() => {
          const s = document.querySelector('.ccpatio-addon-dekton-sel[data-sku="ADDON-DEKTON-SIDEARM"]') as HTMLSelectElement | null;
          return s ? { disabled: s.disabled, required: s.required } : null;
        });
        await cb.check({ timeout: 8000 });
        await page.waitForTimeout(400);
        const after = await page.evaluate(() => {
          const s = document.querySelector('.ccpatio-addon-dekton-sel[data-sku="ADDON-DEKTON-SIDEARM"]') as HTMLSelectElement | null;
          if (!s) return null;
          const blocked = !s.checkValidity();
          s.value = (s.options[1] && s.options[1].value) || "";
          s.dispatchEvent(new Event("change", { bubbles: true }));
          return { disabled: s.disabled, required: s.required, blockedWithoutDekton: blocked, validAfterPick: s.checkValidity(), options: s.options.length - 1 };
        });
        await shot(page, join(OUT, "desktop-club-chair-dekton-sidearm.png"));
        return { present, requiresDektonAttr: await cb.getAttribute("data-requires-dekton"), before, after };
      }),
    );
  }
  await ctx.close();
  if (want("bravada-corner-chaise")) {
    const mctx = await newContext(browser, "mobile", finalPages);
    await deepCheck(deep, "mobileCornerChaise", () =>
      withPage(mctx, "bravada-corner-chaise", async (o) => {
        const loaded = await open3d(o.page, true);
        const state = loaded ? await o.page.evaluate(VIEWER_STATE) : null;
        await shot(o.page, join(OUT, "mobile-corner-chaise-3d.png"));
        return { loaded, state };
      }),
    );
    await mctx.close();
  }
  await browser.close();

  const report = {
    generatedAt: new Date().toISOString(),
    durationSec: Math.round((Date.now() - t0) / 1000),
    livePluginRef: LIVE_PLUGIN_REF,
    php: lint,
    products: targets.length,
    swapSummary,
    swaps,
    harnessErrors,
    filterStats,
    selfHeal: { applied: (heal.first as { options: Record<string, unknown> }).options["ccpatio_v1818_w3d_restore_v1"], meta: healMeta },
    results,
    deep,
  };
  writeFileSync(join(OUT, "pre-upload-gate-v1818.json"), JSON.stringify(report, null, 2));
  console.log(`[gate] report → ${join(OUT, "pre-upload-gate-v1818.json")} (${report.durationSec}s)`);
}

main().catch((e) => {
  console.error("[gate] FAILED", e);
  process.exit(1);
});

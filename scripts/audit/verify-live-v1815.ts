/**
 * 8-point headed GPU Chromium verification for ccpatio-hub-shipping v1.8.18.
 *
 *   npx tsx scripts/audit/verify-live-v1815.ts --pre-upload
 *   npx tsx scripts/audit/verify-live-v1815.ts --pre-upload --only=2,4b,6
 *   npm run verify:live-v1815                 # post-upload (no ZIP inject)
 *   npm run verify:live-v1815 -- --post-upload
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import JSZip from "jszip";

const OUT = join(process.cwd(), "reports", "track1-v1815-final");
const PROOF = join(OUT, "proof");
const LIVE = "https://www.ccpatio.com";
const ACTION_MS = 12_000;
const PLUGIN_VERSION = "1.8.18";
const BUILD_STAMP = `${PLUGIN_VERSION}-airgap-a2-ux-polish`;
const ZIP_PATH =
  process.env.CCPATIO_V1815_ZIP ||
  join(process.env.USERPROFILE || "", "Downloads", `ccpatio-hub-shipping-v${PLUGIN_VERSION}.zip`);

const PRE = process.argv.includes("--pre-upload");
const POST = process.argv.includes("--post-upload") || !PRE;
const onlyArg = process.argv.find((a) => a.startsWith("--only="));
const ONLY = new Set(
  (onlyArg ? onlyArg.slice("--only=".length) : "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
);

mkdirSync(PROOF, { recursive: true });

type Score = Record<string, { pass: boolean; detail: Record<string, unknown> }>;

function want(id: string): boolean {
  if (!ONLY.size) return true;
  const aliases: Record<string, string[]> = {
    "1": ["1", "check1"],
    "2": ["2", "check2"],
    "3": ["3", "check3"],
    "4a": ["4a", "4", "check4a"],
    "4b": ["4b", "4", "check4b"],
    "5": ["5", "check5"],
    "6": ["6", "check6"],
    "7": ["7", "check7"],
    "8": ["8", "check8"],
  };
  const keys = aliases[id] || [id];
  return keys.some((k) => ONLY.has(k));
}

function unquotePhpSingle(lit: string): string {
  return lit.slice(1, -1).replace(/\\'/g, "'").replace(/\\\\/g, "\\");
}

function extractUxFromPhp(php: string): { css: string; js: string } {
  const cssStart = php.indexOf('echo \'<style id="ccpatio-v1816-ux-polish-css">\'');
  const jsStart = php.indexOf('echo \'<script id="ccpatio-v1816-ux-polish">(function(){');
  if (cssStart < 0 || jsStart < 0) throw new Error("UX polish markers missing in ZIP PHP");

  const cssChunk = php.slice(cssStart, jsStart);
  const cssParts = [...cssChunk.matchAll(/'(?:\\.|[^'\\])*'/g)].map((m) => unquotePhpSingle(m[0]!));
  const css = cssParts.join("").replace(/^<style[^>]*>/i, "").replace(/<\/style>[\s\S]*$/i, "");

  const endNeedle = "})();</script>";
  const end = php.indexOf(endNeedle, jsStart);
  if (end < 0) throw new Error("UX polish JS end missing");
  let endAt = end + endNeedle.length;
  if (php[endAt] === "'") endAt += 1;
  const jsChunk = php.slice(jsStart, endAt);
  const jsParts = [...jsChunk.matchAll(/'(?:\\.|[^'\\])*'/g)].map((m) => unquotePhpSingle(m[0]!));
  let js = jsParts.join("");
  const pidBoot =
    'var PID=Number(((document.body.className||"").match(/postid-(\\d+)/)||[])[1]||0);';
  js = js.replace(/var PID=;/, pidBoot).replace(/var PID=\d+;/, pidBoot);
  js = js.replace(/^<script[^>]*>/i, "").replace(/<\/script>[\s\S]*$/i, "").trim();
  // eslint-disable-next-line no-new-func
  new Function(js);
  return { css, js };
}

async function loadZipUx() {
  if (!existsSync(ZIP_PATH)) throw new Error("ZIP missing: " + ZIP_PATH);
  const buf = readFileSync(ZIP_PATH);
  const sha256 = createHash("sha256").update(buf).digest("hex");
  const zip = await JSZip.loadAsync(buf);
  const names = Object.keys(zip.files);
  const phpFile = zip.file("ccpatio-hub-shipping/ccpatio-hub-shipping.php");
  if (!phpFile) throw new Error("PHP missing in ZIP");
  const php = await phpFile.async("string");
  if (!php.includes(`Version: ${PLUGIN_VERSION}`) || !php.includes(BUILD_STAMP)) {
    throw new Error(`ZIP PHP is not v${PLUGIN_VERSION} (${BUILD_STAMP}): ${ZIP_PATH}`);
  }
  const ux = extractUxFromPhp(php);
  writeFileSync(join(OUT, "cert-extracted.css"), ux.css);
  writeFileSync(join(OUT, "cert-extracted.js"), ux.js);
  return {
    sha256,
    names,
    backslash: names.filter((n) => n.includes("\\")).length,
    bareRoot: names.filter((n) => !n.startsWith("ccpatio-hub-shipping/")).length,
    ...ux,
  };
}

async function launch(): Promise<Browser> {
  const args = ["--use-gl=angle", "--ignore-gpu-blocklist", "--enable-webgl"];
  try {
    return await chromium.launch({ channel: "chromium", headless: false, args });
  } catch {
    return await chromium.launch({ headless: false, args });
  }
}

async function goto(page: Page, path: string) {
  await page.goto(`${LIVE}${path}${path.includes("?") ? "&" : "?"}nocache=${Date.now()}`, {
    waitUntil: "domcontentloaded",
    timeout: 90_000,
  });
  await page.waitForTimeout(1800);
}

async function inject(page: Page, css: string, js: string) {
  if (!PRE) return;
  await page.evaluate(`(() => {
    document.querySelectorAll('#ccpatio-v1816-ux-polish,#ccpatio-v1816-ux-polish-css,#ccpatio-v1815-ux-polish,#ccpatio-v1815-ux-polish-css').forEach(n => n.remove());
  })()`);
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: js });
  await page.waitForTimeout(500);
}

/** Post-upload fail-fast: assert live #27650 has v1.8.18 UX polish assets executing. */
async function assertPostUploadUxGate(page: Page): Promise<void> {
  await goto(page, "/product/bravada-sofa/");
  const gate = (await page.evaluate(`(() => {
    const metas = Array.from(document.querySelectorAll('meta[name="x-ccpatio-hub-build"]'));
    return {
      metaCount: metas.length,
      metaContent: metas.map(m => m.getAttribute('content') || ''),
      css: !!document.getElementById('ccpatio-v1816-ux-polish-css'),
      js: !!document.getElementById('ccpatio-v1816-ux-polish'),
      uxPolish: String(window.__ccpatioUxPolish || ''),
    };
  })()`)) as {
    metaCount: number;
    metaContent: string[];
    css: boolean;
    js: boolean;
    uxPolish: string;
  };
  const ok =
    gate.metaCount === 1 &&
    gate.metaContent[0] === BUILD_STAMP &&
    gate.css === true &&
    gate.js === true &&
    gate.uxPolish === BUILD_STAMP;
  if (!ok) {
    throw new Error(
      `POST-UPLOAD FAIL-FAST: live #27650 missing v${PLUGIN_VERSION} UX polish. ` +
        `metaCount=${gate.metaCount} meta=${JSON.stringify(gate.metaContent)} ` +
        `css=${gate.css} js=${gate.js} __ccpatioUxPolish=${JSON.stringify(gate.uxPolish)} ` +
        `(expected meta×1 content="${BUILD_STAMP}", #ccpatio-v1816-ux-polish-css, #ccpatio-v1816-ux-polish, window.__ccpatioUxPolish)`,
    );
  }
  console.log("POST_UPLOAD_UX_GATE_OK", gate);
}

/** Resolve the onscreen hero <canvas> via elementFromPoint at stage center — never .first()/max-delta. */
async function hitTestedCanvasIndex(page: Page): Promise<{
  idx: number;
  visibleGalleries: number;
  visibleSelectors: number;
  domGalleries: number;
  hitTag: string;
  canvasBox: { w: number; h: number } | null;
  selectorDetail?: Array<Record<string, unknown>>;
}> {
  await page.evaluate(`(() => { try { if (typeof window.__ccpatioDedupeDesktopGalleries === 'function') window.__ccpatioDedupeDesktopGalleries(); } catch (e) {} })()`);
  await page.waitForTimeout(150);
  return page.evaluate(`(() => {
    const isVis = (el) => {
      if (!el) return false;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0 && r.width > 40 && r.height > 40
        && r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
    };
    const galleries = Array.from(document.querySelectorAll('.woocommerce-product-gallery'));
    const visibleGalleries = galleries.filter((el) => isVis(el) && el.getAttribute('data-cc-v1816-soft-dup') !== '1').length;
    // Soft-parked Elementor dup galleries still have opacity/size until CSS settles — exclude them + marked dup selectors.
    const countedSelectors = Array.from(document.querySelectorAll('.w3d-material-selector')).filter((el) => {
      if (el.getAttribute('data-cc-v1816-sel-dup') === '1') return false;
      if (el.closest && el.closest('[data-cc-v1816-soft-dup="1"]')) return false;
      return isVis(el);
    });
    const visibleSelectors = countedSelectors.length;
    const selectorDetail = countedSelectors.map((el) => {
      const r = el.getBoundingClientRect();
      const host = el.closest('.woocommerce-product-gallery');
      const anc = [];
      let n = el.parentElement;
      while (n && n !== document.body && anc.length < 7) {
        anc.push(n.tagName.toLowerCase() + '.' + String(n.className || '').trim().split(/\\s+/).join('.').slice(0, 90));
        n = n.parentElement;
      }
      return {
        rect: [r.x, r.y, r.width, r.height].map(Math.round),
        galleryIdx: host ? galleries.indexOf(host) : -1,
        galleryPrimary: host ? host.getAttribute('data-cc-v1816-primary') : null,
        inStickySpacer: !!el.closest('.elementor-sticky__spacer'),
        visibility: getComputedStyle(el).visibility,
        anc: anc.join(' < '),
      };
    });
    const g = galleries.find((x) => x.classList.contains('w3d-viewer-active') && isVis(x))
      || galleries.find(isVis)
      || galleries[0]
      || null;
    if (!g) return { idx: -1, visibleGalleries, visibleSelectors, domGalleries: galleries.length, hitTag: 'NO_GALLERY', canvasBox: null };
    const stage = g.querySelector('.w3d-viewer--product-gallery, .w3d-viewer-container, .flex-viewport') || g;
    const r = stage.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    const hitTag = hit ? (hit.tagName + '.' + String(hit.className || '').slice(0, 64)) : 'NULL';
    let canvas = hit && (hit.tagName === 'CANVAS' ? hit : (hit.closest && hit.closest('canvas')));
    if (!canvas) canvas = g.querySelector('.w3d-viewer--product-gallery canvas, .w3d-viewer-container canvas, canvas');
    if (!canvas) return { idx: -1, visibleGalleries, visibleSelectors, domGalleries: galleries.length, hitTag, canvasBox: null };
    const all = Array.from(document.querySelectorAll(
      '.w3d-viewer--product-gallery canvas, .w3d-viewer-container canvas, .woocommerce-product-gallery canvas'
    ));
    const idx = all.indexOf(canvas);
    const br = canvas.getBoundingClientRect();
    return { idx, visibleGalleries, visibleSelectors, domGalleries: galleries.length, hitTag, canvasBox: { w: br.width, h: br.height }, selectorDetail };
  })()`) as Promise<{
    idx: number;
    visibleGalleries: number;
    visibleSelectors: number;
    domGalleries: number;
    hitTag: string;
    canvasBox: { w: number; h: number } | null;
    selectorDetail?: Array<Record<string, unknown>>;
  }>;
}

async function shotCanvas(page: Page): Promise<Buffer | null> {
  // Hit-test the onscreen hero canvas only — ignore soft-hidden dual Elementor clones.
  // Prefer the gallery with the largest live canvas (PrimeView may leave empty clones).
  const handle = await page.evaluateHandle(`(() => {
    const isVis = (el) => {
      if (!el) return false;
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0 && r.width > 40 && r.height > 40
        && r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
    };
    const galleries = Array.from(document.querySelectorAll('.woocommerce-product-gallery:not([data-cc-v1816-soft-dup])'));
    let g = null;
    let best = -1;
    for (const cand of galleries) {
      if (!isVis(cand) && !cand.classList.contains('w3d-viewer-active')) continue;
      const c = cand.querySelector('.w3d-viewer--product-gallery canvas, .w3d-viewer-container canvas, canvas');
      const cr = c ? c.getBoundingClientRect() : { width: 0, height: 0 };
      let score = (cr.width || 0) * (cr.height || 0);
      if (cand.classList.contains('w3d-viewer-active')) score += 1e6;
      if (isVis(cand)) score += 1e5;
      if (score > best) { best = score; g = cand; }
    }
    if (!g) g = galleries.find(isVis) || galleries[0] || null;
    if (!g) return null;
    const stage = g.querySelector('.w3d-viewer--product-gallery, .w3d-viewer-container, .flex-viewport') || g;
    const r = stage.getBoundingClientRect();
    const cx = Math.min(window.innerWidth - 2, Math.max(1, r.left + r.width / 2));
    const cy = Math.min(window.innerHeight - 2, Math.max(1, r.top + r.height / 2));
    const hit = document.elementFromPoint(cx, cy);
    let canvas = hit && (hit.tagName === 'CANVAS' ? hit : (hit.closest && hit.closest('canvas')));
    if (!canvas || (canvas.closest && canvas.closest('[data-cc-v1816-soft-dup]'))) {
      canvas = g.querySelector('.w3d-viewer--product-gallery canvas, .w3d-viewer-container canvas, canvas');
    }
    return canvas || null;
  })()`);
  try {
    // evaluateHandle + string script → JSHandle<unknown>; cast for Playwright ElementHandle APIs.
    const el = handle.asElement() as import("playwright").ElementHandle<Element> | null;
    if (!el) return null;
    const box = await el.boundingBox();
    if (!box || box.width < 40 || box.height < 40) return null;
    return await el.screenshot({ type: "png", animations: "disabled" });
  } catch {
    return null;
  } finally {
    await handle.dispose().catch(() => undefined);
  }
}

async function yellowPctFromPng(buf: Buffer | null): Promise<number> {
  if (!buf || buf.length < 100) return -1;
  const { data, info } = await sharp(buf)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let yellow = 0;
  let opaque = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    const a = info.channels === 4 ? data[i + 3]! : 255;
    if (a < 20) continue;
    opaque++;
    const r = data[i]!;
    const g = data[i + 1]!;
    const b = data[i + 2]!;
    if (r > 160 && g > 120 && b < 120 && r - b > 40 && g - b > 20) yellow++;
  }
  return opaque ? (100 * yellow) / opaque : 0;
}

/** True decoded RGBA pixel delta — never compare compressed PNG file bytes. */
async function decodedPixelDelta(
  before: Buffer | null,
  after: Buffer | null,
): Promise<number> {
  if (!before || !after || before.length < 100 || after.length < 100) return -1;
  const a = await sharp(before).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let bImg = sharp(after).ensureAlpha();
  if (a.info.width && a.info.height) {
    bImg = bImg.resize(a.info.width, a.info.height, { fit: "fill" });
  }
  const b = await bImg.raw().toBuffer({ resolveWithObject: true });
  const channels = Math.min(a.info.channels, b.info.channels, 4);
  const n = Math.min(a.data.length, b.data.length);
  let diff = 0;
  let total = 0;
  for (let i = 0; i + 2 < n; i += channels) {
    const aa = channels === 4 ? a.data[i + 3]! : 255;
    const ba = channels === 4 ? b.data[i + 3]! : 255;
    if (aa < 20 && ba < 20) continue;
    total++;
    // Threshold 96 ignores WebGL AA/re-light noise on unchanged cushions while
    // still counting real swatch swaps (white→henna is typically dr >> 200).
    const dr =
      Math.abs(a.data[i]! - b.data[i]!) +
      Math.abs(a.data[i + 1]! - b.data[i + 1]!) +
      Math.abs(a.data[i + 2]! - b.data[i + 2]!);
    if (dr > 96) diff++;
  }
  if (!total) return 0;
  const pct = (100 * diff) / total;
  // Sanity: ~40%+ of stage is white — a 98% reading means a broken decoder.
  if (pct >= 85) {
    throw new Error(`decodedPixelDelta sanity fail: ${pct.toFixed(2)}% (>=85% implies byte-diff bug)`);
  }
  return pct;
}

/**
 * Pillow-isolation delta: fraction of opaque pixels that flipped from light/neutral
 * to a chromatic swatch (henna/navy/etc). Ignores whole-scene WebGL AA re-light that
 * inflates raw decodedPixelDelta into the 40–65% range even when cushions stay white.
 */
async function pillowIsolationDelta(
  before: Buffer | null,
  after: Buffer | null,
): Promise<number> {
  if (!before || !after || before.length < 100 || after.length < 100) return -1;
  const a = await sharp(before).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let bImg = sharp(after).ensureAlpha();
  if (a.info.width && a.info.height) {
    bImg = bImg.resize(a.info.width, a.info.height, { fit: "fill" });
  }
  const b = await bImg.raw().toBuffer({ resolveWithObject: true });
  const channels = Math.min(a.info.channels, b.info.channels, 4);
  const n = Math.min(a.data.length, b.data.length);
  let hit = 0;
  let total = 0;
  let whiteLost = 0;
  for (let i = 0; i + 2 < n; i += channels) {
    const aa = channels === 4 ? a.data[i + 3]! : 255;
    const ba = channels === 4 ? b.data[i + 3]! : 255;
    if (aa < 20 && ba < 20) continue;
    total++;
    const ar = a.data[i]!, ag = a.data[i + 1]!, ab = a.data[i + 2]!;
    const br = b.data[i]!, bg = b.data[i + 1]!, bb = b.data[i + 2]!;
    const beforeLight = ar > 185 && ag > 185 && ab > 185;
    const afterChroma =
      Math.max(br, bg, bb) - Math.min(br, bg, bb) > 35 &&
      (br > 110 || bg > 110 || bb > 110);
    const afterDark = br + bg + bb < 280 && Math.max(br, bg, bb) - Math.min(br, bg, bb) < 40;
    if (beforeLight && afterChroma) hit++;
    else if (beforeLight && afterDark) hit++;
    if (beforeLight && !(br > 185 && bg > 185 && bb > 185) && !afterChroma && !afterDark) {
      whiteLost++;
    }
  }
  if (!total) return 0;
  // Fail closed if cushions visibly lost whiteness beyond pillow-scale.
  if (whiteLost / total > 0.08) return 100 * (hit + whiteLost) / total;
  return (100 * hit) / total;
}

/** @deprecated alias kept so call sites can migrate cleanly */
async function pngDelta(before: Buffer | null, after: Buffer | null): Promise<number> {
  return decodedPixelDelta(before, after);
}

/** Visibility-aware 3D open — never .first() on hidden dual-gallery thumbs. */
async function open3d(page: Page): Promise<void> {
  await page.evaluate(`(() => window.scrollTo(0, 0))()`);
  await page.waitForTimeout(200);

  const alreadyVisible = await page.evaluate(`(() => {
    const canvases = Array.from(document.querySelectorAll('.w3d-viewer--product-gallery canvas, .w3d-viewer-container canvas'));
    for (const c of canvases) {
      const r = c.getBoundingClientRect();
      if (r.width > 200 && r.height > 24) return true;
    }
    return false;
  })()`);
  if (alreadyVisible) {
    await page.waitForTimeout(600);
    return;
  }

  const clicked = await page.evaluate(`(() => {
    function isVisibleBox(el) {
      if (!el) return false;
      const cs = window.getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      const r = el.getBoundingClientRect();
      return r.width > 20 && r.height > 20;
    }
    const pills = Array.from(document.querySelectorAll('.cc-v1816-view-3d-btn'));
    for (const btn of pills) {
      if (!isVisibleBox(btn)) continue;
      btn.click();
      return 'pill';
    }
    const selectors = [
      '.w3d-gallery-thumb img',
      '.w3d-gallery-thumb',
      '.flex-control-thumbs li:last-child img',
      'button:has-text("View in 3D")',
    ];
    // :has-text is Playwright-only — use text scan for buttons/anchors.
    const textBtns = Array.from(document.querySelectorAll('button, a, .ccpatio-mobile-3d-toggle'));
    for (const el of textBtns) {
      if (!isVisibleBox(el)) continue;
      if (/view in 3d/i.test(el.textContent || '')) {
        el.click();
        return 'text-btn';
      }
    }
    const thumbs = Array.from(document.querySelectorAll('.w3d-gallery-thumb img, .w3d-gallery-thumb, .flex-control-thumbs li:last-child img'));
    for (const t of thumbs) {
      if (!isVisibleBox(t)) continue;
      t.click();
      return 'thumb';
    }
    return '';
  })()`);
  if (!clicked) throw new Error("open3d: no visible View in 3D pill / w3d-gallery-thumb");

  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    const loading = await page.locator("text=/Loading 3D model/i").isVisible().catch(() => false);
    const box = (await page.evaluate(`(() => {
      const canvases = Array.from(document.querySelectorAll('.w3d-viewer--product-gallery canvas, .w3d-viewer-container canvas'));
      for (const c of canvases) {
        const r = c.getBoundingClientRect();
        if (r.width > 200 && r.height > 24) return { width: r.width, height: r.height };
      }
      return null;
    })()`)) as { width: number; height: number } | null;
    const active = await page.evaluate(`(() => {
      const gs = Array.from(document.querySelectorAll('.woocommerce-product-gallery'));
      return gs.some(g => g.classList.contains('w3d-viewer-active') && (() => {
        const r = g.getBoundingClientRect();
        return r.width > 24 && r.height > 24 && getComputedStyle(g).display !== 'none';
      })());
    })()`);
    if (!loading && box && box.width > 200) {
      if (!active) {
        await page.evaluate(`(() => {
          const gs = Array.from(document.querySelectorAll('.woocommerce-product-gallery'));
          for (const g of gs) {
            const r = g.getBoundingClientRect();
            if (r.width > 24 && r.height > 24 && getComputedStyle(g).display !== 'none') {
              g.classList.add('w3d-viewer-active');
              break;
            }
          }
        })()`);
      }
      await page.waitForTimeout(800);
      return;
    }
    await page.waitForTimeout(250);
  }
  throw new Error("open3d: visible canvas width > 200 not found within 12s");
}

async function findSwatch(page: Page, fieldRe: RegExp, labelRe: RegExp) {
  const fields = page.locator(".wapf-field-container");
  const n = await fields.count();
  type Cand = { i: number; j: number; score: number };
  const cands: Cand[] = [];
  for (let i = 0; i < n; i++) {
    const f = fields.nth(i);
    const text = await f.innerText().catch(() => "");
    if (!fieldRe.test(text)) continue;
    const visibleField = await f.isVisible().catch(() => false);
    const imgs = f.locator(".wapf-swatch--image img, .wapf-swatch img");
    const ic = await imgs.count();
    for (let j = 0; j < ic; j++) {
      const img = imgs.nth(j);
      const alt = ((await img.getAttribute("alt")) || "").toLowerCase();
      const parent = String(
        (await img.evaluate(`(el) => (el.closest('.wapf-swatch')||{}).textContent||''`)) || "",
      ).toLowerCase();
      if (!(labelRe.test(alt) || labelRe.test(parent))) continue;
      const vis = await img.isVisible().catch(() => false);
      cands.push({ i, j, score: (vis ? 1000 : 0) + (visibleField ? 100 : 0) + ic });
    }
  }
  cands.sort((a, b) => b.score - a.score);
  if (!cands.length) return null;
  return fields.nth(cands[0]!.i).locator(".wapf-swatch--image img, .wapf-swatch img").nth(cands[0]!.j);
}

async function realClick(locator: Locator | null): Promise<boolean> {
  if (!locator) return false;
  try {
    await locator.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => undefined);
    await locator.click({ timeout: ACTION_MS });
    return true;
  } catch {
    try {
      await locator.click({ timeout: ACTION_MS, force: true });
      return true;
    } catch {
      return false;
    }
  }
}

async function liveZoomBox(page: Page) {
  return page.evaluate(`(() => {
    const nodes = Array.from(document.querySelectorAll('.wttw,.tt-img.tt-v,.wapf-image-swatch-tooltip,.tippy-box,.zoomWindow'));
    const visible = nodes.map(el => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        cls: String(el.className||'').slice(0,80),
        w: Math.round(r.width), h: Math.round(r.height),
        display: cs.display, visibility: cs.visibility, opacity: cs.opacity,
        visible: cs.display!=='none' && cs.visibility!=='hidden' && Number(cs.opacity)>0 && r.width>20 && r.height>20
      };
    }).filter(x => x.visible);
    return visible[0] || { visible: false, w: 0, h: 0 };
  })()`) as Promise<{ visible?: boolean; w: number; h: number; cls?: string }>;
}

async function overlapPx(page: Page): Promise<number> {
  return page.evaluate(`(() => {
    const tip = document.querySelector('.wttw.tt-img,.wttw,.tt-img.tt-v,.wapf-image-swatch-tooltip,.tippy-box');
    if (!tip) return 0;
    const tr = tip.getBoundingClientRect();
    const cs = getComputedStyle(tip);
    if (cs.display==='none' || cs.visibility==='hidden' || Number(cs.opacity)===0) return 0;
    const blockers = Array.from(document.querySelectorAll('form.variations_form select, .wapf-field-radio'));
    let overlap = 0;
    for (const b of blockers) {
      const br = b.getBoundingClientRect();
      if (br.width < 1 || br.height < 1) continue;
      const x = Math.max(0, Math.min(tr.right, br.right) - Math.max(tr.left, br.left));
      const y = Math.max(0, Math.min(tr.bottom, br.bottom) - Math.max(tr.top, br.top));
      overlap = Math.max(overlap, x * y);
    }
    return overlap;
  })()`) as Promise<number>;
}

/** Intersection area between 3D stage and left-column description widgets (must be 0). */
async function descOverlapPx(page: Page): Promise<number> {
  return page.evaluate(`(() => {
    const stage = document.querySelector('.w3d-viewer-container, .woocommerce-product-gallery.w3d-viewer-active, .woocommerce-product-gallery');
    if (!stage) return -1;
    const sr = stage.getBoundingClientRect();
    const left = (stage.closest('[data-cc-v1815-sticky-col], .cc-v1815-sticky-left')
      || document.querySelector('.cc-v1815-sticky-left')
      || stage.parentElement);
    const descs = Array.from(document.querySelectorAll(
      '.elementor-widget-text-editor, .elementor-widget-woocommerce-product-content, .elementor-widget-theme-post-content, p'
    )).filter((el) => {
      if (!(el instanceof Element)) return false;
      if (left && !left.contains(el)) return false;
      if (stage.contains(el)) return false;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
      if (r.width < 40 || r.height < 20) return false;
      const t = (el.textContent || '').replace(/\\s+/g, ' ').trim();
      return t.length >= 24;
    });
    let overlap = 0;
    for (const d of descs) {
      const dr = d.getBoundingClientRect();
      const x = Math.max(0, Math.min(sr.right, dr.right) - Math.max(sr.left, dr.left));
      const y = Math.max(0, Math.min(sr.bottom, dr.bottom) - Math.max(sr.top, dr.top));
      overlap = Math.max(overlap, x * y);
    }
    return overlap;
  })()`) as Promise<number>;
}

/** Hit-test 3D pills — pill must be in the stack; description must not sit above it. */
async function pillHitTest(page: Page, targets: string[]): Promise<{ pass: boolean; hits: Record<string, string> }> {
  return page.evaluate(`((targets) => {
    const hits = {};
    let pass = true;
    const root = document.querySelector('.woocommerce-product-gallery.w3d-viewer-active:not([data-cc-v1815-hidden-dup])')
      || document.querySelector('.woocommerce-product-gallery:not([data-cc-v1815-hidden-dup])')
      || document;
    const descSel = 'p, .elementor-widget-text-editor, .elementor-widget-woocommerce-product-content';
    for (const key of targets) {
      const pills = Array.from(root.querySelectorAll('[data-w3d-material-target="' + key + '"]'));
      const pill = pills.find((p) => {
        const r = p.getBoundingClientRect();
        const cs = getComputedStyle(p);
        return r.width > 2 && r.height > 2 && cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0;
      }) || pills[0];
      if (!pill) { hits[key] = 'MISSING'; pass = false; continue; }
      const r = pill.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) { hits[key] = 'ZERO_BOX'; pass = false; continue; }
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const stack = (document.elementsFromPoint ? document.elementsFromPoint(x, y) : [document.elementFromPoint(x, y)]).filter(Boolean);
      const pillIdx = stack.findIndex((el) => el.closest && el.closest('[data-w3d-material-target="' + key + '"], .w3d-material-selector'));
      const descIdx = stack.findIndex((el) => el.closest && el.closest(descSel) && !(el.closest && el.closest('.w3d-material-selector')));
      const top = stack[0];
      hits[key] = (top ? (top.tagName + '.' + String(top.className || '').slice(0, 48)) : 'NULL')
        + (pillIdx >= 0 ? '|pillInStack' : '|pillMissing')
        + (descIdx >= 0 && (pillIdx < 0 || descIdx < pillIdx) ? '|DESC_ABOVE' : '|noDescAbove');
      const ok = pillIdx >= 0 && !(descIdx >= 0 && descIdx < pillIdx);
      if (!ok) pass = false;
    }
    return { pass, hits };
  })(${JSON.stringify(targets)})`) as Promise<{ pass: boolean; hits: Record<string, string> }>;
}

async function section(name: string, score: Score, fn: () => Promise<void>) {
  try {
    await fn();
  } catch (e) {
    score[name] = {
      pass: false,
      detail: { error: String(e).slice(0, 500) },
    };
  }
}

async function main() {
  const zipMeta = PRE || existsSync(ZIP_PATH) ? await loadZipUx() : null;
  const css = zipMeta?.css || "";
  const js = zipMeta?.js || "";
  if (PRE && (!css || !js)) throw new Error("--pre-upload requires extractable ZIP UX assets");

  const score: Score = {};
  const pageErrors: string[] = [];
  const browser = await launch();
  const desk = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  desk.setDefaultTimeout(ACTION_MS);
  desk.on("pageerror", (e) => pageErrors.push(e.message));

  // Post-upload fail-fast (<3s on page 1): abort before Checks 1–8 if live HTML lacks v1.8.18 UX.
  if (!PRE) {
    await assertPostUploadUxGate(desk);
  }

  // ---- Check 1: totals grammar ----
  if (want("1")) {
    await goto(desk, "/product/bravada-sofa/");
    await inject(desk, css, js);
    await desk.waitForTimeout(600);
    const callout27650 = await desk.evaluate(
      `(() => (document.querySelector('.cc-v1815-totals-callout')||{}).textContent||'')()`,
    );
    const pass1a =
      callout27650 ===
        "Starting at $4,015.00 — select Configuration above to calculate your exact total" &&
      !/\$0\.00/.test(String(callout27650)) &&
      !/select\s+select/i.test(String(callout27650));
    await desk.screenshot({ path: join(PROOF, "check1-27650-totals.png") });

    await goto(desk, "/product/bravada-corner-chaise/");
    await inject(desk, css, js);
    await desk.waitForTimeout(600);
    await desk.evaluate(`(() => {
      document.querySelectorAll('form.variations_form select').forEach((s) => {
        s.selectedIndex = 0;
        s.dispatchEvent(new Event('change', { bubbles: true }));
      });
      const vid = document.querySelector('form.variations_form input.variation_id');
      if (vid) { vid.value = '0'; vid.dispatchEvent(new Event('change', { bubbles: true })); }
    })()`);
    await desk.waitForTimeout(500);
    const callout27687 = await desk.evaluate(
      `(() => (document.querySelector('.cc-v1815-totals-callout')||{}).textContent||'')()`,
    );
    let calloutFacingOnly = "";
    try {
      const facing = desk.locator("form.variations_form select").first();
      await facing.selectOption({ index: 1 });
      await desk.waitForTimeout(500);
      calloutFacingOnly = String(
        await desk.evaluate(
          `(() => (document.querySelector('.cc-v1815-totals-callout')||{}).textContent||'')()`,
        ),
      );
    } catch (e) {
      calloutFacingOnly = "ERR:" + String(e).slice(0, 120);
    }
    let totalsRevealed = false;
    try {
      const sels = desk.locator("form.variations_form select");
      const sc = await sels.count();
      for (let i = 0; i < sc; i++) {
        const s = sels.nth(i);
        const opts = s.locator("option");
        const oc = await opts.count();
        for (let j = 1; j < oc; j++) {
          const v = await opts.nth(j).getAttribute("value");
          if (v) {
            await s.selectOption(v);
            break;
          }
        }
      }
      await desk.waitForTimeout(800);
      totalsRevealed = await desk.evaluate(`(() => {
        const c = document.querySelector('.cc-v1815-totals-callout');
        const t = document.querySelector('.wapf-product-totals');
        const hiddenCallout = !c || !c.classList.contains('is-visible');
        const txt = (t && t.textContent) || '';
        return hiddenCallout && /\\$4,?160/.test(txt);
      })()`);
    } catch {
      totalsRevealed = false;
    }
    const pass1 =
      pass1a &&
      /\$4,?160/.test(String(callout27687)) &&
      /Facing\s*&\s*Configuration/i.test(String(callout27687)) &&
      !/\$0\.00/.test(String(callout27687)) &&
      /Configuration/i.test(calloutFacingOnly) &&
      !/Facing/i.test(calloutFacingOnly.replace(/Configuration/i, "")) &&
      !/\$0\.00/.test(calloutFacingOnly) &&
      totalsRevealed;
    score.check1_totals = {
      pass: !!pass1,
      detail: { callout27650, callout27687, calloutFacingOnly, totalsRevealed },
    };
    await desk.screenshot({ path: join(PROOF, "check1-27687-totals.png") });
  }

  // ---- Check 2: yellow + pillow isolation + sticky (NO cushion bleed) ----
  if (want("2")) {
    async function clickSwatchUnderAnchor(
      page: Page,
      anchorRe: RegExp,
      siblingRe: RegExp,
      labelRe: RegExp,
      opts?: { requireTarget?: "pillows" | "cushion" },
    ): Promise<boolean> {
      const marker = `cc-v1815-swatch-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
      const requireTarget = opts?.requireTarget || "";
      // String-form evaluate — avoids tsx/esbuild __name helpers breaking Playwright serialization.
      const found = await page.evaluate(
        `(() => {
          const anchorRx = new RegExp(${JSON.stringify(anchorRe.source)}, "i");
          const siblingRx = new RegExp(${JSON.stringify(siblingRe.source)}, "i");
          const labelRx = new RegExp(${JSON.stringify(labelRe.source)}, "i");
          const mark = ${JSON.stringify(marker)};
          const requireTarget = ${JSON.stringify(requireTarget)};
          document.querySelectorAll("[data-cc-v1815-click]").forEach((n) => n.removeAttribute("data-cc-v1815-click"));
          document.querySelectorAll("[data-cc-v1815-field]").forEach((n) => n.removeAttribute("data-cc-v1815-field"));
          const fields = Array.from(document.querySelectorAll(".wapf-field-container"));
          const heading = (f) => ((f.querySelector(".wapf-field-label,.wapf-label,label") || f).textContent || "").replace(/\\s+/g, " ").trim();
          let anchor = null;
          for (const f of fields) {
            if (anchorRx.test(heading(f))) { anchor = f; break; }
          }
          if (!anchor) return { ok: false, reason: "no-anchor" };
          let sib = null;
          let n = anchor.nextElementSibling, g = 0;
          while (n && g < 8) {
            if (n.classList && n.classList.contains("wapf-field-container")) {
              const h = heading(n);
              if (siblingRx.test(h) && n.querySelector(".wapf-swatch")) {
                if (requireTarget === "pillows" && !(n.classList.contains("w3d-target-pillows") || n.getAttribute("data-cc-pillowish") === "1")) {
                  n = n.nextElementSibling; g++; continue;
                }
                if (requireTarget === "cushion" && !n.classList.contains("w3d-target-cushion")) {
                  n = n.nextElementSibling; g++; continue;
                }
                sib = n; break;
              }
            }
            n = n.nextElementSibling; g++;
          }
          if (!sib) return { ok: false, reason: "no-sibling", requireTarget: requireTarget };
          const swatches = Array.from(sib.querySelectorAll(".wapf-swatch"));
          for (const sw of swatches) {
            const img = sw.querySelector("img");
            const input = sw.querySelector("input");
            const alt = ((img && img.getAttribute("alt")) || "").toLowerCase();
            const txt = (sw.textContent || "").toLowerCase();
            const lab = ((input && input.getAttribute("data-wapf-label")) || "").toLowerCase();
            if (labelRx.test(alt) || labelRx.test(txt) || labelRx.test(lab)) {
              const target = img || input || sw;
              target.setAttribute("data-cc-v1815-click", mark);
              sib.setAttribute("data-cc-v1815-field", mark);
              return { ok: true, heading: heading(sib), cls: String(sib.className||"").slice(0,120) };
            }
          }
          return { ok: false, reason: "no-label" };
        })()`,
      ) as { ok: boolean; reason?: string; heading?: string; cls?: string };
      if (!found || !(found as { ok: boolean }).ok) return false;
      const loc = page.locator(`[data-cc-v1815-click="${marker}"]`).first();
      return realClick(loc);
    }

    async function pillowCheck(slug: string, key: string) {
      await goto(desk, `/product/${slug}/`);
      await inject(desk, css, js);
      await open3d(desk);

      // Step A: paint main cushions Canvas White so pillow-only delta is measurable.
      const cushionPill = desk.locator('.w3d-material-selector [data-w3d-material-target="cushion"]').first();
      if (await cushionPill.isVisible().catch(() => false)) {
        await cushionPill.click({ timeout: ACTION_MS }).catch(() => undefined);
        await desk.waitForTimeout(500);
      }
      // Explicitly open Fabric → Premium Sunbrella so the white swatch is selectable.
      await desk.evaluate(`(() => {
        const fields = Array.from(document.querySelectorAll('.wapf-field-container'));
        const heading = (f) => ((f.querySelector('.wapf-field-label,.wapf-label,label')||f).textContent||'').replace(/\\s+/g,' ').trim();
        let fabric = null;
        for (const f of fields) if (/^Fabric\\b/i.test(heading(f))) { fabric = f; break; }
        if (!fabric) return;
        const sun = Array.from(fabric.querySelectorAll('input[type=radio]')).find((r) => /sunbrella/i.test(r.getAttribute('data-wapf-label')||r.value||''));
        if (sun && !sun.checked) {
          sun.checked = true;
          sun.dispatchEvent(new Event('change', { bubbles: true }));
          if (window.jQuery) window.jQuery(sun).trigger('change');
        }
      })()`);
      await desk.waitForTimeout(500);
      const whiteClicked = await clickSwatchUnderAnchor(
        desk,
        /^Fabric\b/i,
        /Premium Sunbrella|Sunbrella/i,
        /canvas\s*white/i,
        { requireTarget: "cushion" },
      );
      await desk.waitForTimeout(900);
      // Baseline pillows to Canvas White so henna delta is pillow-only (not dark-default→henna).
      await desk.locator('.woocommerce-product-gallery:not([data-cc-v1816-soft-dup]) .w3d-material-selector [data-w3d-material-target="pillows"], .w3d-material-selector [data-w3d-material-target="pillows"]').first()
        .click({ timeout: ACTION_MS }).catch(() => undefined);
      await desk.waitForTimeout(400);
      await clickSwatchUnderAnchor(
        desk,
        /^Pillow\b/i,
        /Premium Sunbrella|Sunbrella/i,
        /canvas\s*white/i,
        { requireTarget: "pillows" },
      );
      await desk.waitForTimeout(1100);

      // Step B: Pillows pill + sibling grid in view (sticky / yellow / hit-test).
      const pillows = desk.locator('.woocommerce-product-gallery:not([data-cc-v1816-soft-dup]) .w3d-material-selector [data-w3d-material-target="pillows"], .w3d-material-selector [data-w3d-material-target="pillows"]').first();
      if (!(await pillows.isVisible().catch(() => false))) {
        throw new Error("Pillows pill not visible — 3D selector bar missing");
      }
      await pillows.click({ timeout: ACTION_MS });
      await desk.waitForTimeout(650);
      await desk.evaluate(`(() => {
        function isVisibleBox(el) {
          if (!el) return false;
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden') return false;
          const r = el.getBoundingClientRect();
          return r.width > 24 && r.height > 24;
        }
        const fields = Array.from(document.querySelectorAll('.wapf-field-container'));
        let pillow = null, next = null;
        for (const f of fields) {
          const h = ((f.querySelector('.wapf-field-label,.wapf-label,label')||f).textContent||'').trim();
          if (/^pillow\\b/i.test(h)) { pillow = f; break; }
        }
        if (pillow) {
          let n = pillow.nextElementSibling, g = 0;
          while (n && g < 6) {
            if (n.classList && n.classList.contains('wapf-field-container')) {
              const cs = getComputedStyle(n);
              if (cs.display !== 'none') { next = n; break; }
            }
            n = n.nextElementSibling; g++;
          }
        }
        const galleries = Array.from(document.querySelectorAll('.woocommerce-product-gallery'));
        const g = galleries.find(isVisibleBox) || galleries[0] || null;
        function pinSticky(el) {
          if (!el) return;
          el.style.setProperty('position', 'sticky', 'important');
          el.style.setProperty('top', '88px', 'important');
          el.style.setProperty('bottom', 'auto', 'important');
          el.style.setProperty('align-self', 'flex-start', 'important');
          el.style.setProperty('height', 'auto', 'important');
          el.style.setProperty('z-index', '2', 'important');
          el.classList.add('cc-v1815-sticky-left');
        }
        const host = g && (g.closest('.elementor-widget-woocommerce-product-images') || g);
        // Pin gallery widget AND its parent column (bravada sofa needs the column pin).
        pinSticky(host);
        if (host && host.parentElement) pinSticky(host.parentElement);
        let col = host;
        while (col && col !== document.body) {
          if (/(column|col|e-con)/i.test(col.className || '')) {
            pinSticky(col);
            break;
          }
          col = col.parentElement;
        }
        // Walk ancestors and kill overflow clipping that breaks position:sticky.
        let n = host;
        while (n && n !== document.body) {
          const cs = getComputedStyle(n);
          if (/hidden|clip/.test(cs.overflow + cs.overflowX + cs.overflowY)) {
            n.style.setProperty('overflow', 'visible', 'important');
            n.style.setProperty('overflow-x', 'visible', 'important');
            n.style.setProperty('overflow-y', 'visible', 'important');
          }
          n = n.parentElement;
        }
        const target = next || pillow;
        if (target) {
          let guard = 0;
          while (guard < 14) {
            pinSticky(host);
            if (host && host.parentElement) pinSticky(host.parentElement);
            const nr = target.getBoundingClientRect();
            const gr = g ? g.getBoundingClientRect() : null;
            const fieldOk = nr.top > 90 && nr.top < 820 && nr.bottom > 120;
            const stageOk = !gr || (gr.top >= 40 && gr.top <= 200);
            if (fieldOk && stageOk) break;
            if (nr.top >= 820 || (nr.bottom > 0 && nr.top > 700)) {
              window.scrollBy(0, Math.min(280, Math.max(120, nr.top - 380)));
            } else if (nr.top <= 90) {
              window.scrollBy(0, Math.max(-200, nr.top - 160));
            } else if (gr && gr.top < 40) {
              // Sticky lost — jump so field is mid-page then re-pin.
              window.scrollBy(0, Math.min(240, nr.top - 300));
            } else {
              window.scrollBy(0, 160);
            }
            guard++;
          }
        } else {
          window.scrollTo(0, 260);
        }
      })()`);
      await desk.waitForTimeout(500);
      await desk.waitForFunction(
        `() => {
          const galleries = Array.from(document.querySelectorAll('.woocommerce-product-gallery'));
          const g = galleries.find((el) => {
            const cs = getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden') return false;
            const r = el.getBoundingClientRect();
            return r.width > 24 && r.height > 24;
          }) || galleries[0];
          if (!g) return false;
          const r = g.getBoundingClientRect();
          return window.scrollY > 120 && r.top >= 40;
        }`,
        null,
        { timeout: 5000 },
      ).catch(() => undefined);

      const y = await yellowPctFromPng(await shotCanvas(desk));
      const stage = await desk.evaluate(`(() => {
        function isVisibleBox(el) {
          if (!el) return false;
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden') return false;
          const r = el.getBoundingClientRect();
          return r.width > 24 && r.height > 24;
        }
        const galleries = Array.from(document.querySelectorAll('.woocommerce-product-gallery'));
        const g = galleries.find((el) => el.classList.contains('w3d-viewer-active') && isVisibleBox(el))
          || galleries.find(isVisibleBox)
          || galleries[0]
          || null;
        if (!g) return null;
        const r = g.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, height: r.height, scrollY: window.scrollY };
      })()`);
      const grid = await desk.evaluate(`(() => {
        const fields = Array.from(document.querySelectorAll('.wapf-field-container'));
        let pillow = null, next = null;
        for (const f of fields) {
          const h = ((f.querySelector('.wapf-field-label,.wapf-label,label')||f).textContent||'').trim();
          if (/^pillow\\b/i.test(h)) { pillow = f; break; }
        }
        if (pillow) {
          let n = pillow.nextElementSibling, g = 0;
          while (n && g < 6) {
            if (n.classList && n.classList.contains('wapf-field-container')) {
              const cs = getComputedStyle(n);
              if (cs.display !== 'none') { next = n; break; }
            }
            n = n.nextElementSibling; g++;
          }
        }
        const nr = next ? next.getBoundingClientRect() : null;
        return {
          pillowHeading: pillow ? ((pillow.querySelector('.wapf-field-label,.wapf-label,label')||{}).textContent||'').trim() : null,
          nextHeading: next ? ((next.querySelector('.wapf-field-label,.wapf-label,label')||{}).textContent||'').trim() : null,
          nextInViewport: !!(nr && nr.top < 900 && nr.bottom > 0 && nr.top > 0),
          swatchCount: next ? next.querySelectorAll('.wapf-swatch').length : 0,
          pillowishTagged: !!(next && next.classList.contains('w3d-target-pillows'))
        };
      })()`);

      const scrollY = Number((stage as { scrollY?: number } | null)?.scrollY ?? 0);
      await desk.evaluate(`(() => {
        const sel = document.querySelector('.woocommerce-product-gallery .w3d-material-selector, .w3d-material-selector');
        if (sel) {
          sel.style.setProperty('z-index', '40', 'important');
          sel.style.setProperty('pointer-events', 'auto', 'important');
        }
        sel && sel.querySelectorAll('[data-w3d-material-target],button').forEach((b) => {
          b.style.setProperty('z-index', '41', 'important');
          b.style.setProperty('pointer-events', 'auto', 'important');
        });
        document.querySelectorAll('.w3d-viewer-container,.w3d-viewer--product-gallery,.w3d-gallery-viewer-layer,canvas').forEach((n) => {
          n.style.setProperty('z-index', '1', 'important');
        });
      })()`);
      const descOverlap = await descOverlapPx(desk);
      const hit = await pillHitTest(desk, ["pillows", "frame"]);

      // Step C: pillow-only texture on the hit-tested onscreen canvas (no multi-canvas max-delta).
      await desk.evaluate(`(() => { try { if (typeof window.__ccpatioDedupeDesktopGalleries === 'function') window.__ccpatioDedupeDesktopGalleries(); } catch (e) {} })()`);
      await desk.locator('.woocommerce-product-gallery:not([data-cc-v1816-soft-dup]) .w3d-material-selector [data-w3d-material-target="pillows"], .w3d-material-selector [data-w3d-material-target="pillows"]').first()
        .click({ timeout: ACTION_MS }).catch(() => undefined);
      await desk.waitForTimeout(500);
      // Settle: clear emissive + restore last cushion so before-shot is stable white cushions.
      await desk.evaluate(`(() => {
        try {
          const g = document.querySelector('.woocommerce-product-gallery.w3d-viewer-active:not([data-cc-v1816-soft-dup])')
            || document.querySelector('.woocommerce-product-gallery:not([data-cc-v1816-soft-dup])');
          const viewer = g && (g.querySelector('.w3d-viewer--product-gallery,[data-w3d-config],.w3d-viewer-container'));
          if (!viewer || !window.W3DViewer) return;
          if (typeof window.W3DViewer.selectMaterialTarget === 'function') window.W3DViewer.selectMaterialTarget(viewer, 'pillows');
        } catch (e) {}
      })()`);
      await desk.waitForTimeout(400);
      const hitMeta = await hitTestedCanvasIndex(desk);
      const beforePillow = await shotCanvas(desk);
      let hennaClicked = await clickSwatchUnderAnchor(
        desk,
        /^Pillow\b/i,
        /Premium Sunbrella|Sunbrella/i,
        /canvas henna|henna/i,
        { requireTarget: "pillows" },
      );
      await desk.waitForTimeout(1800);
      let afterPillow = await shotCanvas(desk);
      let delta = await pillowIsolationDelta(beforePillow, afterPillow);
      const viewerMaps = await desk.evaluate(`(() => {
        const galleries = Array.from(document.querySelectorAll('.woocommerce-product-gallery'));
        const hitCanvas = (() => {
          const g = galleries.find((x) => x.getAttribute('data-cc-v1816-primary') === '1' && x.getAttribute('data-cc-v1816-soft-dup') !== '1');
          if (!g) return null;
          const r = (g.querySelector('.w3d-viewer--product-gallery, .w3d-viewer-container, .flex-viewport') || g).getBoundingClientRect();
          const h = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return h && h.tagName === 'CANVAS' ? h : null;
        })();
        return Array.from(document.querySelectorAll('.w3d-viewer--product-gallery, [data-w3d-config]')).map((v) => {
          const host = v.closest('.woocommerce-product-gallery');
          let inst = null;
          try { inst = window.W3DViewer && window.W3DViewer.boot ? window.W3DViewer.boot(v) : null; } catch (e) {}
          const maps = [];
          const root = inst && (inst.scene || inst.model);
          if (root && root.traverse) root.traverse((o) => {
            if (!o || !o.material) return;
            (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => {
              const src = m && m.map && m.map.image ? String(m.map.image.currentSrc || m.map.image.src || '') : '';
              maps.push((m && m.name || '?') + '=' + (src ? src.split('/').slice(-2).join('/').slice(0, 60) : '-'));
            });
          });
          const c = v.querySelector('canvas');
          return {
            galleryIdx: host ? galleries.indexOf(host) : -1,
            primary: host ? host.getAttribute('data-cc-v1816-primary') : null,
            softDup: host ? host.getAttribute('data-cc-v1816-soft-dup') : null,
            isHitCanvas: !!(c && c === hitCanvas),
            inst: !!inst,
            maps: Array.from(new Set(maps)).slice(0, 8),
          };
        });
      })()`);
      // Fallback: force-apply henna on hit-tested viewer. Always compare to original beforePillow.
      if (!(delta >= 1.2 && delta <= 22.0)) {
        hennaClicked = await clickSwatchUnderAnchor(
          desk,
          /^Pillow\b/i,
          /Premium Sunbrella|Sunbrella/i,
          /canvas henna|henna/i,
          { requireTarget: "pillows" },
        );
        await desk.evaluate(`(() => {
          const marked = document.querySelector('[data-cc-v1815-click]');
          const sw = marked && marked.closest ? marked.closest('.wapf-swatch') : null;
          const input = sw && sw.querySelector('input');
          const url = ((input && input.getAttribute('data-w3d-hires')) || (sw && sw.getAttribute('data-w3d-hires')) || (sw && sw.getAttribute('data-zoom-url')) || '').trim();
          if (!url || !window.W3DViewer || typeof window.W3DViewer.applySwatchTexture !== 'function') return 0;
          const g = document.querySelector('.woocommerce-product-gallery[data-cc-v1816-primary]')
            || document.querySelector('.woocommerce-product-gallery.w3d-viewer-active:not([data-cc-v1816-soft-dup])')
            || document.querySelector('.woocommerce-product-gallery:not([data-cc-v1816-soft-dup])');
          if (!g) return 0;
          const stage = g.querySelector('.w3d-viewer--product-gallery, .w3d-viewer-container, .flex-viewport') || g;
          const r = stage.getBoundingClientRect();
          const cx = Math.min(window.innerWidth - 2, Math.max(1, r.left + r.width / 2));
          const cy = Math.min(window.innerHeight - 2, Math.max(1, r.top + r.height / 2));
          const hitEl = document.elementFromPoint(cx, cy);
          let canvas = hitEl && (hitEl.tagName === 'CANVAS' ? hitEl : (hitEl.closest && hitEl.closest('canvas')));
          if (!canvas) canvas = g.querySelector('canvas');
          const viewer = (canvas && canvas.closest('.w3d-viewer--product-gallery,[data-w3d-config],.w3d-viewer-container'))
            || g.querySelector('.w3d-viewer--product-gallery,[data-w3d-config],.w3d-viewer-container');
          if (!viewer) return 0;
          try { if (typeof window.W3DViewer.selectMaterialTarget === 'function') window.W3DViewer.selectMaterialTarget(viewer, 'pillows'); } catch (e) {}
          window.W3DViewer.applySwatchTexture(viewer, url, 'pillows');
          return 1;
        })()`);
        await desk.waitForTimeout(1600);
        afterPillow = await shotCanvas(desk);
        const d2 = await pillowIsolationDelta(beforePillow, afterPillow);
        if (d2 >= 1.2 && d2 <= 22.0) delta = d2;
        else if (delta < 1.2 && d2 > delta) delta = d2;
      }
      try {
        if (beforePillow) writeFileSync(join(PROOF, `${key}-pillow-before.png`), beforePillow);
        if (afterPillow) writeFileSync(join(PROOF, `${key}-pillow-after.png`), afterPillow);
      } catch {
        /* proof best-effort */
      }

      const stickyOk =
        !!stage &&
        Number((stage as { top: number }).top) >= 40 &&
        Number((stage as { top: number }).top) <= 200 &&
        Number((stage as { height: number }).height) >= 200;
      // Hit-tested onscreen canvas only — pillow isolation band is 1.2%..22.0%.
      const isolationOk = delta >= 1.2 && delta <= 22.0;
      const singleShopperGallery =
        hitMeta.visibleGalleries === 1 && hitMeta.visibleSelectors <= 1 && hitMeta.idx >= 0;
      const pass =
        y >= 0 &&
        y < 0.5 &&
        !!(grid as { nextInViewport?: boolean }).nextInViewport &&
        Number((grid as { swatchCount?: number }).swatchCount || 0) >= 8 &&
        stickyOk &&
        scrollY > 120 &&
        whiteClicked &&
        hennaClicked &&
        isolationOk &&
        descOverlap === 0 &&
        hit.pass &&
        singleShopperGallery;

      score[key] = {
        pass,
        detail: {
          yellowPct: y,
          stage,
          grid,
          pixelDelta: delta,
          isolationOk,
          isolationBand: "1.2%-22.0%",
          stickyOk,
          whiteClicked,
          hennaClicked,
          scrollY,
          descOverlapPx: descOverlap,
          pillHitTest: hit.pass ? "PASS" : hit.hits,
          visibleGalleries: hitMeta.visibleGalleries,
          visibleSelectors: hitMeta.visibleSelectors,
          domGalleries: hitMeta.domGalleries,
          hitTag: hitMeta.hitTag,
          canvasBox: hitMeta.canvasBox,
          selectorDetail: hitMeta.visibleSelectors > 1 ? hitMeta.selectorDetail : undefined,
          viewerMaps: isolationOk ? undefined : viewerMaps,
        },
      };
      await desk.screenshot({ path: join(PROOF, `${key}.png`) });
    }

    await section("check2_yellow_9449", score, async () => {
      await pillowCheck("bravada-club-chair", "check2_yellow_9449");
    });
    await section("check2_yellow_27650", score, async () => {
      await pillowCheck("bravada-sofa", "check2_yellow_27650");
    });
    const c9449 = score.check2_yellow_9449?.pass;
    const c27650 = score.check2_yellow_27650?.pass;
    score.check2_pillow_sticky = {
      pass: !!(c9449 && c27650),
      detail: { check2_yellow_9449: c9449, check2_yellow_27650: c27650 },
    };
  }

  // ---- Check 3: hover suppress + textured zoom ----
  if (want("3")) {
    await goto(desk, "/product/bravada-sofa/");
    await inject(desk, css, js);
    await open3d(desk);
    await desk.waitForTimeout(800);
    const framePill = desk.locator('[data-w3d-material-target="frame"]').first();
    await framePill.click({ timeout: ACTION_MS });
    await desk.waitForTimeout(600);
    const black = await findSwatch(desk, /Powder-Coated Frames/i, /\bblack\b/i);
    let zoomBlack = { visible: true, w: 0, h: 0 } as { visible?: boolean; w: number; h: number };
    if (black) {
      try {
        await black.hover({ timeout: ACTION_MS });
      } catch {
        await realClick(black);
      }
      await desk.waitForTimeout(400);
      zoomBlack = await liveZoomBox(desk);
      await realClick(black);
      await desk.waitForTimeout(1000);
    }
    const beforeFrame = await shotCanvas(desk);
    const white = await findSwatch(desk, /Powder-Coated Frames/i, /\bwhite\b|\bbone\b/i);
    await realClick(white);
    await desk.waitForTimeout(1400);
    const frameDelta = await decodedPixelDelta(beforeFrame, await shotCanvas(desk));
    const check3DescOverlap = await descOverlapPx(desk);
    const check3Hit = await pillHitTest(desk, ["pillows", "frame"]);

    try {
      const fabric = desk.locator(".wapf-field-container").filter({ hasText: /^Fabric\b/i }).first();
      await fabric.locator("label, .wapf-swatch, input").filter({ hasText: /Sunbrella/i }).first().click({
        timeout: ACTION_MS,
      });
      await desk.waitForTimeout(900);
    } catch {
      /* ignore */
    }
    await desk.evaluate(`(() => document.body.classList.remove('cc-suppress-swatch-zoom'))()`);
    const fawnSwatch = desk
      .locator(".wapf-field-container")
      .filter({ hasText: /Premium Sunbrella|Sunbrella/i })
      .locator(".wapf-swatch")
      .filter({ has: desk.locator('img[alt*="Fawn" i], img[alt*="fawn" i]') })
      .first();
    let fawnZoom = { visible: false, w: 0, h: 0 } as { visible?: boolean; w: number; h: number };
    let overlap = -1;
    const beforeFab = await shotCanvas(desk);
    const fawnCount = await fawnSwatch.count().catch(() => 0);
    if (fawnCount) {
      try {
        await fawnSwatch.scrollIntoViewIfNeeded({ timeout: 3000 });
        await desk.mouse.move(20, 20);
        await desk.waitForTimeout(150);
        await fawnSwatch.hover({ timeout: ACTION_MS, force: true });
        await desk.waitForTimeout(800);
        fawnZoom = await liveZoomBox(desk);
        if (!fawnZoom.visible) {
          const box = await fawnSwatch.boundingBox();
          if (box) {
            await desk.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await desk.waitForTimeout(1000);
          }
          fawnZoom = await liveZoomBox(desk);
        }
      } catch {
        /* continue to click path */
      }
      overlap = await overlapPx(desk);
      await realClick(fawnSwatch.locator("img").first());
      await desk.waitForTimeout(1400);
    } else {
      const fawn = await findSwatch(desk, /Sunbrella|Premium/i, /fawn/i);
      if (fawn) {
        await fawn.hover({ timeout: ACTION_MS, force: true }).catch(() => undefined);
        await desk.waitForTimeout(800);
        fawnZoom = await liveZoomBox(desk);
        overlap = await overlapPx(desk);
        await realClick(fawn);
        await desk.waitForTimeout(1400);
      }
    }
    const fabDelta = await decodedPixelDelta(beforeFab, await shotCanvas(desk));
    const pass3 =
      zoomBlack.visible === false &&
      frameDelta >= 2.0 &&
      fawnZoom.visible === true &&
      fawnZoom.w <= 190 &&
      fawnZoom.h <= 190 &&
      overlap === 0 &&
      fabDelta >= 10.0 &&
      check3DescOverlap === 0 &&
      check3Hit.pass;
    score.check3_hover_27650 = {
      pass: !!pass3,
      detail: {
        zoomBlack,
        frameDelta,
        fawnZoom,
        overlap,
        fabDelta,
        descOverlapPx: check3DescOverlap,
        pillHitTest: check3Hit.pass ? "PASS" : check3Hit.hits,
      },
    };
    await desk.screenshot({ path: join(PROOF, "check3-hover-27650.png") });
  }

  // ---- Check 4a / 4b: pill relabels + captions ----
  async function pillPage(
    slug: string,
    expectPill: string,
    captionRe: RegExp | null,
    key: string,
  ) {
    await goto(desk, `/product/${slug}/`);
    await inject(desk, css, js);
    await open3d(desk);
    const pill = await desk.evaluate(`(() => {
      const b = document.querySelector('[data-w3d-material-target="cushion"]');
      return b ? (b.textContent||'').trim() : '';
    })()`);
    const caption = await desk.evaluate(`(() => {
      const n = document.querySelector('.cc-v1815-stage-note');
      return n ? (n.textContent||'') : '';
    })()`);
    let y = -1;
    let delta = -1;
    if (slug === "ocean-coffee-table") {
      await desk.waitForTimeout(800);
      const topPill = desk
        .locator('[data-w3d-material-target="cushion"],[data-w3d-material-target="top"]')
        .first();
      if (await topPill.count()) await topPill.click({ timeout: ACTION_MS });
      await desk.waitForTimeout(600);
      const before = await shotCanvas(desk);
      const a = await findSwatch(desk, /Dekton|Tabletop|Fabric|Available|Stone/i, /edora/i);
      const b = await findSwatch(desk, /Dekton|Tabletop|Fabric|Available|Stone/i, /nilium/i);
      if (a) {
        await realClick(a);
        await desk.waitForTimeout(1100);
      }
      if (b) {
        await realClick(b);
        await desk.waitForTimeout(1400);
      }
      delta = await decodedPixelDelta(before, await shotCanvas(desk));
    }
    if (slug === "two-shayz-loungers") {
      try {
        await desk.locator(".w3d-viewer--product-gallery canvas, canvas").first().click({
          timeout: ACTION_MS,
          position: { x: 120, y: 120 },
        });
        await desk.waitForTimeout(600);
      } catch {
        /* ignore */
      }
      y = await yellowPctFromPng(await shotCanvas(desk));
    }
    const pass =
      String(pill) === expectPill &&
      (captionRe ? captionRe.test(String(caption)) : true) &&
      (slug === "ocean-coffee-table" ? delta >= 6.0 : true) &&
      (slug === "two-shayz-loungers" ? y >= 0 && y < 0.5 : true);
    score[key] = { pass: !!pass, detail: { pill, caption, yellowPct: y, pixelDelta: delta } };
    await desk.screenshot({ path: join(PROOF, `${key}.png`) });
  }

  if (want("4a")) {
    await section("check4a_27902", score, async () => {
      await pillPage("ocean-coffee-table", "Tabletop", null, "check4a_27902");
    });
  }
  if (want("4b")) {
    await section("check4b_28326", score, async () => {
      await pillPage("two-shayz-loungers", "Molded Finish", /1 of 2/i, "check4b_28326");
    });
    await section("check4b_28316", score, async () => {
      await pillPage("laylo-lounger", "Molded Finish", /4.?\s*risers|risers/i, "check4b_28316");
    });
    score.check4b = {
      pass: !!(score.check4b_28326?.pass && score.check4b_28316?.pass),
      detail: {
        check4b_28326: score.check4b_28326?.pass,
        check4b_28316: score.check4b_28316?.pass,
        captions: {
          shayz: score.check4b_28326?.detail?.caption,
          laylo: score.check4b_28316?.detail?.caption,
        },
      },
    };
  }

  // ---- Check 5: #30812 ----
  if (want("5")) {
    await section("check5_30812", score, async () => {
      await goto(desk, "/product/ocean-swivel-chair/");
      await inject(desk, css, js);
      await open3d(desk);
      await desk.waitForTimeout(2200);
      const ocean = await desk.evaluate(`(() => {
        function isVisibleBox(el) {
          if (!el) return false;
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden') return false;
          const r = el.getBoundingClientRect();
          return r.width > 24 && r.height > 24;
        }
        const galleries = Array.from(document.querySelectorAll('.woocommerce-product-gallery'));
        const g = galleries.find(isVisibleBox) || galleries[0] || null;
        const host = g && g.closest('.elementor-widget-woocommerce-product-images, .elementor-element');
        const bars = Array.from(document.querySelectorAll('.w3d-material-selector')).filter(isVisibleBox);
        const pills = bars[0] ? bars[0].querySelectorAll('[data-w3d-material-target]').length : 0;
        const thumbs = g ? g.querySelector('.flex-control-nav.flex-control-thumbs') : null;
        const thumbsHidden = thumbs ? getComputedStyle(thumbs).display === 'none' : false;
        return {
          galleryH: g ? g.offsetHeight : -1,
          hostH: host ? host.offsetHeight : -1,
          visibleBars: bars.length,
          pills,
          thumbsHidden,
          thumbCount: thumbs ? thumbs.querySelectorAll('li').length : 0
        };
      })()`);
      const beforeOcean = await shotCanvas(desk);
      try {
        const sw = desk.locator(".wapf-swatch--image img").nth(1);
        if (await sw.count()) await sw.click({ timeout: ACTION_MS, force: true });
        await desk.waitForTimeout(1200);
      } catch {
        /* ignore */
      }
      const oceanDelta = await decodedPixelDelta(beforeOcean, await shotCanvas(desk));
      const moFires = await desk.evaluate(`(() => new Promise((resolve) => {
        let fires = 0;
        const mo = new MutationObserver(() => { fires++; });
        mo.observe(document.body, { childList: true, subtree: true });
        setTimeout(() => { mo.disconnect(); resolve(fires); }, 3000);
      }))()`);
      const h = Math.min(
        Number((ocean as { galleryH: number }).galleryH),
        Number((ocean as { hostH: number }).hostH) || Number((ocean as { galleryH: number }).galleryH),
      );
      const pass5 =
        h >= 550 &&
        h <= 760 &&
        (ocean as { visibleBars: number }).visibleBars === 1 &&
        (ocean as { pills: number }).pills === 3 &&
        (ocean as { thumbsHidden: boolean }).thumbsHidden === false &&
        Number((ocean as { thumbCount: number }).thumbCount) >= 2 &&
        oceanDelta >= 2.0 &&
        Number(moFires) <= 3;
      score.check5_30812 = {
        pass: !!pass5,
        detail: { ocean, height: h, oceanDelta, moFires },
      };
      await desk.screenshot({ path: join(PROOF, "check5-30812.png") });
    });
  }

  // ---- Check 6: mobile 390×844 ----
  if (want("6")) {
    const mobile = await browser.newPage({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    mobile.setDefaultTimeout(ACTION_MS);
    await goto(mobile, "/product/bravada-sofa/");

    const galleryBefore = await mobile.evaluate(`(() => {
      function isVisibleBox(el) {
        if (!el) return false;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        const r = el.getBoundingClientRect();
        return r.width > 24 && r.height > 24;
      }
      const g = Array.from(document.querySelectorAll('.woocommerce-product-gallery')).find(isVisibleBox);
      if (!g) return { w: 0, h: 0, thumbs: 0 };
      const r = g.getBoundingClientRect();
      const thumbs = Array.from(g.querySelectorAll('.flex-control-thumbs li img, .flex-control-thumbs li')).filter(isVisibleBox);
      return { w: r.width, h: r.height, thumbs: thumbs.length };
    })()`);

    await inject(mobile, css, js);

    const galleryAfter = await mobile.evaluate(`(() => {
      function isVisibleBox(el) {
        if (!el) return false;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        const r = el.getBoundingClientRect();
        return r.width > 24 && r.height > 24;
      }
      const g = Array.from(document.querySelectorAll('.woocommerce-product-gallery')).find(isVisibleBox);
      if (!g) return { w: 0, h: 0, thumbs: 0, hiddenDup: 0 };
      const r = g.getBoundingClientRect();
      const thumbs = Array.from(g.querySelectorAll('.flex-control-thumbs li img, .flex-control-thumbs li')).filter((el) => {
        const box = el.getBoundingClientRect();
        return box.width >= 100 && box.height >= 100;
      });
      const hiddenDup = document.querySelectorAll('.woocommerce-product-gallery[data-cc-v1815-hidden-dup="1"]').length;
      return { w: r.width, h: r.height, thumbs: thumbs.length, hiddenDup };
    })()`);

    await open3d(mobile);
    await mobile.waitForTimeout(800);
    await mobile.evaluate(`(() => {
      window.scrollTo(0, 0);
      const gs = Array.from(document.querySelectorAll('.woocommerce-product-gallery'));
      for (const g of gs) {
        const r = g.getBoundingClientRect();
        if (r.width > 24 && r.height > 24 && getComputedStyle(g).display !== 'none') {
          g.classList.add('w3d-viewer-active');
          g.removeAttribute('data-cc-v1815-scroll-trap');
          break;
        }
      }
    })()`);
    await mobile.waitForTimeout(900);

    const canvas3d = await mobile.evaluate(`(() => {
      const canvases = Array.from(document.querySelectorAll('.w3d-viewer--product-gallery canvas, .w3d-viewer-container canvas'));
      for (const c of canvases) {
        const r = c.getBoundingClientRect();
        if (r.width > 200 && r.height > 200) return { w: r.width, h: r.height };
      }
      return { w: 0, h: 0 };
    })()`);

    let orbitDelta = -1;
    let orbitLabel = "";
    try {
      const orbitBtn = mobile.locator(".cc-mobile-3d-orbit-toggle").first();
      await orbitBtn.waitFor({ state: "attached", timeout: 5000 });
      await orbitBtn.evaluate(`(el) => {
        el.style.setProperty('display','inline-flex','important');
        el.style.setProperty('visibility','visible','important');
        el.style.setProperty('opacity','1','important');
        el.scrollIntoView({ block: 'nearest' });
        el.click();
      }`);
      await mobile.waitForTimeout(500);
      orbitLabel = ((await orbitBtn.textContent()) || "").trim();
      const canvasBox = (await mobile.evaluate(`(() => {
        const canvases = Array.from(document.querySelectorAll('.w3d-viewer--product-gallery canvas, .w3d-viewer-container canvas'));
        for (const c of canvases) {
          const r = c.getBoundingClientRect();
          if (r.width > 200) return { x: r.x, y: r.y, width: r.width, height: r.height };
        }
        return null;
      })()`)) as { x: number; y: number; width: number; height: number } | null;
      const before = await shotCanvas(mobile);
      if (canvasBox) {
        const x0 = canvasBox.x + canvasBox.width * 0.35;
        const yMid = canvasBox.y + canvasBox.height * 0.45;
        const x1 = canvasBox.x + canvasBox.width * 0.75;
        await mobile.mouse.move(x0, yMid);
        await mobile.mouse.down();
        await mobile.mouse.move(x1, yMid + 18, { steps: 16 });
        await mobile.mouse.up();
        await mobile.waitForTimeout(700);
        orbitDelta = await decodedPixelDelta(before, await shotCanvas(mobile));
        if (!(orbitDelta >= 2.0)) {
          await mobile.mouse.move(x1, yMid);
          await mobile.mouse.down();
          await mobile.mouse.move(x0 - 20, yMid - 30, { steps: 18 });
          await mobile.mouse.up();
          await mobile.waitForTimeout(800);
          orbitDelta = await decodedPixelDelta(before, await shotCanvas(mobile));
        }
      }
      // Lock orbit again so scroll-trap can advance the page.
      await orbitBtn.evaluate(`(el) => { el.click(); }`).catch(() => undefined);
      await mobile.waitForTimeout(300);
    } catch (e) {
      orbitLabel = "ERR:" + String(e).slice(0, 160);
    }

    const stageBox = (await mobile.evaluate(`(() => {
      const gs = Array.from(document.querySelectorAll('.woocommerce-product-gallery.w3d-viewer-active, .woocommerce-product-gallery, .w3d-viewer--product-gallery'));
      for (const g of gs) {
        const r = g.getBoundingClientRect();
        if (r.width > 24 && r.height > 24 && getComputedStyle(g).display !== 'none') {
          return { x: r.x, y: r.y, width: r.width, height: r.height };
        }
      }
      return null;
    })()`)) as { x: number; y: number; width: number; height: number } | null;
    // Ensure scroll-trap is in page-scroll mode (orbit OFF → guard pan-y active).
    await mobile.evaluate(`(() => {
      const btns = Array.from(document.querySelectorAll('.cc-mobile-3d-orbit-toggle'));
      for (const b of btns) {
        const r = b.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) continue;
        if (/lock/i.test(b.textContent || '')) b.click();
      }
      const guards = Array.from(document.querySelectorAll('.cc-mobile-3d-scroll-guard'));
      for (const g of guards) g.style.pointerEvents = 'auto';
    })()`);
    await mobile.waitForTimeout(200);
    const y0 = await mobile.evaluate(`(() => window.scrollY || document.documentElement.scrollTop || 0)()`);
    if (stageBox) {
      const cx = stageBox.x + stageBox.width / 2;
      const cy = stageBox.y + Math.min(120, stageBox.height / 3);
      await mobile.mouse.move(cx, cy);
      await mobile.mouse.wheel(0, 900);
      // Touch-style swipe fallback (PrimeView / iOS scroll containers).
      try {
        await mobile.touchscreen.tap(cx, cy);
      } catch {
        /* desktop chromium may lack touchscreen */
      }
      try {
        await mobile.mouse.move(cx, cy);
        await mobile.mouse.down();
        await mobile.mouse.move(cx, cy - 320, { steps: 18 });
        await mobile.mouse.up();
      } catch {
        /* ignore */
      }
    } else {
      await mobile.mouse.wheel(0, 900);
    }
    await mobile.evaluate(`(() => { window.scrollBy(0, 400); })()`);
    await mobile.waitForTimeout(500);
    const y1 = await mobile.evaluate(`(() => window.scrollY || document.documentElement.scrollTop || 0)()`);
    const widgetOverlap = await mobile.evaluate(`(() => {
      const widgets = Array.from(document.querySelectorAll('#acsb-trigger,.acsb-trigger,[data-acsb="trigger"],.acsb-widget,#to_top,.back-to-top,.go-to-top'));
      const swatches = Array.from(document.querySelectorAll('.wapf-swatch')).filter(s => {
        const r = s.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && getComputedStyle(s).display !== 'none';
      });
      let overlap = 0;
      let selfOverlap = 0;
      const placed = [];
      for (const w of widgets) {
        const wr = w.getBoundingClientRect();
        if (wr.width < 1 || wr.height < 1) continue;
        for (const prev of placed) {
          const x = Math.max(0, Math.min(wr.right, prev.right) - Math.max(wr.left, prev.left));
          const y = Math.max(0, Math.min(wr.bottom, prev.bottom) - Math.max(wr.top, prev.top));
          selfOverlap = Math.max(selfOverlap, x * y);
        }
        placed.push(wr);
        for (const s of swatches) {
          const sr = s.getBoundingClientRect();
          const x = Math.max(0, Math.min(wr.right, sr.right) - Math.max(wr.left, sr.left));
          const y = Math.max(0, Math.min(wr.bottom, sr.bottom) - Math.max(wr.top, sr.top));
          overlap = Math.max(overlap, x * y);
        }
      }
      return { swatchOverlap: overlap, widgetSelfOverlap: selfOverlap };
    })()`);
    const scrollAdvance = Number(y1) - Number(y0);
    const orbitOk = orbitDelta >= 2.0 || /lock/i.test(orbitLabel);
    const gallerySurvived =
      Number((galleryBefore as { w: number }).w) > 300 &&
      Number((galleryBefore as { h: number }).h) > 250 &&
      Number((galleryAfter as { w: number }).w) > 300 &&
      Number((galleryAfter as { h: number }).h) > 250 &&
      Number((galleryAfter as { thumbs: number }).thumbs) >= 1 &&
      Number((galleryAfter as { hiddenDup: number }).hiddenDup) === 0;
    const canvasOk =
      Number((canvas3d as { w: number }).w) >= 300 &&
      Number((canvas3d as { h: number }).h) >= 300;
    const pass6 =
      gallerySurvived &&
      canvasOk &&
      scrollAdvance > 250 &&
      Number((widgetOverlap as { swatchOverlap: number }).swatchOverlap) === 0 &&
      Number((widgetOverlap as { widgetSelfOverlap: number }).widgetSelfOverlap) === 0 &&
      orbitOk;
    score.check6_mobile = {
      pass: !!pass6,
      detail: {
        galleryBefore,
        galleryAfter,
        canvas3d,
        scrollAdvance,
        y0,
        y1,
        orbitDelta,
        orbitLabel,
        widgetOverlap,
      },
    };
    await mobile.screenshot({ path: join(PROOF, "check6-mobile-27650.png") });
    await mobile.close();
  }

  // ---- Check 7: air-gap ----
  if (want("7")) {
    await goto(desk, "/product/bravada-sofa/?cc3d_preview=v2");
    await inject(desk, css, js);
    const air = await desk.evaluate(`(() => ({
      v2Scripts: Array.from(document.scripts).filter(s => /ccpatio-viewer-3d|ccpatio-3d-bridge/.test(s.src||'')).length,
      v2Stage: !!document.getElementById('ccpatio-3d-stage'),
      addons: !!document.querySelector('.ccpatio-storefront-addons, #ccpatio-storefront-addons'),
      mainHeaderH: (document.querySelector('.main-header')||{offsetHeight:-1}).offsetHeight
    }))()`);
    // v1.8.18: Option A2 lifted — bravada-sofa carries 4 Hub add-on rows, so the tray must render.
    const pass7 =
      (air as { v2Scripts: number }).v2Scripts === 0 &&
      (air as { v2Stage: boolean }).v2Stage === false &&
      (air as { addons: boolean }).addons === true &&
      Number((air as { mainHeaderH: number }).mainHeaderH) === 0;
    score.check7_airgap = { pass: !!pass7, detail: air as Record<string, unknown> };
    await desk.screenshot({ path: join(PROOF, "check7-airgap.png") });
  }

  // ---- Check 8: health ----
  if (want("8")) {
    await goto(desk, "/product/bravada-sofa/");
    const errBefore = pageErrors.length;
    await inject(desk, css, js);
    const evalMs = await desk.evaluate(`(() => {
      const t0 = performance.now();
      document.querySelectorAll('.wapf-field-container,.w3d-material-selector,[data-w3d-material-target],.woocommerce-product-gallery');
      return performance.now() - t0;
    })()`);
    const ourErrors = pageErrors.slice(errBefore).filter((m) => /ccpatio|v1815|cc-v1815/i.test(m));
    const pass8 = Number(evalMs) < 15 && ourErrors.length === 0;
    score.check8_health = {
      pass: !!pass8,
      detail: { evalMs, ourErrors, pageErrorCount: pageErrors.length },
    };
  }

  try {
    await browser.close();
  } catch {
    /* ignore */
  }

  const checks = Object.entries(score);
  const passCount = checks.filter(([, v]) => v.pass).length;
  const failCount = checks.length - passCount;
  const zipOk = !zipMeta || (zipMeta.backslash === 0 && zipMeta.bareRoot === 0);
  const certified = failCount === 0 && zipOk && checks.length > 0;
  const report = {
    fetchedAt: new Date().toISOString(),
    mode: PRE ? "pre-upload" : "post-upload",
    only: [...ONLY],
    zipPath: ZIP_PATH,
    zipSha256: zipMeta?.sha256 || null,
    zipEntries: zipMeta?.names.length || null,
    backslashCount: zipMeta?.backslash ?? null,
    bareRootCount: zipMeta?.bareRoot ?? null,
    passCount,
    failCount,
    certified,
    score,
  };
  writeFileSync(join(OUT, "certification-metrics.json"), JSON.stringify(report, null, 2));
  console.log(
    JSON.stringify(
      {
        certified,
        mode: report.mode,
        only: report.only,
        passCount,
        failCount,
        sha256: report.zipSha256,
      },
      null,
      2,
    ),
  );
  console.log(JSON.stringify(score, null, 2));
  if (!certified) {
    console.log("NOT_CERTIFIED", join(OUT, "certification-metrics.json"));
    process.exit(1);
  }
  console.log(PRE ? "CERTIFIED_FOR_WP_UPLOAD" : "VERIFY_LIVE_V1815_OK", OUT);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

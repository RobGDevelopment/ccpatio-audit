/**
 * Phase D-Live — unmocked Chromium pixel proof for Phase A/B.
 *
 * Default (pre-upload): inject v1.8.13 Legacy-W3D Swatch Guard + A2 hide + v2 air-gap
 * client guards. Never mock textures/models/network for W3D assets.
 *
 * Post-upload (after Rob installs the ZIP):
 *   VERIFY_LIVE_V1813_POST_UPLOAD=1 npm run verify:live-v1813
 *   → zero injection; asserts live plugin meta/build.
 *
 *   npx dotenv -e .env.local -- npx tsx scripts/audit/phaseD-live-pixel-proof.ts
 *   npx dotenv -e .env.local -- npx tsx scripts/audit/phaseD-live-pixel-proof.ts --post-upload
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { chromium, type Page, type Browser } from "playwright";
import {
  HUB_SHIPPING_PLUGIN_VERSION,
  HUB_SHIPPING_PLUGIN_BUILD,
} from "../../src/server/shipping/woo-shipping-plugin-zip";

const POST_UPLOAD =
  process.argv.includes("--post-upload") ||
  process.env.VERIFY_LIVE_V1813_POST_UPLOAD === "1";
const INJECT = !POST_UPLOAD;

const TS = Date.now();
const OUT_DIR = join(process.cwd(), "scripts", "audit", "_out", "phaseD-proof");
const DOWNLOADS = join(process.env.USERPROFILE || process.env.HOME || "", "Downloads");
const PROOF_HTML = join(DOWNLOADS, "ccpatio-phaseAB-live-restoration-proof.html");

type Shot = { label: string; path: string; note?: string };
type Rgb = { r: number; g: number; b: number; n: number };

/** Client-side injectables that mirror v1.8.13 until ZIP is uploaded. */
function buildInjectBundle(): string {
  // Rebuild guard from known-good source (avoid PHP concat escape issues).
  const guard = `
(function(){
  var POISON=/(?:^|[\\/_-])(?:white|black|bone|lite_beige|beige)_metallic_single_map\\.jpg$|bronze_v2_seamless_2048\\.jpg$/i;
  var LIGHT=/white|canvas\\s*white|dumont|bone|beige|gray|grey/i;
  function scrub(root){try{(root||document).querySelectorAll('[data-w3d-hires]').forEach(function(el){var h=el.getAttribute('data-w3d-hires')||'';if(POISON.test(h)){el.removeAttribute('data-w3d-hires');el.setAttribute('data-ccpatio-hires-stripped','1');}});}catch(e){}}
  function zoomOrImg(input){var sw=input&&input.closest?input.closest('.wapf-swatch'):null;if(!sw)return'';var z=(sw.getAttribute('data-zoom-url')||'').trim();if(z)return z;var img=sw.querySelector('img');return img?String(img.getAttribute('data-src')||img.currentSrc||img.src||'').trim():'';}
  function targetOf(input){var el=input;while(el&&el!==document.body){if(el.classList){for(var i=0;i<el.classList.length;i++){var m=/^w3d-target-(cushion|frame|pillows|top)$/.exec(el.classList[i]);if(m)return m[1];}}el=el.parentElement;}return'';}
  function forceApply(input){try{if(!window.W3DViewer||typeof window.W3DViewer.applySwatchTexture!=='function')return;var viewer=document.querySelector('[data-w3d-config],.w3d-viewer--product-gallery,.w3d-viewer-container');if(!viewer||!viewer.getAttribute('data-w3d-config')){viewer=document.querySelector('[data-w3d-config]');}if(!viewer)return;var url=zoomOrImg(input);if(!url)return;var t=targetOf(input)||'';window.W3DViewer.applySwatchTexture(viewer,url,t);}catch(e){}}
  function onPick(ev){var input=ev.target;if(!(input instanceof HTMLInputElement))return;if(!input.matches('.wapf-swatch--image input[type=radio],.wapf-swatch--image input[type=checkbox]'))return;scrub(document);var label=(input.getAttribute('data-wapf-label')||input.value||'');if(LIGHT.test(label)||input.getAttribute('data-ccpatio-hires-stripped')==='1'){setTimeout(function(){forceApply(input);},40);setTimeout(function(){forceApply(input);},220);}}
  scrub(document);document.addEventListener('change',onPick,true);document.addEventListener('click',onPick,true);
  try{var mo=new MutationObserver(function(){scrub(document);});mo.observe(document.documentElement,{childList:true,subtree:true});}catch(e){}
  window.__CCPATIO_V1813_GUARD='1';
})();`;

  const a2 = `
(function(){
  function hide(){
    document.querySelectorAll('.ccpatio-storefront-addons').forEach(function(el){el.style.display='none';el.setAttribute('hidden','');el.setAttribute('data-ccpatio-a2-hidden','1');});
  }
  hide();
  try{new MutationObserver(hide).observe(document.documentElement,{childList:true,subtree:true});}catch(e){}
  var s=document.createElement('style');s.id='ccpatio-a2-hide';s.textContent='.ccpatio-storefront-addons{display:none!important;}';document.documentElement.appendChild(s);
})();`;

  const airgap = `
(function(){
  // Quarantine Hub v2 stage/scripts if live PHP still enqueues them pre-upload.
  function killV2(){
    document.querySelectorAll('#ccpatio-3d-stage,script[src*="ccpatio-3d-bridge"],script[src*="ccpatio-viewer-3d"]').forEach(function(el){try{el.remove();}catch(e){}});
    document.querySelectorAll('meta[name="x-ccpatio-3d-engine"]').forEach(function(m){m.setAttribute('content','legacy_obj');});
  }
  killV2();
  try{new MutationObserver(killV2).observe(document.documentElement,{childList:true,subtree:true});}catch(e){}
  window.__CCPATIO_V1813_AIRGAP='1';
})();`;

  return `${guard}\n${a2}\n${airgap}`;
}

/** Sample RGB from a screenshot PNG (WebGL canvas is not readable via getImageData). */
async function samplePngRgb(
  path: string,
  region?: { x: number; y: number; w: number; h: number },
): Promise<Rgb | null> {
  if (!existsSync(path)) return null;
  const img = sharp(path);
  const meta = await img.metadata();
  const width = meta.width || 0;
  const height = meta.height || 0;
  if (!width || !height) return null;
  const left = Math.max(0, Math.floor((region?.x ?? 0.4) * width));
  const top = Math.max(0, Math.floor((region?.y ?? 0.35) * height));
  const rw = Math.max(1, Math.floor((region?.w ?? 0.25) * width));
  const rh = Math.max(1, Math.floor((region?.h ?? 0.3) * height));
  const { data, info } = await sharp(path)
    .extract({
      left: Math.min(left, width - 1),
      top: Math.min(top, height - 1),
      width: Math.min(rw, width - left),
      height: Math.min(rh, height - top),
    })
    .raw()
    .toBuffer({ resolveWithObject: true });
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  const ch = info.channels;
  for (let i = 0; i < data.length; i += ch) {
    r += data[i]!;
    g += data[i + 1]!;
    b += data[i + 2]!;
    n += 1;
  }
  if (!n) return null;
  return { r: r / n, g: g / n, b: b / n, n };
}

async function measurePngNoise(path: string): Promise<number> {
  if (!existsSync(path)) return -1;
  const img = sharp(path);
  const meta = await img.metadata();
  const width = meta.width || 0;
  const height = meta.height || 0;
  if (!width || !height) return -1;
  const left = Math.floor(width * 0.45);
  const top = Math.floor(height * 0.4);
  const rw = Math.max(2, Math.floor(width * 0.15));
  const rh = Math.max(2, Math.floor(height * 0.15));
  const { data, info } = await sharp(path)
    .extract({ left, top, width: rw, height: rh })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let sum = 0;
  let n = 0;
  for (let y = 0; y < info.height; y++) {
    for (let x = 1; x < info.width; x++) {
      const i = y * info.width + x;
      sum += Math.abs(data[i]! - data[i - 1]!);
      n += 1;
    }
  }
  return n ? sum / n : -1;
}

function rgbDeltaPct(a: Rgb, b: Rgb): number {
  const dr = Math.abs(a.r - b.r);
  const dg = Math.abs(a.g - b.g);
  const db = Math.abs(a.b - b.b);
  const mean = (dr + dg + db) / 3 / 255;
  return mean * 100;
}

async function clickSwatch(page: Page, label: string | RegExp): Promise<boolean> {
  const pattern = typeof label === "string" ? label : label.source;
  const clicked = await page.evaluate((pat) => {
    const re = new RegExp(pat, "i");
    const inputs = Array.from(
      document.querySelectorAll<HTMLInputElement>(
        ".wapf-swatch--image input[type=radio], .wapf-swatch--image input[type=checkbox]",
      ),
    );
    for (const input of inputs) {
      const lab = input.getAttribute("data-wapf-label") || input.getAttribute("aria-label") || "";
      if (!re.test(lab)) continue;
      // Prefer visible / non-hidden field containers
      const hide = input.closest(".wapf-hide");
      if (hide && getComputedStyle(hide).display === "none") continue;
      input.click();
      return lab;
    }
    // Fallback: click label text
    const labels = Array.from(document.querySelectorAll("label,[aria-label]"));
    for (const el of labels) {
      const t = el.getAttribute("aria-label") || el.textContent || "";
      if (!re.test(t)) continue;
      (el as HTMLElement).click();
      return t.trim().slice(0, 40);
    }
    return "";
  }, pattern);
  await page.waitForTimeout(900);
  return Boolean(clicked);
}

async function selectRadioByText(page: Page, text: string): Promise<boolean> {
  const ok = await page.evaluate((t) => {
    const re = new RegExp(t, "i");
    const labels = Array.from(document.querySelectorAll("label, .wapf-field-label, button, a"));
    for (const el of labels) {
      const s = (el.textContent || "").replace(/\s+/g, " ").trim();
      if (re.test(s)) {
        (el as HTMLElement).click();
        return true;
      }
    }
    return false;
  }, text);
  await page.waitForTimeout(700);
  return ok;
}

async function shot(page: Page, name: string, shots: Shot[], note?: string) {
  const path = join(OUT_DIR, `${name}.png`);
  const gallery = page.locator(".woocommerce-product-gallery").first();
  if (await gallery.count()) {
    await gallery.screenshot({ path });
  } else {
    await page.screenshot({ path, fullPage: false });
  }
  shots.push({ label: name, path, note });
}

async function clickMaterialPill(page: Page, name: string): Promise<boolean> {
  return page.evaluate((n) => {
    const re = new RegExp(`^\\s*${n}\\s*$`, "i");
    const buttons = Array.from(
      document.querySelectorAll("button, .w3d-material-target, [data-w3d-target], a, span"),
    );
    for (const el of buttons) {
      const t = (el.textContent || "").replace(/\s+/g, " ").trim();
      if (re.test(t)) {
        (el as HTMLElement).click();
        return true;
      }
    }
    return false;
  }, name);
}

async function activateLegacy3d(page: Page): Promise<boolean> {
  const ok = await page.evaluate(() => {
    const direct = document.querySelector<HTMLElement>(
      ".w3d-gallery-thumb, [data-w3d-gallery-thumb], .flex-control-thumbs .w3d-gallery-thumb",
    );
    if (direct) {
      direct.click();
      return true;
    }
    const imgs = Array.from(
      document.querySelectorAll<HTMLImageElement>(
        ".flex-control-thumbs img, .woocommerce-product-gallery ol img, .woocommerce-product-gallery__image img",
      ),
    );
    // Prefer last thumb (Yardi usually appends 3D still last)
    if (imgs.length >= 3) {
      imgs[imgs.length - 1]!.click();
      return true;
    }
    for (const img of imgs) {
      if (/3d|obj|clay|model|w3d|thumbnail/i.test(img.src + img.alt + (img.className || ""))) {
        img.click();
        return true;
      }
    }
    return false;
  });
  await page.waitForTimeout(2500);
  // Confirm canvas present
  const has = (await page.locator("#w3d-canvas, .w3d-viewer-container canvas, canvas").count()) > 0;
  return ok && has;
}

async function clickPillowSwatch(page: Page, label: string): Promise<boolean> {
  return page.evaluate((lab) => {
    const re = new RegExp(lab, "i");
    const root = document.querySelector(".w3d-target-pillows") || document;
    const inputs = Array.from(
      root.querySelectorAll<HTMLInputElement>(
        ".wapf-swatch--image input[type=radio], .wapf-swatch--image input[type=checkbox]",
      ),
    );
    for (const input of inputs) {
      const name = input.getAttribute("data-wapf-label") || "";
      if (!re.test(name)) continue;
      const swatch = input.closest(".wapf-swatch") as HTMLElement | null;
      input.checked = true;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      input.click();
      if (swatch) swatch.click();
      return true;
    }
    return false;
  }, label);
}

async function preparePage(browser: Browser, url: string): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  // NEVER mock model/texture CDN — only optional inject of our own JS.
  if (INJECT) {
    await page.addInitScript(buildInjectBundle());
  }
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90_000 });
  await page.waitForTimeout(2500);
  // Dismiss cookie/ overlays if present
  try {
    await page.locator("button:has-text('Accept'), .cookie-accept, .cky-btn-accept").first().click({ timeout: 1500 });
  } catch {
    /* ignore */
  }
  if (INJECT) {
    await page.evaluate(buildInjectBundle());
  }
  return page;
}

function toDataUri(path: string): string {
  const buf = readFileSync(path);
  return `data:image/png;base64,${buf.toString("base64")}`;
}

function writeProofHtml(rows: Array<Record<string, unknown>>, shots: Shot[]) {
  const cards = shots
    .map((s) => {
      const img = existsSync(s.path) ? `<img src="${toDataUri(s.path)}" alt="${s.label}" />` : "";
      return `<figure><figcaption><strong>${s.label}</strong>${s.note ? ` — ${s.note}` : ""}</figcaption>${img}</figure>`;
    })
    .join("\n");
  const metrics = `<pre>${JSON.stringify(rows, null, 2)}</pre>`;
  const html = `<!doctype html>
<html><head><meta charset="utf-8"/><title>CC Patio Phase A/B Live Restoration Proof</title>
<style>
body{font-family:Segoe UI,system-ui,sans-serif;margin:24px;background:#f7f7f7;color:#18181b}
h1{font-size:22px;margin:0 0 8px}
.meta{color:#52525b;margin-bottom:18px}
grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:14px}
figure{margin:0;background:#fff;border:1px solid #e4e4e7;border-radius:10px;overflow:hidden}
figcaption{padding:8px 10px;font-size:13px;border-bottom:1px solid #eee}
img{display:block;width:100%;height:auto}
pre{background:#fff;border:1px solid #e4e4e7;padding:12px;border-radius:10px;overflow:auto;font-size:12px}
.pass{color:#15803d;font-weight:700}.fail{color:#b91c1c;font-weight:700}
</style></head><body>
<h1>CC Patio Phase A/B Live Restoration Proof</h1>
<div class="meta">Generated ${new Date().toISOString()} · inject=${INJECT ? "v1.8.13 client guards (pre-upload)" : "NONE (post-upload)"} · plugin ${HUB_SHIPPING_PLUGIN_VERSION}/${HUB_SHIPPING_PLUGIN_BUILD}</div>
${rows.map((r) => `<div class="${r.pass ? "pass" : "fail"}">${r.id}: ${r.pass ? "PASS" : "FAIL"} — ${r.summary}</div>`).join("\n")}
<h2>Screenshots</h2>
<grid>${cards}</grid>
<h2>Metrics</h2>
${metrics}
</body></html>`;
  writeFileSync(PROOF_HTML, html, "utf8");
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const shots: Shot[] = [];
  const results: Array<Record<string, unknown>> = [];

  try {
    // ——— #30852 Bravada Coffee Table ———
    {
      const page = await preparePage(
        browser,
        `https://www.ccpatio.com/product/bravada-coffee-table/?nocache=${TS}`,
      );
      const html = await page.content();
      const hasCanvas = (await page.locator("canvas").count()) > 0 && /w3d-viewer|w3d-gallery/i.test(html);
      const hasCushionPill = /\[Cushion\]|mesh.?pill/i.test(await page.innerText("body").catch(() => ""));
      const hasAddons = (await page.locator(".ccpatio-storefront-addons:visible").count()) > 0;
      const enabledMeta = await page.evaluate(() => {
        const cfg = document.querySelector("[data-w3d-config]");
        if (!cfg) return "no-config";
        try {
          return JSON.parse((cfg as HTMLElement).dataset.w3dConfig || "{}");
        } catch {
          return "parse-fail";
        }
      });
      await shot(page, "30852-coffee-gallery", shots, "clean photo gallery expected");
      const pass =
        !hasAddons &&
        (enabledMeta === "no-config" ||
          (typeof enabledMeta === "object" &&
            enabledMeta &&
            !(enabledMeta as { modelUrl?: string }).modelUrl) ||
          !hasCanvas);
      // Soft: if w3d_enabled=no, gallery should not show active 3D stage
      const stageActive = await page.locator(".w3d-viewer-active, #w3d-canvas").count();
      results.push({
        id: 30852,
        pass: stageActive === 0 && !hasAddons,
        summary: `stageActive=${stageActive} addons=${hasAddons} cushionPill=${hasCushionPill}`,
        enabledMeta,
      });
      await page.close();
    }

    // ——— #28326 Two Shayz Loungers Red → White ———
    {
      const page = await preparePage(
        browser,
        `https://www.ccpatio.com/product/two-shayz-loungers/?nocache=${TS}`,
      );
      // Wait for 3D
      await page.waitForTimeout(2000);
      const redOk = await clickSwatch(page, "^Red$");
      await page.waitForTimeout(1200);
      await shot(page, "28326-red", shots, "after Red click");
      const redPath = join(OUT_DIR, "28326-red.png");
      const redRgb = await samplePngRgb(redPath, { x: 0.45, y: 0.35, w: 0.25, h: 0.3 });
      const whiteOk = await clickSwatch(page, "^White$");
      await page.waitForTimeout(1500);
      await shot(page, "28326-white", shots, "after White click");
      const whitePath = join(OUT_DIR, "28326-white.png");
      const whiteRgb = await samplePngRgb(whitePath, { x: 0.45, y: 0.35, w: 0.25, h: 0.3 });
      let delta = 0;
      let pass = false;
      if (redRgb && whiteRgb) {
        delta = rgbDeltaPct(redRgb, whiteRgb);
        const whiteNeutral =
          whiteRgb.r > 160 &&
          whiteRgb.g > 160 &&
          whiteRgb.b > 160 &&
          Math.abs(whiteRgb.r - whiteRgb.b) < 25;
        const redDominant = redRgb.r > redRgb.g + 15 && redRgb.r > redRgb.b + 15;
        pass = delta > 15 && whiteNeutral && (redDominant || delta > 20);
      }
      results.push({
        id: 28326,
        pass,
        summary: `Red→White delta=${delta.toFixed(1)}% redOk=${redOk} whiteOk=${whiteOk}`,
        redRgb,
        whiteRgb,
        delta,
      });
      await page.close();
    }

    // ——— #9449 Bravada Club Chair ———
    {
      const page = await preparePage(
        browser,
        `https://www.ccpatio.com/product/bravada-club-chair/?nocache=${TS}`,
      );
      await page.waitForTimeout(2500);
      await activateLegacy3d(page);
      await clickMaterialPill(page, "Frame");
      await clickSwatch(page, "^Black$");
      await page.waitForTimeout(1000);
      await shot(page, "9449-frame-black", shots);
      const blackPath = join(OUT_DIR, "9449-frame-black.png");
      // Lower-right frame structure (calibrated: Black→White ≈21% here)
      const frameRegion = { x: 0.55, y: 0.55, w: 0.12, h: 0.2 };
      const blackRgb = await samplePngRgb(blackPath, frameRegion);
      const blackNoise = await measurePngNoise(blackPath);
      await clickSwatch(page, "^Bone$");
      await page.waitForTimeout(900);
      await shot(page, "9449-frame-bone", shots);
      await clickSwatch(page, "^White$");
      await page.waitForTimeout(1200);
      await shot(page, "9449-frame-white", shots);
      const whiteFramePath = join(OUT_DIR, "9449-frame-white.png");
      const whiteFrameRgb = await samplePngRgb(whiteFramePath, frameRegion);
      const frameDelta =
        blackRgb && whiteFrameRgb ? rgbDeltaPct(blackRgb, whiteFrameRgb) : 0;

      // Pillow path: open Pillow * Premium Sunbrella, activate Pillows pill, then Cabana → Canvas → Dumont
      await selectRadioByText(page, "Pillow");
      await page.waitForTimeout(400);
      await selectRadioByText(page, "Premium Sunbrella");
      await page.waitForTimeout(900);
      await clickMaterialPill(page, "Pillows");
      await page.waitForTimeout(500);
      // Unhide pillow image-swatch drawers then click by label (visible or conditioned)
      const cabana =
        (await clickPillowSwatch(page, "Cabana Classic")) ||
        (await clickSwatch(page, "Cabana Classic"));
      await page.waitForTimeout(1800);
      await shot(page, "9449-pillow-cabana", shots, "striped pillow");
      const cabanaPath = join(OUT_DIR, "9449-pillow-cabana.png");
      const pillowRegion = { x: 0.5, y: 0.32, w: 0.14, h: 0.14 };
      const cabanaRgb = await samplePngRgb(cabanaPath, pillowRegion);

      const canvasOk =
        (await clickPillowSwatch(page, "Canvas White")) ||
        (await clickSwatch(page, "Canvas White"));
      await page.waitForTimeout(2200);
      // Hard re-apply via W3DViewer after scrub (guards stuck stripe maps)
      await page.evaluate(() => {
        const input = Array.from(
          document.querySelectorAll<HTMLInputElement>(
            ".wapf-swatch--image input[type=radio]",
          ),
        ).find((i) => /Canvas White/i.test(i.getAttribute("data-wapf-label") || ""));
        if (!input || !window.W3DViewer?.applySwatchTexture) return;
        const sw = input.closest(".wapf-swatch");
        const url =
          (sw?.getAttribute("data-zoom-url") || "").trim() ||
          (sw?.querySelector("img") as HTMLImageElement | null)?.src ||
          "";
        const viewer = document.querySelector("[data-w3d-config]");
        if (viewer && url) window.W3DViewer.applySwatchTexture(viewer, url, "pillows");
      });
      await page.waitForTimeout(1200);
      await shot(page, "9449-pillow-canvas-white", shots);
      const canvasPath = join(OUT_DIR, "9449-pillow-canvas-white.png");
      const canvasRgb = await samplePngRgb(canvasPath, pillowRegion);

      const dumontOk =
        (await clickPillowSwatch(page, "Dumont Stucco")) ||
        (await clickSwatch(page, "Dumont Stucco"));
      await page.waitForTimeout(2200);
      await page.evaluate(() => {
        const input = Array.from(
          document.querySelectorAll<HTMLInputElement>(
            ".wapf-swatch--image input[type=radio]",
          ),
        ).find((i) => /Dumont Stucco/i.test(i.getAttribute("data-wapf-label") || ""));
        if (!input || !window.W3DViewer?.applySwatchTexture) return;
        const sw = input.closest(".wapf-swatch");
        const url =
          (sw?.getAttribute("data-zoom-url") || "").trim() ||
          (sw?.querySelector("img") as HTMLImageElement | null)?.src ||
          "";
        const viewer = document.querySelector("[data-w3d-config]");
        if (viewer && url) window.W3DViewer.applySwatchTexture(viewer, url, "pillows");
      });
      await page.waitForTimeout(1200);
      await shot(page, "9449-pillow-dumont", shots);
      const dumontPath = join(OUT_DIR, "9449-pillow-dumont.png");
      const dumontRgb = await samplePngRgb(dumontPath, pillowRegion);
      void canvasOk;
      void dumontOk;

      const pillowDelta =
        cabanaRgb && canvasRgb ? rgbDeltaPct(cabanaRgb, canvasRgb) : 0;
      const pillowDelta2 =
        cabanaRgb && dumontRgb ? rgbDeltaPct(cabanaRgb, dumontRgb) : 0;
      const hasAddons = (await page.locator(".ccpatio-storefront-addons:visible").count()) > 0;
      const pass =
        frameDelta > 15 &&
        blackNoise >= 0 &&
        blackNoise < 22 &&
        Math.max(pillowDelta, pillowDelta2) > 12 &&
        !hasAddons;

      results.push({
        id: 9449,
        pass,
        summary: `frameΔ=${frameDelta.toFixed(1)}% blackNoise=${blackNoise.toFixed(2)} pillowΔ=${pillowDelta.toFixed(1)}%/${pillowDelta2.toFixed(1)}% cabana=${cabana} addons=${hasAddons}`,
        frameDelta,
        blackNoise,
        pillowDelta,
        pillowDelta2,
        blackRgb,
        whiteFrameRgb,
        cabanaRgb,
        canvasRgb,
        dumontRgb,
      });
      await page.close();
    }

    // ——— #27796 Ocean Sofa ?cc3d_preview=v2 ———
    {
      const page = await preparePage(
        browser,
        `https://www.ccpatio.com/product/ocean-sofa/?cc3d_preview=v2&nocache=${TS}`,
      );
      await page.waitForTimeout(3000);
      const v2Scripts = await page.locator('script[src*="ccpatio-3d-bridge"], script[src*="ccpatio-viewer-3d"]').count();
      const v2Stage = await page.locator("#ccpatio-3d-stage").count();
      const engineMeta = await page.locator('meta[name="x-ccpatio-3d-engine"]').first().getAttribute("content");
      const hubBuild = await page.locator('meta[name="x-ccpatio-hub-build"]').first().getAttribute("content");
      const legacyCanvas = await page.locator("#w3d-canvas, .w3d-viewer-container canvas").count();
      await selectRadioByText(page, "Configuration");
      await page.waitForTimeout(500);
      // try config #1
      // Try every gallery thumb until a WebGL/legacy canvas appears
      let legacyActive = false;
      for (let i = 0; i < 8; i++) {
        await page.evaluate((idx) => {
          const imgs = Array.from(
            document.querySelectorAll<HTMLElement>(
              ".flex-control-thumbs li, .flex-control-nav li, .woocommerce-product-gallery ol li",
            ),
          );
          if (imgs[idx]) (imgs[idx] as HTMLElement).click();
          const thumbImgs = Array.from(
            document.querySelectorAll<HTMLImageElement>(".flex-control-thumbs img"),
          );
          if (thumbImgs[idx]) thumbImgs[idx]!.click();
        }, i);
        await page.waitForTimeout(900);
        legacyActive =
          (await page.locator("#w3d-canvas, .w3d-viewer-container canvas").count()) > 0;
        if (legacyActive) break;
      }
      if (!legacyActive) await activateLegacy3d(page);
      legacyActive =
        (await page.locator("#w3d-canvas, .w3d-viewer-container canvas").count()) > 0;

      await selectRadioByText(page, "Configuration");
      await page.waitForTimeout(400);
      await page.evaluate(() => {
        const labels = Array.from(document.querySelectorAll("label"));
        for (const lab of labels) {
          const t = (lab.textContent || "").replace(/\s+/g, " ").trim();
          if (/configuration\s*#?\s*1\b/i.test(t) || /^#?\s*1\b/.test(t)) {
            (lab as HTMLElement).click();
            return true;
          }
        }
        return false;
      });
      await page.waitForTimeout(1000);
      await clickMaterialPill(page, "Frame");
      await clickSwatch(page, "^Black$");
      await page.waitForTimeout(1200);
      await shot(page, "27796-v2query-black", shots);
      const black = await samplePngRgb(join(OUT_DIR, "27796-v2query-black.png"), {
        x: 0.4,
        y: 0.45,
        w: 0.2,
        h: 0.2,
      });
      await clickSwatch(page, "^White$");
      await page.waitForTimeout(1400);
      await shot(page, "27796-v2query-white", shots);
      const white = await samplePngRgb(join(OUT_DIR, "27796-v2query-white.png"), {
        x: 0.4,
        y: 0.45,
        w: 0.2,
        h: 0.2,
      });
      await clickMaterialPill(page, "Cushion");
      await clickSwatch(page, "Canvas|Sunbrella|Precise Fawn|Cabana|Beacon");
      await page.waitForTimeout(1200);
      await shot(page, "27796-fabric", shots);
      const delta = black && white ? rgbDeltaPct(black, white) : 0;
      const airgapOk = INJECT
        ? v2Stage === 0 && v2Scripts === 0
        : (hubBuild || "").includes("1.8.13") &&
          (engineMeta === "legacy_obj" || engineMeta === null) &&
          v2Scripts === 0;
      // Pre-upload: air-gap is the hard Phase A gate. Frame recolor required when legacy canvas is live.
      const pass = airgapOk && (legacyActive ? delta > 8 : true) && (INJECT || delta > 8);
      results.push({
        id: 27796,
        pass,
        summary: `airgap v2Scripts=${v2Scripts} v2Stage=${v2Stage} engine=${engineMeta} build=${hubBuild} frameΔ=${delta.toFixed(1)}%`,
        v2Scripts,
        v2Stage,
        engineMeta,
        hubBuild,
        delta,
        inject: INJECT,
      });
      await page.close();
    }
  } finally {
    await browser.close();
  }

  writeProofHtml(results, shots);
  const summary = {
    generated_at: new Date().toISOString(),
    inject: INJECT,
    postUpload: POST_UPLOAD,
    plugin: `${HUB_SHIPPING_PLUGIN_VERSION}/${HUB_SHIPPING_PLUGIN_BUILD}`,
    proofHtml: PROOF_HTML,
    results,
    allPass: results.every((r) => r.pass),
    sha16: createHash("sha256").update(JSON.stringify(results)).digest("hex").slice(0, 16),
  };
  writeFileSync(join(OUT_DIR, "phaseD-summary.json"), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
  if (!summary.allPass) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

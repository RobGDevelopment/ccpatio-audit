/**
 * Phase 1: Exhaustive 52-PDP Live v1.8.18 Post-Deploy Forensic Audit (READ-ONLY GET/HEAD ONLY).
 *
 * Usage:
 *   npx dotenv -e .env.local -- npx tsx scripts/audit/audit-live-v1818-52pdp.ts
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { loadSentinelWooCredentialsFromHub, sentinelWooGetJson } from "../../src/server/sentinel/wooReadonly";
import { V1818_FAB_ASSETS } from "../../src/server/shipping/woo-shipping-plugin-zip";

const ROOT = process.cwd();
const LIVE = "https://www.ccpatio.com";
const OUT_DIR = join(ROOT, "reports", "hub-shipping-v1819");
const SHOT_DIR = join(OUT_DIR, "screenshots");
const LOCAL_OBJ_DIR = join(ROOT, "Blender", "Website Products", "MTL  files for website products");
const UA = "CCPatio-ReadOnly-Audit/1.0 (+GET only; v1.8.18 52-PDP live audit)";
const THIRD_PARTY_BLOCK =
  /podium|googletagmanager|google-analytics|googleadservices|doubleclick|connect\.facebook|facebook\.net|hotjar|clarity\.ms|tiktok|pinimg|bat\.bing|klaviyo|cdn-cgi\/rum/i;
const NOISE =
  /podium|nitro|googletag|gtag|facebook|fbevents|hotjar|clarity|doubleclick|acsb|accessibe|cloudflare|cdn-cgi|recaptcha|klaviyo|tiktok|pinterest|bing/i;

mkdirSync(OUT_DIR, { recursive: true });
mkdirSync(SHOT_DIR, { recursive: true });

type Meta = { id?: number; key: string; value: unknown };
type WooProduct = {
  id: number;
  slug: string;
  name: string;
  sku: string;
  type: string;
  status: string;
  permalink: string;
  price: string;
  regular_price: string;
  short_description: string;
  description: string;
  variations: number[];
  meta_data: Meta[];
};
type SnapProduct = Omit<WooProduct, "meta_data"> & { meta: Record<string, unknown> };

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
/* 1. OBJ & MTL parser + UV stretch analyzer                           */
/* ------------------------------------------------------------------ */

type MaterialBox = {
  faces: number;
  hasVt: number;
  noVt: number;
  min: [number, number, number];
  max: [number, number, number];
  uvStretchMedian: number;
  uvStretchP95: number;
  uvAspectMedian: number;
};

type ObjAudit = {
  url: string;
  fileName: string;
  status: number;
  bytes: number;
  vertexCount: number;
  vtCount: number;
  faceCount: number;
  mtllib: string[];
  mtlStatus: Record<string, number>;
  mtlMaterials: Record<string, Record<string, Record<string, string>>>;
  groups: string[];
  objects: string[];
  usemtl: string[];
  span: [number, number, number];
  perMaterial: Record<string, MaterialBox>;
  maxUvStretchP95: number;
};

function parseObjStats(text: string, url: string, status: number): Omit<ObjAudit, "mtlStatus" | "mtlMaterials"> {
  const verts: Array<[number, number, number]> = [];
  const vts: Array<[number, number]> = [];
  const mtllib = new Set<string>();
  const groups = new Set<string>();
  const objects = new Set<string>();
  const usemtl = new Set<string>();
  let curMtl = "(default)";
  let faceCount = 0;
  const gMin: [number, number, number] = [Infinity, Infinity, Infinity];
  const gMax: [number, number, number] = [-Infinity, -Infinity, -Infinity];

  const matAcc: Record<
    string,
    {
      faces: number;
      hasVt: number;
      noVt: number;
      min: [number, number, number];
      max: [number, number, number];
      stretches: number[];
      aspects: number[];
    }
  > = {};

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("v ")) {
      const p = line.split(/\s+/);
      const x = Number(p[1]), y = Number(p[2]), z = Number(p[3]);
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        verts.push([x, y, z]);
        if (x < gMin[0]) gMin[0] = x;
        if (y < gMin[1]) gMin[1] = y;
        if (z < gMin[2]) gMin[2] = z;
        if (x > gMax[0]) gMax[0] = x;
        if (y > gMax[1]) gMax[1] = y;
        if (z > gMax[2]) gMax[2] = z;
      }
    } else if (line.startsWith("vt ")) {
      const p = line.split(/\s+/);
      const u = Number(p[1]), v = Number(p[2]);
      if (Number.isFinite(u) && Number.isFinite(v)) vts.push([u, v]);
    } else if (line.startsWith("mtllib ")) {
      mtllib.add(line.slice(7).trim());
    } else if (line.startsWith("g ")) {
      groups.add(line.slice(2).trim());
    } else if (line.startsWith("o ")) {
      objects.add(line.slice(2).trim());
    } else if (line.startsWith("usemtl ")) {
      curMtl = line.slice(7).trim() || "(default)";
      usemtl.add(curMtl);
    } else if (line.startsWith("f ")) {
      faceCount++;
      let acc = matAcc[curMtl];
      if (!acc) {
        acc = matAcc[curMtl] = {
          faces: 0,
          hasVt: 0,
          noVt: 0,
          min: [Infinity, Infinity, Infinity],
          max: [-Infinity, -Infinity, -Infinity],
          stretches: [],
          aspects: [],
        };
      }
      acc.faces++;
      const toks = line.split(/\s+/).slice(1);
      const faceV: Array<[number, number, number]> = [];
      const faceVt: Array<[number, number] | null> = [];
      let allVt = toks.length >= 3;
      for (const tok of toks) {
        const parts = tok.split("/");
        const vi = parseInt(parts[0] || "", 10);
        const v = Number.isFinite(vi) ? verts[vi > 0 ? vi - 1 : verts.length + vi] : undefined;
        if (v) {
          faceV.push(v);
          for (let k = 0; k < 3; k++) {
            if (v[k]! < acc.min[k]!) acc.min[k] = v[k]!;
            if (v[k]! > acc.max[k]!) acc.max[k] = v[k]!;
          }
        }
        const vti = parts[1] ? parseInt(parts[1], 10) : NaN;
        const vt = Number.isFinite(vti) ? vts[vti > 0 ? vti - 1 : vts.length + vti] : undefined;
        if (vt) faceVt.push(vt);
        else {
          faceVt.push(null);
          allVt = false;
        }
      }
      if (allVt) acc.hasVt++;
      else acc.noVt++;

      // Sample triangle UV-to-3D scale ratio (world inches per UV unit) to spot stretched/warped curved UVs
      if (allVt && faceV.length >= 3 && acc.stretches.length < 4000) {
        const p0 = faceV[0]!, p1 = faceV[1]!, p2 = faceV[2]!;
        const t0 = faceVt[0]!, t1 = faceVt[1]!, t2 = faceVt[2]!;
        if (t0 && t1 && t2) {
          const e1 = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]);
          const e2 = Math.hypot(p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]);
          const u1 = Math.hypot(t1[0] - t0[0], t1[1] - t0[1]);
          const u2 = Math.hypot(t2[0] - t0[0], t2[1] - t0[1]);
          if (u1 > 1e-6 && u2 > 1e-6 && e1 > 1e-5 && e2 > 1e-5) {
            const r1 = e1 / u1;
            const r2 = e2 / u2;
            const aspect = Math.max(r1, r2) / Math.min(r1, r2);
            acc.stretches.push((r1 + r2) / 2);
            if (Number.isFinite(aspect)) acc.aspects.push(aspect);
          }
        }
      }
    }
  }

  const pct = (arr: number[], q: number) => {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    return Number(s[Math.min(s.length - 1, Math.floor(s.length * q))]!.toFixed(2));
  };

  const perMaterial: Record<string, MaterialBox> = {};
  let maxUvStretchP95 = 0;
  for (const [k, a] of Object.entries(matAcc)) {
    const p95 = pct(a.aspects, 0.95);
    if (p95 > maxUvStretchP95) maxUvStretchP95 = p95;
    perMaterial[k] = {
      faces: a.faces,
      hasVt: a.hasVt,
      noVt: a.noVt,
      min: a.min.map((n) => (Number.isFinite(n) ? Number(n.toFixed(2)) : 0)) as [number, number, number],
      max: a.max.map((n) => (Number.isFinite(n) ? Number(n.toFixed(2)) : 0)) as [number, number, number],
      uvStretchMedian: pct(a.stretches, 0.5),
      uvStretchP95: p95,
      uvAspectMedian: pct(a.aspects, 0.5),
    };
  }

  return {
    url,
    fileName: basename(url.split("?")[0] || ""),
    status,
    bytes: Buffer.byteLength(text, "utf8"),
    vertexCount: verts.length,
    vtCount: vts.length,
    faceCount,
    mtllib: [...mtllib],
    groups: [...groups],
    objects: [...objects],
    usemtl: [...usemtl],
    span: [
      Number((Number.isFinite(gMax[0]) ? gMax[0] - gMin[0] : 0).toFixed(2)),
      Number((Number.isFinite(gMax[1]) ? gMax[1] - gMin[1] : 0).toFixed(2)),
      Number((Number.isFinite(gMax[2]) ? gMax[2] - gMin[2] : 0).toFixed(2)),
    ],
    perMaterial,
    maxUvStretchP95,
  };
}

function parseMtl(text: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  let cur = "";
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("newmtl ")) {
      cur = line.slice(7).trim();
      out[cur] = out[cur] || {};
    } else if (cur) {
      const sp = line.indexOf(" ");
      if (sp > 0) out[cur]![line.slice(0, sp)] = line.slice(sp + 1).trim();
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 2. Playwright browser helpers (read-only)                           */
/* ------------------------------------------------------------------ */

async function newContext(browser: Browser, kind: "desktop" | "mobile"): Promise<BrowserContext> {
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
  await ctx.addInitScript("window.__name = window.__name || function(f){ return f; };");
  await ctx.route("**/*", async (route) => {
    const req = route.request();
    const url = req.url();
    if (THIRD_PARTY_BLOCK.test(url)) {
      const type = req.resourceType();
      return route.fulfill({ status: 200, contentType: type === "script" ? "application/javascript" : "text/plain", body: "" });
    }
    return route.continue();
  });
  return ctx;
}

async function openLivePage(ctx: BrowserContext, slug: string) {
  const page = await ctx.newPage();
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedReqs: Array<{ url: string; status: number; type: string }> = [];
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text().slice(0, 300));
  });
  page.on("pageerror", (e) => pageErrors.push(String(e?.message || e).slice(0, 300)));
  page.on("response", (res) => {
    if (res.status() >= 400 && !THIRD_PARTY_BLOCK.test(res.url())) {
      failedReqs.push({ url: res.url().slice(0, 220), status: res.status(), type: res.request().resourceType() });
    }
  });
  await page.goto(`${LIVE}/product/${slug}/?v1818audit=${Date.now()}`, { waitUntil: "domcontentloaded", timeout: 90_000 });
  await page.waitForLoadState("load", { timeout: 30_000 }).catch(() => undefined);
  await page.waitForTimeout(2200);
  return { page, consoleErrors, pageErrors, failedReqs };
}

async function auditOnePdp(ctx: BrowserContext, p: SnapProduct, mobile: boolean, fabThumbSet: Set<string>) {
  const opened = await openLivePage(ctx, p.slug);
  const { page } = opened;
  const res: Record<string, unknown> = {
    id: p.id,
    slug: p.slug,
    sku: p.sku,
    commerceMode: String(p.meta._ccpatio_commerce_mode || "ecommerce"),
    w3dEnabledMeta: String(p.meta._w3d_enabled || "no"),
    context: mobile ? "mobile" : "desktop",
  };
  try {
    // 1. Build & footer tags
    const tags = await page.evaluate(() => {
      const q = (id: string) => !!document.getElementById(id);
      const configEl = document.querySelector("[data-w3d-config]");
      let w3dCfg: Record<string, unknown> | null = null;
      try {
        if (configEl) w3dCfg = JSON.parse(configEl.getAttribute("data-w3d-config") || "{}");
      } catch {
        w3dCfg = null;
      }
      return {
        buildMeta: document.querySelector('meta[name="x-ccpatio-hub-build"]')?.getAttribute("content") || "",
        hasSwatchGuard: q("ccpatio-legacy-w3d-swatch-guard"),
        hasUxPolishJs: q("ccpatio-v1816-ux-polish"),
        hasUxPolishCss: q("ccpatio-v1816-ux-polish-css"),
        hasMobBridgeCss: q("ccpatio-mobile-3d-bridge-css"),
        hasMobBridgeJs: q("ccpatio-mobile-3d-bridge-js"),
        hasWapfCoverCss: q("ccpatio-hub-wapf-swatch-cover"),
        uxPolishGlobal: String((window as unknown as { __ccpatioUxPolish?: string }).__ccpatioUxPolish || ""),
        legacyMobileScrollGuardCount: document.querySelectorAll(".cc-mobile-3d-scroll-guard").length,
        legacyMobileOrbitToggleCount: document.querySelectorAll(".cc-mobile-3d-orbit-toggle").length,
        hasW3dStage: !!document.getElementById("w3d-gallery-viewer-source"),
        w3dThumbCount: document.querySelectorAll(".w3d-gallery-thumb").length,
        w3dModelUrl: w3dCfg ? String(w3dCfg.modelUrl || "") : "",
        w3dTargets: w3dCfg ? (w3dCfg.materialTargets || null) : null,
      };
    });
    res.tags = tags;

    // 2. Complete Swatch Enumeration (all .wapf-swatch--image in DOM, visible + conditional)
    await page.evaluate(async () => {
      const imgs = Array.from(document.querySelectorAll(".wapf-swatch--image img")) as HTMLImageElement[];
      imgs.forEach((img) => img.setAttribute("loading", "eager"));
      await Promise.race([
        Promise.all(imgs.map((img) => (img.complete && img.naturalWidth ? Promise.resolve() : img.decode().catch(() => undefined)))),
        new Promise((r) => setTimeout(r, 10000)),
      ]);
    });

    const swatchAudit = await page.evaluate((thumbArr) => {
      const thumbSet = new Set(thumbArr);
      const fields = Array.from(document.querySelectorAll(".wapf-field-container")).map((fc) => {
        const heading = (fc.querySelector(".wapf-field-label,.wapf-label")?.textContent || "").replace(/\s+/g, " ").trim();
        const targets = Array.from(fc.classList).filter((c) => c.startsWith("w3d-target-"));
        const swatches = Array.from(fc.querySelectorAll(".wapf-swatch--image")).map((sw) => {
          const inp = sw.querySelector("input") as HTMLInputElement | null;
          const img = sw.querySelector("img") as HTMLImageElement | null;
          const label = (inp?.getAttribute("data-wapf-label") || inp?.value || "").trim();
          const hires = (inp?.getAttribute("data-w3d-hires") || sw.getAttribute("data-w3d-hires") || "").trim();
          const hub2048 = inp?.getAttribute("data-ccpatio-hub2048") === "1";
          const hubTex = (sw.getAttribute("data-ccpatio-hub-tex") || "").trim();
          const zoomUrl = (sw.getAttribute("data-zoom-url") || "").trim();
          const src = img ? img.currentSrc || img.src || "" : "";
          const isSupaTex = /supabase\.co\/storage\/v1\/object\/public\/product-images\/finishes\/FAB-[A-Z]{3}-[A-Z]{3}\/texture-2048-[0-9a-f]{8}\.jpg$/.test(hires);
          const isWp2048 = /texture-2048-|2048\.jpg/i.test(hires);
          const isSupaThumb = thumbSet.has(src);
          return {
            label,
            hires,
            hub2048,
            hubTex,
            zoomUrl,
            src,
            naturalWidth: img ? img.naturalWidth : 0,
            isSupaTex,
            isWp2048,
            isSupaThumb,
            resolved2048: isSupaTex || isWp2048 || Boolean(hubTex),
          };
        });
        return { heading, targets, swatches };
      });
      const allSwatches = fields.flatMap((f) => f.swatches.map((s) => ({ heading: f.heading, targets: f.targets, ...s })));
      const unresolved = allSwatches.filter((s) => !s.resolved2048);
      return {
        fieldCount: fields.length,
        swatchCount: allSwatches.length,
        unresolvedCount: unresolved.length,
        unresolved,
        labels: [...new Set(allSwatches.map((s) => s.label))],
        fieldsSummary: fields.filter((f) => f.swatches.length > 0).map((f) => ({ heading: f.heading, targets: f.targets, count: f.swatches.length })),
      };
    }, [...fabThumbSet]);
    res.swatches = swatchAudit;

    // 3. Accordions + Stale Copy
    await page.evaluate(() => {
      const items = Array.from(document.querySelectorAll("details.e-n-accordion-item")).filter((d) => !d.closest("header,footer,nav"));
      items.forEach((d, i) => {
        const t = (d.querySelector("summary")?.textContent || "").replace(/\s+/g, " ").trim();
        const key = /product details/i.test(t) ? "pd" : /care/i.test(t) ? "care" : /warrant/i.test(t) ? "warranty" : `other${i}`;
        d.setAttribute("data-audit-item", key);
      });
    });

    const accResults: Record<string, unknown> = {};
    for (const key of ["pd", "care", "warranty"]) {
      const sum = page.locator(`details[data-audit-item="${key}"] > summary`).first();
      if (!(await sum.count())) {
        accResults[key] = { present: false };
        continue;
      }
      try {
        await sum.scrollIntoViewIfNeeded({ timeout: 6000 });
        if (mobile) await sum.tap({ timeout: 6000 });
        else await sum.click({ timeout: 6000 });
      } catch {
        /* record state anyway */
      }
      await page.waitForTimeout(700);
      accResults[key] = await page.evaluate((k) => {
        const d = document.querySelector(`details[data-audit-item="${k}"]`) as HTMLDetailsElement | null;
        if (!d) return { present: false };
        const reg = Array.from(d.children).find((c) => c.tagName !== "SUMMARY") as HTMLElement | undefined;
        const txt = reg ? reg.innerText.replace(/\s+/g, " ").trim() : "";
        const rect = reg ? reg.getBoundingClientRect() : null;
        return {
          present: true,
          open: d.open,
          regionHeight: rect ? Math.round(rect.height) : 0,
          textLen: txt.length,
          literalP: /<\/?p\b/i.test(txt),
          pass: d.open && !!rect && rect.height > 0 && txt.length >= 15 && !/<\/?p\b/i.test(txt),
        };
      }, key);
    }
    res.accordions = accResults;

    const stale = await page.evaluate(() => {
      const all = document.body.innerText || "";
      const sentences = all.split(/(?<=[.!?])\s+|\n+/);
      const steelOrAluminum = sentences.filter((s) => /\bsteel\s+or\s+aluminum\b|\baluminum\s+or\s+steel\b|\bsteel\s*\|\s*aluminum\b/i.test(s));
      const tenYearNonDekton = sentences.filter((s) => /\b(?:10|ten)[\s-]*(?:year|yr)s?\b/i.test(s) && /warrant/i.test(s) && !/dekton/i.test(s));
      const fifteenMiles = sentences.filter((s) => /\b(?:15|fifteen)\s+miles?\b/i.test(s));
      const literalP = (all.match(/<\/?p\b[^>]*>/gi) || []).length;
      return {
        steelOrAluminum: steelOrAluminum.length,
        tenYearNonDekton: tenYearNonDekton.length,
        fifteenMiles: fifteenMiles.length,
        literalP,
        samples: [...steelOrAluminum, ...tenYearNonDekton, ...fifteenMiles].slice(0, 3).map((s) => s.slice(0, 140)),
      };
    });
    res.staleCopy = stale;

    // 4. Optional Add-Ons (verify on all PDPs, deep interactive on e-com desktop)
    const addonsInfo = await page.evaluate(() => {
      const tray = document.querySelector(".ccpatio-storefront-addons") as HTMLElement | null;
      if (!tray) return { present: false };
      const cbs = Array.from(tray.querySelectorAll(".ccpatio-addon-cb")) as HTMLInputElement[];
      const arms = tray.querySelector('.ccpatio-addon-cb[data-sku="FIN-ESY-MIS-ARMS"]') as HTMLInputElement | null;
      const iron = tray.querySelector('.ccpatio-addon-cb[data-sku="ADDON-IRONWOOD-UPGRADE"], .ccpatio-addon-cb[data-sku="FIN-ESY-MIS-ADDIRONWOOD"]') as HTMLInputElement | null;
      const sidearm = tray.querySelector('.ccpatio-addon-cb[data-sku="ADDON-DEKTON-SIDEARM"], .ccpatio-addon-cb[data-sku="FIN-ESY-MIS-DKT-SIDEARM"]') as HTMLInputElement | null;
      const sidearmSel = tray.querySelector('.ccpatio-addon-dekton-sel[data-sku="ADDON-DEKTON-SIDEARM"], .ccpatio-addon-dekton-sel[data-sku="FIN-ESY-MIS-DKT-SIDEARM"]') as HTMLSelectElement | null;
      const flySel = tray.querySelector('.ccpatio-addon-dekton-sel[data-sku="FIN-OCN-TAB-34X12"], .ccpatio-addon-dekton-sel[data-sku="FIN-ESY-MIS-FLYTBL-15X30"]') as HTMLSelectElement | null;
      const throwCb = tray.querySelector('.ccpatio-addon-cb[data-throw-pillow="1"]') as HTMLInputElement | null;
      const pillowCard = document.getElementById("ccpatio-pillow-fabric");
      return {
        present: true,
        visible: tray.getBoundingClientRect().height > 0 && getComputedStyle(tray).display !== "none",
        rows: cbs.map((c) => c.getAttribute("data-sku")),
        armsLockedIronwood: arms ? (!!iron && iron.disabled && !iron.checked) : null,
        hasDektonSidearm: !!sidearm,
        sidearmRequiresDekton: sidearm ? sidearm.getAttribute("data-requires-dekton") === "1" : null,
        sidearmSelectDisabledInitially: sidearmSel ? sidearmSel.disabled : null,
        hasFlyDektonSelect: !!flySel,
        hasThrowPillow: !!throwCb,
        hasPillowCard: !!pillowCard,
      };
    });

    if (!mobile && (addonsInfo as { present?: boolean }).present) {
      // Interactive add-ons verification: Ironwood lock/unlock, Dekton select required, Throw Pillow drawer + Grand Total math
      const interactiveAddons: Record<string, unknown> = {};
      const armsLoc = page.locator('.ccpatio-addon-cb[data-sku="FIN-ESY-MIS-ARMS"]').first();
      const ironLoc = page.locator('.ccpatio-addon-cb[data-sku="ADDON-IRONWOOD-UPGRADE"], .ccpatio-addon-cb[data-sku="FIN-ESY-MIS-ADDIRONWOOD"]').first();
      if ((await armsLoc.count()) && (await ironLoc.count())) {
        const lockedBefore = await ironLoc.isDisabled();
        await armsLoc.check({ timeout: 5000 });
        await page.waitForTimeout(200);
        const unlockedAfter = !(await ironLoc.isDisabled());
        await armsLoc.uncheck({ timeout: 5000 });
        await page.waitForTimeout(200);
        const relocked = await ironLoc.isDisabled();
        interactiveAddons.ironwoodLock = { lockedBefore, unlockedAfter, relocked, pass: lockedBefore && unlockedAfter && relocked };
      }
      const dktSidearmCb = page.locator('.ccpatio-addon-cb[data-sku="ADDON-DEKTON-SIDEARM"], .ccpatio-addon-cb[data-sku="FIN-ESY-MIS-DKT-SIDEARM"]').first();
      if (await dktSidearmCb.count()) {
        await dktSidearmCb.check({ timeout: 5000 });
        await page.waitForTimeout(250);
        interactiveAddons.dektonSidearm = await page.evaluate(() => {
          const sel = document.querySelector('.ccpatio-addon-dekton-sel[data-sku="ADDON-DEKTON-SIDEARM"], .ccpatio-addon-dekton-sel[data-sku="FIN-ESY-MIS-DKT-SIDEARM"]') as HTMLSelectElement | null;
          if (!sel) return { pass: false, reason: "no_select" };
          const invalidEmpty = !sel.checkValidity();
          if (sel.options.length > 1) {
            sel.value = sel.options[1]!.value;
            sel.dispatchEvent(new Event("change", { bubbles: true }));
          }
          return { disabled: sel.disabled, required: sel.required, invalidEmpty, validAfterPick: sel.checkValidity(), pass: !sel.disabled && sel.required && invalidEmpty && sel.checkValidity() };
        });
        await dktSidearmCb.uncheck({ timeout: 5000 });
      }
      const throwCb = page.locator('.ccpatio-addon-cb[data-throw-pillow="1"]').first();
      if (await throwCb.count()) {
        await throwCb.check({ timeout: 5000 });
        await page.waitForTimeout(300);
        const accentBtn = page.locator('.ccpatio-pillow-mode-btn[data-mode="accent"]').first();
        if (await accentBtn.count()) await accentBtn.click({ timeout: 5000 });
        await page.waitForTimeout(200);
        const firstSw = page.locator(".ccpatio-pillow-swatch").first();
        if (await firstSw.count()) await firstSw.click({ timeout: 5000 });
        await page.waitForTimeout(300);
        interactiveAddons.throwPillow = await page.evaluate(() => {
          const card = document.getElementById("ccpatio-pillow-fabric");
          const sub = document.querySelector(".ccpatio-addons-subtotal")?.textContent || "";
          const grand = document.querySelector(".wapf-grand-total")?.textContent || "";
          const preview = document.querySelector(".ccpatio-pillow-fabric-preview-card") as HTMLElement | null;
          return {
            drawerOpen: !!card && !card.hidden && card.getBoundingClientRect().height > 50,
            subtotalText: sub,
            grandTotalText: grand,
            previewBg: preview?.style.backgroundImage || "",
            pass: !!card && !card.hidden && /Selected Add-Ons:\s*\+\$/i.test(sub),
          };
        });
        await throwCb.uncheck({ timeout: 5000 });
      }
      (addonsInfo as Record<string, unknown>).interactive = interactiveAddons;
    }
    res.addons = addonsInfo;

    // 5. Mobile Optimizex coexistence check
    if (mobile && (tags as { hasW3dStage?: boolean }).hasW3dStage) {
      const thumb = page.locator(".w3d-gallery-thumb__button, .w3d-gallery-thumb").first();
      if (await thumb.count()) {
        try {
          await thumb.tap({ timeout: 8000 });
          await page.waitForFunction(() => !!document.querySelector(".w3d-viewer--product-gallery.is-loaded"), null, { timeout: 35_000 });
          await page.waitForTimeout(1000);
        } catch {
          /* captured below */
        }
      }
      res.mobile3d = await page.evaluate(() => {
        const v = document.querySelector(".w3d-viewer--product-gallery");
        const canvas = v?.querySelector("canvas") as HTMLCanvasElement | null;
        const r = canvas ? canvas.getBoundingClientRect() : null;
        return {
          loaded: !!v?.classList.contains("is-loaded"),
          canvasWidth: r ? Math.round(r.width) : 0,
          canvasHeight: r ? Math.round(r.height) : 0,
          touchAction: canvas ? getComputedStyle(canvas).touchAction : "",
          scrollGuardInjected: document.querySelectorAll(".cc-mobile-3d-scroll-guard,.cc-mobile-3d-orbit-toggle").length,
        };
      });
    }

    res.consoleErrorsOurs = opened.consoleErrors.filter((t) => !NOISE.test(t));
    res.consoleErrorsAllCount = opened.consoleErrors.length;
    res.pageErrorsOurs = opened.pageErrors.filter((t) => !NOISE.test(t));
    res.pageErrorsAllCount = opened.pageErrors.length;
    res.failedRequestsOurs = opened.failedReqs.filter((r) => !NOISE.test(r.url));
  } catch (e) {
    res.fatalError = String((e as Error)?.message || e).slice(0, 300);
  } finally {
    await page.close().catch(() => undefined);
  }
  return res;
}

/* ------------------------------------------------------------------ */
/* 3. Deep 3D & Video-Defect Reproduction Probes                       */
/* ------------------------------------------------------------------ */

async function open3dDesktop(page: Page): Promise<boolean> {
  for (const sel of [".cc-v1816-view-3d-btn", ".w3d-gallery-thumb__button", ".w3d-gallery-thumb"]) {
    const loc = page.locator(sel).filter({ visible: true }).first();
    if (!(await loc.count())) continue;
    try {
      await loc.click({ timeout: 8000 });
      break;
    } catch {
      /* next */
    }
  }
  try {
    await page.waitForFunction(() => !!document.querySelector(".w3d-viewer--product-gallery.is-loaded"), null, { timeout: 60_000 });
    await page.waitForTimeout(1600);
    return true;
  } catch {
    return false;
  }
}

async function inspectViewerMeshes(page: Page) {
  return page.evaluate(() => {
    const v = document.querySelector(".w3d-viewer--product-gallery.is-loaded");
    if (!v || !(window as unknown as { W3DViewer?: { boot: (el: Element) => unknown } }).W3DViewer) return null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const inst = (window as any).W3DViewer.boot(v);
    if (!inst || !inst.model) return null;
    inst.model.updateMatrixWorld(true);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let box: any = null;
    const meshes: Array<Record<string, unknown>> = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    inst.model.traverse((o: any) => {
      if (!o.isMesh || !o.geometry) return;
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      const b = o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld);
      box = box ? box.union(b) : b;
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      meshes.push({
        mesh: o.name,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        mats: mats.map((m: any) => ({
          name: m?.name || "",
          uuid: String(m?.uuid || "").slice(0, 8),
          color: m?.color?.getHexString ? m.color.getHexString() : "",
          map: m?.map?.image ? (m.map.image.currentSrc || m.map.image.src || "") : "",
          repeat: m?.map?.repeat ? [m.map.repeat.x, m.map.repeat.y] : null,
        })),
      });
    });
    const t = inst.controls.target;
    const p = inst.camera.position;
    const half = box ? Math.max(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z) / 2 : 0;
    const corners = box
      ? [box.min.x, box.max.x].flatMap((x) =>
          [box.min.y, box.max.y].flatMap((y) => [box.min.z, box.max.z].map((z) => Math.hypot(x - t.x, y - t.y, z - t.z))),
        )
      : [0];
    const rTarget = Math.max(...corners);
    const camDist = Math.hypot(p.x - t.x, p.y - t.y, p.z - t.z);
    const pills = Array.from(document.querySelectorAll(".w3d-material-selector__button")).map((b) => ({
      target: b.getAttribute("data-w3d-material-target"),
      matName: b.getAttribute("data-w3d-material-name"),
      text: b.textContent,
    }));
    return {
      targets: inst.materialTargets,
      pills,
      minDistance: inst.controls.minDistance,
      camNear: inst.camera.near,
      camFar: inst.camera.far,
      camDist,
      maxHalfExtent: half,
      rTarget,
      box: box ? { min: [box.min.x, box.min.y, box.min.z], max: [box.max.x, box.max.y, box.max.z] } : null,
      meshes,
    };
  });
}

async function testCameraAnglesClip(page: Page) {
  return page.evaluate(() => {
    const v = document.querySelector(".w3d-viewer--product-gallery.is-loaded");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const inst = (window as any).W3DViewer.boot(v);
    inst.model.updateMatrixWorld(true);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let box: any = null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    inst.model.traverse((o: any) => {
      if (!o.isMesh || !o.geometry) return;
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      const b = o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld);
      box = box ? box.union(b) : b;
    });
    const t = inst.controls.target;
    const minD = inst.controls.minDistance;
    const near = inst.camera.near;
    const halfH = Math.tan(((inst.camera.fov || 45) * Math.PI) / 360) * near;
    const halfW = halfH * (inst.camera.aspect || 1);
    const pointInsideBox = (pt: { x: number; y: number; z: number }) =>
      pt.x >= box.min.x && pt.x <= box.max.x && pt.y >= box.min.y && pt.y <= box.max.y && pt.z >= box.min.z && pt.z <= box.max.z;

    const violations: Array<Record<string, unknown>> = [];
    for (const polarDeg of [82, 55, 15]) {
      for (const azDeg of [0, 45, 90, 135, 225, 315]) {
        const phi = (polarDeg * Math.PI) / 180;
        const theta = (azDeg * Math.PI) / 180;
        const dir = { x: Math.sin(phi) * Math.sin(theta), y: Math.cos(phi), z: Math.sin(phi) * Math.cos(theta) };
        const cam = { x: t.x + dir.x * minD, y: t.y + dir.y * minD, z: t.z + dir.z * minD };
        inst.camera.position.set(cam.x, cam.y, cam.z);
        inst.controls.update();
        inst.camera.updateMatrixWorld(true);
        // Check camera origin and near-plane center + 4 corners
        const fwd = { x: -dir.x, y: -dir.y, z: -dir.z };
        // right = normalize(fwd x up)
        const up = { x: 0, y: 1, z: 0 };
        const rx = fwd.y * up.z - fwd.z * up.y;
        const ry = fwd.z * up.x - fwd.x * up.z;
        const rz = fwd.x * up.y - fwd.y * up.x;
        const rLen = Math.hypot(rx, ry, rz) || 1;
        const right = { x: rx / rLen, y: ry / rLen, z: rz / rLen };
        const camUp = {
          x: right.y * fwd.z - right.z * fwd.y,
          y: right.z * fwd.x - right.x * fwd.z,
          z: right.x * fwd.y - right.y * fwd.x,
        };
        const nearCtr = { x: cam.x + fwd.x * near, y: cam.y + fwd.y * near, z: cam.z + fwd.z * near };
        const testPts = [cam, nearCtr];
        for (const sx of [-1, 1]) {
          for (const sy of [-1, 1]) {
            testPts.push({
              x: nearCtr.x + right.x * halfW * sx + camUp.x * halfH * sy,
              y: nearCtr.y + right.y * halfW * sx + camUp.y * halfH * sy,
              z: nearCtr.z + right.z * halfW * sx + camUp.z * halfH * sy,
            });
          }
        }
        if (testPts.some(pointInsideBox)) {
          violations.push({ polarDeg, azDeg, camDist: minD, camInside: pointInsideBox(cam), nearInside: testPts.slice(1).some(pointInsideBox) });
        }
      }
    }
    return { minDistance: minD, camNear: near, totalAngles: 18, violationsCount: violations.length, violations: violations.slice(0, 6) };
  });
}

async function main() {
  const t0 = Date.now();
  const conn = await loadSentinelWooCredentialsFromHub(process.env.POSTGRES_URL || "");
  const products: WooProduct[] = [];
  for (let page = 1; page <= 3; page++) {
    const r = await sentinelWooGetJson<WooProduct[]>(
      conn,
      `/products?status=publish&per_page=100&page=${page}&_fields=id,slug,name,sku,type,status,permalink,price,regular_price,short_description,description,variations,meta_data`,
    );
    if (r.status !== 200 || !Array.isArray(r.data) || !r.data.length) break;
    products.push(...r.data);
    if (r.data.length < 100) break;
  }
  const snap: SnapProduct[] = products.map(({ meta_data, ...p }) => ({
    ...p,
    meta: Object.fromEntries((meta_data || []).map((m) => [m.key, m.value])),
  }));
  writeFileSync(join(OUT_DIR, "live-v1818-woo-snapshot.json"), JSON.stringify({ capturedAt: new Date().toISOString(), count: snap.length, products: snap }, null, 2));
  console.log(`[phase1] snapshot=${snap.length} published PDPs`);

  // 1. Download & inspect all unique _w3d_model_url OBJs + MTLs + check Taylor/Brooklyn/Ripple availability
  const objUrls = [...new Set(snap.map((p) => String(p.meta._w3d_model_url || "").trim()).filter(Boolean))];
  const objMap = new Map<string, ObjAudit>();
  await pool(objUrls, 6, async (url) => {
    try {
      const r = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(90_000) });
      const text = r.ok ? await r.text() : "";
      const parsed = parseObjStats(text, url, r.status);
      const base = url.slice(0, url.lastIndexOf("/") + 1);
      const mtlStatus: Record<string, number> = {};
      const mtlMaterials: Record<string, Record<string, Record<string, string>>> = {};
      for (const lib of parsed.mtllib) {
        try {
          const mr = await fetch(base + encodeURIComponent(lib), { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20_000) });
          mtlStatus[lib] = mr.status;
          if (mr.ok) mtlMaterials[lib] = parseMtl(await mr.text());
        } catch {
          mtlStatus[lib] = 0;
        }
      }
      objMap.set(url, { ...parsed, mtlStatus, mtlMaterials });
    } catch {
      objMap.set(url, {
        url,
        fileName: basename(url),
        status: 0,
        bytes: 0,
        vertexCount: 0,
        vtCount: 0,
        faceCount: 0,
        mtllib: [],
        mtlStatus: {},
        mtlMaterials: {},
        groups: [],
        objects: [],
        usemtl: [],
        span: [0, 0, 0],
        perMaterial: {},
        maxUvStretchP95: 0,
      });
    }
  });

  // Map every PDP's _w3d_* meta against its OBJ's actual usemtl list
  const pdpObjMappings = snap.map((p) => {
    const url = String(p.meta._w3d_model_url || "").trim();
    const obj = objMap.get(url);
    const targeted = new Set(
      [p.meta._w3d_swatch_material, p.meta._w3d_frame_material, p.meta._w3d_pillow_material, p.meta._w3d_top_material]
        .map((x) => String(x || "").trim())
        .filter(Boolean),
    );
    const unmapped = (obj?.usemtl || []).filter((u) => !targeted.has(u));
    return {
      id: p.id,
      slug: p.slug,
      sku: p.sku,
      w3dEnabled: String(p.meta._w3d_enabled || "no"),
      modelUrl: url,
      fileName: url ? basename(url) : "",
      objStatus: obj?.status || 0,
      span: obj?.span || [0, 0, 0],
      usemtl: obj?.usemtl || [],
      groups: obj?.groups || [],
      targeted: {
        cushion: String(p.meta._w3d_swatch_material || ""),
        frame: String(p.meta._w3d_frame_material || ""),
        pillow: String(p.meta._w3d_pillow_material || ""),
        top: String(p.meta._w3d_top_material || ""),
      },
      unmappedMaterials: unmapped,
      maxUvStretchP95: obj?.maxUvStretchP95 || 0,
      perMaterial: obj?.perMaterial || {},
    };
  });

  // Check read-only HEAD/GET for fast-follow staging models on WP uploads
  const wpProbes: Record<string, unknown> = {};
  for (const probeUrl of [
    `${LIVE}/wp-content/uploads/2026/05/48-Taylor-chair-19-x-23-dining-height-1.obj`,
    `${LIVE}/wp-content/uploads/2026/05/48-Taylor-chair-19-x-23-dining-height.obj`,
    `${LIVE}/wp-content/uploads/2026/05/13-BROOKLYN-double-chaise-lounge.obj`,
    `${LIVE}/wp-content/uploads/2026/05/13-BROOKLYN-double-chaise-lounge-1.obj`,
    `${LIVE}/wp-content/uploads/2026/05/13-BROOKLYN-double-chaise-lounge.mtl`,
    "https://nnvxmrwazvxuojgvzxrz.supabase.co/storage/v1/object/public/cad-models/finished/FIN-TJM-TAB/FIN-TJM-TAB.obj",
  ]) {
    try {
      const r = await fetch(probeUrl, { method: "HEAD", headers: { "User-Agent": UA }, signal: AbortSignal.timeout(15_000) });
      wpProbes[probeUrl] = { status: r.status, contentLength: r.headers.get("content-length") };
    } catch (e) {
      wpProbes[probeUrl] = { status: 0, err: String(e) };
    }
  }
  // Also inspect local OBJ files matching Taylor 48 & Brooklyn 13
  const localTaylor = join(LOCAL_OBJ_DIR, "48 Taylor chair 19 x 23 dining height.obj");
  const localBrooklyn13 = join(LOCAL_OBJ_DIR, "13 BROOKLYN double chaise lounge.obj");
  const localComparison = {
    taylor48Local: existsSync(localTaylor) ? parseObjStats(readFileSync(localTaylor, "utf8"), localTaylor, 200) : null,
    taylor48Wp: objMap.get(`${LIVE}/wp-content/uploads/2026/05/48-Taylor-chair-19-x-23-dining-height-1.obj`) || null,
    brooklyn13Local: existsSync(localBrooklyn13) ? parseObjStats(readFileSync(localBrooklyn13, "utf8"), localBrooklyn13, 200) : null,
    localObjCount: existsSync(LOCAL_OBJ_DIR) ? readdirSync(LOCAL_OBJ_DIR).filter((f) => f.endsWith(".obj")).length : 0,
  };

  writeFileSync(
    join(OUT_DIR, "live-obj-material-inventory.json"),
    JSON.stringify({ uniqueObjCount: objMap.size, wpProbes, localComparison, pdpObjMappings }, null, 2),
  );
  console.log(`[phase1] obj inventory complete: ${objMap.size} unique OBJs`);

  // 2. 52-PDP Dual-Context Playwright Live Audit
  const browser = await chromium.launch({
    headless: true,
    args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
  });
  const fabThumbs = new Set(Object.values(V1818_FAB_ASSETS).map((a) => a.thumb));
  const auditRows: Array<Record<string, unknown>> = [];

  for (const kind of ["desktop", "mobile"] as const) {
    const ctx = await newContext(browser, kind);
    const mobile = kind === "mobile";
    await pool(snap, 3, async (p) => {
      const r = await auditOnePdp(ctx, p, mobile, fabThumbs);
      auditRows.push(r);
      process.stdout.write(".");
    });
    process.stdout.write(`\n[phase1] ${kind}: ${snap.length}/52 audited\n`);
    await ctx.close();
  }

  writeFileSync(join(OUT_DIR, "live-v1818-audit-52pdp.json"), JSON.stringify({ capturedAt: new Date().toISOString(), rows: auditRows }, null, 2));

  // 3. Deep 3D & Video-Defect Reproduction Probes + BEFORE screenshots
  const dctx = await newContext(browser, "desktop");
  const deep: Record<string, unknown> = {};

  // Self-healed trio: #30852, #27660, #30777
  for (const [slug, shotName] of [
    ["bravada-coffee-table", "before-coffee-table-3d.png"],
    ["bravada-armless-sofa", "before-armless-sofa-3d.png"],
    ["dining-bench", "before-dining-bench-3d.png"],
  ] as const) {
    console.log(`[phase1] deep probe: ${slug}`);
    const o = await openLivePage(dctx, slug);
    const loaded = await open3dDesktop(o.page);
    const state = loaded ? await inspectViewerMeshes(o.page) : null;
    await o.page.screenshot({ path: join(SHOT_DIR, shotName), timeout: 30_000, animations: "disabled" }).catch(() => undefined);
    deep[slug] = { loaded, state, pageErrors: o.pageErrors.filter((t) => !NOISE.test(t)) };
    await o.page.close();
  }

  // Bravada Round Daybed multi-pillow & curved UV probe + Cast Ash check
  {
    console.log("[phase1] deep probe: bravada-round-daybed pillows");
    const o = await openLivePage(dctx, "bravada-round-daybed");
    const page = o.page;
    const loaded = await open3dDesktop(page);
    const atBoot = loaded ? await inspectViewerMeshes(page) : null;
    // Open Pillow radio -> Sunbrella -> click a distinct light/blue swatch
    await page.evaluate(() => {
      const pilField = Array.from(document.querySelectorAll(".wapf-field-container")).find((c) => /^pillow\b/i.test(c.querySelector(".wapf-field-label")?.textContent || ""));
      const sunRadio = Array.from(pilField?.querySelectorAll("input[type=radio]") || []).find((r) => /sunbrella/i.test(r.closest("label")?.textContent || "")) as HTMLInputElement | undefined;
      sunRadio?.click();
    });
    await page.waitForTimeout(700);
    const pilSwatch = page.locator(".w3d-target-pillows .wapf-swatch--image").filter({ visible: true }).first();
    const pilLabel = (await pilSwatch.count()) ? await pilSwatch.locator("input").getAttribute("data-wapf-label") : null;
    if (await pilSwatch.count()) await pilSwatch.click();
    await page.waitForTimeout(2600);
    const afterMainPillow = loaded ? await inspectViewerMeshes(page) : null;
    await page.screenshot({ path: join(SHOT_DIR, "before-round-daybed-main-pillow.png"), timeout: 30_000, animations: "disabled" }).catch(() => undefined);

    // Now test Throw Pillow Optional Add-On Accent Fabric
    const throwCb = page.locator('.ccpatio-addon-cb[data-throw-pillow="1"]').first();
    if (await throwCb.count()) {
      await throwCb.check();
      await page.locator('.ccpatio-pillow-mode-btn[data-mode="accent"]').first().click();
      await page.locator('.ccpatio-pillow-swatch[data-sku="FAB-CAN-NAV"]').first().click();
      await page.waitForTimeout(2600);
    }
    const afterAccent = loaded ? await inspectViewerMeshes(page) : null;
    await page.screenshot({ path: join(SHOT_DIR, "before-round-daybed-accent-pillow.png"), timeout: 30_000, animations: "disabled" }).catch(() => undefined);

    // Check Cabana Classic curved UV rim
    await page.evaluate(() => {
      const fabField = Array.from(document.querySelectorAll(".wapf-field-container")).find((c) => /^fabric\b/i.test(c.querySelector(".wapf-field-label")?.textContent || ""));
      const sunRadio = Array.from(fabField?.querySelectorAll("input[type=radio]") || []).find((r) => /sunbrella/i.test(r.closest("label")?.textContent || "")) as HTMLInputElement | undefined;
      sunRadio?.click();
    });
    await page.waitForTimeout(600);
    const cabSw = page.locator('.w3d-target-cushion .wapf-swatch--image:has(input[data-wapf-label*="Cabana Classic" i])').first();
    if (await cabSw.count()) await cabSw.click();
    await page.waitForTimeout(2600);
    await page.screenshot({ path: join(SHOT_DIR, "before-round-daybed-curved-uv.png"), timeout: 30_000, animations: "disabled" }).catch(() => undefined);

    deep.roundDaybedPillows = { loaded, pilLabel, atBoot, afterMainPillow, afterAccent };
    await page.close();
  }

  // Find ANY live PDP with "Cast Ash" (or inspect bravada-sofa swatches + hover popup)
  const castAshHits = auditRows
    .filter((r) => r.context === "desktop")
    .flatMap((r) => {
      const sw = r.swatches as { unresolved?: Array<{ label: string }>; labels?: string[] } | undefined;
      const has = (sw?.labels || []).filter((l) => /cast\s*ash/i.test(l));
      return has.length ? [{ slug: r.slug, labels: has }] : [];
    });
  deep.castAshHits = castAshHits;

  {
    const targetSlug = String(castAshHits[0]?.slug || "bravada-sofa");
    const o = await openLivePage(dctx, targetSlug);
    const page = o.page;
    const loaded = await open3dDesktop(page);
    // Test hover popup on Powder-Coated Frames first swatch
    const frameSw = page.locator(".w3d-target-frame .wapf-swatch--image").first();
    if (await frameSw.count()) {
      await frameSw.scrollIntoViewIfNeeded();
      await frameSw.hover();
      await page.waitForTimeout(450);
    }
    const hoverDom = await page.evaluate(() => {
      const tips = Array.from(document.querySelectorAll(".wttw,.tt-img,.wapf-ttp,.wapf-image-swatch-tooltip,.tippy-box,.zoomWindow"));
      return tips.map((el) => {
        const cs = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return {
          cls: el.className,
          display: cs.display,
          visibility: cs.visibility,
          opacity: cs.opacity,
          border: cs.border,
          w: Math.round(r.width),
          h: Math.round(r.height),
          html: el.outerHTML.slice(0, 260),
        };
      });
    });
    await page.screenshot({ path: join(SHOT_DIR, "before-wapf-hover-popup.png"), timeout: 30_000, animations: "disabled" }).catch(() => undefined);

    // Click Fabric -> Sunbrella -> Cast Ash (or Crush Ash)
    await page.evaluate(() => {
      const fabField = Array.from(document.querySelectorAll(".wapf-field-container")).find((c) => /^fabric\b/i.test(c.querySelector(".wapf-field-label")?.textContent || ""));
      const sunRadio = Array.from(fabField?.querySelectorAll("input[type=radio]") || []).find((r) => /sunbrella/i.test(r.closest("label")?.textContent || "")) as HTMLInputElement | undefined;
      sunRadio?.click();
    });
    await page.waitForTimeout(600);
    const ashSw = page.locator('.w3d-target-cushion .wapf-swatch--image:has(input[data-wapf-label*="Cast Ash" i]), .w3d-target-cushion .wapf-swatch--image:has(input[data-wapf-label*="Crush Ash" i])').first();
    const ashMeta = (await ashSw.count())
      ? await ashSw.locator("input").evaluate((i) => ({
          label: i.getAttribute("data-wapf-label"),
          hires: i.getAttribute("data-w3d-hires"),
          hub2048: i.getAttribute("data-ccpatio-hub2048"),
        }))
      : null;
    if (await ashSw.count()) await ashSw.click();
    await page.waitForTimeout(2400);
    const afterAsh = loaded ? await inspectViewerMeshes(page) : null;
    await page.screenshot({ path: join(SHOT_DIR, "before-cast-ash.png"), timeout: 30_000, animations: "disabled" }).catch(() => undefined);

    // Click Precise Fawn too
    const pfSw = page.locator('.w3d-target-cushion .wapf-swatch--image:has(input[data-wapf-label*="Precise Fawn" i])').first();
    if (await pfSw.count()) await pfSw.click();
    await page.waitForTimeout(2400);
    await page.screenshot({ path: join(SHOT_DIR, "before-precise-fawn.png"), timeout: 30_000, animations: "disabled" }).catch(() => undefined);
    deep.hoverAndAsh = { targetSlug, hoverDom, ashMeta, afterAsh };
    await page.close();
  }

  // Camera zoom clip geometric check on live v1.8.18
  const zoomClips: Record<string, unknown> = {};
  for (const [slug, shotName] of [
    ["bravada-coffee-table", "before-coffee-table-zoom-clip.png"],
    ["bravada-armless-sofa", "before-armless-sofa-zoom-clip.png"],
    ["bravada-corner-chaise", "before-corner-chaise-zoom-clip.png"],
    ["bravada-round-daybed", "before-round-daybed-zoom-clip.png"],
  ] as const) {
    console.log(`[phase1] deep probe: zoomClip ${slug}`);
    const o = await openLivePage(dctx, slug);
    const loaded = await open3dDesktop(o.page);
    const clip = loaded ? await testCameraAnglesClip(o.page) : { loaded: false };
    await o.page.screenshot({ path: join(SHOT_DIR, shotName), timeout: 30_000, animations: "disabled" }).catch(() => undefined);
    zoomClips[slug] = clip;
    await o.page.close();
  }
  deep.zoomClips = zoomClips;

  // Precise Fawn pixel & physical repeat audit
  const pfPath = join(ROOT, "docs", "Precise_Fawn.jpeg");
  const pfRemote = V1818_FAB_ASSETS["FAB-PRE-FAW"]!.texture;
  let pfResInfo: Record<string, unknown> = { sourceExists: existsSync(pfPath), remoteUrl: pfRemote };
  try {
    const r = await fetch(pfRemote);
    const buf = Buffer.from(await r.arrayBuffer());
    pfResInfo = { ...pfResInfo, remoteStatus: r.status, remoteBytes: buf.length, remoteSha8: createHash("sha256").update(buf).digest("hex").slice(0, 8) };
  } catch (e) {
    pfResInfo.err = String(e);
  }
  deep.preciseFawnAudit = pfResInfo;

  writeFileSync(join(OUT_DIR, "live-v1818-deep-probes.json"), JSON.stringify(deep, null, 2));
  await dctx.close();
  await browser.close();
  console.log(`[phase1] COMPLETE in ${Math.round((Date.now() - t0) / 1000)}s`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

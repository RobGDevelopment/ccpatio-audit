/**
 * Read-only release gate for the ccpatio-hub-shipping plugin on www.ccpatio.com (v1.8.24 onward).
 * Required after every plugin upload (docs/RUNBOOK.md). GET requests only; no credentials, no DB.
 *
 *  1. Plugin build: the Bravada Sofa PDP (#27650) carries x-ccpatio-hub-build 1.8.24-*.
 *  2. Vendor fingerprint: SHA-256 of the live PrimeView viewer.js and frontend.js (matched by path,
 *     ?ver= ignored) must equal the pinned values. A different hash means PrimeView changed: re-run
 *     tests/w3d-highlight-clear-contract.test.ts and this swatch check before trusting the storefront.
 *  3. Swatch highlight: headless Chromium selects the size, discovers every rendered
 *     .w3d-target-frame powder swatch, clicks each one and, one second later, requires the shared
 *     Frame material emissive #000000, highlightedMaterials.size === 0 and a canvas yellow share
 *     under YELLOW_PCT_MAX. The swatch count is whatever the page renders (at least 6, core six
 *     present), so finishes added in the Hub are checked without code changes.
 *
 * Usage:
 *   npx tsx scripts/audit/verify-live-v1824.ts [--bust=<token>] [--fingerprints-only]
 *
 * Exit codes: 0 = every check PASS, 1 = at least one FAIL.
 */
import { createHash } from "node:crypto";
import { chromium, type Page } from "@playwright/test";
import { yellowPctFromPng } from "./canvas-yellow";

const STORE = "https://www.ccpatio.com";
const STORE_HOST = new URL(STORE).hostname;
const ALLOWED_HOSTS = new Set<string>([STORE_HOST, STORE_HOST.replace(/^www\./, "")]);
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

const PDP_PATH = "/product/bravada-sofa/";
const EXPECTED_BUILD_PREFIX = "1.8.24-";
/** Presence check only: the swatch set under test is whatever the page renders. */
const CORE_FRAME_FINISHES = ["Black", "Bone", "Gray", "Beige", "Bronze", "White"] as const;
const MIN_FRAME_SWATCHES = 6;
/** Canvas share of gold / yellow pixels allowed one second after a pick (percent). */
const YELLOW_PCT_MAX = 1.5;
const SETTLE_MS = 1000;

/** PrimeView (pv-wc-3d-variation-viewer) scripts, SHA-256 measured on 2026-12-26. */
const PRIMEVIEW_SCRIPTS = [
  {
    path: "/wp-content/plugins/pv-wc-3d-variation-viewer/assets/js/viewer.js",
    sha256: "8812451893b770fdd6ba59261626ac1c2f55df84ace4f214edbbf5d62261eecd",
  },
  {
    path: "/wp-content/plugins/pv-wc-3d-variation-viewer/assets/js/frontend.js",
    sha256: "0495dc64a625f8ba12e39368d7c6c14385a4165d347f593285e9e77634df8391",
  },
] as const;

const writeLine = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const isReq = typeof input === "object" && input !== null && "url" in input;
  const rawUrl = isReq ? (input as Request).url : String(input);
  const url = new URL(rawUrl);
  const method = (init?.method ?? (isReq ? (input as Request).method : "GET")).toUpperCase();
  if (method !== "GET") {
    throw new Error(`AUDIT GUARD: ${method} refused`);
  }
  if (url.protocol !== "https:") {
    throw new Error(`AUDIT GUARD: protocol ${url.protocol} refused`);
  }
  if (!ALLOWED_HOSTS.has(url.hostname)) {
    throw new Error(`AUDIT GUARD: host ${url.hostname} refused`);
  }
  if (/\/wp-admin\/|\/wp-login\.php/i.test(url.pathname)) {
    throw new Error(`AUDIT GUARD: ${url.pathname} refused`);
  }
  return realFetch(input, init);
}) as typeof fetch;

async function selfTestFetchGuard(): Promise<void> {
  const refuse = async (name: string, fn: () => Promise<unknown>): Promise<void> => {
    try {
      await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/AUDIT GUARD/.test(msg)) return;
      throw err;
    }
    throw new Error(`GUARD FAILED: ${name} was allowed`);
  };
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    await refuse(`${method} refused`, () =>
      fetch(`${STORE}/wp-json/`, { method, signal: AbortSignal.timeout(8000) }),
    );
  }
  await refuse("unknown host refused", () =>
    fetch("https://example.com/", { method: "GET", signal: AbortSignal.timeout(8000) }),
  );
  await refuse("wp-admin refused", () =>
    fetch(`${STORE}/wp-admin/`, { method: "GET", signal: AbortSignal.timeout(8000) }),
  );
}

type Result = { check: string; pass: boolean; detail: string };
const results: Result[] = [];
const record = (check: string, pass: boolean, detail: string): void => {
  results.push({ check, pass, detail });
  writeLine(`${pass ? "PASS" : "FAIL"}  ${check} — ${detail}`);
};

function parseArgs(argv: string[]): { bust: string | null; fingerprintsOnly: boolean } {
  let bust: string | null = null;
  for (const arg of argv) {
    if (arg.startsWith("--bust=")) {
      const val = arg.slice("--bust=".length).trim();
      if (val) bust = val;
    }
  }
  return { bust, fingerprintsOnly: argv.includes("--fingerprints-only") };
}

function storeUrl(pathname: string, bustToken: string | null): string {
  const url = new URL(pathname, STORE);
  if (bustToken) url.searchParams.set("v", bustToken);
  return url.toString();
}

async function getBytes(url: string): Promise<{ status: number; bytes: Buffer }> {
  const res = await fetch(url, {
    method: "GET",
    headers: { "User-Agent": UA, Accept: "text/html,application/javascript,*/*" },
    redirect: "follow",
    signal: AbortSignal.timeout(8000),
  });
  return { status: res.status, bytes: Buffer.from(await res.arrayBuffer()) };
}

function buildOf(html: string): string | null {
  return (html.match(/<meta[^>]+name=["']x-ccpatio-hub-build["'][^>]+content=["']([^"']+)["']/i) || [])[1] ?? null;
}

/** The page's own src for a script path (any ?ver=), or the canonical path when none is on the page. */
function scriptUrlFor(html: string, path: string): string {
  const srcs = [...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)].map((m) => m[1]!.replace(/&#0?38;|&amp;/g, "&"));
  for (const src of srcs) {
    try {
      const u = new URL(src, STORE);
      if (u.pathname === path && ALLOWED_HOSTS.has(u.hostname)) return u.toString();
    } catch {
      /* not a URL */
    }
  }
  return new URL(path, STORE).toString();
}

async function checkFingerprints(html: string): Promise<void> {
  let changed = false;
  for (const script of PRIMEVIEW_SCRIPTS) {
    const name = script.path.slice(script.path.lastIndexOf("/") + 1);
    const url = scriptUrlFor(html, script.path);
    try {
      const res = await getBytes(url);
      const sha = createHash("sha256").update(res.bytes).digest("hex");
      const ver = new URL(url).searchParams.get("ver") ?? "(none)";
      const pass = res.status === 200 && sha === script.sha256;
      if (!pass) changed = true;
      record(
        `PrimeView ${name} fingerprint`,
        pass,
        `HTTP ${res.status}, ${res.bytes.length} bytes, ver=${ver}, sha256=${sha}${pass ? "" : ` expected ${script.sha256}`}`,
      );
    } catch (e) {
      changed = true;
      record(`PrimeView ${name} fingerprint`, false, e instanceof Error ? e.message : String(e));
    }
  }
  if (changed) {
    writeLine(
      "FAIL  PrimeView changed: re-run tests/w3d-highlight-clear-contract.test.ts and this swatch check (without --fingerprints-only) before trusting the storefront.",
    );
  }
}

type FrameState = { ok: boolean; why?: string; emissive?: string[]; size?: number; materials?: number };

const FRAME_STATE_JS = `(() => {
  const W = window.W3DViewer;
  const v = document.querySelector('.w3d-viewer--product-gallery.is-loaded') || document.querySelector('[data-w3d-config]');
  if (!W || typeof W.boot !== 'function' || !v) return { ok: false, why: 'viewer not found' };
  const inst = W.boot(v);
  if (!inst) return { ok: false, why: 'viewer instance not booted' };
  const name = String((inst.materialTargets && inst.materialTargets.frame) || 'Frame');
  let mats = [];
  if (inst.materialIndex && typeof inst.materialIndex.get === 'function') {
    mats = (inst.materialIndex.get(name) || []).map((e) => e && e.material).filter(Boolean);
  }
  if (!mats.length && inst.model && typeof inst.model.traverse === 'function') {
    inst.model.traverse((o) => {
      const list = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
      list.forEach((m) => { if (m && m.name === name) mats.push(m); });
    });
  }
  const uniq = Array.from(new Set(mats));
  const emissive = uniq.map((m) => (m.emissive && typeof m.emissive.getHexString === 'function' ? '#' + m.emissive.getHexString() : '(none)'));
  const hm = inst.highlightedMaterials;
  const size = hm && typeof hm.size === 'number' ? hm.size : Array.isArray(hm) ? hm.length : -1;
  return { ok: uniq.length > 0, why: uniq.length ? '' : 'no ' + name + ' material', emissive, size, materials: uniq.length };
})()`;

const SELECT_SIZE_JS = `(() => {
  const picked = [];
  const sels = Array.from(document.querySelectorAll('form.variations_form select'));
  for (const s of sels) {
    if (s.value) { picked.push(s.value); continue; }
    const opts = Array.from(s.options).filter((o) => o.value);
    const pick = opts.find((o) => /(^|\\D)72(\\D|$)/.test(o.text)) || opts[0];
    if (!pick) continue;
    s.value = pick.value;
    s.dispatchEvent(new Event('change', { bubbles: true }));
    if (window.jQuery) window.jQuery(s).trigger('change');
    picked.push(pick.text.trim());
  }
  return picked.join(', ');
})()`;

const SWATCH_LABELS_JS = `(() => Array.from(document.querySelectorAll('.w3d-target-frame .wapf-swatch')).map((sw) => {
  const input = sw.querySelector('input');
  const img = sw.querySelector('img');
  const r = sw.getBoundingClientRect();
  const cs = getComputedStyle(sw);
  const visible = r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden';
  const label = (input && input.getAttribute('data-wapf-label')) || (img && img.getAttribute('alt')) || (sw.textContent || '').trim();
  return { label: String(label).trim(), visible };
}))()`;

async function gotoPdp(page: Page, url: string): Promise<void> {
  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await page.goto(url, { waitUntil: "load", timeout: 8000 });
      return;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

async function ensureViewerLoaded(page: Page): Promise<boolean> {
  const loaded = () =>
    page
      .waitForFunction(
        `(() => { const v = document.querySelector('.w3d-viewer--product-gallery.is-loaded'); const W = window.W3DViewer; if (!v || !W || typeof W.boot !== 'function') return false; const i = W.boot(v); return !!(i && i.model); })()`,
        null,
        { timeout: 15_000 },
      )
      .then(() => true)
      .catch(() => false);
  if (await loaded()) return true;
  const thumb = page.locator(".w3d-gallery-thumb:visible").first();
  if ((await thumb.count()) > 0) {
    await thumb.click({ timeout: 8000 }).catch(() => undefined);
    return loaded();
  }
  return false;
}

async function checkSwatches(url: string): Promise<void> {
  const browser = await chromium.launch({ headless: true });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, userAgent: UA });
    await ctx.route("**/*", (route) => {
      const req = route.request();
      if (req.method() !== "GET" || /\/wp-admin\/|\/wp-login\.php/i.test(new URL(req.url()).pathname)) {
        return route.abort();
      }
      return route.continue();
    });
    const page = await ctx.newPage();
    await gotoPdp(page, url);
    const build = await page.locator('meta[name="x-ccpatio-hub-build"]').first().getAttribute("content").catch(() => null);
    writeLine(`INFO  rendered build=${build ?? "(missing)"}`);
    const size = (await page.evaluate(SELECT_SIZE_JS)) as string;
    writeLine(`INFO  size selected: ${size || "(no size select)"}`);
    if (!(await ensureViewerLoaded(page))) {
      record("3D viewer loaded on the PDP", false, "viewer did not finish loading");
      return;
    }
    const base = (await page.evaluate(FRAME_STATE_JS)) as FrameState;
    record(
      "Frame material readable before any pick",
      base.ok,
      base.ok ? `materials=${base.materials}, emissive=${(base.emissive ?? []).join("/")}, highlighted=${base.size}` : String(base.why),
    );
    if (!base.ok) return;

    const all = (await page.evaluate(SWATCH_LABELS_JS)) as Array<{ label: string; visible: boolean }>;
    const swatches = all.map((s, index) => ({ ...s, index })).filter((s) => s.visible);
    const labels = swatches.map((s) => s.label);
    writeLine(`INFO  discovered ${swatches.length} rendered frame swatches (${all.length} in the DOM): ${labels.join(", ")}`);
    record(`at least ${MIN_FRAME_SWATCHES} frame swatches rendered`, swatches.length >= MIN_FRAME_SWATCHES, `found ${swatches.length}`);
    const missing = CORE_FRAME_FINISHES.filter((core) => !labels.includes(core));
    record("core frame finishes present", missing.length === 0, missing.length ? `missing ${missing.join(", ")}` : CORE_FRAME_FINISHES.join(", "));

    const canvas = page.locator(".w3d-viewer--product-gallery canvas").first();
    const rows: Array<{ label: string; emissive: string; size: number; yellow: number; pass: boolean }> = [];
    for (const sw of swatches) {
      let emissive = "(unread)";
      let hl = -1;
      let yellow = -1;
      try {
        const target = page.locator(".w3d-target-frame .wapf-swatch").nth(sw.index);
        await target.scrollIntoViewIfNeeded({ timeout: 8000 });
        await target.click({ timeout: 8000 });
        await page.waitForTimeout(SETTLE_MS);
        const st = (await page.evaluate(FRAME_STATE_JS)) as FrameState;
        emissive = st.ok ? Array.from(new Set(st.emissive ?? [])).join("/") : String(st.why);
        hl = st.ok ? Number(st.size) : -1;
        await canvas.scrollIntoViewIfNeeded({ timeout: 8000 }).catch(() => undefined);
        yellow = await yellowPctFromPng(await canvas.screenshot({ type: "png", timeout: 8000 }).catch(() => null));
      } catch (e) {
        emissive = e instanceof Error ? e.message.split("\n")[0]! : String(e);
      }
      const pass = emissive === "#000000" && hl === 0 && yellow >= 0 && yellow < YELLOW_PCT_MAX;
      rows.push({ label: sw.label, emissive, size: hl, yellow, pass });
    }

    writeLine("");
    writeLine(`${"#".padEnd(3)}${"Swatch".padEnd(16)}${"Emissive".padEnd(12)}${"Highlighted".padEnd(13)}${"Yellow %".padEnd(10)}Result`);
    rows.forEach((r, i) => {
      writeLine(
        `${String(i + 1).padEnd(3)}${r.label.slice(0, 15).padEnd(16)}${r.emissive.slice(0, 11).padEnd(12)}${String(r.size).padEnd(13)}${(r.yellow < 0 ? "n/a" : r.yellow.toFixed(2)).padEnd(10)}${r.pass ? "PASS" : "FAIL"}`,
      );
    });
    writeLine("");
    const passed = rows.filter((r) => r.pass).length;
    record(
      `frame swatch highlight clear (emissive #000000, highlightedMaterials 0, yellow < ${YELLOW_PCT_MAX}%)`,
      rows.length > 0 && passed === rows.length,
      `${passed}/${rows.length} swatches PASS`,
    );
  } finally {
    await browser.close();
  }
}

async function main(): Promise<void> {
  const { bust, fingerprintsOnly } = parseArgs(process.argv.slice(2));
  await selfTestFetchGuard();
  writeLine(
    `plugin release gate (v1.8.24+) — ${new Date().toISOString()} — GET only${bust ? ` — bust=${bust}` : ""}${fingerprintsOnly ? " — fingerprints only" : ""}`,
  );
  const pdpUrl = storeUrl(PDP_PATH, bust);
  let html = "";
  try {
    const page = await getBytes(pdpUrl);
    html = page.bytes.toString("utf8");
    const build = buildOf(html);
    if (fingerprintsOnly) {
      writeLine(`INFO  plugin build on ${PDP_PATH}: ${build ?? "(missing)"} (HTTP ${page.status})`);
    } else {
      record(
        "plugin v1.8.24 active (x-ccpatio-hub-build meta)",
        Boolean(build) && build!.startsWith(EXPECTED_BUILD_PREFIX),
        `HTTP ${page.status}, build=${build ?? "(missing)"}`,
      );
    }
  } catch (e) {
    record("Bravada Sofa PDP reachable", false, e instanceof Error ? e.message : String(e));
  }
  await checkFingerprints(html);
  if (!fingerprintsOnly) await checkSwatches(pdpUrl);
  const failed = results.filter((r) => !r.pass).length;
  writeLine(`\n${results.length - failed}/${results.length} PASS${failed ? `, ${failed} FAIL` : ""}`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`verifier error: ${msg}\n`);
  process.exit(1);
});

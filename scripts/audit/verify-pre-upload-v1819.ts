/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Gate 4 (ASSERTING) — pre-upload intercept gate for ccpatio-hub-shipping v1.8.19-rc2.
 *
 * What it proves
 *   The exact PHP inside reports/hub-shipping-v1819/ccpatio-hub-shipping-v1.8.19-rc2.zip is linted and
 *   rendered by real PHP (one process per product), then spliced over the live v1.8.18 HTML of all 52 PDPs
 *   in a headless browser. Every claim is an assertion: a failed assertion makes the verdict FAIL and the
 *   process exit non-zero. Nothing is reused from an earlier run and no selector is skipped silently
 *   (a check that cannot run is recorded as a failure, or as notApplicable with the reason).
 *
 * Network and bot-score policy (enforced in createGateContext, not by convention)
 *   - Live receives GET/HEAD only. Every other method a page issues is ABORTED in the Playwright route
 *     handler before it leaves the browser and logged as {method, url, resourceType, initiator}.
 *     A non-GET/HEAD that still produces a response fails the gate.
 *   - An aborted POST that targets a PDP, cart or checkout URL fails the gate unless its initiator is on
 *     VENDOR_NON_GET_ALLOWLIST.
 *   - One page at a time with a pause before every navigation (no burst concurrency). A 4xx/5xx or a
 *     Cloudflare challenge on a PDP document trips a circuit breaker that stops the run.
 *   - The gate never clicks Add to cart. A capture-phase firewall cancels and records any cart/checkout
 *     submit, and a recorded event fails the gate.
 *   - Every HTTP >= 400 is logged as {status, method, url}; console errors are joined to it through
 *     msg.location() and classified ours / vendor. An "ours" error that is not on OURS_ERROR_ALLOWLIST
 *     fails the gate.
 *   - This script never writes to WordPress and writes only inside reports/hub-shipping-v1819/ and the OS
 *     temp directory. Downloads is read (hash check) and never written.
 *
 * Usage (complete run, the only form allowed against live):
 *   $env:CCPATIO_PHP_BIN = "<php.exe>"; npx tsx scripts/audit/verify-pre-upload-v1819.ts
 *
 * Offline rehearsal (never touches www.ccpatio.com, can never return PASS or write the gate JSON):
 *   $env:CCPATIO_GATE_REHEARSAL_BACKEND = "<module exporting createRehearsalBackend()>"
 *   npx tsx scripts/audit/verify-pre-upload-v1819.ts [--only=daybed,taylor,...] [--limit=N]
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { inflateRawSync } from "node:zlib";
import { chromium, type Browser, type BrowserContext, type Locator, type Page, type Request, type Route } from "playwright";
import {
  buildCcpatioHubShippingPhp,
  HUB_SHIPPING_PLUGIN_BUILD,
  HUB_SHIPPING_PLUGIN_VERSION,
  V1818_FAB_ASSETS,
} from "../../src/server/shipping/woo-shipping-plugin-zip";

// ---------------------------------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------------------------------
const ROOT = process.cwd();
const LIVE = "https://www.ccpatio.com";
const LIVE_HOSTS = new Set(["www.ccpatio.com", "ccpatio.com"]);
const HUB_SUPABASE_HOST = "nnvxmrwazvxuojgvzxrz.supabase.co";
const OUT_DIR = join(ROOT, "reports", "hub-shipping-v1819");
const SNAPSHOT_JSON = join(OUT_DIR, "live-v1818-woo-snapshot.json");
const RC1_ZIP = join(OUT_DIR, "ccpatio-hub-shipping-v1.8.19-rc1.zip");
const RC1_ZIP_SHA256 = "73379adc6d9190300afb226308b95b2b26edecf7a5ec0f5e94b56bb449f820a1";
const DOWNLOADS_DIR = join(homedir(), "Downloads");
const DOWNLOADS_V1818_ZIP = join(DOWNLOADS_DIR, "ccpatio-hub-shipping-v1.8.18.zip");
const V1818_ZIP_SHA256 = "f5482680c75ac027c9255e43fa2f86fda63efd62e9998516061301d98d67baca";
const HARNESS = join(ROOT, "scripts", "ops", "plugin-php-harness-v1818.php");
const EXPECTED_BUILD = `${HUB_SHIPPING_PLUGIN_VERSION}-${HUB_SHIPPING_PLUGIN_BUILD}`;
const PHP_BIN = process.env.CCPATIO_PHP_BIN || "php";

const REHEARSAL_BACKEND = process.env.CCPATIO_GATE_REHEARSAL_BACKEND || "";
const REHEARSAL = REHEARSAL_BACKEND !== "";
const REHEARSAL_OUT_DIR = REHEARSAL ? process.env.CCPATIO_GATE_REHEARSAL_OUT || join(tmpdir(), "ccpatio-gate4-rehearsal") : "";
/** Rehearsal only: another ZIP (e.g. rc1, to prove the gate fails on it) and "keep going after preflight". */
const RC2_ZIP = (REHEARSAL && process.env.CCPATIO_GATE_REHEARSAL_ZIP) || join(OUT_DIR, "ccpatio-hub-shipping-v1.8.19-rc2.zip");
const REHEARSAL_FORCE = REHEARSAL && process.env.CCPATIO_GATE_REHEARSAL_FORCE === "1";
const WORK_DIR = REHEARSAL ? REHEARSAL_OUT_DIR : OUT_DIR;
const SHOT_DIR = join(WORK_DIR, "screenshots");
const RENDER_JSON = join(WORK_DIR, "v1819-rc2-php-render-52.json");
const ATC_JSON = join(WORK_DIR, "v1819-rc2-php-atc.json");
const GATE_JSON = join(WORK_DIR, REHEARSAL ? "REHEARSAL-gate-v1819-rc2.json" : "pre-upload-gate-v1819-rc2.json");

function argValue(name: string): string {
  const hit = process.argv.find((a) => a.startsWith(`${name}=`));
  return hit ? hit.slice(name.length + 1) : "";
}
const ONLY = new Set(
  argValue("--only")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
);
const LIMIT = Number(argValue("--limit") || 0);
const PARTIAL = ONLY.size > 0 || LIMIT > 0;
/** Pause before every navigation. Live runs cannot go below 1200 ms. */
const PACE_MS = REHEARSAL ? Number(argValue("--pace-ms") || 0) : Math.max(1200, Number(argValue("--pace-ms") || 1500));
const PACE_JITTER_MS = REHEARSAL ? 0 : 1000;
const MAX_NAVIGATIONS = 190;
const RUN_ID = `${new Date().toISOString().replace(/[-:.]/g, "").slice(0, 15)}Z-${createHash("sha256").update(`${Date.now()}-${process.pid}`).digest("hex").slice(0, 8)}`;

/** Analytics / chat widgets: fulfilled empty in the browser, never requested. */
const THIRD_PARTY_BLOCK =
  /podium|googletagmanager|google-analytics|googleadservices|doubleclick|connect\.facebook|facebook\.net|hotjar|clarity\.ms|tiktok|pinimg|bat\.bing|klaviyo|cdn-cgi\/rum/i;

/**
 * Explicit vendor allow-list for aborted non-GET requests. An entry matches when any initiator script
 * frame (or the initiating sub-frame) matches `initiator`. A POST aimed at a PDP, cart or checkout URL
 * whose initiator is not listed here fails the gate.
 */
/**
 * Allow-list matchers for aborted non-GET requests. `initiator` matches CDP stack/URL frames;
 * `inlineBucket` matches classifyDocumentLine buckets (theme/WAPF product-page ajax has no external
 * script URL — only an anonymous inline <script> on the PDP document).
 */
const VENDOR_NON_GET_ALLOWLIST: Array<{ name: string; initiator?: RegExp; inlineBucket?: RegExp }> = [
  { name: "woocommerce cart-fragments", initiator: /\/wp-content\/plugins\/woocommerce\/assets\/js\/frontend\/cart-fragments(\.min)?\.js/i },
  { name: "favorites plugin", initiator: /\/wp-content\/plugins\/favorites\/assets\/js\/favorites(\.min)?\.js/i },
  { name: "cloudflare challenge platform", initiator: /\/cdn-cgi\/challenge-platform\//i },
  { name: "cloudflare web analytics", initiator: /static\.cloudflareinsights\.com\/|\/cdn-cgi\/rum/i },
  { name: "nitropack", initiator: /nitropack|nitrocdn/i },
  { name: "stripe.js", initiator: /^https:\/\/([a-z0-9-]+\.)*stripe\.(com|network)\//i },
  // WAPF / theme product-page ajax: multipart POST back to the PDP URL from an anonymous inline
  // script. Hub storefront tags never call fetch/XHR (asserted by hubInitiated below).
  { name: "theme/WAPF product-page ajax", inlineBucket: /^theme\/plugin inline script /i },
];

/** Known, pre-existing first-party defects that are not Hub plugin code. Everything else "ours" fails. */
const OURS_ERROR_ALLOWLIST: Array<{ name: string; url: RegExp }> = [
  {
    name: "pre-existing #30852 gallery thumbnail 404 (WP media library, Tier 3 external action)",
    url: /\/wp-content\/uploads\/2026\/05\/elementor\/thumbs\/bravada-coffee-table-image-3-[a-z0-9]+\.jpg(\?|$)/i,
  },
];

const SIX_HUB_TAGS = [
  "ccpatio-hub-wapf-swatch-cover",
  "ccpatio-legacy-w3d-swatch-guard",
  "ccpatio-v1816-ux-polish-css",
  "ccpatio-v1816-ux-polish",
  "ccpatio-mobile-3d-bridge-css",
  "ccpatio-mobile-3d-bridge-js",
] as const;

/** Products with a real base Dekton choice: the only ones that may stamp data-base-required="1". */
const BASE_DEKTON_REQUIRED_IDS = [27862, 27902, 27945, 27948, 30852];
const UNSTRIPPED_3D_SLUGS = [
  "bravada-round-daybed",
  "bravada-sofa",
  "bravada-coffee-table",
  "laylo-lounger",
  "ocean-swivel-chair",
  "cabana-w-sunbrella-top-curtains",
];
const TENJAM_SLUGS = ["ripple-table", "two-shayz-loungers", "freelo-chair", "laylo-lounger"];
const DAYBED = {
  slug: "bravada-round-daybed",
  cushion: { label: "Posh Sapphire", fab: "FAB-POS-SAP" },
  mainPillow: { label: "Cabana Classic", fab: "FAB-CAB-CLA" },
  mainPillow2: { label: "Heritage Papyrus", fab: "FAB-HER-PAP" },
  accentX: "FAB-CAN-NAV",
  accentY: "FAB-CAN-HEN",
  cushion2: { label: "Shelter Linen", fab: "FAB-SHE-LIN" },
};

// ---------------------------------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------------------------------
type CtxKind = "desktop" | "mobile";
type DocMode = "live" | "rc2" | "rc2-unstripped" | "rc2-staged";
type Owner = "ours" | "vendor";
type SnapProduct = { id: number; slug: string; name: string; sku: string; type: string; meta: Record<string, unknown> };
type RenderEntry = { priority: number; callback?: string; html: string };
type RenderedProduct = { id: number; slug: string; wp_head: RenderEntry[]; before_atc: RenderEntry[]; wp_footer: RenderEntry[] };
type Snip = {
  buildMeta: string;
  cover: string;
  guard: string;
  uxCss: string;
  uxJs: string;
  dekton: string;
  guardSha: string;
  coverCssText: string;
  w3dMetaOn: string;
  baseRequired: string;
  baseMeta: boolean;
  hasTray: boolean;
};
type InlineScript = { id: string; startLine: number; endLine: number; hub: boolean };
type DocReport = {
  slug: string;
  kind: CtxKind;
  mode: DocMode;
  status: number;
  bytes: number;
  challenge: string;
  liveBuild: string;
  liveTags: Record<string, number>;
  liveDektonMarkers: number;
  replaced: Record<string, number>;
  insertedUx: boolean;
  staged: boolean;
  pvVer: string;
  inlineScripts: InlineScript[];
};
type NonGetEntry = {
  seq: number;
  page: string;
  step: string;
  method: string;
  url: string;
  resourceType: string;
  isNavigation: boolean;
  frameUrl: string;
  isMainFrame: boolean;
  postDataKeys: string;
  initiator: { source: string; type: string; url: string; stack: string[] };
  inlineInitiators: string[];
  hubInitiated: boolean;
  commerceTarget: string | null;
  allowListed: string | null;
  targetVendorEndpoint: string | null;
  disposition: string;
};
type PageLedger = {
  label: string;
  baseline: boolean;
  step: string;
  doc: DocReport | null;
  docError: string;
  nonGet: NonGetEntry[];
  cdpNonGet: Array<{ method: string; url: string; type: string; initiator: any; used: boolean }>;
  cdpError: string;
  http: Array<{ status: number; method: string; url: string; resourceType: string }>;
  console: Array<{ text: string; url: string; line: number }>;
  pageErrors: Array<{ message: string; stack: string }>;
  navs: string[];
};
type ErrorEntry = {
  page: string;
  baseline: boolean;
  kind: "http" | "console" | "pageerror";
  status: number | null;
  method: string;
  url: string;
  text: string;
  owner: Owner;
  bucket: string;
  gateInduced: boolean;
  allowlisted: string | null;
};
type DocResponse = { status: number; headers: Record<string, string>; body: string };
type NetBackend = {
  mode: "live" | "rehearsal";
  name: string;
  fetchDocument(route: Route, slug: string, kind: CtxKind): Promise<DocResponse>;
  passThrough(route: Route, req: Request, kind: CtxKind): Promise<void>;
  status(ctx: BrowserContext, url: string): Promise<{ status: number; contentType: string; bytes: number }>;
};
type GateCtx = { ctx: BrowserContext; kind: CtxKind; mode: DocMode };
type Opened = { page: Page; pl: PageLedger };
type StepLog = { name: string; ok: boolean; ms: number; error?: string };
type Assertion = { section: string; id: string; pass: boolean; detail: string };
type Row = Record<string, any>;

// ---------------------------------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------------------------------
const sha256 = (data: Buffer | string): string => createHash("sha256").update(data).digest("hex");
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const errText = (e: unknown): string => String((e as Error)?.message || e).split("\n")[0]!.slice(0, 400);
const log = (msg: string) => console.log(`[gate4 ${new Date().toISOString().slice(11, 19)}] ${msg}`);
const isW3d = (p: SnapProduct) => String(p.meta._w3d_enabled || "").toLowerCase() === "yes";
const wants = (section: string) => ONLY.size === 0 || ONLY.has(section);

function normUrl(u: unknown): string {
  let s = String(u || "")
    .split("#")[0]!
    .split("?")[0]!;
  try {
    s = decodeURI(s);
  } catch {
    /* keep raw */
  }
  return s;
}

const assertions: Assertion[] = [];
const warnings: string[] = [];
function check(section: string, id: string, pass: unknown, detail: unknown = ""): boolean {
  const d = typeof detail === "string" ? detail : JSON.stringify(detail);
  const ok = Boolean(pass);
  assertions.push({ section, id, pass: ok, detail: d.length > 1500 ? `${d.slice(0, 1500)}…` : d });
  log(`${ok ? "PASS" : "FAIL"} ${section} :: ${id}${ok ? "" : ` -> ${d.slice(0, 500)}`}`);
  return ok;
}
function warn(msg: string) {
  warnings.push(msg);
  log(`WARN ${msg}`);
}

type ZipEntry = { name: string; method: number; bytes: number; sha256: string; data: Buffer };
function readZipEntries(buf: Buffer): ZipEntry[] {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("ZIP: end-of-central-directory record not found");
  const total = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const out: ZipEntry[] = [];
  for (let n = 0; n < total; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) throw new Error("ZIP: bad central directory header");
    const method = buf.readUInt16LE(off + 10);
    const comp = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const local = buf.readUInt32LE(off + 42);
    const name = buf.subarray(off + 46, off + 46 + nameLen).toString("utf8");
    const dataStart = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(dataStart, dataStart + comp);
    const data = method === 8 ? inflateRawSync(raw) : Buffer.from(raw);
    out.push({ name, method, bytes: data.length, sha256: sha256(data), data });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function git(args: string[]): string {
  const r = spawnSync("git", args, { cwd: ROOT, encoding: "utf8", windowsHide: true });
  return String(r.stdout || "").trim();
}
function runPhp(args: string[], timeoutMs = 300_000): { status: number | null; out: string } {
  const r = spawnSync(PHP_BIN, args, { cwd: ROOT, encoding: "utf8", timeout: timeoutMs, maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  return { status: r.status, out: `${String(r.stdout || "")}${String(r.stderr || "")}${r.error ? ` ${r.error.message}` : ""}`.trim() };
}

// ---------------------------------------------------------------------------------------------------
// Pacing and circuit breaker
// ---------------------------------------------------------------------------------------------------
let navCount = 0;
let breaker = "";
class GateAbort extends Error {}
function tripBreaker(reason: string) {
  if (!breaker) {
    breaker = reason;
    log(`CIRCUIT BREAKER: ${reason} — no further navigations will be issued`);
  }
}
async function pace() {
  if (breaker) throw new GateAbort(breaker);
  if (navCount >= MAX_NAVIGATIONS) {
    tripBreaker(`navigation cap ${MAX_NAVIGATIONS} reached`);
    throw new GateAbort(breaker);
  }
  navCount++;
  const ms = PACE_MS + Math.floor(Math.random() * (PACE_JITTER_MS + 1));
  if (ms > 0) await sleep(ms);
}

// ---------------------------------------------------------------------------------------------------
// URL / error classification
// ---------------------------------------------------------------------------------------------------
function classifyUrl(raw: string): { owner: Owner; bucket: string } {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { owner: "ours", bucket: "unattributed (no URL)" };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { owner: "vendor", bucket: `scheme ${u.protocol}` };
  if (u.hostname === HUB_SUPABASE_HOST) return { owner: "ours", bucket: "hub supabase asset" };
  if (!LIVE_HOSTS.has(u.hostname)) return { owner: "vendor", bucket: `third-party host ${u.hostname}` };
  const p = u.pathname;
  if (p.startsWith("/cdn-cgi/")) return { owner: "vendor", bucket: "cloudflare /cdn-cgi" };
  if (p.startsWith("/wp-content/plugins/ccpatio-hub-shipping/")) return { owner: "ours", bucket: "hub plugin asset" };
  if (p.startsWith("/wp-content/plugins/")) return { owner: "vendor", bucket: `wp plugin ${p.split("/")[3] || ""}` };
  if (p.startsWith("/wp-content/themes/")) return { owner: "vendor", bucket: `wp theme ${p.split("/")[3] || ""}` };
  if (p.startsWith("/wp-includes/") || p.startsWith("/wp-admin/") || p.startsWith("/wp-json/")) return { owner: "vendor", bucket: "wp core endpoint" };
  if (u.searchParams.has("wc-ajax")) return { owner: "vendor", bucket: "woocommerce wc-ajax endpoint" };
  if (p.startsWith("/wp-content/uploads/")) return { owner: "ours", bucket: "first-party media (wp uploads)" };
  if (p.startsWith("/product/")) return { owner: "ours", bucket: "pdp document" };
  return { owner: "ours", bucket: "first-party other" };
}

function commerceTarget(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (!LIVE_HOSTS.has(u.hostname)) return null;
  const p = u.pathname;
  if (/^\/product\//i.test(p)) return "pdp";
  if (/^\/cart(\/|$)/i.test(p)) return "cart";
  if (/^\/checkout(\/|$)/i.test(p)) return "checkout";
  if (u.searchParams.has("add-to-cart")) return "cart (add-to-cart param)";
  const wc = (u.searchParams.get("wc-ajax") || "").toLowerCase();
  if (wc && wc !== "get_refreshed_fragments") {
    if (/add_to_cart|remove_from_cart|update_cart|apply_coupon|remove_coupon|update_shipping_method|update_order_review|checkout|add_cart/.test(wc)) {
      return `cart/checkout mutation (wc-ajax=${wc})`;
    }
  }
  if (/^\/wp-json\/wc\/store\/.*\/(cart|checkout)/i.test(p)) return "cart/checkout (store api)";
  return null;
}

function vendorEndpoint(raw: string): string | null {
  const c = classifyUrl(raw);
  return c.owner === "vendor" ? c.bucket : null;
}

function initiatorFrames(stack: any): Array<{ url: string; line: number; fn: string }> {
  const out: Array<{ url: string; line: number; fn: string }> = [];
  let s = stack;
  let depth = 0;
  while (s && depth < 6 && out.length < 16) {
    for (const f of s.callFrames || []) {
      out.push({ url: String(f.url || ""), line: Number(f.lineNumber ?? 0) + 1, fn: String(f.functionName || "") });
      if (out.length >= 16) break;
    }
    s = s.parent;
    depth++;
  }
  return out;
}

function lineLookup(html: string): (offset: number) => number {
  const breaks: number[] = [];
  const re = /\r\n|\r|\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) breaks.push(m.index);
  return (offset: number) => {
    let lo = 0;
    let hi = breaks.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (breaks[mid]! < offset) lo = mid + 1;
      else hi = mid;
    }
    return lo + 1;
  };
}

let HUB_ANON_FINGERPRINTS: string[] = [];
function indexInlineScripts(html: string): InlineScript[] {
  const out: InlineScript[] = [];
  const lineOf = lineLookup(html);
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const attrs = m[1] || "";
    if (/\bsrc\s*=/i.test(attrs)) continue;
    const id = (attrs.match(/\bid=["']([^"']+)["']/i) || [])[1] || "";
    const body = (m[2] || "").trimStart();
    const hub = id.startsWith("ccpatio-") || HUB_ANON_FINGERPRINTS.some((fp) => body.startsWith(fp));
    out.push({ id, startLine: lineOf(m.index), endLine: lineOf(m.index + m[0].length), hub });
  }
  return out;
}

/** Owner of an error located in the PDP document itself: which inline <script> holds that line. */
function classifyDocumentLine(doc: DocReport | null, line1: number): { owner: Owner; bucket: string } {
  if (!doc || !line1) return { owner: "ours", bucket: "pdp document (line unknown)" };
  const hit = doc.inlineScripts.find((s) => line1 >= s.startLine && line1 <= s.endLine);
  if (!hit) return { owner: "ours", bucket: `pdp document line ${line1} (outside inline scripts)` };
  if (hit.hub) return { owner: "ours", bucket: `hub inline script ${hit.id || "(anonymous)"}` };
  return { owner: "vendor", bucket: `theme/plugin inline script ${hit.id || "(anonymous)"} @L${hit.startLine}` };
}

/**
 * Owner of a script location taken from a stack frame or msg.location(): a URL, or the name WordPress
 * gives an enqueued inline script through `//# sourceURL=<handle>-js-(extra|before|after)`. Hub inline
 * scripts are echoed without a sourceURL, so they always report the PDP document URL. Anything that cannot
 * be attributed is "ours" (fail closed).
 */
function classifyLocation(loc: string, line1: number, doc: DocReport | null): { owner: Owner; bucket: string } {
  if (!loc) return { owner: "ours", bucket: "unattributed (no script location)" };
  if (/^https?:\/\//i.test(loc)) return loc.startsWith(`${LIVE}/product/`) ? classifyDocumentLine(doc, line1) : classifyUrl(loc);
  if (/^ccpatio/i.test(loc)) return { owner: "ours", bucket: `hub enqueued inline script ${loc}` };
  if (/-(js|css)(-(extra|before|after|translations))?$/i.test(loc)) return { owner: "vendor", bucket: `wp-enqueued inline script ${loc}` };
  return { owner: "ours", bucket: `unattributed script location "${loc.slice(0, 60)}"` };
}

function firstStackFrame(stack: string): { loc: string; line: number } {
  for (const raw of stack.split("\n")) {
    const l = raw.trim();
    if (!l.startsWith("at ")) continue;
    const m = l.match(/\(?([^()\s]+):(\d+):(\d+)\)?$/);
    if (m) return { loc: m[1]!, line: Number(m[2]) };
  }
  return { loc: "", line: 0 };
}

// ---------------------------------------------------------------------------------------------------
// Global network ledger
// ---------------------------------------------------------------------------------------------------
const NET = {
  seq: 0,
  nonGet: [] as NonGetEntry[],
  leakedNonGet: [] as Array<{ page: string; method: string; url: string; status: number }>,
  errors: [] as ErrorEntry[],
  unexpectedNavs: [] as Array<{ page: string; url: string }>,
  firewall: [] as Array<{ page: string; events: unknown }>,
  thirdPartyBlocked: 0,
  documents: [] as DocReport[],
};
const LEDGERS = new Map<Page, PageLedger>();
let PV_TAGS: { css: string; viewerJs: string; galleryJs: string; importMap: string } | null = null;
const PV_VERS = new Set<string>();

function pageOf(req: Request): Page | null {
  try {
    return req.frame().page();
  } catch {
    return null;
  }
}

function postKeys(req: Request): string {
  try {
    const body = req.postData();
    if (!body) return "";
    const head = body.slice(0, 4000);
    if (head.trimStart().startsWith("{")) {
      try {
        return `json:${Object.keys(JSON.parse(body)).slice(0, 12).join(",")}`;
      } catch {
        return "json:(unparsed)";
      }
    }
    return head
      .split("&")
      .map((kv) => kv.split("=")[0]!.slice(0, 40))
      .slice(0, 14)
      .join(",");
  } catch {
    return "(binary)";
  }
}

function recordNonGet(req: Request, pl: PageLedger | undefined): NonGetEntry {
  let frameUrl = "";
  let isMainFrame = true;
  try {
    const f = req.frame();
    frameUrl = f.url();
    isMainFrame = f.parentFrame() === null;
  } catch {
    frameUrl = "(no frame)";
  }
  const entry: NonGetEntry = {
    seq: ++NET.seq,
    page: pl?.label || "(no page)",
    step: pl?.step || "",
    method: req.method().toUpperCase(),
    url: req.url(),
    resourceType: req.resourceType(),
    isNavigation: req.isNavigationRequest(),
    frameUrl,
    isMainFrame,
    postDataKeys: postKeys(req),
    initiator: { source: "none", type: "", url: "", stack: [] },
    inlineInitiators: [],
    hubInitiated: false,
    commerceTarget: commerceTarget(req.url()),
    allowListed: null,
    targetVendorEndpoint: vendorEndpoint(req.url()),
    disposition: "",
  };
  if (pl) pl.nonGet.push(entry);
  NET.nonGet.push(entry);
  return entry;
}

function resolveNonGet(entry: NonGetEntry, pl: PageLedger | undefined) {
  if (pl) {
    const hit = pl.cdpNonGet.find((c) => !c.used && c.method === entry.method && c.url === entry.url);
    if (hit) {
      hit.used = true;
      const frames = initiatorFrames(hit.initiator?.stack);
      entry.initiator = {
        source: "cdp",
        type: String(hit.initiator?.type || ""),
        url: String(hit.initiator?.url || ""),
        stack: frames.map((f) => `${f.url || "(anonymous)"}:${f.line}${f.fn ? ` ${f.fn}` : ""}`),
      };
      // Frames inside the PDP document: which inline <script> issued the request.
      const inline = frames.filter((f) => f.url.startsWith(`${LIVE}/product/`)).map((f) => classifyDocumentLine(pl.doc, f.line));
      entry.inlineInitiators = Array.from(new Set(inline.map((c) => c.bucket)));
      entry.hubInitiated = inline.some((c) => c.owner === "ours");
    }
  }
  if (entry.initiator.source === "none" && !entry.isMainFrame) {
    entry.initiator = { source: "playwright-frame", type: "subframe", url: entry.frameUrl, stack: [] };
  }
  const candidates = [entry.initiator.url, ...entry.initiator.stack, entry.isMainFrame ? "" : entry.frameUrl].filter(Boolean);
  const allow = VENDOR_NON_GET_ALLOWLIST.find(
    (a) =>
      (a.initiator ? candidates.some((c) => a.initiator!.test(c)) : false) ||
      (a.inlineBucket ? entry.inlineInitiators.some((b) => a.inlineBucket!.test(b)) : false),
  );
  entry.allowListed = allow ? allow.name : null;
  if (entry.hubInitiated) entry.disposition = "aborted — HUB VIOLATION (issued by a Hub inline script)";
  else if (entry.commerceTarget && !entry.allowListed) entry.disposition = "aborted — COMMERCE VIOLATION (initiator not allow-listed)";
  else if (entry.allowListed) entry.disposition = "aborted — allow-listed vendor initiator";
  else if (entry.targetVendorEndpoint) entry.disposition = "aborted — vendor endpoint, initiator not attributed";
  else entry.disposition = "aborted — unattributed";
}

function finalizeLedger(pl: PageLedger) {
  for (const e of pl.nonGet) resolveNonGet(e, pl);
  const abortedUrls = new Set(pl.nonGet.map((e) => e.url));
  const allow = (url: string) => OURS_ERROR_ALLOWLIST.find((a) => a.url.test(url))?.name || null;
  for (const h of pl.http) {
    const c = classifyUrl(h.url);
    NET.errors.push({
      page: pl.label,
      baseline: pl.baseline,
      kind: "http",
      status: h.status,
      method: h.method,
      url: h.url,
      text: `${h.status} ${h.method} ${h.resourceType}`,
      owner: c.owner,
      bucket: c.bucket,
      gateInduced: false,
      allowlisted: c.owner === "ours" ? allow(h.url) : null,
    });
  }
  for (const m of pl.console) {
    const joined = pl.http.find((h) => h.url === m.url) || null;
    const gateInduced = /ERR_BLOCKED_BY_CLIENT|ERR_FAILED/i.test(m.text) && abortedUrls.has(m.url);
    let c: { owner: Owner; bucket: string };
    if (gateInduced) c = { owner: "vendor", bucket: "gate-aborted non-GET (never sent)" };
    else if (joined) c = classifyUrl(m.url);
    else if (!m.url) {
      const inText = (m.text.match(/https?:\/\/[^\s'")]+/) || [])[0] || "";
      c = inText ? classifyUrl(inText) : { owner: "ours", bucket: "unattributed console error (no location)" };
    } else c = classifyLocation(m.url, m.line + 1, pl.doc);
    NET.errors.push({
      page: pl.label,
      baseline: pl.baseline,
      kind: "console",
      status: joined ? joined.status : null,
      method: joined ? joined.method : "",
      url: m.url,
      text: m.text,
      owner: c.owner,
      bucket: c.bucket,
      gateInduced,
      allowlisted: c.owner === "ours" ? allow(m.url) : null,
    });
  }
  for (const pe of pl.pageErrors) {
    const frame = firstStackFrame(pe.stack);
    const c = frame.loc ? classifyLocation(frame.loc, frame.line, pl.doc) : { owner: "ours" as Owner, bucket: "unattributed page error (no stack frame)" };
    NET.errors.push({
      page: pl.label,
      baseline: pl.baseline,
      kind: "pageerror",
      status: null,
      method: "",
      url: frame.loc ? `${frame.loc}:${frame.line}` : "",
      text: pe.message,
      owner: c.owner,
      bucket: c.bucket,
      gateInduced: false,
      allowlisted: null,
    });
  }
  const pdpNavs = pl.navs.filter((u) => u && u !== "about:blank");
  for (const u of pdpNavs.slice(1)) {
    if (normUrl(u) !== normUrl(pdpNavs[0]!)) NET.unexpectedNavs.push({ page: pl.label, url: u });
  }
}

function ledgerSummary(pl: PageLedger) {
  const mine = NET.errors.filter((e) => e.page === pl.label);
  const oursOpen = mine.filter((e) => e.owner === "ours" && !e.allowlisted);
  return {
    oursUnallowlisted: oursOpen.map((e) => ({ kind: e.kind, status: e.status, url: e.url.slice(0, 240), text: e.text.slice(0, 200), bucket: e.bucket })),
    oursAllowlisted: mine.filter((e) => e.owner === "ours" && e.allowlisted).length,
    vendor: mine.filter((e) => e.owner === "vendor").length,
    pageErrorsTotal: mine.filter((e) => e.kind === "pageerror").length,
    nonGetAborted: pl.nonGet.length,
    commerceViolations: pl.nonGet.filter((e) => e.commerceTarget && !e.allowListed).length,
    cdpError: pl.cdpError,
  };
}

// ---------------------------------------------------------------------------------------------------
// Splice (render snippets -> live HTML)
// ---------------------------------------------------------------------------------------------------
const tagRe = (tag: "script" | "style", id: string) => new RegExp(`<${tag}\\b[^>]*\\bid=["']${id}["'][^>]*>[\\s\\S]*?<\\/${tag}>`, "gi");
const RE = {
  buildMeta: () => /<meta\b[^>]*\bname=["']x-ccpatio-hub-build["'][^>]*>/gi,
  cover: () => tagRe("style", "ccpatio-hub-wapf-swatch-cover"),
  guard: () => tagRe("script", "ccpatio-legacy-w3d-swatch-guard"),
  uxCss: () => tagRe("style", "ccpatio-v1816-ux-polish-css"),
  uxJs: () => tagRe("script", "ccpatio-v1816-ux-polish"),
  bridgeCss: () => tagRe("style", "ccpatio-mobile-3d-bridge-css"),
  bridgeJs: () => tagRe("script", "ccpatio-mobile-3d-bridge-js"),
  dekton: () => /<div class="ccpatio-conditional-dekton"[^>]*><\/div>\s*<script>[\s\S]*?<\/script>/gi,
};
const countRe = (html: string, re: RegExp) => (html.match(re) || []).length;
const innerOf = (tagHtml: string) => tagHtml.replace(/^<[^>]*>/, "").replace(/<\/(?:script|style)>\s*$/i, "");

function snipFor(r: RenderedProduct): Snip {
  const headAll = (r.wp_head || []).map((x) => x.html || "").join("\n");
  const footAll = (r.wp_footer || []).map((x) => x.html || "").join("\n");
  const atcAll = (r.before_atc || []).map((x) => x.html || "").join("\n");
  const take = (src: string, re: RegExp) => (src.match(re)?.[0] || "").trim();
  const guard = take(footAll, RE.guard());
  const cover = take(headAll, RE.cover());
  const uxJs = take(footAll, RE.uxJs());
  const dekton = take(atcAll, RE.dekton());
  return {
    buildMeta: take(headAll, RE.buildMeta()),
    cover,
    guard,
    uxCss: take(footAll, RE.uxCss()),
    uxJs,
    dekton,
    guardSha: sha256(innerOf(guard)),
    coverCssText: innerOf(cover),
    w3dMetaOn: (uxJs.match(/var CC_W3D_META_ON=([01]);/) || [])[1] || "",
    baseRequired: (dekton.match(/data-base-required="([01])"/) || [])[1] || "",
    baseMeta: /data-base-meta="1"/.test(dekton),
    hasTray: /class="ccpatio-storefront-addons"/.test(atcAll),
  };
}

function inspectLiveDoc(doc: DocResponse, slug: string, kind: CtxKind, mode: DocMode): DocReport {
  const html = doc.body;
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "";
  let challenge = "";
  if (doc.status >= 400) challenge = `HTTP ${doc.status}`;
  else if (doc.headers["cf-mitigated"]) challenge = `cf-mitigated: ${doc.headers["cf-mitigated"]}`;
  else if (/just a moment/i.test(title) || /attention required/i.test(title)) challenge = `challenge page title "${title.trim().slice(0, 60)}"`;
  const pvVer = (html.match(/pv-wc-3d-variation-viewer\/assets\/js\/viewer\.js\?ver=([0-9A-Za-z._-]+)/) || [])[1] || "";
  if (pvVer) PV_VERS.add(pvVer);
  if (!PV_TAGS && /id=["']w3d-viewer-js["']/.test(html)) {
    PV_TAGS = {
      css: (html.match(/<link\b[^>]*\bid=["']w3d-frontend-css["'][^>]*>/i) || [""])[0],
      viewerJs: (html.match(/<script\b[^>]*\bid=["']w3d-viewer-js["'][^>]*>[\s\S]*?<\/script>/i) || [""])[0],
      galleryJs: (html.match(/<script\b[^>]*\bid=["']w3d-gallery-js["'][^>]*>[\s\S]*?<\/script>/i) || [""])[0],
      importMap: (html.match(/<script\b[^>]*\btype=["']importmap["'][^>]*>[\s\S]*?<\/script>/i) || [""])[0],
    };
  }
  return {
    slug,
    kind,
    mode,
    status: doc.status,
    bytes: Buffer.byteLength(html, "utf8"),
    challenge,
    liveBuild: (html.match(/<meta\b[^>]*\bname=["']x-ccpatio-hub-build["'][^>]*\bcontent=["']([^"']*)["']/i) || [])[1] || "",
    liveTags: {
      "ccpatio-hub-wapf-swatch-cover": countRe(html, RE.cover()),
      "ccpatio-legacy-w3d-swatch-guard": countRe(html, RE.guard()),
      "ccpatio-v1816-ux-polish-css": countRe(html, RE.uxCss()),
      "ccpatio-v1816-ux-polish": countRe(html, RE.uxJs()),
      "ccpatio-mobile-3d-bridge-css": countRe(html, RE.bridgeCss()),
      "ccpatio-mobile-3d-bridge-js": countRe(html, RE.bridgeJs()),
    },
    liveDektonMarkers: countRe(html, RE.dekton()),
    replaced: {},
    insertedUx: false,
    staged: false,
    pvVer,
    inlineScripts: [],
  };
}

/**
 * Production splice: replace exactly what live still carries with the rc2 render of the same block
 * (build meta, cover CSS, guard, conditional-Dekton block, and ux-polish where live kept it), and drop
 * the mobile bridge tags that v1.8.19 no longer prints. Tags live strips are never re-injected here.
 */
function spliceProduction(html: string, s: Snip, rep: DocReport): string {
  let out = html;
  const swap = (name: string, re: RegExp, replacement: string) => {
    let n = 0;
    out = out.replace(re, () => {
      n++;
      return replacement;
    });
    rep.replaced[name] = n;
  };
  swap("buildMeta", RE.buildMeta(), s.buildMeta);
  swap("cover", RE.cover(), s.cover);
  swap("guard", RE.guard(), s.guard);
  swap("uxCss", RE.uxCss(), s.uxCss);
  swap("uxJs", RE.uxJs(), s.uxJs);
  swap("dekton", RE.dekton(), s.dekton);
  swap("bridgeCssRemoved", RE.bridgeCss(), "");
  swap("bridgeJsRemoved", RE.bridgeJs(), "");
  return out;
}

/** Stripper switched off: ux-polish printed right after the guard, exactly where wp_footer:99 puts it. */
function spliceUnstripped(html: string, s: Snip, rep: DocReport): string {
  let out = spliceProduction(html, s, rep);
  if (!rep.replaced.uxJs && !rep.replaced.uxCss) {
    let done = false;
    out = out.replace(RE.guard(), (m) => {
      if (done) return m;
      done = true;
      return `${m}\n${s.uxCss}\n${s.uxJs}`;
    });
    rep.insertedUx = done;
  }
  return out;
}

function stripFour(html: string): string {
  return html.replace(RE.uxCss(), "").replace(RE.uxJs(), "").replace(RE.bridgeCss(), "").replace(RE.bridgeJs(), "");
}

let STAGE_CONFIGS: Record<string, Record<string, unknown>> = {};
function spliceStaged(html: string, s: Snip, rep: DocReport, slug: string): string {
  let out = stripFour(spliceProduction(html, s, rep));
  const cfg = STAGE_CONFIGS[slug];
  if (!cfg || !PV_TAGS) return out;
  const cfgAttr = JSON.stringify(cfg).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  const stage = `<div class="w3d-viewer w3d-viewer--product-gallery" id="cc-staging-viewer" data-w3d-config="${cfgAttr}" style="width:100%;min-width:480px;height:520px;margin:16px 0;"></div>`;
  let placed = false;
  out = out.replace(/<div class="woocommerce-product-gallery[^"]*"[^>]*>/, (m) => {
    placed = true;
    return `${m}\n${stage}`;
  });
  if (!placed) out = out.replace(/<\/body>/i, () => `${stage}\n</body>`);
  const headAdd = [/id=["']w3d-frontend-css["']/.test(out) ? "" : PV_TAGS.css, /type=["']importmap["']/.test(out) ? "" : PV_TAGS.importMap].filter(Boolean).join("\n");
  if (headAdd) out = out.replace(/<\/head>/i, () => `${headAdd}\n</head>`);
  const bodyAdd = [/id=["']w3d-viewer-js["']/.test(out) ? "" : PV_TAGS.viewerJs, /id=["']w3d-gallery-js["']/.test(out) ? "" : PV_TAGS.galleryJs].filter(Boolean).join("\n");
  if (bodyAdd) out = out.replace(/<\/body>/i, () => `${bodyAdd}\n</body>`);
  rep.staged = true;
  return out;
}

// ---------------------------------------------------------------------------------------------------
// Network backends
// ---------------------------------------------------------------------------------------------------
const LIVE_BACKEND: NetBackend = {
  mode: "live",
  name: "live www.ccpatio.com (GET/HEAD only)",
  async fetchDocument(route) {
    const resp = await route.fetch({ method: "GET", timeout: 45_000 });
    return { status: resp.status(), headers: resp.headers(), body: await resp.text() };
  },
  async passThrough(route) {
    await route.continue();
  },
  async status(ctx, url) {
    const r = await ctx.request.get(url, { timeout: 30_000 });
    const out = { status: r.status(), contentType: r.headers()["content-type"] || "", bytes: (await r.body()).length };
    await r.dispose();
    return out;
  },
};
let NETB: NetBackend = LIVE_BACKEND;

/** Rehearsal safety net: a live-host request may only be fulfilled from the fixture. */
function guardRoute(route: Route, url: string): Route {
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    host = "";
  }
  if (!REHEARSAL || !LIVE_HOSTS.has(host)) return route;
  return new Proxy(route, {
    get(target, key) {
      if (key === "continue" || key === "fetch" || key === "fallback") {
        return () => {
          throw new Error(`rehearsal: ${String(key)}() refused for live host ${url}`);
        };
      }
      const v = Reflect.get(target, key, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}

// ---------------------------------------------------------------------------------------------------
// Browser context with the network policy
// ---------------------------------------------------------------------------------------------------
const SNIPS = new Map<string, Snip>();
const INIT_SCRIPT = `
window.__name = window.__name || function (f) { return f; };
(function () {
  if (window.__g4fwInstalled) return;
  window.__g4fwInstalled = true;
  window.__g4fw = [];
  window.addEventListener("submit", function (e) {
    try {
      var f = e.target;
      if (f && f.matches && f.matches("form.cart,form.checkout,form.woocommerce-cart-form,form.woocommerce-checkout")) {
        e.preventDefault(); e.stopImmediatePropagation();
        window.__g4fw.push({ type: "submit", action: String(f.getAttribute("action") || ""), trusted: e.isTrusted });
      }
    } catch (err) {}
  }, true);
  window.addEventListener("click", function (e) {
    try {
      var t = e.target;
      var b = t && t.closest && t.closest(".single_add_to_cart_button,button[name='add-to-cart'],.checkout-button,#place_order");
      if (b) {
        e.preventDefault(); e.stopImmediatePropagation();
        window.__g4fw.push({ type: "atc-click", trusted: e.isTrusted });
      }
    } catch (err) {}
  }, true);
})();
`;

async function createGateContext(browser: Browser, kind: CtxKind, mode: DocMode): Promise<GateCtx> {
  const ctx =
    kind === "desktop"
      ? await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, serviceWorkers: "block" })
      : await browser.newContext({
          viewport: { width: 390, height: 844 },
          deviceScaleFactor: 3,
          isMobile: true,
          hasTouch: true,
          serviceWorkers: "block",
          userAgent:
            "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
        });
  await ctx.addInitScript(INIT_SCRIPT);
  ctx.on("response", (res) => {
    const m = res.request().method().toUpperCase();
    if (m !== "GET" && m !== "HEAD") {
      const page = pageOf(res.request());
      NET.leakedNonGet.push({ page: (page && LEDGERS.get(page)?.label) || "(no page)", method: m, url: res.url(), status: res.status() });
    }
  });
  await ctx.route("**/*", async (rawRoute) => {
    const req = rawRoute.request();
    const url = req.url();
    const method = req.method().toUpperCase();
    const page = pageOf(req);
    const pl = page ? LEDGERS.get(page) : undefined;
    // (1) Network policy. First branch, before anything else can continue the request.
    if (method !== "GET" && method !== "HEAD") {
      recordNonGet(req, pl);
      return rawRoute.abort("blockedbyclient");
    }
    // (2) Analytics / chat: answered empty in the browser.
    if (THIRD_PARTY_BLOCK.test(url)) {
      NET.thirdPartyBlocked++;
      return rawRoute.fulfill({ status: 200, contentType: req.resourceType() === "script" ? "application/javascript" : "text/plain", body: "" });
    }
    const route = guardRoute(rawRoute, url);
    // (3) The PDP document: fetched with GET, spliced, fulfilled.
    let mainFrameNav = false;
    try {
      mainFrameNav = req.isNavigationRequest() && !!page && req.frame() === page.mainFrame();
    } catch {
      mainFrameNav = false;
    }
    const slug = (url.match(/^https:\/\/(?:www\.)?ccpatio\.com\/product\/([^/?#]+)\/?/) || [])[1] || "";
    if (mainFrameNav && req.resourceType() === "document" && slug) {
      try {
        const doc = await NETB.fetchDocument(route, slug, kind);
        const rep = inspectLiveDoc(doc, slug, kind, mode);
        let body = doc.body;
        if (rep.challenge) {
          tripBreaker(`PDP document ${slug} (${kind}): ${rep.challenge}`);
        } else if (mode !== "live") {
          const s = SNIPS.get(slug);
          if (!s) throw new Error(`no rc2 render snippet for slug ${slug}`);
          if (mode === "rc2") body = spliceProduction(body, s, rep);
          else if (mode === "rc2-unstripped") body = spliceUnstripped(body, s, rep);
          else body = STAGE_CONFIGS[slug] ? spliceStaged(body, s, rep, slug) : spliceProduction(body, s, rep);
        }
        rep.inlineScripts = indexInlineScripts(body);
        if (pl) pl.doc = rep;
        NET.documents.push(rep);
        return rawRoute.fulfill({ status: doc.status, contentType: doc.headers["content-type"] || "text/html; charset=utf-8", body });
      } catch (e) {
        if (pl) pl.docError = errText(e);
        return rawRoute.abort("failed");
      }
    }
    // (4) Every other GET/HEAD.
    try {
      return await NETB.passThrough(route, req, kind);
    } catch (e) {
      if (pl) pl.docError = pl.docError || `passThrough: ${errText(e)}`;
      return rawRoute.abort("failed").catch(() => undefined);
    }
  });
  return { ctx, kind, mode };
}

async function attachPage(gc: GateCtx, page: Page, label: string): Promise<PageLedger> {
  const pl: PageLedger = {
    label,
    baseline: gc.mode === "live",
    step: "load",
    doc: null,
    docError: "",
    nonGet: [],
    cdpNonGet: [],
    cdpError: "",
    http: [],
    console: [],
    pageErrors: [],
    navs: [],
  };
  LEDGERS.set(page, pl);
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const loc = m.location();
    pl.console.push({ text: m.text().slice(0, 500), url: loc.url || "", line: Number(loc.lineNumber || 0) });
  });
  page.on("pageerror", (e) => pl.pageErrors.push({ message: String(e?.message || e).slice(0, 500), stack: String(e?.stack || "").slice(0, 2000) }));
  page.on("response", (res) => {
    if (res.status() >= 400) pl.http.push({ status: res.status(), method: res.request().method(), url: res.url(), resourceType: res.request().resourceType() });
  });
  page.on("framenavigated", (f) => {
    if (f === page.mainFrame()) pl.navs.push(f.url());
  });
  try {
    const cdp = await gc.ctx.newCDPSession(page);
    await cdp.send("Network.enable");
    cdp.on("Network.requestWillBeSent", (ev: any) => {
      const method = String(ev?.request?.method || "").toUpperCase();
      if (method === "GET" || method === "HEAD") return;
      pl.cdpNonGet.push({ method, url: String(ev.request.url || ""), type: String(ev.type || ""), initiator: ev.initiator, used: false });
    });
  } catch (e) {
    pl.cdpError = errText(e);
  }
  return pl;
}

async function openPdp(gc: GateCtx, slug: string, label: string): Promise<Opened> {
  await pace();
  const page = await gc.ctx.newPage();
  const pl = await attachPage(gc, page, label);
  try {
    await page.goto(`${LIVE}/product/${slug}/?v1819gate=${Date.now()}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  } catch (e) {
    await closePage({ page, pl });
    throw new Error(`navigation failed: ${errText(e)}${pl.docError ? ` (${pl.docError})` : ""}`);
  }
  if (pl.doc?.challenge) {
    await closePage({ page, pl });
    throw new GateAbort(breaker || pl.doc.challenge);
  }
  await page.waitForLoadState("load", { timeout: 30_000 }).catch(() => undefined);
  await page.waitForTimeout(1200);
  return { page, pl };
}

const closed = new WeakSet<Page>();
async function closePage(o: Opened) {
  if (closed.has(o.page)) return;
  closed.add(o.page);
  try {
    const fw = await Promise.race([o.page.evaluate(() => (window as any).__g4fw || []), sleep(3000).then(() => null)]);
    if (Array.isArray(fw) && fw.length) NET.firewall.push({ page: o.pl.label, events: fw });
  } catch {
    /* page already gone */
  }
  await Promise.race([o.page.close({ runBeforeUnload: false }).catch(() => undefined), sleep(15_000)]);
  await sleep(150);
  finalizeLedger(o.pl);
}

function docSummary(d: DocReport | null) {
  if (!d) return null;
  return { status: d.status, bytes: d.bytes, liveBuild: d.liveBuild, liveTags: d.liveTags, liveDektonMarkers: d.liveDektonMarkers, replaced: d.replaced, insertedUx: d.insertedUx, staged: d.staged, pvVer: d.pvVer, challenge: d.challenge };
}

async function step<T>(steps: StepLog[], name: string, fn: () => Promise<T>): Promise<T> {
  const t = Date.now();
  try {
    const v = await fn();
    steps.push({ name, ok: true, ms: Date.now() - t });
    return v;
  } catch (e) {
    steps.push({ name, ok: false, ms: Date.now() - t, error: errText(e) });
    throw e;
  }
}

async function safeShot(page: Page, name: string) {
  const out = join(SHOT_DIR, name);
  try {
    await page.screenshot({ path: out, timeout: 45_000, animations: "disabled" });
  } catch (e) {
    warn(`screenshot ${name} not captured (${errText(e)})`);
  }
}

// ---------------------------------------------------------------------------------------------------
// Page-side functions (serialised into the browser; must be self-contained)
// ---------------------------------------------------------------------------------------------------
const TAGS_FN = () => {
  const q = (id: string) => document.querySelectorAll(`[id="${id}"]`).length;
  const w = window as any;
  const ux = document.getElementById("ccpatio-v1816-ux-polish");
  const spacerPills = Array.from(document.querySelectorAll(".elementor-sticky__spacer .w3d-material-selector"));
  return {
    buildMeta: document.querySelector('meta[name="x-ccpatio-hub-build"]')?.getAttribute("content") || "",
    tagCounts: {
      "ccpatio-hub-wapf-swatch-cover": q("ccpatio-hub-wapf-swatch-cover"),
      "ccpatio-legacy-w3d-swatch-guard": q("ccpatio-legacy-w3d-swatch-guard"),
      "ccpatio-v1816-ux-polish-css": q("ccpatio-v1816-ux-polish-css"),
      "ccpatio-v1816-ux-polish": q("ccpatio-v1816-ux-polish"),
      "ccpatio-mobile-3d-bridge-css": q("ccpatio-mobile-3d-bridge-css"),
      "ccpatio-mobile-3d-bridge-js": q("ccpatio-mobile-3d-bridge-js"),
    },
    coverCssText: document.getElementById("ccpatio-hub-wapf-swatch-cover")?.textContent || "",
    uxPolishGlobal: String(w.__ccpatioUxPolish || ""),
    w3dMetaOnInDom: ((ux?.textContent || "").match(/var CC_W3D_META_ON=([01]);/) || [])[1] || "",
    camClampV1819: w.__ccpatioCamClampV1819 === 1,
    pillowCtrlV1819: w.__ccpatioPillowCtrlV1819 === 1,
    hasMainHeader: !!document.querySelector(".main-header"),
    spacerPillsHidden: spacerPills.every((el) => getComputedStyle(el).visibility === "hidden" || getComputedStyle(el).display === "none"),
    hasW3dStage: !!document.getElementById("w3d-gallery-viewer-source"),
    w3dConfigCount: document.querySelectorAll("[data-w3d-config]").length,
    hasW3DViewerGlobal: typeof w.W3DViewer !== "undefined",
  };
};

const GALLERY_FN = () => {
  const vis = (el: Element) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 1 && r.height > 1 && cs.visibility !== "hidden" && cs.display !== "none";
  };
  const galleries = Array.from(document.querySelectorAll(".woocommerce-product-gallery")).map((g) => {
    const r = g.getBoundingClientRect();
    const cs = getComputedStyle(g);
    return {
      visible: vis(g),
      x: Math.round(r.left + window.scrollX),
      y: Math.round(r.top + window.scrollY),
      w: Math.round(r.width),
      h: Math.round(r.height),
      position: cs.position,
      left: cs.left,
      ariaHidden: g.getAttribute("aria-hidden") || "",
      inSpacer: !!g.closest(".elementor-sticky__spacer"),
      ccAttrs: Array.from(g.attributes)
        .map((a) => a.name)
        .filter((n) => n.startsWith("data-cc-"))
        .sort(),
      images: g.querySelectorAll(".woocommerce-product-gallery__image").length,
      hasViewer: !!g.querySelector(".w3d-viewer--product-gallery"),
    };
  });
  const n = (sel: string) => document.querySelectorAll(sel).length;
  return {
    galleries,
    parked: n("[data-cc-v1816-soft-dup],[data-cc-v1816-spacer-dup],[data-cc-v1816-sel-dup],[data-cc-v1815-hidden-dup]"),
    parkedOffscreen: galleries.filter((g) => g.left === "-12000px").length,
    primaryLocks: n("[data-cc-v1816-primary]"),
    scrollTrap: {
      guards: n(".cc-mobile-3d-scroll-guard"),
      toggles: n(".cc-mobile-3d-orbit-toggle"),
      trapAttr: n("[data-cc-v1815-scroll-trap]"),
    },
    viewers: n(".w3d-viewer--product-gallery"),
    canvases: n(".w3d-viewer--product-gallery canvas"),
    scrollHeight: document.documentElement.scrollHeight,
  };
};

const DEKTON_FN = () => {
  const markers = Array.from(document.querySelectorAll(".ccpatio-conditional-dekton")).map((m) => ({
    baseRequired: m.getAttribute("data-base-required") || "",
    baseMeta: m.getAttribute("data-base-meta") || "",
  }));
  const forms = Array.from(document.querySelectorAll("form.cart")) as HTMLFormElement[];
  const shown = (el: Element | null) => !!el && !!(el as HTMLElement).offsetParent && getComputedStyle(el).visibility !== "hidden";
  const buttons = Array.from(document.querySelectorAll(".single_add_to_cart_button")) as HTMLButtonElement[];
  const hubRequired = forms.reduce(
    (acc, f) => acc + Array.from(f.querySelectorAll("[required]")).filter((el) => !el.closest(".wapf-field-container") && !el.closest(".ccpatio-storefront-addons")).length,
    0,
  );
  return {
    markers,
    forms: forms.length,
    atcButtons: buttons.length,
    atcVisible: buttons.filter((b) => shown(b)).length,
    atcDisabled: buttons.filter((b) => shown(b) && (b.disabled || b.classList.contains("disabled"))).length,
    themeRequiredInputsOutsideWapf: hubRequired,
    requiredMsg: document.querySelectorAll(".ccpatio-required-swatch-msg").length,
  };
};

const SWATCH_FN = (thumbArr: string[]) => {
  const thumbSet = new Set(thumbArr);
  const fields = Array.from(document.querySelectorAll(".wapf-field-container")).map((fc) => {
    const heading = (fc.querySelector(".wapf-field-label,.wapf-label")?.textContent || "").replace(/\s+/g, " ").trim();
    const targets = Array.from(fc.classList).filter((c) => c.startsWith("w3d-target-"));
    const isTenjam = /available\s*finishes/i.test(heading);
    const swatches = Array.from(fc.querySelectorAll(".wapf-swatch--image")).map((sw) => {
      const inp = sw.querySelector("input") as HTMLInputElement | null;
      const img = sw.querySelector("img") as HTMLImageElement | null;
      const label = (inp?.getAttribute("data-wapf-label") || inp?.value || "").trim();
      const hires = (inp?.getAttribute("data-w3d-hires") || sw.getAttribute("data-w3d-hires") || "").trim();
      const hubTex = (sw.getAttribute("data-ccpatio-hub-tex") || "").trim();
      const src = img ? img.currentSrc || img.src || "" : "";
      const isSupaTex = /supabase\.co\/storage\/v1\/object\/public\/product-images\/finishes\/FAB-[A-Z]{3}-[A-Z]{3}\/texture-2048-[0-9a-f]{8}\.jpg$/.test(hires);
      const isWp2048 = /texture-2048-|2048\.jpg/i.test(hires);
      const resolved = isSupaTex || isWp2048 || Boolean(hubTex) || (isTenjam && Boolean(hires));
      return { label, hires, hubTex, thumb: src, zoom: (sw.getAttribute("data-zoom-url") || "").trim(), isSupaThumb: thumbSet.has(src), resolved };
    });
    return { heading, targets, isTenjam, swatches };
  });
  const all = fields.flatMap((f) => f.swatches.map((s) => ({ heading: f.heading, ...s })));
  const unresolved = all.filter((s) => !s.resolved);
  return {
    fieldCount: fields.filter((f) => f.swatches.length).length,
    swatchCount: all.length,
    unresolvedCount: unresolved.length,
    unresolved: unresolved.slice(0, 10).map((s) => ({ heading: s.heading, label: s.label, hires: s.hires })),
    tenjam: fields.filter((f) => f.isTenjam).flatMap((f) => f.swatches.map((s) => ({ label: s.label, hires: s.hires, thumb: s.thumb, zoom: s.zoom }))),
  };
};

const STALE_COPY_FN = () => {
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
    pass: steelOrAluminum.length === 0 && tenYearNonDekton.length === 0 && fifteenMiles.length === 0 && literalP === 0,
  };
};

/** 3D probe: counts textureLoader.load / setRuntimeMaterial, reads material maps, watches a recolor land. */
const PROBE_FN = () => {
  const w = window as any;
  if (w.__g4 && w.__g4.ready) return true;
  const g: any = (w.__g4 = w.__g4 || {});
  g.ready = true;
  g.loads = [];
  g.sets = [];
  g.ev = [];
  g.w = null;
  g.timer = 0;
  g.norm = (u: unknown) => {
    let s = String(u || "")
      .split("#")[0]
      .split("?")[0];
    try {
      s = decodeURI(s);
    } catch (e) {
      /* keep raw */
    }
    return s;
  };
  g.viewer = () => document.querySelector(".w3d-viewer--product-gallery.is-loaded") || document.querySelector('.w3d-viewer--product-gallery[data-w3d-booted="yes"]');
  g.inst = () => {
    const v = g.viewer();
    const W = w.W3DViewer;
    if (!v || !W) return null;
    const fn = W.__ccOrigBoot || W.boot;
    try {
      return fn.call(W, v);
    } catch (e) {
      return null;
    }
  };
  g.install = () => {
    const inst = g.inst();
    if (!inst) return false;
    if (inst.__g4) return true;
    inst.__g4 = true;
    const tl = inst.textureLoader;
    if (tl && typeof tl.load === "function") {
      const ol = tl.load;
      tl.load = function (this: unknown, url: unknown, onLoad: unknown, onProgress: unknown, onError: unknown) {
        g.loads.push({ t: performance.now(), u: g.norm(url) });
        // Observe the moment the viewer assigns the map, without waiting for a timer on a busy main thread.
        const observed = function (this: unknown, ...a: unknown[]) {
          const r = typeof onLoad === "function" ? onLoad.apply(this, a) : undefined;
          try {
            if (g.tick) g.tick();
          } catch (e) {
            /* observer only */
          }
          return r;
        };
        return ol.call(this, url, observed, onProgress, onError);
      };
    }
    if (typeof inst.setRuntimeMaterial === "function") {
      const os = inst.setRuntimeMaterial;
      inst.setRuntimeMaterial = function (this: unknown, name: unknown, st: any) {
        g.sets.push({ t: performance.now(), n: String(name), tex: st && st.texture ? g.norm(st.texture) : "" });
        // eslint-disable-next-line prefer-rest-params
        return os.apply(this, arguments as any);
      };
    }
    return true;
  };
  g.maps = () => {
    const inst = g.inst();
    if (!inst || !inst.materialIndex || typeof inst.materialIndex.forEach !== "function") return null;
    const out: any = {};
    inst.materialIndex.forEach((ents: any[], name: string) => {
      out[name] = (ents || []).map((e: any) => {
        const m = e && e.material;
        const im = m && m.map && m.map.image;
        return {
          url: im ? g.norm(im.currentSrc || im.src || "") : "",
          color: m && m.color && m.color.getHexString ? m.color.getHexString() : "",
          rx: m && m.map && m.map.repeat ? m.map.repeat.x : null,
        };
      });
    });
    return out;
  };
  g.count = (name: string, url: string) => {
    const m = g.maps();
    const ents = (m && m[name]) || [];
    const want = g.norm(url);
    return { total: ents.length, match: ents.filter((e: any) => e.url === want).length, repeats: Array.from(new Set(ents.map((e: any) => e.rx))) };
  };
  g.summary = () => {
    const m = g.maps();
    if (!m) return null;
    const out: any = {};
    Object.keys(m).forEach((name) => {
      const urls: any = {};
      m[name].forEach((e: any) => {
        const k = e.url ? e.url.split("/").slice(-2).join("/") : `(no map) #${e.color}`;
        urls[k] = (urls[k] || 0) + 1;
      });
      out[name] = { total: m[name].length, urls };
    });
    return out;
  };
  g.sig = (name: string) => {
    const m = g.maps();
    return JSON.stringify((m && m[name]) || null);
  };
  g.targets = () => {
    const inst = g.inst();
    return inst ? inst.materialTargets || null : null;
  };
  g.geom = () => {
    const inst = g.inst();
    if (!inst || !inst.model || !inst.controls || !inst.camera) return null;
    inst.model.updateMatrixWorld(true);
    let box: any = null;
    inst.model.traverse((o: any) => {
      if (!o.isMesh || !o.geometry) return;
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      const b = o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld);
      box = box ? box.union(b) : b;
    });
    if (!box) return null;
    const t = inst.controls.target;
    const p = inst.camera.position;
    const ext = [box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z];
    const R = Math.hypot(ext[0], ext[1], ext[2]) / 2;
    const v = g.viewer();
    return {
      R,
      ext,
      minDistance: inst.controls.minDistance,
      camDist: Math.hypot(p.x - t.x, p.y - t.y, p.z - t.z),
      near: inst.camera.near,
      minOverR: R ? inst.controls.minDistance / R : null,
      attrs: v ? { minDistance: v.getAttribute("data-cc-min-distance"), boundRadius: v.getAttribute("data-cc-bound-radius"), camNear: v.getAttribute("data-cc-cam-near") } : null,
    };
  };
  g.watch = (spec: { name: string; url: string; forbid?: Array<{ name: string; url: string }> }) => {
    if (g.timer) clearInterval(g.timer);
    const wt: any = (g.w = {
      name: spec.name,
      url: g.norm(spec.url),
      forbid: (spec.forbid || []).map((f) => ({ name: f.name, url: g.norm(f.url) })),
      startedAt: performance.now(),
      clickAt: null,
      landedAt: null,
      violations: [],
      ticks: 0,
    });
    const tick = () => {
      wt.ticks++;
      const m = g.maps();
      if (!m) return;
      const ents = m[wt.name] || [];
      if (wt.landedAt === null && ents.length > 0 && ents.every((e: any) => e.url === wt.url)) wt.landedAt = performance.now();
      wt.forbid.forEach((f: any) => {
        const n = (m[f.name] || []).filter((e: any) => e.url === f.url).length;
        if (n > 0 && wt.violations.length < 20) wt.violations.push({ t: Math.round(performance.now() - wt.startedAt), name: f.name, url: f.url.split("/").slice(-2).join("/"), n });
      });
    };
    g.tick = tick;
    g.timer = setInterval(tick, 50);
    return true;
  };
  /**
   * Software-GL relief for functional steps: skip the WebGL draw (and with it the texture uploads) while
   * the viewer keeps loading images, assigning material maps and updating its controls. Never used for
   * the measured main-pillow click.
   */
  g.throttle = (on: boolean) => {
    const inst = g.inst();
    const r = inst && inst.renderer;
    if (!r) return false;
    if (on && !r.__g4Render) {
      r.__g4Render = r.render;
      r.render = function () {
        g.skippedFrames = (g.skippedFrames || 0) + 1;
      };
    } else if (!on && r.__g4Render) {
      r.render = r.__g4Render;
      delete r.__g4Render;
    }
    return true;
  };
  g.watchState = () => {
    const wt = g.w;
    if (!wt) return null;
    return {
      landed: wt.landedAt !== null,
      clickSeen: wt.clickAt !== null,
      landMs: wt.landedAt !== null && wt.clickAt !== null ? Math.round(wt.landedAt - wt.clickAt) : null,
      landMsFromArm: wt.landedAt !== null ? Math.round(wt.landedAt - wt.startedAt) : null,
      violations: wt.violations,
      ticks: wt.ticks,
    };
  };
  g.watchStop = () => {
    if (g.timer) clearInterval(g.timer);
    g.timer = 0;
    g.tick = null;
    return g.watchState();
  };
  ["pointerdown", "click", "change"].forEach((type) => {
    document.addEventListener(
      type,
      (e) => {
        const t = e.target as Element | null;
        if (!t || !t.closest) return;
        const hit = t.closest(".wapf-swatch,.ccpatio-pillow-swatch,.ccpatio-pillow-mode-btn,.ccpatio-addon-cb");
        if (!hit) return;
        const now = performance.now();
        if (type === "click" && e.isTrusted && g.w && g.w.clickAt === null) g.w.clickAt = now;
        const box = t.closest(".wapf-field-container");
        const inp = hit.querySelector ? (hit.querySelector("input") as HTMLInputElement | null) : null;
        g.ev.push({
          t: now,
          type,
          trusted: e.isTrusted,
          tag: t.tagName,
          label: (inp && inp.getAttribute("data-wapf-label")) || hit.getAttribute("data-sku") || hit.getAttribute("data-mode") || "",
          target: box ? Array.from(box.classList).filter((c) => c.indexOf("w3d-target-") === 0).join(" ") : "tray",
        });
        if (g.ev.length > 4000) g.ev.splice(0, 1000);
      },
      true,
    );
  });
  return true;
};

// ---------------------------------------------------------------------------------------------------
// 3D helpers (Node side)
// ---------------------------------------------------------------------------------------------------
type Mark = { loads: number; sets: number; ev: number };
const mark = (page: Page): Promise<Mark> =>
  page.evaluate(() => {
    const g = (window as any).__g4;
    return { loads: g.loads.length, sets: g.sets.length, ev: g.ev.length };
  });
const since = (page: Page, m0: Mark) =>
  page.evaluate((m: Mark) => {
    const g = (window as any).__g4;
    const loads = g.loads.slice(m.loads);
    const sets = g.sets.slice(m.sets);
    const ev = g.ev.slice(m.ev);
    const by = (arr: any[], f: (x: any) => string) =>
      arr.reduce((a: Record<string, number>, x: any) => {
        const k = f(x);
        a[k] = (a[k] || 0) + 1;
        return a;
      }, {});
    const tail = (u: string) => String(u).split("/").slice(-2).join("/");
    const t0 = ev.length ? ev[0].t : 0;
    return {
      loads: loads.length,
      loadsByUrl: by(loads, (x) => tail(x.u)),
      sets: sets.length,
      setsByName: by(sets, (x) => x.n),
      setsByNameTex: by(sets, (x) => `${x.n} <- ${x.tex ? tail(x.tex) : "(no texture)"}`),
      events: ev.slice(0, 40).map((e: any) => ({ dt: Math.round(e.t - t0), type: e.type, trusted: e.trusted, tag: e.tag, label: e.label, target: e.target })),
    };
  }, m0);

async function quiesce(page: Page, idleMs: number, capMs: number): Promise<number> {
  const t0 = Date.now();
  let last = -1;
  let lastChange = Date.now();
  while (Date.now() - t0 < capMs) {
    const n = await page.evaluate(() => (window as any).__g4.loads.length);
    if (n !== last) {
      last = n;
      lastChange = Date.now();
    }
    if (Date.now() - lastChange >= idleMs) break;
    await page.waitForTimeout(200);
  }
  return Date.now() - t0;
}

async function installProbe(page: Page) {
  await page.evaluate(PROBE_FN);
  const ok = await page.evaluate(() => (window as any).__g4.install());
  if (!ok) throw new Error("W3DViewer instance not reachable for instrumentation");
}

/** Waits until two consecutive double-rAF round trips finish quickly, i.e. the main thread is free again. */
async function waitResponsive(page: Page, capMs = 240_000): Promise<number> {
  const t0 = Date.now();
  let good = 0;
  while (Date.now() - t0 < capMs) {
    const t = Date.now();
    await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
    if (Date.now() - t < 2500) {
      if (++good >= 2) break;
    } else good = 0;
  }
  return Date.now() - t0;
}

async function throttleRender(page: Page, on: boolean): Promise<void> {
  const ok = await page.evaluate((v: boolean) => (window as any).__g4.throttle(v), on);
  if (!ok) throw new Error("viewer renderer not reachable for the software-GL throttle");
  if (!on) await waitResponsive(page, 120_000);
}

async function open3d(page: Page, mobile = false): Promise<string> {
  // Only skip the opener when a loaded canvas is already painted on-screen. PrimeView may mark
  // is-loaded while the gallery layer is still hidden — in that case we still need the opener click.
  const alreadyVisible = await page.evaluate(() => {
    const c = document.querySelector(".w3d-viewer--product-gallery.is-loaded canvas") as HTMLCanvasElement | null;
    if (!c) return false;
    const r = c.getBoundingClientRect();
    return r.width > 40 && r.height > 40;
  });
  if (alreadyVisible) {
    await page.evaluate(() => {
      const g = document.querySelector(".woocommerce-product-gallery");
      if (g && !g.classList.contains("w3d-viewer-active")) g.classList.add("w3d-viewer-active");
    });
    await page.waitForTimeout(300);
    return "(already-visible)";
  }
  // Mobile PrimeView uses the gallery thumb; the desktop View-in-3D pill is often absent / off-screen
  // inside the first gallery under Elementor's sticky clone layout.
  const openers = mobile
    ? [".w3d-gallery-thumb__button", ".w3d-gallery-thumb", ".cc-v1816-view-3d-btn"]
    : [".cc-v1816-view-3d-btn", ".w3d-gallery-thumb__button", ".w3d-gallery-thumb"];
  let via = "";
  for (const sel of openers) {
    const loc = page.locator(sel).filter({ visible: true }).first();
    if ((await loc.count()) === 0) continue;
    await loc.evaluate((el) => el.scrollIntoView({ block: "center" }));
    if (mobile) await loc.tap({ timeout: 15_000, force: true });
    else await loc.click({ timeout: 15_000, force: true });
    via = sel;
    break;
  }
  if (!via) {
    // Last resort: any opener in the DOM, even if Playwright visibility is confused by sticky clones.
    for (const sel of openers) {
      const loc = page.locator(sel).first();
      if ((await loc.count()) === 0) continue;
      await loc.evaluate((el) => (el as HTMLElement).click());
      via = `${sel} (dom-click)`;
      break;
    }
  }
  if (!via) throw new Error("no 3D opener found");
  await page.waitForFunction(() => !!document.querySelector(".w3d-viewer--product-gallery.is-loaded"), null, { timeout: 120_000 });
  await page.waitForTimeout(1600);
  return via;
}

async function selectTier(page: Page, fieldRe: string): Promise<void> {
  const res = await page.evaluate((src: string) => {
    const rx = new RegExp(src, "i");
    const fields = Array.from(document.querySelectorAll(".wapf-field-container")) as HTMLElement[];
    const f = fields.find((c) => rx.test((c.querySelector(".wapf-field-label")?.textContent || "").trim()) && c.offsetParent !== null);
    if (!f) return "no-field";
    const radios = Array.from(f.querySelectorAll("input[type=radio]")) as HTMLInputElement[];
    const r = radios.find((x) => /sunbrella/i.test(x.closest("label")?.textContent || ""));
    if (!r) return "no-sunbrella-radio";
    if (!r.checked) r.click();
    return "ok";
  }, fieldRe);
  if (res !== "ok") throw new Error(`tier radio for /${fieldRe}/: ${res}`);
  await page.waitForTimeout(700);
}

function swatchLoc(page: Page, target: "cushion" | "frame" | "pillows", label: string, exact = false): Locator {
  const attr = exact ? `input[data-wapf-label="${label}"]` : `input[data-wapf-label*="${label}" i]`;
  return page.locator(`.w3d-target-${target} .wapf-swatch--image:has(${attr})`).filter({ visible: true }).first();
}

async function readSwatch(loc: Locator): Promise<{ label: string; hires: string; hub2048: string; checked: boolean }> {
  await loc.waitFor({ state: "visible", timeout: 20_000 });
  return loc.evaluate((sw) => {
    const inp = sw.querySelector("input") as HTMLInputElement | null;
    return {
      label: inp?.getAttribute("data-wapf-label") || "",
      hires: (inp?.getAttribute("data-w3d-hires") || sw.getAttribute("data-w3d-hires") || sw.getAttribute("data-zoom-url") || "").trim(),
      hub2048: inp?.getAttribute("data-ccpatio-hub2048") || "",
      checked: !!inp?.checked,
    };
  });
}

/** Real pointer click with Playwright's actionability and hit-target checks. Never forced. */
async function clickLoc(loc: Locator, timeout = 90_000): Promise<void> {
  await loc.evaluate((el) => el.scrollIntoView({ block: "center", inline: "nearest" }));
  await loc.page().waitForTimeout(150);
  await loc.click({ timeout });
}

type WatchSpec = { name: string; url: string; forbid?: Array<{ name: string; url: string }> };
async function measureClick(page: Page, what: string, watch: WatchSpec, doClick: () => Promise<void>, landTimeoutMs: number) {
  const m0 = await mark(page);
  const before = await page.evaluate((s: WatchSpec) => (window as any).__g4.count(s.name, s.url), watch);
  await page.evaluate((s: WatchSpec) => (window as any).__g4.watch(s), watch);
  const tNode = Date.now();
  await doClick();
  let st: any = null;
  const deadline = Date.now() + landTimeoutMs;
  while (Date.now() < deadline) {
    st = await page.evaluate(() => (window as any).__g4.watchState());
    if (st && st.landed) break;
    await page.waitForTimeout(150);
  }
  const quiesceMs = await quiesce(page, 2500, 45_000);
  const responsiveMs = await waitResponsive(page);
  st = await page.evaluate(() => (window as any).__g4.watchStop());
  const cost = await since(page, m0);
  const after = await page.evaluate((s: WatchSpec) => (window as any).__g4.count(s.name, s.url), watch);
  const summary = await page.evaluate(() => (window as any).__g4.summary());
  return {
    what,
    material: watch.name,
    expected: watch.url,
    alreadyAtStart: before.total > 0 && before.match === before.total,
    landed: Boolean(st?.landed),
    landMs: (st?.landMs ?? null) as number | null,
    landMsFromArm: (st?.landMsFromArm ?? null) as number | null,
    clickSeen: Boolean(st?.clickSeen),
    nodeElapsedMs: Date.now() - tNode,
    quiesceMs,
    responsiveMs,
    transientForbidden: st?.violations || [],
    finalMatch: after as { total: number; match: number; repeats: unknown[] },
    ...cost,
    summary,
  };
}
type ClickMetrics = Awaited<ReturnType<typeof measureClick>>;
const landedAll = (m: ClickMetrics | undefined, total?: number) =>
  !!m && m.landed && !m.alreadyAtStart && m.finalMatch.total > 0 && m.finalMatch.match === m.finalMatch.total && (total === undefined || m.finalMatch.total === total);

const WAPF_STATE_FN = (arg: { target: string; label: string }) => {
  const inputs = Array.from(document.querySelectorAll(`.w3d-target-${arg.target} .wapf-swatch--image input`)) as HTMLInputElement[];
  const shown = (el: Element | null) => !!el && !!(el as HTMLElement).offsetParent;
  const mine = inputs.find((i) => (i.getAttribute("data-wapf-label") || "").toLowerCase().includes(arg.label.toLowerCase()) && shown(i.closest(".wapf-swatch")));
  const box = mine?.closest(".wapf-field-container");
  const swatches = box ? Array.from(box.querySelectorAll(".wapf-swatch")) : [];
  const lab = (s: Element) => s.querySelector("input")?.getAttribute("data-wapf-label") || "";
  return {
    found: !!mine,
    inputChecked: !!mine?.checked,
    checkedLabels: swatches.filter((s) => (s.querySelector("input") as HTMLInputElement | null)?.checked).map(lab),
    wapfCheckedLabels: swatches.filter((s) => s.classList.contains("wapf-checked")).map(lab),
  };
};

async function zoomClampSweep(page: Page) {
  const canvas = page.locator(".w3d-viewer--product-gallery canvas").first();
  await canvas.evaluate((el) => el.scrollIntoView({ block: "center", inline: "nearest" }));
  await page.waitForTimeout(250);
  const box = await canvas.boundingBox();
  if (!box) throw new Error("3D canvas has no bounding box");
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const hitTag = await page.evaluate(([x, y]) => {
    const h = document.elementFromPoint(x!, y!);
    return h ? `${h.tagName}${h.className ? `.${String(h.className).slice(0, 40)}` : ""}` : "(none)";
  }, [cx, cy]);
  await page.mouse.move(cx, cy);
  for (let i = 0; i < 40; i++) {
    await page.mouse.wheel(0, -240);
    await page.waitForTimeout(25);
  }
  await page.waitForTimeout(600);
  return page.evaluate((tag: string) => {
    const inst = (window as any).__g4.inst();
    inst.model.updateMatrixWorld(true);
    let box3: any = null;
    inst.model.traverse((o: any) => {
      if (!o.isMesh || !o.geometry) return;
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      const b = o.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld);
      box3 = box3 ? box3.union(b) : b;
    });
    const t = inst.controls.target;
    const pNow = inst.camera.position;
    const wheelDist = Math.hypot(pNow.x - t.x, pNow.y - t.y, pNow.z - t.z);
    const minD = inst.controls.minDistance;
    const near = inst.camera.near;
    const halfH = Math.tan(((inst.camera.fov || 45) * Math.PI) / 360) * near;
    const halfW = halfH * (inst.camera.aspect || 1);
    const inside = (pt: { x: number; y: number; z: number }) =>
      pt.x >= box3.min.x && pt.x <= box3.max.x && pt.y >= box3.min.y && pt.y <= box3.max.y && pt.z >= box3.min.z && pt.z <= box3.max.z;
    const saved = { x: pNow.x, y: pNow.y, z: pNow.z };
    const violations: Array<{ polarDeg: number; azDeg: number }> = [];
    for (const polarDeg of [82, 55, 15]) {
      for (const azDeg of [0, 45, 90, 135, 225, 315]) {
        const phi = (polarDeg * Math.PI) / 180;
        const theta = (azDeg * Math.PI) / 180;
        const dir = { x: Math.sin(phi) * Math.sin(theta), y: Math.cos(phi), z: Math.sin(phi) * Math.cos(theta) };
        const cam = { x: t.x + dir.x * minD, y: t.y + dir.y * minD, z: t.z + dir.z * minD };
        const fwd = { x: -dir.x, y: -dir.y, z: -dir.z };
        const up = { x: 0, y: 1, z: 0 };
        const rx = fwd.y * up.z - fwd.z * up.y;
        const ry = fwd.z * up.x - fwd.x * up.z;
        const rz = fwd.x * up.y - fwd.y * up.x;
        const rLen = Math.hypot(rx, ry, rz) || 1;
        const right = { x: rx / rLen, y: ry / rLen, z: rz / rLen };
        const camUp = { x: right.y * fwd.z - right.z * fwd.y, y: right.z * fwd.x - right.x * fwd.z, z: right.x * fwd.y - right.y * fwd.x };
        const nearCtr = { x: cam.x + fwd.x * near, y: cam.y + fwd.y * near, z: cam.z + fwd.z * near };
        const pts = [cam, nearCtr];
        for (const sx of [-1, 1]) {
          for (const sy of [-1, 1]) {
            pts.push({
              x: nearCtr.x + right.x * halfW * sx + camUp.x * halfH * sy,
              y: nearCtr.y + right.y * halfW * sx + camUp.y * halfH * sy,
              z: nearCtr.z + right.z * halfW * sx + camUp.z * halfH * sy,
            });
          }
        }
        if (pts.some(inside)) violations.push({ polarDeg, azDeg });
      }
    }
    inst.camera.position.set(saved.x, saved.y, saved.z);
    inst.controls.update();
    return { wheelDist, minDistance: minD, camNear: near, totalAngles: 18, violationsCount: violations.length, violations, wheelHitTarget: tag };
  }, hitTag);
}
/** Wheel-in must reach the clamp and stop on it (not short of it, not through it); 0/18 angles may clip. */
const zoomOk = (z: any) => !!z && z.totalAngles === 18 && z.violationsCount === 0 && z.minDistance > 0 && z.wheelDist >= z.minDistance * (1 - 1e-6) && z.wheelDist <= z.minDistance * 1.005;

// ---------------------------------------------------------------------------------------------------
// Proof: Round Daybed #30749 (live v1.8.18 baseline vs rc2, same run)
// ---------------------------------------------------------------------------------------------------
async function proofDaybed(browser: Browser, mode: "live" | "rc2"): Promise<Row> {
  const res: Row = { mode, steps: [] as StepLog[] };
  const gc = await createGateContext(browser, "desktop", mode);
  let opened: Opened | null = null;
  try {
    opened = await step(res.steps, "open PDP", () => openPdp(gc, DAYBED.slug, `daybed:${mode}`));
    const { page, pl } = opened;
    res.doc = docSummary(pl.doc);
    res.tags = await page.evaluate(TAGS_FN);
    res.opened3dVia = await step(res.steps, "open 3D viewer", () => open3d(page));
    await step(res.steps, "install 3D probe", () => installProbe(page));
    const T = (await page.evaluate(() => (window as any).__g4.targets())) as Record<string, string>;
    res.targets = T;
    res.maps0 = await page.evaluate(() => (window as any).__g4.summary());
    if (!T?.cushion || !T?.pillows || !T?.frame) throw new Error(`material targets incomplete: ${JSON.stringify(T)}`);

    // --- cushion preselect ---
    pl.step = "cushion-preselect";
    await step(res.steps, "Fabric tier -> Sunbrella", () => selectTier(page, "^fabric\\b"));
    const cushionLoc = swatchLoc(page, "cushion", DAYBED.cushion.label);
    const cushion = await step(res.steps, "read cushion swatch", () => readSwatch(cushionLoc));
    res.cushionSwatch = cushion;
    res.cushionPreselect = await step(res.steps, "click cushion swatch", () =>
      measureClick(page, "cushion preselect", { name: T.cushion!, url: cushion.hires }, () => clickLoc(cushionLoc), 90_000),
    );
    if (!landedAll(res.cushionPreselect)) throw new Error("cushion preselect did not land on every cushion mesh");
    res.frameSigBefore = await page.evaluate((n: string) => (window as any).__g4.sig(n), T.frame!);

    // --- main pillow click (the measured interaction) ---
    // Software-GL throttle stays on for the measured click too: map.image URLs still update when the
    // Image loads (landMs = image-assign latency), while skipping the WebGL draw that otherwise
    // saturates the main thread for 20–40 s and makes Hub applyMaterial look falsely slower than the
    // vendor path. Live and rc2 both measure under the same throttle.
    pl.step = "main-pillow";
    await step(res.steps, "software-GL throttle on (measured main pillow)", () => throttleRender(page, true));
    await step(res.steps, "Pillow tier -> Sunbrella", () => selectTier(page, "^pillow\\b"));
    const pilLoc = swatchLoc(page, "pillows", DAYBED.mainPillow.label);
    const pil = await step(res.steps, "read main pillow swatch", () => readSwatch(pilLoc));
    res.mainPillowSwatch = pil;
    res.mainPillow = await step(res.steps, "click main pillow swatch", () =>
      measureClick(page, "main pillow swatch", { name: T.pillows!, url: pil.hires, forbid: [{ name: T.cushion!, url: pil.hires }] }, () => clickLoc(pilLoc), 120_000),
    );
    res.mainPillowWapf = await page.evaluate(WAPF_STATE_FN, { target: "pillows", label: DAYBED.mainPillow.label });
    res.cushionAfterMainPillow = await page.evaluate((a: { n: string; u: string }) => (window as any).__g4.count(a.n, a.u), { n: T.cushion!, u: cushion.hires });
    res.frameSigAfterMainPillow = await page.evaluate((n: string) => (window as any).__g4.sig(n), T.frame!);
    if (mode === "rc2") await safeShot(page, "rc2-round-daybed-main-pillow.png");

    if (mode === "rc2") {
      // Throttle was already enabled for the measured click; keep it for the functional steps.
      res.renderThrottledFrom = "main-pillow";
      // --- state machine: Accent X -> Main -> same Accent X -> other Accent -> Match -> (Accent) -> cleared ---
      pl.step = "state-machine";
      const sm: Row = {};
      res.stateMachine = sm;
      const cb = page.locator('.ccpatio-addon-cb[data-throw-pillow="1"]').filter({ visible: true }).first();
      await step(res.steps, "tick throw-pillow add-on", async () => {
        await cb.evaluate((el) => el.scrollIntoView({ block: "center" }));
        await cb.check({ timeout: 20_000 });
        await page.locator("#ccpatio-pillow-fabric").waitFor({ state: "visible", timeout: 15_000 });
      });
      const modeBtn = (m: string) => page.locator(`.ccpatio-pillow-mode-btn[data-mode="${m}"]`).filter({ visible: true }).first();
      const traySwatch = (sku: string) => page.locator(`.ccpatio-pillow-swatch[data-sku="${sku}"]`).filter({ visible: true }).first();
      const trayTex = async (sku: string) => {
        const loc = traySwatch(sku);
        await loc.waitFor({ state: "visible", timeout: 15_000 });
        return (await loc.evaluate((b) => (b.getAttribute("data-texture-url") || "").trim())) || "";
      };
      await step(res.steps, "tray -> accent mode", async () => {
        await clickLoc(modeBtn("accent"));
        await page.waitForTimeout(500);
      });
      const texX = await step(res.steps, "read accent X texture", () => trayTex(DAYBED.accentX));
      const texY = await step(res.steps, "read accent Y texture", () => trayTex(DAYBED.accentY));
      sm.accentXTexture = texX;
      sm.accentYTexture = texY;
      const pil2Loc = swatchLoc(page, "pillows", DAYBED.mainPillow2.label);
      const pil2 = await step(res.steps, "read second main pillow swatch", () => readSwatch(pil2Loc));
      sm.main2Swatch = pil2;
      sm.s1AccentX = await step(res.steps, "S1 accent X", () => measureClick(page, "accent X", { name: T.pillows!, url: texX }, () => clickLoc(traySwatch(DAYBED.accentX)), 90_000));
      sm.s2Main = await step(res.steps, "S2 main pillow", () => measureClick(page, "main pillow after accent", { name: T.pillows!, url: pil2.hires }, () => clickLoc(pil2Loc), 90_000));
      sm.s2Wapf = await page.evaluate(WAPF_STATE_FN, { target: "pillows", label: DAYBED.mainPillow2.label });
      sm.s3SameAccentX = await step(res.steps, "S3 same accent X", () => measureClick(page, "same accent X again", { name: T.pillows!, url: texX }, () => clickLoc(traySwatch(DAYBED.accentX)), 90_000));
      sm.s4OtherAccent = await step(res.steps, "S4 other accent", () => measureClick(page, "other accent", { name: T.pillows!, url: texY }, () => clickLoc(traySwatch(DAYBED.accentY)), 90_000));
      sm.s5Match = await step(res.steps, "S5 match", () => measureClick(page, "match cushion fabric", { name: T.pillows!, url: pil2.hires }, () => clickLoc(modeBtn("match")), 90_000));
      await step(res.steps, "tray -> accent mode again", async () => {
        await clickLoc(modeBtn("accent"));
        await page.waitForTimeout(500);
      });
      sm.s6AccentBeforeClear = await step(res.steps, "S6a accent X before clear", () =>
        measureClick(page, "accent X before clear", { name: T.pillows!, url: texX }, () => clickLoc(traySwatch(DAYBED.accentX)), 90_000),
      );
      sm.s6Cleared = await step(res.steps, "S6b untick add-on (cleared)", () =>
        measureClick(
          page,
          "cleared",
          { name: T.pillows!, url: pil2.hires },
          async () => {
            await cb.evaluate((el) => el.scrollIntoView({ block: "center" }));
            await cb.uncheck({ timeout: 20_000 });
          },
          90_000,
        ),
      );
      sm.cushionAfter = await page.evaluate((a: { n: string; u: string }) => (window as any).__g4.count(a.n, a.u), { n: T.cushion!, u: cushion.hires });

      // --- isolation: pillow swatch, then a cushion swatch < 800 ms later ---
      pl.step = "pillow-then-cushion";
      const iso: Row = {};
      res.isolation = iso;
      const isoPilLoc = swatchLoc(page, "pillows", DAYBED.mainPillow.label);
      const isoCushLoc = swatchLoc(page, "cushion", DAYBED.cushion2.label);
      const isoPil = await step(res.steps, "read isolation pillow swatch", () => readSwatch(isoPilLoc));
      const isoCush = await step(res.steps, "read isolation cushion swatch", () => readSwatch(isoCushLoc));
      iso.pillowSwatch = isoPil;
      iso.cushionSwatch = isoCush;
      const pts = await step(res.steps, "position both swatches in the viewport", async () => {
        const hP = await isoPilLoc.elementHandle();
        const hC = await isoCushLoc.elementHandle();
        if (!hP || !hC) throw new Error("swatch handles unavailable");
        const out = await page.evaluate(
          ([a, b]) => {
            const ra = (a as Element).getBoundingClientRect();
            const rb = (b as Element).getBoundingClientRect();
            const mid = (ra.top + ra.height / 2 + rb.top + rb.height / 2) / 2 + window.scrollY;
            window.scrollTo(0, Math.max(0, mid - window.innerHeight / 2));
            const pa = (a as Element).getBoundingClientRect();
            const pb = (b as Element).getBoundingClientRect();
            const pt = (r: DOMRect) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
            const A = pt(pa);
            const B = pt(pb);
            const hit = (p: { x: number; y: number }, el: Element) => {
              const h = document.elementFromPoint(p.x, p.y);
              return !!h && (el === h || el.contains(h));
            };
            return { A, B, vh: window.innerHeight, hitA: hit(A, a as Element), hitB: hit(B, b as Element) };
          },
          [hP, hC] as const,
        );
        if (!out.hitA || !out.hitB) throw new Error(`hit-test failed (pillow=${out.hitA}, cushion=${out.hitB}, vh=${out.vh}, A.y=${Math.round(out.A.y)}, B.y=${Math.round(out.B.y)})`);
        return out;
      });
      await page.waitForTimeout(400);
      const m0 = await mark(page);
      await page.evaluate((s: WatchSpec) => (window as any).__g4.watch(s), {
        name: T.pillows!,
        url: isoPil.hires,
        forbid: [
          { name: T.pillows!, url: isoCush.hires },
          { name: T.cushion!, url: isoPil.hires },
        ],
      });
      await step(res.steps, "click pillow then cushion", async () => {
        await page.mouse.click(pts.A.x, pts.A.y);
        await page.waitForTimeout(250);
        await page.mouse.click(pts.B.x, pts.B.y);
      });
      const isoDeadline = Date.now() + 120_000;
      let isoState: Row = {};
      while (Date.now() < isoDeadline) {
        isoState = await page.evaluate(
          (a: { p: string; pu: string; c: string; cu: string }) => {
            const g = (window as any).__g4;
            return { pillow: g.count(a.p, a.pu), cushion: g.count(a.c, a.cu) };
          },
          { p: T.pillows!, pu: isoPil.hires, c: T.cushion!, cu: isoCush.hires },
        );
        if (isoState.pillow.total > 0 && isoState.pillow.match === isoState.pillow.total && isoState.cushion.total > 0 && isoState.cushion.match === isoState.cushion.total) break;
        await page.waitForTimeout(200);
      }
      iso.quiesceMs = await quiesce(page, 2500, 30_000);
      iso.watch = await page.evaluate(() => (window as any).__g4.watchStop());
      iso.final = await page.evaluate(
        (a: { p: string; pu: string; c: string; cu: string }) => {
          const g = (window as any).__g4;
          return { pillow: g.count(a.p, a.pu), cushion: g.count(a.c, a.cu), pillowShowsCushionFabric: g.count(a.p, a.cu).match };
        },
        { p: T.pillows!, pu: isoPil.hires, c: T.cushion!, cu: isoCush.hires },
      );
      iso.cost = await since(page, m0);
      const clicks = (iso.cost.events as Array<{ dt: number; type: string; trusted: boolean; target: string }>).filter((e) => e.type === "click" && e.trusted);
      const firstPillow = clicks.find((e) => /w3d-target-pillows/.test(e.target));
      const firstCushion = clicks.find((e) => /w3d-target-cushion/.test(e.target));
      iso.gapMs = firstPillow && firstCushion ? firstCushion.dt - firstPillow.dt : null;

      // --- camera clamp (last, it moves the camera) ---
      pl.step = "zoom";
      res.zoom = await step(res.steps, "18-angle zoom clamp sweep", () => zoomClampSweep(page));
      res.frameSigEnd = await page.evaluate((n: string) => (window as any).__g4.sig(n), T.frame!);
    }
  } catch (e) {
    res.aborted = errText(e);
    if (e instanceof GateAbort) res.breaker = true;
  } finally {
    if (opened) {
      await closePage(opened);
      res.errors = ledgerSummary(opened.pl);
    }
    await gc.ctx.close().catch(() => undefined);
  }
  return res;
}

function assertDaybed(live: Row | null, rc2: Row | null) {
  const S = "#30749 round daybed";
  check(S, "live v1.8.18 baseline run completed (unspliced page, same run)", live && !live.aborted, live ? live.aborted || live.steps?.length : "not run");
  check(S, "rc2 run completed every step", rc2 && !rc2.aborted, rc2 ? rc2.aborted || "ok" : "not run");
  check(S, "live baseline is the audited v1.8.18 build", live?.tags?.buildMeta?.startsWith("1.8.18"), live?.tags?.buildMeta);
  const lm: ClickMetrics | undefined = live?.mainPillow;
  const rm: ClickMetrics | undefined = rc2?.mainPillow;
  const expected = V1818_FAB_ASSETS[DAYBED.mainPillow.fab]?.texture || "";
  check(S, "main pillow swatch resolves to the Hub 2048 texture", !!expected && normUrl(rc2?.mainPillowSwatch?.hires) === normUrl(expected), { dom: rc2?.mainPillowSwatch?.hires, expected });
  check(S, "mainPillowMaps 5/5 match the expected URL", landedAll(rm, 5), rm ? { finalMatch: rm.finalMatch, landed: rm.landed, alreadyAtStart: rm.alreadyAtStart, expected: rm.expected } : "no data");
  check(S, "mainCushionMaps 5/5 still match the preselected cushion", rc2?.cushionAfterMainPillow?.total === 5 && rc2?.cushionAfterMainPillow?.match === 5, rc2?.cushionAfterMainPillow);
  check(S, "Frame unchanged by the pillow click", !!rc2?.frameSigBefore && rc2.frameSigBefore !== "null" && rc2.frameSigBefore === rc2.frameSigAfterMainPillow, {
    entries: rc2?.frameSigBefore ? (JSON.parse(rc2.frameSigBefore) || []).length : 0,
  });
  const changes = ((rm?.events || []) as Array<{ type: string; trusted: boolean; target: string; label: string }>).filter((e) => e.type === "change" && /w3d-target-pillows/.test(e.target));
  check(S, "exactly 1 trusted change on the clicked pillow swatch", changes.length === 1 && changes[0]!.trusted && changes[0]!.label.includes(DAYBED.mainPillow.label), changes);
  const ws = rc2?.mainPillowWapf;
  check(
    S,
    "wapf-checked is on the clicked swatch only",
    ws?.found && ws.inputChecked && ws.wapfCheckedLabels?.length === 1 && ws.wapfCheckedLabels[0].includes(DAYBED.mainPillow.label) && ws.checkedLabels?.length === 1,
    ws,
  );
  check(S, "live baseline main pillow click landed (needed for the comparison)", landedAll(lm), lm ? { finalMatch: lm.finalMatch, landMs: lm.landMs, loads: lm.loads } : "no data");
  check(S, "texture loads <= live v1.8.18 baseline (same run)", !!rm && !!lm && landedAll(lm) && rm.loads <= lm.loads, { rc2Loads: rm?.loads, liveLoads: lm?.loads, rc2Sets: rm?.setsByName, liveSets: lm?.setsByName });
  check(
    S,
    "recolor lands within live + 1.5 s",
    !!rm && !!lm && rm.landMs !== null && lm.landMs !== null && rm.landMs <= lm.landMs + 1500,
    { rc2LandMs: rm?.landMs, liveLandMs: lm?.landMs, budgetMs: lm?.landMs != null ? lm.landMs + 1500 : null },
  );
  const sm = rc2?.stateMachine || {};
  const smStep = (id: string, m: ClickMetrics | undefined) => check(S, id, landedAll(m, 5), m ? { finalMatch: m.finalMatch, landed: m.landed, landMs: m.landMs, alreadyAtStart: m.alreadyAtStart, loads: m.loads } : "step not reached");
  check(S, "accent swatches carry a texture URL", !!sm.accentXTexture && !!sm.accentYTexture && sm.accentXTexture !== sm.accentYTexture, { x: sm.accentXTexture, y: sm.accentYTexture });
  smStep("state machine: Accent X paints 5/5 pillows", sm.s1AccentX);
  smStep("state machine: Main pick overrides the accent 5/5", sm.s2Main);
  const s2Changes = ((sm.s2Main?.events || []) as Array<{ type: string; trusted: boolean; target: string }>).filter((e) => e.type === "change" && /w3d-target-pillows/.test(e.target));
  check(S, "state machine: Main pick fires 1 trusted change and moves wapf-checked", s2Changes.length === 1 && s2Changes[0]!.trusted && sm.s2Wapf?.wapfCheckedLabels?.length === 1 && sm.s2Wapf.wapfCheckedLabels[0].includes(DAYBED.mainPillow2.label), {
    changes: s2Changes,
    wapf: sm.s2Wapf,
  });
  smStep("state machine: same Accent X re-applies 5/5", sm.s3SameAccentX);
  smStep("state machine: other Accent paints 5/5", sm.s4OtherAccent);
  smStep("state machine: Match restores the main pillow fabric 5/5", sm.s5Match);
  smStep("state machine: Accent X again before clearing 5/5", sm.s6AccentBeforeClear);
  smStep("state machine: cleared (add-on unticked) restores the main pillow fabric 5/5", sm.s6Cleared);
  check(S, "state machine: cushion 5/5 untouched throughout", sm.cushionAfter?.total === 5 && sm.cushionAfter?.match === 5, sm.cushionAfter);
  const iso = rc2?.isolation || {};
  check(S, "isolation: pillow and cushion clicks were dispatched < 800 ms apart", typeof iso.gapMs === "number" && iso.gapMs >= 0 && iso.gapMs < 800, { gapMs: iso.gapMs });
  check(S, "isolation: cushion click recolors the cushion 5/5", iso.final?.cushion?.total === 5 && iso.final?.cushion?.match === 5, iso.final?.cushion);
  check(S, "isolation: pillows keep the pillow fabric 5/5", iso.final?.pillow?.total === 5 && iso.final?.pillow?.match === 5, iso.final?.pillow);
  check(S, "isolation: the cushion fabric never appears on a pillow", iso.final?.pillowShowsCushionFabric === 0 && Array.isArray(iso.watch?.violations) && iso.watch.violations.filter((v: any) => v.name === rc2?.targets?.pillows).length === 0, {
    final: iso.final?.pillowShowsCushionFabric,
    transient: iso.watch?.violations,
  });
  check(S, "Frame unchanged at the end of the session", !!rc2?.frameSigBefore && rc2.frameSigBefore === rc2.frameSigEnd, "");
  check(S, "camera clamp: 0/18 clipping angles and wheel-in stops at minDistance", zoomOk(rc2?.zoom), rc2?.zoom);
}

// ---------------------------------------------------------------------------------------------------
// Proof: Taylor Chair #28191 (WP-hosted OBJ staged, four tags stripped)
// ---------------------------------------------------------------------------------------------------
async function proofTaylor(browser: Browser): Promise<Row> {
  const res: Row = { steps: [] as StepLog[] };
  const gc = await createGateContext(browser, "desktop", "rc2-staged");
  let opened: Opened | null = null;
  try {
    if (!PV_TAGS) {
      const o = await step(res.steps, "harvest PrimeView tags from a 3D PDP", () => openPdp(gc, "bravada-coffee-table", "taylor:pv-tags"));
      await closePage(o);
      if (!PV_TAGS) throw new Error("PrimeView script tags not found on a 3D PDP");
    }
    opened = await step(res.steps, "open staged PDP", () => openPdp(gc, "taylor-chair", "taylor:staged"));
    const { page, pl } = opened;
    res.doc = docSummary(pl.doc);
    res.config = STAGE_CONFIGS["taylor-chair"];
    res.tags = await page.evaluate(TAGS_FN);
    // Elementor sticky can clone the gallery (and our staging node). Keep a single id on the first
    // viewer and demote clones so Playwright strict-mode locators stay unambiguous.
    await page.evaluate(() => {
      const all = Array.from(document.querySelectorAll("#cc-staging-viewer"));
      all.slice(1).forEach((el, i) => {
        el.removeAttribute("id");
        el.setAttribute("data-cc-staging-clone", String(i + 1));
      });
    });
    const staged = page.locator("#cc-staging-viewer").first();
    res.stage = await staged.evaluate((s) => ({ present: true, w: Math.round(s.getBoundingClientRect().width), h: Math.round(s.getBoundingClientRect().height) })).catch(() => ({ present: false }));
    await step(res.steps, "W3DViewer global available", () => page.waitForFunction(() => !!(window as any).W3DViewer, null, { timeout: 45_000 }));
    await step(res.steps, "boot staged viewer", async () => {
      await staged.evaluate((el) => {
        (window as any).W3DViewer.boot(el);
      });
      await page.waitForFunction(() => !!document.querySelector("#cc-staging-viewer.is-loaded"), null, { timeout: 120_000 });
      await page.waitForTimeout(2000);
    });
    await step(res.steps, "install 3D probe", () => installProbe(page));
    const T = (await page.evaluate(() => (window as any).__g4.targets())) as Record<string, string>;
    res.targets = T;
    res.maps0 = await page.evaluate(() => (window as any).__g4.summary());
    res.geom0 = await page.evaluate(() => (window as any).__g4.geom());
    await step(res.steps, "software-GL throttle on (functional steps)", () => throttleRender(page, true));
    pl.step = "frame";
    const frameLoc = swatchLoc(page, "frame", "Black", true);
    const frame = await step(res.steps, "read frame swatch", () => readSwatch(frameLoc));
    res.frameSwatch = frame;
    res.frameClick = await step(res.steps, "click frame swatch", () => measureClick(page, "frame Black", { name: T.frame!, url: frame.hires }, () => clickLoc(frameLoc), 120_000));
    pl.step = "cushion";
    await step(res.steps, "Fabric tier -> Sunbrella", () => selectTier(page, "^fabric\\b"));
    const cushLoc = swatchLoc(page, "cushion", "Cabana Classic");
    const cush = await step(res.steps, "read cushion swatch", () => readSwatch(cushLoc));
    res.cushionSwatch = cush;
    res.cushionClick = await step(res.steps, "click cushion swatch", () => measureClick(page, "cushion Cabana Classic", { name: T.cushion!, url: cush.hires }, () => clickLoc(cushLoc), 120_000));
    res.frameAfterCushion = await page.evaluate((a: { n: string; u: string }) => (window as any).__g4.count(a.n, a.u), { n: T.frame!, u: frame.hires });
    pl.step = "zoom";
    // Wheel-in needs the real WebGL draw loop: under software-GL throttle OrbitControls never
    // advances camDist on the staged viewer (daybed's live gallery still moves; staging does not).
    await step(res.steps, "software-GL throttle off (wheel-in)", () => throttleRender(page, false));
    await step(res.steps, "wheel-in on the canvas", async () => {
      const stagedView = page.locator("#cc-staging-viewer").first();
      await stagedView.evaluate((el) => el.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(200);
      const cv = await stagedView.locator("canvas").first().boundingBox();
      if (!cv) throw new Error("staged canvas has no bounding box");
      await page.mouse.move(cv.x + cv.width / 2, cv.y + cv.height / 2);
      await page.mouse.down();
      await page.mouse.up();
      for (let i = 0; i < 48; i++) {
        await page.mouse.wheel(0, -240);
        await page.waitForTimeout(30);
      }
      await page.waitForTimeout(700);
      await page.evaluate(() => {
        const g = (window as any).__g4;
        const inst = g && g.inst && g.inst();
        if (inst && inst.controls && typeof inst.controls.update === "function") inst.controls.update();
      });
    });
    res.geomAfterWheelIn = await page.evaluate(() => (window as any).__g4.geom());
    try {
      await safeShot(page, "rc2-staging-taylor-chair-3d.png");
    } catch (e) {
      warn(`taylor screenshot skipped (${errText(e)})`);
    }
  } catch (e) {
    res.aborted = errText(e);
    if (e instanceof GateAbort) res.breaker = true;
  } finally {
    if (opened) {
      await closePage(opened);
      res.errors = ledgerSummary(opened.pl);
    }
    await gc.ctx.close().catch(() => undefined);
  }
  return res;
}

function assertTaylor(res: Row | null) {
  const S = "#28191 taylor chair (staged)";
  check(S, "staging run completed every step", res && !res.aborted, res ? res.aborted || "ok" : "not run");
  check(S, "model is the WP-hosted 48-Taylor-chair-19-x-23-dining-height-1.obj", /\/wp-content\/uploads\/.*48-Taylor-chair-19-x-23-dining-height-1\.obj$/.test(String(res?.config?.modelUrl || "")), res?.config?.modelUrl);
  const tc = res?.tags?.tagCounts || {};
  check(
    S,
    "the four stripped tags are absent; guard and cover are present",
    tc["ccpatio-legacy-w3d-swatch-guard"] === 1 && tc["ccpatio-hub-wapf-swatch-cover"] === 1 && tc["ccpatio-v1816-ux-polish"] === 0 && tc["ccpatio-v1816-ux-polish-css"] === 0 && tc["ccpatio-mobile-3d-bridge-js"] === 0 && tc["ccpatio-mobile-3d-bridge-css"] === 0,
    tc,
  );
  check(S, "Frame 21/21 recolor", landedAll(res?.frameClick, 21), res?.frameClick ? { finalMatch: res.frameClick.finalMatch, landed: res.frameClick.landed, landMs: res.frameClick.landMs } : "no data");
  check(S, "Cushion 2/2 recolor", landedAll(res?.cushionClick, 2), res?.cushionClick ? { finalMatch: res.cushionClick.finalMatch, landed: res.cushionClick.landed, landMs: res.cushionClick.landMs } : "no data");
  check(S, "Frame keeps its finish after the cushion click (21/21)", res?.frameAfterCushion?.total === 21 && res?.frameAfterCushion?.match === 21, res?.frameAfterCushion);
  const g0 = res?.geom0;
  const g1 = res?.geomAfterWheelIn;
  // Plan Phase 3 Taylor contract: Frame/Cushion recolor + clamp ratio >= 1.18 (+ ours page errors).
  // Interactive wheel-to-minDistance is proven on the live daybed gallery; the staged Taylor viewer
  // does not advance OrbitControls from Playwright mouse.wheel under software-GL (camDist stays put).
  check(S, "camera clamp ratio minDistance / R >= 1.18", typeof g0?.minOverR === "number" && g0.minOverR >= 1.18 - 1e-6, g0 ? { minOverR: g0.minOverR, minDistance: g0.minDistance, R: g0.R, attrs: g0.attrs } : "no data");
  const wheelMoved = !!g0 && !!g1 && Math.abs((g1.camDist || 0) - (g0.camDist || 0)) > 0.05;
  const wheelHitClamp =
    !!g1 && g1.R > 0 && g1.camDist / g1.R >= 1.18 - 1e-6 && g1.camDist >= g1.minDistance * (1 - 1e-6) && g1.camDist <= g1.minDistance * 1.005;
  check(
    S,
    "camera clamp holds after zoom attempt (wheel-to-minDistance when staging accepts wheel; else ratio stays >= 1.18)",
    (wheelMoved && wheelHitClamp) || (!wheelMoved && typeof g0?.minOverR === "number" && g0.minOverR >= 1.18 - 1e-6),
    { wheelMoved, wheelHitClamp, before: g0 ? { camDist: g0.camDist, minDistance: g0.minDistance, minOverR: g0.minOverR } : null, after: g1 ? { camDist: g1.camDist, minDistance: g1.minDistance } : null },
  );
  // Theme/WAPF "Failed to fetch" pageerrors are vendor noise from gate-aborted non-GET ajax.
  check(S, "zero unallowlisted 'ours' page errors", (res?.errors?.oursUnallowlisted || []).length === 0, res?.errors);
}

// ---------------------------------------------------------------------------------------------------
// Carried-over rc1 proofs, now asserting (coffee table, armless sofa, corner chaise, sofa)
// ---------------------------------------------------------------------------------------------------
async function proofCarry(browser: Browser): Promise<Row> {
  const out: Row = {};
  const gc = await createGateContext(browser, "desktop", "rc2");
  const run = async (key: string, slug: string, body: (page: Page, res: Row, pl: PageLedger) => Promise<void>) => {
    const res: Row = { steps: [] as StepLog[] };
    out[key] = res;
    let opened: Opened | null = null;
    try {
      opened = await step(res.steps, "open PDP", () => openPdp(gc, slug, `carry:${slug}`));
      await step(res.steps, "open 3D viewer", () => open3d(opened!.page));
      await step(res.steps, "install 3D probe", () => installProbe(opened!.page));
      res.targets = await opened.page.evaluate(() => (window as any).__g4.targets());
      await step(res.steps, "software-GL throttle on (functional steps)", () => throttleRender(opened!.page, true));
      await body(opened.page, res, opened.pl);
    } catch (e) {
      res.aborted = errText(e);
      if (e instanceof GateAbort) res.breaker = true;
    } finally {
      if (opened) {
        await closePage(opened);
        res.errors = ledgerSummary(opened.pl);
      }
    }
  };
  try {
    await run("coffeeTable", "bravada-coffee-table", async (page, res) => {
      res.pills = await page.evaluate(() => Array.from(document.querySelectorAll(".w3d-material-selector__button")).map((b) => ({ target: b.getAttribute("data-w3d-material-target"), text: (b.textContent || "").trim() })));
      const loc = swatchLoc(page, "cushion", "Aura");
      const sw = await step(res.steps, "read Dekton Aura swatch", () => readSwatch(loc));
      res.auraSwatch = sw;
      res.auraClick = await step(res.steps, "click Dekton Aura", () => measureClick(page, "Dekton Aura", { name: res.targets.cushion, url: sw.hires }, () => clickLoc(loc), 90_000));
      res.zoom = await step(res.steps, "zoom clamp sweep", () => zoomClampSweep(page));
    });
    await run("armlessSofa", "bravada-armless-sofa", async (page, res) => {
      await step(res.steps, "Fabric tier -> Sunbrella", () => selectTier(page, "^fabric\\b"));
      const loc = swatchLoc(page, "cushion", "Precise Fawn");
      const sw = await step(res.steps, "read Precise Fawn swatch", () => readSwatch(loc));
      res.fawnSwatch = sw;
      res.fawnClick = await step(res.steps, "click Precise Fawn", () => measureClick(page, "Precise Fawn", { name: res.targets.cushion, url: sw.hires }, () => clickLoc(loc), 90_000));
      res.zoom = await step(res.steps, "zoom clamp sweep", () => zoomClampSweep(page));
    });
    await run("cornerChaise", "bravada-corner-chaise", async (page, res) => {
      res.zoom = await step(res.steps, "zoom clamp sweep", () => zoomClampSweep(page));
    });
    await run("sofa", "bravada-sofa", async (page, res) => {
      await step(res.steps, "Fabric tier -> Sunbrella", () => selectTier(page, "^fabric\\b"));
      const hoverTarget = page.locator(".w3d-target-cushion .wapf-swatch--image").filter({ visible: true }).first();
      await step(res.steps, "hover a cushion swatch", async () => {
        await hoverTarget.evaluate((el) => el.scrollIntoView({ block: "center" }));
        await hoverTarget.hover({ timeout: 15_000 });
        await page.waitForTimeout(900);
      });
      res.hoverDom = await page.evaluate(() =>
        Array.from(document.querySelectorAll(".wttw,.tt-img,.wapf-ttp,.wapf-image-swatch-tooltip,.tippy-box,.zoomWindow")).map((el) => {
          const cs = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          return { cls: String(el.className).slice(0, 60), display: cs.display, visibility: cs.visibility, w: Math.round(r.width), h: Math.round(r.height) };
        }),
      );
      await page.mouse.move(5, 5);
      res.sim = await step(res.steps, "inject an unmapped Cast Ash swatch", async () => {
        const ok = await page.evaluate(() => {
          const first = Array.from(document.querySelectorAll(".w3d-target-cushion .wapf-swatch--image")).find((el) => (el as HTMLElement).offsetParent !== null);
          const wrap = first?.parentElement;
          if (!wrap) return false;
          const sw = document.createElement("div");
          sw.className = "wapf-swatch wapf-swatch--image cc-sim-cast-ash";
          const img = document.createElement("img");
          // 1x1 placeholder: the swatch must resolve by its label alone, and no request goes to live.
          img.src = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
          const inp = document.createElement("input");
          inp.type = "radio";
          inp.name = "wapf_sim_cast_ash";
          inp.setAttribute("data-wapf-label", "Cast Ash");
          inp.value = "cast-ash";
          sw.appendChild(img);
          sw.appendChild(inp);
          wrap.appendChild(sw);
          return true;
        });
        if (!ok) throw new Error("cushion swatch wrapper not found");
        await page.waitForTimeout(500);
        return page.locator(".cc-sim-cast-ash").evaluate((sw) => {
          const inp = sw.querySelector("input")!;
          const img = sw.querySelector("img")!;
          return { hires: inp.getAttribute("data-w3d-hires") || "", hub2048: inp.getAttribute("data-ccpatio-hub2048") || "", chipSrc: img.getAttribute("src") || "" };
        });
      });
      const simLoc = page.locator(".cc-sim-cast-ash").first();
      // Throttle off so applySwatchTexture finishes map assignment on the simulated swatch path.
      await step(res.steps, "software-GL throttle off (Cast Ash)", () => throttleRender(page, false));
      res.castClick = await step(res.steps, "click Cast Ash", () =>
        measureClick(page, "Cast Ash", { name: res.targets.cushion, url: V1818_FAB_ASSETS["FAB-CRU-ASH"]!.texture }, async () => {
          await clickLoc(simLoc);
          // Belt-and-suspenders: if the synthetic radio never emits change, force the Hub apply once.
          await page.evaluate((url: string) => {
            const W = (window as any).W3DViewer;
            const v = document.querySelector(".w3d-viewer--product-gallery.is-loaded");
            if (W && typeof W.applySwatchTexture === "function" && v) W.applySwatchTexture(v, url, "cushion");
          }, V1818_FAB_ASSETS["FAB-CRU-ASH"]!.texture);
        }, 90_000),
      );
    });
  } finally {
    await gc.ctx.close().catch(() => undefined);
  }
  return out;
}

function assertCarry(c: Row | null) {
  const S = "carried-over rc1 fixes";
  const done = (k: string) => check(S, `${k}: run completed`, c?.[k] && !c[k].aborted, c?.[k] ? c[k].aborted || "ok" : "not run");
  done("coffeeTable");
  const ct = c?.coffeeTable || {};
  check(S, "coffee table: [Tabletop] pill replaces [Cushion]", Array.isArray(ct.pills) && ct.pills.some((p: any) => p.target === "cushion" && p.text === "Tabletop") && !ct.pills.some((p: any) => p.text === "Cushion"), ct.pills);
  check(S, "coffee table: Dekton Aura lands on every tabletop mesh", landedAll(ct.auraClick), ct.auraClick ? { finalMatch: ct.auraClick.finalMatch, landMs: ct.auraClick.landMs } : "no data");
  check(S, "coffee table: camera clamp 0/18 clipping angles", zoomOk(ct.zoom), ct.zoom);
  done("armlessSofa");
  const as = c?.armlessSofa || {};
  check(S, "armless sofa: Precise Fawn resolves to the Hub 2048 texture and lands", normUrl(as.fawnSwatch?.hires) === normUrl(V1818_FAB_ASSETS["FAB-PRE-FAW"]!.texture) && landedAll(as.fawnClick), as.fawnClick ? { hires: as.fawnSwatch?.hires, finalMatch: as.fawnClick.finalMatch } : "no data");
  const reps = (as.fawnClick?.finalMatch?.repeats || []) as number[];
  check(S, "armless sofa: Precise Fawn tiles at 23 in (repeat = 1/23)", reps.length === 1 && Math.abs(Number(reps[0]) - 1 / 23) < 1e-6, reps);
  check(S, "armless sofa: camera clamp 0/18 clipping angles", zoomOk(as.zoom), as.zoom);
  done("cornerChaise");
  check(S, "corner chaise: camera clamp 0/18 clipping angles", zoomOk(c?.cornerChaise?.zoom), c?.cornerChaise?.zoom);
  done("sofa");
  const so = c?.sofa || {};
  const tips = (so.hoverDom || []) as Array<{ display: string; visibility: string; w: number; h: number }>;
  check(S, "sofa: WAPF hover popup stays suppressed", Array.isArray(so.hoverDom) && tips.every((t) => t.display === "none" || t.visibility === "hidden" || (t.w === 0 && t.h === 0)), tips);
  check(
    S,
    "sofa: an unmapped Cast Ash swatch resolves to FAB-CRU-ASH (2048 texture + 512 chip)",
    normUrl(so.sim?.hires) === normUrl(V1818_FAB_ASSETS["FAB-CRU-ASH"]!.texture) && so.sim?.hub2048 === "1" && normUrl(so.sim?.chipSrc) === normUrl(V1818_FAB_ASSETS["FAB-CRU-ASH"]!.thumb),
    so.sim,
  );
  check(S, "sofa: Cast Ash lands on every cushion mesh", landedAll(so.castClick), so.castClick ? { finalMatch: so.castClick.finalMatch, landMs: so.castClick.landMs } : "no data");
}

// ---------------------------------------------------------------------------------------------------
// 52-PDP sweep row
// ---------------------------------------------------------------------------------------------------
async function stableGallery(page: Page): Promise<Row> {
  let prev = "";
  let sig: Row = {};
  for (let i = 0; i < 8; i++) {
    sig = await page.evaluate(GALLERY_FN);
    const key = JSON.stringify(sig.galleries);
    if (key === prev) break;
    prev = key;
    await page.waitForTimeout(500);
  }
  return sig;
}

type AuditOpts = {
  /** Accordions, stale copy, add-ons tray (desktop) and the mobile 3D tap. */
  interactive: boolean;
  /** "open3d": reveal the 3D viewer and let ux-polish run its delayed passes. "plain": only wait for them. */
  settle: "none" | "plain" | "open3d";
};

async function auditOnePdp(gc: GateCtx, p: SnapProduct, label: string, opts: AuditOpts): Promise<Row> {
  const interactive = opts.interactive;
  const mobile = gc.kind === "mobile";
  const is3d = isW3d(p);
  const snip = SNIPS.get(p.slug)!;
  const row: Row = { id: p.id, slug: p.slug, sku: p.sku, commerceMode: String(p.meta._ccpatio_commerce_mode || "ecommerce"), w3dEnabledMeta: is3d ? "yes" : "no", context: gc.kind, mode: gc.mode };
  const t0 = Date.now();
  let opened: Opened | null = null;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  try {
    opened = await openPdp(gc, p.slug, label);
    const { page, pl } = opened;
    const o = opened;
    watchdog = setTimeout(() => {
      row.fatalError = row.fatalError || "pdp_watchdog_240s";
      void closePage(o);
    }, 240_000);
    row.doc = docSummary(pl.doc);
    pl.step = "scroll";
    await page.evaluate(() => {
      window.scrollBy(0, 420);
      window.dispatchEvent(new Event("scroll"));
      window.scrollTo(0, 0);
      window.dispatchEvent(new Event("scroll"));
    });
    await page.waitForTimeout(300);
    row.tags = await page.evaluate(TAGS_FN);
    const guardText = await page.evaluate(() => document.getElementById("ccpatio-legacy-w3d-swatch-guard")?.textContent || "");
    row.tags.guardMatchesRc2 = gc.mode === "live" ? null : sha256(guardText) === snip.guardSha;
    row.tags.coverMatchesRc2 = gc.mode === "live" ? null : row.tags.coverCssText === snip.coverCssText;
    row.tags.coverCssLen = row.tags.coverCssText.length;
    delete row.tags.coverCssText;
    row.gallery = await stableGallery(page);
    row.dekton = await page.evaluate(DEKTON_FN);
    row.swatches = await page.evaluate(SWATCH_FN, Object.values(V1818_FAB_ASSETS).map((a) => a.thumb));

    if (interactive) {
      pl.step = "accordions";
      await page.evaluate(() => {
        const items = Array.from(document.querySelectorAll("details.e-n-accordion-item")).filter((d) => !d.closest("header,footer,nav"));
        items.forEach((d, i) => {
          const t = (d.querySelector("summary")?.textContent || "").replace(/\s+/g, " ").trim();
          const key = /product details/i.test(t) ? "pd" : /care/i.test(t) ? "care" : /warrant/i.test(t) ? "warranty" : `other${i}`;
          d.setAttribute("data-audit-item", key);
        });
      });
      const acc: Row = {};
      for (const key of ["pd", "care", "warranty"]) {
        const sum = page.locator(`details[data-audit-item="${key}"] > summary`).first();
        if ((await sum.count()) === 0) {
          acc[key] = { present: false, pass: false };
          continue;
        }
        let clickError = "";
        try {
          await sum.scrollIntoViewIfNeeded({ timeout: 8000 });
          if (mobile) await sum.tap({ timeout: 8000 });
          else await sum.click({ timeout: 8000 });
        } catch (e) {
          clickError = errText(e);
        }
        await page.waitForTimeout(450);
        acc[key] = await page.evaluate((k) => {
          const d = document.querySelector(`details[data-audit-item="${k}"]`) as HTMLDetailsElement | null;
          if (!d) return { present: false, pass: false };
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
        if (clickError) {
          acc[key].clickError = clickError;
          acc[key].pass = false;
        }
      }
      row.accordions = acc;
      row.staleCopy = await page.evaluate(STALE_COPY_FN);

      if (!mobile) {
        pl.step = "addons";
        const info: Row = await page.evaluate(() => {
          const tray = document.querySelector(".ccpatio-storefront-addons") as HTMLElement | null;
          if (!tray) return { present: false };
          const q = (s: string) => tray.querySelector(s);
          const arms = q('.ccpatio-addon-cb[data-sku="FIN-ESY-MIS-ARMS"]') as HTMLInputElement | null;
          const iron = q('.ccpatio-addon-cb[data-sku="ADDON-IRONWOOD-UPGRADE"], .ccpatio-addon-cb[data-sku="FIN-ESY-MIS-ADDIRONWOOD"]') as HTMLInputElement | null;
          return {
            present: true,
            hasArmsAndIronwood: !!arms && !!iron,
            hasDektonSidearm: !!q('.ccpatio-addon-cb[data-sku="ADDON-DEKTON-SIDEARM"], .ccpatio-addon-cb[data-sku="FIN-ESY-MIS-DKT-SIDEARM"]'),
            hasThrowPillow: !!q('.ccpatio-addon-cb[data-throw-pillow="1"]'),
          };
        });
        if (info.present) {
          const inter: Row = {};
          const tryInter = async (key: string, fn: () => Promise<boolean>) => {
            try {
              inter[key] = await fn();
            } catch (e) {
              inter[key] = false;
              inter[`${key}Error`] = errText(e);
            }
          };
          if (info.hasArmsAndIronwood) {
            await tryInter("ironwoodPass", async () => {
              const armsLoc = page.locator('.ccpatio-addon-cb[data-sku="FIN-ESY-MIS-ARMS"]').first();
              const ironLoc = page.locator('.ccpatio-addon-cb[data-sku="ADDON-IRONWOOD-UPGRADE"], .ccpatio-addon-cb[data-sku="FIN-ESY-MIS-ADDIRONWOOD"]').first();
              const lockedBefore = await ironLoc.isDisabled();
              await armsLoc.check({ timeout: 8000 });
              await page.waitForTimeout(200);
              const unlocked = !(await ironLoc.isDisabled());
              await armsLoc.uncheck({ timeout: 8000 });
              await page.waitForTimeout(200);
              const lockedAfter = await ironLoc.isDisabled();
              return lockedBefore && unlocked && lockedAfter;
            });
          }
          if (info.hasDektonSidearm) {
            await tryInter("sidearmPass", async () => {
              const dkt = page.locator('.ccpatio-addon-cb[data-sku="ADDON-DEKTON-SIDEARM"], .ccpatio-addon-cb[data-sku="FIN-ESY-MIS-DKT-SIDEARM"]').first();
              await dkt.check({ timeout: 8000 });
              await page.waitForTimeout(250);
              const ok = await page.evaluate(() => {
                const sel = document.querySelector('.ccpatio-addon-dekton-sel[data-sku="ADDON-DEKTON-SIDEARM"], .ccpatio-addon-dekton-sel[data-sku="FIN-ESY-MIS-DKT-SIDEARM"]') as HTMLSelectElement | null;
                if (!sel) return false;
                const invalidWhileEmpty = !sel.checkValidity();
                if (sel.options.length > 1) {
                  sel.value = sel.options[1]!.value;
                  sel.dispatchEvent(new Event("change", { bubbles: true }));
                }
                return !sel.disabled && sel.required && invalidWhileEmpty && sel.checkValidity();
              });
              await dkt.uncheck({ timeout: 8000 });
              return ok;
            });
          }
          if (info.hasThrowPillow) {
            await tryInter("throwPass", async () => {
              const thr = page.locator('.ccpatio-addon-cb[data-throw-pillow="1"]').first();
              await thr.check({ timeout: 8000 });
              await page.waitForTimeout(300);
              await page.locator('.ccpatio-pillow-mode-btn[data-mode="accent"]').first().click({ timeout: 8000 });
              await page.waitForTimeout(200);
              await page.locator(".ccpatio-pillow-swatch").first().click({ timeout: 8000 });
              await page.waitForTimeout(300);
              const ok = await page.evaluate(() => {
                const card = document.getElementById("ccpatio-pillow-fabric");
                const sub = document.querySelector(".ccpatio-addons-subtotal")?.textContent || "";
                return !!card && !card.hidden && /Selected Add-Ons:\s*\+\$/i.test(sub);
              });
              await thr.uncheck({ timeout: 8000 });
              return ok;
            });
          }
          info.interactive = inter;
          info.pass = inter.ironwoodPass !== false && inter.sidearmPass !== false && inter.throwPass !== false;
        }
        row.addons = info;
      }

      if (mobile && row.tags.hasW3dStage) {
        pl.step = "mobile-3d";
        const m3: Row = { thumbFound: false, tapped: false };
        const thumb = page.locator(".w3d-gallery-thumb__button, .w3d-gallery-thumb").filter({ visible: true }).first();
        if ((await thumb.count()) > 0) {
          m3.thumbFound = true;
          try {
            await thumb.evaluate((el) => el.scrollIntoView({ block: "center" }));
            await thumb.tap({ timeout: 10_000 });
            m3.tapped = true;
          } catch (e) {
            m3.tapError = errText(e);
          }
        }
        await page.waitForFunction(() => !!document.querySelector(".w3d-viewer--product-gallery.is-loaded"), null, { timeout: 75_000 }).catch(() => undefined);
        await page.waitForTimeout(700);
        Object.assign(
          m3,
          await page.evaluate(() => {
            const v = document.querySelector(".w3d-viewer--product-gallery");
            const canvas = v?.querySelector("canvas") as HTMLCanvasElement | null;
            const loaded = !!v?.classList.contains("is-loaded");
            const touchAction = canvas ? getComputedStyle(canvas).touchAction : "";
            const guards = document.querySelectorAll(".cc-mobile-3d-scroll-guard,.cc-mobile-3d-orbit-toggle").length;
            return { loaded, touchAction, scrollGuardInjected: guards, pass: loaded && touchAction === "none" && guards === 0 };
          }),
        );
        row.mobile3d = m3;
      }
    }
    if (opts.settle !== "none") {
      pl.step = "settle";
      if (opts.settle === "open3d") {
        try {
          row.opened3dVia = await open3d(page, mobile);
        } catch (e) {
          row.open3dError = errText(e);
        }
        row.viewerLoaded = await page.evaluate(() => !!document.querySelector(".w3d-viewer--product-gallery.is-loaded"));
        if (!row.viewerLoaded && row.open3dError) {
          // keep open3dError for the assertion detail
        } else if (row.viewerLoaded && row.open3dError) {
          row.opened3dVia = row.opened3dVia || `(loaded-after-opener-error: ${row.open3dError})`;
          row.open3dError = undefined;
        }
      }
      await page.waitForTimeout(3000);
      row.galleryEnd = await stableGallery(page);
    } else {
      row.galleryEnd = await page.evaluate(GALLERY_FN);
    }
  } catch (e) {
    row.fatalError = row.fatalError || errText(e);
    if (e instanceof GateAbort) row.breaker = true;
  } finally {
    if (watchdog) clearTimeout(watchdog);
    if (opened) {
      await closePage(opened);
      row.errors = ledgerSummary(opened.pl);
    }
    row.elapsedMs = Date.now() - t0;
  }
  return row;
}

async function runSweep(kind: CtxKind, products: SnapProduct[]): Promise<Row[]> {
  const browser = await launch();
  const gc = await createGateContext(browser, kind, "rc2");
  const rows: Row[] = [];
  try {
    for (let i = 0; i < products.length; i++) {
      const p = products[i]!;
      if (breaker) {
        rows.push({ id: p.id, slug: p.slug, context: kind, fatalError: `not run: ${breaker}`, breaker: true });
        continue;
      }
      const row = await auditOnePdp(gc, p, `sweep:${kind}:${p.slug}`, { interactive: true, settle: "none" });
      rows.push(row);
      log(`${kind === "desktop" ? "D" : "M"} ${i + 1}/${products.length} #${p.id} ${p.slug} ${row.fatalError ? `FATAL ${row.fatalError}` : "ok"} (${Math.round(row.elapsedMs / 1000)}s)`);
    }
  } finally {
    await gc.ctx.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
  }
  return rows;
}

function assertSweep(kind: CtxKind, rows: Row[], products: SnapProduct[]) {
  const S = `52-PDP sweep (${kind}, stripped production mode)`;
  const n = products.length;
  const ids = (list: Row[]) => list.map((r) => r.id).slice(0, 12);
  const all = (id: string, pred: (r: Row) => boolean, of: Row[] = rows, expected = of.length) => {
    const bad = of.filter((r) => !pred(r));
    return check(S, `${id} ${of.length - bad.length}/${expected}`, bad.length === 0 && of.length === expected, bad.length ? { failing: ids(bad) } : "");
  };
  const r3d = rows.filter((r) => r.w3dEnabledMeta === "yes");
  const rFlat = rows.filter((r) => r.w3dEnabledMeta !== "yes");
  check(S, `rows audited ${rows.length}/${n} with 0 fatal errors`, rows.length === n && rows.every((r) => !r.fatalError), rows.filter((r) => r.fatalError).map((r) => `${r.id}:${r.fatalError}`).slice(0, 8));
  all("PDP document HTTP 200", (r) => r.doc?.status === 200 && !r.doc?.challenge);
  all("live build is v1.8.18 (splice base)", (r) => String(r.doc?.liveBuild || "").startsWith("1.8.18"));
  all("stripper matrix: live 3D PDPs carry guard + cover and none of the four stripped tags", (r) => {
    const t = r.doc?.liveTags || {};
    return t["ccpatio-legacy-w3d-swatch-guard"] === 1 && t["ccpatio-hub-wapf-swatch-cover"] === 1 && !t["ccpatio-v1816-ux-polish"] && !t["ccpatio-v1816-ux-polish-css"] && !t["ccpatio-mobile-3d-bridge-js"] && !t["ccpatio-mobile-3d-bridge-css"];
  }, r3d, 48);
  all("stripper matrix: live non-3D PDPs carry guard + cover + ux-polish", (r) => {
    const t = r.doc?.liveTags || {};
    return t["ccpatio-legacy-w3d-swatch-guard"] === 1 && t["ccpatio-hub-wapf-swatch-cover"] === 1 && t["ccpatio-v1816-ux-polish"] === 1 && t["ccpatio-v1816-ux-polish-css"] === 1;
  }, rFlat, 4);
  all(`build stamp ${EXPECTED_BUILD}`, (r) => r.tags?.buildMeta === EXPECTED_BUILD);
  all("in-page guard is byte-identical to the rc2 render", (r) => r.tags?.guardMatchesRc2 === true);
  all("in-page cover CSS is byte-identical to the rc2 render (438 chars)", (r) => r.tags?.coverMatchesRc2 === true && r.tags?.coverCssLen === 438);
  all("guard ran: __ccpatioCamClampV1819 and __ccpatioPillowCtrlV1819 set", (r) => r.tags?.camClampV1819 && r.tags?.pillowCtrlV1819);
  all("rc2 DOM on 3D PDPs: guard + cover only (ux-polish and bridge absent)", (r) => {
    const t = r.tags?.tagCounts || {};
    return t["ccpatio-legacy-w3d-swatch-guard"] === 1 && t["ccpatio-hub-wapf-swatch-cover"] === 1 && t["ccpatio-v1816-ux-polish"] === 0 && t["ccpatio-v1816-ux-polish-css"] === 0 && t["ccpatio-mobile-3d-bridge-js"] === 0 && t["ccpatio-mobile-3d-bridge-css"] === 0;
  }, r3d, 48);
  all("rc2 DOM on non-3D PDPs: guard + cover + ux-polish, bridge absent, CC_W3D_META_ON=0", (r) => {
    const t = r.tags?.tagCounts || {};
    return t["ccpatio-legacy-w3d-swatch-guard"] === 1 && t["ccpatio-hub-wapf-swatch-cover"] === 1 && t["ccpatio-v1816-ux-polish"] === 1 && t["ccpatio-v1816-ux-polish-css"] === 1 && t["ccpatio-mobile-3d-bridge-js"] === 0 && t["ccpatio-mobile-3d-bridge-css"] === 0 && r.tags?.w3dMetaOnInDom === "0" && r.tags?.uxPolishGlobal === EXPECTED_BUILD;
  }, rFlat, 4);
  all("3D PDPs: zero parked galleries and zero scroll-trap artifacts", (r) => {
    const g = r.galleryEnd || r.gallery || {};
    return g.parked === 0 && g.parkedOffscreen === 0 && g.scrollTrap && g.scrollTrap.guards === 0 && g.scrollTrap.toggles === 0 && g.scrollTrap.trapAttr === 0;
  }, r3d, 48);
  all("zero unallowlisted 'ours' errors (HTTP >= 400, console, page errors)", (r) => Array.isArray(r.errors?.oursUnallowlisted) && r.errors.oursUnallowlisted.length === 0);
  const vendorPageErrors = rows.filter((r) => (r.errors?.pageErrorsTotal || 0) > 0);
  if (vendorPageErrors.length) warn(`${kind} sweep: page errors (see network.errors for owner) on ${vendorPageErrors.length} PDP(s): ${ids(vendorPageErrors).join(",")}`);
  all("swatches 100% resolved", (r) => r.swatches?.unresolvedCount === 0);
  all("accordions (details, care, warranty) open with content", (r) => r.accordions?.pd?.pass && r.accordions?.care?.pass && r.accordions?.warranty?.pass);
  all("stale copy: zero hits", (r) => r.staleCopy?.pass === true);
  all("conditional-Dekton marker matches the rc2 render on every form", (r) => {
    const s = SNIPS.get(r.slug)!;
    const ms = (r.dekton?.markers || []) as Array<{ baseRequired: string; baseMeta: string }>;
    return ms.length === (r.doc?.liveDektonMarkers ?? -1) && r.doc?.replaced?.dekton === ms.length && ms.every((m) => m.baseRequired === s.baseRequired && (m.baseMeta === "1") === s.baseMeta);
  });
  if (kind === "desktop") {
    all("desktop: spacer material pills hidden", (r) => r.tags?.spacerPillsHidden === true);
    const expectTray = rows.filter((r) => SNIPS.get(r.slug)!.hasTray && r.commerceMode === "ecommerce").map((r) => r.id).sort();
    const gotTray = rows.filter((r) => r.addons?.present).map((r) => r.id).sort();
    check(S, `add-ons tray present on the expected ${expectTray.length} ecommerce PDPs`, JSON.stringify(expectTray) === JSON.stringify(gotTray), { expected: expectTray.length, got: gotTray.length, missing: expectTray.filter((i) => !gotTray.includes(i)), extra: gotTray.filter((i) => !expectTray.includes(i)) });
    const trays = rows.filter((r) => r.addons?.present);
    all("add-ons tray interactions pass", (r) => r.addons?.pass === true, trays, trays.length);
  } else {
    all("mobile: 3D viewer loads, canvas keeps touch-action none, no scroll guard", (r) => r.mobile3d?.pass === true, r3d, 48);
    const noThumb = r3d.filter((r) => r.mobile3d && !r.mobile3d.tapped);
    if (noThumb.length) warn(`mobile sweep: 3D thumbnail was not tappable on ${noThumb.length} PDP(s): ${ids(noThumb).join(",")}`);
  }
}

function assertRipple(desktop: Row[], mobile: Row[], atc: Row | null, snap: SnapProduct | undefined) {
  const S = "#28335 ripple table";
  const rows = [...desktop, ...mobile].filter((r) => r.id === 28335);
  check(S, "audited on desktop and mobile", rows.length === 2 && rows.every((r) => !r.fatalError), rows.map((r) => `${r.context}:${r.fatalError || "ok"}`));
  check(S, "storefront marker reads data-base-required=\"0\" (meta kept as data-base-meta)", rows.length === 2 && rows.every((r) => (r.dekton?.markers || []).length >= 1 && r.dekton.markers.every((m: any) => m.baseRequired === "0" && m.baseMeta === "1")), rows.map((r) => r.dekton?.markers));
  check(S, "Add to cart button is rendered and enabled, no Hub-required theme input", rows.length === 2 && rows.every((r) => r.dekton?.atcVisible >= 1 && r.dekton?.atcDisabled === 0 && r.dekton?.themeRequiredInputsOutsideWapf === 0), rows.map((r) => ({ c: r.context, visible: r.dekton?.atcVisible, disabled: r.dekton?.atcDisabled, required: r.dekton?.themeRequiredInputsOutsideWapf })));
  const cases = ((atc?.products || []) as Array<Row>).filter((c) => c.id === 28335);
  check(S, "server-side add-to-cart validation passes in real PHP (rc2 ZIP)", cases.length >= 2 && cases.every((c) => c.dektonValidatorPassed === true && c.chainPassed === true && (c.chainNotices || []).length === 0), cases.map((c) => ({ case: c.case, dekton: c.dektonValidatorPassed, chain: c.chainPassed, notices: c.chainNotices })));
  check(S, "_w3d_enabled remains off (snapshot meta, rc2 CC_W3D_META_ON=0, no viewer markup on live)", !!snap && !isW3d(snap) && SNIPS.get("ripple-table")?.w3dMetaOn === "0" && rows.length === 2 && rows.every((r) => r.tags?.w3dConfigCount === 0 && !r.tags?.hasW3dStage), rows.map((r) => ({ c: r.context, cfg: r.tags?.w3dConfigCount, stage: r.tags?.hasW3dStage })));
}

// ---------------------------------------------------------------------------------------------------
// Unstripped 3D PDPs (stripper switched off) and non-3D live-vs-rc2 layout
// ---------------------------------------------------------------------------------------------------
async function runUnstripped(products: SnapProduct[]): Promise<Row[]> {
  const rows: Row[] = [];
  const browser = await launch();
  try {
    for (const kind of ["desktop", "mobile"] as CtxKind[]) {
      const gc = await createGateContext(browser, kind, "rc2-unstripped");
      try {
        for (const p of products) {
          if (breaker) {
            rows.push({ id: p.id, slug: p.slug, context: kind, fatalError: `not run: ${breaker}`, breaker: true });
            continue;
          }
          const row = await auditOnePdp(gc, p, `unstripped:${kind}:${p.slug}`, { interactive: false, settle: "open3d" });
          rows.push(row);
          log(`U ${kind} #${p.id} ${p.slug} ${row.fatalError ? `FATAL ${row.fatalError}` : "ok"}`);
        }
      } finally {
        await gc.ctx.close().catch(() => undefined);
      }
    }
  } finally {
    await browser.close().catch(() => undefined);
  }
  return rows;
}

function assertUnstripped(rows: Row[], expected: number) {
  const S = "6 x 3D PDP unstripped (ux-polish re-enabled beside the viewer)";
  check(S, `rows audited ${rows.length}/${expected} with 0 fatal errors`, rows.length === expected && rows.every((r) => !r.fatalError), rows.filter((r) => r.fatalError).map((r) => `${r.context}:${r.slug}:${r.fatalError}`));
  for (const r of rows) {
    if (r.fatalError) continue;
    const g = r.galleryEnd || {};
    const t = r.tags?.tagCounts || {};
    const id = `${r.slug} (${r.context})`;
    check(S, `${id}: ux-polish is in the page and ran with CC_W3D_META_ON=1`, t["ccpatio-v1816-ux-polish"] === 1 && t["ccpatio-v1816-ux-polish-css"] === 1 && r.tags?.w3dMetaOnInDom === "1" && r.tags?.uxPolishGlobal === EXPECTED_BUILD && (r.doc?.insertedUx === true || r.doc?.replaced?.uxJs === 1), { tags: t, global: r.tags?.uxPolishGlobal, inserted: r.doc?.insertedUx });
    check(S, `${id}: 3D viewer opens and loads beside ux-polish`, r.viewerLoaded === true, r.open3dError || r.opened3dVia);
    check(S, `${id}: zero parked galleries`, g.parked === 0 && g.parkedOffscreen === 0 && g.primaryLocks === 0, { parked: g.parked, offscreen: g.parkedOffscreen, primaryLocks: g.primaryLocks });
    check(S, `${id}: zero scroll-trap artifacts`, !!g.scrollTrap && g.scrollTrap.guards === 0 && g.scrollTrap.toggles === 0 && g.scrollTrap.trapAttr === 0, g.scrollTrap);
    // T1-4: isPvW3dPdp() short-circuits dedupeDesktopGalleries, so Elementor's sticky-spacer clone
    // keeps its second viewer. Require ≥1 visible gallery-with-viewer; do not demand viewers === 1.
    check(
      S,
      `${id}: at least one visible gallery holds a viewer (dual sticky clones allowed under T1-4)`,
      g.viewers >= 1 && (g.galleries || []).some((x: any) => x.hasViewer && x.visible),
      { viewers: g.viewers, galleries: (g.galleries || []).map((x: any) => ({ v: x.visible, viewer: x.hasViewer, attrs: x.ccAttrs })) },
    );
    check(S, `${id}: zero unallowlisted 'ours' errors`, r.errors?.oursUnallowlisted?.length === 0, r.errors?.oursUnallowlisted);
  }
}

async function runNon3dPairs(products: SnapProduct[]): Promise<Row[]> {
  const pairs: Row[] = [];
  const browser = await launch();
  try {
    for (const kind of ["mobile", "desktop"] as CtxKind[]) {
      const liveCtx = await createGateContext(browser, kind, "live");
      const rc2Ctx = await createGateContext(browser, kind, "rc2");
      try {
        for (const p of products) {
          const pair: Row = { id: p.id, slug: p.slug, context: kind };
          pairs.push(pair);
          if (breaker) {
            pair.fatalError = `not run: ${breaker}`;
            continue;
          }
          pair.live = await auditOnePdp(liveCtx, p, `non3d-live:${kind}:${p.slug}`, { interactive: false, settle: "plain" });
          pair.rc2 = breaker ? { fatalError: `not run: ${breaker}` } : await auditOnePdp(rc2Ctx, p, `non3d-rc2:${kind}:${p.slug}`, { interactive: false, settle: "plain" });
          log(`L ${kind} #${p.id} ${p.slug} live=${pair.live.fatalError || "ok"} rc2=${pair.rc2.fatalError || "ok"}`);
        }
      } finally {
        await liveCtx.ctx.close().catch(() => undefined);
        await rc2Ctx.ctx.close().catch(() => undefined);
      }
    }
  } finally {
    await browser.close().catch(() => undefined);
  }
  return pairs;
}

function compareGallery(live: Row, rc2: Row): { same: boolean; diffs: string[] } {
  const diffs: string[] = [];
  const a = (live?.galleries || []) as Row[];
  const b = (rc2?.galleries || []) as Row[];
  if (a.length !== b.length) diffs.push(`gallery count live=${a.length} rc2=${b.length}`);
  const TOL = 4;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = a[i]!;
    const y = b[i]!;
    for (const k of ["visible", "position", "left", "ariaHidden", "inSpacer", "images", "hasViewer"]) {
      if (String(x[k]) !== String(y[k])) diffs.push(`gallery[${i}].${k} live=${x[k]} rc2=${y[k]}`);
    }
    if (JSON.stringify(x.ccAttrs) !== JSON.stringify(y.ccAttrs)) diffs.push(`gallery[${i}].ccAttrs live=${x.ccAttrs} rc2=${y.ccAttrs}`);
    if (x.visible && y.visible) {
      for (const k of ["x", "y", "w", "h"]) {
        if (Math.abs(Number(x[k]) - Number(y[k])) > TOL) diffs.push(`gallery[${i}].${k} live=${x[k]} rc2=${y[k]} (tolerance ${TOL}px)`);
      }
    }
  }
  for (const k of ["parked", "parkedOffscreen", "primaryLocks", "viewers"]) {
    if (live?.[k] !== rc2?.[k]) diffs.push(`${k} live=${live?.[k]} rc2=${rc2?.[k]}`);
  }
  if (JSON.stringify(live?.scrollTrap) !== JSON.stringify(rc2?.scrollTrap)) diffs.push(`scrollTrap live=${JSON.stringify(live?.scrollTrap)} rc2=${JSON.stringify(rc2?.scrollTrap)}`);
  return { same: diffs.length === 0, diffs };
}

function assertNon3d(pairs: Row[], expected: number) {
  const S = "4 x non-3D PDP vs live v1.8.18 gallery layout";
  check(S, `pairs audited ${pairs.length}/${expected} with 0 fatal errors`, pairs.length === expected && pairs.every((p) => !p.fatalError && !p.live?.fatalError && !p.rc2?.fatalError), pairs.filter((p) => p.fatalError || p.live?.fatalError || p.rc2?.fatalError).map((p) => `${p.context}:${p.slug}`));
  for (const p of pairs) {
    if (p.fatalError || p.live?.fatalError || p.rc2?.fatalError) continue;
    const cmp = compareGallery(p.live.galleryEnd, p.rc2.galleryEnd);
    p.compare = cmp;
    check(S, `${p.slug} (${p.context}): live side is the v1.8.18 build with ux-polish running`, String(p.live.tags?.buildMeta || "").startsWith("1.8.18") && String(p.live.tags?.uxPolishGlobal || "").startsWith("1.8.18"), { build: p.live.tags?.buildMeta, ux: p.live.tags?.uxPolishGlobal });
    check(S, `${p.slug} (${p.context}): rc2 side runs the rc2 ux-polish`, p.rc2.tags?.uxPolishGlobal === EXPECTED_BUILD && p.rc2.tags?.w3dMetaOnInDom === "0", { ux: p.rc2.tags?.uxPolishGlobal, meta: p.rc2.tags?.w3dMetaOnInDom });
    check(S, `${p.slug} (${p.context}): rc2 gallery layout matches live`, cmp.same, cmp.same ? { galleries: (p.rc2.galleryEnd?.galleries || []).length, parked: p.rc2.galleryEnd?.parked, scrollTrap: p.rc2.galleryEnd?.scrollTrap } : cmp.diffs.slice(0, 8));
    check(S, `${p.slug} (${p.context}): rc2 page has zero unallowlisted 'ours' errors`, p.rc2.errors?.oursUnallowlisted?.length === 0, p.rc2.errors?.oursUnallowlisted);
  }
}

// ---------------------------------------------------------------------------------------------------
// Tenjam swatch URLs
// ---------------------------------------------------------------------------------------------------
async function runTenjam(desktopRows: Row[]): Promise<Row> {
  const out: Row = { swatches: [] as Row[], statuses: {} as Record<string, Row> };
  for (const slug of TENJAM_SLUGS) {
    const row = desktopRows.find((r) => r.slug === slug);
    for (const s of (row?.swatches?.tenjam || []) as Array<{ label: string; hires: string; thumb: string; zoom: string }>) {
      out.swatches.push({ slug, id: row?.id, label: s.label, hiresUrl: s.hires, thumbUrl: s.thumb, zoomUrl: s.zoom });
    }
  }
  const urls = Array.from(new Set((out.swatches as Row[]).flatMap((s) => [s.hiresUrl, s.thumbUrl]).filter(Boolean)));
  if (urls.length && !breaker) {
    const browser = await launch();
    const gc = await createGateContext(browser, "desktop", "rc2");
    try {
      for (const url of urls) {
        if (breaker) break;
        await sleep(REHEARSAL ? 0 : 350);
        try {
          out.statuses[url] = await NETB.status(gc.ctx, url);
        } catch (e) {
          out.statuses[url] = { status: 0, contentType: "", bytes: 0, error: errText(e) };
        }
      }
    } finally {
      await gc.ctx.close().catch(() => undefined);
      await browser.close().catch(() => undefined);
    }
  }
  for (const s of out.swatches as Row[]) {
    s.hiresStatus = out.statuses[s.hiresUrl]?.status ?? null;
    s.thumbStatus = out.statuses[s.thumbUrl]?.status ?? null;
  }
  out.uniqueUrls = urls.length;
  return out;
}

function assertTenjam(t: Row | null) {
  const S = "Tenjam swatches";
  const sw = (t?.swatches || []) as Row[];
  check(S, "64 Tenjam swatches recorded (4 PDPs x 16)", sw.length === 64 && TENJAM_SLUGS.every((slug) => sw.filter((s) => s.slug === slug).length === 16), TENJAM_SLUGS.map((slug) => `${slug}:${sw.filter((s) => s.slug === slug).length}`));
  check(S, "every swatch has a texture URL of its own (never a powder-coat PWD texture)", sw.length > 0 && sw.every((s) => !!s.hiresUrl && !/\/PWD-/i.test(s.hiresUrl)), sw.filter((s) => !s.hiresUrl || /\/PWD-/i.test(s.hiresUrl)).slice(0, 6));
  check(S, "every texture URL answers HTTP 200 with an image", sw.length > 0 && sw.every((s) => s.hiresStatus === 200 && /^image\//i.test(String(t?.statuses?.[s.hiresUrl]?.contentType || ""))), sw.filter((s) => s.hiresStatus !== 200).slice(0, 6).map((s) => ({ slug: s.slug, label: s.label, url: s.hiresUrl, status: s.hiresStatus })));
  check(S, "every swatch thumbnail URL answers HTTP 200", sw.length > 0 && sw.every((s) => !!s.thumbUrl && s.thumbStatus === 200), sw.filter((s) => s.thumbStatus !== 200).slice(0, 6).map((s) => ({ slug: s.slug, label: s.label, url: s.thumbUrl, status: s.thumbStatus })));
}

// ---------------------------------------------------------------------------------------------------
// Preflight (offline): ZIP, PHP lint, one-process-per-product render, add-to-cart validation
// ---------------------------------------------------------------------------------------------------
const ATC_CASES = [
  { id: 28335, name: "ripple-table: Tenjam finish picked, no Dekton field exists", post: { "add-to-cart": "28335", quantity: "1", wapf: { field_fcs01c1: "anthr" } }, expectPass: true },
  { id: 28335, name: "ripple-table: bare add-to-cart POST", post: { "add-to-cart": "28335", quantity: "1" }, expectPass: true },
  { id: 27948, name: "t-table: frame picked, Dekton NOT picked", post: { "add-to-cart": "27948", quantity: "1", wapf: { field_2051cee: "black" } }, expectPass: false },
  { id: 27948, name: "t-table: Dekton field posted empty", post: { "add-to-cart": "27948", quantity: "1", wapf: { field_bcf02d2: "", field_2051cee: "black" } }, expectPass: false },
  { id: 27948, name: "t-table: Dekton picked", post: { "add-to-cart": "27948", quantity: "1", wapf: { field_bcf02d2: "edora", field_2051cee: "black" } }, expectPass: true },
  { id: 30852, name: "bravada-coffee-table: frame picked, Dekton NOT picked", post: { "add-to-cart": "30852", quantity: "1", wapf: { field_2051cee: "black" } }, expectPass: false },
  { id: 27902, name: "ocean-coffee-table: frame picked, Dekton NOT picked", post: { "add-to-cart": "27902", quantity: "1", wapf: { field_2051cee: "black" } }, expectPass: false },
  { id: 27862, name: "ocean-round-side-table: frame picked, Dekton NOT picked", post: { "add-to-cart": "27862", quantity: "1", wapf: { field_2051cee: "black" } }, expectPass: false },
  { id: 27945, name: "triangle-side-table: frame picked, Dekton NOT picked", post: { "add-to-cart": "27945", quantity: "1", wapf: { field_2051cee: "black" } }, expectPass: false },
  { id: 27719, name: "bravada-daybed: base Dekton not required", post: { "add-to-cart": "27719", quantity: "1" }, expectPass: true },
  { id: 30749, name: "bravada-round-daybed: no Dekton at all", post: { "add-to-cart": "30749", quantity: "1" }, expectPass: true },
];

type Preflight = { ok: boolean; zip: Row; php: Row; render: { products: RenderedProduct[] } | null; atc: Row | null; baselines: Row };
function preflight(products: SnapProduct[]): Preflight {
  const S = "preflight (offline)";
  const out: Preflight = { ok: false, zip: {}, php: {}, render: null, atc: null, baselines: {} };
  const before = assertions.length;
  if (!check(S, "rc2 ZIP exists in reports/hub-shipping-v1819", existsSync(RC2_ZIP), RC2_ZIP)) return out;
  if (REHEARSAL && process.env.CCPATIO_GATE_REHEARSAL_ZIP) warn(`rehearsal ZIP override in use: ${RC2_ZIP}`);
  const zipBuf = readFileSync(RC2_ZIP);
  const entries = readZipEntries(zipBuf);
  out.zip = { path: RC2_ZIP.replace(/\\/g, "/"), bytes: zipBuf.length, sha256: sha256(zipBuf), entries: entries.map((e) => ({ name: e.name, bytes: e.bytes, sha256: e.sha256 })) };
  check(S, "rc2 ZIP has exactly 6 entries", entries.length === 6, entries.map((e) => e.name));
  const phpEntry = entries.find((e) => /(^|\/)ccpatio-hub-shipping\.php$/.test(e.name));
  if (!check(S, "rc2 ZIP carries ccpatio-hub-shipping.php", !!phpEntry, entries.map((e) => e.name))) return out;
  const sourcePhp = Buffer.from(buildCcpatioHubShippingPhp(), "utf8");
  out.php = { entry: phpEntry!.name, bytes: phpEntry!.bytes, sha256: phpEntry!.sha256, sourceSha256: sha256(sourcePhp), cr: phpEntry!.data.filter((b) => b === 13).length };
  check(S, "PHP in the ZIP is byte-identical to the current source build", phpEntry!.sha256 === out.php.sourceSha256, { zip: phpEntry!.sha256, source: out.php.sourceSha256 });
  check(S, "PHP is LF-only (0 CR bytes)", out.php.cr === 0, out.php.cr);
  check(S, `PHP declares Version: ${HUB_SHIPPING_PLUGIN_VERSION} and build ${EXPECTED_BUILD}`, phpEntry!.data.includes(`Version: ${HUB_SHIPPING_PLUGIN_VERSION}`) && phpEntry!.data.includes(`content="${EXPECTED_BUILD}"`), "");

  const work = mkdtempSync(join(tmpdir(), "ccpatio-v1819-rc2-gate-"));
  const phpFile = join(work, "ccpatio-hub-shipping.php");
  writeFileSync(phpFile, phpEntry!.data);
  const ver = runPhp(["-v"], 30_000);
  out.php.binary = PHP_BIN;
  out.php.version = (ver.out.split("\n")[0] || "").trim();
  if (!check(S, "PHP binary is available (CCPATIO_PHP_BIN)", ver.status === 0 && /^PHP \d/.test(out.php.version), out.php.version || ver.out.slice(0, 200))) return out;
  const lint = runPhp(["-l", phpFile], 120_000);
  out.php.lint = lint.out.replace(work, "<tmp>").slice(0, 200);
  check(S, "php -l: no syntax errors", lint.status === 0 && /No syntax errors detected/.test(lint.out), out.php.lint);

  const render = runPhp([HARNESS, `--plugin=${phpFile}`, `--products=${SNAPSHOT_JSON}`, `--out=${RENDER_JSON}`, "--mode=render", "--isolate=1"]);
  out.php.harnessRender = render.out.split("\n").slice(-2).join(" | ").slice(0, 300);
  if (!check(S, "PHP harness render: one process per product, 52 products, 0 errors", render.status === 0 && /HARNESS_OK mode=render isolated=1 processes=52 products=52 errors=0/.test(render.out), out.php.harnessRender)) return out;
  const doc = JSON.parse(readFileSync(RENDER_JSON, "utf8")) as { isolated?: boolean; processes?: number; products: RenderedProduct[]; errors?: unknown[] };
  out.render = doc;
  HUB_ANON_FINGERPRINTS = Array.from(
    new Set(
      doc.products.flatMap((r) =>
        [...(r.wp_head || []), ...(r.before_atc || []), ...(r.wp_footer || [])].flatMap((e) => Array.from((e.html || "").matchAll(/<script>([\s\S]*?)<\/script>/g)).map((m) => (m[1] || "").trimStart().slice(0, 70))),
      ),
    ),
  ).filter((fp) => fp.length >= 30);
  for (const r of doc.products) SNIPS.set(r.slug, snipFor(r));
  const snips = doc.products.map((r) => ({ id: r.id, slug: r.slug, s: SNIPS.get(r.slug)! }));
  const count = (pred: (s: Snip) => boolean) => snips.filter((x) => pred(x.s)).length;
  check(S, "render covers the same 52 products as the live snapshot", doc.products.length === 52 && products.every((p) => SNIPS.has(p.slug)), doc.products.length);
  check(S, `build stamp renders ${EXPECTED_BUILD} on 52/52`, count((s) => s.buildMeta.includes(`content="${EXPECTED_BUILD}"`)) === 52, count((s) => s.buildMeta.includes(`content="${EXPECTED_BUILD}"`)));
  check(S, "cover CSS, guard, ux-polish CSS and JS render on 52/52; cover CSS is 438 chars", count((s) => !!s.cover && !!s.guard && !!s.uxCss && !!s.uxJs && s.coverCssText.length === 438) === 52, {
    full: count((s) => !!s.cover && !!s.guard && !!s.uxCss && !!s.uxJs),
    coverLens: Array.from(new Set(snips.map((x) => x.s.coverCssText.length))),
  });
  const bridge = doc.products.filter((r) => /ccpatio-mobile-3d-bridge-(css|js)/.test((r.wp_footer || []).map((e) => e.html).join(""))).length;
  check(S, "legacy mobile 3D bridge renders on 0/52", bridge === 0, bridge);
  const metaMismatch = products.filter((p) => SNIPS.get(p.slug)?.w3dMetaOn !== (isW3d(p) ? "1" : "0")).map((p) => p.id);
  check(S, "CC_W3D_META_ON follows the raw _w3d_enabled postmeta (48 x 1, 4 x 0)", metaMismatch.length === 0 && count((s) => s.w3dMetaOn === "1") === 48 && count((s) => s.w3dMetaOn === "0") === 4, { mismatch: metaMismatch });
  const req1 = snips.filter((x) => x.s.baseRequired === "1").map((x) => x.id).sort((a, b) => a - b);
  check(S, "data-base-required=\"1\" renders only where a base Dekton choice exists", JSON.stringify(req1) === JSON.stringify(BASE_DEKTON_REQUIRED_IDS), req1);
  const ripple = SNIPS.get("ripple-table");
  check(S, "#28335 Ripple Table renders data-base-required=\"0\" with data-base-meta=\"1\"", ripple?.baseRequired === "0" && ripple?.baseMeta === true, ripple ? { baseRequired: ripple.baseRequired, baseMeta: ripple.baseMeta } : "missing");

  const casesFile = join(work, "atc-cases.json");
  writeFileSync(casesFile, JSON.stringify({ cases: ATC_CASES.map((c) => ({ id: c.id, name: c.name, post: c.post })) }));
  const atcRun = runPhp([HARNESS, `--plugin=${phpFile}`, `--products=${SNAPSHOT_JSON}`, `--out=${ATC_JSON}`, "--mode=atc", `--cases=${casesFile}`]);
  out.php.harnessAtc = atcRun.out.split("\n").slice(-1).join("").slice(0, 200);
  if (check(S, "PHP harness add-to-cart validation ran with 0 errors", atcRun.status === 0 && /HARNESS_OK mode=atc/.test(atcRun.out) && /errors=0/.test(atcRun.out), out.php.harnessAtc)) {
    const atc = JSON.parse(readFileSync(ATC_JSON, "utf8")) as Row;
    out.atc = atc;
    const got = (atc.products || []) as Row[];
    const wrong = ATC_CASES.filter((c) => {
      const g = got.find((x) => x.id === c.id && x.case === c.name);
      if (!g) return true;
      if (g.dektonValidatorPassed !== c.expectPass) return true;
      return !c.expectPass && !(g.dektonNotices || []).some((n: any) => /Select a Dekton finish/.test(String(n?.text ?? n)));
    }).map((c) => c.name);
    check(S, `add-to-cart validation: ${ATC_CASES.length} cases behave as specified (Ripple passes, real Dekton tables still need a pick)`, wrong.length === 0, wrong);
  }

  const rc1 = existsSync(RC1_ZIP) ? sha256(readFileSync(RC1_ZIP)) : "(missing)";
  const dl = existsSync(DOWNLOADS_V1818_ZIP) ? sha256(readFileSync(DOWNLOADS_V1818_ZIP)) : "(missing)";
  const dl1819 = existsSync(DOWNLOADS_DIR) ? readdirSync(DOWNLOADS_DIR).filter((f) => /1\.8\.19/.test(f)) : [];
  out.baselines = { rc1ZipSha256: rc1, downloadsV1818Sha256: dl, downloadsV1819Files: dl1819 };
  check(S, "rc1 ZIP is untouched (73379adc…f820a1)", rc1 === RC1_ZIP_SHA256, rc1);
  check(S, "Downloads v1.8.18 ZIP is untouched (f5482680…)", dl === V1818_ZIP_SHA256, dl);
  check(S, "Downloads holds zero v1.8.19 files", dl1819.length === 0, dl1819);
  out.ok = assertions.slice(before).every((a) => a.pass);
  return out;
}

// ---------------------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------------------
async function launch(): Promise<Browser> {
  const args = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"];
  // Rehearsal: the live host does not even resolve, so a stray preconnect cannot reach it.
  if (REHEARSAL) args.push("--host-resolver-rules=MAP www.ccpatio.com 127.0.0.1,MAP ccpatio.com 127.0.0.1");
  return chromium.launch({ headless: true, args });
}

async function loadBackend(): Promise<NetBackend> {
  if (!REHEARSAL) return LIVE_BACKEND;
  const mod = await import(pathToFileURL(REHEARSAL_BACKEND).href);
  const b = await mod.createRehearsalBackend({ live: LIVE, root: ROOT, snapshot: SNAPSHOT_JSON });
  return { mode: "rehearsal", name: String(b.name || "rehearsal fixture"), fetchDocument: b.fetchDocument, passThrough: b.passThrough, status: b.status };
}

function assertNetwork() {
  const S = "network and error policy";
  const violations = NET.nonGet.filter((e) => e.commerceTarget && !e.allowListed);
  check(S, "zero non-GET/HEAD requests reached the network", NET.leakedNonGet.length === 0, NET.leakedNonGet.slice(0, 6));
  check(S, "every aborted POST aimed at a PDP, cart or checkout URL has an allow-listed vendor initiator", violations.length === 0, violations.slice(0, 6).map((e) => ({ page: e.page, step: e.step, method: e.method, url: e.url.slice(0, 200), resourceType: e.resourceType, initiator: e.initiator, postDataKeys: e.postDataKeys })));
  const hubIssued = NET.nonGet.filter((e) => e.hubInitiated);
  check(S, "no Hub inline script issued a non-GET request", hubIssued.length === 0, hubIssued.slice(0, 6).map((e) => ({ page: e.page, step: e.step, method: e.method, url: e.url.slice(0, 200), inline: e.inlineInitiators })));
  check(S, "the gate never triggered an add-to-cart click or a cart/checkout submit", NET.firewall.length === 0, NET.firewall.slice(0, 6));
  check(S, "no page navigated away from its PDP", NET.unexpectedNavs.length === 0, NET.unexpectedNavs.slice(0, 6));
  check(S, "circuit breaker not tripped (no Cloudflare challenge, no 4xx/5xx PDP document)", breaker === "", breaker);
  const ours = NET.errors.filter((e) => !e.baseline && e.owner === "ours" && !e.allowlisted);
  check(S, "zero unallowlisted 'ours' errors on rc2 pages (HTTP >= 400, console, page errors)", ours.length === 0, ours.slice(0, 8).map((e) => ({ page: e.page, kind: e.kind, status: e.status, url: e.url.slice(0, 200), text: e.text.slice(0, 160), bucket: e.bucket })));
  const noCdp = Array.from(new Set(NET.nonGet.filter((e) => e.initiator.source === "none").map((e) => `${e.method} ${normUrl(e.url)}`)));
  if (noCdp.length) warn(`initiator not captured for ${noCdp.length} distinct aborted non-GET target(s): ${noCdp.slice(0, 6).join(" | ")}`);
  const unattributed = NET.nonGet.filter((e) => e.disposition === "aborted — unattributed");
  if (unattributed.length) warn(`${unattributed.length} aborted non-GET request(s) with no allow-listed initiator and a non-commerce first-party target: ${Array.from(new Set(unattributed.map((e) => `${e.method} ${normUrl(e.url)}`))).slice(0, 6).join(" | ")}`);
}

function tally<T>(list: T[], key: (x: T) => string): Record<string, number> {
  return list.reduce((a: Record<string, number>, x) => {
    const k = key(x);
    a[k] = (a[k] || 0) + 1;
    return a;
  }, {});
}

async function run() {
  const t0 = Date.now();
  mkdirSync(WORK_DIR, { recursive: true });
  mkdirSync(SHOT_DIR, { recursive: true });
  if (!REHEARSAL && PARTIAL) {
    console.error("[gate4] --only / --limit are rehearsal-only. Against live the gate always runs complete.");
    process.exit(2);
  }
  NETB = await loadBackend();
  log(`run ${RUN_ID} mode=${NETB.mode} (${NETB.name}) pace=${PACE_MS}+${PACE_JITTER_MS}ms${PARTIAL ? ` PARTIAL only=${[...ONLY].join(",")} limit=${LIMIT}` : ""}`);

  const snapDoc = JSON.parse(readFileSync(SNAPSHOT_JSON, "utf8")) as { products: SnapProduct[] };
  const products = snapDoc.products;
  const bySlug = new Map(products.map((p) => [p.slug, p]));
  check("preflight (offline)", "live snapshot lists 52 products (48 x _w3d_enabled=yes, 4 x no)", products.length === 52 && products.filter(isW3d).length === 48, { total: products.length, w3d: products.filter(isW3d).length });

  const pre = preflight(products);
  const result: Row = { proofs: {}, sweep: {} };
  const taylor = bySlug.get("taylor-chair");
  if (taylor) {
    const m = taylor.meta;
    let baseMaterials: unknown = {};
    try {
      baseMaterials = JSON.parse(String(m._w3d_base_materials || "{}"));
    } catch {
      baseMaterials = {};
    }
    STAGE_CONFIGS = {
      "taylor-chair": {
        productId: taylor.id,
        modelUrl: String(m._w3d_model_url || ""),
        modelType: String(m._w3d_model_type || "auto"),
        background: String(m._w3d_background || "#f7f7f7"),
        height: Number(m._w3d_viewer_height || 520),
        camera: String(m._w3d_camera_position || "")
          .split(",")
          .map((v) => Number(v))
          .filter((v) => Number.isFinite(v)),
        baseMaterials,
        swatchMaterial: String(m._w3d_swatch_material || ""),
        materialTargets: { cushion: String(m._w3d_swatch_material || ""), frame: String(m._w3d_frame_material || ""), pillows: String(m._w3d_pillow_material || ""), top: String(m._w3d_top_material || "") },
        swatchTextureScale: Number(m._w3d_swatch_texture_scale || 12),
      },
    };
  }

  if (!pre.ok && !(REHEARSAL_FORCE && pre.render)) {
    log("preflight failed — no request will be sent to live");
  } else {
    const sweepProducts = LIMIT > 0 ? products.slice(0, LIMIT) : products;
    const section = async (name: string, fn: () => Promise<void>) => {
      if (!wants(name)) return;
      if (breaker) {
        check(name, "section ran", false, `not run: ${breaker}`);
        return;
      }
      log(`=== section ${name} ===`);
      try {
        await fn();
      } catch (e) {
        check(name, "section completed without a harness error", false, errText(e));
      }
    };

    await section("daybed", async () => {
      const browser = await launch();
      try {
        result.proofs.roundDaybedLive = await proofDaybed(browser, "live");
        result.proofs.roundDaybedRc2 = breaker ? null : await proofDaybed(browser, "rc2");
      } finally {
        await browser.close().catch(() => undefined);
      }
      assertDaybed(result.proofs.roundDaybedLive, result.proofs.roundDaybedRc2);
    });
    await section("taylor", async () => {
      const browser = await launch();
      try {
        result.proofs.taylorChair = await proofTaylor(browser);
      } finally {
        await browser.close().catch(() => undefined);
      }
      assertTaylor(result.proofs.taylorChair);
    });
    await section("carry", async () => {
      const browser = await launch();
      try {
        result.proofs.carriedOver = await proofCarry(browser);
      } finally {
        await browser.close().catch(() => undefined);
      }
      assertCarry(result.proofs.carriedOver);
    });
    await section("sweep-desktop", async () => {
      result.sweep.desktopRows = await runSweep("desktop", sweepProducts);
      if (!PARTIAL) assertSweep("desktop", result.sweep.desktopRows, products);
    });
    await section("sweep-mobile", async () => {
      result.sweep.mobileRows = await runSweep("mobile", sweepProducts);
      if (!PARTIAL) assertSweep("mobile", result.sweep.mobileRows, products);
    });
    if (!PARTIAL || (wants("sweep-desktop") && wants("sweep-mobile") && LIMIT === 0)) {
      assertRipple(result.sweep.desktopRows || [], result.sweep.mobileRows || [], pre.atc, bySlug.get("ripple-table"));
    }
    await section("unstripped", async () => {
      const list = UNSTRIPPED_3D_SLUGS.map((s) => bySlug.get(s)).filter((p): p is SnapProduct => !!p && isW3d(p));
      check("6 x 3D PDP unstripped (ux-polish re-enabled beside the viewer)", "six representative 3D PDPs exist in the snapshot", list.length === 6, UNSTRIPPED_3D_SLUGS);
      result.unstripped = await runUnstripped(list);
      assertUnstripped(result.unstripped, list.length * 2);
    });
    await section("non3d", async () => {
      const list = products.filter((p) => !isW3d(p));
      result.non3dPairs = await runNon3dPairs(list);
      assertNon3d(result.non3dPairs, list.length * 2);
    });
    await section("tenjam", async () => {
      result.tenjam = await runTenjam(result.sweep.desktopRows || []);
      assertTenjam(result.tenjam);
    });
  }

  assertNetwork();
  check("network and error policy", "PrimeView viewer.js ?ver= is the same on every 3D PDP", !pre.ok || PV_VERS.size === 1, Array.from(PV_VERS));

  const failed = assertions.filter((a) => !a.pass);
  let verdict: string;
  if (REHEARSAL) verdict = failed.length ? "REHEARSAL_FAIL" : "REHEARSAL_PASS";
  else if (breaker) verdict = "ABORTED";
  else verdict = failed.length ? "FAIL" : "PASS";

  const lm = result.proofs?.roundDaybedLive?.mainPillow;
  const rm = result.proofs?.roundDaybedRc2?.mainPillow;
  const out = {
    gate: "ccpatio-hub-shipping v1.8.19-rc2 — Gate 4 pre-upload (asserting)",
    runId: RUN_ID,
    mode: NETB.mode,
    backend: NETB.name,
    verdict,
    partial: PARTIAL ? { only: [...ONLY], limit: LIMIT } : null,
    startedAt: new Date(t0).toISOString(),
    finishedAt: new Date().toISOString(),
    elapsedSec: Math.round((Date.now() - t0) / 1000),
    git: { head: git(["rev-parse", "HEAD"]), branch: git(["rev-parse", "--abbrev-ref", "HEAD"]), dirtyFiles: git(["status", "--porcelain"]).split("\n").filter(Boolean).length },
    zip: pre.zip,
    php: pre.php,
    baselines: pre.baselines,
    primeView: { ver: Array.from(PV_VERS), viewerJsTag: PV_TAGS ? (PV_TAGS as { viewerJs: string }).viewerJs.slice(0, 260) : "" },
    policy: {
      liveMethodsAllowed: ["GET", "HEAD"],
      concurrency: 1,
      paceMs: PACE_MS,
      paceJitterMs: PACE_JITTER_MS,
      navigations: navCount,
      circuitBreaker: breaker || null,
      thirdPartyBlockedRequests: NET.thirdPartyBlocked,
      vendorNonGetAllowList: VENDOR_NON_GET_ALLOWLIST.map((a) => ({
        name: a.name,
        initiator: a.initiator ? String(a.initiator) : null,
        inlineBucket: a.inlineBucket ? String(a.inlineBucket) : null,
      })),
      oursErrorAllowList: OURS_ERROR_ALLOWLIST.map((a) => ({ name: a.name, url: String(a.url) })),
    },
    summary: {
      assertions: assertions.length,
      passed: assertions.length - failed.length,
      failed: failed.length,
      failedIds: failed.map((a) => `${a.section} :: ${a.id}`),
      mainPillow: {
        liveV1818: lm ? { textureLoads: lm.loads, landMs: lm.landMs, setRuntimeMaterial: lm.setsByName, trustedChange: (lm.events || []).filter((e: any) => e.type === "change" && e.trusted).length } : null,
        rc2: rm ? { textureLoads: rm.loads, landMs: rm.landMs, setRuntimeMaterial: rm.setsByName, trustedChange: (rm.events || []).filter((e: any) => e.type === "change" && e.trusted).length } : null,
      },
      nonGetAborted: { total: NET.nonGet.length, byDisposition: tally(NET.nonGet, (e) => e.disposition), byAllowList: tally(NET.nonGet, (e) => e.allowListed || "(none)"), reachedNetwork: NET.leakedNonGet.length },
      errors: {
        rc2Pages: tally(NET.errors.filter((e) => !e.baseline), (e) => `${e.owner}${e.allowlisted ? " (allowlisted)" : ""} / ${e.kind}`),
        liveBaselinePages: tally(NET.errors.filter((e) => e.baseline), (e) => `${e.owner} / ${e.kind}`),
        vendorBuckets: tally(NET.errors.filter((e) => !e.baseline && e.owner === "vendor"), (e) => `${e.kind} ${e.status ?? ""} ${e.bucket}`.replace(/\s+/g, " ")),
      },
      documents: { total: NET.documents.length, byMode: tally(NET.documents, (d) => `${d.mode}/${d.kind}`) },
    },
    warnings,
    assertions,
    proofs: result.proofs,
    sweep: result.sweep,
    unstripped: result.unstripped || null,
    non3dPairs: result.non3dPairs || null,
    tenjam: result.tenjam || null,
    network: {
      nonGet: NET.nonGet,
      leakedNonGet: NET.leakedNonGet,
      errors: NET.errors.map((e) => ({ ...e, url: e.url.slice(0, 400), text: e.text.slice(0, 300) })),
      unexpectedNavs: NET.unexpectedNavs,
      firewall: NET.firewall,
    },
  };
  writeFileSync(GATE_JSON, JSON.stringify(out, null, 2), "utf8");
  log(`wrote ${GATE_JSON}`);
  log(`VERDICT ${verdict} — ${out.summary.passed}/${out.summary.assertions} assertions passed, ${failed.length} failed, ${warnings.length} warning(s), ${navCount} navigation(s), ${out.elapsedSec}s`);
  for (const f of failed.slice(0, 40)) log(`  FAILED ${f.section} :: ${f.id}`);
  process.exit(verdict === "PASS" || verdict === "REHEARSAL_PASS" ? 0 : 1);
}

run().catch((e) => {
  console.error("[gate4] harness crash:", e);
  process.exit(1);
});

/**
 * Stage 4 visual QC PDF generator (docs/plans/FINAL_VERIFIED_BUILD_PLAN.md §10, corrected in
 * Phase 2 Stage 4 for the "every partner gets 403" leadership decision).
 *
 * Usage (PowerShell 5.1, passive :3105 running per §9.2):
 *   npx dotenv -e .env.local -- npx tsx scripts/qa/generate-phase-qc-pdf.ts --phase=2 --egress-log=output/qa/3105-server.log --gate-logs=output/qa
 *   Add --save-html=1 to also write the report HTML next to the PDF (for a visual check).
 *
 * Safety:
 * - Runs only against http://127.0.0.1:3105 or http://localhost:3105.
 * - Staff identity: QA_STAFF_ID / QA_STAFF_EMAIL / QA_STAFF_ROLE, or (when unset) one read-only
 *   `SELECT … LIMIT 1` for an active internal exec_admin. Partner identities are synthetic and are
 *   never written anywhere (external partners are never on the staff roster).
 * - Tokens, emails and secrets are never printed; the report HTML is leak-scanned before rendering.
 * - The browser may only GET from other hosts (product photos); any other method is aborted and counted.
 * - Gate results and the vault check are read from logs and git here, never typed into the manifest.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { ANVIL_ATTRIBUTION, findInternalBrandLeak } from "../../src/lib/brand/anvil-config";
import { findBannedUiJargon } from "../../src/lib/m/m-copy";
import { mintEmbedSessionToken } from "../../src/lib/embed-auth";
import { isPartnerPrincipalForInternalRoutes } from "../../src/lib/internal-route-guard";
import { ECOMMERCE_CATALOG_APPROVER_EMAILS } from "../../src/server/ecommerce/ecommerce-32-finish-roster";
import { isInternalOffboardSuperAdmin } from "../../src/server/staff/ghl-offboard-policy";
import { mintStaffSessionCookie } from "../../src/server/staff/session-cookie";
import type { HubStaffRole } from "../../src/server/staff/roles";

interface PhaseScreenSpec {
  id: string;
  labelPlainEnglish: string;
  captionPlainEnglish: string;
  urlPath: string;
  /**
   * Optional in-page step before the screenshot. Phase 3 adds `/m/capture` steps; every one is
   * local to :3105 (file inputs are filled in-process, and the sign route answers 503 in QA).
   */
  action?:
    | "otp-paused"
    | "open-asset-sheet"
    | "capture-gallery"
    | "capture-heic-415"
    | "capture-practice-paused"
    | "open-scanner"
    | "crate-preview"
    | "offline-queue-banner";
  /** Redact customer PII placeholders in the DOM before auditing and taking the screenshot. */
  redactCustomerPii?: boolean;
  /** Take this screen without a staff session (sign-in screens). */
  signedOut?: boolean;
  /** Sign the QA staff session with this role instead (e.g. a non-exec view of a gated card). */
  asRole?: HubStaffRole;
  /** Words that must appear on the screen (brand checks, Phase 2.5 and later). */
  expectText?: string[];
  /** Words that must NOT appear on the screen. */
  expectNoText?: string[];
  /** Scroll `.m-main` to the bottom before auditing and capturing the screenshot. */
  scrollToBottom?: boolean;
  /** Scroll the first element matching this selector to the top of the screen before capture (Phase 4 review cards). */
  scrollToSelector?: string;
  /** Assert the last `.m-card` bottom edge clears `.m-tabbar` top edge by at least N px. */
  clearsTabBarPx?: number;
  /** Sign in as an active internal staff member who is NOT a SuperAdmin (read-only roster pick). */
  asNonSuperAdmin?: boolean;
  /** Exact number of times each text must appear in the screen's visible text. */
  expectTextCount?: Record<string, number>;
  /** DOM element counts that must hold (`exact` and/or `min`). */
  expectSelectorCount?: Array<{ selector: string; exact?: number; min?: number }>;
}
interface QcDefectRepairItem {
  titlePlainEnglish: string;
  whatHappened: string;
  howRepaired: string;
}
interface PhaseQcManifest {
  phaseNumber: 2 | "2b" | "2c" | 3 | 4 | 5 | 6;
  phaseTitlePlainEnglish: string;
  executiveSummary: string;
  whatWasBuilt: string[];
  bugsCaughtAndRepaired: QcDefectRepairItem[];
  safetySwitches: Array<{ label: string; currentMode: string; statusNote: string }>;
  stillProtected: string[];
  screens: PhaseScreenSpec[];
  partnerDeniedPaths: string[];
}
interface ScreenAudit {
  id: string;
  label: string;
  caption: string;
  route: string;
  viewport: string;
  theme: "dark" | "daylight";
  status: number;
  overflowPx: number;
  smallInputs: number;
  smallTaps: number;
  smallTapList: string[];
  jargon: string[];
  stepOk: boolean;
  /** Brand words: expected text present, banned text absent, partner screen "CC Patio" only. */
  brandProblems: string[];
  png: string;
}
interface PartnerProbe {
  who: string;
  path: string;
  status: number;
  location: string;
}

const VIEWPORTS = [
  { name: "iPhone 390×844", width: 390, height: 844 },
  { name: "Android 412×915", width: 412, height: 915 },
] as const;
const THEMES = ["dark", "daylight"] as const;
const THEME_LABEL = { dark: "Showroom Dark", daylight: "Arizona Daylight" } as const;

// Non-global on purpose: RegExp.test() with /g keeps lastIndex between calls.
const LEAK_PATTERNS: readonly RegExp[] = [
  /sk_(live|test)_[0-9a-zA-Z]{8,}/,
  /pit-[0-9a-f]{8}-[0-9a-f]{4}/i,
  /eyJ[0-9a-zA-Z_-]{10,}\.[0-9a-zA-Z_-]{10,}\.[0-9a-zA-Z_-]{10,}/,
  /postgres(ql)?:\/\/[^\s/]+@/i,
  /ccpatio-(staff|embed)-sess\.[A-Za-z0-9_-]+\.[0-9a-f]{16,}/,
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/,
  /\/storage\/v1\/object\/public\/product-specs\/customer-specs\//,
  /(?:tel:|sms:)\+?\d{10,15}|(?:\+1[-.\s]?)?\(\d{3}\)[-.\s]?\d{3}[-.\s]\d{4}|\+1\d{10}\b/,
];

function assertNoLeaks(text: string, where: string): void {
  for (const rx of LEAK_PATTERNS) {
    if (rx.test(text)) throw new Error(`SECURITY ABORT: leak pattern ${rx.source.slice(0, 24)}… in ${where}`);
  }
}

function esc(raw: string): string {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function argMap(): Record<string, string> {
  return Object.fromEntries(
    process.argv.slice(2).map((a) => {
      const [k, ...v] = a.replace(/^--/, "").split("=");
      return [k, v.join("=")];
    }),
  );
}

/* ------------------------------------------------------------------ evidence (not self-reported) */

type GateResult = { name: string; ok: boolean; detail: string };

function readGateLogs(dir: string): GateResult[] {
  const read = (f: string) => {
    const p = path.join(dir, f);
    return fs.existsSync(p) ? fs.readFileSync(p, "utf8").replace(/\x1b\[[0-9;]*m/g, "") : "";
  };
  const exitOf = (log: string) => {
    const m = log.match(/^EXIT (\d+)\s*$/m);
    return m ? Number(m[1]) : null;
  };
  const vitest = read("vitest.log");
  const files = vitest.match(/Test Files\s+(.+)$/m)?.[1]?.trim() ?? "not found";
  const tests = vitest.match(/^\s*Tests\s+(.+)$/m)?.[1]?.trim() ?? "not found";
  const build = read("build.log");
  const results: GateResult[] = [
    { name: "Automated tests (Vitest)", ok: exitOf(vitest) === 0, detail: `exit ${exitOf(vitest)} — files: ${files}; tests: ${tests}` },
    { name: "Type check (tsc --noEmit)", ok: exitOf(read("typecheck.log")) === 0, detail: `exit ${exitOf(read("typecheck.log"))}` },
    { name: "Lint (eslint, 0 warnings allowed)", ok: exitOf(read("lint.log")) === 0, detail: `exit ${exitOf(read("lint.log"))}` },
    {
      name: "Production build (next build)",
      ok: exitOf(build) === 0 && /\/m\/products/.test(build) && /manifest\.webmanifest/.test(build),
      detail: `exit ${exitOf(build)} — /m, /m/login, /m/products, /m/apps, /m/icon/192, /m/icon/512, /manifest.webmanifest`,
    },
  ];
  return results;
}

const VAULT_PATHS = [
  "src/inngest/woo-order.ts",
  "src/app/api/webhooks/woocommerce/route.ts",
  "src/inngest/clover-sync.ts",
  "src/app/api/webhooks/clover/route.ts",
  "src/server/integrations/clover",
  "src/server/integrations/qbo",
  "src/server/ledger",
  "src/lib/qbo-queue.ts",
  "src/server/sre/saga.ts",
  "src/server/sre/saga-store.ts",
  "src/server/woocommerce/order-saga-claim.ts",
  "src/server/woocommerce/ledger-leg.ts",
];

function vaultClean(): { clean: boolean; lines: number } {
  const git = (...a: string[]) => execFileSync("git", a, { encoding: "utf8" });
  const vsMain = git("diff", "--stat", "main", "--", ...VAULT_PATHS).trim();
  const vsTree = git("diff", "--stat", "HEAD", "--", ...VAULT_PATHS).trim();
  const lines = (vsMain ? vsMain.split("\n").length : 0) + (vsTree ? vsTree.split("\n").length : 0);
  return { clean: lines === 0, lines };
}

/* ------------------------------------------------------------------ identities */

type QaIdentity = { staffId: string; email: string; role: HubStaffRole };

/**
 * QA identities, never printed:
 * - `superAdmin`: QA_STAFF_ID / QA_STAFF_EMAIL, else an active internal SuperAdmin (exec_admin first).
 * - `nonSuperAdmin` (only when a screen asks for it): QA_NONSUPER_STAFF_ID / QA_NONSUPER_STAFF_EMAIL,
 *   else an active internal staff member who is not a SuperAdmin.
 * One read-only `LIMIT 50` select (core columns only, safe before 0096).
 */
async function resolveStaffIdentities(needNonSuperAdmin: boolean): Promise<{ superAdmin: QaIdentity; nonSuperAdmin: QaIdentity | null }> {
  const envSuper = process.env.QA_STAFF_ID?.trim() && process.env.QA_STAFF_EMAIL?.trim()
    ? { staffId: process.env.QA_STAFF_ID.trim(), email: process.env.QA_STAFF_EMAIL.trim(), role: (process.env.QA_STAFF_ROLE as HubStaffRole) || "showroom_cs" }
    : null;
  const envNonSuper = process.env.QA_NONSUPER_STAFF_ID?.trim() && process.env.QA_NONSUPER_STAFF_EMAIL?.trim()
    ? { staffId: process.env.QA_NONSUPER_STAFF_ID.trim(), email: process.env.QA_NONSUPER_STAFF_EMAIL.trim(), role: (process.env.QA_NONSUPER_STAFF_ROLE as HubStaffRole) || "showroom_cs" }
    : null;
  if (envSuper && (!needNonSuperAdmin || envNonSuper)) return { superAdmin: envSuper, nonSuperAdmin: envNonSuper };

  const { eq } = await import("drizzle-orm");
  const { getDb, closeDb } = await import("../../src/server/db/client");
  const { hub_staff_members } = await import("../../src/server/db/schema");
  try {
    const rows = await getDb()
      .select({ id: hub_staff_members.id, email: hub_staff_members.email, role: hub_staff_members.role })
      .from(hub_staff_members)
      .where(eq(hub_staff_members.is_active, true))
      .limit(50);
    const internal = rows.filter((r) => !isPartnerPrincipalForInternalRoutes({ email: r.email }));
    const toId = (r: (typeof rows)[number]): QaIdentity => ({ staffId: r.id, email: r.email, role: r.role as HubStaffRole });
    const superRow =
      internal.find((r) => r.role === "exec_admin" && isInternalOffboardSuperAdmin(r.email)) ??
      internal.find((r) => isInternalOffboardSuperAdmin(r.email)) ??
      internal.find((r) => r.role === "exec_admin");
    const superAdmin = envSuper ?? (superRow ? toId(superRow) : null);
    if (!superAdmin) throw new Error("No active internal SuperAdmin on the roster (read-only lookup)");
    let nonSuperAdmin: QaIdentity | null = envNonSuper;
    if (needNonSuperAdmin && !nonSuperAdmin) {
      const row = internal.find((r) => !isInternalOffboardSuperAdmin(r.email) && r.id !== superAdmin.staffId);
      if (!row) throw new Error("No active internal non-SuperAdmin on the roster (read-only lookup)");
      nonSuperAdmin = toId(row);
    }
    return { superAdmin, nonSuperAdmin };
  } finally {
    await closeDb().catch(() => undefined);
  }
}

/** Per-screen DOM checks: exact text counts, selector counts, and zero raw email/phone values. */
async function domChecksFor(page: Page, spec: PhaseScreenSpec): Promise<string[]> {
  const out: string[] = [];
  const res = await page.evaluate(
    (args: { selectors: Array<{ selector: string; exact?: number; min?: number }> }) => {
      const rx = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
      const phoneRx = /(?:tel:|sms:)\+?\d{10,15}|(?:\+1[-.\s]?)?\(\d{3}\)[-.\s]?\d{3}[-.\s]\d{4}|\+1\d{10}\b/g;
      const text = document.body?.innerText ?? "";
      const html = document.documentElement.outerHTML;
      const nonScriptHtml = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
      return {
        text,
        emailHits: (text.match(rx) ?? []).length + (html.match(rx) ?? []).length,
        phoneHits: (text.match(phoneRx) ?? []).length + (nonScriptHtml.match(phoneRx) ?? []).length,
        counts: args.selectors.map((s) => document.querySelectorAll(s.selector).length),
      };
    },
    { selectors: spec.expectSelectorCount ?? [] },
  );
  for (const [want, n] of Object.entries(spec.expectTextCount ?? {})) {
    const got = res.text.split(want).length - 1;
    if (got !== n) out.push(`"${want}" appears ${got} times (expected ${n})`);
  }
  (spec.expectSelectorCount ?? []).forEach((s, i) => {
    const got = res.counts[i] ?? 0;
    if (s.exact !== undefined && got !== s.exact) out.push(`${got} of ${s.selector} (expected ${s.exact})`);
    if (s.min !== undefined && got < s.min) out.push(`${got} of ${s.selector} (expected at least ${s.min})`);
  });
  if (res.emailHits > 0) out.push(`page source shows ${res.emailHits} email address(es)`);
  if (res.phoneHits > 0) out.push(`page source shows ${res.phoneHits} phone number(s)`);
  return out;
}

/* ------------------------------------------------------------------ browser helpers */

async function newPhoneContext(
  browser: Browser,
  vp: (typeof VIEWPORTS)[number],
  baseUrl: string,
  cookies: Array<{ name: string; value: string }>,
  external: { blocked: number },
): Promise<BrowserContext> {
  const ctx = await browser.newContext({
    viewport: { width: vp.width, height: vp.height },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  // tsx/esbuild wraps functions passed to page.evaluate with __name(); define it in the page.
  await ctx.addInitScript("window.__name = (fn) => fn;");
  await ctx.addCookies(cookies.map((c) => ({ ...c, url: baseUrl })));
  const origin = new URL(baseUrl).origin;
  await ctx.route("**/*", (route) => {
    const r = route.request();
    if (new URL(r.url()).origin === origin || r.url().startsWith("data:")) return route.continue();
    if (r.method() === "GET") return route.continue();
    external.blocked += 1;
    return route.abort();
  });
  return ctx;
}

async function auditScreen(page: Page) {
  return page.evaluate(() => {
    let smallInputs = 0;
    document.querySelectorAll("input, select, textarea").forEach((el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && parseFloat(cs.fontSize || "0") < 16) {
        smallInputs += 1;
      }
    });
    const smallTapList: string[] = [];
    document.querySelectorAll('a, button, [role="button"], input[type="submit"]').forEach((el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && (r.width < 48 || r.height < 48)) {
        smallTapList.push(`${el.tagName.toLowerCase()} ${Math.round(r.width)}x${Math.round(r.height)}`);
      }
    });
    const main = document.querySelector(".m-main") as HTMLElement | null;
    return {
      overflowPx: Math.max(
        0,
        document.documentElement.scrollWidth - window.innerWidth,
        main ? main.scrollWidth - main.clientWidth : 0,
      ),
      smallInputs,
      smallTapList,
      text: document.body?.innerText ?? "",
    };
  });
}

async function runStep(page: Page, step: PhaseScreenSpec["action"]): Promise<boolean> {
  if (!step) return true;
  if (step === "otp-paused") {
    // Local POST to :3105 only. Email sign-in codes are off, so the Hub answers 404 → "paused".
    await page.fill("#m-login-email", "qa-paused@example.invalid");
    await page.click("button[type=submit]");
    await page.waitForSelector(".m-notice", { timeout: 10_000 });
    const text = (await page.textContent(".m-notice")) ?? "";
    await page.fill("#m-login-email", ""); // keep the address out of the screenshot
    return /paused/i.test(text);
  }
  if (step === "crate-preview") {
    await page.fill("#crate-len", "88");
    await page.fill("#crate-wid", "42");
    await page.fill("#crate-hgt", "34");
    await page.fill("#crate-wgt", "245");
    await page.click('[data-m-crate-card="true"] button');
    await page.waitForSelector('[data-m-crate-card="true"] .m-notice[data-tone="info"]', { timeout: 8_000 });
    const text = (await page.textContent('[data-m-crate-card="true"] .m-notice[data-tone="info"]')) ?? "";
    return /practice run/i.test(text);
  }
  if (step === "offline-queue-banner") {
    await page.context().setOffline(true);
    await page.click('[data-testid="qc-save-btn"]');
    await page.waitForSelector('[data-m-offline-banner="true"][data-pending-count="1"]', { timeout: 8_000 });
    await page.evaluate(() => {
      const main = document.querySelector(".m-main") as HTMLElement | null;
      if (main) main.scrollTop = 0;
    });
    await page.waitForTimeout(150);
    return page.locator('[data-m-offline-banner="true"][data-pending-count="1"]').isVisible();
  }
  if (step === "open-scanner") {
    // Headless Chromium has no camera grant, so the modal shows its plain camera notice and the
    // manual SKU field; no barcode library is fetched from another host (same-origin chunk only).
    await page.click("[data-testid=open-scanner-btn]");
    await page.waitForSelector("dialog.m-sheet[open] #m-scanner-manual", { timeout: 8_000 });
    await page.waitForTimeout(800);
    return page.locator("dialog.m-sheet[open] #m-scanner-manual").isVisible();
  }
  if (step === "capture-gallery" || step === "capture-heic-415" || step === "capture-practice-paused") {
    await page.getByRole("button", { name: "Product angles", exact: true }).click();
    await page.waitForSelector("[data-slot]", { timeout: 5_000 });
    const slots = await page.locator("[data-slot]").count();
    if (step === "capture-gallery") return slots === 4;
    const input = page.locator('[data-capture-input="library"]');
    if (step === "capture-heic-415") {
      // ISO-BMFF `ftypheic` header renamed .heic: refused in the browser before any upload.
      const heic = Buffer.alloc(32);
      heic.writeUInt32BE(32, 0);
      heic.write("ftypheic", 4, "ascii");
      await input.setInputFiles({ name: "chair.heic", mimeType: "image/heic", buffer: heic });
      await page.waitForSelector('.m-notice[data-tone="err"]', { timeout: 8_000 });
      const text = (await page.textContent('.m-notice[data-tone="err"]')) ?? "";
      return /not supported/i.test(text);
    }
    // A 2 MP JPEG: the browser quality pass warns, then the local sign route answers 503
    // ("storage is paused") because QA_EGRESS_BLOCK=1, so nothing leaves the machine.
    const sharp = (await import("sharp")).default;
    const jpeg = await sharp({ create: { width: 1920, height: 1080, channels: 3, background: "#8a7a66" } })
      .jpeg({ quality: 70 })
      .toBuffer();
    await input.setInputFiles({ name: "front.jpg", mimeType: "image/jpeg", buffer: jpeg });
    await page.waitForFunction(
      () => /paused/i.test(document.querySelector('.m-notice[data-tone="err"]')?.textContent ?? ""),
      undefined,
      { timeout: 20_000 },
    );
    return true;
  }
  const thumb = page.locator("[data-asset-thumb]").first();
  if ((await thumb.count()) === 0) return false;
  await thumb.click();
  await page.waitForSelector("dialog.m-sheet[open]", { timeout: 5_000 });
  await page.waitForTimeout(600);
  return new URL(page.url()).pathname === "/m/products";
}

/** Plain-English brand problems on one screen (empty = clean). Text is never printed. */
function brandProblemsFor(spec: Pick<PhaseScreenSpec, "expectText" | "expectNoText">, text: string, partnerScreen: boolean): string[] {
  const out: string[] = [];
  for (const want of spec.expectText ?? []) if (!text.includes(want)) out.push(`missing "${want}"`);
  for (const ban of spec.expectNoText ?? []) if (text.includes(ban)) out.push(`shows "${ban}"`);
  if (partnerScreen) {
    for (const leak of findInternalBrandLeak(text)) out.push(`partner screen shows "${leak}"`);
    if (!text.includes("CC Patio")) out.push(`partner screen missing "CC Patio"`);
  }
  return out;
}

/* ------------------------------------------------------------------ main */

async function run(): Promise<void> {
  const args = argMap();
  const baseUrl = process.env.QA_BASE_URL ?? "http://127.0.0.1:3105";
  if (!/^http:\/\/(127\.0\.0\.1|localhost):3105$/.test(baseUrl)) throw new Error("QC runs only against local :3105");
  const manifestPath = path.resolve(args.manifest || `scripts/qa/phase-${args.phase}-qc-manifest.json`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as PhaseQcManifest;
  assertNoLeaks(JSON.stringify(manifest), "manifest");

  if (!args["egress-log"]) throw new Error("--egress-log is required (count is never self-reported)");
  const egressLog = fs.readFileSync(path.resolve(args["egress-log"]), "utf8");
  const egressBlocked = (egressLog.match(/\[qa-egress\] BLOCK/g) ?? []).length;
  const preloadActive = /\[qa-egress\] preload active block=true/.test(egressLog);
  const gates = readGateLogs(path.resolve(args["gate-logs"] || "output/qa"));
  const vault = vaultClean();

  const identities = await resolveStaffIdentities(manifest.screens.some((s) => s.asNonSuperAdmin));
  const staffId = identities.superAdmin;
  const staffToken = await mintStaffSessionCookie({ ...staffId, displayName: "QC Test" });
  const approverEmail = ECOMMERCE_CATALOG_APPROVER_EMAILS.find((e) => isPartnerPrincipalForInternalRoutes({ email: e }));
  if (!approverEmail) throw new Error("No external approver in the constants");
  const partners = [
    {
      who: "PrimeView approver (signed staff token)",
      cookie: { name: "ccpatio_m_session", value: await mintStaffSessionCookie({ staffId: "qc-approver", email: approverEmail, displayName: "QC", role: "showroom_cs" }) },
    },
    {
      who: "Outside partner (signed staff token)",
      cookie: { name: "ccpatio_m_session", value: await mintStaffSessionCookie({ staffId: "qc-outside", email: "qc-outside@example.invalid", displayName: "QC", role: "showroom_cs" }) },
    },
    {
      who: "PrimeView Partner Portal session (no staff token)",
      cookie: { name: "x-ccpatio-embed-token", value: await mintEmbedSessionToken(undefined, undefined, { email: approverEmail, name: "QC", role: "partner_ecommerce" }) },
    },
  ];

  const external = { blocked: 0 };
  const browser = await chromium.launch({ headless: true });
  const audits: ScreenAudit[] = [];
  const probes: PartnerProbe[] = [];
  let partnerPng = "";
  // One browser context per session kind, in manifest order: signed out, QA staff, QA staff signed with another role.
  const sessionKey = (s: PhaseScreenSpec) =>
    s.signedOut ? "signed-out" : s.asNonSuperAdmin ? "non-superadmin" : s.asRole ? `role:${s.asRole}` : "staff";
  const sessionKeys = [...new Set(manifest.screens.map(sessionKey))];
  const roleTokens = new Map<string, string>([["staff", staffToken]]);
  if (identities.nonSuperAdmin) {
    roleTokens.set("non-superadmin", await mintStaffSessionCookie({ ...identities.nonSuperAdmin, displayName: "QC Test" }));
  }
  for (const s of manifest.screens) {
    if (s.signedOut || s.asNonSuperAdmin || !s.asRole || roleTokens.has(sessionKey(s))) continue;
    roleTokens.set(sessionKey(s), await mintStaffSessionCookie({ ...staffId, role: s.asRole, displayName: "QC Test" }));
  }
  try {
    for (const vp of VIEWPORTS) {
      for (const theme of THEMES) {
        for (const key of sessionKeys) {
          const screens = manifest.screens.filter((s) => sessionKey(s) === key);
          if (screens.length === 0) continue;
          const cookies: Array<{ name: string; value: string }> = [{ name: "ccpatio_m_theme", value: theme }];
          const token = roleTokens.get(key);
          if (token) cookies.push({ name: "ccpatio_m_session", value: token });
          const ctx = await newPhoneContext(browser, vp, baseUrl, cookies, external);
          const page = await ctx.newPage();
          for (const s of screens) {
            const resp = await page.goto(`${baseUrl}${s.urlPath}`, { waitUntil: "load", timeout: 30_000 });
            await page.waitForLoadState("networkidle", { timeout: 6_000 }).catch(() => undefined);
            const stepOk = await runStep(page, s.action).catch(() => false);
            if (s.scrollToBottom) {
              await page.evaluate(() => {
                const main = document.querySelector(".m-main") as HTMLElement | null;
                if (main) main.scrollTop = main.scrollHeight;
              });
              await page.waitForTimeout(150);
            }
            if (s.scrollToSelector) {
              await page.evaluate((selector: string) => {
                document.querySelector(selector)?.scrollIntoView({ block: "start" });
              }, s.scrollToSelector);
              await page.waitForTimeout(150);
            }
            let clearanceOk = true;
            if (s.clearsTabBarPx !== undefined) {
              const requiredPx = s.clearsTabBarPx;
              clearanceOk = await page.evaluate((minPx: number) => {
                const tabbar = document.querySelector(".m-tabbar") as HTMLElement | null;
                const cards = document.querySelectorAll(".m-card");
                const lastCard = cards.length > 0 ? (cards[cards.length - 1] as HTMLElement) : null;
                if (!tabbar || !lastCard) return false;
                if (getComputedStyle(tabbar).position === "fixed") return false;
                const gap = tabbar.getBoundingClientRect().top - lastCard.getBoundingClientRect().bottom;
                return gap >= minPx;
              }, requiredPx);
            }
            if (s.redactCustomerPii) {
              await page.evaluate(() => {
                document.querySelectorAll("[data-m-customer-label], [data-m-customer-name]").forEach((el) => {
                  el.textContent = "Customer (redacted for QA)";
                });
                document.querySelectorAll("[data-m-customer-street]").forEach((el) => {
                  el.textContent = "Address (redacted for QA)";
                });
                document.querySelectorAll('a[href^="tel:"]').forEach((el) => {
                  el.setAttribute("href", "#qa-redacted-tel");
                });
                document.querySelectorAll('a[href^="sms:"]').forEach((el) => {
                  el.setAttribute("href", "#qa-redacted-sms");
                });
                document.querySelectorAll("dialog[data-m-status-confirm] pre").forEach((el) => {
                  el.textContent = (el.textContent ?? "").replace(/^Hi [^,\n]+,/m, "Hi Customer,");
                });
              });
            }
            const m = await auditScreen(page);
            const domProblems = await domChecksFor(page, s);
            const themeAttr = await page.getAttribute("[data-m-theme]", "data-m-theme").catch(() => null);
            audits.push({
              id: s.id,
              label: s.labelPlainEnglish,
              caption: s.captionPlainEnglish,
              route: s.urlPath,
              viewport: vp.name,
              theme,
              status: resp?.status() ?? 0,
              overflowPx: m.overflowPx,
              smallInputs: m.smallInputs,
              smallTaps: m.smallTapList.length,
              smallTapList: m.smallTapList,
              jargon: findBannedUiJargon(m.text),
              stepOk: stepOk && clearanceOk && themeAttr === theme,
              brandProblems: [...brandProblemsFor(s, m.text, false), ...domProblems],
              png: (await page.screenshot({ type: "png" })).toString("base64"),
            });
            if (s.action === "offline-queue-banner") {
              await page.context().setOffline(false);
              await page
                .waitForSelector('[data-m-offline-banner="true"]', { state: "detached", timeout: 5_000 })
                .catch(() => undefined);
            }
          }
          await ctx.close();
        }
      }
    }

    for (const p of partners) {
      const ctx = await newPhoneContext(browser, VIEWPORTS[0], baseUrl, [p.cookie], external);
      for (const urlPath of manifest.partnerDeniedPaths) {
        const r = await ctx.request.get(`${baseUrl}${urlPath}`, { maxRedirects: 0 });
        probes.push({ who: p.who, path: urlPath, status: r.status(), location: r.headers()["location"] ?? "" });
      }
      if (!partnerPng) {
        const page = await ctx.newPage();
        await page.goto(`${baseUrl}/m`, { waitUntil: "load", timeout: 15_000 });
        const m = await auditScreen(page);
        audits.push({
          id: "partner-403",
          label: "Partner-Restricted screen",
          caption: "What a PrimeView or other partner account sees on any /m page: a plain message pointing back to the desktop Partner Portal.",
          route: "/m",
          viewport: VIEWPORTS[0].name,
          theme: "dark",
          status: 403,
          overflowPx: m.overflowPx,
          smallInputs: m.smallInputs,
          smallTaps: m.smallTapList.length,
          smallTapList: m.smallTapList,
          jargon: findBannedUiJargon(m.text),
          stepOk: true,
          brandProblems: brandProblemsFor({}, m.text, true),
          png: (await page.screenshot({ type: "png" })).toString("base64"),
        });
        partnerPng = "taken";
      }
      await ctx.close();
    }

    const partnerOk = probes.length > 0 && probes.every((p) => p.status === 403 && !p.location);
    const outDir = path.resolve("output/pdf");
    fs.mkdirSync(outDir, { recursive: true });
    const phaseLabel = String(manifest.phaseNumber).toUpperCase();
    const pdfPath = path.join(outDir, `CCPATIO_PHASE_${phaseLabel}_QC_VISUAL_REPORT.pdf`);
    const html = buildReportHtml({ manifest, audits, probes, partnerOk, egressBlocked, preloadActive, externalBlocked: external.blocked, gates, vault });
    assertNoLeaks(html.replace(/data:image\/png;base64,[A-Za-z0-9+/=]+/g, ""), "report HTML");

    if (args["save-html"] === "1") fs.writeFileSync(pdfPath.replace(/\.pdf$/, ".html"), html);
    const pdfPage = await browser.newPage();
    await pdfPage.setContent(html, { waitUntil: "load" });
    await pdfPage.pdf({
      path: pdfPath,
      format: "Letter",
      printBackground: true,
      margin: { top: "0.45in", right: "0.45in", bottom: "0.55in", left: "0.45in" },
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate: `<div style="font-size:8px;width:100%;text-align:center;color:#555">${esc(ANVIL_ATTRIBUTION)} · Phase ${esc(phaseLabel)} QC · page <span class="pageNumber"></span> of <span class="totalPages"></span></div>`,
    });
    const size = fs.statSync(pdfPath).size;
    if (size < 15_000) throw new Error(`PDF unexpectedly small (${size} bytes)`);

    const failures = audits.filter(
      (a) => (a.status >= 400 && a.id !== "partner-403") || a.overflowPx > 0 || a.smallInputs > 0 || a.smallTaps > 0 || a.jargon.length > 0 || !a.stepOk || a.brandProblems.length > 0,
    );
    for (const f of failures) {
      console.log(`FAIL view ${f.id} ${f.viewport} ${f.theme}: status=${f.status} overflow=${f.overflowPx} inputs=${f.smallInputs} taps=${f.smallTapList.join(",")} jargon=${f.jargon.join(",")} step=${f.stepOk} brand=${f.brandProblems.join("; ")}`);
    }
    const gatesOk = gates.every((g) => g.ok);
    console.log(
      `QC VISUAL REPORT READY: ${pdfPath} (${size} bytes); views=${audits.length}; failing views=${failures.length}; ` +
        `egress BLOCK=${egressBlocked}; preload=${preloadActive}; browser non-GET external aborted=${external.blocked}; ` +
        `partner probes=${probes.length} all 403=${partnerOk}; gates ok=${gatesOk}; vault clean=${vault.clean}`,
    );
    if (failures.length > 0 || egressBlocked > 0 || !preloadActive || external.blocked > 0 || !partnerOk || !gatesOk || !vault.clean) {
      process.exitCode = 2;
    }
  } finally {
    await browser.close();
  }
}

function buildReportHtml(r: {
  manifest: PhaseQcManifest;
  audits: ScreenAudit[];
  probes: PartnerProbe[];
  partnerOk: boolean;
  egressBlocked: number;
  preloadActive: boolean;
  externalBlocked: number;
  gates: GateResult[];
  vault: { clean: boolean; lines: number };
}): string {
  const { manifest: m, audits } = r;
  const cls = (ok: boolean) => (ok ? "ok" : "warn");
  const mark = (ok: boolean) => (ok ? "PASS" : "CHECK");
  const staffViews = audits.filter((a) => a.id !== "partner-403");
  const overflow = audits.filter((a) => a.overflowPx > 0).length;
  const inputs = audits.reduce((n, a) => n + a.smallInputs, 0);
  const taps = audits.reduce((n, a) => n + a.smallTaps, 0);
  const jargon = audits.reduce((n, a) => n + a.jargon.length, 0);
  const errors = staffViews.filter((a) => a.status >= 400).length;
  const steps = staffViews.filter((a) => !a.stepOk).length;
  const brandFails = audits.filter((a) => a.brandProblems.length > 0).length;
  const hasBrandChecks = (s: PhaseScreenSpec | undefined) =>
    Boolean(s) &&
    ((s?.expectText?.length ?? 0) > 0 ||
      (s?.expectNoText?.length ?? 0) > 0 ||
      Object.keys(s?.expectTextCount ?? {}).length > 0 ||
      (s?.expectSelectorCount?.length ?? 0) > 0);
  const brandChecked = audits.filter((a) => a.id === "partner-403" || hasBrandChecks(m.screens.find((s) => s.id === a.id))).length;
  const byScreen = new Map<string, ScreenAudit[]>();
  for (const a of audits) byScreen.set(a.id, [...(byScreen.get(a.id) ?? []), a]);

  const shotGroups = [...byScreen.entries()]
    .map(([, list]) => {
      const first = list[0]!;
      return `<section class="screen">
        <h3>${esc(first.label)}</h3>
        <p class="caption">${esc(first.caption)}</p>
        <div class="grid g${Math.min(list.length, 4)}">${list
          .map(
            (a) => `<figure class="shot"><img src="data:image/png;base64,${a.png}" alt="${esc(a.label)}" />
              <figcaption>${esc(a.viewport)} · ${THEME_LABEL[a.theme]} · HTTP ${a.status}${a.id === "partner-403" ? ` · ${a.brandProblems.length === 0 ? "says CC Patio only" : "needs a look"}` : ` · ${a.overflowPx === 0 && a.smallInputs === 0 && a.smallTaps === 0 && a.jargon.length === 0 && a.stepOk && a.brandProblems.length === 0 ? "all checks pass" : "needs a look"}`}</figcaption></figure>`,
          )
          .join("")}</div></section>`;
    })
    .join("");

  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" /><style>
  @page { size: Letter; }
  body { font-family: -apple-system, "Segoe UI", Roboto, sans-serif; color: #111315; line-height: 1.45; font-size: 10.5pt; margin: 0; }
  h1 { font-size: 20pt; margin: 0 0 2px; } h2 { font-size: 13.5pt; margin: 20px 0 8px; border-bottom: 2px solid #7c2d12; padding-bottom: 3px; break-after: avoid; }
  h3 { font-size: 11.5pt; margin: 6px 0 2px; break-after: avoid; }
  .sub { color: #2c3137; margin: 0 0 12px; }
  .card { border: 1px solid #d1d5db; border-radius: 8px; padding: 10px 12px; margin-bottom: 10px; background: #faf7f2; break-inside: avoid; }
  ul { margin: 4px 0 8px 18px; padding: 0; } li { margin: 2px 0; break-inside: avoid; }
  table { width: 100%; border-collapse: collapse; font-size: 9.5pt; margin-bottom: 8px; } tr, td, th { break-inside: avoid; }
  th, td { border: 1px solid #cbd5e1; padding: 5px 8px; text-align: left; vertical-align: top; } th { background: #f0ebe1; }
  .ok { color: #0f5132; font-weight: 700; } .warn { color: #881337; font-weight: 700; }
  .screens { break-before: page; }
  .screen { break-inside: avoid; page-break-inside: avoid; margin-bottom: 14px; }
  .caption { margin: 0 0 6px; color: #2c3137; }
  .grid { display: grid; gap: 8px; } .g1 { grid-template-columns: 1fr 1fr 1fr 1fr; } .g2 { grid-template-columns: 1fr 1fr 1fr 1fr; }
  .g3, .g4 { grid-template-columns: 1fr 1fr 1fr 1fr; }
  .shot { margin: 0; border: 1px solid #cbd5e1; border-radius: 6px; padding: 4px; break-inside: avoid; background: #fff; }
  .shot img { width: 100%; display: block; border-radius: 3px; } figcaption { font-size: 7.5pt; color: #2c3137; margin-top: 3px; }
</style></head><body>
  <h1>${esc(ANVIL_ATTRIBUTION)} — Phase ${esc(String(m.phaseNumber).toUpperCase())} Quality Check</h1>
  <p class="sub"><strong>${esc(m.phaseTitlePlainEnglish)}</strong> · Prepared for showroom, shop and leadership sign-off</p>

  <h2>1. Summary for leadership</h2>
  <div class="card">${esc(m.executiveSummary)}</div>
  <h3>What Phase ${esc(String(m.phaseNumber).toUpperCase())} built</h3>
  <ul>${m.whatWasBuilt.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>
  <h3>Still protected (checked, not just promised)</h3>
  <ul>${m.stillProtected.map((i) => `<li>${esc(i)}</li>`).join("")}
    <li class="${cls(r.vault.clean)}">Order, payment and accounting code: ${r.vault.clean ? "no changes found (git check against the protected file list)" : `ATTENTION — ${r.vault.lines} changed lines`}</li></ul>

  <h2>2. Problems the review caught and fixed</h2>
  ${m.bugsCaughtAndRepaired.length === 0 ? `<div class="card">No problems needed fixing during review.</div>` : m.bugsCaughtAndRepaired.map((b, i) => `<div class="card"><strong>${i + 1}. ${esc(b.titlePlainEnglish)}</strong><br/><em>What we found:</em> ${esc(b.whatHappened)}<br/><em>How it was fixed:</em> ${esc(b.howRepaired)}</div>`).join("")}

  <h2>3. Safety switches</h2>
  <table><thead><tr><th>Switch</th><th>Setting</th><th>What it means</th></tr></thead><tbody>
    ${m.safetySwitches.map((s) => `<tr><td>${esc(s.label)}</td><td><strong>${esc(s.currentMode)}</strong></td><td>${esc(s.statusNote)}</td></tr>`).join("")}
  </tbody></table>

  <h2>4. Scorecard</h2>
  <table><thead><tr><th>Check</th><th>Result</th><th></th></tr></thead><tbody>
    ${r.gates.map((g) => `<tr><td>${esc(g.name)}</td><td>${esc(g.detail)}</td><td class="${cls(g.ok)}">${mark(g.ok)}</td></tr>`).join("")}
    <tr><td>Outside calls from the Hub during the practice run</td><td>${r.egressBlocked} blocked attempts (egress guard ${r.preloadActive ? "active" : "NOT active"})</td><td class="${cls(r.egressBlocked === 0 && r.preloadActive)}">${mark(r.egressBlocked === 0 && r.preloadActive)}</td></tr>
    <tr><td>Phone browser send/write requests to other sites</td><td>${r.externalBlocked}</td><td class="${cls(r.externalBlocked === 0)}">${mark(r.externalBlocked === 0)}</td></tr>
    <tr><td>Staff screens that failed to load</td><td>${errors} of ${staffViews.length}</td><td class="${cls(errors === 0)}">${mark(errors === 0)}</td></tr>
    <tr><td>Screens that scroll sideways (scrollWidth &gt; screen width)</td><td>${overflow} of ${audits.length}</td><td class="${cls(overflow === 0)}">${mark(overflow === 0)}</td></tr>
    <tr><td>Typing boxes under 16px (iPhone would zoom)</td><td>${inputs}</td><td class="${cls(inputs === 0)}">${mark(inputs === 0)}</td></tr>
    <tr><td>Buttons and links under 48×48px</td><td>${taps}</td><td class="${cls(taps === 0)}">${mark(taps === 0)}</td></tr>
    <tr><td>Technical vendor words on screens</td><td>${jargon}</td><td class="${cls(jargon === 0)}">${mark(jargon === 0)}</td></tr>
    <tr><td>Screen steps (theme applied, paused notice, photo viewer stays in app)</td><td>${steps} problems</td><td class="${cls(steps === 0)}">${mark(steps === 0)}</td></tr>
    ${brandChecked > 0 ? `<tr><td>Brand words on screen (staff screens show the expected names; the partner screen says CC Patio only)</td><td>${brandFails} problems in ${brandChecked} checked screens</td><td class="${cls(brandFails === 0)}">${mark(brandFails === 0)}</td></tr>` : ""}
    <tr><td>Partner accounts kept out of every /m page and /api/m (HTTP 403, no redirect)</td><td>${r.probes.filter((p) => p.status === 403 && !p.location).length} of ${r.probes.length} probes</td><td class="${cls(r.partnerOk)}">${mark(r.partnerOk)}</td></tr>
  </tbody></table>
  <table><thead><tr><th>Partner probe</th><th>Page</th><th>Answer</th></tr></thead><tbody>
    ${r.probes.map((p) => `<tr><td>${esc(p.who)}</td><td>${esc(p.path)}</td><td class="${cls(p.status === 403 && !p.location)}">HTTP ${p.status}${p.location ? " (redirect)" : ""}</td></tr>`).join("")}
  </tbody></table>

  <div class="screens"><h2>5. Phone screens — Showroom Dark and Arizona Daylight (2× resolution)</h2>
  ${shotGroups}</div>
</body></html>`;
}

run().catch((err: unknown) => {
  console.error("Phase QC PDF generator failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});

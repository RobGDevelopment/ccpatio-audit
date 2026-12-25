/**
 * HD Hub walkthrough video (desktop Master Catalog + phone /m, both themes).
 *   --phase=7  Phase 7 tour (lead-time studio, drawer, Sync & Health plugin version).
 *   --phase=8  Phase 8 tour (System Pulse, Cascading Explorer, Studio View card, ✨ Walk Me Through,
 *              visual Lead-Time Studio, drawer, Sync & Health live-actions zone), then /m.
 *
 * Usage (PowerShell 5.1, passive :3105 running with QA_EGRESS_BLOCK=1 and every *_MODE=log):
 *   npx dotenv -e .env.local -- npx tsx scripts/qa/record-hub-walkthrough-video.ts --phase=8
 *
 * Output:
 *   output/video/ANVIL_HUB_PHASE_<n>_WALKTHROUGH.webm   (1440×900 recording)
 *   output/video/keyframes/NN-<step>.png                (stills taken at each step)
 *   output/video/keyframes/contact-sheet.png            (all stills on one sheet)
 *
 * Safety:
 * - Runs only against http://127.0.0.1:3105 or http://localhost:3105.
 * - Read-only walkthrough: it opens screens, menus and dialogs and never clicks a save, push,
 *   approve, apply or delete control. The browser may only GET from other hosts; any other
 *   external method is aborted and counted.
 * - Staff identity: QA_STAFF_ID / QA_STAFF_EMAIL / QA_STAFF_ROLE, or one read-only `LIMIT 50` roster
 *   select for an active internal SuperAdmin (same rule as the QC PDF generator). Identities,
 *   tokens and emails are never printed.
 * - Every frame (including the phone iframe) runs an in-page redactor that replaces email
 *   addresses, phone numbers and customer name / street fields before anything is painted.
 */
import fs from "node:fs";
import path from "node:path";
import { chromium, type BrowserContext, type Frame, type Page } from "@playwright/test";
import { mintEmbedSessionToken } from "../../src/lib/embed-auth";
import { isPartnerPrincipalForInternalRoutes } from "../../src/lib/internal-route-guard";
import { isInternalOffboardSuperAdmin } from "../../src/server/staff/ghl-offboard-policy";
import { mintStaffSessionCookie } from "../../src/server/staff/session-cookie";
import type { HubStaffRole } from "../../src/server/staff/roles";

const VIEW = { width: 1440, height: 900 } as const;
const PHONE = { width: 390, height: 844 } as const;
const FOCUS_SKU = "FIN-OCN-SID-TAB-36X36";

type QaIdentity = { staffId: string; email: string; role: HubStaffRole };
type StepLog = { step: string; ok: boolean; piiHits: number };

function argMap(): Record<string, string> {
  return Object.fromEntries(
    process.argv.slice(2).map((a) => {
      const [k, ...v] = a.replace(/^--/, "").split("=");
      return [k, v.join("=")];
    }),
  );
}

/** Read-only identity lookup; never printed. */
async function resolveSuperAdmin(): Promise<QaIdentity> {
  const envId = process.env.QA_STAFF_ID?.trim();
  const envEmail = process.env.QA_STAFF_EMAIL?.trim();
  if (envId && envEmail) {
    return { staffId: envId, email: envEmail, role: (process.env.QA_STAFF_ROLE as HubStaffRole) || "exec_admin" };
  }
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
    const pick =
      internal.find((r) => r.role === "exec_admin" && isInternalOffboardSuperAdmin(r.email)) ??
      internal.find((r) => isInternalOffboardSuperAdmin(r.email)) ??
      internal.find((r) => r.role === "exec_admin");
    if (!pick) throw new Error("No active internal SuperAdmin on the roster (read-only lookup)");
    return { staffId: pick.id, email: pick.email, role: pick.role as HubStaffRole };
  } finally {
    await closeDb().catch(() => undefined);
  }
}

/**
 * In-page PII redactor, installed in every frame before any page script runs. Plain string (no
 * bundler-wrapped functions). Replaces emails / phone numbers in text, attributes and inputs, and
 * customer name / street fields, on load and on every DOM mutation.
 */
const REDACTOR = `(() => {
  if (window.__ccQaRedactor) return;
  window.__ccQaRedactor = true;
  window.__name = (fn) => fn;
  const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}/g;
  const PHONE = /(?:\\+?1[-.\\s]?)?\\(?\\d{3}\\)?[-.\\s]\\d{3}[-.\\s]\\d{4}|\\+1\\d{10}\\b/g;
  const clean = (s) => String(s).replace(EMAIL, "staff (redacted)").replace(PHONE, "(phone redacted)");
  const scrub = (root) => {
    if (!root || !root.ownerDocument && root.nodeType !== 9) return;
    const doc = root.nodeType === 9 ? root : root.ownerDocument;
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n = walker.nextNode();
    while (n) {
      const v = n.nodeValue || "";
      if (EMAIL.test(v) || PHONE.test(v)) n.nodeValue = clean(v);
      EMAIL.lastIndex = 0; PHONE.lastIndex = 0;
      n = walker.nextNode();
    }
    const els = root.querySelectorAll ? root.querySelectorAll("input, textarea, a[href], [title], [aria-label]") : [];
    els.forEach((el) => {
      if ((el.tagName === "INPUT" || el.tagName === "TEXTAREA") && el.value && (EMAIL.test(el.value) || PHONE.test(el.value))) el.value = clean(el.value);
      EMAIL.lastIndex = 0; PHONE.lastIndex = 0;
      const href = el.getAttribute && el.getAttribute("href");
      if (href && /^(mailto|tel|sms):/i.test(href)) el.setAttribute("href", "#qa-redacted");
      ["title", "aria-label", "placeholder"].forEach((a) => {
        const v = el.getAttribute && el.getAttribute(a);
        if (v && (EMAIL.test(v) || PHONE.test(v))) el.setAttribute(a, clean(v));
        EMAIL.lastIndex = 0; PHONE.lastIndex = 0;
      });
    });
    const names = root.querySelectorAll ? root.querySelectorAll("[data-m-customer-label], [data-m-customer-name]") : [];
    names.forEach((el) => { if (el.textContent !== "Customer (redacted for QA)") el.textContent = "Customer (redacted for QA)"; });
    const streets = root.querySelectorAll ? root.querySelectorAll("[data-m-customer-street]") : [];
    streets.forEach((el) => { if (el.textContent !== "Address (redacted for QA)") el.textContent = "Address (redacted for QA)"; });
  };
  const boot = () => {
    scrub(document.documentElement);
    new MutationObserver((muts) => {
      muts.forEach((m) => {
        if (m.type === "characterData" && m.target && m.target.parentNode) scrub(m.target.parentNode);
        m.addedNodes && m.addedNodes.forEach((node) => { if (node.nodeType === 1) scrub(node); else if (node.parentNode) scrub(node.parentNode); });
      });
    }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
  };
  if (document.documentElement) boot(); else document.addEventListener("DOMContentLoaded", boot);
})();`;

/** Remaining email / phone hits in a frame's visible text (should be 0 after redaction). */
async function piiHits(target: Page | Frame): Promise<number> {
  return target
    .evaluate(() => {
      const text = document.body ? document.body.innerText : "";
      const email = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [];
      const phone = text.match(/(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}|\+1\d{10}\b/g) ?? [];
      return email.length + phone.length;
    })
    .catch(() => 0);
}

async function newContext(
  browser: Awaited<ReturnType<typeof chromium.launch>>,
  baseUrl: string,
  videoDir: string,
  cookies: Array<{ name: string; value: string }>,
  external: { blocked: number },
): Promise<BrowserContext> {
  const ctx = await browser.newContext({
    viewport: VIEW,
    deviceScaleFactor: 1,
    recordVideo: { dir: videoDir, size: VIEW },
  });
  await ctx.addInitScript(REDACTOR);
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

async function run(): Promise<void> {
  const args = argMap();
  const phase = args.phase || "8";
  const baseUrl = process.env.QA_BASE_URL ?? "http://127.0.0.1:3105";
  if (!/^http:\/\/(127\.0\.0\.1|localhost):3105$/.test(baseUrl)) throw new Error("Walkthrough runs only against local :3105");

  const outDir = path.resolve("output/video");
  const keyDir = path.join(outDir, "keyframes");
  const rawDir = path.join(outDir, `.raw-${Date.now()}`);
  fs.mkdirSync(keyDir, { recursive: true });
  fs.mkdirSync(rawDir, { recursive: true });
  for (const f of fs.readdirSync(keyDir)) if (f.endsWith(".png")) fs.rmSync(path.join(keyDir, f));

  const staff = await resolveSuperAdmin();
  const staffCookie = await mintStaffSessionCookie({ ...staff, displayName: "QC Test" });
  const embedToken = await mintEmbedSessionToken(undefined, undefined, { email: staff.email, name: "QC Test" });

  const external = { blocked: 0 };
  const steps: StepLog[] = [];
  const stills: string[] = [];
  const browser = await chromium.launch({ headless: true });
  const ctx = await newContext(
    browser,
    baseUrl,
    rawDir,
    [
      { name: "x-ccpatio-embed-token", value: embedToken },
      { name: "ccpatio_m_session", value: staffCookie },
      { name: "ccpatio_m_theme", value: "dark" },
    ],
    external,
  );
  const page = await ctx.newPage();
  const started = Date.now();

  const still = async (name: string, target: Page | Frame = page): Promise<number> => {
    const hits = await piiHits(target);
    const file = path.join(keyDir, `${String(stills.length + 1).padStart(2, "0")}-${name}.png`);
    await page.screenshot({ path: file, type: "png" });
    stills.push(file);
    return hits;
  };
  const step = async (name: string, fn: () => Promise<boolean>, target?: () => Page | Frame): Promise<void> => {
    let ok = false;
    try {
      ok = await fn();
    } catch {
      ok = false;
    }
    const hits = await still(name, target ? target() : page);
    steps.push({ step: name, ok, piiHits: hits });
  };
  const pause = (ms: number) => page.waitForTimeout(ms);
  const closeDialog = async () => {
    await page.keyboard.press("Escape").catch(() => undefined);
    await pause(400);
    const close = page
      .locator('[role="dialog"] button[aria-label^="Close"], [role="dialog"] button:has-text("Close"), button[aria-label="Close"]:visible')
      .first();
    if (await close.isVisible().catch(() => false)) await close.click().catch(() => undefined);
    await pause(500);
  };

  try {
    /* ---------------------------------------------------------------- desktop catalog */
    if (phase === "7") {
      await step("desktop-catalog-overview", async () => {
        const resp = await page.goto(`${baseUrl}/embed/admin/master-catalog`, { waitUntil: "load", timeout: 60_000 });
        await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
        await page.waitForSelector('[data-testid="portal-search-input"]', { timeout: 30_000 }).catch(() => undefined);
        await pause(2500);
        return (resp?.status() ?? 0) === 200;
      });

      await step("desktop-filter-pills-and-readiness", async () => {
        await page.mouse.wheel(0, 380);
        await pause(1800);
        await page.mouse.wheel(0, 420);
        await pause(1800);
        await page.mouse.wheel(0, -800);
        await pause(900);
        return true;
      });

      await step("desktop-lead-time-studio", async () => {
        const btn = page.locator('[data-testid="portal-lead-time-studio-btn"]');
        await btn.scrollIntoViewIfNeeded();
        await btn.click();
        await page.waitForSelector('[data-testid="lead-time-studio-modal"]', { timeout: 10_000 });
        await page.waitForSelector('[data-testid="lead-time-default-in_house"]', { timeout: 15_000 }).catch(() => undefined);
        await pause(2800);
        return page.locator('[data-testid="lead-time-studio-modal"]').isVisible();
      });
      await closeDialog();

      await step("desktop-product-drawer-lead-time", async () => {
        const search = page.locator('[data-testid="portal-search-input"]');
        await search.click();
        await search.fill(FOCUS_SKU);
        await pause(1800);
        // Expand the matching family card, then its child row's Edit button opens the drawer.
        await page.locator('[data-testid*="-toggle-"]').first().click({ timeout: 8_000 });
        await pause(900);
        await page.locator(`[data-testid$="-edit-${FOCUS_SKU}"]`).first().click({ timeout: 8_000 });
        await page.waitForSelector('[data-testid="lead-time-drawer-control"]', { timeout: 20_000 });
        // The drawer scrolls to its focus section after it loads; scroll to the lead-time line after that.
        await pause(1800);
        await page.evaluate(() =>
          document.querySelector('[data-testid="lead-time-drawer-control"]')?.scrollIntoView({ block: "center" }),
        );
        await pause(2200);
        return page.locator('[data-testid="lead-time-drawer-control"]').isVisible();
      });
      await closeDialog();
      await page.keyboard.press("Escape").catch(() => undefined);
      await pause(600);

      await step("desktop-sync-and-health-plugin-version", async () => {
        await page.locator('[data-testid="workspace-view-sync"]').click({ timeout: 10_000 });
        await pause(1500);
        const note = page.locator('[data-testid="certified-gate-note"]');
        await note.scrollIntoViewIfNeeded({ timeout: 15_000 });
        await pause(2500);
        return /ccpatio-hub-shipping\.zip v1\.8\.23/.test((await note.textContent()) ?? "");
      });

      await step("desktop-woo-harvest-diff-modal", async () => {
        const open = page.locator('[data-testid="open-woo-harvest-diff-modal"]');
        await open.scrollIntoViewIfNeeded();
        await open.click({ timeout: 10_000 });
        await pause(2500);
        return true;
      });
      await closeDialog();

    } else {
      const openCatalog = async (): Promise<boolean> => {
        const resp = await page.goto(`${baseUrl}/embed/admin/master-catalog`, { waitUntil: "load", timeout: 60_000 });
        await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => undefined);
        await page.waitForSelector('[data-testid="portal-search-input"]', { timeout: 30_000 }).catch(() => undefined);
        return (resp?.status() ?? 0) === 200;
      };
      const clickIfThere = async (selector: string, wait = 900): Promise<boolean> => {
        const el = page.locator(selector).first();
        if ((await el.count()) === 0) return false;
        await el.scrollIntoViewIfNeeded().catch(() => undefined);
        await el.click({ timeout: 8_000 });
        await pause(wait);
        return true;
      };

      await step("desktop-system-pulse", async () => {
        const ok = await openCatalog();
        await page.waitForSelector('[data-testid="hub-system-pulse"]', { timeout: 20_000 });
        await pause(2200);
        await clickIfThere('[data-testid="hub-system-status-chip"]', 1800);
        const panel = await page.locator('[data-testid="hub-system-status-panel"]').isVisible();
        await clickIfThere('[data-testid="hub-system-status-chip"]', 600);
        return ok && panel;
      });

      await step("desktop-cascading-explorer", async () => {
        await page.waitForSelector('[data-testid^="explorer-collection-"]:not([data-testid="explorer-collection-all"])', { timeout: 20_000 });
        const pick = (await page.locator('[data-testid="explorer-collection-ocean"]').count()) > 0
          ? '[data-testid="explorer-collection-ocean"]'
          : '[data-testid^="explorer-collection-"]:not([data-testid="explorer-collection-all"])';
        await clickIfThere(pick, 1500);
        await clickIfThere('[data-testid^="explorer-category-"]:not([data-testid="explorer-category-all"])', 1500);
        await clickIfThere('[data-testid="explorer-lens-live"], [data-testid="explorer-lens-ready_to_certify"]', 1500);
        const pressed = (await page.locator(pick).first().getAttribute("aria-pressed")) === "true";
        await clickIfThere('[data-testid="explorer-lens-all"]', 500);
        await clickIfThere('[data-testid="explorer-category-all"]', 500);
        await clickIfThere('[data-testid="explorer-collection-all"]', 700);
        return pressed;
      });

      await step("desktop-studio-card-expanded", async () => {
        await clickIfThere('[data-testid="explorer-view-studio"]', 600);
        const search = page.locator('[data-testid="portal-search-input"]');
        await search.click();
        await search.fill(FOCUS_SKU);
        await pause(1600);
        await page.locator('[data-testid^="website-family-toggle-"]').first().click({ timeout: 8_000 });
        await pause(800);
        const open = page.locator('[data-studio-open="true"]').first();
        await open.scrollIntoViewIfNeeded({ timeout: 8_000 });
        await pause(2200);
        return (await open.count()) > 0;
      });

      await step("desktop-walk-me-through-tour", async () => {
        await page.evaluate(() => {
          const root = document.querySelector('[data-testid="ecommerce-certification-portal"]');
          if (root) root.scrollTop = 0;
        });
        await pause(400);
        await clickIfThere('[data-testid="hub-tour-launch-btn"]', 1600);
        for (let i = 0; i < 6; i += 1) {
          await page.keyboard.press("ArrowRight");
          await pause(950);
        }
        const last = await page.locator('[data-testid="hub-tour-step-7"]').isVisible();
        return last;
      });
      await page.keyboard.press("Escape").catch(() => undefined);
      await pause(500);

      await step("desktop-lead-time-studio-picker", async () => {
        await clickIfThere('[data-testid="portal-lead-time-studio-btn"]', 600);
        await page.waitForSelector('[data-testid="lead-time-default-in_house"]', { timeout: 15_000 }).catch(() => undefined);
        await pause(1200);
        await clickIfThere('[data-testid="lead-time-scope-vendor"]', 1000);
        await clickIfThere('[data-testid^="lead-time-option-"]', 900);
        await clickIfThere('[data-testid="lead-time-preset-twenty-business-days"]', 1000);
        await clickIfThere('[data-testid="lead-time-scope-family_sku"]', 900);
        const search = page.locator('[data-testid="lead-time-picker-search"]');
        if ((await search.count()) > 0) {
          await search.fill("Ocean");
          await pause(900);
        }
        await clickIfThere('[data-testid^="lead-time-option-"]', 700);
        await clickIfThere('[data-testid="lead-time-preset-six-eight-weeks"]', 600);
        await page.locator('[data-testid="lead-time-badge-preview"]').scrollIntoViewIfNeeded().catch(() => undefined);
        await pause(1800);
        return page.locator('[data-testid="lead-time-badge-preview"]').isVisible();
      });
      await closeDialog();

      await step("desktop-product-drawer-lead-time", async () => {
        await page.locator(`[data-testid$="-edit-${FOCUS_SKU}"]`).first().click({ timeout: 8_000 });
        await page.waitForSelector('[data-testid="lead-time-drawer-control"]', { timeout: 20_000 });
        await pause(1600);
        await page.evaluate(() =>
          document.querySelector('[data-testid="lead-time-drawer-control"]')?.scrollIntoView({ block: "center" }),
        );
        await pause(2000);
        return page.locator('[data-testid="lead-time-drawer-control"]').isVisible();
      });
      await closeDialog();
      await page.keyboard.press("Escape").catch(() => undefined);
      await pause(500);

      await step("desktop-sync-health-live-actions-zone", async () => {
        await page.locator('[data-testid="workspace-view-sync"]').click({ timeout: 10_000 });
        await page.waitForSelector('[data-testid="sync-safe-actions"]', { timeout: 15_000 });
        await page.locator('[data-testid="sync-safe-actions"]').scrollIntoViewIfNeeded();
        await pause(1800);
        // Opening the zone only shows the buttons (each still asks for confirmation); nothing is clicked.
        await clickIfThere('[data-testid="sync-live-actions-zone-toggle"]', 2200);
        const zoneOpen = await page.locator('[data-testid="sync-live-actions-zone"][data-open="true"]').isVisible();
        const safe = (await page.locator('[data-testid="sync-safe-download-plugin"]').textContent()) ?? "";
        return zoneOpen && /v1\.8\.23/.test(safe);
      });
    }

    /* ---------------------------------------------------------------- phone /m (both themes) */
    // /m pages answer `frame-ancestors 'none'` (correctly), so they cannot be iframed. A second,
    // non-recorded 390×844 phone context (same redactor, same egress block) renders each screen,
    // and the recorded stage page shows that phone screen beside a caption.
    const phoneCtx = await browser.newContext({ viewport: PHONE, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await phoneCtx.addInitScript(REDACTOR);
    const phoneOrigin = new URL(baseUrl).origin;
    await phoneCtx.route("**/*", (route) => {
      const r = route.request();
      if (new URL(r.url()).origin === phoneOrigin || r.url().startsWith("data:") || r.method() === "GET") return route.continue();
      external.blocked += 1;
      return route.abort();
    });
    await phoneCtx.addCookies([{ name: "ccpatio_m_session", value: staffCookie, url: baseUrl }]);
    const phone: Page = await phoneCtx.newPage();
    let stageReady = false;
    const showPhone = async (
      theme: "dark" | "daylight",
      route: string,
      caption: string,
      scrollSelector?: string,
    ): Promise<boolean> => {
      await phoneCtx.addCookies([{ name: "ccpatio_m_theme", value: theme, url: baseUrl }]);
      const resp = await phone.goto(`${baseUrl}${route}`, { waitUntil: "load", timeout: 30_000 });
      await phone.waitForLoadState("networkidle", { timeout: 3_000 }).catch(() => undefined);
      await phone.waitForTimeout(500);
      if (scrollSelector) {
        await phone.evaluate((sel: string) => document.querySelector(sel)?.scrollIntoView({ block: "start" }), scrollSelector);
        await phone.waitForTimeout(700);
      }
      const shot = (await phone.screenshot({ type: "png" })).toString("base64");
      if (!stageReady) {
        await page.goto(`${baseUrl}/api/feeds/llms.txt`, { waitUntil: "load", timeout: 30_000 });
        await page.evaluate(
          (args: { w: number; h: number }) => {
            document.open();
            document.write(
              '<!doctype html><html><head><meta charset="utf-8"><title>Hub phone walkthrough</title></head>' +
                '<body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;gap:56px;background:#0f1115;font-family:system-ui,sans-serif">' +
                '<div style="color:#e8e4dc;max-width:380px"><p style="letter-spacing:.12em;font-size:12px;text-transform:uppercase;opacity:.7;margin:0 0 8px">CC Patio Hub · phone app</p>' +
                '<h1 id="qa-caption" style="font-size:30px;font-weight:600;margin:0 0 12px"></h1><p id="qa-theme" style="opacity:.8;margin:0"></p></div>' +
                `<img id="qa-phone" alt="Phone screen" style="width:${args.w}px;height:${args.h}px;border:10px solid #2a2d33;border-radius:44px;background:#000;object-fit:cover;transition:opacity .35s" />` +
                "</body></html>",
            );
            document.close();
          },
          { w: Math.round(PHONE.width * 0.98), h: Math.round(PHONE.height * 0.98) },
        );
        stageReady = true;
      }
      await page.evaluate(
        (args: { caption: string; theme: string; src: string }) => {
          const cap = document.getElementById("qa-caption");
          const th = document.getElementById("qa-theme");
          if (cap) cap.textContent = args.caption;
          if (th) th.textContent = args.theme;
          const img = document.getElementById("qa-phone") as HTMLImageElement | null;
          if (img) img.src = args.src;
        },
        { caption, theme: theme === "dark" ? "Showroom Dark" : "Arizona Daylight", src: `data:image/png;base64,${shot}` },
      );
      await pause(1700);
      const themeAttr = await phone.getAttribute("[data-m-theme]", "data-m-theme").catch(() => null);
      return (resp?.status() ?? 0) < 400 && (themeAttr === null || themeAttr === theme);
    };

    const tour: Array<[string, string, string]> = [
      ["/m/products", "Products", "phone-products"],
      ["/m/capture", "Capture", "phone-capture"],
      ["/m/docs", "Docs", "phone-docs"],
      ["/m/review", "Review", "phone-review"],
      ["/m/delivery", "Orders", "phone-orders"],
    ];
    const feeds = '[data-m-app-tile="feeds"]';
    // Phase 8 keeps the phone segment short (desktop is the focus): Products, Review, Orders + Apps.
    const darkTour = phase === "7" ? tour : tour.filter(([, , id]) => id !== "phone-capture" && id !== "phone-docs");
    for (const [route, caption, id] of darkTour) {
      await step(`${id}-dark`, () => showPhone("dark", route, caption), () => phone);
    }
    await step("phone-apps-feeds-card-dark", () => showPhone("dark", "/m/apps", "Apps · Storefront Quality & Feeds", feeds), () => phone);
    for (const [route, caption, id] of phase === "7" ? [tour[0]!, tour[3]!] : [tour[0]!]) {
      await step(`${id}-daylight`, () => showPhone("daylight", route, caption), () => phone);
    }
    await step("phone-apps-feeds-card-daylight", () => showPhone("daylight", "/m/apps", "Apps · Storefront Quality & Feeds", feeds), () => phone);
    await phoneCtx.close();
  } finally {
    const video = page.video();
    await ctx.close();
    const target = path.join(outDir, `ANVIL_HUB_PHASE_${phase}_WALKTHROUGH.webm`);
    if (video) {
      await video.saveAs(target);
      await video.delete().catch(() => undefined);
    }
    await browser.close();
    fs.rmSync(rawDir, { recursive: true, force: true });

    if (stills.length > 0) {
      const sharp = (await import("sharp")).default;
      const cols = 4;
      const tw = 480;
      const th = 300;
      const rows = Math.ceil(stills.length / cols);
      const tiles = await Promise.all(
        stills.map(async (file, i) => ({
          input: await sharp(file).resize(tw, th, { fit: "contain", background: "#0f1115" }).png().toBuffer(),
          left: (i % cols) * tw,
          top: Math.floor(i / cols) * th,
        })),
      );
      await sharp({ create: { width: cols * tw, height: rows * th, channels: 3, background: "#0f1115" } })
        .composite(tiles)
        .png()
        .toFile(path.join(keyDir, "contact-sheet.png"));
    }
    const size = fs.existsSync(target) ? fs.statSync(target).size : 0;
    const summary = {
      video: path.relative(process.cwd(), target).replace(/\\/g, "/"),
      bytes: size,
      seconds: Math.round((Date.now() - started) / 1000),
      keyframes: stills.length,
      externalNonGetBlocked: external.blocked,
      steps,
    };
    console.log(JSON.stringify(summary, null, 2));
  }
}

run().catch((err: unknown) => {
  console.error(`walkthrough failed: ${err instanceof Error ? err.message.slice(0, 200) : "unknown error"}`);
  process.exitCode = 1;
});

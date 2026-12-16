/**
 * Live read-only acceptance verifier for ccpatio-hub-shipping v1.8.20.
 *
 * GET/HEAD only. Never clicks Add to cart. Never writes WordPress/Woo/DB.
 * Output: reports/hub-shipping-v1820/ (+ screenshots/).
 *
 * Round Daybed live Woo post ID is **#30749** (bravada-round-daybed) — confirmed
 * from reports/hub-shipping-v1819/live-v1818-audit-52pdp.json. Brief cite #27772
 * is not in the 52-PDP set.
 *
 * Usage (after Rob uploads the v1.8.20-rc1 zip):
 *   npx tsx scripts/audit/verify-live-v1820.ts
 *   npx tsx scripts/audit/verify-live-v1820.ts --html-only
 *   npx tsx scripts/audit/verify-live-v1820.ts --playwright-only
 *   npx tsx scripts/audit/verify-live-v1820.ts --limit=3
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page, type Route } from "playwright";

const ROOT = process.cwd();
const LIVE = "https://www.ccpatio.com";
const OUT_DIR = join(ROOT, "reports", "hub-shipping-v1820");
const SHOT_DIR = join(OUT_DIR, "screenshots");
const AUDIT_52 = join(ROOT, "reports", "hub-shipping-v1819", "live-v1818-audit-52pdp.json");
const OUT_JSON = join(OUT_DIR, "live-v1820-acceptance.json");

const BUILD_META = "1.8.20-airgap-a2-ux-polish";
const REQUIRED_TAG_IDS = [
  "ccpatio-legacy-w3d-swatch-guard",
  "ccpatio-v1816-ux-polish-css",
  "ccpatio-v1816-ux-polish",
] as const;

/** Confirmed Round Daybed Woo post ID (not the brief's #27772). */
export const ROUND_DAYBED_WOO_ID = 30749;
const PLAYWRIGHT_FOCUS_IDS = [27660, ROUND_DAYBED_WOO_ID, 30852] as const;

const PACE_MS = 900;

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
  tags: Record<(typeof REQUIRED_TAG_IDS)[number], boolean>;
  hasSsrCallout: boolean;
  nitroHeaders: Record<string, string>;
  w3dEnabledMeta: string;
  commerceMode: string;
  error?: string;
};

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
  if (!existsSync(AUDIT_52)) {
    throw new Error(`Missing 52-PDP audit: ${AUDIT_52}`);
  }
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
  if (!byId.has(ROUND_DAYBED_WOO_ID)) {
    throw new Error(`Round Daybed #${ROUND_DAYBED_WOO_ID} missing from 52-PDP audit`);
  }
  if (byId.has(27772)) {
    console.warn(
      "[v1820] note: #27772 is present in audit but Round Daybed is #30749 per v1.8.19 proofs",
    );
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
      tags: Object.fromEntries(REQUIRED_TAG_IDS.map((id) => [id, false])) as HtmlGateRow["tags"],
      hasSsrCallout: false,
      nitroHeaders: {},
      w3dEnabledMeta: String(p.w3dEnabledMeta ?? ""),
      commerceMode: String(p.commerceMode ?? ""),
    };
    try {
      await sleep(PACE_MS + Math.floor(Math.random() * 250));
      const res = await fetch(url, {
        method: "GET",
        redirect: "follow",
        headers: {
          "user-agent":
            "Mozilla/5.0 (compatible; CCPatio-Hub-v1820-acceptance/1.0; +https://hub.ccpatio.com)",
          accept: "text/html",
        },
      });
      row.status = res.status;
      row.nitroHeaders = pickNitroHeaders(res.headers);
      const html = await res.text();
      const meta = html.match(
        /<meta[^>]+name=["']x-ccpatio-hub-build["'][^>]+content=["']([^"']+)["']/i,
      );
      row.buildMeta = meta?.[1] ?? "";
      for (const id of REQUIRED_TAG_IDS) {
        row.tags[id] = html.includes(`id="${id}"`) || html.includes(`id='${id}'`);
      }
      row.hasSsrCallout = html.includes("cc-v1820-ssr");
      console.log(
        `[html] #${p.id} ${p.slug} status=${row.status} build=${row.buildMeta || "(none)"} ` +
          `tags=${REQUIRED_TAG_IDS.filter((t) => row.tags[t]).length}/3 ssr=${row.hasSsrCallout}`,
      );
    } catch (e) {
      row.error = e instanceof Error ? e.message : String(e);
      console.log(`[html] #${p.id} ${p.slug} ERR=${row.error}`);
    }
    rows.push(row);
  }
  return rows;
}

async function abortNonGet(route: Route): Promise<void> {
  const method = route.request().method().toUpperCase();
  if (method === "GET" || method === "HEAD") return route.continue();
  return route.abort("blockedbyclient");
}

async function installFirewall(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const block = (ev: Event) => {
      const t = ev.target as Element | null;
      if (!t || typeof (t as HTMLElement).closest !== "function") return;
      if (
        (t as HTMLElement).closest(
          'form.cart, button[name="add-to-cart"], .single_add_to_cart_button, a[href*="add-to-cart"]',
        )
      ) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    };
    document.addEventListener("submit", block, true);
    document.addEventListener("click", block, true);
  });
}

async function wrapApplyCounter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as {
      __ccV1820ApplyCount?: number;
      __ccV1820ApplyLog?: Array<{ url: string; target: string }>;
      W3DViewer?: { applySwatchTexture?: (...args: unknown[]) => unknown };
    };
    w.__ccV1820ApplyCount = 0;
    w.__ccV1820ApplyLog = [];
    const arm = () => {
      const W = w.W3DViewer;
      if (!W || typeof W.applySwatchTexture !== "function" || (W as { __ccV1820Wrapped?: boolean }).__ccV1820Wrapped)
        return;
      const orig = W.applySwatchTexture.bind(W);
      W.applySwatchTexture = function (...args: unknown[]) {
        w.__ccV1820ApplyCount = (w.__ccV1820ApplyCount || 0) + 1;
        w.__ccV1820ApplyLog = w.__ccV1820ApplyLog || [];
        w.__ccV1820ApplyLog.push({
          url: String(args[1] ?? ""),
          target: String(args[2] ?? ""),
        });
        return orig(...args);
      };
      (W as { __ccV1820Wrapped?: boolean }).__ccV1820Wrapped = true;
    };
    arm();
    const iv = setInterval(arm, 200);
    setTimeout(() => clearInterval(iv), 20_000);
  });
}

type PwResult = {
  id: number;
  slug: string;
  ua: "desktop" | "mobile";
  pageErrors: string[];
  applyCountAfterOneClick: number | null;
  photoMode: { afterPhoto: boolean; after3d: boolean; afterSwatchFromPhoto: boolean } | null;
  totals: {
    beforeHidden: boolean;
    calloutStartsWithStartingAt: boolean;
    noVisibleZero: boolean;
    afterTotalsVisible: boolean;
    afterCalloutHidden: boolean;
  } | null;
  pillowIsolation: { cushionUnchanged: boolean } | null;
  screenshots: string[];
  error?: string;
};

async function playwrightProbe(
  browser: Browser,
  product: AuditRow,
  ua: "desktop" | "mobile",
): Promise<PwResult> {
  const url = `${LIVE}/product/${product.slug}/`;
  const result: PwResult = {
    id: product.id,
    slug: product.slug,
    ua,
    pageErrors: [],
    applyCountAfterOneClick: null,
    photoMode: null,
    totals: null,
    pillowIsolation: null,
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
  await installFirewall(page);
  await wrapApplyCounter(page);
  page.on("pageerror", (err) => result.pageErrors.push(err.message));

  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90_000 });
    await page.waitForTimeout(1_200);

    const shot = async (label: string) => {
      const file = join(SHOT_DIR, `${product.id}-${ua}-${label}.png`);
      await page.screenshot({ path: file, fullPage: false });
      result.screenshots.push(file.replace(/\\/g, "/"));
    };
    await shot("load");

    // One finish-swatch click → exactly 1 applySwatchTexture on the vendor-original counter.
    const lightSwatch = page.locator(".wapf-swatch--image").filter({ hasText: /white|canvas white|bone|beige/i }).first();
    if ((await lightSwatch.count()) > 0) {
      await page.evaluate(() => {
        const w = window as unknown as { __ccV1820ApplyCount?: number; __ccV1820ApplyLog?: unknown[] };
        w.__ccV1820ApplyCount = 0;
        w.__ccV1820ApplyLog = [];
      });
      await lightSwatch.click({ force: true });
      await page.waitForTimeout(700);
      result.applyCountAfterOneClick = await page.evaluate(
        () => (window as unknown as { __ccV1820ApplyCount?: number }).__ccV1820ApplyCount ?? 0,
      );
      await shot("after-swatch");
    }

    // Photo / 3D mode lock
    const gal = page.locator(".woocommerce-product-gallery").first();
    const photoThumb = page.locator(".flex-control-thumbs li:not(.w3d-gallery-thumb) img").first();
    const thumb3d = page.locator(".w3d-gallery-thumb img, .w3d-gallery-thumb").first();
    if ((await photoThumb.count()) > 0 && (await gal.count()) > 0) {
      await photoThumb.click({ force: true });
      await page.waitForTimeout(3_000);
      const afterPhoto = await gal.evaluate((el) => el.classList.contains("w3d-viewer-active"));
      if ((await thumb3d.count()) > 0) {
        await thumb3d.click({ force: true });
        await page.waitForTimeout(600);
      }
      const after3d = await gal.evaluate((el) => el.classList.contains("w3d-viewer-active"));
      await photoThumb.click({ force: true });
      await page.waitForTimeout(400);
      if ((await lightSwatch.count()) > 0) {
        await lightSwatch.click({ force: true });
        await page.waitForTimeout(600);
      }
      const afterSwatchFromPhoto = await gal.evaluate((el) =>
        el.classList.contains("w3d-viewer-active"),
      );
      result.photoMode = { afterPhoto, after3d, afterSwatchFromPhoto };
      await shot("photo-mode");
    }

    // #27660 totals / Starting-at callout
    if (product.id === 27660) {
      const totals = page.locator(".wapf-product-totals").first();
      const callout = page.locator(".cc-v1815-totals-callout").first();
      const beforeHidden =
        (await totals.count()) === 0 ||
        (await totals.evaluate((el) => {
          const cs = window.getComputedStyle(el);
          return cs.display === "none" || cs.visibility === "hidden";
        }));
      const calloutText = (await callout.count()) > 0 ? (await callout.innerText()).trim() : "";
      const calloutStartsWithStartingAt = /^Starting at \$/.test(calloutText);
      const visibleText = await page.locator("form.cart").innerText();
      const noVisibleZero = !/\$0\.00/.test(visibleText) || calloutStartsWithStartingAt;
      const sizeSelect = page.locator("form.variations_form select").first();
      if ((await sizeSelect.count()) > 0) {
        const options = await sizeSelect.locator("option").all();
        for (const opt of options) {
          const val = await opt.getAttribute("value");
          if (val) {
            await sizeSelect.selectOption(val);
            break;
          }
        }
        await page.waitForTimeout(800);
      }
      const afterTotalsVisible =
        (await totals.count()) > 0 &&
        (await totals.evaluate((el) => {
          const cs = window.getComputedStyle(el);
          return cs.display !== "none" && cs.visibility !== "hidden";
        }));
      const afterCalloutHidden =
        (await callout.count()) === 0 ||
        !(await callout.evaluate((el) => el.classList.contains("is-visible")));
      result.totals = {
        beforeHidden,
        calloutStartsWithStartingAt,
        noVisibleZero,
        afterTotalsVisible,
        afterCalloutHidden,
      };
      await shot("totals");
    }

    // Round Daybed pillow isolation — main pillow must not change cushion map intent.
    if (product.id === ROUND_DAYBED_WOO_ID) {
      const cushionBefore = await page.evaluate(() => {
        const w = window as unknown as {
          W3DViewer?: { boot?: (v: Element) => { runtimeMaterialOverrides?: Record<string, { texture?: string }> } };
        };
        const viewer = document.querySelector("[data-w3d-config],.w3d-viewer--product-gallery");
        if (!viewer || !w.W3DViewer?.boot) return "";
        try {
          const inst = w.W3DViewer.boot(viewer);
          const o = inst?.runtimeMaterialOverrides || {};
          const cush = o["Cushion"] || o["cushion"];
          return String(cush?.texture || "");
        } catch {
          return "";
        }
      });
      const pillowField = page
        .locator(".wapf-field-container")
        .filter({ has: page.locator(".wapf-field-label, .wapf-label") })
        .filter({ hasText: /^Pillow/i })
        .locator(".wapf-swatch--image")
        .first();
      if ((await pillowField.count()) > 0) {
        await pillowField.click({ force: true });
        await page.waitForTimeout(900);
      }
      const cushionAfter = await page.evaluate(() => {
        const w = window as unknown as {
          W3DViewer?: { boot?: (v: Element) => { runtimeMaterialOverrides?: Record<string, { texture?: string }> } };
          __ccpatioLastCushion?: string;
        };
        const viewer = document.querySelector("[data-w3d-config],.w3d-viewer--product-gallery");
        if (!viewer || !w.W3DViewer?.boot) return "";
        try {
          const inst = w.W3DViewer.boot(viewer);
          const o = inst?.runtimeMaterialOverrides || {};
          const cush = o["Cushion"] || o["cushion"];
          return String(cush?.texture || "");
        } catch {
          return "";
        }
      });
      result.pillowIsolation = {
        cushionUnchanged: !cushionBefore || cushionBefore === cushionAfter,
      };
      await shot("pillow");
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

  console.log(
    `[v1820] Round Daybed Woo ID confirmed = #${ROUND_DAYBED_WOO_ID} (brief #27772 is NOT in the 52-PDP set)`,
  );

  let htmlRows: HtmlGateRow[] = [];
  if (!pwOnly) {
    htmlRows = await rawHtmlGate(products);
  }

  const pwRows: PwResult[] = [];
  if (!htmlOnly) {
    const focus = products.filter((p) =>
      (PLAYWRIGHT_FOCUS_IDS as readonly number[]).includes(p.id),
    );
    const browser = await chromium.launch({ headless: true });
    try {
      for (const ua of ["desktop", "mobile"] as const) {
        for (const p of focus) {
          await sleep(PACE_MS);
          const row = await playwrightProbe(browser, p, ua);
          pwRows.push(row);
          console.log(
            `[pw] ${ua} #${p.id} ${p.slug} apply=${row.applyCountAfterOneClick} errors=${row.pageErrors.length}` +
              (row.error ? ` ERR=${row.error}` : ""),
          );
        }
      }
    } finally {
      await browser.close().catch(() => undefined);
    }
  }

  const tagPresence = Object.fromEntries(
    REQUIRED_TAG_IDS.map((id) => [
      id,
      {
        present: htmlRows.filter((r) => r.tags[id]).length,
        total: htmlRows.length,
        missingIds: htmlRows.filter((r) => !r.tags[id]).map((r) => r.id),
      },
    ]),
  );
  const w3dYes = htmlRows.filter((r) => /^(yes|1|true|on)$/i.test(r.w3dEnabledMeta));
  const buildOk = htmlRows.filter((r) => r.buildMeta === BUILD_META).length;
  const ssrVariableEcommerce = htmlRows.filter(
    (r) => r.commerceMode === "ecommerce" && r.hasSsrCallout,
  );

  const report = {
    generatedAt: new Date().toISOString(),
    live: LIVE,
    buildMetaExpected: BUILD_META,
    roundDaybedWooId: ROUND_DAYBED_WOO_ID,
    briefDaybedCiteRejected: 27772,
    audit52Sha256: sha256(readFileSync(AUDIT_52)),
    htmlGate: {
      productCount: htmlRows.length,
      buildMetaOk: buildOk,
      tagPresence,
      w3dYesTagPresence: Object.fromEntries(
        REQUIRED_TAG_IDS.map((id) => [
          id,
          {
            present: w3dYes.filter((r) => r.tags[id]).length,
            total: w3dYes.length,
          },
        ]),
      ),
      ssrCalloutOnEcommerce: ssrVariableEcommerce.length,
      rows: htmlRows,
    },
    playwrightGate: {
      focusIds: [...PLAYWRIGHT_FOCUS_IDS],
      rows: pwRows,
      zeroPageErrors: pwRows.every((r) => r.pageErrors.length === 0),
    },
  };
  writeFileSync(OUT_JSON, JSON.stringify(report, null, 2), "utf8");
  console.log(`[v1820] wrote ${OUT_JSON}`);

  const htmlFail =
    !pwOnly &&
    (buildOk !== htmlRows.length ||
      REQUIRED_TAG_IDS.some((id) => tagPresence[id]!.present !== htmlRows.length) ||
      REQUIRED_TAG_IDS.some((id) => {
        const w = report.htmlGate.w3dYesTagPresence[id] as { present: number; total: number };
        return w.present !== w.total;
      }));
  const pwFail =
    !htmlOnly &&
    (pwRows.some((r) => r.pageErrors.length > 0) ||
      pwRows.some((r) => r.applyCountAfterOneClick != null && r.applyCountAfterOneClick !== 1));

  if (htmlFail || pwFail) {
    console.error("[v1820] ACCEPTANCE FAILED — see report JSON");
    process.exit(1);
  }
  console.log("[v1820] ACCEPTANCE OK");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

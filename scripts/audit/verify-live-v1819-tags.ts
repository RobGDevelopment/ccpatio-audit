/**
 * GET-only live Hub-tag survival sweep for ccpatio-hub-shipping v1.8.19.
 *
 * Prepared for a POST-UPLOAD check. Do NOT run against www.ccpatio.com until an
 * approved upload lands. Against live this script:
 *   - issues GET/HEAD only (every other method is aborted before the network)
 *   - never clicks Add to cart / never submits a form
 *   - writes only under reports/hub-shipping-v1819/
 *   - never writes to Downloads or WordPress
 *
 * Usage (after an approved upload — not during the rc2 gated build):
 *   npx tsx scripts/audit/verify-live-v1819-tags.ts
 *   npx tsx scripts/audit/verify-live-v1819-tags.ts --limit=2
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page, type Route } from "playwright";

const ROOT = process.cwd();
const LIVE = "https://www.ccpatio.com";
const OUT_DIR = join(ROOT, "reports", "hub-shipping-v1819");
const SNAPSHOT_JSON = join(OUT_DIR, "live-v1818-woo-snapshot.json");
const OUT_JSON = join(OUT_DIR, "live-v1819-tag-sweep.json");
const PACE_MS = 1_200;

const HUB_TAGS = [
  "ccpatio-hub-wapf-swatch-cover",
  "ccpatio-legacy-w3d-swatch-guard",
  "ccpatio-v1816-ux-polish-css",
  "ccpatio-v1816-ux-polish",
  "ccpatio-mobile-3d-bridge-css",
  "ccpatio-mobile-3d-bridge-js",
] as const;

type UaKind = "desktop" | "mobile";
type Product = { id: number; slug: string; meta?: Record<string, unknown> };
type TagCounts = Record<(typeof HUB_TAGS)[number], number>;
type Row = {
  id: number;
  slug: string;
  ua: UaKind;
  url: string;
  status: number | null;
  buildMeta: string;
  w3dMetaOn: string | null;
  uxPolishGlobal: string | null;
  tags: TagCounts;
  error?: string;
};

function argValue(name: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : "";
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

async function abortNonGet(route: Route): Promise<void> {
  const req = route.request();
  const method = req.method().toUpperCase();
  if (method === "GET" || method === "HEAD") {
    return route.continue();
  }
  return route.abort("blockedbyclient");
}

async function installFirewall(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const block = (ev: Event) => {
      const t = ev.target as Element | null;
      if (!t || typeof (t as HTMLElement).closest !== "function") return;
      if ((t as HTMLElement).closest('form.cart, button[name="add-to-cart"], .single_add_to_cart_button, a[href*="add-to-cart"]')) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    };
    document.addEventListener("submit", block, true);
    document.addEventListener("click", block, true);
  });
}

async function probe(browser: Browser, product: Product, ua: UaKind): Promise<Row> {
  const url = `${LIVE}/product/${product.slug}/`;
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
  const row: Row = {
    id: product.id,
    slug: product.slug,
    ua,
    url,
    status: null,
    buildMeta: "",
    w3dMetaOn: null,
    uxPolishGlobal: null,
    tags: Object.fromEntries(HUB_TAGS.map((t) => [t, 0])) as TagCounts,
  };
  try {
    const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90_000 });
    row.status = res?.status() ?? null;
    await page.waitForTimeout(800);
    const probed = await page.evaluate((tagIds: string[]) => {
      const tags: Record<string, number> = {};
      for (const id of tagIds) tags[id] = document.querySelectorAll(`#${CSS.escape(id)}`).length;
      return {
        buildMeta: document.querySelector('meta[name="x-ccpatio-hub-build"]')?.getAttribute("content") || "",
        w3dMetaOn: typeof (window as unknown as { CC_W3D_META_ON?: number }).CC_W3D_META_ON === "number"
          ? String((window as unknown as { CC_W3D_META_ON: number }).CC_W3D_META_ON)
          : null,
        uxPolishGlobal: String((window as unknown as { __ccpatioUxPolish?: string }).__ccpatioUxPolish || "") || null,
        tags,
      };
    }, [...HUB_TAGS]);
    row.buildMeta = probed.buildMeta;
    row.w3dMetaOn = probed.w3dMetaOn;
    row.uxPolishGlobal = probed.uxPolishGlobal;
    row.tags = probed.tags as TagCounts;
  } catch (e) {
    row.error = e instanceof Error ? e.message : String(e);
  } finally {
    await ctx.close().catch(() => undefined);
  }
  return row;
}

async function main() {
  if (!existsSync(SNAPSHOT_JSON)) {
    throw new Error(`Missing snapshot: ${SNAPSHOT_JSON}`);
  }
  const snap = JSON.parse(readFileSync(SNAPSHOT_JSON, "utf8")) as { products: Product[] };
  const limit = Number(argValue("limit") || "0");
  const products = limit > 0 ? snap.products.slice(0, limit) : snap.products;
  if (products.length === 0) throw new Error("snapshot has zero products");

  mkdirSync(OUT_DIR, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const rows: Row[] = [];
  try {
    for (const ua of ["desktop", "mobile"] as UaKind[]) {
      for (const p of products) {
        await sleep(PACE_MS + Math.floor(Math.random() * 400));
        const row = await probe(browser, p, ua);
        rows.push(row);
        const present = HUB_TAGS.filter((t) => row.tags[t] > 0).join(",") || "(none)";
        console.log(`[tags] ${ua} #${p.id} ${p.slug} status=${row.status} tags=${present}${row.error ? ` ERR=${row.error}` : ""}`);
      }
    }
  } finally {
    await browser.close().catch(() => undefined);
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    live: LIVE,
    productCount: products.length,
    rowCount: rows.length,
    snapshotSha256: sha256(readFileSync(SNAPSHOT_JSON, "utf8")),
    hubTags: [...HUB_TAGS],
    byUa: Object.fromEntries(
      (["desktop", "mobile"] as UaKind[]).map((ua) => {
        const subset = rows.filter((r) => r.ua === ua);
        const tagPresence = Object.fromEntries(
          HUB_TAGS.map((t) => [t, subset.filter((r) => r.tags[t] > 0).length]),
        );
        return [
          ua,
          {
            rows: subset.length,
            httpOk: subset.filter((r) => r.status === 200).length,
            errors: subset.filter((r) => !!r.error).length,
            tagPresence,
            buildMetaValues: Array.from(new Set(subset.map((r) => r.buildMeta).filter(Boolean))),
          },
        ];
      }),
    ),
    rows,
  };
  writeFileSync(OUT_JSON, JSON.stringify(summary, null, 2), "utf8");
  console.log(`[tags] wrote ${OUT_JSON}`);
  console.log(JSON.stringify(summary.byUa, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

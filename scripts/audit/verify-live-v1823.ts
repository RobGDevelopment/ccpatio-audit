/**
 * Read-only live verifier for the ccpatio-hub-shipping v1.8.23 cutover on www.ccpatio.com.
 *
 * GET requests only: public storefront pages, /llms.txt, and the WooCommerce REST API
 * (`GET /wp-json/wc/v3/products?include=...`) using the Hub's DB-stored production connection,
 * decrypted in memory (never printed or written). The DB read runs in `BEGIN READ ONLY` with
 * an explicit `transaction_read_only = on` assertion. Never sends POST/PUT/PATCH/DELETE.
 *
 * Usage:
 *   npx dotenv -e .env.local -- npx tsx scripts/audit/verify-live-v1823.ts [--bust=<token>]
 *
 * Exit codes: 0 = every check PASS, 1 = at least one FAIL, 2 = read-only DB assertion failed.
 */
import postgres from "postgres";
import { chromium } from "@playwright/test";
import {
  decryptWooCredentials,
  normalizeWooBaseUrl,
  WOO_CREDENTIALS_SERVICE_NAME,
} from "../../src/server/woocommerce/woo-credentials-store";

const STORE = "https://www.ccpatio.com";
const STORE_HOST = new URL(STORE).hostname;
const ALLOWED_HOSTS = new Set<string>([STORE_HOST, STORE_HOST.replace(/^www\./, "")]);
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

const PDP_IN_HOUSE = {
  path: "/product/bravada-sofa/",
  label: "Built to order in 6–8 weeks",
};
const PDP_TENJAM = {
  path: "/product/laylo-lounger/",
  label: "Ships in 20 business days",
};

/** Sampled Woo parents: [id, expected origin kind]. */
const META_SAMPLES: ReadonlyArray<readonly [number, "in_house" | "third_party"]> = [
  [27862, "in_house"],
  [27650, "in_house"],
  [30390, "in_house"],
  [28316, "third_party"],
  [28335, "third_party"],
];

const EXPECT: Record<"in_house" | "third_party", Record<string, string>> = {
  in_house: {
    _ccpatio_lead_time_label: "Built to order in 6–8 weeks",
    _ccpatio_min_handling_days: "30",
    _ccpatio_max_handling_days: "40",
    _ccpatio_origin_kind: "in_house",
  },
  third_party: {
    _ccpatio_lead_time_label: "Ships in 20 business days",
    _ccpatio_min_handling_days: "20",
    _ccpatio_max_handling_days: "20",
    _ccpatio_origin_kind: "third_party",
  },
};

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
}

type Result = { check: string; pass: boolean; detail: string };
const results: Result[] = [];
const record = (check: string, pass: boolean, detail: string): void => {
  results.push({ check, pass, detail });
  writeLine(`${pass ? "PASS" : "FAIL"}  ${check} — ${detail}`);
};

const decode = (s: string): string =>
  s
    .replace(/&#8211;|&ndash;/g, "–")
    .replace(/&amp;/g, "&")
    .replace(/&#039;|&#39;/g, "'")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();

function parseBustArg(argv: string[]): string | null {
  for (const arg of argv) {
    if (arg.startsWith("--bust=")) {
      const val = arg.slice("--bust=".length).trim();
      if (val) return val;
    }
  }
  return null;
}

function storeUrl(pathname: string, bustToken: string | null): string {
  const url = new URL(pathname, STORE);
  if (bustToken) url.searchParams.set("v", bustToken);
  return url.toString();
}

async function getText(
  url: string,
): Promise<{ status: number; body: string; headers: Headers }> {
  const res = await fetch(url, {
    method: "GET",
    headers: { "User-Agent": UA, Accept: "text/html,text/plain,text/markdown,*/*" },
    redirect: "follow",
    signal: AbortSignal.timeout(8000),
  });
  return { status: res.status, body: await res.text(), headers: res.headers };
}

async function checkPdp(
  pdp: { url: string; label: string },
  which: string,
  checkJsonLd: boolean,
): Promise<void> {
  let page: { status: number; body: string; headers: Headers };
  try {
    page = await getText(pdp.url);
  } catch (e) {
    record(`${which} page reachable`, false, e instanceof Error ? e.message : String(e));
    return;
  }
  const build =
    (page.body.match(/<meta name="x-ccpatio-hub-build" content="([^"]+)"/) || [])[1] ??
    null;
  if (which === "in-house PDP") {
    record(
      "plugin v1.8.23 active (x-ccpatio-hub-build meta)",
      Boolean(build) && build!.startsWith("1.8.23-"),
      `HTTP ${page.status}, build=${build ?? "(missing)"}`,
    );
    const ver = page.body.match(/[?&]ver=1\.8\.23-ux\b/);
    writeLine(
      `INFO  asset ?ver=1.8.23-ux on page: ${ver ? "yes" : "no (storefront may enqueue no plugin assets)"}`,
    );
  }
  if (checkJsonLd) {
    const m = page.body.match(
      /<script type="application\/ld\+json" id="ccpatio-hub-jsonld">([\s\S]*?)<\/script>/,
    );
    let type = "";
    if (m) {
      try {
        const j = JSON.parse(m[1]) as {
          "@type"?: unknown;
          "@graph"?: Array<{ "@type"?: unknown }>;
        };
        const nodes: Array<{ "@type"?: unknown }> = Array.isArray(j)
          ? j
          : Array.isArray(j?.["@graph"])
            ? j["@graph"]
            : [j];
        type = nodes
          .map((n) =>
            Array.isArray(n?.["@type"])
              ? (n["@type"] as unknown[]).join("+")
              : String(n?.["@type"] ?? ""),
          )
          .filter(Boolean)
          .join(",");
      } catch {
        type = "(unparseable)";
      }
    }
    record(
      `Hub JSON-LD on ${which} (#ccpatio-hub-jsonld)`,
      Boolean(m) && /(^|,|\+)Product(Group)?(,|\+|$)/.test(type),
      m
        ? `@type=${type || "(none)"}`
        : "block not present (switch off, Hub feed not serving, or page cached)",
    );
  }
  const badge = page.body.match(
    /<p class="ccpatio-hub-lead-time"[^>]*>([\s\S]*?)<\/p>/,
  );
  const text = badge ? decode(badge[1]) : "";
  record(
    `lead-time badge on ${which}`,
    text === pdp.label,
    badge ? `text="${text}" expected="${pdp.label}"` : "badge not present",
  );
}

async function checkBadgeRendered(
  pdps: Array<{ url: string; label: string; which: string }>,
): Promise<void> {
  const browser = await chromium.launch({ headless: true });
  try {
    for (const pdp of pdps) {
      const ctx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        userAgent: UA,
      });
      await ctx.route("**/*", (route) =>
        route.request().method() === "GET" ? route.continue() : route.abort(),
      );
      const page = await ctx.newPage();
      try {
        let navigated = false;
        let lastErr: unknown = null;
        for (let attempt = 1; attempt <= 2; attempt++) {
          try {
            await page.goto(pdp.url, { waitUntil: "load", timeout: 8000 });
            navigated = true;
            break;
          } catch (err) {
            lastErr = err;
          }
        }
        if (!navigated) {
          throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
        }
        await page.waitForTimeout(2_500);
        const info = await page.evaluate(() => {
          const nodes = Array.from(
            document.querySelectorAll<HTMLElement>(".ccpatio-hub-lead-time"),
          );
          const visible = nodes.filter(
            (n) => !n.hidden && n.offsetWidth > 0 && n.offsetHeight > 0,
          );
          const v = visible[0];
          const prev = v?.previousElementSibling as HTMLElement | null | undefined;
          const r = v?.getBoundingClientRect();
          return {
            total: nodes.length,
            visible: visible.length,
            text: (v?.textContent ?? "").replace(/\s+/g, " ").trim(),
            box: r ? `${Math.round(r.width)}x${Math.round(r.height)}` : "",
            afterPrice: Boolean(prev) && /price/.test(String(prev?.className || "")),
          };
        });
        record(
          `lead-time badge rendered on ${pdp.which}`,
          info.visible === 1 && info.text === pdp.label && info.afterPrice,
          `visible=${info.visible}/${info.total}, box=${info.box || "-"}, afterPrice=${info.afterPrice}, text="${info.text}"`,
        );
      } catch (e) {
        record(
          `lead-time badge rendered on ${pdp.which}`,
          false,
          e instanceof Error ? e.message : String(e),
        );
      } finally {
        await ctx.close();
      }
    }
  } finally {
    await browser.close();
  }
}

async function checkLlms(bustToken: string | null): Promise<void> {
  try {
    const r = await getText(storeUrl("/llms.txt", bustToken));
    const first = r.body.split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
    const rankMath = /rank\s*math/i.test(r.body.slice(0, 600));
    record(
      "/llms.txt served from Hub (starts with '# CC Patio')",
      r.status === 200 && first.startsWith("# CC Patio") && !rankMath,
      `HTTP ${r.status}, ${r.body.length} B, type=${r.headers.get("content-type") ?? "?"}, first line="${first.slice(0, 70)}"${rankMath ? ", Rank Math marker present" : ""}`,
    );
  } catch (e) {
    record(
      "/llms.txt served from Hub",
      false,
      e instanceof Error ? e.message : String(e),
    );
  }
}

class ReadOnlyGuardError extends Error {}

async function checkMeta(): Promise<void> {
  const dbUrl = process.env.POSTGRES_URL?.trim() ?? "";
  if (!dbUrl) {
    record(
      "lead-time meta on sampled products",
      false,
      "POSTGRES_URL not loaded (run via dotenv)",
    );
    return;
  }
  const sql = postgres(dbUrl, {
    max: 1,
    prepare: false,
    idle_timeout: 5,
    connect_timeout: 8,
  });
  let encryptedToken: string | null = null;
  try {
    encryptedToken = await sql.begin("read only", async (tx) => {
      const roRows = (await tx.unsafe(
        "show transaction_read_only",
      )) as Array<{ transaction_read_only?: string }>;
      if (roRows[0]?.transaction_read_only !== "on") {
        throw new ReadOnlyGuardError(
          `DB transaction_read_only=${String(roRows[0]?.transaction_read_only ?? "unset")}`,
        );
      }
      const rows = (await tx`
        select encrypted_token
        from vendor_credentials
        where service_name = ${WOO_CREDENTIALS_SERVICE_NAME}
        limit 1
      `) as Array<{ encrypted_token: string | null }>;
      return rows[0]?.encrypted_token ?? null;
    });
  } finally {
    await sql.end({ timeout: 5 });
  }

  const creds = encryptedToken ? decryptWooCredentials(encryptedToken) : null;
  if (!creds) {
    record("lead-time meta on sampled products", false, "Hub Woo connection unavailable");
    return;
  }
  const baseUrl = normalizeWooBaseUrl(creds.baseUrl);
  const host = new URL(baseUrl).hostname;
  if (!ALLOWED_HOSTS.has(host)) {
    record(
      "lead-time meta on sampled products",
      false,
      `Hub Woo connection is not the production store (${host})`,
    );
    return;
  }
  const auth =
    "Basic " + Buffer.from(`${creds.consumerKey}:${creds.consumerSecret}`).toString("base64");
  const ids = META_SAMPLES.map(([id]) => id);
  const res = await fetch(
    `${baseUrl}/wp-json/wc/v3/products?include=${ids.join(",")}&per_page=10&_fields=id,name,meta_data`,
    {
      method: "GET",
      headers: { Authorization: auth, Accept: "application/json", "User-Agent": UA },
      signal: AbortSignal.timeout(8000),
    },
  );
  if (res.status !== 200) {
    record("lead-time meta on sampled products", false, `HTTP ${res.status}`);
    return;
  }
  const rows = (await res.json()) as Array<{
    id: number;
    name?: string;
    meta_data?: Array<{ key: string; value: unknown }>;
  }>;
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const [id, kind] of META_SAMPLES) {
    const p = byId.get(id);
    if (!p) {
      record(`meta #${id} (${kind})`, false, "missing from Woo REST response");
      continue;
    }
    const md = p.meta_data ?? [];
    const problems: string[] = [];
    for (const [k, v] of Object.entries(EXPECT[kind])) {
      const hits = md.filter((m) => m.key === k);
      if (hits.length !== 1) problems.push(`${k} x${hits.length}`);
      else if (String(hits[0].value) !== v) {
        problems.push(`${k}=${JSON.stringify(hits[0].value)}`);
      }
    }
    record(
      `meta #${id} ${p.name ?? ""} (${kind})`,
      problems.length === 0,
      problems.length
        ? problems.join("; ")
        : `4/4 keys, "${EXPECT[kind]._ccpatio_lead_time_label}"`,
    );
  }
}

async function main(): Promise<void> {
  const bustToken = parseBustArg(process.argv.slice(2));
  await selfTestFetchGuard();
  writeLine(
    `v1.8.23 live verifier — ${new Date().toISOString()} — GET only${bustToken ? ` — bust=${bustToken}` : ""}`,
  );
  const inHouseUrl = storeUrl(PDP_IN_HOUSE.path, bustToken);
  const tenjamUrl = storeUrl(PDP_TENJAM.path, bustToken);
  await checkPdp({ url: inHouseUrl, label: PDP_IN_HOUSE.label }, "in-house PDP", true);
  await checkPdp({ url: tenjamUrl, label: PDP_TENJAM.label }, "Tenjam PDP", false);
  await checkBadgeRendered([
    { url: inHouseUrl, label: PDP_IN_HOUSE.label, which: "in-house PDP" },
    { url: tenjamUrl, label: PDP_TENJAM.label, which: "Tenjam PDP" },
  ]);
  await checkLlms(bustToken);
  await checkMeta();
  const failed = results.filter((r) => !r.pass).length;
  writeLine(
    `\n${results.length - failed}/${results.length} PASS${failed ? `, ${failed} FAIL` : ""}`,
  );
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`verifier error: ${msg}\n`);
  process.exit(err instanceof ReadOnlyGuardError ? 2 : 1);
});

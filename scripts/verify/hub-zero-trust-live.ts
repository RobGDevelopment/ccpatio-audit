/**
 * `node scripts/verify/hub-zero-trust.mjs --live-readonly` probe runner (spawned via tsx).
 *
 * Read-only by construction:
 *   - every outbound `fetch` is guarded: anything but GET/HEAD throws and fails the run;
 *   - the hub DB pool is pinned to ONE connection whose session is `default_transaction_read_only`
 *     before the first query, and re-checked after the last one;
 *   - the drift canary runs in `log` mode with an alert sink that fails if it is ever called.
 * `--woo-source=hub-db` ignores WOOCOMMERCE_* env so the hub's vendor_credentials (production) are used.
 *
 * Prints `HUB_ZERO_TRUST_LIVE_REPORT <json>`; exit 1 on any P0 finding, probe error or guard violation.
 */
import { sql } from "drizzle-orm";

const watchdog = setTimeout(() => {
  console.error("[live] watchdog: 90s exceeded");
  process.exit(124);
}, 90_000);
watchdog.unref();

const wooSource = process.argv.find((a) => a.startsWith("--woo-source="))?.split("=")[1] ?? "env";
if (wooSource === "hub-db") {
  delete process.env.WOOCOMMERCE_URL;
  delete process.env.WOOCOMMERCE_CONSUMER_KEY;
  delete process.env.WOOCOMMERCE_CONSUMER_SECRET;
}
process.env.POSTGRES_POOL_MAX = "1";
process.env.STOREFRONT_DRIFT_CANARY_MODE = "log";

const violations: string[] = [];
const requests: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const safeUrl = url.replace(/\?.*$/, "");
  if (method !== "GET" && method !== "HEAD") {
    violations.push(`${method} ${safeUrl}`);
    throw new Error(`[live] GET-only guard blocked ${method} ${safeUrl}`);
  }
  requests.push(`${method} ${safeUrl}`);
  return realFetch(input, init);
}) as typeof fetch;

type Invariants = Record<string, unknown>;

async function main(): Promise<number> {
  const { closeDb, getDb } = await import("@/server/db/client");
  const { defaultStorefrontDriftCanaryDeps, runStorefrontDriftCanary } = await import("@/inngest/storefront-drift-canary");
  const db = getDb();
  let exit = 0;
  const errors: string[] = [];
  let invariants: Invariants = {};
  let report: Awaited<ReturnType<typeof runStorefrontDriftCanary>> | null = null;
  let readOnlyProven = false;
  try {
    await db.execute(sql`set default_transaction_read_only = on`);
    const rows = async (q: ReturnType<typeof sql>) => (await db.execute(q)) as unknown as Array<Record<string, unknown>>;
    const [ro] = await rows(sql`show default_transaction_read_only`);
    if (ro?.default_transaction_read_only !== "on") throw new Error("hub DB session did not enter read-only mode");

    invariants = {
      wooSagaRunsByStatus: await rows(
        sql`select saga_type, status, count(*)::int as n from saga_runs where saga_type like 'woo_order%' group by 1, 2 order by 1, 2`,
      ),
      openDlqEvents: (await rows(sql`select count(*)::int as n from dlq_events where status = 'open'`))[0]?.n ?? null,
      hubListingsWithEnabledCover: (
        await rows(
          sql`select count(*)::int as n from ecommerce_listings where archived_at is null and assigned_addons @> '[{"addonSku":"ADD-PRO-COV","enabled":true}]'::jsonb`,
        )
      )[0]?.n ?? null,
      qboTokenMinutesLeft:
        (
          await rows(
            sql`select round(extract(epoch from (expires_at - now())) / 60)::int as minutes from qbo_auth_tokens limit 1`,
          )
        )[0]?.minutes ?? null,
    };

    const deps = {
      ...defaultStorefrontDriftCanaryDeps(),
      alert: async () => {
        throw new Error("[live] alert sink must never be called in log mode");
      },
    };
    report = await runStorefrontDriftCanary({ step: { run: (_id, fn) => fn() }, deps });

    const [after] = await rows(sql`show default_transaction_read_only`);
    readOnlyProven = after?.default_transaction_read_only === "on";
    if (!readOnlyProven) errors.push("hub DB session left read-only mode mid-run (reconnect?)");
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  } finally {
    await closeDb();
  }

  if (violations.length > 0 || errors.length > 0 || !report || report.counts.P0 > 0) exit = 1;
  const out = {
    wooSource,
    host: report?.host ?? null,
    exit,
    getOnly: { requests: requests.length, violations },
    hubDbReadOnlyProven: readOnlyProven,
    errors,
    invariants,
    canary: report
      ? {
          counts: report.counts,
          webhooks: report.webhooks,
          catalog: report.catalog,
          wapf: report.wapf,
          findings: report.findings,
        }
      : null,
  };
  console.log(`HUB_ZERO_TRUST_LIVE_REPORT ${JSON.stringify(out)}`);
  return exit;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  },
);

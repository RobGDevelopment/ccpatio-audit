/**
 * Read-only post-cutover 72h recon CLI (Horizon 4).
 * postgres begin('read only') + QBO SELECT. Zero writes.
 *
 *   CI=true npx dotenv -e .env.local --override -- tsx scripts/ops/recon-post-cutover-72h.ts
 */
import { loadEnvConfig } from "@next/env";
import postgres from "postgres";
import { eq } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { qbo_auth_tokens } from "@/server/db/schema";
import {
  getQboBaseUrl,
  getQboEnvironment,
  getQboTokenId,
} from "@/server/integrations/qbo/client";
import { stripEnvQuotes } from "@/server/integrations/qbo/oauth";
import {
  createDefaultQboFetchDeps,
  qboFetchWithRefresh,
} from "@/server/integrations/qbo/token-refresh";

loadEnvConfig(process.cwd());

const CUTOVER_DATE = process.env.RECON_CUTOVER_DATE?.trim() || "2026-12-10";
const WOO_MIN_ID = Number(process.env.WOO_LIVE_MIN_ORDER_ID ?? "30930");

async function sqlEnd(db: ReturnType<typeof getDb>): Promise<void> {
  const closable = db as unknown as {
    $client?: { end?: () => Promise<void> };
    end?: () => Promise<void>;
  };
  if (typeof closable.$client?.end === "function") await closable.$client.end();
  else if (typeof closable.end === "function") await closable.end();
}

async function main() {
  const url = process.env.POSTGRES_URL?.trim();
  if (!url) throw new Error("POSTGRES_URL is not set");
  const sql = postgres(url, { max: 1, prepare: false, connect_timeout: 15, idle_timeout: 20 });
  const db = getDb();
  const watchdog = setTimeout(() => {
    void Promise.all([sql.end({ timeout: 2 }), sqlEnd(db)]).finally(() => process.exit(0));
  }, 60_000);
  watchdog.unref?.();

  try {
    const pg = await sql.begin("read only", async (tx) => {
      const incomplete = await tx`
        WITH live_woo_orders AS (
          SELECT
            (payload->>'id')::bigint AS woo_order_id,
            payload->>'status' AS woo_status,
            payload->>'payment_method' AS payment_method,
            (payload->>'total')::numeric AS gross_total,
            MIN(created_at) AS first_ingress_at
          FROM incoming_webhooks
          WHERE source = 'woocommerce'
            AND (payload->>'status') IN ('processing', 'completed')
            AND (payload->>'id')::bigint > ${WOO_MIN_ID}
          GROUP BY (payload->>'id')::bigint, payload->>'status', payload->>'payment_method', (payload->>'total')::numeric
        )
        SELECT
          o.woo_order_id,
          o.payment_method,
          o.gross_total,
          o.first_ingress_at,
          MAX(CASE WHEN s.saga_type = 'woo_order_fulfill' THEN s.status::text END) AS katana_fulfill_status,
          MAX(CASE WHEN s.saga_type = 'woo_order_deposit' THEN s.status::text END) AS qbo_entry1_deposit_status,
          MAX(CASE WHEN s.saga_type = 'woo_stripe_fee' THEN s.status::text END) AS qbo_entry2_fee_status
        FROM live_woo_orders o
        LEFT JOIN saga_runs s
          ON s.correlation_key = ('woo:' || o.woo_order_id::text)
        GROUP BY o.woo_order_id, o.payment_method, o.gross_total, o.first_ingress_at
        HAVING
          COALESCE(MAX(CASE WHEN s.saga_type = 'woo_order_fulfill' THEN s.status::text END), 'MISSING') <> 'completed'
          OR (o.gross_total > 0 AND COALESCE(MAX(CASE WHEN s.saga_type = 'woo_order_deposit' THEN s.status::text END), 'MISSING') <> 'completed')
          OR (o.gross_total > 0 AND o.payment_method LIKE 'stripe%' AND COALESCE(MAX(CASE WHEN s.saga_type = 'woo_stripe_fee' THEN s.status::text END), 'MISSING') <> 'completed')
        ORDER BY o.woo_order_id DESC
        LIMIT 50
      `;

      const health = await tx`
        SELECT 'open_dlq_events' AS bucket, COUNT(*)::int AS cnt
        FROM dlq_events
        WHERE status::text NOT IN ('resolved', 'ignored', 'tombstoned')
        UNION ALL
        SELECT 'quarantined_ledger_triage' AS bucket, COUNT(*)::int AS cnt
        FROM ledger_triage
        WHERE status::text NOT IN ('posted', 'ignored_pre_cutover', 'resolved')
        UNION ALL
        SELECT 'failed_clover_sagas' AS bucket, COUNT(*)::int AS cnt
        FROM saga_runs
        WHERE saga_type LIKE 'clover_%' AND status::text <> 'completed'
      `;
      return { incomplete: [...incomplete], health: [...health] };
    });

    console.log("INCOMPLETE_WOO_SAGAS=" + JSON.stringify(pg.incomplete));
    console.log("HEALTH_BUCKETS=" + JSON.stringify(pg.health));

    const env = getQboEnvironment();
    const targetId = getQboTokenId(env);
    const deps = createDefaultQboFetchDeps({
      env,
      targetId,
      baseUrl: getQboBaseUrl(),
    });
    let [row] = await db
      .select({ realm_id: qbo_auth_tokens.realm_id })
      .from(qbo_auth_tokens)
      .where(eq(qbo_auth_tokens.id, targetId));
    if (!row?.realm_id) {
      [row] = await db
        .select({ realm_id: qbo_auth_tokens.realm_id })
        .from(qbo_auth_tokens)
        .where(eq(qbo_auth_tokens.id, true));
    }
    const realmId = stripEnvQuotes(row?.realm_id ?? undefined);
    if (!realmId) throw new Error("Missing QBO realm");

    const jeQuery =
      `SELECT Id, DocNumber, TxnDate, PrivateNote FROM JournalEntry WHERE TxnDate >= '${CUTOVER_DATE}' MAXRESULTS 500`;
    const jeRes = (await qboFetchWithRefresh(
      `/v3/company/${encodeURIComponent(realmId)}/query?query=${encodeURIComponent(jeQuery)}&minorversion=75`,
      { method: "GET" },
      deps,
    )) as {
      QueryResponse?: {
        JournalEntry?: Array<{
          Id?: string;
          DocNumber?: string;
          TxnDate?: string;
          PrivateNote?: string;
        }>;
      };
    };
    const jes = jeRes.QueryResponse?.JournalEntry ?? [];
    const depIds = new Set<string>();
    const feeIds = new Set<string>();
    for (const je of jes) {
      const doc = String(je.DocNumber ?? "");
      const mDep = doc.match(/^WOO-DEP-(\d+)$/i);
      const mFee = doc.match(/^WOO-FEE-(\d+)$/i);
      if (mDep) depIds.add(mDep[1]!);
      if (mFee) feeIds.add(mFee[1]!);
    }
    const unpairedDeps = [...depIds].filter((id) => !feeIds.has(id));
    console.log(
      "QBO_PAIRING=" +
        JSON.stringify({
          cutoverDate: CUTOVER_DATE,
          jeCount: jes.length,
          wooDepCount: depIds.size,
          wooFeeCount: feeIds.size,
          unpairedDepOrderIds: unpairedDeps.slice(0, 25),
        }),
    );

    const clearingIds = [
      process.env.QBO_STRIPE_CLEARING_ACCOUNT_ID,
      process.env.QBO_CLOVER_CLEARING_ACCOUNT_ID,
      process.env.QBO_GATEWAY_CLEARING_ACCOUNT_ID,
    ]
      .map((v) => String(v ?? "").trim())
      .filter((v) => /^\d+$/.test(v));
    const balances: Array<Record<string, unknown>> = [];
    for (const id of [...new Set(clearingIds)]) {
      const q = `SELECT Id, Name, CurrentBalance, Active FROM Account WHERE Id = '${id}'`;
      const res = (await qboFetchWithRefresh(
        `/v3/company/${encodeURIComponent(realmId)}/query?query=${encodeURIComponent(q)}&minorversion=75`,
        { method: "GET" },
        deps,
      )) as { QueryResponse?: { Account?: Array<Record<string, unknown>> } };
      balances.push({ accountId: id, account: res.QueryResponse?.Account?.[0] ?? null });
    }
    console.log("CLEARING_BALANCES=" + JSON.stringify(balances));
  } finally {
    clearTimeout(watchdog);
    await sql.end({ timeout: 5 });
    await sqlEnd(db);
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });

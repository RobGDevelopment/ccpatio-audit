/**
 * 10s read-only pre-cutover probe #2:
 * - Hub Precise Fawn finish asset + sku_mappings
 * - QBO Account 27 / Clearing CurrentBalance (SELECT only)
 *
 *   CI=true npx dotenv -e .env.local --override -- tsx scripts/ops/probe-precise-fawn-and-qbo-readonly.ts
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

const SKU = "FAB-PRE-FAW";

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
    const hub = await sql.begin("read only", async (tx) => {
      const assets = await tx`
        SELECT sku, display_name, swatch_thumb_url, texture_2k_url, texture_sha256,
               quality_status, updated_at
        FROM ecommerce_finish_assets
        WHERE sku = ${SKU}
        LIMIT 1
      `;
      const mappings = await tx`
        SELECT global_sku, is_active, katana_matched_sku, original_name
        FROM sku_mappings
        WHERE global_sku = ${SKU}
        LIMIT 1
      `;
      return { asset: assets[0] ?? null, mapping: mappings[0] ?? null };
    });

    console.log("PRECISE_FAWN_ASSET=" + JSON.stringify(hub.asset));
    console.log("PRECISE_FAWN_MAPPING=" + JSON.stringify(hub.mapping));

    const thumb = hub.asset && (hub.asset as { swatch_thumb_url?: string }).swatch_thumb_url;
    if (thumb) {
      const head = await fetch(String(thumb), { method: "HEAD" });
      console.log("SWATCH_HTTP=" + head.status);
    }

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

    const depositId = String(process.env.QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID ?? "27").trim();
    const ids = [
      depositId,
      process.env.QBO_GATEWAY_CLEARING_ACCOUNT_ID,
      process.env.QBO_STRIPE_CLEARING_ACCOUNT_ID,
      "236",
    ]
      .map((v) => String(v ?? "").trim())
      .filter((v) => /^\d+$/.test(v));
    for (const id of [...new Set(ids)]) {
      const q = `SELECT Id, Name, CurrentBalance, Active FROM Account WHERE Id = '${id}'`;
      const res = (await qboFetchWithRefresh(
        `/v3/company/${encodeURIComponent(realmId)}/query?query=${encodeURIComponent(q)}&minorversion=75`,
        { method: "GET" },
        deps,
      )) as { QueryResponse?: { Account?: Array<Record<string, unknown>> } };
      console.log("QBO_ACCOUNT_" + id + "=" + JSON.stringify(res.QueryResponse?.Account?.[0] ?? null));
    }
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

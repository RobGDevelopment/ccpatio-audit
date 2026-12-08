/**
 * Surgical Hub DB cleanup: strip throw-pillow + weather-cover assigned_addons
 * from FIN-TJM-* / 3P-* molded listings. Does NOT touch fabric finish rows.
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/cleanup-tjm-pillow-addons.ts --dry-run
 *   npx dotenv -e .env.local -- tsx scripts/ops/cleanup-tjm-pillow-addons.ts --apply
 */
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import postgres from "postgres";
import {
  isMoldedOrThirdPartyNonUpholsteredSku,
  stripUpholsteryAddonsForMoldedThirdParty,
} from "../../src/server/ecommerce/non-upholstered-third-party";

function loadEnvLocal() {
  const p = resolve(process.cwd(), ".env.local");
  if (!existsSync(p)) return;
  for (const line of readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!m) continue;
    let val = m[2]!.trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (!process.env[m[1]!]) process.env[m[1]!] = val;
  }
}

loadEnvLocal();

const apply = process.argv.includes("--apply");
const dryRun = !apply;

async function main() {
  const sql = postgres(process.env.POSTGRES_URL!, { max: 1, prepare: false });
  const rows = await sql`
    SELECT id, global_sku, woo_sku, product_name, assigned_addons
    FROM ecommerce_listings
    WHERE archived_at IS NULL
      AND (global_sku ILIKE 'FIN-TJM-%' OR global_sku ILIKE '3P-%')
    ORDER BY global_sku
  `;

  let changed = 0;
  for (const row of rows) {
    if (!isMoldedOrThirdPartyNonUpholsteredSku(row.global_sku)) continue;
    const before = Array.isArray(row.assigned_addons) ? row.assigned_addons : [];
    const after = stripUpholsteryAddonsForMoldedThirdParty(row.global_sku, before as any);
    const beforeJson = JSON.stringify(before);
    const afterJson = JSON.stringify(after);
    if (beforeJson === afterJson) continue;
    changed += 1;
    console.log(
      JSON.stringify({
        global_sku: row.global_sku,
        name: row.product_name,
        before,
        after,
      }),
    );
    if (apply) {
      await sql`
        UPDATE ecommerce_listings
        SET assigned_addons = ${sql.json(after as any)},
            updated_at = NOW()
        WHERE id = ${row.id}
      `;
    }
  }
  console.log(
    JSON.stringify({
      mode: dryRun ? "dry-run" : "apply",
      scanned: rows.length,
      changed,
    }),
  );
  await sql.end({ timeout: 5 });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

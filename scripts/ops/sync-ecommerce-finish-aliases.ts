/**
 * Idempotent re-seed of sku_aliases from ecommerceFinishAliasRecords().
 *
 * Default: dry-run. Live writes require --apply.
 * Local/test DBs may pass --ensure-canonicals to mint missing finish stubs.
 *
 *   npx dotenv -e .env.local -- tsx scripts/ops/sync-ecommerce-finish-aliases.ts
 *   npx dotenv -e .env.local -- tsx scripts/ops/sync-ecommerce-finish-aliases.ts --apply
 *   npx dotenv -e .env.test.local -- tsx scripts/ops/sync-ecommerce-finish-aliases.ts --apply --ensure-canonicals
 */
import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());

import { closeDb } from "../../src/server/db/client";
import {
  applyEcommerceFinishAliasSync,
  expectedDektonEntzoNiliumAliases,
} from "../../src/server/ecommerce/sync-ecommerce-finish-aliases";
import { ecommerceFinishAliasRecords } from "../../src/server/ecommerce/ecommerce-32-finish-roster";

const APPLY = process.argv.includes("--apply");
const ENSURE = process.argv.includes("--ensure-canonicals");

async function main() {
  const rosterCount = ecommerceFinishAliasRecords().length;
  console.log(
    `\nsku_aliases ← ecommerceFinishAliasRecords()  (roster=${rosterCount})`,
  );
  console.log(`mode=${APPLY ? "APPLY" : "DRY-RUN"} ensureCanonicals=${ENSURE}\n`);

  const result = await applyEcommerceFinishAliasSync({
    dryRun: !APPLY,
    ensureCanonicals: ENSURE,
    actor: "sync-ecommerce-finish-aliases",
  });

  console.log("counts", result.counts);
  console.log(`written=${result.written} applied=${result.applied}`);

  const actionable = result.rows.filter(
    (r) => r.action === "insert" || r.action === "update",
  );
  for (const row of actionable.slice(0, 40)) {
    console.log(
      `  ${row.action.toUpperCase()} ${row.aliasSku} → ${row.canonicalSku}` +
        (row.existingCanonical ? ` (was ${row.existingCanonical})` : ""),
    );
  }
  if (actionable.length > 40) {
    console.log(`  … ${actionable.length - 40} more`);
  }

  const skipped = result.rows.filter((r) =>
    r.action.startsWith("skip_"),
  );
  if (skipped.length) {
    console.log("\nskips:");
    for (const row of skipped) {
      console.log(`  ${row.action} ${row.aliasSku} → ${row.canonicalSku}`);
    }
  }

  // Spot-check Dekton Entzo / Nilium after apply
  if (APPLY) {
    const { getDb } = await import("../../src/server/db/client");
    const { sku_aliases } = await import("../../src/server/db/schema");
    const { inArray } = await import("drizzle-orm");
    const db = getDb();
    const spot = expectedDektonEntzoNiliumAliases();
    const keys = spot.map((s) => s.aliasSku);
    const rows =
      keys.length > 0
        ? await db
            .select()
            .from(sku_aliases)
            .where(inArray(sku_aliases.alias_sku, keys))
        : [];
    const byAlias = new Map(rows.map((r) => [r.alias_sku, r.canonical_sku]));
    console.log("\nDekton Entzo/Nilium spot-check:");
    for (const s of spot) {
      const hit = byAlias.get(s.aliasSku);
      const ok = hit === s.canonicalSku;
      // Active-mapping collisions may remain absent by design.
      const planRow = result.rows.find((r) => r.aliasSku === s.aliasSku);
      if (planRow?.action === "skip_active_mapping_collision") {
        console.log(`  SKIP(collision) ${s.aliasSku}`);
        continue;
      }
      console.log(
        `  ${ok ? "OK" : "MISS"} ${s.aliasSku} → ${s.canonicalSku}` +
          (hit && !ok ? ` (db=${hit})` : ""),
      );
    }
  }

  await closeDb();
}

main().catch(async (err) => {
  console.error(err);
  try {
    await closeDb();
  } catch {
    /* ignore */
  }
  process.exit(1);
});

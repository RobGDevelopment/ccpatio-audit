/**
 * Mandatory live-catalog backup BEFORE any catalog-dims mutation.
 *
 * Dumps finished_goods_catalog, ecommerce_listings, catalog_ship_profiles,
 * ecommerce_finish_assets, finish_intake, sku_aliases, sku_mappings (attrs),
 * and mia_resolution_items into:
 *   C:\Workspace\ccpatio-media-staging\backups\prod-snapshot-<timestamp>.json
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/backup-live-catalog-state.ts
 *   npm run catalog:backup-live
 */
import { loadEnvConfig } from "@next/env";
import fs from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { closeDb, getDb } from "../../src/server/db/client";

loadEnvConfig(process.cwd());

const STAGING_ROOT =
  process.env.CCPATIO_MEDIA_STAGING ?? "C:\\Workspace\\ccpatio-media-staging";
const BACKUPS_DIR = path.join(STAGING_ROOT, "backups");

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

async function dumpTable(label: string, query: string): Promise<unknown[]> {
  const db = getDb();
  const result = await db.execute(sql.raw(query));
  const rows = (result as unknown as { rows?: unknown[] }).rows ?? (result as unknown as unknown[]);
  console.log(`  ${label}: ${Array.isArray(rows) ? rows.length : 0} rows`);
  return Array.isArray(rows) ? rows : [];
}

async function main(): Promise<void> {
  fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  const outPath = path.join(BACKUPS_DIR, `prod-snapshot-${stamp()}.json`);
  console.log(`Backing up live catalog → ${outPath}`);

  const payload = {
    exported_at: new Date().toISOString(),
    phase: "catalog-dims-pills-ssot-and-mia-resolution",
    tables: {
      finished_goods_catalog: await dumpTable(
        "finished_goods_catalog",
        `SELECT * FROM finished_goods_catalog ORDER BY global_sku`,
      ),
      ecommerce_listings: await dumpTable(
        "ecommerce_listings",
        `SELECT * FROM ecommerce_listings WHERE archived_at IS NULL ORDER BY sheet_order, global_sku`,
      ),
      catalog_ship_profiles: await dumpTable(
        "catalog_ship_profiles",
        `SELECT * FROM catalog_ship_profiles ORDER BY global_sku`,
      ),
      ecommerce_finish_assets: await dumpTable(
        "ecommerce_finish_assets",
        `SELECT * FROM ecommerce_finish_assets ORDER BY sku`,
      ),
      finish_intake: await dumpTable(
        "finish_intake",
        `SELECT * FROM finish_intake ORDER BY source_key`,
      ),
      sku_aliases: await dumpTable(
        "sku_aliases",
        `SELECT * FROM sku_aliases ORDER BY alias_sku`,
      ),
      sku_mappings: await dumpTable(
        "sku_mappings",
        `SELECT global_sku, attributes, version, updated_at FROM sku_mappings ORDER BY global_sku`,
      ),
      mia_resolution_items: await dumpTable(
        "mia_resolution_items",
        `SELECT * FROM mia_resolution_items ORDER BY created_at`,
      ).catch(() => {
        console.log("  mia_resolution_items: (table not yet created — empty)");
        return [] as unknown[];
      }),
    },
  };

  fs.writeFileSync(outPath, JSON.stringify(payload, null, 2), "utf8");
  const stat = fs.statSync(outPath);
  if (stat.size <= 0) {
    throw new Error(`Backup file is empty: ${outPath}`);
  }
  console.log(`OK backup ${stat.size} bytes → ${outPath}`);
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

/**
 * Apply additive 0064_catalog_dims_ssot_and_mia_resolution.sql to live Supabase.
 * Idempotent (IF NOT EXISTS / ADD COLUMN IF NOT EXISTS). Zero drops.
 *
 * Usage: npm run catalog:apply-dims-migration
 */
import { loadEnvConfig } from "@next/env";
import fs from "node:fs";
import path from "node:path";
import postgres from "postgres";

loadEnvConfig(process.cwd());

async function main(): Promise<void> {
  const url = process.env.POSTGRES_URL;
  if (!url) throw new Error("POSTGRES_URL is not set");
  const sqlPath = path.resolve(
    process.cwd(),
    "src/server/db/migrations/0064_catalog_dims_ssot_and_mia_resolution.sql",
  );
  const body = fs.readFileSync(sqlPath, "utf8");
  const sql = postgres(url, { prepare: false, max: 1 });
  try {
    await sql.unsafe(body);
    console.log("OK applied 0064_catalog_dims_ssot_and_mia_resolution.sql");
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

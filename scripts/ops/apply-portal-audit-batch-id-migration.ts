/**
 * Apply additive 0068_portal_audit_batch_id.sql to live Supabase.
 * Idempotent (ADD COLUMN IF NOT EXISTS / CREATE INDEX IF NOT EXISTS). Zero drops.
 *
 * Usage: npx dotenv -e .env.local -- tsx scripts/ops/apply-portal-audit-batch-id-migration.ts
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
    "src/server/db/migrations/0068_portal_audit_batch_id.sql",
  );
  const body = fs.readFileSync(sqlPath, "utf8");
  const sql = postgres(url, { prepare: false, max: 1 });
  try {
    await sql.unsafe(body);
    console.log("OK applied 0068_portal_audit_batch_id.sql");
  } finally {
    await sql.end({ timeout: 5 });
  }
  // Windows Node UV_HANDLE_CLOSING: defer exit after postgres close.
  process.exitCode = 0;
  setTimeout(() => process.exit(0), 150);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
  setTimeout(() => process.exit(1), 150);
});

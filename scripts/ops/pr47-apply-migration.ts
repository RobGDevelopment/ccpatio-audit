/**
 * PR #47 — apply 0089 additive migration to Hub Postgres.
 * ZERO Woo writes. Always sql.end().
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import postgres from "postgres";

async function main() {
  const url = process.env.POSTGRES_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("POSTGRES_URL required");
  const sql = postgres(url, { max: 1, prepare: false });
  try {
    const path = join(
      process.cwd(),
      "src/server/db/migrations/0089_pr47_standard_pillows_and_approval.sql",
    );
    const body = await readFile(path, "utf8");
    await sql.unsafe(body);
    console.log(
      JSON.stringify({
        ok: true,
        migration: "0089_pr47_standard_pillows_and_approval",
        wooWrites: 0,
      }),
    );
  } finally {
    await sql.end();
  }
}

main().catch(async (err) => {
  console.error(err);
  process.exitCode = 1;
});

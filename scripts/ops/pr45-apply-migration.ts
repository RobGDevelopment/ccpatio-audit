/**
 * PR #45 — apply additive 0088 v2 candidate tracking columns.
 * Always await sql.end(). Zero Woo writes.
 */
import fs from "node:fs";
import path from "node:path";
import postgres from "postgres";

async function main() {
  const url = process.env.POSTGRES_URL ?? "";
  if (!url) throw new Error("POSTGRES_URL required");
  const sql = postgres(url, {
    max: 1,
    prepare: false,
    ssl: url.includes("localhost") ? false : "require",
    onnotice: () => {},
  });
  try {
    const mig = fs.readFileSync(
      path.join(
        process.cwd(),
        "src/server/db/migrations/0088_v2_candidate_tracking_columns.sql",
      ),
      "utf8",
    );
    await sql.unsafe(mig);
    const cols = await sql`
      select column_name
      from information_schema.columns
      where table_name = 'ecommerce_listings'
        and column_name like 'v2_%' or (
          table_name = 'ecommerce_listings' and column_name = 'viewer_3d_engine'
        )
      order by column_name
    `;
    console.log(
      JSON.stringify(
        {
          ok: true,
          migration: "0088_v2_candidate_tracking_columns",
          columns: cols.map((c) => c.column_name),
        },
        null,
        2,
      ),
    );
  } finally {
    await sql.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

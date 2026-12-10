/**
 * Wave 3B / Look-Ahead 3.2 pre-cutover ops step (insert-only, idempotent, zero DDL).
 *
 * Seeds one `saga_runs` row per historical pre-launch Woo order so the claim and the pull
 * reconciler treat it as a permanent no-op:
 *   saga_type='woo_order_fulfill', correlation_key='woo:<id>', status='COMPLETED',
 *   current_step='prelaunch_tombstone', last_error='PRELAUNCH_TOMBSTONE_NOOP'
 * Existing rows are NEVER updated (ON CONFLICT DO NOTHING) and nothing is deleted.
 *
 * A JSON backup of every target's current saga_runs footprint is written to the Downloads folder
 * BEFORE any insert.
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/seed-prelaunch-tombstones.ts            # dry run
 *   npx dotenv -e .env.local -- tsx scripts/ops/seed-prelaunch-tombstones.ts --apply
 */
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import postgres from "postgres";
import { PRELAUNCH_TOMBSTONE_NOOP, WOO_ORDER_FULFILL_SAGA } from "../../src/server/woocommerce/order-saga-claim";
import { HISTORICAL_PRELAUNCH_ORDER_DENYLIST } from "../../src/server/woocommerce/pull-reconciler-policy";

const HARD_TIMEOUT_MS = 90_000;
setTimeout(() => {
  console.error("[seed-prelaunch-tombstones] 90s hard timeout");
  process.exit(3);
}, HARD_TIMEOUT_MS).unref();

async function main(): Promise<void> {
  const apply = process.argv.includes("--apply");
  const url = process.env.POSTGRES_URL?.trim();
  if (!url) throw new Error("POSTGRES_URL is not set");

  const extra = (process.env.WOO_TOMBSTONED_ORDER_IDS ?? "")
    .split(/[\s,;]+/)
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0);
  const ids = [...new Set([...HISTORICAL_PRELAUNCH_ORDER_DENYLIST, ...extra])].sort((a, b) => a - b);
  const keys = ids.map((id) => `woo:${id}`);

  const sql = postgres(url, { max: 1, prepare: false, idle_timeout: 5, connect_timeout: 15 });
  try {
    const existing = await sql<
      Array<{ saga_type: string; correlation_key: string; status: string; current_step: string | null; last_error: string | null; created_at: Date }>
    >`
      SELECT saga_type, correlation_key, status::text AS status, current_step, last_error, created_at
      FROM saga_runs
      WHERE correlation_key = ANY(${keys})
         OR correlation_key = ANY(${ids.map(String)})
         OR correlation_key LIKE ANY(${keys.map((k) => `${k}:%`)})
      ORDER BY correlation_key, saga_type`;

    const alreadyFulfill = new Set(
      existing.filter((r) => r.saga_type === WOO_ORDER_FULFILL_SAGA).map((r) => r.correlation_key),
    );
    const planned = keys.filter((k) => !alreadyFulfill.has(k));

    const downloads = path.join(os.homedir(), "Downloads");
    mkdirSync(downloads, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backupPath = path.join(downloads, `ccpatio-prelaunch-tombstone-targets-${stamp}.json`);
    writeFileSync(
      backupPath,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          purpose: "Wave 3B PRELAUNCH_TOMBSTONE_NOOP seed backup (saga_runs footprint before insert)",
          apply,
          targetOrderIds: ids,
          existingSagaRows: existing,
          plannedInserts: planned.map((k) => ({
            saga_type: WOO_ORDER_FULFILL_SAGA,
            correlation_key: k,
            status: "COMPLETED",
            current_step: "prelaunch_tombstone",
            last_error: PRELAUNCH_TOMBSTONE_NOOP,
          })),
        },
        null,
        2,
      ),
    );
    console.log(JSON.stringify({ tag: "tombstone-backup-written", backupPath, targets: ids.length, existingRows: existing.length }));

    let inserted = 0;
    if (apply && planned.length > 0) {
      const rows = await sql`
        INSERT INTO saga_runs (saga_type, correlation_key, status, current_step, last_error)
        SELECT ${WOO_ORDER_FULFILL_SAGA}, k, 'COMPLETED'::saga_status, 'prelaunch_tombstone', ${PRELAUNCH_TOMBSTONE_NOOP}
        FROM unnest(${planned}::text[]) AS k
        ON CONFLICT (saga_type, correlation_key) DO NOTHING
        RETURNING correlation_key`;
      inserted = rows.length;
    }

    const [verify] = await sql<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM saga_runs
      WHERE saga_type = ${WOO_ORDER_FULFILL_SAGA}
        AND correlation_key = ANY(${keys})
        AND last_error = ${PRELAUNCH_TOMBSTONE_NOOP}`;
    const nonTombstoneFulfill = existing
      .filter((r) => r.saga_type === WOO_ORDER_FULFILL_SAGA && r.last_error !== PRELAUNCH_TOMBSTONE_NOOP)
      .map((r) => r.correlation_key);

    console.log(
      JSON.stringify({
        tag: "tombstone-seed-result",
        mode: apply ? "apply" : "dry_run",
        targets: ids,
        planned: planned.length,
        inserted,
        tombstonedNow: verify?.n ?? 0,
        preexistingNonTombstoneFulfillClaims: nonTombstoneFulfill,
      }),
    );
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });

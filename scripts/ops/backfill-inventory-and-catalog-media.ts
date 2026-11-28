/**
 * Inventory media backfill report (READ-ONLY).
 *
 * Reads the Hub showroom snapshot, runs every Katana stock row through the
 * production matcher (`resolveInventoryMedia`) and prints how many rows gain an
 * image / E-Commerce Certified badge — and through which match path.
 *
 * This script never writes: no Hub rows, no Katana, no Woo. The overlay is applied
 * at read time, so a deploy (or `revalidatePath` after a certify) is all that is
 * needed for the showroom to pick the matches up. To write Woo photos into
 * finished_goods_catalog use POST /api/ecommerce/woo-harvest-3d (dry_run first).
 *
 *   npx dotenv -e .env.local -- tsx scripts/ops/backfill-inventory-and-catalog-media.ts
 *   npx dotenv -e .env.local -- tsx scripts/ops/backfill-inventory-and-catalog-media.ts --list=40
 *   npx dotenv -e .env.local -- tsx scripts/ops/backfill-inventory-and-catalog-media.ts --json
 */
import { loadEnvConfig } from "@next/env";
import { pathToFileURL } from "node:url";
import { closeDb } from "../../src/server/db/client";
import { loadInventoryMediaContext } from "../../src/server/showroom/load-inventory-media-context";
import {
  resolveInventoryMedia,
  type InventoryMediaInput,
  type InventoryMediaResult,
} from "../../src/server/showroom/resolve-inventory-media";
import { readShowroomSnapshotFromHub } from "../../src/server/stock/showroom-snapshot";

loadEnvConfig(process.cwd());

export type MediaBackfillSummary = {
  totalRows: number;
  uniqueSkus: number;
  withImage: number;
  withoutImage: number;
  ecommerceCertified: number;
  /** Rows that got media/certification via a non-exact path (alias, mill code, name, family). */
  gainedViaMatcher: number;
  byMatchKind: Record<string, number>;
  samples: Array<{ sku: string; name: string; matchKey: string | null; imageUrl: string | null }>;
};

function matchKind(matchKey: string | undefined): string {
  if (!matchKey) return "none";
  const idx = matchKey.indexOf(":");
  return idx > 0 ? matchKey.slice(0, idx) : matchKey;
}

/** Pure summary builder (unit-testable without a database). */
export function summarizeMediaBackfill(
  rows: Array<{ input: InventoryMediaInput; result: InventoryMediaResult }>,
  sampleLimit = 0,
): MediaBackfillSummary {
  const byMatchKind: Record<string, number> = {};
  const skus = new Set<string>();
  let withImage = 0;
  let ecommerceCertified = 0;
  let gainedViaMatcher = 0;
  const samples: MediaBackfillSummary["samples"] = [];
  const nonExact = new Set(["prefix", "sku_alias", "sku_alias_roster", "mill", "name", "family"]);

  for (const { input, result } of rows) {
    skus.add(input.sku.trim().toUpperCase());
    const kind = matchKind(result.matchKey);
    byMatchKind[kind] = (byMatchKind[kind] ?? 0) + 1;
    if (result.imageUrl) withImage += 1;
    if (result.ecommerceCertified) ecommerceCertified += 1;
    if (nonExact.has(kind)) {
      gainedViaMatcher += 1;
      if (samples.length < sampleLimit) {
        samples.push({
          sku: input.sku,
          name: input.name ?? "",
          matchKey: result.matchKey ?? null,
          imageUrl: result.imageUrl,
        });
      }
    }
  }
  return {
    totalRows: rows.length,
    uniqueSkus: skus.size,
    withImage,
    withoutImage: rows.length - withImage,
    ecommerceCertified,
    gainedViaMatcher,
    byMatchKind,
    samples,
  };
}

async function main(): Promise<void> {
  const json = process.argv.includes("--json");
  const listArg = process.argv.find((a) => a.startsWith("--list="));
  const listLimit = listArg ? Math.max(0, Number(listArg.slice("--list=".length)) || 0) : 15;

  const snapshot = await readShowroomSnapshotFromHub();
  const seen = new Set<string>();
  const inputs: InventoryMediaInput[] = [];
  for (const row of snapshot.rows) {
    if (row.deleted) continue;
    const key = `${row.variantId}:${row.sku}`;
    if (seen.has(key)) continue;
    seen.add(key);
    inputs.push({ sku: row.sku, variantId: row.variantId, name: row.name, imageUrl: null });
  }

  const ctx = await loadInventoryMediaContext(inputs);
  const resolved = inputs.map((input) => ({ input, result: resolveInventoryMedia(input, ctx) }));
  const summary = summarizeMediaBackfill(resolved, listLimit);

  if (json) {
    console.log(JSON.stringify({ mode: "read-only", syncedAt: snapshot.lastSyncedAt, ...summary }, null, 2));
    return;
  }

  console.log("Inventory media backfill report (READ-ONLY, no writes)");
  console.log(`  snapshot syncedAt : ${snapshot.lastSyncedAt ?? "never"}`);
  console.log(`  stock rows        : ${summary.totalRows} (${summary.uniqueSkus} unique SKUs)`);
  console.log(`  with image        : ${summary.withImage}`);
  console.log(`  without image     : ${summary.withoutImage}`);
  console.log(`  e-com certified   : ${summary.ecommerceCertified}`);
  console.log(`  gained via matcher: ${summary.gainedViaMatcher}`);
  console.log("  by match kind     :");
  for (const [kind, n] of Object.entries(summary.byMatchKind).sort((a, b) => b[1] - a[1])) {
    console.log(`    ${kind.padEnd(18)} ${n}`);
  }
  if (summary.samples.length > 0) {
    console.log(`\n  sample matcher gains (first ${summary.samples.length}):`);
    for (const s of summary.samples) {
      console.log(`    ${s.sku.padEnd(28)} ${(s.matchKey ?? "").padEnd(32)} ${s.name}`);
    }
  }
}

function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  const normalized = entry.replace(/\\/g, "/");
  if (normalized.endsWith("/scripts/ops/backfill-inventory-and-catalog-media.ts")) return true;
  try {
    return import.meta.url === pathToFileURL(entry).href;
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  main()
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    })
    .finally(async () => {
      await closeDb();
    });
}

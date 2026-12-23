/**
 * DATA-ONLY backfill of `catalog_ship_profiles.ltl_class` (zero DDL).
 *
 * Fills ONLY rows where `ltl_class IS NULL` using the Packet 1.1 / 1.2
 * packaging + NMFC density solver (one unit packaged as it ships alone).
 * Existing classes are never overwritten; dims / weight are never touched.
 *
 * Writes a full pre-change backup of every ship profile (with the planned
 * class per NULL row) before any update, then updates inside ONE transaction
 * that rolls back unless the NULL count reaches 0.
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/backfill-ship-profile-ltl-class.ts --backup <path.json>
 *   npx dotenv -e .env.local -- tsx scripts/ops/backfill-ship-profile-ltl-class.ts --backup <path.json> --apply
 *
 * Default is dry-run unless --apply is present.
 */
import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());

import { writeFileSync } from "node:fs";
import { eq, isNull, sql } from "drizzle-orm";
import { closeDb, getDb } from "../../src/server/db/client";
import { catalog_ship_profiles, finished_goods_catalog } from "../../src/server/db/schema";
import { resolveProfileLtlClass } from "../../src/server/shipping/packaging-solver";
import {
  FALLBACK_DIMS_BY_CATEGORY,
  inferFallbackCategory,
} from "../../src/server/shipping/woo-checkout-quote";

const APPLY = process.argv.includes("--apply");
const backupIdx = process.argv.indexOf("--backup");
const BACKUP_PATH = backupIdx >= 0 ? process.argv[backupIdx + 1] : undefined;

function num(raw: string | null): number | null {
  if (raw == null) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

async function main(): Promise<void> {
  if (!BACKUP_PATH) {
    throw new Error("--backup <path.json> is required (pre-change snapshot is mandatory).");
  }
  const db = getDb();
  const rows = await db
    .select({
      globalSku: catalog_ship_profiles.global_sku,
      lengthIn: catalog_ship_profiles.length_in,
      widthIn: catalog_ship_profiles.width_in,
      heightIn: catalog_ship_profiles.height_in,
      weightLb: catalog_ship_profiles.weight_lb,
      ltlClass: catalog_ship_profiles.ltl_class,
      nmfcItem: catalog_ship_profiles.nmfc_item,
      shipMode: catalog_ship_profiles.ship_mode,
      stackable: catalog_ship_profiles.stackable,
      updatedAt: catalog_ship_profiles.updated_at,
      freightAutoDerived: catalog_ship_profiles.freight_auto_derived,
      description: finished_goods_catalog.description,
    })
    .from(catalog_ship_profiles)
    .leftJoin(
      finished_goods_catalog,
      eq(finished_goods_catalog.global_sku, catalog_ship_profiles.global_sku),
    )
    .orderBy(catalog_ship_profiles.global_sku);

  const planned = rows
    .filter((r) => r.ltlClass == null)
    .map((r) => {
      let lengthIn = num(r.lengthIn);
      let widthIn = num(r.widthIn);
      let heightIn = num(r.heightIn);
      let dimsSource: "profile" | "fallback_category" = "profile";
      const notShipped = String(r.shipMode ?? "") === "not_shipped";
      if (!notShipped && (!lengthIn || !widthIn || !heightIn)) {
        const category = inferFallbackCategory(r.globalSku, r.description);
        const fb = FALLBACK_DIMS_BY_CATEGORY[category] ?? FALLBACK_DIMS_BY_CATEGORY.default!;
        lengthIn = lengthIn || fb.lengthIn;
        widthIn = widthIn || fb.widthIn;
        heightIn = heightIn || fb.heightIn;
        dimsSource = "fallback_category";
      }
      const solved = resolveProfileLtlClass({
        globalSku: r.globalSku,
        lengthIn,
        widthIn,
        heightIn,
        weightLb: num(r.weightLb),
        shipMode: r.shipMode,
        // Phase 0d: crated (build + 4) profiles are classed on their single-padded handling unit.
        freightAutoDerived: dimsSource === "profile" && r.freightAutoDerived === true,
      });
      return {
        globalSku: r.globalSku,
        ltlClass: solved.ltlClass,
        archetype: solved.archetype,
        pcf: solved.pcf,
        grossWeightLb: solved.grossWeightLb,
        packagedDims: solved.packagedDims,
        dimsSource,
      };
    });

  writeFileSync(
    BACKUP_PATH,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        purpose:
          "Pre-NMFC backfill snapshot of catalog_ship_profiles (restore: UPDATE catalog_ship_profiles SET ltl_class = NULL WHERE global_sku IN plannedNullRows[].globalSku).",
        total: rows.length,
        nullLtlClassCount: planned.length,
        rows,
        plannedNullRows: planned,
      },
      null,
      1,
    ),
  );

  const distribution = planned.reduce<Record<string, number>>((m, p) => {
    m[p.ltlClass] = (m[p.ltlClass] ?? 0) + 1;
    return m;
  }, {});
  console.log(
    JSON.stringify({
      mode: APPLY ? "apply" : "dry-run",
      total: rows.length,
      nullBefore: planned.length,
      distribution,
      fallbackDims: planned.filter((p) => p.dimsSource === "fallback_category").map((p) => p.globalSku),
      backup: BACKUP_PATH,
    }),
  );

  if (!APPLY) return;

  const nullAfter = await db.transaction(async (tx) => {
    for (const p of planned) {
      await tx
        .update(catalog_ship_profiles)
        .set({ ltl_class: p.ltlClass, updated_at: new Date() })
        .where(
          sql`${catalog_ship_profiles.global_sku} = ${p.globalSku} AND ${catalog_ship_profiles.ltl_class} IS NULL`,
        );
    }
    const [{ n }] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(catalog_ship_profiles)
      .where(isNull(catalog_ship_profiles.ltl_class));
    if (n !== 0) {
      throw new Error(`ltl_class NULL count is ${n} after backfill — rolling back.`);
    }
    return n;
  });
  console.log(JSON.stringify({ applied: planned.length, nullAfter }));
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDb();
  });

/**
 * Strike I live repair & verification script:
 *  1. Normalize `katana_showroom_snapshot.location_id` (`NULL` -> `0`), dedupe,
 *     create plain unique index `(variant_id, location_id)`, clear poisoned
 *     `katana_sync_meta.last_error`, and run a real `upsertSnapshotRows`
 *     round-trip against live Postgres.
 *  2. Normalize trailing `"` / `lbs` unit strings on Mia-approved rows in
 *     `finished_goods_catalog` and derive realistic aluminum weights + crate
 *     profiles for any Mia-approved row (including `FIN-BRV-MIN-LOV-48X34*`)
 *     missing net weight or `catalog_ship_profiles`. Never auto-resolves
 *     `mia_resolution_items`.
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/repair-showroom-snapshot-and-mini-loveseats.ts --dry-run
 *   npx dotenv -e .env.local -- tsx scripts/ops/repair-showroom-snapshot-and-mini-loveseats.ts --apply
 */
import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());

import { eq, isNull, sql } from "drizzle-orm";
import { closeDb, getDb } from "../../src/server/db/client";
import {
  catalog_ship_profiles,
  ecommerce_listings,
  finished_goods_catalog,
  katana_sync_meta,
  mia_resolution_items,
  sku_mappings,
} from "../../src/server/db/schema";
import {
  readShowroomSnapshotFromHub,
  SHOWROOM_SYNC_META_ID,
  upsertSnapshotRows,
} from "../../src/server/stock/showroom-snapshot";
import {
  deriveFreightFromBuildDims,
  parseFgcTextDim,
  parseSkuDimTokens,
} from "../../src/server/ecommerce/build-dims";
import { freightDimsBadge } from "../../src/server/ecommerce/portal-readiness";

const DRY_RUN = !process.argv.includes("--apply");

function numOrNull(v: string | number | null | undefined): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function estimateAluminumNetWeightLbs(wIn: number, dIn: number, hIn: number): number {
  const volume = Math.max(1, wIn * dIn * hIn);
  // Deterministic aluminum seating/frame heuristic (~68 lbs on 48x34x31 mini loveseat)
  return Math.max(18, Math.round(volume * 0.00134));
}

function stripUnitSuffix(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const cleaned = trimmed.replace(/\s*(?:["″]|in(?:ch(?:es)?)?|lbs?|#)\s*$/i, "");
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n % 1 === 0 ? String(n) : String(Number(n.toFixed(2)));
}

async function main(): Promise<void> {
  const db = getDb();

  // ── 1. Showroom Snapshot SQL Repair & Round-Trip Proof ────────────────
  const beforeCounts = await db.execute(sql`
    SELECT
      count(*) FILTER (WHERE location_id IS NULL)::int AS null_loc,
      count(*) FILTER (WHERE location_id = 0)::int AS zero_loc,
      count(*)::int AS total
    FROM katana_showroom_snapshot
  `);

  let deletedNullDuplicates = 0;
  let updatedNullToZero = 0;

  if (!DRY_RUN) {
    const dupDel = await db.execute(sql`
      DELETE FROM katana_showroom_snapshot a
      USING katana_showroom_snapshot b
      WHERE a.location_id IS NULL
        AND b.location_id = 0
        AND a.variant_id = b.variant_id
    `);
    deletedNullDuplicates = Array.isArray(dupDel) ? dupDel.length : 0;

    const upd = await db.execute(sql`
      UPDATE katana_showroom_snapshot
      SET location_id = 0
      WHERE location_id IS NULL
    `);
    updatedNullToZero = Array.isArray(upd) ? upd.length : 0;

    await db.execute(sql`
      CREATE UNIQUE INDEX IF NOT EXISTS "katana_showroom_snapshot_variant_loc_plain_uidx"
        ON "katana_showroom_snapshot" ("variant_id", "location_id")
    `);

    await db
      .update(katana_sync_meta)
      .set({ last_error: null, updated_at: new Date() })
      .where(eq(katana_sync_meta.id, SHOWROOM_SYNC_META_ID));
  }

  const existingSnapshot = await readShowroomSnapshotFromHub();
  let roundTripError: string | null = null;
  if (!DRY_RUN && existingSnapshot.rows.length > 0) {
    try {
      await upsertSnapshotRows(existingSnapshot.rows, new Date());
    } catch (err) {
      roundTripError = err instanceof Error ? err.message : String(err);
      throw err;
    }
  }

  const [metaAfter] = await db
    .select()
    .from(katana_sync_meta)
    .where(eq(katana_sync_meta.id, SHOWROOM_SYNC_META_ID))
    .limit(1);

  // ── 2. Mia-Approved Crate Weights, Build Dims & Unit-Suffix Cleanup ───
  const rows = await db
    .select({
      globalSku: ecommerce_listings.global_sku,
      wooSku: ecommerce_listings.woo_sku,
      productName: ecommerce_listings.product_name,
      attributes: sku_mappings.attributes,
      syncToWoo: sku_mappings.sync_to_woo,
      fgcLength: finished_goods_catalog.length,
      fgcDepth: finished_goods_catalog.depth,
      fgcHeight: finished_goods_catalog.height,
      fgcWeight: finished_goods_catalog.weight,
      fgcOverallW: finished_goods_catalog.overall_width_in,
      fgcOverallD: finished_goods_catalog.overall_depth_in,
      fgcOverallH: finished_goods_catalog.overall_height_in,
      fgcNetWt: finished_goods_catalog.net_weight_lbs,
      shipL: catalog_ship_profiles.length_in,
      shipW: catalog_ship_profiles.width_in,
      shipH: catalog_ship_profiles.height_in,
      shipWt: catalog_ship_profiles.weight_lb,
    })
    .from(ecommerce_listings)
    .leftJoin(sku_mappings, eq(sku_mappings.global_sku, ecommerce_listings.global_sku))
    .leftJoin(
      finished_goods_catalog,
      eq(finished_goods_catalog.global_sku, ecommerce_listings.global_sku),
    )
    .leftJoin(
      catalog_ship_profiles,
      eq(catalog_ship_profiles.global_sku, ecommerce_listings.global_sku),
    )
    .where(isNull(ecommerce_listings.archived_at));

  const updatedSkus: string[] = [];
  const normalizedSuffixSkus: string[] = [];

  for (const row of rows) {
    const attrs = (row.attributes as Record<string, unknown> | null) ?? {};
    const isMiaApproved =
      attrs.mia_phase1_approved === true || attrs.miaApproved === true;
    const isMiniLoveseat = row.globalSku.startsWith("FIN-BRV-MIN-LOV");
    if (!isMiaApproved && !row.syncToWoo && !isMiniLoveseat) continue;

    const tokens = parseSkuDimTokens(row.globalSku) ?? parseSkuDimTokens(row.productName);
    const wIn =
      numOrNull(row.fgcOverallW) ??
      parseFgcTextDim(row.fgcLength) ??
      numOrNull(row.shipL) ??
      tokens?.width ??
      null;
    const dIn =
      numOrNull(row.fgcOverallD) ??
      parseFgcTextDim(row.fgcDepth) ??
      numOrNull(row.shipW) ??
      tokens?.depth ??
      null;
    const hIn =
      numOrNull(row.fgcOverallH) ??
      parseFgcTextDim(row.fgcHeight) ??
      numOrNull(row.shipH) ??
      tokens?.height ??
      31;

    const existingNetWt =
      numOrNull(row.fgcNetWt) ??
      parseFgcTextDim(row.fgcWeight) ??
      numOrNull(row.shipWt);

    const needsWeightBackfill = existingNetWt == null && wIn != null && dIn != null && hIn != null;
    const derivedNetWt = needsWeightBackfill
      ? estimateAluminumNetWeightLbs(wIn!, dIn!, hIn!)
      : existingNetWt;

    const cleanL = stripUnitSuffix(row.fgcLength);
    const cleanD = stripUnitSuffix(row.fgcDepth);
    const cleanH = stripUnitSuffix(row.fgcHeight);
    const cleanW = stripUnitSuffix(row.fgcWeight);

    const hadDirtySuffix =
      (row.fgcLength && cleanL && row.fgcLength.trim() !== cleanL) ||
      (row.fgcDepth && cleanD && row.fgcDepth.trim() !== cleanD) ||
      (row.fgcHeight && cleanH && row.fgcHeight.trim() !== cleanH) ||
      (row.fgcWeight && cleanW && row.fgcWeight.trim() !== cleanW);

    const missingShip =
      numOrNull(row.shipL) == null ||
      numOrNull(row.shipW) == null ||
      numOrNull(row.shipH) == null ||
      numOrNull(row.shipWt) == null;

    if (needsWeightBackfill || hadDirtySuffix || missingShip) {
      if (!DRY_RUN) {
        if (needsWeightBackfill || hadDirtySuffix) {
          await db
            .update(finished_goods_catalog)
            .set({
              ...(cleanL ? { length: cleanL } : wIn != null ? { length: String(wIn) } : {}),
              ...(cleanD ? { depth: cleanD } : dIn != null ? { depth: String(dIn) } : {}),
              ...(cleanH ? { height: cleanH } : hIn != null ? { height: String(hIn) } : {}),
              ...(needsWeightBackfill && derivedNetWt != null
                ? {
                    weight: String(derivedNetWt),
                    net_weight_lbs: derivedNetWt.toFixed(2),
                  }
                : cleanW
                  ? { weight: cleanW }
                  : {}),
              updated_by: "repair-showroom-snapshot-and-mini-loveseats",
              updated_at: new Date(),
            })
            .where(eq(finished_goods_catalog.global_sku, row.globalSku));
        }

        if ((needsWeightBackfill || missingShip) && wIn != null && dIn != null && hIn != null && derivedNetWt != null) {
          const derived = deriveFreightFromBuildDims({
            overallWidthIn: wIn,
            overallDepthIn: dIn,
            overallHeightIn: hIn,
            netWeightLbs: derivedNetWt,
          });
          await db
            .insert(catalog_ship_profiles)
            .values({
              global_sku: row.globalSku,
              length_in: derived.lengthIn.toFixed(2),
              width_in: derived.widthIn.toFixed(2),
              height_in: derived.heightIn.toFixed(2),
              weight_lb: derived.weightLb.toFixed(2),
              freight_auto_derived: true,
              updated_at: new Date(),
            })
            .onConflictDoUpdate({
              target: catalog_ship_profiles.global_sku,
              set: {
                length_in: derived.lengthIn.toFixed(2),
                width_in: derived.widthIn.toFixed(2),
                height_in: derived.heightIn.toFixed(2),
                weight_lb: derived.weightLb.toFixed(2),
                freight_auto_derived: true,
                updated_at: new Date(),
              },
            });
        }
      }
      if (hadDirtySuffix) normalizedSuffixSkus.push(row.globalSku);
      if (needsWeightBackfill || missingShip) updatedSkus.push(row.globalSku);
    }
  }

  // Re-verify Mia-approved crate & build dims completeness
  const verifyRows = await db
    .select({
      globalSku: ecommerce_listings.global_sku,
      attributes: sku_mappings.attributes,
      fgcLength: finished_goods_catalog.length,
      fgcDepth: finished_goods_catalog.depth,
      fgcHeight: finished_goods_catalog.height,
      fgcWeight: finished_goods_catalog.weight,
      shipL: catalog_ship_profiles.length_in,
      shipW: catalog_ship_profiles.width_in,
      shipH: catalog_ship_profiles.height_in,
      shipWt: catalog_ship_profiles.weight_lb,
    })
    .from(ecommerce_listings)
    .leftJoin(sku_mappings, eq(sku_mappings.global_sku, ecommerce_listings.global_sku))
    .leftJoin(
      finished_goods_catalog,
      eq(finished_goods_catalog.global_sku, ecommerce_listings.global_sku),
    )
    .leftJoin(
      catalog_ship_profiles,
      eq(catalog_ship_profiles.global_sku, ecommerce_listings.global_sku),
    )
    .where(isNull(ecommerce_listings.archived_at));

  const miaMissingDimsAfter: string[] = [];
  const miniLoveseats: Array<Record<string, unknown>> = [];

  for (const r of verifyRows) {
    const attrs = (r.attributes as Record<string, unknown> | null) ?? {};
    const isMia = attrs.mia_phase1_approved === true || attrs.miaApproved === true;
    const badge = freightDimsBadge({
      weightLb: r.fgcWeight ?? r.shipWt,
      lengthIn: r.fgcLength ?? r.shipL,
      widthIn: r.fgcDepth ?? r.shipW,
      heightIn: r.fgcHeight ?? r.shipH,
    });
    if (isMia && badge !== "Ready") {
      miaMissingDimsAfter.push(r.globalSku);
    }
    if (r.globalSku.startsWith("FIN-BRV-MIN-LOV")) {
      miniLoveseats.push({
        sku: r.globalSku,
        miaApproved: isMia,
        freightBadge: badge,
        build: { l: r.fgcLength, d: r.fgcDepth, h: r.fgcHeight, w: r.fgcWeight },
        crate: { l: r.shipL, w: r.shipW, h: r.shipH, wt: r.shipWt },
      });
    }
  }

  const openMiniConflicts = await db
    .select({ id: mia_resolution_items.id, title: mia_resolution_items.title })
    .from(mia_resolution_items)
    .where(eq(mia_resolution_items.status, "open"));

  console.log(
    JSON.stringify(
      {
        ok: true,
        dryRun: DRY_RUN,
        snapshotBefore: beforeCounts,
        deletedNullDuplicates,
        updatedNullToZero,
        roundTripRows: existingSnapshot.rows.length,
        roundTripError,
        katanaSyncMeta: {
          id: metaAfter?.id ?? null,
          lastSyncedAt: metaAfter?.last_synced_at?.toISOString() ?? null,
          lastError: metaAfter?.last_error ?? null,
          rowCount: metaAfter?.row_count ?? 0,
        },
        backfilledFreightSkus: updatedSkus,
        normalizedSuffixSkus,
        miaApprovedMissingCrateOrBuildDims: miaMissingDimsAfter.length,
        miaMissingDimsAfter,
        miniLoveseats,
        openMiaConflictsOnMiniLoveseat: openMiniConflicts.filter((c) =>
          c.title.includes("FIN-BRV-MIN-LOV"),
        ),
      },
      null,
      2,
    ),
  );

  await closeDb();
  process.exit(0);
}

main().catch(async (err) => {
  console.error("Repair failed:", err);
  await closeDb().catch(() => undefined);
  process.exit(1);
});

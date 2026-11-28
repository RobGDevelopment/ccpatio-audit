/**
 * Pre-launch P0 DB truth remediation — Dekton provenance swap, Katana 32/32
 * linkage, ship-profile gaps, DLQ cleanup, and audit log.
 *
 * Idempotent. Default: --dry-run. Use --apply for live writes.
 *
 *   npx dotenv -e .env.local -- tsx scripts/ops/remediate-prelaunch-db-truth.ts
 *   npx dotenv -e .env.local -- tsx scripts/ops/remediate-prelaunch-db-truth.ts --apply
 */
import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());

import fs from "node:fs";
import path from "node:path";
import { eq, inArray, sql, and } from "drizzle-orm";
import { closeDb, getDb } from "../../src/server/db/client";
import {
  catalog_ship_profiles,
  dlq_events,
  ecommerce_finish_assets,
  ecommerce_listings,
  katana_showroom_snapshot,
  sku_aliases,
  sku_mappings,
} from "../../src/server/db/schema";
import {
  ecommerceFinishAliasRecords,
  ECOMMERCE_32_FINISHES,
  type EcommerceFinishDefinition,
} from "../../src/server/ecommerce/ecommerce-32-finish-roster";
import {
  deriveFreightFromBuildDims,
  unitPackagingTareLb,
} from "../../src/server/ecommerce/build-dims";
import { writePortalAuditEntry } from "../../src/server/ecommerce/portal-audit-log";

const APPLY = process.argv.includes("--apply");
const DRY = !APPLY;
const ACTOR = "prelaunch-db-truth-remediation";
const UPDATED_BY = ACTOR;

/* ═══════════════════════════════════════════════════════════════════════════
 * Section A — Dekton provenance inspection + fix
 * ═══════════════════════════════════════════════════════════════════════════ */

/** Source-filename → correct DKT-* SKU (manifest ground truth). */
const PROVENANCE_MAP: Record<string, string> = {
  "PV204977": "DKT-ALDEM",
  "PV204994": "DKT-AURA",
  "PV205002": "DKT-EDORA",
  "PV205008": "DKT-LUMINA",
  "PV204981": "DKT-STRATO",
};

/** Roster display_name keyed by DKT-* SKU. */
const ROSTER_DISPLAY: Record<string, string> = {
  "DKT-ALDEM": "Aldem",
  "DKT-AURA": "Aura",
  "DKT-EDORA": "Entzo",
  "DKT-LUMINA": "Lumina",
  "DKT-NILIUM": "Nilium",
  "DKT-STRATO": "Strato",
};

/** DKT SKU → STN-DKT sibling prefix for media sync. */
const DKT_TO_STN: Record<string, string> = {
  "DKT-ALDEM": "STN-DKT-ALDEM",
  "DKT-AURA": "STN-DKT-AURA",
  "DKT-EDORA": "STN-DKT-EDORA",
  "DKT-LUMINA": "STN-DKT-LUMINA",
  "DKT-NILIUM": "STN-DKT-NILIUM",
  "DKT-STRATO": "STN-DKT-STRATO",
};

type FinishRow = typeof ecommerce_finish_assets.$inferSelect;

function extractPvCode(sourceFilename: string | null): string | null {
  if (!sourceFilename) return null;
  const m = sourceFilename.match(/(PV\d+)/i);
  return m ? m[1]!.toUpperCase() : null;
}

function bustUrl(url: string | null, sha256: string | null): string | null {
  if (!url) return null;
  const stripped = url.replace(/\?v=[^&]+/, "");
  if (sha256) {
    return `${stripped}?v=${sha256.slice(0, 8)}`;
  }
  return stripped;
}

/** UL SKUs that should get source_type='studio_photo' when 2048. */
const STUDIO_PHOTO_CANDIDATES = [
  "FAB-BEA-ULT", "FAB-BLA-MOO", "FAB-CAB-CLA", "FAB-SAV-ULT", "FAB-SNO-CAP",
];

/* ═══════════════════════════════════════════════════════════════════════════
 * Section B — Katana 32/32 linkage
 * ═══════════════════════════════════════════════════════════════════════════ */

type DktKatanaTarget = {
  dktSku: string;
  preferredSlabSku: string;
  preferredSlabVariantId: number | null;
};

/**
 * Preferred slab SKU for each DKT-* (1.2 when exists, else 2.0).
 * Variant IDs come from live katana_showroom_snapshot.
 */
const DKT_SLAB_PREFERENCE: Array<{ dktSku: string; slabSku: string }> = [
  { dktSku: "DKT-ALDEM", slabSku: "STN-DKT-ALD2.0" },
  { dktSku: "DKT-AURA", slabSku: "STN-DKT-AUR1.2" },
  { dktSku: "DKT-EDORA", slabSku: "STN-DKT-EDO1.2" },
  { dktSku: "DKT-LUMINA", slabSku: "STN-DKT-LUM1.2" },
  { dktSku: "DKT-NILIUM", slabSku: "STN-DKT-NIL1.2" },
  { dktSku: "DKT-STRATO", slabSku: "STN-DKT-STR1.2" },
];

/* ═══════════════════════════════════════════════════════════════════════════
 * Section C — Ship profiles
 * ═══════════════════════════════════════════════════════════════════════════ */

type ShipProfileTarget = {
  globalSku: string;
  lengthIn: number;
  widthIn: number;
  heightIn: number;
  weightLb: number;
};

/**
 * Hardcoded crate profiles for the 5 gap SKUs.
 * FIN-BRV-SWG-72X12: fgc dims 72/12/60 → derive (net weight 95 as fallback).
 * FIN-KIN-MIS: heater/lamp crate 28×14×14 wt 28
 * FIN-TJM-CHA: pool chair 40×34×24 wt 38
 * FIN-TJM-MIS: lounger 84×34×24 wt 55
 * FIN-WFT-FLY-BST-18X18: 18/18/30 wt 42
 */
function buildShipTargets(): ShipProfileTarget[] {
  // FIN-BRV-SWG-72X12: derive from build dims 72w × 12d × 60h, net 95
  const swing = deriveFreightFromBuildDims({
    overallWidthIn: 72,
    overallDepthIn: 12,
    overallHeightIn: 60,
    netWeightLbs: 95,
  });
  return [
    { globalSku: "FIN-BRV-SWG-72X12", lengthIn: swing.lengthIn, widthIn: swing.widthIn, heightIn: swing.heightIn, weightLb: swing.weightLb },
    { globalSku: "FIN-KIN-MIS", lengthIn: 28, widthIn: 14, heightIn: 14, weightLb: 28 },
    { globalSku: "FIN-TJM-CHA", lengthIn: 40, widthIn: 34, heightIn: 24, weightLb: 38 },
    { globalSku: "FIN-TJM-MIS", lengthIn: 84, widthIn: 34, heightIn: 24, weightLb: 55 },
    { globalSku: "FIN-WFT-FLY-BST-18X18", lengthIn: 18, widthIn: 18, heightIn: 30, weightLb: 42 },
  ];
}

/* ═══════════════════════════════════════════════════════════════════════════
 * main
 * ═══════════════════════════════════════════════════════════════════════════ */

async function main() {
  const db = getDb();
  const report: Record<string, unknown> = { mode: APPLY ? "APPLY" : "DRY-RUN" };
  const counts = { dektonFixed: 0, stnSynced: 0, studioPhoto: 0, skuMappingsUpserted: 0, aliasesSeeded: 0, shipProfilesUpserted: 0, dlqResolved: 0 };

  /* ── A: Dekton provenance ─────────────────────────────────────────── */
  console.log("\n═══ A: DEKTON PROVENANCE ═══");

  // Try loading manifest for reference
  const manifestPath = "C:\\Workspace\\ccpatio-media-staging\\processed\\manifest.json";
  let manifestData: Record<string, unknown> | null = null;
  try {
    if (fs.existsSync(manifestPath)) {
      manifestData = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
      console.log("  manifest.json loaded from staging");
    }
  } catch { /* non-critical */ }

  const DKT_SKUS = ["DKT-ALDEM", "DKT-AURA", "DKT-EDORA", "DKT-LUMINA", "DKT-NILIUM", "DKT-STRATO"];
  const STN_SKUS = Object.values(DKT_TO_STN);
  const allTargetSkus = [...DKT_SKUS, ...STN_SKUS];

  const finishRows = await db
    .select()
    .from(ecommerce_finish_assets)
    .where(inArray(ecommerce_finish_assets.sku, allTargetSkus));

  const bySkuBefore = new Map<string, FinishRow>();
  for (const r of finishRows) bySkuBefore.set(r.sku, r);

  // Log provenance table BEFORE any changes
  console.log("\n  ── Provenance table (BEFORE) ──");
  console.log("  SKU              | display_name       | source_filename           | texture_2k_url");
  console.log("  " + "─".repeat(90));
  for (const sku of [...DKT_SKUS, ...STN_SKUS]) {
    const r = bySkuBefore.get(sku);
    if (!r) continue;
    const sf = (r.source_filename ?? "").padEnd(25);
    const dn = (r.display_name ?? "").padEnd(18);
    const tx = (r.texture_2k_url ?? "").slice(0, 60);
    console.log(`  ${sku.padEnd(18)}| ${dn}| ${sf}| ${tx}`);
  }

  // Build media packages: snapshot each DKT row's media fields
  type MediaPkg = {
    texture_2k_url: string | null;
    normal_map_url: string | null;
    roughness_map_url: string | null;
    swatch_thumb_url: string | null;
    source_filename: string | null;
    texture_sha256: string | null;
    source_type: "studio_photo" | "synthetic_fallback" | null;
    texture_width_px: number | null;
    texture_height_px: number | null;
  };

  function mediaPkg(r: FinishRow): MediaPkg {
    return {
      texture_2k_url: r.texture_2k_url,
      normal_map_url: r.normal_map_url,
      roughness_map_url: r.roughness_map_url,
      swatch_thumb_url: r.swatch_thumb_url,
      source_filename: r.source_filename,
      texture_sha256: r.texture_sha256,
      source_type: r.source_type,
      texture_width_px: r.texture_width_px,
      texture_height_px: r.texture_height_px,
    };
  }

  // Map PV code → media package from whichever DKT row currently holds it
  const pvToMedia = new Map<string, { fromSku: string; media: MediaPkg }>();
  for (const sku of DKT_SKUS) {
    const row = bySkuBefore.get(sku);
    if (!row) continue;
    const pv = extractPvCode(row.source_filename);
    if (pv && PROVENANCE_MAP[pv]) {
      pvToMedia.set(pv, { fromSku: sku, media: mediaPkg(row) });
    }
  }

  // Build target assignments: for each DKT-*, figure out which media it SHOULD have
  const dktUpdates: Array<{ sku: string; displayName: string; media: MediaPkg | null }> = [];

  for (const sku of DKT_SKUS) {
    const expectedPvs = Object.entries(PROVENANCE_MAP)
      .filter(([, target]) => target === sku)
      .map(([pv]) => pv);

    let assignedMedia: MediaPkg | null = null;

    // Find the media package with matching PV code
    for (const pv of expectedPvs) {
      const holder = pvToMedia.get(pv);
      if (holder) {
        assignedMedia = holder.media;
        break;
      }
    }

    // Special: DKT-NILIUM is synthetic (no manifest PV). If its current media
    // was claimed by another SKU via provenance (e.g. it held Lumina's PV205008),
    // copy from STN-DKT-NILIUM sibling; otherwise keep current.
    if (sku === "DKT-NILIUM" && !assignedMedia) {
      const current = bySkuBefore.get(sku);
      const currentPv = extractPvCode(current?.source_filename ?? null);
      const claimedByOther =
        currentPv != null &&
        PROVENANCE_MAP[currentPv] != null &&
        PROVENANCE_MAP[currentPv] !== "DKT-NILIUM";
      if (claimedByOther) {
        const stn = bySkuBefore.get("STN-DKT-NILIUM");
        if (stn?.texture_2k_url) {
          assignedMedia = mediaPkg(stn);
        }
      } else if (current?.texture_2k_url) {
        assignedMedia = mediaPkg(current);
      }
    }

    dktUpdates.push({
      sku,
      displayName: ROSTER_DISPLAY[sku]!,
      media: assignedMedia,
    });
  }

  // Apply DKT-* updates
  const dktBeforeState: Record<string, unknown>[] = [];
  const dktAfterState: Record<string, unknown>[] = [];

  for (const upd of dktUpdates) {
    const before = bySkuBefore.get(upd.sku);
    if (!before) {
      console.log(`  SKIP ${upd.sku}: no ecommerce_finish_assets row`);
      continue;
    }

    const needsDisplayFix = before.display_name !== upd.displayName;
    const needsMediaFix = upd.media && extractPvCode(before.source_filename) !== extractPvCode(upd.media.source_filename);

    if (!needsDisplayFix && !needsMediaFix) {
      console.log(`  OK   ${upd.sku}: display="${before.display_name}" provenance matches`);
      continue;
    }

    dktBeforeState.push({ sku: upd.sku, display_name: before.display_name, source_filename: before.source_filename, texture_2k_url: before.texture_2k_url });

    const patch: Record<string, unknown> = {
      display_name: upd.displayName,
      updated_at: new Date(),
    };

    if (upd.media) {
      patch.texture_2k_url = bustUrl(upd.media.texture_2k_url, upd.media.texture_sha256);
      patch.normal_map_url = upd.media.normal_map_url;
      patch.roughness_map_url = upd.media.roughness_map_url;
      patch.swatch_thumb_url = upd.media.swatch_thumb_url;
      patch.source_filename = upd.media.source_filename;
      patch.texture_sha256 = upd.media.texture_sha256;
      patch.source_type = upd.media.source_type;
      patch.texture_width_px = upd.media.texture_width_px;
      patch.texture_height_px = upd.media.texture_height_px;
    }

    dktAfterState.push({ sku: upd.sku, display_name: upd.displayName, source_filename: upd.media?.source_filename ?? before.source_filename, texture_2k_url: patch.texture_2k_url ?? before.texture_2k_url });

    console.log(`  FIX  ${upd.sku}: display="${before.display_name}"→"${upd.displayName}" source=${extractPvCode(before.source_filename)}→${extractPvCode(upd.media?.source_filename ?? null)}`);

    if (APPLY) {
      await db
        .update(ecommerce_finish_assets)
        .set(patch as typeof ecommerce_finish_assets.$inferInsert)
        .where(eq(ecommerce_finish_assets.sku, upd.sku));
    }
    counts.dektonFixed++;
  }

  // If DKT-NILIUM lost its texture after swap, copy from STN-DKT-NILIUM
  if (APPLY) {
    const [niliumRow] = await db
      .select()
      .from(ecommerce_finish_assets)
      .where(eq(ecommerce_finish_assets.sku, "DKT-NILIUM"))
      .limit(1);
    if (niliumRow && !niliumRow.texture_2k_url) {
      const [stnNil] = await db
        .select()
        .from(ecommerce_finish_assets)
        .where(eq(ecommerce_finish_assets.sku, "STN-DKT-NILIUM"))
        .limit(1);
      if (stnNil?.texture_2k_url) {
        console.log("  COPY DKT-NILIUM texture from STN-DKT-NILIUM");
        await db
          .update(ecommerce_finish_assets)
          .set({
            texture_2k_url: bustUrl(stnNil.texture_2k_url, stnNil.texture_sha256),
            normal_map_url: stnNil.normal_map_url,
            roughness_map_url: stnNil.roughness_map_url,
            swatch_thumb_url: stnNil.swatch_thumb_url,
            source_filename: stnNil.source_filename,
            texture_sha256: stnNil.texture_sha256,
            source_type: stnNil.source_type,
            texture_width_px: stnNil.texture_width_px,
            texture_height_px: stnNil.texture_height_px,
            updated_at: new Date(),
          } as typeof ecommerce_finish_assets.$inferInsert)
          .where(eq(ecommerce_finish_assets.sku, "DKT-NILIUM"));
      }
    }
  }

  // Sync STN-DKT-* siblings from corrected DKT twin
  console.log("\n  ── STN sibling sync ──");
  for (const [dktSku, stnSku] of Object.entries(DKT_TO_STN)) {
    const stnRow = bySkuBefore.get(stnSku);
    if (!stnRow) {
      console.log(`  SKIP ${stnSku}: no row`);
      continue;
    }
    // Read the now-corrected DKT row
    const correctDisplayName = ROSTER_DISPLAY[dktSku]!;
    const dktBefore = bySkuBefore.get(dktSku);
    // Find the media we assigned above
    const dktUpdate = dktUpdates.find((u) => u.sku === dktSku);
    const correctMedia = dktUpdate?.media ?? (dktBefore ? mediaPkg(dktBefore) : null);

    const needsDisplayFix = stnRow.display_name !== correctDisplayName;
    const needsTextureFix = correctMedia && stnRow.texture_2k_url !== correctMedia.texture_2k_url;

    if (!needsDisplayFix && !needsTextureFix) {
      console.log(`  OK   ${stnSku}`);
      continue;
    }

    const stnPatch: Record<string, unknown> = {
      display_name: correctDisplayName,
      updated_at: new Date(),
    };
    if (correctMedia) {
      stnPatch.texture_2k_url = bustUrl(correctMedia.texture_2k_url, correctMedia.texture_sha256);
      stnPatch.normal_map_url = correctMedia.normal_map_url;
      stnPatch.roughness_map_url = correctMedia.roughness_map_url;
      stnPatch.swatch_thumb_url = correctMedia.swatch_thumb_url;
      stnPatch.texture_sha256 = correctMedia.texture_sha256;
    }

    console.log(`  FIX  ${stnSku}: display="${stnRow.display_name}"→"${correctDisplayName}"`);
    if (APPLY) {
      await db
        .update(ecommerce_finish_assets)
        .set(stnPatch as typeof ecommerce_finish_assets.$inferInsert)
        .where(eq(ecommerce_finish_assets.sku, stnSku));
    }
    counts.stnSynced++;
  }

  // Set source_type='studio_photo' on qualifying UL/Cabana rows
  console.log("\n  ── Studio photo source_type ──");
  for (const sku of STUDIO_PHOTO_CANDIDATES) {
    const [row] = await db
      .select()
      .from(ecommerce_finish_assets)
      .where(eq(ecommerce_finish_assets.sku, sku))
      .limit(1);
    if (!row) continue;
    if (row.source_type === "studio_photo") {
      console.log(`  OK   ${sku}: already studio_photo`);
      continue;
    }
    if (row.texture_width_px === 2048 && row.texture_height_px === 2048 && row.texture_2k_url) {
      console.log(`  FIX  ${sku}: source_type→studio_photo`);
      if (APPLY) {
        await db
          .update(ecommerce_finish_assets)
          .set({ source_type: "studio_photo", updated_at: new Date() } as typeof ecommerce_finish_assets.$inferInsert)
          .where(eq(ecommerce_finish_assets.sku, sku));
      }
      counts.studioPhoto++;
    }
  }

  report.sectionA = { dektonFixed: counts.dektonFixed, stnSynced: counts.stnSynced, studioPhoto: counts.studioPhoto, before: dktBeforeState, after: dktAfterState };

  /* ── B: Katana 32/32 linkage ──────────────────────────────────────── */
  console.log("\n═══ B: KATANA 32/32 LINKAGE ═══");

  // Resolve preferred slab variant IDs from katana_showroom_snapshot
  const slabSkus = DKT_SLAB_PREFERENCE.map((p) => p.slabSku);
  const snapRows = await db
    .select({ sku: katana_showroom_snapshot.sku, variant_id: katana_showroom_snapshot.variant_id })
    .from(katana_showroom_snapshot)
    .where(inArray(katana_showroom_snapshot.sku, slabSkus));

  const snapVariants = new Map<string, number>();
  for (const r of snapRows) {
    if (r.variant_id != null) snapVariants.set(r.sku, r.variant_id);
  }

  // Also check sku_mappings for existing slab variant IDs
  const slabMappingRows = await db
    .select({ sku: sku_mappings.global_sku, katana_variant_id: sku_mappings.katana_variant_id })
    .from(sku_mappings)
    .where(inArray(sku_mappings.global_sku, slabSkus));
  for (const r of slabMappingRows) {
    if (r.katana_variant_id != null && !snapVariants.has(r.sku)) {
      snapVariants.set(r.sku, r.katana_variant_id);
    }
  }

  const dktKatanaTargets: DktKatanaTarget[] = DKT_SLAB_PREFERENCE.map((p) => ({
    dktSku: p.dktSku,
    preferredSlabSku: p.slabSku,
    preferredSlabVariantId: snapVariants.get(p.slabSku) ?? null,
  }));

  console.log("\n  ── DKT-* sku_mappings upsert ──");
  for (const target of dktKatanaTargets) {
    console.log(`  ${target.dktSku}: slab=${target.preferredSlabSku} variant=${target.preferredSlabVariantId}`);
    if (APPLY) {
      await db
        .insert(sku_mappings)
        .values({
          global_sku: target.dktSku,
          category: "dekton",
          item_type: "raw_material",
          is_active: true,
          attributes: { web_sellable: true },
          katana_variant_id: target.preferredSlabVariantId,
          updated_by: UPDATED_BY,
          updated_at: new Date(),
        })
        .onConflictDoUpdate({
          target: sku_mappings.global_sku,
          set: {
            item_type: "raw_material",
            is_active: true,
            attributes: sql`${sku_mappings.attributes} || '{"web_sellable": true}'::jsonb`,
            katana_variant_id: target.preferredSlabVariantId,
            updated_by: UPDATED_BY,
            updated_at: new Date(),
          },
        });
    }
    counts.skuMappingsUpserted++;
  }

  // Seed sku_aliases from ecommerceFinishAliasRecords() — Dekton only (STN-DKT-* → DKT-*)
  console.log("\n  ── Dekton alias seeding ──");
  const allRosterAliases = ecommerceFinishAliasRecords();
  const dektonAliases = allRosterAliases.filter(
    (a) => a.canonicalSku.startsWith("DKT-"),
  );

  // Check which canonicals actually exist in sku_mappings
  const canonicals = [...new Set(dektonAliases.map((a) => a.canonicalSku))];
  const existingMappings = APPLY
    ? await db
        .select({ sku: sku_mappings.global_sku })
        .from(sku_mappings)
        .where(inArray(sku_mappings.global_sku, canonicals))
    : canonicals.map((sku) => ({ sku })); // Assume they exist in dry-run since we just upserted
  const existingCanonicals = new Set(existingMappings.map((r) => r.sku));

  // Check existing aliases to skip duplicates
  const aliasSkus = dektonAliases.map((a) => a.aliasSku);
  const existingAliases = aliasSkus.length > 0
    ? await db
        .select({ alias: sku_aliases.alias_sku })
        .from(sku_aliases)
        .where(inArray(sku_aliases.alias_sku, aliasSkus))
    : [];
  const existingAliasSet = new Set(existingAliases.map((r) => r.alias));

  for (const alias of dektonAliases) {
    if (existingAliasSet.has(alias.aliasSku)) {
      continue; // Already present
    }
    if (!existingCanonicals.has(alias.canonicalSku)) {
      console.log(`  SKIP ${alias.aliasSku}→${alias.canonicalSku}: canonical missing`);
      continue;
    }
    console.log(`  SEED ${alias.aliasSku} → ${alias.canonicalSku} (${alias.reason})`);
    if (APPLY) {
      await db
        .insert(sku_aliases)
        .values({
          alias_sku: alias.aliasSku,
          canonical_sku: alias.canonicalSku,
          reason: alias.reason,
        })
        .onConflictDoNothing();
    }
    counts.aliasesSeeded++;
  }

  // FAB-BLA-MOO sku_mappings + aliases
  console.log("\n  ── FAB-BLA-MOO linkage ──");
  const blackMoorDef = ECOMMERCE_32_FINISHES.find((f) => f.sku === "FAB-BLA-MOO");
  if (blackMoorDef) {
    console.log(`  UPSERT FAB-BLA-MOO as raw_material web_sellable (no katana_variant_id)`);
    if (APPLY) {
      await db
        .insert(sku_mappings)
        .values({
          global_sku: "FAB-BLA-MOO",
          category: "fabric",
          item_type: "raw_material",
          is_active: true,
          attributes: { web_sellable: true },
          katana_variant_id: null,
          updated_by: UPDATED_BY,
          updated_at: new Date(),
        })
        .onConflictDoUpdate({
          target: sku_mappings.global_sku,
          set: {
            item_type: "raw_material",
            is_active: true,
            attributes: sql`${sku_mappings.attributes} || '{"web_sellable": true}'::jsonb`,
            updated_by: UPDATED_BY,
            updated_at: new Date(),
          },
        });
    }
    counts.skuMappingsUpserted++;

    // Seed Black Moor aliases
    const bmAliases = allRosterAliases.filter((a) => a.canonicalSku === "FAB-BLA-MOO");
    for (const alias of bmAliases) {
      if (existingAliasSet.has(alias.aliasSku)) continue;
      console.log(`  SEED ${alias.aliasSku} → ${alias.canonicalSku}`);
      if (APPLY) {
        await db
          .insert(sku_aliases)
          .values({
            alias_sku: alias.aliasSku,
            canonical_sku: alias.canonicalSku,
            reason: alias.reason,
          })
          .onConflictDoNothing();
      }
      counts.aliasesSeeded++;
    }
  }

  report.sectionB = { skuMappingsUpserted: counts.skuMappingsUpserted, aliasesSeeded: counts.aliasesSeeded };

  /* ── C: Ship profiles ─────────────────────────────────────────────── */
  console.log("\n═══ C: SHIP PROFILES ═══");

  const shipTargets = buildShipTargets();
  for (const t of shipTargets) {
    // Check current profile
    const [current] = await db
      .select()
      .from(catalog_ship_profiles)
      .where(eq(catalog_ship_profiles.global_sku, t.globalSku))
      .limit(1);

    const isComplete = current
      && Number(current.weight_lb ?? 0) > 0
      && Number(current.length_in ?? 0) > 0
      && Number(current.width_in ?? 0) > 0
      && Number(current.height_in ?? 0) > 0;

    if (isComplete) {
      console.log(`  OK   ${t.globalSku}: ${current!.length_in}×${current!.width_in}×${current!.height_in} wt=${current!.weight_lb}`);
      continue;
    }

    console.log(`  FIX  ${t.globalSku}: ${t.lengthIn}×${t.widthIn}×${t.heightIn} wt=${t.weightLb} freight_auto_derived=true`);
    if (APPLY) {
      await db
        .insert(catalog_ship_profiles)
        .values({
          global_sku: t.globalSku,
          length_in: String(t.lengthIn),
          width_in: String(t.widthIn),
          height_in: String(t.heightIn),
          weight_lb: String(t.weightLb),
          freight_auto_derived: true,
          updated_at: new Date(),
        })
        .onConflictDoUpdate({
          target: catalog_ship_profiles.global_sku,
          set: {
            length_in: String(t.lengthIn),
            width_in: String(t.widthIn),
            height_in: String(t.heightIn),
            weight_lb: String(t.weightLb),
            freight_auto_derived: true,
            updated_at: new Date(),
          },
        });
    }
    counts.shipProfilesUpserted++;
  }

  report.sectionC = { shipProfilesUpserted: counts.shipProfilesUpserted };

  /* ── D: DLQ + listing breakdown ───────────────────────────────────── */
  console.log("\n═══ D: DLQ + LISTING BREAKDOWN ═══");

  const DLQ_ID = "cba0c200-6c14-4827-8e01-acaae285cd07";
  const [dlqRow] = await db
    .select()
    .from(dlq_events)
    .where(and(eq(dlq_events.id, DLQ_ID), eq(dlq_events.status, "open")))
    .limit(1);

  if (dlqRow) {
    console.log(`  DLQ  ${DLQ_ID}: "${dlqRow.error_message}" → resolved`);
    if (APPLY) {
      await db
        .update(dlq_events)
        .set({
          status: "resolved",
          updated_at: new Date(),
        })
        .where(eq(dlq_events.id, DLQ_ID));
    }
    counts.dlqResolved++;
  } else {
    console.log(`  DLQ  ${DLQ_ID}: already resolved or not found`);
  }

  // Listing breakdown
  const listingBreakdown = await db.execute(sql`
    SELECT
      COUNT(*) FILTER (WHERE el.archived_at IS NULL) AS active,
      COUNT(*) FILTER (
        WHERE el.archived_at IS NULL
          AND COALESCE(sm.attributes->>'mia_phase1_approved', 'false') = 'true'
      ) AS mia_approved,
      COUNT(*) FILTER (
        WHERE el.archived_at IS NULL
          AND COALESCE(sm.attributes->>'mia_phase1_approved', 'false') <> 'true'
      ) AS phase2_or_unapproved
    FROM ecommerce_listings el
    LEFT JOIN sku_mappings sm ON sm.global_sku = el.global_sku
  `);
  const breakdown = (listingBreakdown as unknown as Array<Record<string, unknown>>)[0] ?? {};
  console.log(`  LISTINGS: ${breakdown.active} active = ${breakdown.mia_approved} Mia-approved + ${breakdown.phase2_or_unapproved} Phase-2/unapproved`);

  report.sectionD = { dlqResolved: counts.dlqResolved, listingBreakdown: breakdown };

  /* ── E: Portal audit log ──────────────────────────────────────────── */
  console.log("\n═══ E: PORTAL AUDIT LOG ═══");

  if (APPLY) {
    const auditResult = await writePortalAuditEntry({
      actor: { email: "system@ccpatio.com", label: "System" },
      actionType: "product_saved",
      entityType: "audit",
      summary: `Pre-launch DB truth remediation: ${counts.dektonFixed} Dekton provenance fixes, ${counts.stnSynced} STN synced, ${counts.studioPhoto} studio_photo set, ${counts.skuMappingsUpserted} sku_mappings upserted, ${counts.aliasesSeeded} aliases seeded, ${counts.shipProfilesUpserted} ship profiles, ${counts.dlqResolved} DLQ resolved`,
      beforeState: { dektonBefore: dktBeforeState },
      afterState: { dektonAfter: dktAfterState, counts },
      undoable: false,
    });
    console.log(`  Audit entry: ${auditResult.id}`);
    report.auditEntryId = auditResult.id;
  } else {
    console.log("  (dry-run: no audit entry written)");
  }

  /* ── Summary ──────────────────────────────────────────────────────── */
  report.counts = counts;
  console.log("\n═══ REPORT ═══");
  console.log(JSON.stringify(report, null, 2));
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDb();
  });

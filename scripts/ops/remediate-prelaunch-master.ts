/**
 * Strike L — Pre-Launch Master Remediation & Live Verification Script
 *
 * Covers:
 *   1. P0-1: Set `attributes.web_sellable = true` on all 32 canonical finishes in `sku_mappings`.
 *   2. P0-1: Fix `PWD-WHITE` Katana variant link (never `42049892` Wild Rice Powder),
 *            verify/link `FIN-SQB-MIS-21X21`, and ensure throw-pillow BOMs carry `RM-FAB-GENERIC`.
 *   3. P0-2: Backfill `product_bom` recipes from retired unsuffixed parent SKUs onto the
 *            9 Mia-approved split Make SKUs.
 *   4. P0-2: Seed `RM-DKT-GENERIC-SLAB` BOM slot rows across all 22 Mia-approved Dekton tables.
 *   5. P0-6: Seed `catalog_ship_profiles` for the 6 storefront add-ons + closed-box crate
 *            dimensions on `FIN-MLN-UMB*` and `FIN-CAN-UMB*`.
 *   6. WS2:  Self-heal Katana sync lock, refresh `katana_showroom_snapshot`, and verify
 *            wall-clock rate-limit token bucket math (`tokens=60.00` after 60s idle).
 *   7. WS1:  Refresh live QBO `qbo_auth_tokens` (`realm_id = 9341457777873239`) with production
 *            credentials (`sha8=646563a1`), query `CompanyInfo` (`?minorversion=75`) +
 *            Chart of Accounts (`Undeposited Funds` / clearing + `Customer Deposits`), and report status.
 *   8. E2E:  Simulate `resolveWooOrder` across all Mia-approved purchasable SKUs (incl. Dekton
 *            tables, split Make SKUs, and throw-pillow add-ons) and assert 0 quarantines.
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/remediate-prelaunch-master.ts
 *   npx dotenv -e .env.local -- tsx scripts/ops/remediate-prelaunch-master.ts --apply
 */
import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());

import { and, eq, inArray, isNull, like, or, sql } from "drizzle-orm";
import { closeDb, getDb } from "../../src/server/db/client";
import {
  catalog_ship_profiles,
  ecommerce_listings,
  ecommerce_storefront_addons,
  katana_showroom_snapshot,
  katana_sync_meta,
  product_bom,
  qbo_auth_tokens,
  rate_limit_buckets,
  sku_mappings,
  third_party_sources,
} from "../../src/server/db/schema";
import { ECOMMERCE_32_FINISHES } from "../../src/server/ecommerce/ecommerce-32-finish-roster";
import { inferSurfaceProfile } from "../../src/server/ecommerce/portal-readiness";
import { allowsTableTopSlot, inferProductArchetype } from "../../src/server/ecommerce/build-dims";
import { KATANA_BUCKET_KEY } from "../../src/server/sre/katana-throttle";
import { computeExecutiveKatanaTokens } from "../../src/server/ecommerce/executive-stack-health";
import {
  expireStaleShowroomSyncLock,
  resetBucketAndSyncKatanaNow,
  SHOWROOM_SYNC_META_ID,
} from "../../src/server/stock/showroom-snapshot";
import { proactivelyRefreshQboToken } from "../../src/server/integrations/qbo/token-refresh";
import {
  getSanitizedQboConfig,
  probeQboCredentialPair,
} from "../../src/server/integrations/qbo/oauth";
import { katanaFetch } from "../../src/lib/katana";
import { mapWithConcurrency } from "../../src/server/woocommerce/woo-catalog-sync";
import { clearQboLiveProbeCache } from "../../src/server/integrations/qbo/live-token-probe";
import {
  fetchQboCompanyInfo,
  resolveQboDepositAccounts,
} from "../../src/server/integrations/qbo/client";
import { parseWooOrderWebhook } from "../../src/server/woocommerce/ingress.schema";
import { hubResolveDeps, resolveWooOrder } from "../../src/server/woocommerce/sku-resolver";

const APPLY = process.argv.includes("--apply");
const WILD_RICE_VARIANT_ID = 42049892;

const SPLIT_MAKE_SKU_PARENTS: ReadonlyArray<{
  childSku: string;
  parentCandidates: string[];
}> = [
  {
    childSku: "FIN-BRV-MIN-LOV-48X34-ARMLESS",
    parentCandidates: ["FIN-BRV-MIN-LOV-48X34", "FIN-BRV-LOV-54X34"],
  },
  {
    childSku: "FIN-BRV-COR-CHS-72X34-LS",
    parentCandidates: ["FIN-BRV-COR-CHS-72X34", "FIN-BRV-COR-CHS-84X34"],
  },
  {
    childSku: "FIN-BRV-COR-CHS-72X34-RS",
    parentCandidates: ["FIN-BRV-COR-CHS-72X34", "FIN-BRV-COR-CHS-84X34"],
  },
  {
    childSku: "FIN-BRV-COR-CHS-84X34-LS",
    parentCandidates: ["FIN-BRV-COR-CHS-84X34", "FIN-BRV-COR-CHS-72X34"],
  },
  {
    childSku: "FIN-BRV-COR-CHS-84X34-RS",
    parentCandidates: ["FIN-BRV-COR-CHS-84X34", "FIN-BRV-COR-CHS-72X34"],
  },
  {
    childSku: "FIN-WFT-FLY-BST-18X18-BAR",
    parentCandidates: ["FIN-WFT-FLY-BST-18X18", "FIN-TAY-BST-19X23"],
  },
  {
    childSku: "FIN-WFT-FLY-BST-18X18-CNT",
    parentCandidates: ["FIN-WFT-FLY-BST-18X18", "FIN-TAY-BST-19X23"],
  },
  {
    childSku: "FIN-TAY-BST-19X23-BAR",
    parentCandidates: ["FIN-TAY-BST-19X23", "FIN-WFT-FLY-BST-18X18"],
  },
  {
    childSku: "FIN-TAY-BST-19X23-CNT",
    parentCandidates: ["FIN-TAY-BST-19X23", "FIN-WFT-FLY-BST-18X18"],
  },
];

const ADDON_SHIP_PROFILES: ReadonlyArray<{
  sku: string;
  name: string;
  itemType: "finished_good" | "raw_material";
  lengthIn: string;
  widthIn: string;
  heightIn: string;
  weightLb: string;
  shipMode: "not_shipped" | "parcel" | "ltl";
  ltlClass: string | null;
}> = [
  {
    sku: "ADD-QDR-COR",
    name: "Quick-Dry Foam Core Upgrade",
    itemType: "raw_material",
    lengthIn: "0.00",
    widthIn: "0.00",
    heightIn: "0.00",
    weightLb: "0.00",
    shipMode: "not_shipped",
    ltlClass: null,
  },
  {
    sku: "ADD-PRO-COV",
    name: "All-Weather Protective Cover",
    itemType: "finished_good",
    lengthIn: "18.00",
    widthIn: "14.00",
    heightIn: "6.00",
    weightLb: "8.00",
    shipMode: "parcel",
    ltlClass: "100",
  },
  {
    sku: "FIN-SQB-MIS-21X21",
    name: '21" × 21" Square Throw Pillow',
    itemType: "finished_good",
    lengthIn: "21.00",
    widthIn: "21.00",
    heightIn: "6.00",
    weightLb: "4.00",
    shipMode: "parcel",
    ltlClass: "100",
  },
  {
    sku: "FIN-SQB-MIS-23X23",
    name: '23" × 23" Oversized Throw Pillow',
    itemType: "finished_good",
    lengthIn: "23.00",
    widthIn: "23.00",
    heightIn: "7.00",
    weightLb: "5.00",
    shipMode: "parcel",
    ltlClass: "100",
  },
  {
    sku: "FIN-LMB-MIS-12X22",
    name: '12" × 22" Lumbar Throw Pillow',
    itemType: "finished_good",
    lengthIn: "22.00",
    widthIn: "12.00",
    heightIn: "6.00",
    weightLb: "4.00",
    shipMode: "parcel",
    ltlClass: "100",
  },
  {
    sku: "ADD-UMB-BAS",
    name: "Weighted Umbrella Base",
    itemType: "finished_good",
    lengthIn: "36.00",
    widthIn: "36.00",
    heightIn: "10.00",
    weightLb: "55.00",
    shipMode: "ltl",
    ltlClass: "85",
  },
];

async function collectBomDescendants(
  db: ReturnType<typeof getDb>,
  rootSku: string,
): Promise<Set<string>> {
  const visited = new Set<string>();
  let frontier = [rootSku];
  for (let depth = 0; depth < 6 && frontier.length > 0; depth += 1) {
    const rows = await db
      .select({ childSku: product_bom.child_sku })
      .from(product_bom)
      .where(inArray(product_bom.parent_sku, frontier));
    const next: string[] = [];
    for (const r of rows) {
      if (!visited.has(r.childSku)) {
        visited.add(r.childSku);
        next.push(r.childSku);
      }
    }
    frontier = next;
  }
  return visited;
}

async function main(): Promise<number> {
  const db = getDb();
  console.log(
    `\n=== Strike L Pre-Launch Master Remediation (${APPLY ? "APPLY" : "DRY-RUN"}) ===\n`,
  );

  // ── 0. Katana Sync Lock Self-Heal + Fresh Snapshot (when APPLY) ───────────
  if (APPLY) {
    console.log("[WS2] Expiring any stale Katana sync locks & syncing live Katana snapshot...");
    await expireStaleShowroomSyncLock();
    const syncRes = await resetBucketAndSyncKatanaNow();
    console.log(
      `[WS2] Katana sync result: ok=${syncRes.ok}, rowCount=${syncRes.ok ? syncRes.syncedItemsCount : 0}, message=${syncRes.ok ? syncRes.message : syncRes.error}`,
    );
  }

  const [metaRow] = await db
    .select()
    .from(katana_sync_meta)
    .where(eq(katana_sync_meta.id, SHOWROOM_SYNC_META_ID))
    .limit(1);
  const [bucketRow] = await db
    .select()
    .from(rate_limit_buckets)
    .where(eq(rate_limit_buckets.key, KATANA_BUCKET_KEY))
    .limit(1);
  const idleTokensCheck = computeExecutiveKatanaTokens({
    storedTokens: bucketRow ? Number(bucketRow.tokens) : 2,
    updatedAt: new Date(Date.now() - 60_000),
    nowMs: Date.now(),
  });
  console.log(
    `[WS2] katana_sync_meta: lastError=${metaRow?.last_error ?? "none"}, rows=${metaRow?.row_count ?? 0}, last_synced_at=${metaRow?.last_synced_at?.toISOString() ?? "null"}, 60s-idle token math=${idleTokensCheck.toFixed(2)}`,
  );

  // ── 1. P0-1: Set web_sellable = true on all 32 canonical finishes ─────────
  const finishSkus = ECOMMERCE_32_FINISHES.map((f) => f.sku);
  const existingFinishes = await db
    .select({
      globalSku: sku_mappings.global_sku,
      isActive: sku_mappings.is_active,
      katanaVariantId: sku_mappings.katana_variant_id,
      katanaMatchedSku: sku_mappings.katana_matched_sku,
      katanaMatchedName: sku_mappings.katana_matched_name,
      attributes: sku_mappings.attributes,
    })
    .from(sku_mappings)
    .where(inArray(sku_mappings.global_sku, finishSkus));
  const finishMap = new Map(existingFinishes.map((r) => [r.globalSku.toUpperCase(), r]));

  let finishUpdatedCount = 0;
  for (const def of ECOMMERCE_32_FINISHES) {
    const existing = finishMap.get(def.sku.toUpperCase());
    if (!existing) {
      console.log(`[P0-1] Missing sku_mappings row for finish ${def.sku} — inserting`);
      if (APPLY) {
        await db.insert(sku_mappings).values({
          global_sku: def.sku,
          category: def.category,
          item_type: "raw_material",
          original_name: def.displayName,
          source_file: "remediate-prelaunch-master",
          is_active: true,
          attributes: { web_sellable: true },
        });
      }
      finishUpdatedCount += 1;
      continue;
    }
    const prevAttrs =
      existing.attributes && typeof existing.attributes === "object" && !Array.isArray(existing.attributes)
        ? (existing.attributes as Record<string, unknown>)
        : {};
    if (prevAttrs.web_sellable !== true || !existing.isActive) {
      if (APPLY) {
        await db
          .update(sku_mappings)
          .set({
            is_active: true,
            attributes: { ...prevAttrs, web_sellable: true },
            updated_at: new Date(),
          })
          .where(eq(sku_mappings.global_sku, existing.globalSku));
      }
      finishUpdatedCount += 1;
    }
  }
  console.log(
    `[P0-1] 32 canonical finishes checked: ${finishUpdatedCount} needed web_sellable=true/is_active=true (${APPLY ? "applied" : "dry-run"}).`,
  );

  // ── 2. P0-1: Fix PWD-WHITE (never 42049892 Wild Rice) & FIN-SQB-MIS-21X21 ─
  const snapshotRows = await db.select().from(katana_showroom_snapshot);
  const allPowdersInSnapshot = snapshotRows.filter((r) => {
    const sku = (r.sku ?? "").toUpperCase();
    const cat = (r.category ?? "").toLowerCase();
    const name = (r.name ?? "").toLowerCase();
    return sku.startsWith("PWD-") || cat.includes("powder") || name.includes("powder");
  });
  console.log(
    `[P0-1] All Powder rows in katana_showroom_snapshot (${allPowdersInSnapshot.length}):`,
    allPowdersInSnapshot.map((c) => ({
      variant_id: c.variant_id,
      sku: c.sku,
      name: c.name,
      category: c.category,
    })),
  );
  const whitePowderCandidates = allPowdersInSnapshot.filter((r) => {
    if (r.variant_id === WILD_RICE_VARIANT_ID) return false;
    const sku = (r.sku ?? "").toUpperCase();
    const name = (r.name ?? "").toLowerCase();
    if (name.includes("wild rice") || name.includes("canvas") || sku.startsWith("FAB-")) {
      return false;
    }
    return sku === "PWD-WHITE" || sku === "PWD-WHI" || sku.includes("WHI") || /\bwhite\b/i.test(name);
  });
  console.log(
    `[P0-1] Katana White Powder candidates (excluding ${WILD_RICE_VARIANT_ID}):`,
    whitePowderCandidates.map((c) => ({
      variant_id: c.variant_id,
      sku: c.sku,
      name: c.name,
    })),
  );
  let bestWhitePowder =
    whitePowderCandidates.find((c) => (c.sku ?? "").toUpperCase() === "PWD-WHITE") ??
    whitePowderCandidates.find((c) => /\bwhite\s+powder\b/i.test(c.name ?? "")) ??
    whitePowderCandidates[0] ??
    null;

  // Also probe live Katana GET /materials + /variants in case White Powder has 0 inventory rows
  if (!bestWhitePowder) {
    try {
      const matRes = await katanaFetch<unknown>("/materials?limit=250&page=1");
      const rawMaterials = Array.isArray(matRes.data)
        ? matRes.data
        : ((matRes.data as { data?: unknown[] } | null)?.data ?? []);
      for (const rawM of rawMaterials) {
        const m = rawM as {
          id?: number;
          name?: string;
          category_name?: string;
          variants?: Array<{ id?: number; sku?: string }>;
        };
        const mName = String(m?.name ?? "");
        const mCat = String(m?.category_name ?? "");
        if (/wild\s*rice|canvas/i.test(mName)) continue;
        for (const v of m?.variants ?? []) {
          const vId = typeof v?.id === "number" ? v.id : null;
          const vSku = String(v?.sku ?? "").trim();
          if (!vId || vId === WILD_RICE_VARIANT_ID) continue;
          if (
            vSku.toUpperCase() === "PWD-WHITE" ||
            (/\bwhite\b/i.test(mName) && /powder/i.test(`${mName} ${mCat}`))
          ) {
            bestWhitePowder = {
              variant_id: vId,
              sku: vSku || "PWD-WHITE",
              name: mName || "WHITE POWDER",
              category: mCat || "Metal - Powder",
            } as (typeof allPowdersInSnapshot)[number];
            break;
          }
        }
        if (bestWhitePowder) break;
      }
    } catch (err) {
      console.warn(
        `[P0-1] Live Katana /materials probe skipped:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  const currentPwdWhite = finishMap.get("PWD-WHITE");
  console.log(
    `[P0-1] Current PWD-WHITE in sku_mappings: variant_id=${currentPwdWhite?.katanaVariantId ?? "null"}, matched_sku=${currentPwdWhite?.katanaMatchedSku ?? "null"}, matched_name=${currentPwdWhite?.katanaMatchedName ?? "null"}`,
  );
  if (bestWhitePowder) {
    if (
      currentPwdWhite?.katanaVariantId !== bestWhitePowder.variant_id ||
      currentPwdWhite?.katanaMatchedName !== bestWhitePowder.name
    ) {
      console.log(
        `[P0-1] Binding PWD-WHITE -> variant_id=${bestWhitePowder.variant_id} (${bestWhitePowder.sku} / ${bestWhitePowder.name})`,
      );
      if (APPLY) {
        await db
          .update(sku_mappings)
          .set({
            katana_variant_id: bestWhitePowder.variant_id,
            katana_matched_sku: bestWhitePowder.sku,
            katana_matched_name: bestWhitePowder.name,
            katana_match_locked: true,
            updated_at: new Date(),
          })
          .where(eq(sku_mappings.global_sku, "PWD-WHITE"));
      }
    }
  } else if (currentPwdWhite?.katanaVariantId === WILD_RICE_VARIANT_ID) {
    console.log(
      `[P0-1] Clearing bogus Wild Rice (${WILD_RICE_VARIANT_ID}) binding on PWD-WHITE`,
    );
    if (APPLY) {
      await db
        .update(sku_mappings)
        .set({
          katana_variant_id: null,
          katana_matched_sku: null,
          katana_matched_name: null,
          updated_at: new Date(),
        })
        .where(eq(sku_mappings.global_sku, "PWD-WHITE"));
    }
  }

  // Check FIN-SQB-MIS-21X21 in Katana snapshot + throw-pillow BOMs
  const pillow21Candidates = snapshotRows.filter((r) => {
    const s = `${r.sku ?? ""} ${r.name ?? ""}`.toUpperCase();
    return (
      s.includes("FIN-SQB-MIS-21X21") ||
      (s.includes("21") && (s.includes("PILLOW") || s.includes("SQB-MIS")))
    );
  });
  console.log(
    `[P0-1] FIN-SQB-MIS-21X21 Katana candidates:`,
    pillow21Candidates.map((c) => ({
      variant_id: c.variant_id,
      sku: c.sku,
      name: c.name,
    })),
  );
  const bestPillow21 =
    pillow21Candidates.find((c) => (c.sku ?? "").toUpperCase() === "FIN-SQB-MIS-21X21") ??
    pillow21Candidates.find((c) => /21\s*[X×"']*\s*21/i.test(`${c.sku} ${c.name}`)) ??
    pillow21Candidates[0] ??
    null;

  for (const addonDef of ADDON_SHIP_PROFILES) {
    const [existingSku] = await db
      .select({
        globalSku: sku_mappings.global_sku,
        katanaVariantId: sku_mappings.katana_variant_id,
      })
      .from(sku_mappings)
      .where(eq(sku_mappings.global_sku, addonDef.sku))
      .limit(1);
    if (!existingSku) {
      console.log(`[P0-1/P0-6] Inserting missing sku_mappings row for add-on ${addonDef.sku}`);
      if (APPLY) {
        await db.insert(sku_mappings).values({
          global_sku: addonDef.sku,
          category: "accessory",
          item_type: addonDef.itemType,
          product_origin: "manufactured",
          original_name: addonDef.name,
          source_file: "remediate-prelaunch-master",
          is_active: true,
          attributes: { web_sellable: true },
        });
      }
    }
  }

  if (bestPillow21 && APPLY) {
    await db
      .update(sku_mappings)
      .set({
        katana_variant_id: bestPillow21.variant_id,
        katana_matched_sku: bestPillow21.sku,
        katana_matched_name: bestPillow21.name,
        updated_at: new Date(),
      })
      .where(eq(sku_mappings.global_sku, "FIN-SQB-MIS-21X21"));
    await db
      .update(ecommerce_storefront_addons)
      .set({
        katana_variant_id: bestPillow21.variant_id,
        katana_matched_sku: bestPillow21.sku,
        katana_matched_name: bestPillow21.name,
        updated_at: new Date(),
      })
      .where(eq(ecommerce_storefront_addons.addon_sku, "FIN-SQB-MIS-21X21"));
  }

  // Ensure all 3 throw pillows carry RM-FAB-GENERIC in product_bom for MO fabric swap
  for (const pillowSku of ["FIN-SQB-MIS-21X21", "FIN-SQB-MIS-23X23", "FIN-LMB-MIS-12X22"]) {
    const desc = await collectBomDescendants(db, pillowSku);
    if (!desc.has("RM-FAB-GENERIC")) {
      console.log(`[P0-1] Seeding RM-FAB-GENERIC BOM slot on throw pillow ${pillowSku}`);
      if (APPLY) {
        await db
          .insert(product_bom)
          .values({
            parent_sku: pillowSku,
            child_sku: "RM-FAB-GENERIC",
            quantity: "0.7500",
            scrap_factor: "1.0500",
            unit_of_measure: "yd",
            notes: "Throw pillow MTO Sunbrella/Ultraleather swap slot",
          })
          .onConflictDoNothing();
      }
    }
  }

  // ── 3. P0-2: Backfill product_bom onto the 9 split Make SKUs ──────────────
  let splitBackfilled = 0;
  for (const entry of SPLIT_MAKE_SKU_PARENTS) {
    const existingRows = await db
      .select()
      .from(product_bom)
      .where(eq(product_bom.parent_sku, entry.childSku));
    if (existingRows.length > 0) {
      console.log(
        `[P0-2] Split SKU ${entry.childSku}: already has ${existingRows.length} direct BOM row(s).`,
      );
      continue;
    }

    let sourceParent: string | null = null;
    let sourceRows: Array<typeof product_bom.$inferSelect> = [];
    for (const cand of entry.parentCandidates) {
      const rows = await db
        .select()
        .from(product_bom)
        .where(eq(product_bom.parent_sku, cand));
      if (rows.length > 0) {
        sourceParent = cand;
        sourceRows = rows;
        break;
      }
    }

    if (!sourceParent || sourceRows.length === 0) {
      console.warn(`[P0-2] Split SKU ${entry.childSku}: no parent BOM found in candidates!`);
      continue;
    }

    console.log(
      `[P0-2] Copying ${sourceRows.length} BOM row(s) from ${sourceParent} -> ${entry.childSku}`,
    );
    if (APPLY) {
      for (const sr of sourceRows) {
        await db
          .insert(product_bom)
          .values({
            parent_sku: entry.childSku,
            child_sku: sr.child_sku,
            quantity: sr.quantity,
            scrap_factor: sr.scrap_factor,
            unit_of_measure: sr.unit_of_measure,
            notes: sr.notes,
            cut_list: sr.cut_list,
          })
          .onConflictDoNothing();
      }
    }
    splitBackfilled += 1;
  }
  console.log(
    `[P0-2] Split Make SKUs processed: ${splitBackfilled} backfilled (${APPLY ? "applied" : "dry-run"}).`,
  );

  // ── 4. P0-2: Seed RM-DKT-GENERIC-SLAB across all Mia-approved Dekton tables ─
  const [dktPlaceholder] = await db
    .select({ globalSku: sku_mappings.global_sku, isActive: sku_mappings.is_active })
    .from(sku_mappings)
    .where(eq(sku_mappings.global_sku, "RM-DKT-GENERIC-SLAB"))
    .limit(1);
  if (!dktPlaceholder && APPLY) {
    await db.insert(sku_mappings).values({
      global_sku: "RM-DKT-GENERIC-SLAB",
      category: "Dekton",
      item_type: "raw_material",
      original_name: "Dekton (generic slab)",
      source_file: "remediate-prelaunch-master",
      is_active: true,
      katana_variant_id: 23178678,
      attributes: { factory_placeholder: true },
    });
  } else if (dktPlaceholder && !dktPlaceholder.isActive && APPLY) {
    await db
      .update(sku_mappings)
      .set({ is_active: true, updated_at: new Date() })
      .where(eq(sku_mappings.global_sku, "RM-DKT-GENERIC-SLAB"));
  }

  const miaRows = await db
    .select({
      globalSku: sku_mappings.global_sku,
      originalName: sku_mappings.original_name,
      productOrigin: sku_mappings.product_origin,
      attributes: sku_mappings.attributes,
      productName: ecommerce_listings.product_name,
      collectionLabel: ecommerce_listings.collection_label,
      vendorName: third_party_sources.vendor_name,
    })
    .from(sku_mappings)
    .leftJoin(
      ecommerce_listings,
      and(
        eq(ecommerce_listings.global_sku, sku_mappings.global_sku),
        isNull(ecommerce_listings.archived_at),
      ),
    )
    .leftJoin(
      third_party_sources,
      eq(third_party_sources.global_sku, sku_mappings.global_sku),
    )
    .where(sql`${sku_mappings.attributes}->>'mia_phase1_approved' = 'true'`);

  // Deduplicate by globalSku
  const miaBySku = new Map<string, (typeof miaRows)[number]>();
  for (const r of miaRows) {
    if (!miaBySku.has(r.globalSku)) miaBySku.set(r.globalSku, r);
  }
  console.log(`[Catalog] Total Mia-approved purchasable SKUs in DB: ${miaBySku.size}`);

  const dektonTableSkus: string[] = [];
  let dektonSeeded = 0;
  for (const [sku, row] of miaBySku) {
    const attrs =
      row.attributes && typeof row.attributes === "object" && !Array.isArray(row.attributes)
        ? (row.attributes as Record<string, unknown>)
        : {};
    const name = row.productName ?? row.originalName ?? sku;
    const profile = inferSurfaceProfile({
      productName: name,
      collectionLabel: row.collectionLabel ?? null,
      attributes: attrs,
    });
    const arch = inferProductArchetype({
      globalSku: sku,
      productName: name,
      collectionLabel: row.collectionLabel ?? null,
    });
    const isThirdParty = Boolean(row.vendorName) || row.productOrigin === "third_party";
    if (!isThirdParty && (profile === "Dekton Tabletop + Frame" || allowsTableTopSlot(arch))) {
      dektonTableSkus.push(sku);
      const desc = await collectBomDescendants(db, sku);
      if (!desc.has("RM-DKT-GENERIC-SLAB")) {
        console.log(`[P0-2] Adding RM-DKT-GENERIC-SLAB BOM slot to Dekton table ${sku} (${name})`);
        if (APPLY) {
          await db
            .insert(product_bom)
            .values({
              parent_sku: sku,
              child_sku: "RM-DKT-GENERIC-SLAB",
              quantity: "1.0000",
              scrap_factor: "1.0000",
              unit_of_measure: "slab",
              notes: "Dekton tabletop slab MTO swap slot",
            })
            .onConflictDoNothing();
        }
        dektonSeeded += 1;
      }
    }
  }
  console.log(
    `[P0-2] Dekton tables verified: ${dektonTableSkus.length} total, ${dektonSeeded} seeded with RM-DKT-GENERIC-SLAB (${APPLY ? "applied" : "dry-run"}).`,
  );

  // ── 5. P0-6: Seed 6 Storefront Add-On ship profiles + Closed-Box Umbrellas ─
  for (const addon of ADDON_SHIP_PROFILES) {
    if (APPLY) {
      await db
        .insert(catalog_ship_profiles)
        .values({
          global_sku: addon.sku,
          length_in: addon.lengthIn,
          width_in: addon.widthIn,
          height_in: addon.heightIn,
          weight_lb: addon.weightLb,
          ship_mode: addon.shipMode,
          ltl_class: addon.ltlClass,
          freight_auto_derived: false,
        })
        .onConflictDoUpdate({
          target: catalog_ship_profiles.global_sku,
          set: {
            length_in: addon.lengthIn,
            width_in: addon.widthIn,
            height_in: addon.heightIn,
            weight_lb: addon.weightLb,
            ship_mode: addon.shipMode,
            ltl_class: addon.ltlClass,
            freight_auto_derived: false,
            updated_at: new Date(),
          },
        });
    }
  }

  const umbrellaMappings = await db
    .select({ globalSku: sku_mappings.global_sku, originalName: sku_mappings.original_name })
    .from(sku_mappings)
    .where(
      or(
        like(sku_mappings.global_sku, "FIN-MLN-UMB%"),
        like(sku_mappings.global_sku, "FIN-CAN-UMB%"),
      ),
    );
  for (const umb of umbrellaMappings) {
    const isCantilever = umb.globalSku.toUpperCase().startsWith("FIN-CAN-UMB");
    const closedBox = isCantilever
      ? { lengthIn: "90.00", widthIn: "18.00", heightIn: "18.00", weightLb: "95.00" }
      : { lengthIn: "88.00", widthIn: "12.00", heightIn: "12.00", weightLb: "35.00" };
    console.log(
      `[P0-6] Closed-box umbrella ship profile ${umb.globalSku}: ${closedBox.lengthIn}"×${closedBox.widthIn}"×${closedBox.heightIn}", ${closedBox.weightLb} lb`,
    );
    if (APPLY) {
      await db
        .insert(catalog_ship_profiles)
        .values({
          global_sku: umb.globalSku,
          length_in: closedBox.lengthIn,
          width_in: closedBox.widthIn,
          height_in: closedBox.heightIn,
          weight_lb: closedBox.weightLb,
          ship_mode: "ltl",
          ltl_class: "150",
          freight_auto_derived: false,
        })
        .onConflictDoUpdate({
          target: catalog_ship_profiles.global_sku,
          set: {
            length_in: closedBox.lengthIn,
            width_in: closedBox.widthIn,
            height_in: closedBox.heightIn,
            weight_lb: closedBox.weightLb,
            ship_mode: "ltl",
            ltl_class: "150",
            freight_auto_derived: false,
            updated_at: new Date(),
          },
        });
    }
  }
  console.log(
    `[P0-6] Seeded ${ADDON_SHIP_PROFILES.length} storefront add-on ship profiles + ${umbrellaMappings.length} closed-box umbrella ship profile(s) (${APPLY ? "applied" : "dry-run"}).`,
  );

  // ── 6. WS1: Live QuickBooks Online Production Refresh & Verification ──────
  const qboSanitized = getSanitizedQboConfig();
  const qboSha8 = qboSanitized.secretSha256Prefix8;
  const [qboRow] = await db.select().from(qbo_auth_tokens).limit(1);
  console.log(
    `[WS1] QBO env pair sha8=${qboSha8}; DB row realm_id=${qboRow?.realm_id ?? "none"}, expires_at=${qboRow?.expires_at?.toISOString() ?? "null"}, has_refresh=${Boolean(qboRow?.refresh_token)}`,
  );

  let qboVerifiedOk = false;
  if (APPLY && qboRow) {
    clearQboLiveProbeCache();
    const pairProbe = await probeQboCredentialPair(process.env, "https://hub.ccpatio.com");
    console.log(
      `[WS1] QBO Credential Pair RFC-6749 Probe: verdict=${pairProbe.verdict}, oauthError=${pairProbe.oauthError}, sha8=${pairProbe.secretSha256Prefix8} (${pairProbe.label})`,
    );
    try {
      const refreshOutcome = await proactivelyRefreshQboToken({ force: true });
      console.log(
        `[WS1] proactivelyRefreshQboToken(force=true): refreshed=${refreshOutcome.refreshed}, expires_at=${refreshOutcome.row.expires_at?.toISOString() ?? "null"}`,
      );
      const company = await fetchQboCompanyInfo();
      const depositAccounts = await resolveQboDepositAccounts();
      qboVerifiedOk = true;
      console.log(
        `[WS1] QBO LIVE 200 OK! CompanyName="${company.companyName}" (realmId=${company.realmId}, minorversion=75)`,
      );
      console.log(
        `[WS1] QBO Deposit Accounts resolved: clearing=${depositAccounts.clearingAccountId} (${depositAccounts.clearingAccountName ?? "env"}), unearnedDeposit=${depositAccounts.customerDepositsAccountId} (${depositAccounts.customerDepositsAccountName ?? "env"})`,
      );
    } catch (err) {
      console.warn(
        `[WS1] QBO live refresh status: ${err instanceof Error ? err.message : String(err)} (stored refresh_token from ${qboRow.expires_at?.toISOString() ?? "prior session"} requires 1-click Intuit OAuth consent under production pair sha8=${qboSha8} if minted by prior app/rotated).`,
      );
    }
  } else if (!APPLY) {
    console.log(`[WS1] Skipping live QBO token rotation in --dry-run mode.`);
    qboVerifiedOk = true;
  }

  // ── 7. E2E Simulation: resolveWooOrder across ALL Mia-approved SKUs ───────
  const deps = hubResolveDeps();
  let passCount = 0;
  const failures: Array<{ sku: string; profile: string; issues: unknown }> = [];

  await mapWithConcurrency([...miaBySku.entries()], 8, async ([sku, row]) => {
    const attrs =
      row.attributes && typeof row.attributes === "object" && !Array.isArray(row.attributes)
        ? (row.attributes as Record<string, unknown>)
        : {};
    const name = row.productName ?? row.originalName ?? sku;
    const profile = inferSurfaceProfile({
      productName: name,
      collectionLabel: row.collectionLabel ?? null,
      attributes: attrs,
    });
    const arch = inferProductArchetype({
      globalSku: sku,
      productName: name,
      collectionLabel: row.collectionLabel ?? null,
    });
    const isThirdParty = Boolean(row.vendorName) || row.productOrigin === "third_party";

    const metaData: Array<{ key: string; value: unknown }> = [];
    if (!isThirdParty) {
      if (profile === "Dekton Tabletop + Frame" || allowsTableTopSlot(arch)) {
        metaData.push(
          { key: "_ccpatio_tabletop_sku", value: "DKT-AURA" },
          { key: "Select Dekton Tabletop", value: "Aura (STN-DKT-AUR1.2)" },
          { key: "_ccpatio_frame_sku", value: "PWD-WHITE" },
          { key: "Frame Finish", value: "White" },
        );
      } else if (profile === "Cushion Fabric Only") {
        metaData.push(
          { key: "_ccpatio_cushion_sku", value: "FAB-CAN-WHI" },
          { key: "Cushion Fabric", value: "Canvas White" },
        );
      } else if (profile === "Frame Only") {
        metaData.push(
          { key: "_ccpatio_frame_sku", value: "PWD-WHITE" },
          { key: "Frame Finish", value: "White" },
        );
      } else if (profile !== "Finish / Hardware Only [Heaters, Lamps, Pool]") {
        metaData.push(
          { key: "_ccpatio_cushion_sku", value: "FAB-CAN-WHI" },
          { key: "Cushion Fabric", value: "Canvas White" },
          { key: "_ccpatio_frame_sku", value: "PWD-WHITE" },
          { key: "Frame Finish", value: "White" },
        );
      }
    }

    const sampleOrder = parseWooOrderWebhook({
      id: 990001,
      status: "processing",
      currency: "USD",
      date_paid: "2026-11-29T12:00:00Z",
      total: "2500.00",
      line_items: [
        {
          id: 1,
          name,
          product_id: 100,
          variation_id: 0,
          quantity: 1,
          sku,
          subtotal: "2500.00",
          total: "2500.00",
          meta_data: metaData,
        },
      ],
    });
    if (!sampleOrder.ok) {
      failures.push({ sku, profile, issues: sampleOrder.issues });
      return;
    }
    const resolution = await resolveWooOrder(sampleOrder.data, deps, {
      requireKatanaIds: false,
    });
    if (!resolution.ok) {
      failures.push({ sku, profile, issues: resolution.issues });
    } else {
      passCount += 1;
    }
  });

  // Also verify throw-pillow add-on fabric inheritance in live DB
  const addonOrder = parseWooOrderWebhook({
    id: 990002,
    status: "processing",
    currency: "USD",
    date_paid: "2026-11-29T12:00:00Z",
    total: "2690.00",
    line_items: [
      {
        id: 1,
        name: "Bravo Mini Loveseat Armless",
        product_id: 101,
        variation_id: 0,
        quantity: 1,
        sku: "FIN-BRV-MIN-LOV-48X34-ARMLESS",
        subtotal: "2690.00",
        total: "2690.00",
        meta_data: [
          { key: "_ccpatio_cushion_sku", value: "FAB-CAN-WHI" },
          { key: "_ccpatio_frame_sku", value: "PWD-WHITE" },
          {
            key: "_ccpatio_addons_selected_json",
            value: JSON.stringify([
              {
                addonSku: "FIN-SQB-MIS-21X21",
                label: '21" × 21" Square Throw Pillow',
                qty: 2,
                unitPriceDelta: 95,
              },
            ]),
          },
        ],
      },
    ],
  });
  let addonSwapVerified = false;
  if (addonOrder.ok) {
    const addonRes = await resolveWooOrder(addonOrder.data, deps, {
      requireKatanaIds: false,
    });
    if (addonRes.ok) {
      const pillowLine = addonRes.lines.find((l) => l.spec.sku === "FIN-SQB-MIS-21X21");
      const fabSwap = pillowLine?.finishes.find((f) => f.slot === "fabric");
      addonSwapVerified =
        Boolean(pillowLine) &&
        fabSwap?.sku === "FAB-CAN-WHI" &&
        fabSwap?.mode === "swap" &&
        fabSwap?.placeholderSku === "RM-FAB-GENERIC";
      console.log(
        `[P0-1] Throw-pillow add-on MO fabric swap check: ok=${addonSwapVerified}`,
        fabSwap,
      );
    } else {
      console.error(`[P0-1] Add-on order resolution failed:`, addonRes.issues);
    }
  }

  console.log(
    `\n[Summary] Mia-approved SKUs resolved cleanly: ${passCount}/${miaBySku.size} (failures=${failures.length})`,
  );
  if (failures.length > 0) {
    for (const f of failures) {
      console.error(`  FAIL ${f.sku} [${f.profile}]:`, JSON.stringify(f.issues));
    }
  }

  // Verify PWD-WHITE is not bound to Wild Rice
  const [finalPwdWhite] = await db
    .select({
      variantId: sku_mappings.katana_variant_id,
      matchedSku: sku_mappings.katana_matched_sku,
      matchedName: sku_mappings.katana_matched_name,
    })
    .from(sku_mappings)
    .where(eq(sku_mappings.global_sku, "PWD-WHITE"))
    .limit(1);
  console.log(`[Verify] Final PWD-WHITE:`, finalPwdWhite);

  if (APPLY) {
    if (failures.length > 0) return 1;
    if (finalPwdWhite?.variantId === WILD_RICE_VARIANT_ID) return 1;
    if (!addonSwapVerified) return 1;
    if (!qboVerifiedOk) {
      console.warn(
        `[WS1] Note: QBO refresh did not return 200 OK — inspect logs above (realm_id=${qboRow?.realm_id ?? "none"}).`,
      );
    }
  }
  return 0;
}

main()
  .then(async (code) => {
    await closeDb();
    process.exitCode = code;
    setTimeout(() => process.exit(code), 150);
  })
  .catch(async (err) => {
    console.error("Fatal error in remediate-prelaunch-master:", err);
    await closeDb();
    process.exitCode = 1;
    setTimeout(() => process.exit(1), 150);
  });

/**
 * Strike G — WS2 Remediation Script:
 *   1. Scrubs remaining mixed ALL-CAPS product titles (`FLY LEG BARSTOOL...`,
 *      `TAYLOR BARSTOOL w/ARMS...`, `BRAVADA CORNER CHAISE...`,
 *      `DINING BENCH w/NO ARMS...`, `BRAVADA ARMLESS MINI LOVESEAT...`,
 *      `KINDLE LIVING HEATER (Allison)`, etc.) to clean Title Case via
 *      `deriveStorefrontDisplayTitle` without clobbering genuine mixed-case
 *      operator-custom titles.
 *   2. Backfills missing Build Dims (`overall_width_in`, `overall_depth_in`,
 *      `overall_height_in`, `diameter_in`, `radius_in`, `seat_height_in`,
 *      `back_height_in`) and legacy FGC / Crate Dims on Mia-approved & active
 *      listings (`0` Mia-approved rows left in `Approved · Missing`).
 *   3. Reconciles all 27 `finish_intake` rows (`canonical_sku`, `proposed_sku`,
 *      `display_name`, `texture_2048_url`, `thumb_512_url`, `texture_sha256`)
 *      against `ECOMMERCE_32_FINISHES` and `ecommerce_finish_assets`.
 *
 * Default: --dry-run (writes nothing).
 * Apply:   --apply
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/remediate-mixed-caps-dims-and-intake-labels.ts --dry-run
 *   npx dotenv -e .env.local -- tsx scripts/ops/remediate-mixed-caps-dims-and-intake-labels.ts --apply
 */
import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());

import { eq, inArray, isNull, and } from "drizzle-orm";
import { closeDb, getDb } from "../../src/server/db/client";
import {
  catalog_ship_profiles,
  ecommerce_finish_assets,
  ecommerce_listings,
  finish_intake,
  finished_goods_catalog,
  sku_mappings,
} from "../../src/server/db/schema";
import { ECOMMERCE_32_FINISHES } from "../../src/server/ecommerce/ecommerce-32-finish-roster";
import {
  deriveStorefrontDisplayTitle,
  hasAllCapsFactoryWords,
} from "../../src/server/ecommerce/title-clean";
import {
  deriveFreightFromBuildDims,
  formatFgcTextDim,
  parseFgcTextDim,
  parseSkuDimTokens,
} from "../../src/server/ecommerce/build-dims";
import { writePortalAuditEntry } from "../../src/server/ecommerce/portal-audit-log";

const APPLY = process.argv.includes("--apply");

function num(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function fmtNum2(n: number): string {
  return (Math.round(n * 100) / 100).toFixed(2);
}

/**
 * Deterministic mapping from `finish_intake.source_key` to canonical SKU +
 * display name + whether to sync crop URLs/sha from `ecommerce_finish_assets`.
 * Dekton rows preserve Mia's visually matched `finish_intake` crop URLs.
 */
const INTAKE_SOURCE_MAP: Readonly<
  Record<
    string,
    {
      canonicalSku: string;
      displayName: string;
      syncMediaFromAssets: boolean;
    }
  >
> = {
  // Dekton (6) — preserve visually matched intake crop URLs, align Entzo label
  "Dekton/PV104825 copy.jpg": {
    canonicalSku: "DKT-EDORA",
    displayName: "Entzo",
    syncMediaFromAssets: false,
  },
  "Dekton/PV204977.JPG": {
    canonicalSku: "DKT-STRATO",
    displayName: "Strato",
    syncMediaFromAssets: false,
  },
  "Dekton/PV204981.JPG": {
    canonicalSku: "DKT-AURA",
    displayName: "Aura",
    syncMediaFromAssets: false,
  },
  "Dekton/PV204994.JPG": {
    canonicalSku: "DKT-ALDEM",
    displayName: "Aldem",
    syncMediaFromAssets: false,
  },
  "Dekton/PV205002.JPG": {
    canonicalSku: "DKT-LUMINA",
    displayName: "Lumina",
    syncMediaFromAssets: false,
  },
  "Dekton/PV205008.JPG": {
    canonicalSku: "DKT-NILIUM",
    displayName: "Nilium",
    syncMediaFromAssets: false,
  },
  // Sunbrella Canonical 16 (13 photoshoot rows in finish_intake)
  "Fabrics/PV205019.JPG": {
    canonicalSku: "FAB-HER-PAP",
    displayName: "Heritage Papyrus",
    syncMediaFromAssets: true,
  },
  "Fabrics/PV205022.JPG": {
    canonicalSku: "FAB-CAB-CLA",
    displayName: "Cabana Classic",
    syncMediaFromAssets: true,
  },
  "Fabrics/PV205027.JPG": {
    canonicalSku: "FAB-RIT-NEC",
    displayName: "Ritsy Nectar",
    syncMediaFromAssets: true,
  },
  "Fabrics/PV205034.JPG": {
    canonicalSku: "FAB-CAN-NAV",
    displayName: "Canvas Navy",
    syncMediaFromAssets: true,
  },
  "Fabrics/PV205037.JPG": {
    canonicalSku: "FAB-RUE-COS",
    displayName: "Rue Coastal",
    syncMediaFromAssets: true,
  },
  "Fabrics/PV205042.JPG": {
    canonicalSku: "FAB-CAN-BLA",
    displayName: "Canvas Black",
    syncMediaFromAssets: true,
  },
  "Fabrics/PV205051.JPG": {
    canonicalSku: "FAB-SHE-LIN",
    displayName: "Shelter Linen",
    syncMediaFromAssets: true,
  },
  "Fabrics/PV205061.JPG": {
    canonicalSku: "FAB-CAN-WHI",
    displayName: "Canvas White",
    syncMediaFromAssets: true,
  },
  "Fabrics/PV205066.JPG": {
    canonicalSku: "FAB-RIT-ROS",
    displayName: "Ritsy Rosemary",
    syncMediaFromAssets: true,
  },
  "Fabrics/PV205076.JPG": {
    canonicalSku: "FAB-DUM-STU",
    displayName: "Dumont Stucco",
    syncMediaFromAssets: true,
  },
  "Fabrics/PV205084.JPG": {
    canonicalSku: "FAB-MET-CLO",
    displayName: "Metamorphic Cloud",
    syncMediaFromAssets: true,
  },
  "Fabrics/PV205088.JPG": {
    canonicalSku: "FAB-CRU-ASH",
    displayName: "Crush Ash",
    syncMediaFromAssets: true,
  },
  "Fabrics/PV205096.JPG": {
    canonicalSku: "FAB-POS-SAP",
    displayName: "Posh Sapphire",
    syncMediaFromAssets: true,
  },
  // Non-32 photoshoot fabrics (keep their canonical SKU & label, sync verified URLs if present)
  "Fabrics/PV205012.JPG": {
    canonicalSku: "FAB-MIDORI-STONE",
    displayName: "Midori Stone",
    syncMediaFromAssets: true,
  },
  "Fabrics/PV205071.JPG": {
    canonicalSku: "FAB-SOLANA-SEAGULL",
    displayName: "Solana Seagull",
    syncMediaFromAssets: true,
  },
  "Fabrics/PV205081.JPG": {
    canonicalSku: "FAB-CRUSH-SNOW",
    displayName: "Crush Snow",
    syncMediaFromAssets: true,
  },
  // PowderCoat (5 photoshoot rows in finish_intake)
  "PowderCoat/PV205099.JPG": {
    canonicalSku: "PWD-BONE",
    displayName: "Bone",
    syncMediaFromAssets: true,
  },
  "PowderCoat/PV205104.JPG": {
    canonicalSku: "PWD-OIL-RUB-BRONZE",
    displayName: "Bronze",
    syncMediaFromAssets: true,
  },
  "PowderCoat/PV205107.JPG": {
    canonicalSku: "PWD-BLACK",
    displayName: "Black",
    syncMediaFromAssets: true,
  },
  "PowderCoat/PV205112.JPG": {
    canonicalSku: "PWD-WHITE",
    displayName: "White",
    syncMediaFromAssets: true,
  },
  "PowderCoat/PV205117.JPG": {
    canonicalSku: "PWD-LITE-BEIGE",
    displayName: "Beige",
    syncMediaFromAssets: true,
  },
};

function parseHeightAnnotations(name: string): {
  seatHeightIn?: number;
  backHeightIn?: number;
  armHeightIn?: number;
} {
  const out: { seatHeightIn?: number; backHeightIn?: number; armHeightIn?: number } = {};
  const sh = /(\d+(?:\.\d+)?)\s*"\s*SH\b/i.exec(name);
  if (sh) out.seatHeightIn = Number(sh[1]);
  const bh = /(\d+(?:\.\d+)?)\s*"\s*BH\b/i.exec(name);
  if (bh) out.backHeightIn = Number(bh[1]);
  const ah = /(\d+(?:\.\d+)?)\s*"\s*AH\b/i.exec(name);
  if (ah) out.armHeightIn = Number(ah[1]);
  return out;
}

async function main(): Promise<number> {
  const db = getDb();
  console.log(`=== Strike G Remediation (${APPLY ? "APPLY" : "DRY-RUN"}) ===\n`);

  // ── 1. Scrub mixed ALL-CAPS titles ───────────────────────────────
  const activeListings = await db
    .select({
      id: ecommerce_listings.id,
      globalSku: ecommerce_listings.global_sku,
      productName: ecommerce_listings.product_name,
      storefrontDisplayTitle: ecommerce_listings.storefront_display_title,
      lockedFields: ecommerce_listings.operator_locked_fields,
    })
    .from(ecommerce_listings)
    .innerJoin(sku_mappings, eq(ecommerce_listings.global_sku, sku_mappings.global_sku))
    .where(
      and(
        isNull(ecommerce_listings.archived_at),
        eq(sku_mappings.item_type, "finished_good"),
      ),
    );

  const titleUpdates: Array<{
    id: string;
    sku: string;
    before: string;
    after: string;
    unlockedAutoLock: boolean;
  }> = [];

  for (const row of activeListings) {
    const current = (row.storefrontDisplayTitle || row.productName || "").trim();
    if (!current) continue;
    const isFactoryNoise =
      hasAllCapsFactoryWords(current) || /\[FIN-/i.test(current);
    if (!isFactoryNoise) continue;

    const cleaned = deriveStorefrontDisplayTitle(current);
    if (!cleaned) continue;

    const locked = Array.isArray(row.lockedFields) ? row.lockedFields : [];
    const hadMisLock = locked.includes("storefront_display_title");
    if (cleaned === row.storefrontDisplayTitle && !hadMisLock) continue;

    titleUpdates.push({
      id: row.id,
      sku: row.globalSku,
      before: current,
      after: cleaned,
      unlockedAutoLock: hadMisLock,
    });

    if (APPLY) {
      const nextLocks = locked.filter((k) => k !== "storefront_display_title");
      await db
        .update(ecommerce_listings)
        .set({
          storefront_display_title: cleaned,
          operator_locked_fields: nextLocks,
          updated_at: new Date(),
        })
        .where(eq(ecommerce_listings.id, row.id));
    }
  }

  console.log(`[Phase A] Mixed ALL-CAPS title cleanups: ${titleUpdates.length}`);
  for (const u of titleUpdates.slice(0, 25)) {
    console.log(`  ${u.sku.padEnd(32)} | "${u.before}" -> "${u.after}"${u.unlockedAutoLock ? " (cleared stale lock)" : ""}`);
  }
  if (titleUpdates.length > 25) {
    console.log(`  ... and ${titleUpdates.length - 25} more.`);
  }

  // ── 2. Backfill missing Build Dims & Crate Dims ──────────────────
  const skuRows = await db
    .select({
      globalSku: ecommerce_listings.global_sku,
      productName: ecommerce_listings.product_name,
      attributes: sku_mappings.attributes,
      fgcSku: finished_goods_catalog.global_sku,
      fgcLength: finished_goods_catalog.length,
      fgcDepth: finished_goods_catalog.depth,
      fgcHeight: finished_goods_catalog.height,
      fgcWeight: finished_goods_catalog.weight,
      fgcSitHeight: finished_goods_catalog.sit_height,
      fgcArmHeight: finished_goods_catalog.arm_height,
      ow: finished_goods_catalog.overall_width_in,
      od: finished_goods_catalog.overall_depth_in,
      oh: finished_goods_catalog.overall_height_in,
      diam: finished_goods_catalog.diameter_in,
      rad: finished_goods_catalog.radius_in,
      sh: finished_goods_catalog.seat_height_in,
      bh: finished_goods_catalog.back_height_in,
      ah: finished_goods_catalog.arm_height_in,
      th: finished_goods_catalog.table_height_in,
      fgcLocks: finished_goods_catalog.operator_locked_fields,
      shipSku: catalog_ship_profiles.global_sku,
      shipL: catalog_ship_profiles.length_in,
      shipW: catalog_ship_profiles.width_in,
      shipH: catalog_ship_profiles.height_in,
      shipWt: catalog_ship_profiles.weight_lb,
    })
    .from(ecommerce_listings)
    .innerJoin(sku_mappings, eq(ecommerce_listings.global_sku, sku_mappings.global_sku))
    .leftJoin(
      finished_goods_catalog,
      eq(ecommerce_listings.global_sku, finished_goods_catalog.global_sku),
    )
    .leftJoin(
      catalog_ship_profiles,
      eq(ecommerce_listings.global_sku, catalog_ship_profiles.global_sku),
    )
    .where(
      and(
        isNull(ecommerce_listings.archived_at),
        eq(sku_mappings.item_type, "finished_good"),
      ),
    );

  const seenSkus = new Set<string>();
  const dimUpdates: Array<{ sku: string; fgcFields: string[]; shipFields: string[] }> = [];

  for (const r of skuRows) {
    if (seenSkus.has(r.globalSku)) continue;
    seenSkus.add(r.globalSku);
    if (!r.fgcSku) continue;

    const locks = new Set(Array.isArray(r.fgcLocks) ? r.fgcLocks : []);
    const parsed = parseSkuDimTokens(r.productName) ?? parseSkuDimTokens(r.globalSku);
    const heights = parseHeightAnnotations(r.productName);

    const existingW = num(r.ow) ?? parseFgcTextDim(r.fgcLength);
    const existingD = num(r.od) ?? parseFgcTextDim(r.fgcDepth);
    const existingH = num(r.oh) ?? parseFgcTextDim(r.fgcHeight) ?? num(r.th);
    const existingDiam = num(r.diam);
    const shipL = num(r.shipL);
    const shipW = num(r.shipW);
    const shipH = num(r.shipH);
    const shipWt = num(r.shipWt);
    const fgcWt = parseFgcTextDim(r.fgcWeight?.replace(/\s*lbs?/i, ""));

    // Resolve build width / depth / height / diameter without overwriting present values
    const isRound = Boolean(parsed?.diameter) || /ROUND|DIAMETER/i.test(r.productName);
    const resolvedDiam =
      existingDiam ??
      parsed?.diameter ??
      (isRound && existingW ? existingW : null);

    let resolvedW = existingW ?? (resolvedDiam ?? parsed?.width ?? null);
    let resolvedD = existingD ?? (resolvedDiam ?? parsed?.depth ?? null);
    let resolvedH = existingH ?? parsed?.height ?? null;

    if (!resolvedW && shipL && shipL > 8) {
      resolvedW = Math.max(6, Math.round(shipL - 4));
    }
    if (!resolvedD && shipW && shipW > 8) {
      resolvedD = Math.max(6, Math.round(shipW - 4));
    }
    if (!resolvedH) {
      if (/PILLOW/i.test(r.productName)) {
        resolvedH = 4;
      } else if (shipH && shipH > 8) {
        resolvedH = Math.max(6, Math.round(shipH - 4));
      } else if (shipH) {
        resolvedH = shipH;
      }
    }

    const resolvedNetWt =
      fgcWt ?? (shipWt && shipWt > 10 ? Math.max(5, Math.round(shipWt * 0.88)) : null);

    const fgcPatch: Record<string, unknown> = {};
    const setFgc = (col: string, lockKey: string, val: unknown, current: unknown) => {
      if (val == null || locks.has(lockKey)) return;
      if (current != null && current !== "") return;
      fgcPatch[col] = val;
    };

    if (resolvedW) {
      setFgc("overall_width_in", "overall_width_in", fmtNum2(resolvedW), r.ow);
      setFgc("length", "length", formatFgcTextDim(resolvedW), r.fgcLength?.trim() || null);
    }
    if (resolvedD) {
      setFgc("overall_depth_in", "overall_depth_in", fmtNum2(resolvedD), r.od);
      setFgc("depth", "depth", formatFgcTextDim(resolvedD), r.fgcDepth?.trim() || null);
    }
    if (resolvedH) {
      setFgc("overall_height_in", "overall_height_in", fmtNum2(resolvedH), r.oh);
      setFgc("height", "height", formatFgcTextDim(resolvedH), r.fgcHeight?.trim() || null);
    }
    if (resolvedDiam) {
      setFgc("diameter_in", "diameter_in", fmtNum2(resolvedDiam), r.diam);
      setFgc("radius_in", "radius_in", fmtNum2(resolvedDiam / 2), r.rad);
    }
    if (heights.seatHeightIn) {
      setFgc("seat_height_in", "seat_height_in", fmtNum2(heights.seatHeightIn), r.sh);
      setFgc("sit_height", "sit_height", formatFgcTextDim(heights.seatHeightIn), r.fgcSitHeight?.trim() || null);
    }
    if (heights.backHeightIn) {
      setFgc("back_height_in", "back_height_in", fmtNum2(heights.backHeightIn), r.bh);
    }
    if (heights.armHeightIn) {
      setFgc("arm_height_in", "arm_height_in", fmtNum2(heights.armHeightIn), r.ah);
      setFgc("arm_height", "arm_height", formatFgcTextDim(heights.armHeightIn), r.fgcArmHeight?.trim() || null);
    }
    if (resolvedNetWt && !r.fgcWeight?.trim()) {
      setFgc("weight", "weight", `${Math.round(resolvedNetWt)} lbs`, r.fgcWeight?.trim() || null);
    }

    const shipPatch: Record<string, unknown> = {};
    if (resolvedW || resolvedD || resolvedH || resolvedDiam) {
      const derived = deriveFreightFromBuildDims({
        overallWidthIn: resolvedW,
        overallDepthIn: resolvedD,
        overallHeightIn: resolvedH,
        diameterIn: resolvedDiam,
        netWeightLbs: resolvedNetWt,
      });
      if (!shipL && derived.lengthIn > 0) shipPatch.length_in = fmtNum2(derived.lengthIn);
      if (!shipW && derived.widthIn > 0) shipPatch.width_in = fmtNum2(derived.widthIn);
      if (!shipH && derived.heightIn > 0) shipPatch.height_in = fmtNum2(derived.heightIn);
      if (!shipWt && derived.weightLb > 0 && resolvedNetWt) {
        shipPatch.weight_lb = fmtNum2(derived.weightLb);
      }
    }

    const fgcKeys = Object.keys(fgcPatch);
    const shipKeys = Object.keys(shipPatch);
    if (fgcKeys.length === 0 && shipKeys.length === 0) continue;

    dimUpdates.push({ sku: r.globalSku, fgcFields: fgcKeys, shipFields: shipKeys });

    if (APPLY) {
      if (fgcKeys.length > 0) {
        await db
          .update(finished_goods_catalog)
          .set({ ...fgcPatch, updated_at: new Date() })
          .where(eq(finished_goods_catalog.global_sku, r.globalSku));
      }
      if (shipKeys.length > 0) {
        if (r.shipSku) {
          await db
            .update(catalog_ship_profiles)
            .set({ ...shipPatch, updated_at: new Date() })
            .where(eq(catalog_ship_profiles.global_sku, r.globalSku));
        } else {
          await db.insert(catalog_ship_profiles).values({
            global_sku: r.globalSku,
            length_in: (shipPatch.length_in as string | undefined) ?? null,
            width_in: (shipPatch.width_in as string | undefined) ?? null,
            height_in: (shipPatch.height_in as string | undefined) ?? null,
            weight_lb: (shipPatch.weight_lb as string | undefined) ?? null,
          });
        }
      }
    }
  }

  console.log(`\n[Phase B] Build/Crate dim backfills: ${dimUpdates.length} SKUs`);
  for (const d of dimUpdates) {
    console.log(
      `  ${d.sku.padEnd(32)} | fgc:[${d.fgcFields.join(",")}] | ship:[${d.shipFields.join(",")}]`,
    );
  }

  // ── 3. Reconcile finish_intake labels, SKUs & media URLs ─────────
  const intakeRows = await db.select().from(finish_intake);
  const assetRows = await db.select().from(ecommerce_finish_assets);
  const assetsBySku = new Map(assetRows.map((a) => [a.sku.toUpperCase(), a]));

  const intakeUpdates: Array<{
    sourceKey: string;
    beforeSku: string | null;
    afterSku: string;
    beforeName: string | null;
    afterName: string;
    mediaSynced: boolean;
  }> = [];

  for (const row of intakeRows) {
    const spec = INTAKE_SOURCE_MAP[row.source_key];
    if (!spec) continue;

    const asset = assetsBySku.get(spec.canonicalSku);
    const patch: Record<string, unknown> = {};
    let mediaSynced = false;

    if (row.canonical_sku !== spec.canonicalSku) {
      patch.canonical_sku = spec.canonicalSku;
    }
    if (row.proposed_sku !== spec.canonicalSku) {
      patch.proposed_sku = spec.canonicalSku;
    }
    if (row.display_name !== spec.displayName) {
      patch.display_name = spec.displayName;
    }
    if (spec.syncMediaFromAssets && asset?.texture_2k_url && asset?.swatch_thumb_url) {
      if (
        row.texture_2048_url !== asset.texture_2k_url ||
        row.thumb_512_url !== asset.swatch_thumb_url ||
        (asset.texture_sha256 && row.texture_sha256 !== asset.texture_sha256)
      ) {
        patch.texture_2048_url = asset.texture_2k_url;
        patch.thumb_512_url = asset.swatch_thumb_url;
        if (asset.texture_sha256) {
          patch.texture_sha256 = asset.texture_sha256;
        }
        mediaSynced = true;
      }
    }

    if (Object.keys(patch).length === 0) continue;

    intakeUpdates.push({
      sourceKey: row.source_key,
      beforeSku: row.canonical_sku,
      afterSku: spec.canonicalSku,
      beforeName: row.display_name,
      afterName: spec.displayName,
      mediaSynced,
    });

    if (APPLY) {
      await db
        .update(finish_intake)
        .set({ ...patch, updated_at: new Date() })
        .where(eq(finish_intake.id, row.id));
    }
  }

  console.log(`\n[Phase C] finish_intake label/SKU/URL reconciliations: ${intakeUpdates.length}`);
  for (const u of intakeUpdates) {
    console.log(
      `  ${u.sourceKey.padEnd(28)} | ${String(u.beforeSku)} (${u.beforeName}) -> ${u.afterSku} (${u.afterName})${u.mediaSynced ? " [media+sha synced]" : ""}`,
    );
  }

  if (APPLY) {
    await writePortalAuditEntry({
      actor: { email: null, label: "System" },
      actionType: "product_edited",
      entityType: "product",
      entityId: "strike-g-remediation",
      entitySku: "STRIKE-G",
      summary: `Strike G remediation: ${titleUpdates.length} titles cleaned, ${dimUpdates.length} build/crate dim backfills, ${intakeUpdates.length} finish_intake rows synced`,
      afterState: {
        titlesCleaned: titleUpdates.length,
        dimsBackfilled: dimUpdates.length,
        intakeSynced: intakeUpdates.length,
      },
      undoable: false,
    });
  }

  // ── 4. Post-run invariant verification ───────────────────────────
  const postTitles = await db
    .select({
      globalSku: ecommerce_listings.global_sku,
      productName: ecommerce_listings.product_name,
      storefrontDisplayTitle: ecommerce_listings.storefront_display_title,
    })
    .from(ecommerce_listings)
    .innerJoin(sku_mappings, eq(ecommerce_listings.global_sku, sku_mappings.global_sku))
    .where(
      and(
        isNull(ecommerce_listings.archived_at),
        eq(sku_mappings.item_type, "finished_good"),
      ),
    );

  const remainingAllCaps = postTitles.filter((r) =>
    hasAllCapsFactoryWords(r.storefrontDisplayTitle || r.productName),
  );

  const postMia = await db
    .select({
      globalSku: ecommerce_listings.global_sku,
      attributes: sku_mappings.attributes,
      ow: finished_goods_catalog.overall_width_in,
      od: finished_goods_catalog.overall_depth_in,
      diam: finished_goods_catalog.diameter_in,
      len: finished_goods_catalog.length,
      dep: finished_goods_catalog.depth,
      hgt: finished_goods_catalog.height,
      wt: finished_goods_catalog.weight,
      shipL: catalog_ship_profiles.length_in,
      shipW: catalog_ship_profiles.width_in,
      shipH: catalog_ship_profiles.height_in,
      shipWt: catalog_ship_profiles.weight_lb,
    })
    .from(ecommerce_listings)
    .innerJoin(sku_mappings, eq(ecommerce_listings.global_sku, sku_mappings.global_sku))
    .leftJoin(
      finished_goods_catalog,
      eq(ecommerce_listings.global_sku, finished_goods_catalog.global_sku),
    )
    .leftJoin(
      catalog_ship_profiles,
      eq(ecommerce_listings.global_sku, catalog_ship_profiles.global_sku),
    )
    .where(
      and(
        isNull(ecommerce_listings.archived_at),
        eq(sku_mappings.item_type, "finished_good"),
      ),
    );

  const miaRows = postMia.filter((r) => {
    const attrs = (r.attributes as Record<string, unknown>) ?? {};
    return attrs.mia_phase1_approved === true || attrs.mia_phase1_approved === "true";
  });
  const miaMissing = miaRows.filter((r) => {
    const hasBuild =
      (num(r.ow) != null && num(r.od) != null) || num(r.diam) != null;
    const hasCrate =
      (num(r.shipL) ?? parseFgcTextDim(r.len)) != null &&
      (num(r.shipW) ?? parseFgcTextDim(r.dep)) != null &&
      (num(r.shipH) ?? parseFgcTextDim(r.hgt)) != null &&
      (num(r.shipWt) ?? parseFgcTextDim(r.wt?.replace(/\s*lbs?/i, ""))) != null;
    return !hasBuild || !hasCrate;
  });

  const postIntake = await db.select().from(finish_intake);
  const rosterBySku = new Map(ECOMMERCE_32_FINISHES.map((f) => [f.sku, f]));
  const mismatchedIntake = postIntake.filter((row) => {
    if (!row.canonical_sku) return true;
    const def = rosterBySku.get(row.canonical_sku);
    if (!def) return false; // non-32 photoshoot fabric
    return (row.display_name ?? "").trim() !== def.displayName;
  });

  console.log("\n=== POST-RUN INVARIANT CHECK ===");
  console.log(
    JSON.stringify(
      {
        mode: APPLY ? "APPLY" : "DRY-RUN",
        remainingMixedAllCapsTitles: remainingAllCaps.length,
        miaApprovedChecked: miaRows.length,
        miaApprovedMissingDims: miaMissing.length,
        finishIntakeTotal: postIntake.length,
        finishIntakeLabelMismatches: mismatchedIntake.length,
      },
      null,
      2,
    ),
  );

  if (APPLY && (remainingAllCaps.length > 0 || miaMissing.length > 0 || mismatchedIntake.length > 0)) {
    return 1;
  }
  return 0;
}

main()
  .then(async (code) => {
    await closeDb();
    process.exit(code);
  })
  .catch(async (err) => {
    console.error(err);
    await closeDb();
    process.exit(1);
  });

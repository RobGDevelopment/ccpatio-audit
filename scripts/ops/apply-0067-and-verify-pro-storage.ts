/**
 * Strike E (WS1) — Apply 0067 DB hardening, sync Add-Ons -> sku_mappings,
 * split all active shared-SKU listings into globally unique canonical SKUs,
 * seed archetype-smart assigned_addons, verify/repair 32/32 Supabase Pro
 * Storage HTTP 200 images with immutable cacheControl, and run live Woo probe.
 *
 * Default: --dry-run. Apply live writes with --apply.
 * Usage: npx dotenv -e .env.local -- tsx scripts/ops/apply-0067-and-verify-pro-storage.ts --apply
 */
import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import postgres from "postgres";
import sharp from "sharp";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { closeDb, getDb } from "../../src/server/db/client";
import {
  catalog_ship_profiles,
  ecommerce_finish_assets,
  ecommerce_listings,
  ecommerce_storefront_addons,
  finished_goods_catalog,
  mia_resolution_items,
  sku_aliases,
  sku_mappings,
  third_party_sources,
} from "../../src/server/db/schema";
import { ECOMMERCE_32_FINISHES } from "../../src/server/ecommerce/ecommerce-32-finish-roster";
import {
  computeDefaultAssignedAddons,
  type StorefrontAddonView,
} from "../../src/server/ecommerce/storefront-addons";
import { inferProductArchetype } from "../../src/server/ecommerce/build-dims";
import { testWooConnection } from "../../src/server/woocommerce/woo-catalog-sync";
import {
  getPublicObjectUrl,
  getSupabaseAdmin,
  PRODUCT_IMAGES_BUCKET,
} from "../../src/lib/supabase-storage";

const APPLY = process.argv.includes("--apply");
const STAGING_ROOT = "C:\\Workspace\\ccpatio-media-staging";

const CANONICAL_TO_SHORT_STAGING: Record<string, string> = {
  "FAB-CABANA-CLASSIC": "FAB-CAB-CLA",
  "FAB-CANVAS-BLACK": "FAB-CAN-BLA",
  "FAB-CANVAS-NAVY": "FAB-CAN-NAV",
  "FAB-CRUSH-ASH": "FAB-CRU-ASH",
  "FAB-DUMONT-STUCCO": "FAB-DUM-STU",
  "FAB-HERITAGE-PAPYRUS": "FAB-HER-PAP",
  "FAB-METAMORPHIC-CLOUD": "FAB-MET-CLO",
  "FAB-POSH-SAPPHIRE": "FAB-POS-SAP",
  "FAB-RITSY-NECTAR": "FAB-RIT-NEC",
  "FAB-RITSY-ROSEMARY": "FAB-RIT-ROS",
  "FAB-RUE-COASTAL": "FAB-RUE-COS",
  "FAB-SHELTER-LINEN": "FAB-SHE-LIN",
};

const RLS_TABLES = [
  "qbo_auth_tokens",
  "vendor_credentials",
  "quotes",
  "quote_line_items",
  "quote_revisions",
  "quote_overrides",
  "quarantined_orders",
  "order_intake",
  "pos_receipts",
  "ledger_triage",
  "incoming_webhooks",
  "dlq_events",
  "portal_audit_log",
  "mia_resolution_items",
  "finish_intake",
  "ecommerce_storefront_addons",
] as const;

type SplitTarget = {
  targetSku: string;
  katanaVariantId?: number | null;
  katanaMatchedSku?: string | null;
  katanaMatchedName?: string | null;
  aliases?: string[];
};

function resolveSplitTarget(row: {
  globalSku: string;
  wooSku: string | null;
  productName: string;
}): SplitTarget | null {
  const base = row.globalSku.trim().toUpperCase();
  const woo = (row.wooSku ?? "").trim().toUpperCase();
  const name = row.productName;

  if (base === "FIN-TJM-CHA") {
    if (/freelo/i.test(name) || woo === "FIN-TJM-CHA-FREELO") {
      return {
        targetSku: "FIN-TJM-CHA-FREELO",
        katanaVariantId: 42013561,
        katanaMatchedSku: "FIN-TJM-CHA",
        katanaMatchedName: "FREELO CHAIR SPLASH",
      };
    }
    if (/moon/i.test(name) || woo.includes("MOON")) {
      return {
        targetSku: "FIN-TJM-CHA-MOONCHAIR",
        katanaVariantId: 42013563,
        katanaMatchedSku: "FIN-TJM-CHA-MOONCHAIR",
        katanaMatchedName: "MOON CHAIR W/CUP HOLDERS",
        aliases: woo && woo !== "FIN-TJM-CHA-MOONCHAIR" ? [woo] : ["FIN-TJM-CHA-MOON"],
      };
    }
  }

  if (base === "FIN-KIN-MIS") {
    if (/heater/i.test(name) || woo === "FIN-KIN-MIS-HEATER") {
      return {
        targetSku: "FIN-KIN-MIS-HEATER",
        katanaVariantId: 42013556,
        katanaMatchedSku: "FIN-KIN-MIS",
        katanaMatchedName: "KINDLE LIVING HEATER (Allison)",
      };
    }
    if (/lamp/i.test(name) || woo.includes("LAMP")) {
      return {
        targetSku: "FIN-KIN-MIS-KINDLELIVING",
        katanaVariantId: 42013557,
        katanaMatchedSku: "FIN-KIN-MIS-KINDLELIVING",
        katanaMatchedName: "KINDLE LIVING LAMP (Allison)",
        aliases: woo && woo !== "FIN-KIN-MIS-KINDLELIVING" ? [woo] : ["FIN-KIN-MIS-LAMP"],
      };
    }
  }

  if (base === "FIN-TJM-MIS") {
    if (/4"?\s*riser/i.test(name) || woo.includes("4RISER")) {
      return {
        targetSku: "FIN-TJM-MIS-LAYLO-4R",
        katanaVariantId: 42013560,
        katanaMatchedSku: "FIN-TJM-MIS-LAYLOLOUNGER",
        katanaMatchedName: 'LAYLO LOUNGER W/4" RISERS',
        aliases: woo && woo !== "FIN-TJM-MIS-LAYLO-4R" ? [woo] : ["FIN-TJM-MIS-LAYLO-4RISER"],
      };
    }
    if (/no\s*riser/i.test(name) || woo.includes("NORISER")) {
      return {
        targetSku: "FIN-TJM-MIS-LAYLO-NR",
        katanaVariantId: 42013559,
        katanaMatchedSku: "FIN-TJM-MIS",
        katanaMatchedName: "LAYLO LOUNGER, NO RISERS",
        aliases: woo && woo !== "FIN-TJM-MIS-LAYLO-NR" ? [woo] : ["FIN-TJM-MIS-LAYLO-NORISER"],
      };
    }
    if (/shayz/i.test(name) || woo.includes("SHAYZ")) {
      return {
        targetSku: "FIN-TJM-MIS-SHAYZ5",
        katanaVariantId: 42013562,
        katanaMatchedSku: "FIN-TJM-MIS-TWOSHAYZ",
        katanaMatchedName: 'TWO SHAYZ LOUNGERS FOR 5" DEPTH',
        aliases: woo && woo !== "FIN-TJM-MIS-SHAYZ5" ? [woo] : ["FIN-TJM-MIS-SHAYZ-5"],
      };
    }
    if (/woosah/i.test(name) || woo.includes("WOOSAH")) {
      return {
        targetSku: "FIN-TJM-MIS-WOOSAH",
        katanaVariantId: 42013564,
        katanaMatchedSku: "FIN-TJM-MIS-TWOWOOSAH",
        katanaMatchedName: "TWO WOOSAH CHAIRS",
      };
    }
  }

  if (base === "FIN-WFT-FLY-BST-18X18") {
    if (/bar\s*height/i.test(name) || woo.endsWith("-BAR")) {
      return {
        targetSku: "FIN-WFT-FLY-BST-18X18-BAR",
        katanaVariantId: 42013533,
        katanaMatchedSku: "FIN-WFT-FLY-BST-18X18",
        katanaMatchedName: 'FLY LEG BARSTOOL (BAR HEIGHT) 18" x 18" x 30" SH',
      };
    }
    if (/counter\s*height/i.test(name) || woo.endsWith("-CNT")) {
      return {
        targetSku: "FIN-WFT-FLY-BST-18X18-CNT",
        katanaVariantId: 42013534,
        katanaMatchedSku: "FIN-WFT-FLY-BST-18X18-LEGBARSTOOL",
        katanaMatchedName: 'FLY LEG BARSTOOL (COUNTER HEIGHT) 18" x 18" x 24" SH',
      };
    }
  }

  // Remaining shared-SKU pairs where each row already has a distinct woo_sku
  if (woo && woo !== base) {
    if (woo === "FIN-WFT-FLY-BST-17X21-BAR") {
      return {
        targetSku: woo,
        katanaVariantId: 42013537,
        katanaMatchedSku: "FIN-WFT-FLY-BST-17X21",
        katanaMatchedName: 'HALF BACK BARSTOOL (BAR HEIGHT) 17" x 21" x 30" SH',
      };
    }
    if (woo === "FIN-WFT-FLY-BST-17X21-CNT") {
      return {
        targetSku: woo,
        katanaVariantId: 42013538,
        katanaMatchedSku: "FIN-WFT-FLY-BST-17X21-HALFBACK",
        katanaMatchedName: 'HALF BACK BARSTOOL (COUNTER HEIGHT) 17" x 21" x 24" SH',
      };
    }
    if (woo === "FIN-TAY-BST-19X23-BAR") {
      return {
        targetSku: woo,
        katanaVariantId: 42013539,
        katanaMatchedSku: "FIN-TAY-BST-19X23",
        katanaMatchedName: 'TAYLOR BARSTOOL (BAR HEIGHT) 19" x 23" x 30" SH',
      };
    }
    if (woo === "FIN-TAY-BST-19X23-CNT") {
      return {
        targetSku: woo,
        katanaVariantId: 42013540,
        katanaMatchedSku: "FIN-TAY-BST-19X23-BARSTOOLCOUNTE",
        katanaMatchedName: 'TAYLOR BARSTOOL (COUNTER HEIGHT) 19" x 23" x 24" SH',
      };
    }
    if (woo === "FIN-BRV-MIN-LOV-48X34-ARMLESS") {
      return {
        targetSku: woo,
        katanaVariantId: 42013472,
        katanaMatchedSku: "FIN-BRV-MIN-LOV-48X34-ARMLESSMINI",
        katanaMatchedName: 'BRAVADA ARMLESS MINI LOVESEAT 48" x 34" x 31" BH',
      };
    }
    return { targetSku: woo };
  }

  if (woo === base && !["FIN-TJM-CHA", "FIN-KIN-MIS", "FIN-TJM-MIS", "FIN-WFT-FLY-BST-18X18"].includes(base)) {
    return { targetSku: base };
  }

  return null;
}

async function probeImageGet(url: string | null): Promise<{
  ok: boolean;
  status: number;
  contentType: string;
  bytes: number;
  error?: string;
}> {
  if (!url) return { ok: false, status: 0, contentType: "", bytes: 0, error: "null URL" };
  try {
    const res = await fetch(url, { method: "GET", cache: "no-store", signal: AbortSignal.timeout(15_000) });
    const buf = await res.arrayBuffer();
    const ct = res.headers.get("content-type") ?? "";
    const ok = res.status === 200 && ct.toLowerCase().startsWith("image/") && buf.byteLength > 2000;
    return { ok, status: res.status, contentType: ct, bytes: buf.byteLength };
  } catch (err: unknown) {
    return {
      ok: false,
      status: 0,
      contentType: "",
      bytes: 0,
      error: err instanceof Error ? err.message : "fetch error",
    };
  }
}

function findLocalStagingTexture(sku: string): { texPath: string; thumbPath: string | null } | null {
  const candidates = [sku, CANONICAL_TO_SHORT_STAGING[sku]].filter((v): v is string => Boolean(v));
  for (const name of candidates) {
    const texPath = path.join(STAGING_ROOT, "processed", "textures", `${name}.jpg`);
    if (fs.existsSync(texPath)) {
      const thumbPath = path.join(STAGING_ROOT, "processed", "thumbs", `${name}.jpg`);
      return { texPath, thumbPath: fs.existsSync(thumbPath) ? thumbPath : null };
    }
  }
  return null;
}

async function repairFinishFromStaging(sku: string): Promise<{
  textureUrl: string;
  thumbUrl: string;
  sha256: string;
} | null> {
  const found = findLocalStagingTexture(sku);
  if (!found) return null;

  const rawTex = fs.readFileSync(found.texPath);
  const meta = await sharp(rawTex).metadata();
  const texBuf =
    meta.width === 2048 && meta.height === 2048
      ? rawTex
      : await sharp(rawTex).resize(2048, 2048, { kernel: "lanczos3", fit: "fill" }).jpeg({ quality: 92 }).toBuffer();

  const rawThumb = found.thumbPath ? fs.readFileSync(found.thumbPath) : texBuf;
  const thumbMeta = await sharp(rawThumb).metadata();
  const thumbBuf =
    thumbMeta.width === 512 && thumbMeta.height === 512
      ? rawThumb
      : await sharp(rawThumb).resize(512, 512, { kernel: "lanczos3", fit: "fill" }).jpeg({ quality: 90 }).toBuffer();

  const sha256 = crypto.createHash("sha256").update(texBuf).digest("hex");
  const sha8 = sha256.slice(0, 8);
  const supabase = getSupabaseAdmin();
  const texObjectPath = `finishes/${sku}/texture-2048.jpg`;
  const thumbObjectPath = `finishes/${sku}/swatch-512.jpg`;

  const upTex = await supabase.storage.from(PRODUCT_IMAGES_BUCKET).upload(texObjectPath, texBuf, {
    contentType: "image/jpeg",
    upsert: true,
    cacheControl: "31536000",
  });
  if (upTex.error) throw new Error(`Storage upload ${texObjectPath}: ${upTex.error.message}`);

  const upThumb = await supabase.storage.from(PRODUCT_IMAGES_BUCKET).upload(thumbObjectPath, thumbBuf, {
    contentType: "image/jpeg",
    upsert: true,
    cacheControl: "31536000",
  });
  if (upThumb.error) throw new Error(`Storage upload ${thumbObjectPath}: ${upThumb.error.message}`);

  return {
    textureUrl: `${getPublicObjectUrl(PRODUCT_IMAGES_BUCKET, texObjectPath)}?v=${sha8}`,
    thumbUrl: `${getPublicObjectUrl(PRODUCT_IMAGES_BUCKET, thumbObjectPath)}?v=${sha8}`,
    sha256,
  };
}

async function main(): Promise<void> {
  const pgUrl = process.env.POSTGRES_URL;
  if (!pgUrl) throw new Error("POSTGRES_URL is not set");
  const sqlClient = postgres(pgUrl, { prepare: false, max: 1 });
  const db = getDb();

  try {
    console.log(`=== Apply 0067 & Pro Storage Verification (${APPLY ? "APPLY" : "DRY-RUN"}) ===`);

    // 1. Apply 0067 SQL
    const sqlPath = path.resolve(
      process.cwd(),
      "src/server/db/migrations/0067_db_rls_snapshot_dedupe_and_addon_int4.sql",
    );
    const migrationSql = fs.readFileSync(sqlPath, "utf8");
    if (APPLY) {
      await sqlClient.unsafe(migrationSql);
      console.log("OK applied 0067_db_rls_snapshot_dedupe_and_addon_int4.sql");
    } else {
      console.log("[dry-run] Would execute 0067_db_rls_snapshot_dedupe_and_addon_int4.sql");
    }

    // 2. Sync all ecommerce_storefront_addons -> sku_mappings
    const addonRows = await db
      .select()
      .from(ecommerce_storefront_addons)
      .orderBy(ecommerce_storefront_addons.sort_order);

    for (const addon of addonRows) {
      const upper = addon.addon_sku.trim().toUpperCase();
      const itemType = upper === "ADD-QDR-COR" ? "service" : "finished_good";
      const productOrigin = upper.startsWith("FIN-")
        ? "manufactured"
        : upper.startsWith("3P-")
          ? "third_party"
          : null;
      if (APPLY) {
        await db
          .insert(sku_mappings)
          .values({
            global_sku: upper,
            product_origin: productOrigin,
            category: "storefront_addon",
            item_type: itemType,
            original_name: addon.display_name,
            source_file: "storefront_addons_0067",
            is_active: addon.is_active,
            sync_to_woo: false,
            katana_variant_id: addon.katana_variant_id ?? null,
            katana_matched_sku: addon.katana_matched_sku ?? null,
            katana_matched_name: addon.katana_matched_name ?? null,
            attributes: { web_sellable: true, storefront_addon: true },
            updated_at: new Date(),
            updated_by: "system@ccpatio.com",
          })
          .onConflictDoUpdate({
            target: sku_mappings.global_sku,
            set: {
              is_active: addon.is_active,
              item_type: itemType,
              original_name: addon.display_name,
              katana_variant_id: addon.katana_variant_id ?? sql`${sku_mappings.katana_variant_id}`,
              katana_matched_sku: addon.katana_matched_sku ?? sql`${sku_mappings.katana_matched_sku}`,
              katana_matched_name: addon.katana_matched_name ?? sql`${sku_mappings.katana_matched_name}`,
              attributes: sql`COALESCE(${sku_mappings.attributes}, '{}'::jsonb) || '{"web_sellable": true, "storefront_addon": true}'::jsonb`,
              updated_at: new Date(),
            },
          });
      }
      console.log(
        `Addon sku_mappings sync: ${upper} (item_type=${itemType}, variant=${addon.katana_variant_id ?? "null"})`,
      );
    }

    // 3. Split shared base SKUs on active ecommerce_listings
    const activeListings = await db
      .select()
      .from(ecommerce_listings)
      .where(isNull(ecommerce_listings.archived_at));

    const byGlobal = new Map<string, typeof activeListings>();
    for (const row of activeListings) {
      const k = row.global_sku.trim().toUpperCase();
      const arr = byGlobal.get(k) ?? [];
      arr.push(row);
      byGlobal.set(k, arr);
    }

    const splitGroups = [...byGlobal.entries()].filter(([, rows]) => rows.length > 1);
    console.log(`Active shared global_sku groups found: ${splitGroups.length}`);

    const splitReport: Array<{
      id: string;
      oldGlobalSku: string;
      oldWooSku: string | null;
      newSku: string;
      productName: string;
      msrp: string | null;
    }> = [];

    for (const [baseSku, rows] of splitGroups) {
      const [baseSm] = await db
        .select()
        .from(sku_mappings)
        .where(eq(sku_mappings.global_sku, baseSku))
        .limit(1);
      const [baseFgc] = await db
        .select()
        .from(finished_goods_catalog)
        .where(eq(finished_goods_catalog.global_sku, baseSku))
        .limit(1);
      const [baseShip] = await db
        .select()
        .from(catalog_ship_profiles)
        .where(eq(catalog_ship_profiles.global_sku, baseSku))
        .limit(1);
      const [base3p] = await db
        .select()
        .from(third_party_sources)
        .where(eq(third_party_sources.global_sku, baseSku))
        .limit(1);

      for (const row of rows) {
        const target = resolveSplitTarget({
          globalSku: row.global_sku,
          wooSku: row.woo_sku,
          productName: row.product_name,
        });
        if (!target) {
          console.warn(`  [warn] No split target for ${row.id} (${row.global_sku} / ${row.product_name})`);
          continue;
        }
        const targetSku = target.targetSku.trim().toUpperCase();
        splitReport.push({
          id: row.id,
          oldGlobalSku: row.global_sku,
          oldWooSku: row.woo_sku,
          newSku: targetSku,
          productName: row.product_name,
          msrp: row.aluminum_msrp,
        });

        if (!APPLY) continue;

        const productOrigin = targetSku.startsWith("FIN-")
          ? "manufactured"
          : targetSku.startsWith("3P-")
            ? "third_party"
            : baseSm?.product_origin ?? null;

        // Upsert sku_mappings for targetSku
        const [existingTargetSm] = await db
          .select()
          .from(sku_mappings)
          .where(eq(sku_mappings.global_sku, targetSku))
          .limit(1);

        if (!existingTargetSm) {
          await db.insert(sku_mappings).values({
            global_sku: targetSku,
            product_origin: productOrigin,
            category: baseSm?.category ?? "finished_good",
            item_type: baseSm?.item_type ?? "finished_good",
            original_name: row.product_name,
            source_file: baseSm?.source_file ?? "split_shared_sku_0067",
            is_active: true,
            sync_to_woo: baseSm?.sync_to_woo ?? true,
            sync_to_clover: baseSm?.sync_to_clover ?? false,
            uom_purchase: baseSm?.uom_purchase ?? null,
            uom_consume: baseSm?.uom_consume ?? null,
            base_cost: baseSm?.base_cost ?? null,
            katana_variant_id: target.katanaVariantId ?? baseSm?.katana_variant_id ?? null,
            katana_matched_sku: target.katanaMatchedSku ?? baseSm?.katana_matched_sku ?? null,
            katana_matched_name: target.katanaMatchedName ?? baseSm?.katana_matched_name ?? null,
            katana_match_locked: Boolean(target.katanaVariantId || baseSm?.katana_match_locked),
            katana_matched_at: target.katanaVariantId ? new Date() : baseSm?.katana_matched_at ?? null,
            katana_matched_by: target.katanaVariantId ? "system@ccpatio.com" : baseSm?.katana_matched_by ?? null,
            attributes: baseSm?.attributes ?? { mia_phase1_approved: true },
            updated_at: new Date(),
            updated_by: "system@ccpatio.com",
          });
        } else if (target.katanaVariantId && !existingTargetSm.katana_match_locked) {
          await db
            .update(sku_mappings)
            .set({
              katana_variant_id: existingTargetSm.katana_variant_id ?? target.katanaVariantId,
              katana_matched_sku: existingTargetSm.katana_matched_sku ?? target.katanaMatchedSku ?? null,
              katana_matched_name: existingTargetSm.katana_matched_name ?? target.katanaMatchedName ?? null,
              updated_at: new Date(),
            })
            .where(eq(sku_mappings.global_sku, targetSku));
        }

        // Clone finished_goods_catalog if absent
        if (baseFgc) {
          const { global_sku: _g, updated_at: _u, ...restFgc } = baseFgc;
          await db
            .insert(finished_goods_catalog)
            .values({
              ...restFgc,
              global_sku: targetSku,
              msrp: row.aluminum_msrp ?? baseFgc.msrp,
              updated_at: new Date(),
            })
            .onConflictDoNothing();
        } else {
          await db
            .insert(finished_goods_catalog)
            .values({
              global_sku: targetSku,
              msrp: row.aluminum_msrp ?? "0.00",
              is_web_visible: true,
              updated_at: new Date(),
            })
            .onConflictDoNothing();
        }

        // Clone catalog_ship_profiles if absent
        if (baseShip) {
          const { global_sku: _g, updated_at: _u, ...restShip } = baseShip;
          await db
            .insert(catalog_ship_profiles)
            .values({
              ...restShip,
              global_sku: targetSku,
              updated_at: new Date(),
            })
            .onConflictDoNothing();
        }

        // Clone third_party_sources if base had one
        if (base3p) {
          const { global_sku: _g, updated_at: _u, ...rest3p } = base3p;
          await db
            .insert(third_party_sources)
            .values({
              ...rest3p,
              global_sku: targetSku,
              updated_at: new Date(),
            })
            .onConflictDoNothing();
        }

        // Update ecommerce_listings to unique canonical global_sku & woo_sku
        await db
          .update(ecommerce_listings)
          .set({
            global_sku: targetSku,
            woo_sku: targetSku,
            canonical_sku_shared: false,
            updated_at: new Date(),
          })
          .where(eq(ecommerce_listings.id, row.id));

        for (const alias of target.aliases ?? []) {
          const a = alias.trim().toUpperCase();
          if (a && a !== targetSku) {
            await db
              .insert(sku_aliases)
              .values({
                alias_sku: a,
                canonical_sku: targetSku,
                reason: "split_shared_sku_0067",
              })
              .onConflictDoNothing();
          }
        }
      }
    }
    console.log(`Split listings processed: ${splitReport.length}`);

    // Update open mia_resolution_items so Option A & Option B carry their distinct split SKUs
    const openMia = await db
      .select()
      .from(mia_resolution_items)
      .where(eq(mia_resolution_items.status, "open"));

    for (const item of openMia) {
      const a = item.sku_a?.trim().toUpperCase() ?? "";
      const b = item.sku_b?.trim().toUpperCase() ?? "";
      if (!a || a !== b) continue;
      const matches = splitReport.filter((s) => s.oldGlobalSku.toUpperCase() === a);
      if (matches.length < 2) continue;

      const priceA = Number((item.option_a as Record<string, unknown> | null)?.aluminum_msrp ?? NaN);
      const priceB = Number((item.option_b as Record<string, unknown> | null)?.aluminum_msrp ?? NaN);
      const pickForPrice = (targetPrice: number, fallbackIdx: number) =>
        matches.find((m) => m.msrp != null && Math.abs(Number(m.msrp) - targetPrice) < 0.05) ??
        matches[fallbackIdx]!;

      const matchA = pickForPrice(priceA, 0);
      const matchB = pickForPrice(priceB, 1);
      if (matchA.newSku === matchB.newSku) continue;

      const nextOptA = { ...(item.option_a ?? {}), sku: matchA.newSku };
      const nextOptB = { ...(item.option_b ?? {}), sku: matchB.newSku };
      console.log(`Mia conflict ${item.id}: ${a} -> A=${matchA.newSku}, B=${matchB.newSku}`);
      if (APPLY) {
        await db
          .update(mia_resolution_items)
          .set({
            sku_a: matchA.newSku,
            sku_b: matchB.newSku,
            option_a: nextOptA,
            option_b: nextOptB,
            updated_at: new Date(),
          })
          .where(eq(mia_resolution_items.id, item.id));
      }
    }

    // 4. Seed smart initial assigned_addons on active listings where assigned_addons is empty
    const catalogAddons: StorefrontAddonView[] = addonRows.map((a) => ({
      addonSku: a.addon_sku,
      displayName: a.display_name,
      description: a.description,
      priceDelta: Number(a.price_delta ?? 0),
      applicableArchetypes: Array.isArray(a.applicable_archetypes) ? a.applicable_archetypes : [],
      katanaVariantId: a.katana_variant_id != null ? Number(a.katana_variant_id) : null,
      katanaMatchedSku: a.katana_matched_sku ?? null,
      katanaMatchedName: a.katana_matched_name ?? null,
      imageUrl: a.image_url ?? null,
      isActive: a.is_active,
      sortOrder: a.sort_order,
      updatedAt: a.updated_at.toISOString(),
    }));

    const listingsForAddons = await db
      .select({
        id: ecommerce_listings.id,
        globalSku: ecommerce_listings.global_sku,
        productName: ecommerce_listings.product_name,
        collectionLabel: ecommerce_listings.collection_label,
        productArchetype: ecommerce_listings.product_archetype,
        assignedAddons: ecommerce_listings.assigned_addons,
      })
      .from(ecommerce_listings)
      .where(isNull(ecommerce_listings.archived_at));

    let seededAddonListings = 0;
    for (const l of listingsForAddons) {
      const existing = Array.isArray(l.assignedAddons) ? l.assignedAddons : [];
      if (existing.length > 0) continue;
      const arch =
        l.productArchetype ||
        inferProductArchetype({
          productName: l.productName,
          globalSku: l.globalSku,
          collectionLabel: l.collectionLabel,
        });
      const defaults = computeDefaultAssignedAddons(
        { archetype: arch, globalSku: l.globalSku, productName: l.productName },
        catalogAddons,
      );
      if (defaults.length === 0) continue;
      seededAddonListings += 1;
      if (APPLY) {
        await db
          .update(ecommerce_listings)
          .set({ assigned_addons: defaults, updated_at: new Date() })
          .where(eq(ecommerce_listings.id, l.id));
      }
    }
    console.log(`Listings seeded with archetype-default assigned_addons: ${seededAddonListings}`);

    // 5. Live Supabase Pro HTTP 200 verification & repair across all 32 canonical finishes
    const skus32 = ECOMMERCE_32_FINISHES.map((f) => f.sku);
    const finishRows = await db
      .select()
      .from(ecommerce_finish_assets)
      .where(inArray(ecommerce_finish_assets.sku, skus32));
    const finishBySku = new Map(finishRows.map((r) => [r.sku, r]));

    let tex200 = 0;
    let thumb200 = 0;
    let repaired = 0;
    const failedUrls: Array<{ sku: string; kind: string; status: number; error?: string }> = [];

    for (const def of ECOMMERCE_32_FINISHES) {
      const row = finishBySku.get(def.sku);
      let texUrl = row?.texture_2k_url ?? null;
      let thumbUrl = row?.swatch_thumb_url ?? null;
      let texProbe = await probeImageGet(texUrl);
      let thumbProbe = await probeImageGet(thumbUrl);

      if ((!texProbe.ok || !thumbProbe.ok) && APPLY) {
        const fixed = await repairFinishFromStaging(def.sku);
        if (fixed) {
          texUrl = fixed.textureUrl;
          thumbUrl = fixed.thumbUrl;
          await db
            .update(ecommerce_finish_assets)
            .set({
              texture_2k_url: texUrl,
              swatch_thumb_url: thumbUrl,
              texture_sha256: fixed.sha256,
              texture_width_px: 2048,
              texture_height_px: 2048,
              quality_status: "photoshoot_verified",
              source_type: "studio_photo",
              updated_at: new Date(),
            })
            .where(eq(ecommerce_finish_assets.sku, def.sku));
          repaired += 1;
          texProbe = await probeImageGet(texUrl);
          thumbProbe = await probeImageGet(thumbUrl);
        }
      }

      if (texProbe.ok) tex200 += 1;
      else failedUrls.push({ sku: def.sku, kind: "texture_2k_url", status: texProbe.status, error: texProbe.error });

      if (thumbProbe.ok) thumb200 += 1;
      else failedUrls.push({ sku: def.sku, kind: "swatch_thumb_url", status: thumbProbe.status, error: thumbProbe.error });
    }

    console.log(`Pro Storage GET Verification: texture_2k_url=${tex200}/32 HTTP 200, swatch_thumb_url=${thumb200}/32 HTTP 200 (repaired=${repaired})`);
    if (failedUrls.length > 0) {
      console.error("Failed Pro Storage URLs:", JSON.stringify(failedUrls, null, 2));
    }

    // 6. Post-apply DB invariant checks
    const [colCheck] = await sqlClient<{ data_type: string }[]>`
      SELECT data_type FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'ecommerce_storefront_addons' AND column_name = 'katana_variant_id'
    `;
    const rlsCheck = await sqlClient<{ relname: string; relrowsecurity: boolean }[]>`
      SELECT relname, relrowsecurity FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND relname = ANY(${RLS_TABLES as unknown as string[]})
      ORDER BY relname
    `;
    const idxCheck = await sqlClient<{ indexname: string }[]>`
      SELECT indexname FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'katana_showroom_snapshot'
        AND indexname = 'katana_showroom_snapshot_variant_loc_uidx'
    `;
    const [dupeCheck] = await sqlClient<{ dupes: number }[]>`
      SELECT count(*)::int AS dupes FROM (
        SELECT 1 FROM katana_showroom_snapshot
        GROUP BY variant_id, COALESCE(location_id, -1)
        HAVING count(*) > 1
      ) t
    `;
    const addonSkuMapCheck = await sqlClient<{ global_sku: string }[]>`
      SELECT global_sku FROM sku_mappings
      WHERE global_sku IN (SELECT addon_sku FROM ecommerce_storefront_addons)
    `;
    const [globalCollisionCheck] = await sqlClient<{ collisions: number }[]>`
      SELECT count(*)::int AS collisions FROM (
        SELECT global_sku FROM ecommerce_listings WHERE archived_at IS NULL GROUP BY global_sku HAVING count(*) > 1
      ) t
    `;
    const [wooCollisionCheck] = await sqlClient<{ collisions: number }[]>`
      SELECT count(*)::int AS collisions FROM (
        SELECT woo_sku FROM ecommerce_listings WHERE archived_at IS NULL AND woo_sku IS NOT NULL GROUP BY woo_sku HAVING count(*) > 1
      ) t
    `;

    console.log("DB Invariants:", JSON.stringify({
      addon_katana_variant_id_type: colCheck?.data_type ?? null,
      rls_enabled_count: rlsCheck.filter((r) => r.relrowsecurity).length,
      rls_expected_count: RLS_TABLES.length,
      snapshot_unique_index_present: idxCheck.length > 0,
      snapshot_duplicate_pairs: dupeCheck?.dupes ?? -1,
      addons_in_sku_mappings: addonSkuMapCheck.length,
      addons_total: addonRows.length,
      active_global_sku_collisions: globalCollisionCheck?.collisions ?? -1,
      active_woo_sku_collisions: wooCollisionCheck?.collisions ?? -1,
    }, null, 2));

    // 7. Live WooCommerce probe
    const wooProbe = await testWooConnection();
    console.log("Live Woo Probe (ccpatiodev2.primeview.com):", JSON.stringify(wooProbe, null, 2));
  } catch (err) {
    console.error("FATAL in apply-0067-and-verify-pro-storage:", err);
    process.exitCode = 1;
  } finally {
    await closeDb();
    await sqlClient.end({ timeout: 2 });
    process.exit(process.exitCode ?? 0);
  }
}

void main();

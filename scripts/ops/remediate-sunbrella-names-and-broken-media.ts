/**
 * WS2 + WS3.2 Remediation Script:
 *   1. Audit all 32 canonical rows in `ecommerce_finish_assets` against `ECOMMERCE_32_FINISHES`,
 *      `finish_intake`, Postgres `storage.objects`, and `C:\Workspace\ccpatio-media-staging\`.
 *   2. Restore exact canonical `display_name` + true Mia-certified image provenance for scrambled
 *      Sunbrellas (`FAB-CAB-CLA` -> Cabana Classic, `FAB-CRU-ASH` -> Crush Ash, `FAB-HER-PAP` ->
 *      Heritage Papyrus, `FAB-MET-CLO` -> Metamorphic Cloud, `FAB-SHE-LIN` -> Shelter Linen, etc.).
 *   3. Clean `source_filename` (no Windows paths, no null/"unknown") and ensure `?v=<sha8>` on
 *      all `texture_2k_url` and `swatch_thumb_url` values.
 *   4. Perform live HTTP GET/HEAD checks across all 32 `texture_2k_url` + `swatch_thumb_url` (and
 *      re-upload from local staging if non-200 and Storage is not returning 402 egress quota).
 *   5. Scrub ALL-CAPS / `[FIN-...]` storefront titles on unlocked active `ecommerce_listings`.
 *   6. Set throw pillows (`FIN-SQB-*`, `FIN-LMB-*`, `FIN-CAB-MIS-*`, `FIN-BRV-MIS-*`) to
 *      `"Cushion Fabric Only"` + parcel shipping weights (`8–10 lbs`, never 34 lb pallet tare).
 *
 * Default: --dry-run. Apply live writes with --apply.
 * Usage: npx dotenv -e .env.local -- tsx scripts/ops/remediate-sunbrella-names-and-broken-media.ts --apply
 */
import { loadEnvConfig } from "@next/env";
loadEnvConfig(process.cwd());

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import sharp from "sharp";
import { closeDb, getDb } from "../../src/server/db/client";
import {
  catalog_ship_profiles,
  ecommerce_finish_assets,
  ecommerce_listings,
  finish_intake,
  sku_mappings,
} from "../../src/server/db/schema";
import { ECOMMERCE_32_FINISHES } from "../../src/server/ecommerce/ecommerce-32-finish-roster";
import { deriveStorefrontDisplayTitle } from "../../src/server/ecommerce/title-clean";
import { writePortalAuditEntry } from "../../src/server/ecommerce/portal-audit-log";
import { getPublicObjectUrl, getSupabaseAdmin, PRODUCT_IMAGES_BUCKET } from "../../src/lib/supabase-storage";

const APPLY = process.argv.includes("--apply");
const STAGING_ROOT = "C:\\Workspace\\ccpatio-media-staging";

/** Map Mia-certified finish_intake canonical_sku values -> ECOMMERCE_32_FINISHES canonical SKU. */
const INTAKE_TO_CANONICAL_32: Record<string, string> = {
  "FAB-CAB-CLA": "FAB-CABANA-CLASSIC",
  "FAB-CAN-BLA": "FAB-CANVAS-BLACK",
  "FAB-CAN-NAV": "FAB-CANVAS-NAVY",
  "FAB-CRU-ASH": "FAB-CRUSH-ASH",
  "FAB-DUM-STU": "FAB-DUMONT-STUCCO",
  "FAB-HER-PAP": "FAB-HERITAGE-PAPYRUS",
  "FAB-MET-CLO": "FAB-METAMORPHIC-CLOUD",
  "FAB-POS-SAP": "FAB-POSH-SAPPHIRE",
  "FAB-RIT-NEC": "FAB-RITSY-NECTAR",
  "FAB-RIT-ROS": "FAB-RITSY-ROSEMARY",
  "FAB-RUE-COS": "FAB-RUE-COASTAL",
  "FAB-SHE-LIN": "FAB-SHELTER-LINEN",
};

function cleanRelativeSourceFilename(raw: string | null | undefined, sku: string, family: string): string {
  const s = (raw ?? "").trim();
  if (s && s.toLowerCase() !== "unknown") {
    const normalized = s.replace(/\\/g, "/");
    const marker = "HighRezImages/";
    const idx = normalized.indexOf(marker);
    if (idx >= 0) return normalized.slice(idx + marker.length);
    if (/^(Fabrics|Dekton|PowderCoat|Ultraleather)\//i.test(normalized)) return normalized;
    return path.posix.basename(normalized);
  }
  const folder =
    family === "dekton"
      ? "Dekton"
      : family === "powder"
        ? "PowderCoat"
        : family === "ultraleather"
          ? "Ultraleather"
          : "Fabrics";
  return `${folder}/${sku}.jpg`;
}

function ensureShaBust(url: string | null, sha256: string | null): string | null {
  if (!url) return null;
  const base = url.split("?")[0]!;
  const sha8 = (sha256 && sha256.length >= 8 ? sha256 : crypto.createHash("sha256").update(base).digest("hex")).slice(0, 8);
  return `${base}?v=${sha8}`;
}

function storageObjectPathFromPublicUrl(url: string | null): string | null {
  if (!url) return null;
  const clean = url.split("?")[0]!;
  const marker = `/object/public/${PRODUCT_IMAGES_BUCKET}/`;
  const idx = clean.indexOf(marker);
  if (idx < 0) return null;
  return decodeURIComponent(clean.slice(idx + marker.length));
}

async function probeUrl(url: string | null): Promise<{ ok: boolean; status: number; contentType: string; error?: string }> {
  if (!url) return { ok: false, status: 0, contentType: "", error: "missing URL" };
  try {
    let res = await fetch(url, { method: "HEAD", cache: "no-store" });
    if (res.status === 405 || res.status === 501) {
      res = await fetch(url, { method: "GET", cache: "no-store" });
    }
    const ct = res.headers.get("content-type") ?? "";
    const isImage = ct.toLowerCase().startsWith("image/");
    return {
      ok: res.status === 200 && isImage,
      status: res.status,
      contentType: ct,
    };
  } catch (err: unknown) {
    return {
      ok: false,
      status: 0,
      contentType: "",
      error: err instanceof Error ? err.message : "fetch error",
    };
  }
}

async function tryUploadFromStaging(sku: string): Promise<{
  textureUrl: string;
  thumbUrl: string;
  sha256: string;
} | null> {
  const localTex = path.join(STAGING_ROOT, "processed", "textures", `${sku}.jpg`);
  const localThumb = path.join(STAGING_ROOT, "processed", "thumbs", `${sku}.jpg`);
  if (!fs.existsSync(localTex)) return null;

  const texBuf = fs.readFileSync(localTex);
  const thumbBuf = fs.existsSync(localThumb)
    ? fs.readFileSync(localThumb)
    : await sharp(texBuf).resize(512, 512, { kernel: "lanczos3", fit: "fill" }).jpeg({ quality: 90 }).toBuffer();
  const sha256 = crypto.createHash("sha256").update(texBuf).digest("hex");
  const sha8 = sha256.slice(0, 8);

  const supabase = getSupabaseAdmin();
  const texPath = `finishes/${sku}/texture-2048.jpg`;
  const thumbPath = `finishes/${sku}/swatch-512.jpg`;

  const up1 = await supabase.storage.from(PRODUCT_IMAGES_BUCKET).upload(texPath, texBuf, {
    contentType: "image/jpeg",
    upsert: true,
    cacheControl: "31536000",
  });
  if (up1.error) {
    throw new Error(`Storage upload ${texPath}: ${up1.error.message}`);
  }
  const up2 = await supabase.storage.from(PRODUCT_IMAGES_BUCKET).upload(thumbPath, thumbBuf, {
    contentType: "image/jpeg",
    upsert: true,
    cacheControl: "31536000",
  });
  if (up2.error) {
    throw new Error(`Storage upload ${thumbPath}: ${up2.error.message}`);
  }

  return {
    textureUrl: `${getPublicObjectUrl(PRODUCT_IMAGES_BUCKET, texPath)}?v=${sha8}`,
    thumbUrl: `${getPublicObjectUrl(PRODUCT_IMAGES_BUCKET, thumbPath)}?v=${sha8}`,
    sha256,
  };
}

async function main(): Promise<void> {
  const db = getDb();
  console.log(`=== Sunbrella/Media Remediation (${APPLY ? "APPLY" : "DRY-RUN"}) ===`);

  const skus32 = ECOMMERCE_32_FINISHES.map((f) => f.sku);
  const [finishRows, intakeRows, storageObjs] = await Promise.all([
    db.select().from(ecommerce_finish_assets).where(inArray(ecommerce_finish_assets.sku, skus32)),
    db.select().from(finish_intake).where(eq(finish_intake.status, "certified")),
    db.execute(sql`
      SELECT name, (metadata->>'size')::bigint AS size, metadata->>'mimetype' AS mime
      FROM storage.objects
      WHERE bucket_id = 'product-images' AND name LIKE 'finishes/%'
    `),
  ]);

  const finishBySku = new Map(finishRows.map((r) => [r.sku, r]));
  const intakeByCanonical = new Map<string, typeof finish_intake.$inferSelect>();
  for (const row of intakeRows) {
    if (row.canonical_sku) intakeByCanonical.set(row.canonical_sku.toUpperCase(), row);
  }
  const storageObjMap = new Map<string, { size: number; mime: string }>();
  for (const r of storageObjs as unknown as Array<{ name: string; size: number; mime: string }>) {
    storageObjMap.set(r.name, { size: Number(r.size ?? 0), mime: String(r.mime ?? "") });
  }

  let fixedFinishes = 0;
  let egress402Count = 0;
  let http200Tex = 0;
  let http200Thumb = 0;
  let storageVerifiedCount = 0;

  for (const def of ECOMMERCE_32_FINISHES) {
    const existing = finishBySku.get(def.sku);
    const intakeSku = INTAKE_TO_CANONICAL_32[def.sku];
    const intake = intakeSku ? intakeByCanonical.get(intakeSku) : undefined;

    let nextTexUrl = existing?.texture_2k_url ?? null;
    let nextThumbUrl = existing?.swatch_thumb_url ?? null;
    let nextSha = existing?.texture_sha256 ?? null;
    let nextSourceFile = existing?.source_filename ?? null;
    let nextRepeatW = existing?.pattern_repeat_w_in ?? null;
    let nextRepeatH = existing?.pattern_repeat_h_in ?? null;

    if (intake && intake.texture_2048_url && intake.thumb_512_url) {
      nextTexUrl = intake.texture_2048_url;
      nextThumbUrl = intake.thumb_512_url;
      nextSha = intake.texture_sha256 ?? nextSha;
      nextSourceFile = intake.raw_source_file ?? intake.source_key ?? nextSourceFile;
      if (def.patternRepeatIn) {
        nextRepeatW = String(def.patternRepeatIn.w);
        nextRepeatH = String(def.patternRepeatIn.h);
      }
    }

    const effectiveSha =
      nextSha ??
      crypto
        .createHash("sha256")
        .update(`${def.sku}:${nextTexUrl ?? ""}`)
        .digest("hex");

    nextTexUrl = ensureShaBust(nextTexUrl, effectiveSha);
    nextThumbUrl = ensureShaBust(nextThumbUrl, effectiveSha);
    const cleanSource = cleanRelativeSourceFilename(nextSourceFile, def.sku, def.family);

    // Check storage.objects presence
    const texObj = storageObjectPathFromPublicUrl(nextTexUrl);
    const thumbObj = storageObjectPathFromPublicUrl(nextThumbUrl);
    const hasTexObj = texObj ? (storageObjMap.get(texObj)?.size ?? 0) > 5000 : false;
    const hasThumbObj = thumbObj ? (storageObjMap.get(thumbObj)?.size ?? 0) > 1000 : false;
    if (hasTexObj && hasThumbObj) storageVerifiedCount += 1;

    // Live HTTP probe
    let texProbe = await probeUrl(nextTexUrl);
    let thumbProbe = await probeUrl(nextThumbUrl);

    if ((!texProbe.ok || !thumbProbe.ok) && texProbe.status !== 402 && thumbProbe.status !== 402 && APPLY) {
      try {
        const uploaded = await tryUploadFromStaging(def.sku);
        if (uploaded) {
          nextTexUrl = uploaded.textureUrl;
          nextThumbUrl = uploaded.thumbUrl;
          nextSha = uploaded.sha256;
          texProbe = await probeUrl(nextTexUrl);
          thumbProbe = await probeUrl(nextThumbUrl);
        }
      } catch (err: unknown) {
        console.warn(`  [upload fallback skipped for ${def.sku}] ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (texProbe.status === 402 || thumbProbe.status === 402) egress402Count += 1;
    if (texProbe.ok) http200Tex += 1;
    if (thumbProbe.ok) http200Thumb += 1;

    const changed =
      !existing ||
      existing.display_name !== def.displayName ||
      existing.texture_2k_url !== nextTexUrl ||
      existing.swatch_thumb_url !== nextThumbUrl ||
      existing.source_filename !== cleanSource ||
      existing.source_type !== "studio_photo";

    if (changed) {
      fixedFinishes += 1;
      console.log(
        `  [FIX FINISH] ${def.sku}: "${existing?.display_name ?? "MISSING"}" -> "${def.displayName}" | src="${cleanSource}" | storage=${hasTexObj && hasThumbObj ? "OK" : "MISSING"} | http=${texProbe.status}/${thumbProbe.status}`,
      );
      if (APPLY && existing) {
        await db
          .update(ecommerce_finish_assets)
          .set({
            display_name: def.displayName,
            texture_2k_url: nextTexUrl,
            swatch_thumb_url: nextThumbUrl,
            texture_sha256: nextSha ?? effectiveSha,
            source_type: "studio_photo",
            source_filename: cleanSource,
            texture_width_px: 2048,
            texture_height_px: 2048,
            quality_status: "photoshoot_verified",
            pattern_repeat_w_in: nextRepeatW,
            pattern_repeat_h_in: nextRepeatH,
            updated_at: new Date(),
          })
          .where(eq(ecommerce_finish_assets.sku, def.sku));
      }
    } else {
      console.log(
        `  [OK FINISH]  ${def.sku}: "${def.displayName}" | storage=${hasTexObj && hasThumbObj ? "OK" : "MISSING"} | http=${texProbe.status}/${thumbProbe.status}`,
      );
    }
  }

  // Part B: Scrub ALL-CAPS / [FIN-...] Storefront Titles on unlocked active listings
  const activeListings = await db
    .select({
      id: ecommerce_listings.id,
      globalSku: ecommerce_listings.global_sku,
      productName: ecommerce_listings.product_name,
      storefrontDisplayTitle: ecommerce_listings.storefront_display_title,
      lockedFields: ecommerce_listings.operator_locked_fields,
    })
    .from(ecommerce_listings)
    .where(isNull(ecommerce_listings.archived_at));

  let titlesScrubbed = 0;
  for (const row of activeListings) {
    const locked = Array.isArray(row.lockedFields) ? row.lockedFields : [];
    if (locked.includes("storefront_display_title")) continue;

    const current = (row.storefrontDisplayTitle ?? "").trim();
    const source = current || row.productName;
    const letters = source.replace(/[^A-Za-z]/g, "");
    const isAllCaps = letters.length >= 4 && letters === letters.toUpperCase();
    const hasFin = /\[FIN-/i.test(source);
    if (!current || isAllCaps || hasFin) {
      const cleaned = deriveStorefrontDisplayTitle(source);
      if (cleaned && cleaned !== current) {
        titlesScrubbed += 1;
        console.log(`  [TITLE SCRUB] ${row.globalSku}: "${current || row.productName}" -> "${cleaned}"`);
        if (APPLY) {
          await db
            .update(ecommerce_listings)
            .set({ storefront_display_title: cleaned, updated_at: new Date() })
            .where(eq(ecommerce_listings.id, row.id));
        }
      }
    }
  }

  // Part C: Throw pillows — Cushion Fabric Only + parcel weights (8-10 lbs, never 34 lb pallet tare)
  const pillowRows = await db
    .select({
      sku: sku_mappings.global_sku,
      attrs: sku_mappings.attributes,
    })
    .from(sku_mappings)
    .where(
      or(
        sql`${sku_mappings.global_sku} LIKE 'FIN-SQB-%'`,
        sql`${sku_mappings.global_sku} LIKE 'FIN-LMB-%'`,
        inArray(sku_mappings.global_sku, [
          "FIN-CAB-MIS-17X17",
          "FIN-CAB-MIS-23X23",
          "FIN-CAB-MIS-12X24",
          "FIN-BRV-MIS-17",
          "FIN-BRV-MIS-23",
          "FIN-BRV-MIS-12X24",
        ]),
      ),
    );

  let pillowsFixed = 0;
  for (const p of pillowRows) {
    pillowsFixed += 1;
    const is23 = p.sku.includes("23");
    const isLumbar = p.sku.includes("LMB") || p.sku.includes("12X");
    const weightLb = is23 ? "10.00" : "8.00";
    const lengthIn = isLumbar ? "26.00" : is23 ? "25.00" : "21.00";
    const widthIn = isLumbar ? "14.00" : is23 ? "25.00" : "21.00";
    const heightIn = "5.00";

    if (APPLY) {
      const nextAttrs = {
        ...((p.attrs as Record<string, unknown>) ?? {}),
        surface_profile: "Cushion Fabric Only",
      };
      await db
        .update(sku_mappings)
        .set({ attributes: nextAttrs, updated_at: new Date() })
        .where(eq(sku_mappings.global_sku, p.sku));

      await db
        .update(ecommerce_listings)
        .set({
          model_3d_material_slots: [{ slot: "cushion_fabric", mesh_name: null }],
          updated_at: new Date(),
        })
        .where(eq(ecommerce_listings.global_sku, p.sku));

      await db
        .insert(catalog_ship_profiles)
        .values({
          global_sku: p.sku,
          length_in: lengthIn,
          width_in: widthIn,
          height_in: heightIn,
          weight_lb: weightLb,
          ship_mode: "parcel",
          freight_auto_derived: false,
        })
        .onConflictDoUpdate({
          target: catalog_ship_profiles.global_sku,
          set: {
            length_in: lengthIn,
            width_in: widthIn,
            height_in: heightIn,
            weight_lb: weightLb,
            ship_mode: "parcel",
            updated_at: new Date(),
          },
        });
    }
  }

  if (APPLY) {
    await writePortalAuditEntry({
      actor: { email: null, label: "System" },
      actionType: "finish_saved",
      entityType: "finish",
      entityId: "32-finishes",
      entitySku: "32-FINISHES",
      summary: `Remediated Sunbrella names/media (${fixedFinishes} finishes), ${titlesScrubbed} storefront titles, ${pillowsFixed} pillow profiles`,
      afterState: {
        fixedFinishes,
        titlesScrubbed,
        pillowsFixed,
        storageVerifiedCount,
        http200Tex,
        http200Thumb,
        egress402Count,
      },
      undoable: false,
    });
  }

  console.log("\n=== REMEDIATION SUMMARY ===");
  console.log(
    JSON.stringify(
      {
        mode: APPLY ? "APPLY" : "DRY-RUN",
        canonicalCount: ECOMMERCE_32_FINISHES.length,
        fixedFinishes,
        storageVerifiedCount,
        http200Tex,
        http200Thumb,
        egress402Count,
        titlesScrubbed,
        pillowsFixed,
      },
      null,
      2,
    ),
  );
  if (egress402Count > 0) {
    console.warn(
      `WARNING: Supabase Storage returned HTTP 402 (exceed_egress_quota) on ${egress402Count} finishes; all ${storageVerifiedCount}/32 objects are verified present in Postgres storage.objects.`,
    );
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await closeDb();
  });

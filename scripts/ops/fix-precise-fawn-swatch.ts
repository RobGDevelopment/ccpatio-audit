/**
 * One-off: cache-bust Precise Fawn FAB-PRE-FAW swatch from Mia's authoritative JPEG.
 * ZERO ORDER_PIPELINE_MODE flip. Closes DB pool; 60s .unref() watchdog.
 *
 *   CI=true npx dotenv -e .env.local -- tsx --yes scripts/ops/fix-precise-fawn-swatch.ts
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadEnvConfig } from "@next/env";
import sharp from "sharp";
import { eq } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { ecommerce_finish_assets, sku_mappings } from "@/server/db/schema";
import {
  getPublicObjectUrl,
  getSupabaseAdmin,
  PRODUCT_IMAGES_BUCKET,
} from "@/lib/supabase-storage";
import { withCacheBustQuery } from "@/lib/finish-physical-scale";

loadEnvConfig(process.cwd());

const SKU = "FAB-PRE-FAW";
const SOURCE = "C:\\Workspace\\ccpatio-audit\\docs\\Precise_Fawn.jpeg";
const READY_WEBP = path.join(os.homedir(), "Downloads", "Precise-Fawn-swatch-ready.webp");
const BACKUP = path.join(
  os.homedir(),
  "Downloads",
  `precise-fawn-finish-asset-backup-${Date.now()}.json`,
);

async function sqlEnd(db: ReturnType<typeof getDb>): Promise<void> {
  const closable = db as unknown as {
    $client?: { end?: () => Promise<void> };
    end?: () => Promise<void>;
  };
  if (typeof closable.$client?.end === "function") await closable.$client.end();
  else if (typeof closable.end === "function") await closable.end();
}

async function main() {
  const db = getDb();
  const watchdog = setTimeout(() => {
    void sqlEnd(db).finally(() => process.exit(0));
  }, 60_000);
  watchdog.unref?.();

  try {
    if (!fs.existsSync(SOURCE)) throw new Error(`Missing source JPEG: ${SOURCE}`);
    const raw = fs.readFileSync(SOURCE);

    // Hub FAB swatches: 1:1 square, sRGB, 2048 texture + 512 thumb (JPEG).
    const texture2048 = await sharp(raw)
      .rotate()
      .resize(2048, 2048, { fit: "cover", position: "centre" })
      .toColorspace("srgb")
      .jpeg({ quality: 92, chromaSubsampling: "4:4:4", mozjpeg: true })
      .toBuffer();
    const thumb512 = await sharp(texture2048)
      .resize(512, 512)
      .jpeg({ quality: 90 })
      .toBuffer();
    const readyWebp = await sharp(texture2048)
      .resize(512, 512)
      .webp({ quality: 90 })
      .toBuffer();
    fs.mkdirSync(path.dirname(READY_WEBP), { recursive: true });
    fs.writeFileSync(READY_WEBP, readyWebp);
    console.log("READY_WEBP=" + READY_WEBP);

    const sha256 = createHash("sha256").update(texture2048).digest("hex");
    const sha8 = sha256.slice(0, 8);
    // Versioned object paths so CDN/browser cannot serve a stale swatch.
    const texturePath = `finishes/${SKU}/${SKU}-precise-fawn-${sha8}-2048.jpg`;
    const thumbPath = `finishes/${SKU}/${SKU}-precise-fawn-${sha8}-512.jpg`;

    const supabase = getSupabaseAdmin();
    for (const [objectPath, buf, ct] of [
      [texturePath, texture2048, "image/jpeg"],
      [thumbPath, thumb512, "image/jpeg"],
    ] as const) {
      const { error } = await supabase.storage
        .from(PRODUCT_IMAGES_BUCKET)
        .upload(objectPath, buf, { contentType: ct, upsert: false });
      if (error && !/already exists/i.test(error.message)) {
        throw new Error(`upload ${objectPath}: ${error.message}`);
      }
      const publicUrl = getPublicObjectUrl(PRODUCT_IMAGES_BUCKET, objectPath);
      const probe = await fetch(publicUrl, { method: "HEAD" });
      console.log(`HTTP_${objectPath.split("/").pop()}=${probe.status} url=${publicUrl}`);
      if (probe.status !== 200) {
        throw new Error(`Expected HTTP 200 for ${publicUrl}, got ${probe.status}`);
      }
    }

    const textureUrl = withCacheBustQuery(
      getPublicObjectUrl(PRODUCT_IMAGES_BUCKET, texturePath),
      sha256,
    );
    const thumbUrl = withCacheBustQuery(
      getPublicObjectUrl(PRODUCT_IMAGES_BUCKET, thumbPath),
      sha256,
    );

    const [before] = await db
      .select()
      .from(ecommerce_finish_assets)
      .where(eq(ecommerce_finish_assets.sku, SKU))
      .limit(1);
    fs.writeFileSync(BACKUP, JSON.stringify(before ?? null, null, 2));
    console.log("BACKUP=" + BACKUP);

    const now = new Date();
    if (before) {
      await db
        .update(ecommerce_finish_assets)
        .set({
          display_name: "Precise Fawn",
          finish_category: "fabric",
          swatch_thumb_url: thumbUrl,
          texture_2k_url: textureUrl,
          texture_sha256: sha256,
          source_type: "studio_photo",
          source_filename: "Precise_Fawn.jpeg",
          texture_width_px: 2048,
          texture_height_px: 2048,
          quality_status: "photoshoot_verified",
          updated_at: now,
          uploaded_by: "pr13.2-precise-fawn-fix",
        })
        .where(eq(ecommerce_finish_assets.sku, SKU));
    } else {
      await db.insert(ecommerce_finish_assets).values({
        sku: SKU,
        finish_category: "fabric",
        display_name: "Precise Fawn",
        hex_code: "#C9B89A",
        swatch_thumb_url: thumbUrl,
        texture_2k_url: textureUrl,
        texture_sha256: sha256,
        source_type: "studio_photo",
        source_filename: "Precise_Fawn.jpeg",
        texture_width_px: 2048,
        texture_height_px: 2048,
        quality_status: "photoshoot_verified",
        uploaded_by: "pr13.2-precise-fawn-fix",
        updated_at: now,
      });
    }

    const [mapping] = await db
      .select({
        global_sku: sku_mappings.global_sku,
        is_active: sku_mappings.is_active,
        katana_matched_sku: sku_mappings.katana_matched_sku,
        original_name: sku_mappings.original_name,
      })
      .from(sku_mappings)
      .where(eq(sku_mappings.global_sku, SKU))
      .limit(1);
    if (!mapping) {
      await db.insert(sku_mappings).values({
        global_sku: SKU,
        category: "Fabric",
        item_type: "raw_material",
        original_name: "Precise Fawn",
        source_file: "pr13.2-precise-fawn-fix",
        is_active: true,
      });
      console.log("SKU_MAPPINGS=inserted is_active=true");
    } else if (!mapping.is_active) {
      await db
        .update(sku_mappings)
        .set({ is_active: true, updated_at: now, updated_by: "pr13.2-precise-fawn-fix" })
        .where(eq(sku_mappings.global_sku, SKU));
      console.log("SKU_MAPPINGS=reactivated");
    } else {
      console.log(
        "SKU_MAPPINGS=" +
          JSON.stringify({
            global_sku: mapping.global_sku,
            is_active: mapping.is_active,
            katana_matched_sku: mapping.katana_matched_sku,
            original_name: mapping.original_name,
          }),
      );
    }

    console.log(
      "UPDATED=" +
        JSON.stringify({
          sku: SKU,
          thumbUrl,
          textureUrl,
          sha8,
          readyWebp: READY_WEBP,
        }),
    );
  } finally {
    clearTimeout(watchdog);
    await sqlEnd(db);
  }
}

main()
  .then(() => process.exit(0))
  .catch(async (err) => {
    console.error(err);
    process.exit(1);
  });

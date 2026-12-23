import { inArray, sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { showroom_stock_photos } from "@/server/db/schema";

/**
 * Where a showroom upload should show, chosen by the uploader at upload time.
 * - `showroom`: showroom cards only; the website/catalog image is left alone.
 * - `showroom_and_website`: also replaces finished_goods_catalog.image_url, which is the
 *   canonical featured image in /api/ecommerce/woo-pull-feed (reaches the site on next import).
 */
export const SHOWROOM_PHOTO_TARGETS = ["showroom", "showroom_and_website"] as const;
export type ShowroomPhotoTarget = (typeof SHOWROOM_PHOTO_TARGETS)[number];

export function parseShowroomPhotoTarget(value: unknown): ShowroomPhotoTarget | null {
  return SHOWROOM_PHOTO_TARGETS.includes(value as ShowroomPhotoTarget)
    ? (value as ShowroomPhotoTarget)
    : null;
}

/** Migration 0093 not applied yet → Postgres 42P01 (undefined_table), possibly wrapped. */
export function isShowroomPhotosTableMissing(error: unknown): boolean {
  let cur: unknown = error;
  for (let depth = 0; depth < 4 && cur && typeof cur === "object"; depth += 1) {
    if ((cur as { code?: unknown }).code === "42P01") return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}

export const SHOWROOM_ONLY_UNAVAILABLE_MESSAGE =
  "Showroom-only photos need a pending database update (0093). Choose “Showroom + website”, or ask the owner to apply it.";

/** False only when migration 0093 is not applied yet (checked before a showroom-only upload). */
export async function showroomPhotosTableReady(): Promise<boolean> {
  try {
    await getDb().select({ sku: showroom_stock_photos.sku }).from(showroom_stock_photos).limit(1);
    return true;
  } catch (error: unknown) {
    if (isShowroomPhotosTableMissing(error)) return false;
    throw error;
  }
}

/** Upsert the SKU's showroom photo. Returns "table-missing" before migration 0093 is applied. */
export async function upsertShowroomPhoto(input: {
  sku: string;
  imageUrl: string;
  storagePath: string;
  websitePhoto: boolean;
  uploadedBy: string;
}): Promise<"saved" | "table-missing"> {
  try {
    await getDb()
      .insert(showroom_stock_photos)
      .values({
        sku: input.sku,
        image_url: input.imageUrl,
        storage_path: input.storagePath,
        website_photo: input.websitePhoto,
        uploaded_by: input.uploadedBy,
      })
      .onConflictDoUpdate({
        target: showroom_stock_photos.sku,
        set: {
          image_url: input.imageUrl,
          storage_path: input.storagePath,
          website_photo: input.websitePhoto,
          uploaded_by: input.uploadedBy,
          uploaded_at: sql`now()`,
        },
      });
    return "saved";
  } catch (error: unknown) {
    if (isShowroomPhotosTableMissing(error)) return "table-missing";
    throw error;
  }
}

/**
 * SKU (upper-case) → showroom photo URL for the given SKUs, in one query.
 * Read-side is soft: a missing table (pre-0093) or any read error yields an empty map so
 * showroom cards fall back to the catalog image and never fail to render.
 */
export async function loadShowroomPhotoMap(skus: readonly string[]): Promise<Map<string, string>> {
  const wanted = [...new Set(skus.map((s) => s?.trim().toUpperCase()).filter(Boolean))] as string[];
  const out = new Map<string, string>();
  if (wanted.length === 0) return out;
  try {
    const rows = await getDb()
      .select({ sku: showroom_stock_photos.sku, imageUrl: showroom_stock_photos.image_url })
      .from(showroom_stock_photos)
      .where(inArray(showroom_stock_photos.sku, wanted));
    for (const row of rows) {
      if (row.imageUrl?.trim()) out.set(row.sku.toUpperCase(), row.imageUrl.trim());
    }
  } catch (error: unknown) {
    if (!isShowroomPhotosTableMissing(error)) {
      console.warn(
        "[showroom-photos] read failed; using catalog images:",
        error instanceof Error ? error.message : String(error),
      );
    }
  }
  return out;
}

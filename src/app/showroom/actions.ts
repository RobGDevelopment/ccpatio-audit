"use server";

import { revalidatePath } from "next/cache";
import { and, asc, eq, inArray } from "drizzle-orm";
import { getPimSession, logPimAudit, type PimSession } from "@/lib/pim-audit";
import { upsertCatalogImageUrl } from "@/lib/catalog-image";
import { isPartnerPrincipalForInternalRoutes } from "@/lib/internal-route-guard";
import {
  IMAGE_UPLOAD_BUCKET,
  buildVersionedImagePath,
  cacheBustedImageUrl,
  checkUploadedImageObject,
  isVersionedImagePathFor,
  uploadSku,
  validateImageUploadRequest,
} from "@/lib/image-upload";
import {
  createAssetSignedUpload,
  getPublicObjectUrl,
  getStorageObjectInfo,
} from "@/lib/supabase-storage";
import {
  PHOTO_INTAKE_BUCKET,
  commitStagedPhoto,
  masterExtForMime,
  photoCommitMode,
  stagingKeyFor,
} from "@/server/assets/photo-pipeline";
import { getDb } from "@/server/db/client";
import { inventory_holds, sku_mappings } from "@/server/db/schema";
import {
  SHOWROOM_ONLY_UNAVAILABLE_MESSAGE,
  parseShowroomPhotoTarget,
  showroomPhotosTableReady,
  upsertShowroomPhoto,
  type ShowroomPhotoTarget,
} from "@/server/showroom/showroom-photos";
import { resolveHoldActor } from "@/server/ghl/hold-actor";
import { searchHoldTargets, type HoldSearchHit } from "@/server/ghl/search-hold-targets";
import { SHOWROOM_HOLD_TTL_DAYS } from "@/lib/inventory-holds";
import { createHold, extendHold, releaseHold } from "@/server/actions/inventory";
import {
  listShowroomCategoryItems as loadShowroomCategoryItems,
  listShowroomCollections as loadShowroomCollections,
  searchShowroomStock as loadShowroomStock,
  type ShowroomStockFilter,
} from "@/server/showroom/stock";

export type { ShowroomStockFilter };

export async function listShowroomCategoryItems(embedToken?: string | null) {
  return loadShowroomCategoryItems(embedToken);
}

export async function listShowroomCollections(
  filter: ShowroomStockFilter,
  embedToken?: string | null,
) {
  return loadShowroomCollections(filter, embedToken);
}

export async function searchShowroomStock(input: {
  query?: string;
  filter?: ShowroomStockFilter;
  collection?: string;
  embedToken?: string | null;
}) {
  return loadShowroomStock(input);
}

export async function loadOpsKatanaInventoryAction(input?: {
  force?: boolean;
  embedToken?: string | null;
  typeFilter?: "all" | "finished" | "fabrics_powders" | "subassemblies_materials";
}) {
  const { loadOpsKatanaInventory } = await import("@/server/showroom/stock");
  return loadOpsKatanaInventory(input);
}

export async function loadShowroomSalesInventoryAction(input?: {
  embedToken?: string | null;
  tab?: import("@/server/showroom/sales-projection").ShowroomSalesTab | null;
  inStockOnly?: boolean;
  ecommerceWebsiteOnly?: boolean;
  query?: string;
}) {
  const { loadShowroomSalesInventory } = await import("@/server/showroom/stock");
  return loadShowroomSalesInventory(input);
}

export type { HoldSearchHit };

async function resolveShowroomSession(embedToken?: string | null) {
  // Explicit embedToken first — cookies are unreliable inside GHL iframes.
  const session = await getPimSession(embedToken);
  if (session) return session;
  const { resolveStockSession } = await import("@/server/showroom/stock");
  return resolveStockSession(embedToken);
}

export async function searchGhlHoldTargets(
  query: string,
  embedToken?: string | null,
): Promise<{ ok: true; results: HoldSearchHit[] } | { ok: false; error: string }> {
  const session = await resolveShowroomSession(embedToken);
  if (!session) return { ok: false, error: "Sign in to search opportunities." };
  return searchHoldTargets(query);
}

export async function resolveShowroomHoldActor(input: {
  ghlUserId?: string;
  ghlUserEmail?: string;
  embedToken?: string | null;
}): Promise<{ ok: true; name: string } | { ok: false; error: string }> {
  const session = await resolveShowroomSession(input.embedToken);
  if (!session) return { ok: false, error: "Sign in to place holds." };
  const actor = await resolveHoldActor({
    ghlUserId: input.ghlUserId,
    ghlUserEmail: input.ghlUserEmail,
    embedToken: input.embedToken,
  });
  if (!actor.ok) return actor;
  return { ok: true, name: actor.ghlUserName };
}

export type ActiveShowroomHold = {
  id: string;
  variantId: number;
  sku: string;
  qty: string;
  salesperson: string;
  opportunityName: string;
  note: string;
  expiresAt: string;
  orderNo: string;
};

export async function listActiveShowroomHolds(
  variantIds: number[],
  embedToken?: string | null,
): Promise<{ ok: true; holds: ActiveShowroomHold[] } | { ok: false; error: string }> {
  const session = await resolveShowroomSession(embedToken);
  if (!session) return { ok: false, error: "Sign in to view holds." };

  const ids = [...new Set(variantIds.filter((id) => Number.isFinite(id) && id > 0))];
  if (ids.length === 0) return { ok: true, holds: [] };

  const db = getDb();
  const rows = await db
    .select({
      id: inventory_holds.id,
      variantId: inventory_holds.katana_variant_id,
      sku: inventory_holds.sku,
      qty: inventory_holds.qty,
      salesperson: inventory_holds.ghl_user_name,
      opportunityName: inventory_holds.ghl_opportunity_name,
      note: inventory_holds.note,
      expiresAt: inventory_holds.expires_at,
      orderNo: inventory_holds.order_no,
    })
    .from(inventory_holds)
    .where(
      and(inArray(inventory_holds.katana_variant_id, ids), eq(inventory_holds.status, "active")),
    )
    .orderBy(asc(inventory_holds.expires_at));

  return {
    ok: true,
    holds: rows.map((row) => ({
      id: row.id,
      variantId: row.variantId,
      sku: row.sku,
      qty: row.qty,
      salesperson: row.salesperson,
      opportunityName: row.opportunityName,
      note: row.note,
      expiresAt: row.expiresAt.toISOString(),
      orderNo: row.orderNo,
    })),
  };
}

export async function releaseShowroomHold(input: {
  holdId: string;
  ghlUserId?: string;
  ghlUserEmail?: string;
  embedToken?: string | null;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const session = await resolveShowroomSession(input.embedToken);
  if (!session) return { ok: false, error: "Sign in to release holds." };
  return releaseHold(input.holdId, {
    ghlUserId: input.ghlUserId,
    ghlUserEmail: input.ghlUserEmail,
    embedToken: input.embedToken,
  });
}

export async function placeShowroomHold(input: {
  variantId: number;
  sku: string;
  qty: number;
  ghlOpportunityId: string;
  note: string;
  ghlUserId?: string;
  ghlUserEmail?: string;
  embedToken?: string | null;
  continueAsShowroomOperator?: boolean;
}) {
  const session = await resolveShowroomSession(input.embedToken);
  if (!session) return { ok: false as const, error: "Sign in to place holds." };
  return createHold(input);
}

/** Extend an active hold; always re-validates the iframe embedToken. */
export async function extendShowroomHold(input: {
  holdId: string;
  ghlUserId?: string;
  ghlUserEmail?: string;
  embedToken?: string | null;
  days?: number;
}): Promise<{ ok: true; expiresAt: string } | { ok: false; error: string }> {
  const session = await resolveShowroomSession(input.embedToken);
  if (!session) return { ok: false, error: "Sign in to extend holds." };
  return extendHold(input.holdId, input.days ?? SHOWROOM_HOLD_TTL_DAYS, {
    ghlUserId: input.ghlUserId,
    ghlUserEmail: input.ghlUserEmail,
    embedToken: input.embedToken,
  });
}

const CHOOSE_TARGET_MESSAGE =
  "Choose where this photo should show: showroom only, or showroom + website.";

/**
 * P1-13: showroom photo replacement is staff-only. Storefront partners (and any non-CC Patio
 * principal) are refused, so nobody outside staff can repoint a SKU's showroom photo.
 */
async function requireShowroomPhotoEditor(
  embedToken?: string | null,
): Promise<{ ok: true; session: PimSession } | { ok: false; error: string }> {
  const session = await resolveShowroomSession(embedToken);
  if (!session) return { ok: false, error: "Sign in to upload an image." };
  if (isPartnerPrincipalForInternalRoutes(session)) {
    return { ok: false, error: "Only CC Patio staff can replace showroom photos." };
  }
  return { ok: true, session };
}

/**
 * Step 1: signed PUT for a VERSIONED key `showroom/<SKU>/<ts>-<rand>.<ext>` (<= 50 MiB,
 * `upsert: false`). The legacy root `{SKU}.jpg` is never written, so a signed URL can't
 * overwrite it and no CDN cache can serve the previous photo.
 *
 * Phase 0b (GPS fix): in the default `PHOTO_COMMIT_MODE=inline`, the browser PUTs the raw phone
 * photo to the PRIVATE `photo-intake` bucket under `staging/<key>`; raw camera bytes (EXIF GPS)
 * never land in public `product-images`. Step 2 strips them server-side before promotion.
 * `PHOTO_COMMIT_MODE=direct` is the emergency rollback to the pre-0b direct public PUT.
 */
export async function requestVariantImageUpload(input: {
  sku: string;
  byteSize: number;
  contentType: string;
  /** Uploader's choice, made at upload time (required). */
  target: ShowroomPhotoTarget;
  embedToken?: string | null;
}): Promise<{ ok: true; path: string; signedUrl: string } | { ok: false; error: string }> {
  const auth = await requireShowroomPhotoEditor(input.embedToken);
  if (!auth.ok) return auth;
  const sku = uploadSku(input.sku);
  if (!sku) return { ok: false, error: "SKU is required." };
  const target = parseShowroomPhotoTarget(input.target);
  if (!target) return { ok: false, error: CHOOSE_TARGET_MESSAGE };
  const valid = validateImageUploadRequest(input);
  if (!valid.ok) return valid;
  try {
    // Fail before the PUT (no orphaned object) when showroom-only storage isn't migrated yet.
    if (target === "showroom" && !(await showroomPhotosTableReady())) {
      return { ok: false, error: SHOWROOM_ONLY_UNAVAILABLE_MESSAGE };
    }
    const [mapping] = await getDb()
      .select({ sku: sku_mappings.global_sku })
      .from(sku_mappings)
      .where(eq(sku_mappings.global_sku, sku))
      .limit(1);
    if (!mapping) return { ok: false, error: `SKU not found: ${sku}` };
    if (photoCommitMode() === "direct") {
      const path = buildVersionedImagePath({ scope: "showroom", sku, ext: valid.ext });
      if (!path) return { ok: false, error: "Could not build an upload path for this SKU." };
      const signed = await createAssetSignedUpload({ bucket: IMAGE_UPLOAD_BUCKET, path });
      return { ok: true, path: signed.path, signedUrl: signed.signedUrl };
    }
    const masterExt = masterExtForMime(valid.mime);
    if (!masterExt) return { ok: false, error: "Use a JPG, PNG, WebP or AVIF photo." };
    const path = buildVersionedImagePath({ scope: "showroom", sku, ext: masterExt });
    if (!path) return { ok: false, error: "Could not build an upload path for this SKU." };
    const signed = await createAssetSignedUpload({ bucket: PHOTO_INTAKE_BUCKET, path: stagingKeyFor(path) });
    // The client echoes the FINAL key back to attach; the staging key is always derived server-side.
    return { ok: true, path, signedUrl: signed.signedUrl };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Could not start the upload.";
    return { ok: false, error: message };
  }
}

/**
 * Step 2: commit the staged photo (Phase 0b: GPS strip + full-res master + web derivative), or
 * in `direct` rollback mode verify the PUT object, then persist per the uploader's choice:
 * - `showroom`: showroom_stock_photos only. finished_goods_catalog.image_url (the website feed
 *   image) is NOT touched.
 * - `showroom_and_website`: also writes finished_goods_catalog.image_url (image_url only).
 * Showroom cards prefer showroom_stock_photos, so InventoryCard shows the new photo on this
 * render AND after reload either way.
 */
export async function attachShowroomStockImage(input: {
  sku: string;
  path: string;
  target: ShowroomPhotoTarget;
  embedToken?: string | null;
}): Promise<
  { ok: true; imageUrl: string; target: ShowroomPhotoTarget } | { ok: false; error: string }
> {
  const auth = await requireShowroomPhotoEditor(input.embedToken);
  if (!auth.ok) return auth;
  const sku = uploadSku(input.sku);
  if (!sku) return { ok: false, error: "SKU is required." };
  const target = parseShowroomPhotoTarget(input.target);
  if (!target) return { ok: false, error: CHOOSE_TARGET_MESSAGE };
  const path = String(input.path ?? "");
  if (!isVersionedImagePathFor("showroom", sku, path)) {
    return { ok: false, error: "Image path does not belong to this SKU." };
  }
  try {
    if (photoCommitMode() === "direct") {
      const checked = checkUploadedImageObject(await getStorageObjectInfo(IMAGE_UPLOAD_BUCKET, path));
      if (!checked.ok) return checked;
    } else {
      // Phase 0b: staged photo-intake bytes → GPS-free full-res master at `path` in product-images
      // (+ woo-web derivative); the staged object is deleted. Nothing below runs on a rejection.
      const committed = await commitStagedPhoto({ masterPath: path });
      if (!committed.ok) return { ok: false, error: committed.error };
    }
    const imageUrl = cacheBustedImageUrl(getPublicObjectUrl(IMAGE_UPLOAD_BUCKET, path), path);
    const website = target === "showroom_and_website";

    if (website) {
      const write = await upsertCatalogImageUrl({
        globalSku: sku,
        imageUrl,
        updatedBy: auth.session.email,
      });
      if (write === "missing-sku") return { ok: false, error: `SKU not found: ${sku}` };
    }
    const showroom = await upsertShowroomPhoto({
      sku,
      imageUrl,
      storagePath: path,
      websitePhoto: website,
      uploadedBy: auth.session.email,
    });
    // Showroom-only has nowhere else to live; the website path already persisted to the catalog.
    if (showroom === "table-missing" && !website) {
      return { ok: false, error: SHOWROOM_ONLY_UNAVAILABLE_MESSAGE };
    }

    await logPimAudit({
      operatorEmail: auth.session.email,
      operatorName: auth.session.name,
      globalSku: sku,
      action: website ? "showroom_stock_photo_replace_website" : "showroom_stock_photo_showroom_only",
      field: website ? "finished_goods_catalog.image_url" : "showroom_stock_photos.image_url",
      newValue: imageUrl,
    });
    revalidatePath("/showroom");
    revalidatePath("/embed/showroom");
    return { ok: true, imageUrl, target };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Could not save the photo.";
    return { ok: false, error: message };
  }
}

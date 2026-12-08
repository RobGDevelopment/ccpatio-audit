"use server";

import { revalidatePath } from "next/cache";
import { and, asc, eq, inArray } from "drizzle-orm";
import { getPimSession } from "@/lib/pim-audit";
import { upsertCatalogImageUrl } from "@/lib/catalog-image";
import { variantImageObjectName, VARIANT_IMAGE_MAX_BYTES } from "@/lib/product-image-url";
import {
  PRODUCT_IMAGES_BUCKET,
  getSupabaseAdmin,
  uploadMaterialImage,
} from "@/lib/supabase-storage";
import { getDb } from "@/server/db/client";
import { inventory_holds, sku_mappings } from "@/server/db/schema";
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

const SHOWROOM_IMAGE_MAX_BYTES = 8 * 1024 * 1024;

function imageExt(file: File): string | null {
  const fromName = file.name.includes(".")
    ? file.name.slice(file.name.lastIndexOf(".") + 1)
    : "";
  const ext = fromName.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
  if (ext === "jpeg" || ext === "jpg") return "jpg";
  if (ext === "png" || ext === "webp" || ext === "gif") return ext;
  if (file.type === "image/jpeg") return "jpg";
  if (file.type === "image/png") return "png";
  if (file.type === "image/webp") return "webp";
  if (file.type === "image/gif") return "gif";
  return null;
}

export async function uploadShowroomStockImage(
  formData: FormData,
): Promise<{ ok: true; imageUrl: string } | { ok: false; error: string }> {
  const session = await getPimSession();
  if (!session) return { ok: false, error: "Sign in to upload an image." };

  const sku = String(formData.get("sku") ?? "").trim().toUpperCase();
  if (!sku) return { ok: false, error: "SKU is required." };

  const image = formData.get("image");
  if (!(image instanceof File) || image.size <= 0) {
    return { ok: false, error: "Choose an image file." };
  }
  if (!image.type.startsWith("image/")) {
    return { ok: false, error: "Only image uploads are allowed." };
  }
  if (image.size > SHOWROOM_IMAGE_MAX_BYTES) {
    return { ok: false, error: "Image must be 8 MB or smaller." };
  }
  const ext = imageExt(image);
  if (!ext) return { ok: false, error: "Only image uploads are allowed." };

  const db = getDb();
  const [mapping] = await db
    .select({ sku: sku_mappings.global_sku })
    .from(sku_mappings)
    .where(eq(sku_mappings.global_sku, sku))
    .limit(1);
  if (!mapping) return { ok: false, error: `SKU not found: ${sku}` };

  const imageUrl = await uploadMaterialImage({
    globalSku: sku,
    buffer: Buffer.from(await image.arrayBuffer()),
    contentType: image.type || "application/octet-stream",
    ext,
  });
  const write = await upsertCatalogImageUrl({
    globalSku: sku,
    imageUrl,
    updatedBy: session.email,
  });
  if (write === "missing-sku") return { ok: false, error: `SKU not found: ${sku}` };

  revalidatePath("/showroom");
  revalidatePath("/embed/showroom");
  return { ok: true, imageUrl };
}

const VARIANT_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

/** Signed upload for `{SKU}.jpg` in product-images. The browser client performs the put. */
export async function requestVariantImageUpload(input: {
  sku: string;
  byteSize: number;
  contentType: string;
}): Promise<
  | { ok: true; path: string; token: string }
  | { ok: false; error: string }
> {
  const session = await getPimSession();
  if (!session) return { ok: false, error: "Sign in to upload an image." };

  const path = variantImageObjectName(input.sku);
  if (!path) return { ok: false, error: "SKU is required." };

  if (!Number.isFinite(input.byteSize) || input.byteSize <= 0) {
    return { ok: false, error: "Choose an image file." };
  }
  if (input.byteSize > VARIANT_IMAGE_MAX_BYTES) {
    return { ok: false, error: "Image must be 5 MB or smaller." };
  }
  if (!VARIANT_IMAGE_TYPES.has(input.contentType)) {
    return { ok: false, error: "Use a JPG, PNG, or WebP image." };
  }

  try {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.storage
      .from(PRODUCT_IMAGES_BUCKET)
      .createSignedUploadUrl(path, { upsert: true });
    if (error || !data?.token) {
      return { ok: false, error: error?.message ?? "Could not start the upload." };
    }
    return { ok: true, path, token: data.token };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Could not start the upload.";
    return { ok: false, error: message };
  }
}

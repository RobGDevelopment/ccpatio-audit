/**
 * DB loader for the pure inventory media resolver (read-only).
 * Loads catalog images, ALL current product_assets (primary + gallery),
 * ecommerce_listings gallery/poster fallbacks, finish assets, intake vendor
 * SKUs, sku_aliases and live listings once per call — so Website Family
 * siblings can inherit photos even when the requesting row was not in `rows`.
 */

import { and, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { getSupabaseUrl } from "@/lib/supabase-env";
import { getDb } from "@/server/db/client";
import {
  ecommerce_finish_assets,
  ecommerce_listings,
  ecommerce_storefront_addons,
  finish_intake,
  finished_goods_catalog,
  product_assets,
  sku_aliases,
  sku_mappings,
} from "@/server/db/schema";
import { readMiaApproval } from "@/server/ecommerce/phase1-portal";
import {
  buildInventoryMediaContext,
  type ExplicitKatanaMatchInput,
  type InventoryMediaContext,
  type InventoryMediaInput,
} from "@/server/showroom/resolve-inventory-media";

export function productAssetPublicUrl(storagePath: string): string | null {
  const path = storagePath.trim();
  if (!path) return null;
  if (/^https?:\/\//i.test(path)) return path;
  const base = getSupabaseUrl()?.replace(/\/$/, "");
  if (!base) return null;
  return `${base}/storage/v1/object/public/product-images/${path
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/")}`;
}

function isUndefinedTableOrColumnError(error: unknown, code: "42P01" | "42703"): boolean {
  let cur: unknown = error;
  for (let depth = 0; depth < 4 && cur && typeof cur === "object"; depth += 1) {
    if ((cur as { code?: unknown }).code === code) return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}

async function loadExplicitKatanaMatches(
  db: ReturnType<typeof getDb>,
): Promise<ExplicitKatanaMatchInput[]> {
  try {
    const rows = await db
      .select({
        hubSku: sku_mappings.global_sku,
        katanaVariantId: sku_mappings.katana_variant_id,
        katanaMatchedSku: sku_mappings.katana_matched_sku,
        katanaMatchedName: sku_mappings.katana_matched_name,
        katanaMatchLocked: sku_mappings.katana_match_locked,
      })
      .from(sku_mappings)
      .where(
        or(
          eq(sku_mappings.katana_match_locked, true),
          isNotNull(sku_mappings.katana_matched_sku),
        ),
      );
    return rows.map((r) => ({
      hubSku: r.hubSku,
      katanaVariantId: r.katanaVariantId ?? null,
      katanaMatchedSku: r.katanaMatchedSku ?? null,
      katanaMatchedName: r.katanaMatchedName ?? null,
      katanaMatchLocked: Boolean(r.katanaMatchLocked),
    }));
  } catch (error: unknown) {
    if (isUndefinedTableOrColumnError(error, "42703")) return [];
    throw error;
  }
}

async function loadActiveAddonsForMedia(
  db: ReturnType<typeof getDb>,
): Promise<{ skus: string[]; variantIds: number[] }> {
  try {
    const rows = await db
      .select({
        addonSku: ecommerce_storefront_addons.addon_sku,
        katanaMatchedSku: ecommerce_storefront_addons.katana_matched_sku,
        katanaVariantId: ecommerce_storefront_addons.katana_variant_id,
      })
      .from(ecommerce_storefront_addons)
      .where(eq(ecommerce_storefront_addons.is_active, true));
    const skus = new Set<string>();
    const variantIds = new Set<number>();
    for (const r of rows) {
      if (r.addonSku?.trim()) skus.add(r.addonSku.trim().toUpperCase());
      if (r.katanaMatchedSku?.trim()) skus.add(r.katanaMatchedSku.trim().toUpperCase());
      if (r.katanaVariantId != null && Number.isFinite(Number(r.katanaVariantId))) {
        variantIds.add(Number(r.katanaVariantId));
      }
    }
    return { skus: [...skus], variantIds: [...variantIds] };
  } catch (error: unknown) {
    if (isUndefinedTableOrColumnError(error, "42P01")) {
      return { skus: [], variantIds: [] };
    }
    throw error;
  }
}

async function loadIntakeVendorSkus(
  db: ReturnType<typeof getDb>,
): Promise<Array<{ canonicalSku: string; vendorSku: string }>> {
  try {
    const rows = await db
      .select({
        canonicalSku: finish_intake.canonical_sku,
        proposedSku: finish_intake.proposed_sku,
        vendorSku: finish_intake.vendor_sku,
      })
      .from(finish_intake)
      .where(isNotNull(finish_intake.vendor_sku));
    const out: Array<{ canonicalSku: string; vendorSku: string }> = [];
    for (const r of rows) {
      const sku = (r.canonicalSku ?? r.proposedSku ?? "").trim();
      const vendor = (r.vendorSku ?? "").trim();
      if (sku && vendor) out.push({ canonicalSku: sku, vendorSku: vendor });
    }
    return out;
  } catch (error: unknown) {
    // finish_intake is created lazily (ensureFinishIntakeTables): only an absent
    // table (Postgres 42P01) means "no vendor codes yet". Everything else surfaces.
    if (isUndefinedTableOrColumnError(error, "42P01")) return [];
    throw error;
  }
}

function firstGalleryUrl(raw: unknown): string | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const first = raw[0];
  if (typeof first === "string" && first.trim()) return first.trim();
  if (first && typeof first === "object" && typeof (first as { url?: unknown }).url === "string") {
    const u = (first as { url: string }).url.trim();
    return u || null;
  }
  return null;
}

export async function loadInventoryMediaContext(
  _rows: readonly InventoryMediaInput[],
): Promise<InventoryMediaContext> {
  const db = getDb();

  const catalog = await db
    .select({
      sku: finished_goods_catalog.global_sku,
      imageUrl: finished_goods_catalog.image_url,
      seoTitle: finished_goods_catalog.seo_title,
    })
    .from(finished_goods_catalog);

  // Load ALL current product_assets (primary + gallery) so any sibling with a
  // photo can share it via Website Family inheritance — not just missing SKUs.
  const productAssetUrls: Array<{ sku: string; url: string }> = [];
  const assets = await db
    .select({
      sku: product_assets.global_sku,
      storagePath: product_assets.storage_path,
      kind: product_assets.kind,
    })
    .from(product_assets)
    .where(
      and(
        inArray(product_assets.kind, ["primary_image", "gallery"]),
        eq(product_assets.is_current, true),
      ),
    );
  // Prefer primary_image over gallery when both exist for a SKU.
  const seenAssetSku = new Set<string>();
  const primaries = assets.filter((a) => a.kind === "primary_image");
  const galleries = assets.filter((a) => a.kind === "gallery");
  for (const asset of [...primaries, ...galleries]) {
    const key = asset.sku.trim().toUpperCase();
    if (seenAssetSku.has(key)) continue;
    const url = productAssetPublicUrl(asset.storagePath);
    if (url) {
      productAssetUrls.push({ sku: asset.sku, url });
      seenAssetSku.add(key);
    }
  }

  const finishRows = await db
    .select({
      sku: ecommerce_finish_assets.sku,
      category: ecommerce_finish_assets.finish_category,
      displayName: ecommerce_finish_assets.display_name,
      thumb: ecommerce_finish_assets.swatch_thumb_url,
      texture: ecommerce_finish_assets.texture_2k_url,
      sourceFilename: ecommerce_finish_assets.source_filename,
      uploadedBy: ecommerce_finish_assets.uploaded_by,
    })
    .from(ecommerce_finish_assets);

  const aliasRows = await db
    .select({ alias: sku_aliases.alias_sku, canonical: sku_aliases.canonical_sku })
    .from(sku_aliases);

  const listingRows = await db
    .select({
      globalSku: ecommerce_listings.global_sku,
      wooSku: ecommerce_listings.woo_sku,
      productName: ecommerce_listings.product_name,
      storefrontDisplayTitle: ecommerce_listings.storefront_display_title,
      katanaVariantId: sku_mappings.katana_variant_id,
      attributes: sku_mappings.attributes,
      catalogImageUrl: finished_goods_catalog.image_url,
      galleryImageUrls: ecommerce_listings.gallery_image_urls,
      model3dPosterUrl: ecommerce_listings.model_3d_poster_url,
    })
    .from(ecommerce_listings)
    .innerJoin(sku_mappings, eq(sku_mappings.global_sku, ecommerce_listings.global_sku))
    .leftJoin(
      finished_goods_catalog,
      eq(finished_goods_catalog.global_sku, ecommerce_listings.global_sku),
    )
    .where(sql`${ecommerce_listings.archived_at} IS NULL`);

  const activeAddons = await loadActiveAddonsForMedia(db);

  // Feed listing gallery[0] + 3D poster into catalog/family image maps.
  for (const l of listingRows) {
    const key = l.globalSku.trim().toUpperCase();
    const gallery = firstGalleryUrl(l.galleryImageUrls);
    const poster = (l.model3dPosterUrl ?? "").trim() || null;
    const fallback = gallery || poster;
    if (!fallback) continue;
    const already =
      (l.catalogImageUrl ?? "").trim() ||
      productAssetUrls.some((a) => a.sku.trim().toUpperCase() === key);
    if (!already) {
      productAssetUrls.push({ sku: l.globalSku, url: fallback });
    }
  }

  return buildInventoryMediaContext({
    catalog,
    productAssetUrls,
    finishes: finishRows,
    intakeVendorSkus: await loadIntakeVendorSkus(db),
    skuAliases: aliasRows,
    explicitMatches: await loadExplicitKatanaMatches(db),
    activeAddonSkus: activeAddons.skus,
    activeAddonVariantIds: activeAddons.variantIds,
    listings: listingRows.map((l) => ({
      globalSku: l.globalSku,
      wooSku: l.wooSku,
      productName: l.productName,
      storefrontDisplayTitle: l.storefrontDisplayTitle,
      katanaVariantId: l.katanaVariantId,
      miaApproved: readMiaApproval((l.attributes as Record<string, unknown>) ?? {}).approved,
      catalogImageUrl:
        (l.catalogImageUrl ?? "").trim() ||
        firstGalleryUrl(l.galleryImageUrls) ||
        (l.model3dPosterUrl ?? "").trim() ||
        null,
    })),
  });
}

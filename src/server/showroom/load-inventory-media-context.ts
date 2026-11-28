/**
 * DB loader for the pure inventory media resolver (read-only).
 * Loads catalog images, product_assets (for rows still missing an image),
 * finish assets, intake vendor SKUs, sku_aliases and live listings once per call.
 */

import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { getSupabaseUrl } from "@/lib/supabase-env";
import { getDb } from "@/server/db/client";
import {
  ecommerce_finish_assets,
  ecommerce_listings,
  finish_intake,
  finished_goods_catalog,
  product_assets,
  sku_aliases,
  sku_mappings,
} from "@/server/db/schema";
import {
  buildInventoryMediaContext,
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

function isUndefinedTableError(error: unknown): boolean {
  let cur: unknown = error;
  for (let depth = 0; depth < 4 && cur && typeof cur === "object"; depth += 1) {
    if ((cur as { code?: unknown }).code === "42P01") return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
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
    if (isUndefinedTableError(error)) return [];
    throw error;
  }
}

export async function loadInventoryMediaContext(
  rows: readonly InventoryMediaInput[],
): Promise<InventoryMediaContext> {
  const db = getDb();

  const catalog = await db
    .select({
      sku: finished_goods_catalog.global_sku,
      imageUrl: finished_goods_catalog.image_url,
      seoTitle: finished_goods_catalog.seo_title,
    })
    .from(finished_goods_catalog);

  const catalogImageBySku = new Set(
    catalog.filter((c) => c.imageUrl?.trim()).map((c) => c.sku.toUpperCase()),
  );
  const missing = [
    ...new Set(
      rows
        .filter((row) => !(row.imageUrl?.trim() || catalogImageBySku.has(row.sku.toUpperCase())))
        .map((row) => row.sku.trim().toUpperCase())
        .filter(Boolean),
    ),
  ];

  const productAssetUrls: Array<{ sku: string; url: string }> = [];
  if (missing.length > 0) {
    const assets = await db
      .select({ sku: product_assets.global_sku, storagePath: product_assets.storage_path })
      .from(product_assets)
      .where(
        and(
          inArray(sql<string>`upper(${product_assets.global_sku})`, missing),
          eq(product_assets.kind, "primary_image"),
          eq(product_assets.is_current, true),
        ),
      );
    for (const asset of assets) {
      const url = productAssetPublicUrl(asset.storagePath);
      if (url) productAssetUrls.push({ sku: asset.sku, url });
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
      catalogImageUrl: finished_goods_catalog.image_url,
    })
    .from(ecommerce_listings)
    .innerJoin(sku_mappings, eq(sku_mappings.global_sku, ecommerce_listings.global_sku))
    .leftJoin(
      finished_goods_catalog,
      eq(finished_goods_catalog.global_sku, ecommerce_listings.global_sku),
    )
    .where(sql`${ecommerce_listings.archived_at} IS NULL`);

  return buildInventoryMediaContext({
    catalog,
    productAssetUrls,
    finishes: finishRows,
    intakeVendorSkus: await loadIntakeVendorSkus(db),
    skuAliases: aliasRows,
    listings: listingRows,
  });
}

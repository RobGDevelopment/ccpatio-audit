/**
 * Client-safe Hub vs Woo comparison field registry.
 * Keep this module free of DB / next/headers / Woo HTTP imports so
 * `"use client"` portal surfaces can import constants without pulling
 * server-only graphs into the browser bundle.
 */

export type WooHubDiffField =
  | "aluminum_msrp"
  | "sale_price"
  | "storefront_display_title"
  | "marketing_description"
  | "construction_details"
  | "warranty_summary"
  | "seo_title"
  | "seo_description"
  | "subheader_text"
  | "image_url"
  | "gallery_images"
  | "sku"
  | "stock_status"
  | "category_attributes"
  | "dimensions_summary"
  | "model_3d_glb_url"
  | "model_3d_usdz_url"
  | "product_video_url"
  | "acf_meta_summary"
  | "slug"
  | "variations";

/**
 * Canonical Hub vs Woo comparison field registry (completeness gate for tests).
 * Sync direction is the operator-facing SSOT rule for the discrepancy modal.
 */
export const WOO_HUB_COMPARISON_FIELD_SPECS = [
  { field: "aluminum_msrp" as const, wooKey: "regular_price", hubTarget: "ecommerce_listings.aluminum_msrp", sync: "Bidirectional/Choice", ssot: true },
  { field: "sale_price" as const, wooKey: "sale_price", hubTarget: "ecommerce_listings.sale_price", sync: "Bidirectional/Choice", ssot: false },
  { field: "storefront_display_title" as const, wooKey: "name", hubTarget: "ecommerce_listings.storefront_display_title", sync: "Bidirectional/Choice", ssot: false },
  { field: "marketing_description" as const, wooKey: "description", hubTarget: "ecommerce_listings.marketing_description", sync: "Bidirectional/Choice", ssot: false },
  { field: "construction_details" as const, wooKey: "meta:_ccpatio_materials_care", hubTarget: "ecommerce_listings.construction_details", sync: "Bidirectional/Choice", ssot: false },
  { field: "warranty_summary" as const, wooKey: "meta:_ccpatio_warranty", hubTarget: "ecommerce_listings.warranty_term_months / warranty_covers", sync: "Bidirectional/Choice", ssot: false },
  { field: "seo_title" as const, wooKey: "meta:rank_math_title|_ccpatio_seo_title|_yoast_wpseo_title", hubTarget: "ecommerce_listings.seo_title", sync: "Bidirectional/Choice", ssot: false },
  { field: "seo_description" as const, wooKey: "meta:rank_math_description|_ccpatio_seo_description|_yoast_wpseo_metadesc", hubTarget: "ecommerce_listings.seo_description", sync: "Bidirectional/Choice", ssot: false },
  { field: "subheader_text" as const, wooKey: "meta:_ccpatio_subheader_text", hubTarget: "ecommerce_listings.subheader_text", sync: "Bidirectional/Choice", ssot: false },
  { field: "image_url" as const, wooKey: "images[0].src", hubTarget: "finished_goods_catalog.image_url", sync: "Bidirectional/Choice", ssot: false },
  { field: "gallery_images" as const, wooKey: "images[1..]", hubTarget: "ecommerce_listings.gallery_image_urls", sync: "Bidirectional/Choice", ssot: false },
  { field: "sku" as const, wooKey: "sku", hubTarget: "ecommerce_listings.woo_sku / global_sku", sync: "Hub -> Woo", ssot: true },
  { field: "stock_status" as const, wooKey: "stock_status", hubTarget: "finished_goods_catalog.is_web_visible + sku_mappings.sync_to_woo", sync: "Unmapped/Omitted", ssot: false },
  { field: "category_attributes" as const, wooKey: "categories + attributes", hubTarget: "ecommerce_listings.collection_label / drawing_section (display)", sync: "Unmapped/Omitted", ssot: false },
  { field: "dimensions_summary" as const, wooKey: "weight + dimensions", hubTarget: "finished_goods_catalog.overall_*_in / net_weight_lbs", sync: "Bidirectional/Choice", ssot: false },
  { field: "model_3d_glb_url" as const, wooKey: "meta:_ccpatio_glb_url|acf_3d_model_glb_url", hubTarget: "ecommerce_listings.model_3d_glb_url", sync: "Bidirectional/Choice", ssot: false },
  { field: "model_3d_usdz_url" as const, wooKey: "meta:_ccpatio_usdz_url|acf_3d_model_usdz_url", hubTarget: "ecommerce_listings.model_3d_usdz_url", sync: "Bidirectional/Choice", ssot: false },
  { field: "product_video_url" as const, wooKey: "meta:_ccpatio_product_video_url", hubTarget: "ecommerce_listings.product_video_url", sync: "Bidirectional/Choice", ssot: false },
  { field: "acf_meta_summary" as const, wooKey: "meta:acf_* / addon price keys", hubTarget: "MISSING ON HUB (derived from finishes/addons)", sync: "Unmapped/Omitted", ssot: false },
  { field: "slug" as const, wooKey: "slug", hubTarget: "ecommerce_listings.slug", sync: "Bidirectional/Choice", ssot: false },
  { field: "variations" as const, wooKey: "variations[]", hubTarget: "sku_mappings size-family + dims", sync: "Bidirectional/Choice", ssot: false },
] as const;

/**
 * Phase 0c: www.ccpatio.com runs Rank Math; Hub's plugin mirrors `_ccpatio_seo_*` into it.
 * Yoast keys exist only because Hub writes them, so they are the last fallback. Reading order
 * only — outbound pushes still write all three keys. Meta description is never `short_description`.
 */
export const WOO_SEO_TITLE_META_KEYS = ["rank_math_title", "_ccpatio_seo_title", "_yoast_wpseo_title"] as const;
export const WOO_SEO_DESCRIPTION_META_KEYS = [
  "rank_math_description",
  "_ccpatio_seo_description",
  "_yoast_wpseo_metadesc",
] as const;

/** First non-empty string value among `keys`, in priority order. */
export function readWooMetaByPriority(
  meta: ReadonlyArray<{ key?: unknown; value?: unknown } | null | undefined> | null | undefined,
  keys: readonly string[],
): string | null {
  for (const want of keys) {
    for (const row of meta ?? []) {
      if (!row || row.key !== want) continue;
      const value = row.value;
      if (value == null || typeof value === "object") continue;
      const text = String(value).trim();
      if (text) return text;
    }
  }
  return null;
}

export function readWooSeoMeta(
  meta: ReadonlyArray<{ key?: unknown; value?: unknown } | null | undefined> | null | undefined,
): { seoTitle: string | null; seoDescription: string | null } {
  return {
    seoTitle: readWooMetaByPriority(meta, WOO_SEO_TITLE_META_KEYS),
    seoDescription: readWooMetaByPriority(meta, WOO_SEO_DESCRIPTION_META_KEYS),
  };
}

/** Copy / text fields that support Use Woo fill-empty backfill into Hub. */
export const WOO_HUB_TEXT_BACKFILL_FIELDS: ReadonlySet<WooHubDiffField> = new Set([
  "marketing_description",
  "construction_details",
  "warranty_summary",
  "seo_title",
  "seo_description",
  "subheader_text",
  "storefront_display_title",
  "slug",
  "product_video_url",
]);

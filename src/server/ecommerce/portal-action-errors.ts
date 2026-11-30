/**
 * Sanitize Server Action / portal errors before they reach UI toasts or banners.
 * Never leak Drizzle/Postgres "Failed query: insert into …" SQL dumps to operators.
 */

const RAW_DB_ERROR_RE =
  /Failed query:|insert\s+into\s+|update\s+|delete\s+from\s+|select\s+.+\s+from\s+|PostgresError|DrizzleQueryError|params:\s*|\$\d+\s*,\s*\$\d+/i;

export function sanitizePortalActionError(
  raw: unknown,
  fallback = "Something went wrong while saving. Please try again.",
): string {
  const message =
    raw instanceof Error
      ? raw.message
      : typeof raw === "string"
        ? raw
        : fallback;
  const trimmed = message.trim();
  if (!trimmed) return fallback;
  if (RAW_DB_ERROR_RE.test(trimmed) || trimmed.length > 220) {
    if (/logistics_profiles|katana_profiles|catalog_ship_profiles/i.test(trimmed)) {
      return "Could not save shipping profile. Check freight dimensions and try again.";
    }
    if (/ecommerce_storefront_addons/i.test(trimmed)) {
      return "Could not save storefront add-on. Check SKU, price, and archetypes.";
    }
    if (/sku_mappings|sku_aliases/i.test(trimmed)) {
      return "Could not save Katana match. Check the Hub SKU and try again.";
    }
    if (/ecommerce_customer_documents|ecommerce_customer_document_products/i.test(trimmed)) {
      return "Could not save product document. Check the PDF and product assignment, then try again.";
    }
    if (
      /ecommerce_listings|finished_goods_catalog|storefront_listings|storefront_listing_variations/i.test(
        trimmed,
      )
    ) {
      return "Could not mint storefront listing. Check collection, title, and variations, then try again.";
    }
    return fallback;
  }
  return trimmed;
}

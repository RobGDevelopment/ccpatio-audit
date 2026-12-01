/**
 * Sanitize Server Action / portal errors before they reach UI toasts or banners.
 * Never leak Drizzle/Postgres "Failed query: insert into …" SQL dumps to operators.
 */

const RAW_DB_ERROR_RE =
  /Failed query:|insert\s+into\s+|update\s+|delete\s+from\s+|select\s+.+\s+from\s+|PostgresError|DrizzleQueryError|params:\s*|\$\d+\s*,\s*\$\d+/i;

const RAW_ZOD_STACK_RE =
  /ZodError|invalid_type|Required at "|at\s+"[^"]+"\s*$|Expected\s+\w+,\s+received|\[\s*\{\s*"code"\s*:|Validation error:|stack\s*:\s*|^\s*at\s+\S+\s+\(/i;

export type PortalErrorDomain =
  | "generic"
  | "quarantine"
  | "replay"
  | "sync"
  | "catalog";

const DOMAIN_FALLBACKS: Record<PortalErrorDomain, string> = {
  generic: "Something went wrong while saving. Please try again.",
  quarantine:
    "Could not update the held order. Check the SKU mapping, then try again from Sync & Health.",
  replay:
    "Order replay did not complete. Retries will not create duplicates — fix the SKU, then replay again.",
  sync:
    "Catalog sync did not complete. No duplicate products were created. Check the Woo target host and try again.",
  catalog:
    "Could not update the catalog. Check the product details and try again.",
};

function mapDomainHint(trimmed: string, domain: PortalErrorDomain): string | null {
  if (
    /quarantine|held.?order|pending_review|sku.?mismatch|unmapped.?sku/i.test(trimmed) ||
    domain === "quarantine"
  ) {
    if (RAW_DB_ERROR_RE.test(trimmed) || RAW_ZOD_STACK_RE.test(trimmed) || trimmed.length > 220) {
      return DOMAIN_FALLBACKS.quarantine;
    }
  }
  if (
    /replay|re-?verify|inngest.*order|woo.?order.*fail/i.test(trimmed) ||
    domain === "replay"
  ) {
    if (RAW_DB_ERROR_RE.test(trimmed) || RAW_ZOD_STACK_RE.test(trimmed) || trimmed.length > 220) {
      return DOMAIN_FALLBACKS.replay;
    }
  }
  if (
    /staging.?push|certified.?catalog|woo.?sync|swatches.?scales|target.?lock|pre-?flight/i.test(
      trimmed,
    ) ||
    domain === "sync"
  ) {
    if (RAW_DB_ERROR_RE.test(trimmed) || RAW_ZOD_STACK_RE.test(trimmed) || trimmed.length > 220) {
      return DOMAIN_FALLBACKS.sync;
    }
  }
  return null;
}

export function sanitizePortalActionError(
  raw: unknown,
  fallback = DOMAIN_FALLBACKS.generic,
  domain: PortalErrorDomain = "generic",
): string {
  const message =
    raw instanceof Error
      ? raw.message
      : typeof raw === "string"
        ? raw
        : fallback;
  const trimmed = message.trim();
  if (!trimmed) return fallback || DOMAIN_FALLBACKS[domain];

  const domainMapped = mapDomainHint(trimmed, domain);
  if (domainMapped) return domainMapped;

  if (RAW_ZOD_STACK_RE.test(trimmed) && (trimmed.length > 160 || /ZodError|\[\{/.test(trimmed))) {
    return domain === "generic"
      ? "Some fields failed validation. Check required values and try again."
      : DOMAIN_FALLBACKS[domain];
  }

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
    if (/order_quarantine|woo_quarantine|dlq_events/i.test(trimmed)) {
      return DOMAIN_FALLBACKS.quarantine;
    }
    return fallback || DOMAIN_FALLBACKS[domain];
  }
  return trimmed;
}

/** Quarantine / held-order surfaces. */
export function sanitizeQuarantinePortalError(raw: unknown): string {
  return sanitizePortalActionError(raw, DOMAIN_FALLBACKS.quarantine, "quarantine");
}

/** Live order replay surfaces. */
export function sanitizeReplayPortalError(raw: unknown): string {
  return sanitizePortalActionError(raw, DOMAIN_FALLBACKS.replay, "replay");
}

/** Staging push / certified catalog / bulk sync surfaces. */
export function sanitizeSyncPortalError(raw: unknown): string {
  return sanitizePortalActionError(raw, DOMAIN_FALLBACKS.sync, "sync");
}

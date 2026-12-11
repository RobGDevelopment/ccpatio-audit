/**
 * PR #24 / PR #26 — Pure shaping for GET-only LIVE WOO VALUE hydration in the Edit drawer.
 */

export type LiveWooProductHydrateInput = {
  name?: string | null;
  regular_price?: string | number | null;
  status?: string | null;
  type?: string | null;
  variations?: unknown;
  variationCount?: number | null;
};

export type LiveWooProductHydrateView = {
  name: string | null;
  regularPrice: string | null;
  status: string | null;
  variationCount: number;
  loading: boolean;
};

export const LIVE_WOO_NOT_MAPPED = "Not mapped";
export const LIVE_WOO_UNAVAILABLE = "Unavailable";
/** Client-side ceiling so LIVE WOO VALUE never sticks on Loading… forever. */
export const LIVE_WOO_HYDRATE_TIMEOUT_MS = 8_000;

/**
 * Prefer ecommerce_listings.woo_product_id; fall back to sku_mappings when the
 * selected variation row has a null listing-side mapping.
 */
export function resolveDrawerWooProductId(input: {
  listingWooProductId?: number | string | null;
  skuMappingWooProductId?: number | string | null;
}): number | null {
  for (const raw of [input.listingWooProductId, input.skuMappingWooProductId]) {
    if (raw == null || String(raw).trim() === "" || String(raw).trim() === "0") {
      continue;
    }
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return Math.floor(n);
  }
  return null;
}

export function withLiveWooHydrateTimeout<T>(
  promise: Promise<T>,
  ms: number = LIVE_WOO_HYDRATE_TIMEOUT_MS,
): Promise<T | { timedOut: true }> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ timedOut: true }), ms);
    promise
      .then((value) => {
        clearTimeout(timer);
        resolve(value);
      })
      .catch(() => {
        clearTimeout(timer);
        resolve({ timedOut: true });
      });
  });
}

export function formatLiveWooPrice(
  raw: string | number | null | undefined,
): string | null {
  if (raw == null || raw === "") return null;
  const n = typeof raw === "number" ? raw : Number(String(raw).replace(/[^0-9.-]/g, ""));
  if (!Number.isFinite(n)) return String(raw);
  return `$${n.toFixed(2)}`;
}

export function countLiveWooVariations(input: LiveWooProductHydrateInput): number {
  if (typeof input.variationCount === "number" && Number.isFinite(input.variationCount)) {
    return Math.max(0, Math.floor(input.variationCount));
  }
  if (Array.isArray(input.variations)) return input.variations.length;
  return 0;
}

export function shapeLiveWooProductHydrate(
  input: LiveWooProductHydrateInput | null | undefined,
  opts?: { loading?: boolean },
): LiveWooProductHydrateView {
  if (opts?.loading) {
    return {
      name: "Loading…",
      regularPrice: "Loading…",
      status: "Loading…",
      variationCount: 0,
      loading: true,
    };
  }
  if (!input) {
    return {
      name: LIVE_WOO_NOT_MAPPED,
      regularPrice: LIVE_WOO_NOT_MAPPED,
      status: LIVE_WOO_UNAVAILABLE,
      variationCount: 0,
      loading: false,
    };
  }
  const name =
    typeof input.name === "string" && input.name.trim() ? input.name.trim() : null;
  const status =
    typeof input.status === "string" && input.status.trim()
      ? input.status.trim()
      : null;
  return {
    name,
    regularPrice: formatLiveWooPrice(input.regular_price),
    status,
    variationCount: countLiveWooVariations(input),
    loading: false,
  };
}

/** Selected-row MSRP for Customer Storefront Preview (never parent fallback). */
export function bindSelectedRowRetailPrice(input: {
  selectedRetailPrice?: string | null;
  parentRetailPrice?: string | null;
}): string | null {
  const selected = input.selectedRetailPrice?.trim();
  if (selected) return selected;
  return input.parentRetailPrice?.trim() || null;
}

export function bindSelectedRowNetDims(input: {
  selectedNetDims?: string | null;
  parentNetDims?: string | null;
}): string | null {
  const selected = input.selectedNetDims?.trim();
  if (selected) return selected;
  return input.parentNetDims?.trim() || null;
}

export const HUB_MANAGED_BADGE = "Hub Managed";
export const FORBIDDEN_WP_ADMIN_CONFIGURE = "Configure in WP Admin";
/** PR #30 — shown in GHL / Hub product drawer when throw pillows carry pillow_fabric_config. */
export const HUB_MANAGED_PILLOW_FABRIC_BADGE =
  "Hub Managed · Conditional Pillow Fabric Swatches";

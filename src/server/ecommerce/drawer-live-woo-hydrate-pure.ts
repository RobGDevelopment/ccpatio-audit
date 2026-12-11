/**
 * PR #24 — Pure shaping for GET-only LIVE WOO VALUE hydration in the Edit drawer.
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
      name: null,
      regularPrice: null,
      status: null,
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

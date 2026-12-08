/**
 * Molded / third-party / non-cushioned catalog guards.
 * FIN-TJM-* + 3P-* never take Hub Sunbrella/Ultraleather Fabric * or throw-pillow add-ons.
 */

import {
  LARGE_LUMBAR_ADDON_SKU,
  LEGACY_SQUARE_PILLOW_21_ADDON_SKU,
  SMALL_LUMBAR_ADDON_SKU,
  SQUARE_PILLOW_17_ADDON_SKU,
  SQUARE_PILLOW_23_ADDON_SKU,
  WEATHER_PROOF_COVER_ADDON_SKU,
  type AssignedAddonEntry,
} from "@/server/ecommerce/storefront-addons";

const PILLOW_ADDON_SKUS: ReadonlySet<string> = new Set([
  SQUARE_PILLOW_17_ADDON_SKU,
  SQUARE_PILLOW_23_ADDON_SKU,
  LEGACY_SQUARE_PILLOW_21_ADDON_SKU,
  SMALL_LUMBAR_ADDON_SKU,
  LARGE_LUMBAR_ADDON_SKU,
]);

/** Throw-pillow (+ weather-cover) SKUs that must not ride molded Tenjam / 3P listings. */
const UPHOLSTERY_ADDON_SKUS_FOR_MOLDED: ReadonlySet<string> = new Set([
  ...PILLOW_ADDON_SKUS,
  WEATHER_PROOF_COVER_ADDON_SKU,
]);

export function normalizeCatalogSku(sku: string | null | undefined): string {
  return String(sku ?? "")
    .trim()
    .toUpperCase();
}

/**
 * True for Tenjam / third-party molded or non-upholstered catalog SKUs that must
 * never render Hub Fabric * (Sunbrella / Ultraleather) pickers.
 * Umbrella canopy SKUs still match the prefix — they use vendor finishes, not Hub fabric.
 */
export function isMoldedOrThirdPartyNonUpholsteredSku(
  sku: string | null | undefined,
): boolean {
  const s = normalizeCatalogSku(sku);
  if (!s) return false;
  if (s.startsWith("FIN-TJM-") || s.startsWith("3P-")) return true;
  // Parent shells minted as FIN-TJM-…-PARENT
  if (/^FIN-TJM-.+-PARENT$/.test(s) || /^3P-.+-PARENT$/.test(s)) return true;
  return false;
}

export function isThrowPillowAddonSku(addonSku: string | null | undefined): boolean {
  const s = normalizeCatalogSku(addonSku);
  return PILLOW_ADDON_SKUS.has(s) || /^FIN-(?:SQB|LMB|CAB)-MIS-/i.test(s);
}

export function isMoldedForbiddenUpholsteryAddonSku(
  addonSku: string | null | undefined,
): boolean {
  const s = normalizeCatalogSku(addonSku);
  if (!s) return false;
  if (UPHOLSTERY_ADDON_SKUS_FOR_MOLDED.has(s)) return true;
  return isThrowPillowAddonSku(s);
}

/**
 * Drop pillow / weather-cover assignments from molded Tenjam / 3P listings.
 * Preserves umbrella bases and other non-upholstery extras.
 */
export function stripUpholsteryAddonsForMoldedThirdParty(
  sku: string | null | undefined,
  assigned: readonly AssignedAddonEntry[] | null | undefined,
): AssignedAddonEntry[] {
  const rows = Array.isArray(assigned) ? assigned : [];
  if (!isMoldedOrThirdPartyNonUpholsteredSku(sku)) {
    return rows.map((e) => ({ ...e }));
  }
  return rows
    .filter((e) => !isMoldedForbiddenUpholsteryAddonSku(e.addonSku))
    .map((e) => ({ ...e }));
}

/** Surface profile that emits empty fabric + powder/dekton filtered to none. */
export const MOLDED_THIRD_PARTY_SURFACE_PROFILE =
  "Finish / Hardware Only [Heaters, Lamps, Pool]" as const;

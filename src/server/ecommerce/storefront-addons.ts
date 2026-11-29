/**
 * Pure helpers & shared types for Mia's 1-Click Editable Storefront Add-Ons.
 * Safe for both Server Components/Actions and Client Components (no DB/fs imports).
 */

export const STOREFRONT_ADDON_ARCHETYPES = [
  "seating",
  "lounger",
  "dining",
  "table",
  "umbrella",
] as const;

export type StorefrontAddonArchetype = (typeof STOREFRONT_ADDON_ARCHETYPES)[number];

export type StorefrontAddonView = {
  addonSku: string;
  displayName: string;
  description: string;
  priceDelta: number;
  applicableArchetypes: string[];
  katanaVariantId: number | null;
  katanaMatchedSku: string | null;
  katanaMatchedName: string | null;
  imageUrl: string | null;
  isActive: boolean;
  sortOrder: number;
  updatedAt: string;
};

export type AssignedAddonEntry = {
  addonSku: string;
  enabled: boolean;
  priceOverride?: number | null;
};

export type ResolvedStorefrontAddon = {
  addonSku: string;
  label: string;
  description: string;
  priceDelta: number;
  weightLb: number;
  katanaVariantId: number | null;
  katanaSku: string | null;
};

/** Map product archetype / SKU / name onto one of the 5 add-on archetype buckets (or null for standalone pillows). */
export function normalizeArchetypeForAddons(
  archetype: string | null | undefined,
  globalSku?: string | null,
  productName?: string | null,
): StorefrontAddonArchetype | null {
  const sku = (globalSku ?? "").trim().toUpperCase();
  const name = (productName ?? "").trim();
  if (/^FIN-(CAB|SQB|LMB)-/i.test(sku) || /\bpillow\b/i.test(name)) {
    return null;
  }
  const raw = (archetype ?? "").trim().toLowerCase();
  if (raw === "sectional" || raw === "daybed" || raw === "swing" || raw === "seating") {
    return "seating";
  }
  if (raw === "lounger") return "lounger";
  if (raw === "dining") return "dining";
  if (raw === "table" || raw === "fire_table") return "table";
  if (raw === "umbrella") return "umbrella";
  if (/umbrella/i.test(name) || /-UMB\b/i.test(sku)) return "umbrella";
  if (/lounger|chaise|daybed/i.test(name)) return "lounger";
  if (/dining/i.test(name) && /chair|stool/i.test(name)) return "dining";
  if (/table|fire\s*pit/i.test(name)) return "table";
  if (/sofa|loveseat|sectional|chair|ottoman|bench|swing|barstool/i.test(name)) return "seating";
  return null;
}

/** Deterministic parcel weight (lb) used when Woo shipping quotes include physical add-ons. */
export function estimateAddonWeightLb(addonSku: string): number {
  const upper = addonSku.trim().toUpperCase();
  if (upper === "ADD-QDR-COR") return 0;
  if (upper === "ADD-UMB-BAS") return 55;
  if (upper === "ADD-PRO-COV") return 8;
  if (/^FIN-(SQB|LMB|CAB)-/.test(upper)) return 4;
  return 5;
}

/** Compute default enabled add-ons for a product based on its archetype. */
export function computeDefaultAssignedAddons(
  input: { archetype?: string | null; globalSku?: string | null; productName?: string | null },
  catalogAddons: readonly StorefrontAddonView[],
): AssignedAddonEntry[] {
  const norm = normalizeArchetypeForAddons(input.archetype, input.globalSku, input.productName);
  if (!norm) return [];
  return [...catalogAddons]
    .filter((a) => a.isActive && a.applicableArchetypes.includes(norm))
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((a) => ({ addonSku: a.addonSku, enabled: true, priceOverride: null }));
}

/** Merge catalog add-ons + per-listing assigned_addons (respecting custom price overrides). */
export function resolveListingStorefrontAddons(
  assignedAddons: readonly AssignedAddonEntry[] | null | undefined,
  catalogAddons: readonly StorefrontAddonView[],
): ResolvedStorefrontAddon[] {
  const catalogBySku = new Map(
    catalogAddons
      .filter((a) => a.isActive)
      .map((a) => [a.addonSku.trim().toUpperCase(), a] as const),
  );
  const out: Array<ResolvedStorefrontAddon & { sortOrder: number }> = [];
  const seen = new Set<string>();
  for (const entry of assignedAddons ?? []) {
    if (!entry || entry.enabled !== true) continue;
    const key = String(entry.addonSku ?? "").trim().toUpperCase();
    if (!key || seen.has(key)) continue;
    const addon = catalogBySku.get(key);
    if (!addon) continue;
    seen.add(key);
    const overrideNum =
      entry.priceOverride != null && entry.priceOverride !== undefined
        ? Number(entry.priceOverride)
        : NaN;
    const priceDelta =
      Number.isFinite(overrideNum) && overrideNum >= 0
        ? Math.round(overrideNum * 100) / 100
        : Math.round(addon.priceDelta * 100) / 100;
    out.push({
      addonSku: addon.addonSku,
      label: addon.displayName,
      description: addon.description,
      priceDelta,
      weightLb: estimateAddonWeightLb(addon.addonSku),
      katanaVariantId: addon.katanaVariantId ?? null,
      katanaSku: addon.katanaMatchedSku ?? addon.addonSku,
      sortOrder: addon.sortOrder,
    });
  }
  out.sort((a, b) => a.sortOrder - b.sortOrder || a.addonSku.localeCompare(b.addonSku));
  return out.map(({ sortOrder: _sortOrder, ...rest }) => rest);
}

/** Bulk-enable an add-on on a product without wiping existing selections or custom price overrides. */
export function mergeAssignedAddonsForBulkApply(
  existing: readonly AssignedAddonEntry[] | null | undefined,
  addonSku: string,
): AssignedAddonEntry[] {
  const targetSku = addonSku.trim().toUpperCase();
  const list = Array.isArray(existing) ? existing.map((e) => ({ ...e })) : [];
  const idx = list.findIndex((e) => e.addonSku.trim().toUpperCase() === targetSku);
  if (idx >= 0) {
    list[idx] = { ...list[idx]!, enabled: true };
  } else {
    list.push({ addonSku: targetSku, enabled: true, priceOverride: null });
  }
  return list;
}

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

export const STOREFRONT_ADDON_PRICING_MODES = ["flat", "per_arm"] as const;
export type StorefrontAddonPricingMode = (typeof STOREFRONT_ADDON_PRICING_MODES)[number];

/** Canonical Ironwood Accents add-on (Katana SO SKU) — unit price $100 × arm count. */
export const IRONWOOD_ACCENTS_ADDON_SKU = "FIN-ESY-MIS-ADDIRONWOOD";
export const IRONWOOD_ACCENTS_UNIT_PRICE_USD = 100;

/** Slide Table Upgrade — flat optional add-on. */
export const SLIDE_TABLE_UPGRADE_ADDON_SKU = "ADD-SLD-TBL";
export const SLIDE_TABLE_UPGRADE_PRICE_USD = 250;

/** Day-1 lumbar throw pillows (Small 12×22 + Large 12×24). */
export const SMALL_LUMBAR_ADDON_SKU = "FIN-LMB-MIS-12X22";
export const LARGE_LUMBAR_ADDON_SKU = "FIN-LMB-MIS-12X24";
export const LARGE_LUMBAR_ADDON_PRICE_USD = 90;

/** Taylor Chair with Arms — Ironwood Accents enabled via migration 0072. */
export const TAYLOR_CHAIR_WITH_ARMS_SKU = "FIN-TAY-DIN-CHA-24X23";
export const TAYLOR_CHAIR_ARMLESS_SKU = "FIN-TAY-DIN-CHA-19X23";

/** Opt-in add-ons: available for assignment but never auto-enabled by archetype defaults. */
const OPT_IN_ONLY_ADDON_SKUS = new Set<string>([
  IRONWOOD_ACCENTS_ADDON_SKU,
  SLIDE_TABLE_UPGRADE_ADDON_SKU,
  "ADD-IRN-ACC",
]);

/**
 * Retired storefront add-ons (migration 0073). Never appear in portal menus,
 * archetype defaults, or `_ccpatio_addons_json` even if stale DB rows linger.
 */
export const REMOVED_STOREFRONT_ADDON_SKUS = new Set<string>(["ADD-QDR-COR"]);

export function isRemovedStorefrontAddon(addonSku: string): boolean {
  return REMOVED_STOREFRONT_ADDON_SKUS.has(addonSku.trim().toUpperCase());
}

export type StorefrontAddonView = {
  addonSku: string;
  displayName: string;
  description: string;
  priceDelta: number;
  /** Unit pricing mode. `per_arm` multiplies unit price by product arm count at resolve time. Defaults to flat / SKU heuristic when omitted. */
  pricingMode?: StorefrontAddonPricingMode;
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
  /** Line total charged on the storefront (unit × qty for per_arm). */
  priceDelta: number;
  /** Catalog / override unit price before qty multiply. */
  unitPrice: number;
  /** 1 for flat; arm count for per_arm. */
  qty: number;
  pricingMode: StorefrontAddonPricingMode;
  weightLb: number;
  katanaVariantId: number | null;
  katanaSku: string | null;
};

export type ResolveAddonContext = {
  globalSku?: string | null;
  /** Explicit arm count override; when omitted, derived from `globalSku` when possible. */
  armCount?: number | null;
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

/**
 * Arm count from Hub / factory SKU grammar (aligned with level2-bom):
 *   ARMLESS / NOARM / -ARM- / token A → 0
 *   LS / RS / LAF / RAF → 1
 *   else → 2
 */
export function armCountForAddonPricing(sku: string | null | undefined): number {
  const n = String(sku ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!n) return 0;
  // Ottomans / pillows never carry arms (Ironwood / per_arm must stay $0).
  if (/-OTT(?:-|$)/.test(n) || /^FIN-(CAB|SQB|LMB)-/.test(n)) return 0;
  // Taylor armless dining chair sibling (19×23) vs with-arms (24×23).
  if (n === TAYLOR_CHAIR_ARMLESS_SKU || n.endsWith("-DIN-CHA-19X23")) return 0;
  if (n.includes("ARMLESS") || n.includes("NOARM") || n.includes("-ARM-")) return 0;
  const tokens = n.split("-").filter(Boolean);
  const role = new Set(["FRAME", "BASE", "TOP", "CUSH", "CUSHION", "FABRIC", "POWDER"]);
  const meaningful = tokens.filter((t) => !role.has(t));
  if (meaningful.includes("A") || meaningful.includes("NOARM")) return 0;
  if (meaningful.some((t) => t === "LS" || t === "RS" || t === "LAF" || t === "RAF")) return 1;
  return 2;
}

/** True when Ironwood Accents is a sensible opt-in for this product (has arms). */
export function productSupportsIronwoodAccents(
  globalSku?: string | null,
  productName?: string | null,
): boolean {
  const sku = String(globalSku ?? "")
    .trim()
    .toUpperCase();
  const name = String(productName ?? "").trim();
  if (!sku && !name) return false;
  if (/-OTT(?:-|$)/.test(sku) || /\bottoman\b/i.test(name)) return false;
  if (armCountForAddonPricing(sku) <= 0) return false;
  if (/\barmless\b/i.test(name) && !/\bw(?:ith)?\/?\s*arms?\b/i.test(name)) return false;
  return true;
}

export function normalizePricingMode(
  raw: string | null | undefined,
  addonSku?: string | null,
): StorefrontAddonPricingMode {
  const mode = String(raw ?? "")
    .trim()
    .toLowerCase();
  if (mode === "per_arm" || mode === "flat") return mode;
  const sku = String(addonSku ?? "")
    .trim()
    .toUpperCase();
  if (sku === IRONWOOD_ACCENTS_ADDON_SKU || sku === "ADD-IRN-ACC") return "per_arm";
  return "flat";
}

export function isOptInOnlyAddon(addonSku: string): boolean {
  return OPT_IN_ONLY_ADDON_SKUS.has(addonSku.trim().toUpperCase());
}

/** Compute line total for an add-on given unit price + pricing mode + arm count. */
export function computeAddonLinePrice(input: {
  unitPrice: number;
  pricingMode: StorefrontAddonPricingMode;
  armCount: number;
}): { unitPrice: number; qty: number; priceDelta: number } {
  const unitPrice = Math.round(Math.max(0, Number(input.unitPrice) || 0) * 100) / 100;
  if (input.pricingMode === "per_arm") {
    const qty = Math.max(0, Math.floor(Number(input.armCount) || 0));
    return {
      unitPrice,
      qty,
      priceDelta: Math.round(unitPrice * qty * 100) / 100,
    };
  }
  return { unitPrice, qty: 1, priceDelta: unitPrice };
}

/** Operator-facing price suffix, e.g. "(+$100.00 / arm)" or "(+$250.00)". */
export function formatAddonPriceLabel(
  unitPrice: number,
  pricingMode: StorefrontAddonPricingMode,
): string {
  const dollars = `+$${unitPrice.toFixed(2)}`;
  if (pricingMode === "per_arm") return `(${dollars} / arm)`;
  return `(${dollars})`;
}

/** Deterministic parcel weight (lb) used when Woo shipping quotes include physical add-ons. */
export function estimateAddonWeightLb(addonSku: string): number {
  const upper = addonSku.trim().toUpperCase();
  if (upper === "ADD-UMB-BAS") return 55;
  if (upper === "ADD-PRO-COV") return 8;
  if (upper === IRONWOOD_ACCENTS_ADDON_SKU || upper === "ADD-IRN-ACC") return 3;
  if (upper === SLIDE_TABLE_UPGRADE_ADDON_SKU) return 12;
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
    .filter(
      (a) =>
        a.isActive &&
        !isRemovedStorefrontAddon(a.addonSku) &&
        a.applicableArchetypes.includes(norm) &&
        !isOptInOnlyAddon(a.addonSku),
    )
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((a) => ({ addonSku: a.addonSku, enabled: true, priceOverride: null }));
}

/** Merge catalog add-ons + per-listing assigned_addons (respecting custom price overrides). */
export function resolveListingStorefrontAddons(
  assignedAddons: readonly AssignedAddonEntry[] | null | undefined,
  catalogAddons: readonly StorefrontAddonView[],
  context?: ResolveAddonContext,
): ResolvedStorefrontAddon[] {
  const catalogBySku = new Map(
    catalogAddons
      .filter((a) => a.isActive && !isRemovedStorefrontAddon(a.addonSku))
      .map((a) => [a.addonSku.trim().toUpperCase(), a] as const),
  );
  const armCount =
    context?.armCount != null && Number.isFinite(Number(context.armCount))
      ? Math.max(0, Math.floor(Number(context.armCount)))
      : armCountForAddonPricing(context?.globalSku);
  const out: Array<ResolvedStorefrontAddon & { sortOrder: number }> = [];
  const seen = new Set<string>();
  for (const entry of assignedAddons ?? []) {
    if (!entry || entry.enabled !== true) continue;
    const key = String(entry.addonSku ?? "").trim().toUpperCase();
    if (!key || seen.has(key) || isRemovedStorefrontAddon(key)) continue;
    const addon = catalogBySku.get(key);
    if (!addon) continue;
    seen.add(key);
    const pricingMode = normalizePricingMode(addon.pricingMode, addon.addonSku);
    const overrideNum =
      entry.priceOverride != null && entry.priceOverride !== undefined
        ? Number(entry.priceOverride)
        : NaN;
    // Override is always a line total (operator-entered), never re-multiplied by arms.
    if (Number.isFinite(overrideNum) && overrideNum >= 0) {
      const line = Math.round(overrideNum * 100) / 100;
      out.push({
        addonSku: addon.addonSku,
        label: addon.displayName,
        description: addon.description,
        priceDelta: line,
        unitPrice: line,
        qty: 1,
        pricingMode,
        weightLb: estimateAddonWeightLb(addon.addonSku),
        katanaVariantId: addon.katanaVariantId ?? null,
        katanaSku: addon.katanaMatchedSku ?? addon.addonSku,
        sortOrder: addon.sortOrder,
      });
      continue;
    }
    const priced = computeAddonLinePrice({
      unitPrice: addon.priceDelta,
      pricingMode,
      armCount,
    });
    out.push({
      addonSku: addon.addonSku,
      label: addon.displayName,
      description: addon.description,
      priceDelta: priced.priceDelta,
      unitPrice: priced.unitPrice,
      qty: priced.qty,
      pricingMode,
      weightLb: estimateAddonWeightLb(addon.addonSku),
      katanaVariantId: addon.katanaVariantId ?? null,
      katanaSku: addon.katanaMatchedSku ?? addon.addonSku,
      sortOrder: addon.sortOrder,
    });
  }
  out.sort((a, b) => a.sortOrder - b.sortOrder || a.addonSku.localeCompare(b.addonSku));
  return out.map(({ sortOrder: _sortOrder, ...rest }) => rest);
}

/**
 * Woo feed / plugin payload shape for resolved add-ons.
 * `per_arm` always serializes `priceDelta === unitPrice` so the WP plugin can
 * multiply by the selected variation's arm count (variable families stay correct).
 */
export function serializeAddonsForWooFeed(
  addons: readonly ResolvedStorefrontAddon[],
): Array<ResolvedStorefrontAddon & { pricingMode: StorefrontAddonPricingMode }> {
  return addons.map((a) => {
    if (a.pricingMode === "per_arm") {
      const unit = Math.round(Math.max(0, Number(a.unitPrice) || 0) * 100) / 100;
      return {
        ...a,
        unitPrice: unit,
        priceDelta: unit,
        qty: 1,
        pricingMode: "per_arm" as const,
      };
    }
    return { ...a, pricingMode: a.pricingMode ?? "flat" };
  });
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

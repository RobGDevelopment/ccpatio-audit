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

/** Flat Ironwood Frame Upgrade ($200) — matches legacy website ironwood_price upgrade. */
export const IRONWOOD_FRAME_UPGRADE_ADDON_SKU = "ADDON-IRONWOOD-UPGRADE";
export const IRONWOOD_FRAME_UPGRADE_PRICE_USD = 200;
export const IRONWOOD_FRAME_UPGRADE_DISPLAY_NAME = "Ironwood Frame Upgrade";

/** Flat Dekton Sidearm Upgrade ($300) — matches legacy website dekton_sidearm_price upgrade (requires Dekton finish). */
export const DEKTON_SIDEARM_UPGRADE_ADDON_SKU = "ADDON-DEKTON-SIDEARM";
export const DEKTON_SIDEARM_UPGRADE_PRICE_USD = 300;
export const DEKTON_SIDEARM_UPGRADE_DISPLAY_NAME = "Dekton Sidearm Upgrade";

/** Welded Slide Table 12"×30" — flat optional add-on (requires Dekton finish). */
export const SLIDE_TABLE_UPGRADE_ADDON_SKU = "ADD-SLD-TBL";
export const SLIDE_TABLE_UPGRADE_PRICE_USD = 500;
export const SLIDE_TABLE_DISPLAY_NAME = 'Welded Slide Table (12"×30")';

/** Welded Dekton Side Arm 8" Wide — $300 per side (requires Dekton finish). */
export const DEKTON_SIDE_ARM_ADDON_SKU = "FIN-ESY-MIS-DKT-SIDEARM";
export const DEKTON_SIDE_ARM_UNIT_PRICE_USD = 300;
export const DEKTON_SIDE_ARM_DISPLAY_NAME = 'Welded Dekton Side Arm (8" Wide)';

/** Weather-Proof / All-Weather Protective Furniture Cover — flat optional add-on. */
export const WEATHER_PROOF_COVER_ADDON_SKU = "ADD-PRO-COV";
export const WEATHER_PROOF_COVER_PRICE_USD = 250;
export const WEATHER_PROOF_COVER_DISPLAY_NAME = "All-Weather Protective Furniture Cover";

/** Square throw pillows (17×17 replaces retired 21×21; 23×23 stays). */
export const SQUARE_PILLOW_17_ADDON_SKU = "FIN-SQB-MIS-17X17";
export const SQUARE_PILLOW_17_PRICE_USD = 85;
export const SQUARE_PILLOW_23_ADDON_SKU = "FIN-SQB-MIS-23X23";
export const SQUARE_PILLOW_23_PRICE_USD = 95;
/** Legacy Day-1 square pillow SKU — permanently retired by migration 0074. */
export const LEGACY_SQUARE_PILLOW_21_ADDON_SKU = "FIN-SQB-MIS-21X21";

/** Day-1 lumbar throw pillows (Small 12×22 + Large 12×24). */
export const SMALL_LUMBAR_ADDON_SKU = "FIN-LMB-MIS-12X22";
export const SMALL_LUMBAR_PRICE_USD = 75;
export const LARGE_LUMBAR_ADDON_SKU = "FIN-LMB-MIS-12X24";
export const LARGE_LUMBAR_ADDON_PRICE_USD = 90;

/** Phase A2 — legacy top checkboxes migrated into Hub `_ccpatio_addons_json`. */
export const CASTERS_ADDON_SKU = "FIN-ESY-CHS";
export const CASTERS_PRICE_USD = 200;
export const CASTERS_DISPLAY_NAME = "Casters";
export const CASTERS_VERBATIM_DESCRIPTION =
  "Add wheels to the back of the frame";

export const ARMS_ADDON_SKU = "FIN-ESY-MIS-ARMS";
export const ARMS_PRICE_USD = 200;
export const ARMS_DISPLAY_NAME = "Arms";
export const ARMS_VERBATIM_DESCRIPTION = "Add metal arms";

/** Flat $200 Ironwood accents on chaise metal arms — contingent on Arms checked. */
export const IRONWOOD_ARMS_ACCENTS_ADDON_SKU = IRONWOOD_FRAME_UPGRADE_ADDON_SKU;
export const IRONWOOD_ARMS_ACCENTS_PRICE_USD = 200;
export const IRONWOOD_ARMS_ACCENTS_DISPLAY_NAME = "Ironwood";
export const IRONWOOD_ARMS_ACCENTS_VERBATIM_DESCRIPTION =
  "Add ironwood accents to the metal arms (must be oiled 1-2 times per year for longevity)";

/** Headrest fabric swatch selector for Single & Double Chaise Lounges. */
export const HEADREST_FABRIC_ADDON_SKU = "ADDON-HEADREST-FABRIC";
export const HEADREST_FABRIC_DISPLAY_NAME = "Headrest Fabric";
export const HEADREST_FABRIC_VERBATIM_DESCRIPTION =
  "Choose a fabric for the chaise headrest cushion";

/** Phase-2-ready fuel selector for Fire Pit / Fire Pit Dining Table families. */
export const FUEL_TYPE_ADDON_SKU = "ADDON-FUEL-TYPE";
export const FUEL_TYPE_DISPLAY_NAME = "Fuel Type";
export const FUEL_TYPE_OPTIONS = ["Propane", "Natural Gas"] as const;

export const FLY_TABLE_VERBATIM_DESCRIPTION =
  "Add a removable side table with metal hooks and custom Dekton surface";

export const DEKTON_SIDEARM_VERBATIM_DESCRIPTION =
  "Convert one of your metal arms to a custom side table with Dekton insert";

/** SKUs that require Arms to be checked before Ironwood can stay selected. */
export const IRONWOOD_REQUIRES_ARMS_ADDON_SKUS = new Set<string>([
  IRONWOOD_FRAME_UPGRADE_ADDON_SKU,
  IRONWOOD_ACCENTS_ADDON_SKU,
]);

/**
 * Structural single-set frame add-ons: checkbox only on the PDP (never a QTY
 * stepper). Pillows / covers keep 1–6 qty. Hard-coded SKUs also protect legacy
 * `_ccpatio_addons_json` rows that predate `allowQuantity` / `maxQty`.
 */
export const SINGLE_QTY_STRUCTURAL_ADDON_SKUS = new Set<string>([
  ARMS_ADDON_SKU,
  CASTERS_ADDON_SKU,
  IRONWOOD_FRAME_UPGRADE_ADDON_SKU,
  HEADREST_FABRIC_ADDON_SKU,
  FUEL_TYPE_ADDON_SKU,
]);

export function isSingleQtyStructuralAddon(addonSku: string): boolean {
  return SINGLE_QTY_STRUCTURAL_ADDON_SKUS.has(
    canonicalizeStorefrontAddonSku(addonSku),
  );
}

export const FLY_TABLE_ADDON_SKU = "FIN-OCN-TAB-34X12";
/** Verbatim Mia 12/10 price — never $480. */
export const FLY_TABLE_PRICE_USD = 500;
export const FLY_TABLE_DISPLAY_NAME = "Fly Table";

export const FLY_TABLE_13X30_ADDON_SKU = "FIN-OCN-TAB-13X30";
export const FLY_TABLE_13X30_PRICE_USD = 490;
export const FLY_TABLE_13X30_DISPLAY_NAME = 'Fly Table 13" × 30"';

export const FLY_TABLE_12X36_ADDON_SKU = "FIN-ESY-MIS-FLYTBL-12X36-WLD";
export const FLY_TABLE_12X36_PRICE_USD = 550;
export const FLY_TABLE_12X36_DISPLAY_NAME = 'Fly Table 12" × 36" (welded on back)';

export const FLY_TABLE_12X48_ADDON_SKU = "FIN-ESY-MIS-FLYTBL-12X48-WLD";
export const FLY_TABLE_12X48_PRICE_USD = 600;
export const FLY_TABLE_12X48_DISPLAY_NAME = 'Fly Table 12" × 48" (welded on back)';

/** Daybed welded fly table — requires Dekton finish when selected. */
export const FLY_TABLE_15X30_ADDON_SKU = "FIN-ESY-MIS-FLYTBL-15X30";
export const FLY_TABLE_15X30_PRICE_USD = 500;
export const FLY_TABLE_15X30_DISPLAY_NAME = 'Fly Table 15" × 30"';

export const UMBRELLA_HOLDER_ADDON_SKU = "FIN-ESY-MIS-UMBHOLDER";
export const UMBRELLA_HOLDER_PRICE_USD = 90;
export const UMBRELLA_HOLDER_DISPLAY_NAME = "Umbrella Holder";

/** Audit cover price bands for Online Products Optional Add-Ons. */
export const COVER_PRICE_OVERRIDE_USD = {
  swivel: 170,
  standard: 185,
  corner: 235,
  daybed: 375,
} as const;

/** Taylor Chair with Arms — Ironwood Accents enabled via migration 0072. */
export const TAYLOR_CHAIR_WITH_ARMS_SKU = "FIN-TAY-DIN-CHA-24X23";
export const TAYLOR_CHAIR_ARMLESS_SKU = "FIN-TAY-DIN-CHA-19X23";

/** Opt-in add-ons: available for assignment but never auto-enabled by archetype defaults. */
const OPT_IN_ONLY_ADDON_SKUS = new Set<string>([
  IRONWOOD_ACCENTS_ADDON_SKU,
  IRONWOOD_FRAME_UPGRADE_ADDON_SKU,
  DEKTON_SIDEARM_UPGRADE_ADDON_SKU,
  SLIDE_TABLE_UPGRADE_ADDON_SKU,
  DEKTON_SIDE_ARM_ADDON_SKU,
  "ADD-IRN-ACC",
  CASTERS_ADDON_SKU,
  ARMS_ADDON_SKU,
  FLY_TABLE_ADDON_SKU,
  FLY_TABLE_13X30_ADDON_SKU,
  FLY_TABLE_12X36_ADDON_SKU,
  FLY_TABLE_12X48_ADDON_SKU,
  FLY_TABLE_15X30_ADDON_SKU,
  UMBRELLA_HOLDER_ADDON_SKU,
]);

/**
 * Add-ons that require a Dekton finish selection at checkout when toggled on.
 * Welded Slide Table + Welded Dekton Side Arm + Dekton Sidearm Upgrade + Daybed Fly Table need stone color/finish.
 */
const DEKTON_FINISH_REQUIRED_ADDON_SKUS = new Set<string>([
  SLIDE_TABLE_UPGRADE_ADDON_SKU,
  DEKTON_SIDE_ARM_ADDON_SKU,
  DEKTON_SIDEARM_UPGRADE_ADDON_SKU,
  FLY_TABLE_15X30_ADDON_SKU,
]);

/**
 * Retired storefront add-ons (migrations 0073–0074). Never appear in portal menus,
 * archetype defaults, or `_ccpatio_addons_json` even if stale DB rows linger.
 */
export const REMOVED_STOREFRONT_ADDON_SKUS = new Set<string>([
  "ADD-QDR-COR",
  LEGACY_SQUARE_PILLOW_21_ADDON_SKU,
]);

/** Rewrite retired addon SKUs found in assigned_addons JSON → canonical replacements. */
/**
 * Legacy / family-prefixed pillow SKUs collapse onto Mia's canonical add-on SKUs
 * so a product never renders two identical "17\" × 17\" Square Throw Pillow" boxes.
 */
export const STOREFRONT_ADDON_SKU_ALIASES: Readonly<Record<string, string>> = {
  [LEGACY_SQUARE_PILLOW_21_ADDON_SKU]: SQUARE_PILLOW_17_ADDON_SKU,
  "FIN-BRV-MIS-17": SQUARE_PILLOW_17_ADDON_SKU,
  "FIN-CAB-MIS-17X17": SQUARE_PILLOW_17_ADDON_SKU,
  "FIN-BRV-MIS-23": SQUARE_PILLOW_23_ADDON_SKU,
  "FIN-CAB-MIS-23X23": SQUARE_PILLOW_23_ADDON_SKU,
  "FIN-BRV-MIS-12X24": SMALL_LUMBAR_ADDON_SKU,
  "FIN-CAB-MIS-12X24": SMALL_LUMBAR_ADDON_SKU,
  "FIN-BRV-MIS-12X22": SMALL_LUMBAR_ADDON_SKU,
};

export function isRemovedStorefrontAddon(addonSku: string): boolean {
  return REMOVED_STOREFRONT_ADDON_SKUS.has(addonSku.trim().toUpperCase());
}

/** Canonicalize a portal/feed addon SKU (alias map + trim/upper). */
export function canonicalizeStorefrontAddonSku(addonSku: string): string {
  const key = addonSku.trim().toUpperCase();
  return STOREFRONT_ADDON_SKU_ALIASES[key] ?? key;
}

export function addonRequiresDektonFinish(addonSku: string): boolean {
  return DEKTON_FINISH_REQUIRED_ADDON_SKUS.has(canonicalizeStorefrontAddonSku(addonSku));
}

const DEKTON_SIDEARM_SORT_SKUS = new Set<string>([
  DEKTON_SIDEARM_UPGRADE_ADDON_SKU,
  DEKTON_SIDE_ARM_ADDON_SKU,
  SLIDE_TABLE_UPGRADE_ADDON_SKU,
]);

const FLY_TABLE_SORT_SKUS = new Set<string>([
  FLY_TABLE_ADDON_SKU,
  FLY_TABLE_13X30_ADDON_SKU,
  FLY_TABLE_12X36_ADDON_SKU,
  FLY_TABLE_12X48_ADDON_SKU,
  FLY_TABLE_15X30_ADDON_SKU,
]);

const PILLOW_SOFT_SORT_SKUS = new Set<string>([
  SQUARE_PILLOW_17_ADDON_SKU,
  SQUARE_PILLOW_23_ADDON_SKU,
  SMALL_LUMBAR_ADDON_SKU,
  LARGE_LUMBAR_ADDON_SKU,
  WEATHER_PROOF_COVER_ADDON_SKU,
]);

/**
 * Deterministic storefront add-on rank:
 * Arms → Ironwood → Casters → Dekton Sidearm → Fly Table → other structural → pillows/soft.
 * Lower rank sorts first. Tie-break by SKU / size / price at call sites.
 */
export function storefrontAddonSortRank(sku: string): number {
  const key = canonicalizeStorefrontAddonSku(sku);
  if (key === ARMS_ADDON_SKU) return 10;
  if (
    key === IRONWOOD_FRAME_UPGRADE_ADDON_SKU ||
    key === IRONWOOD_ACCENTS_ADDON_SKU
  ) {
    return key === IRONWOOD_FRAME_UPGRADE_ADDON_SKU ? 20 : 21;
  }
  if (key === CASTERS_ADDON_SKU) return 30;
  if (DEKTON_SIDEARM_SORT_SKUS.has(key)) return 40;
  if (FLY_TABLE_SORT_SKUS.has(key)) return 50;
  if (PILLOW_SOFT_SORT_SKUS.has(key) || /PILLOW|LUMBAR|SQB|LMB|COV/i.test(key)) {
    return 70;
  }
  return 60;
}

function pillowSoftTieBreak(sku: string): number {
  const key = canonicalizeStorefrontAddonSku(sku);
  // Size preference: larger square first is historical; lumbar after squares; cover last.
  if (key === SQUARE_PILLOW_23_ADDON_SKU) return 1;
  if (key === SQUARE_PILLOW_17_ADDON_SKU) return 2;
  if (key === SMALL_LUMBAR_ADDON_SKU) return 3;
  if (key === LARGE_LUMBAR_ADDON_SKU) return 4;
  if (key === WEATHER_PROOF_COVER_ADDON_SKU) return 9;
  return 5;
}

export function compareStorefrontAddonSkus(aSku: string, bSku: string): number {
  const ra = storefrontAddonSortRank(aSku);
  const rb = storefrontAddonSortRank(bSku);
  if (ra !== rb) return ra - rb;
  if (ra >= 70) {
    const ta = pillowSoftTieBreak(aSku);
    const tb = pillowSoftTieBreak(bSku);
    if (ta !== tb) return ta - tb;
  }
  return canonicalizeStorefrontAddonSku(aSku).localeCompare(
    canonicalizeStorefrontAddonSku(bSku),
  );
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
  /** Optional storefront add-on .glb / .usdz URLs (Hub SSOT → pull feed). */
  model3dGlbUrl?: string | null;
  model3dUsdzUrl?: string | null;
  isActive: boolean;
  sortOrder: number;
  updatedAt: string;
};

export type AssignedAddonEntry = {
  addonSku: string;
  enabled: boolean;
  priceOverride?: number | null;
  /**
   * Optional required choice list (e.g. Cover Color `["Gray","Tan"]`).
   * Inert while `enabled: false`; Wave 3A protective covers use this.
   */
  options?: string[] | null;
  /** Label for the required choice control (e.g. "Cover Color"). */
  requiredChoiceLabel?: string | null;
  /** Optional QBO Item SKU for the specific cover template / color SKU. */
  qboItemSku?: string | null;
  /**
   * Phase 5.1: optional operator display order (0-based) for the storefront
   * add-on list. Stored inside the existing `assigned_addons` JSONB (no DDL).
   * When no entry defines it, ordering falls back to `compareStorefrontAddonSkus`.
   */
  position?: number;
};

function normalizeAddonPosition(raw: unknown): number | undefined {
  if (raw == null || raw === "") return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Math.floor(n);
}

/** True when at least one entry carries an operator `position`. */
export function assignedAddonsHavePosition(
  entries: ReadonlyArray<{ position?: number | null }> | null | undefined,
): boolean {
  return (entries ?? []).some((e) => normalizeAddonPosition(e?.position) !== undefined);
}

/**
 * Comparator used by the Hub resolver and the Woo feed serializer: by `position`
 * when `usePosition` (entries without one sort after positioned ones), then by
 * the canonical storefront rank so ties and legacy rows stay deterministic.
 */
export function compareAddonsByPositionThenSku(
  a: { addonSku: string; position?: number | null },
  b: { addonSku: string; position?: number | null },
  usePosition: boolean,
): number {
  if (usePosition) {
    const pa = normalizeAddonPosition(a.position) ?? Number.POSITIVE_INFINITY;
    const pb = normalizeAddonPosition(b.position) ?? Number.POSITIVE_INFINITY;
    if (pa !== pb) return pa < pb ? -1 : 1;
  }
  return compareStorefrontAddonSkus(a.addonSku, b.addonSku);
}

/** Assigned entries in storefront display order (position when defined, else canonical). */
export function sortAssignedAddonEntries(
  entries: readonly AssignedAddonEntry[] | null | undefined,
): AssignedAddonEntry[] {
  const list = [...(entries ?? [])];
  const usePosition = assignedAddonsHavePosition(list);
  return list.sort((a, b) => compareAddonsByPositionThenSku(a, b, usePosition));
}

/**
 * Move one ENABLED add-on up or down in storefront order and re-number every
 * entry's `position` (enabled entries first in display order, disabled after).
 * Pure: never adds, drops, enables or re-prices an entry.
 */
export function moveAssignedAddonEntry(
  entries: readonly AssignedAddonEntry[] | null | undefined,
  addonSku: string,
  direction: "up" | "down",
): AssignedAddonEntry[] {
  const target = String(addonSku ?? "").trim().toUpperCase();
  const ordered = sortAssignedAddonEntries(entries);
  const enabled = ordered.filter((e) => e.enabled === true);
  const disabled = ordered.filter((e) => e.enabled !== true);
  const idx = enabled.findIndex((e) => e.addonSku.trim().toUpperCase() === target);
  if (idx >= 0) {
    const swap = direction === "up" ? idx - 1 : idx + 1;
    if (swap >= 0 && swap < enabled.length) {
      const tmp = enabled[idx]!;
      enabled[idx] = enabled[swap]!;
      enabled[swap] = tmp;
    }
  }
  return [...enabled, ...disabled].map((e, i) => ({ ...e, position: i }));
}

/**
 * Phase 5.1 family apply: build one sibling's next `assigned_addons` from the
 * primary's saved list. Enabled state, choice fields and `position` follow the
 * primary. `priceOverride` follows the primary ONLY for SKUs whose primary
 * override the caller actually changed; every other SKU keeps the sibling's own
 * existing override (or none when the sibling never had that SKU), so a partner
 * family-apply never rewrites a sibling's dollar price.
 */
export function mergeFamilyAddonsForSibling(input: {
  primaryBefore: readonly AssignedAddonEntry[] | null | undefined;
  primaryAfter: readonly AssignedAddonEntry[] | null | undefined;
  siblingBefore: readonly AssignedAddonEntry[] | null | undefined;
}): AssignedAddonEntry[] {
  const key = (s: string) => s.trim().toUpperCase();
  const money = (v: number | null | undefined) =>
    v != null && Number.isFinite(Number(v)) ? Number(v).toFixed(2) : null;
  const primaryBefore = new Map(
    normalizeAssignedAddonEntries(input.primaryBefore).map((e) => [key(e.addonSku), e] as const),
  );
  const siblingBefore = new Map(
    normalizeAssignedAddonEntries(input.siblingBefore).map((e) => [key(e.addonSku), e] as const),
  );
  return normalizeAssignedAddonEntries(input.primaryAfter).map((entry) => {
    const sku = key(entry.addonSku);
    const prior = primaryBefore.get(sku);
    const primaryChanged = prior
      ? money(prior.priceOverride) !== money(entry.priceOverride)
      : money(entry.priceOverride) !== null;
    if (primaryChanged) return entry;
    const sib = siblingBefore.get(sku);
    return { ...entry, priceOverride: sib?.priceOverride ?? null };
  });
}

/**
 * Enforce Ironwood ↔ Arms contingency for chaise flat checkboxes.
 * When Arms is unchecked, Ironwood auto-unchecks.
 */
export function enforceIronwoodRequiresArms(
  assigned: readonly AssignedAddonEntry[],
): AssignedAddonEntry[] {
  const armsOn = assigned.some(
    (a) =>
      canonicalizeStorefrontAddonSku(a.addonSku) === ARMS_ADDON_SKU &&
      a.enabled !== false,
  );
  return assigned.map((a) => {
    const sku = canonicalizeStorefrontAddonSku(a.addonSku);
    if (!IRONWOOD_REQUIRES_ARMS_ADDON_SKUS.has(sku)) return { ...a };
    if (!armsOn && a.enabled !== false) {
      return { ...a, enabled: false };
    }
    return { ...a };
  });
}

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
  /**
   * When false, PDP renders checkbox only (no number qty). Defaults true for
   * pillows/covers; false for Arms / Casters / Frame Upgrades.
   */
  allowQuantity?: boolean;
  /** Max selectable qty when allowQuantity is true (pillows 1–6). */
  maxQty?: number;
  weightLb: number;
  katanaVariantId: number | null;
  katanaSku: string | null;
  /** When true, storefront must collect a Dekton finish before checkout. */
  requiresDektonFinish: boolean;
  imageUrl?: string | null;
  model3dGlbUrl?: string | null;
  model3dUsdzUrl?: string | null;
  /** Optional required choice list passed through `_ccpatio_addons_json`. */
  options?: string[];
  requiredChoiceLabel?: string;
  qboItemSku?: string;
  /** Phase 5.1: operator display order carried from `AssignedAddonEntry.position`. */
  position?: number;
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
  const sku = canonicalizeStorefrontAddonSku(String(addonSku ?? ""));
  if (
    sku === IRONWOOD_ACCENTS_ADDON_SKU ||
    sku === "ADD-IRN-ACC" ||
    sku === DEKTON_SIDE_ARM_ADDON_SKU
  ) {
    return "per_arm";
  }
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
  const upper = canonicalizeStorefrontAddonSku(addonSku);
  if (upper === "ADD-UMB-BAS") return 55;
  if (upper === WEATHER_PROOF_COVER_ADDON_SKU) return 8;
  if (upper === IRONWOOD_ACCENTS_ADDON_SKU || upper === "ADD-IRN-ACC") return 3;
  if (upper === SLIDE_TABLE_UPGRADE_ADDON_SKU) return 18;
  if (
    upper === DEKTON_SIDE_ARM_ADDON_SKU ||
    upper === DEKTON_SIDEARM_UPGRADE_ADDON_SKU
  ) {
    return 10;
  }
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

/** Normalize optional cover/choice fields from assigned_addons JSON (zero-DDL). */
export function normalizeAddonChoiceFields(
  entry: Pick<AssignedAddonEntry, "options" | "requiredChoiceLabel" | "qboItemSku"> | null | undefined,
): Pick<ResolvedStorefrontAddon, "options" | "requiredChoiceLabel" | "qboItemSku"> {
  const options = Array.isArray(entry?.options)
    ? entry!.options
        .map((o) => String(o ?? "").trim())
        .filter((o) => o.length > 0)
    : [];
  const requiredChoiceLabel = String(entry?.requiredChoiceLabel ?? "").trim();
  const qboItemSku = String(entry?.qboItemSku ?? "").trim().toUpperCase();
  const out: Pick<ResolvedStorefrontAddon, "options" | "requiredChoiceLabel" | "qboItemSku"> = {};
  if (options.length > 0) out.options = options;
  if (requiredChoiceLabel) out.requiredChoiceLabel = requiredChoiceLabel;
  if (qboItemSku) out.qboItemSku = qboItemSku;
  return out;
}

/**
 * Normalize pillow / lumbar labels so legacy + canonical SKUs collide on one slot.
 * e.g. both FIN-SQB-MIS-17X17 and FIN-BRV-MIS-17 → `square_throw_17`.
 */
export function pillowAddonDedupeSlot(
  addonSku: string,
  displayName?: string | null,
): string | null {
  const key = canonicalizeStorefrontAddonSku(addonSku);
  if (key === SQUARE_PILLOW_17_ADDON_SKU) return "square_throw_17";
  if (key === SQUARE_PILLOW_23_ADDON_SKU) return "square_throw_23";
  if (key === SMALL_LUMBAR_ADDON_SKU) return "lumbar_small";
  if (key === LARGE_LUMBAR_ADDON_SKU) return "lumbar_large";
  const label = String(displayName ?? "")
    .trim()
    .toLowerCase()
    .replace(/[×x]/g, "x")
    .replace(/\s+/g, " ");
  if (/17\s*"?\s*x\s*17/.test(label) && /square|throw\s*pillow/.test(label)) {
    return "square_throw_17";
  }
  if (/23\s*"?\s*x\s*23/.test(label) && /square|throw\s*pillow/.test(label)) {
    return "square_throw_23";
  }
  if (/12\s*"?\s*x\s*22/.test(label) && /lumbar/.test(label)) return "lumbar_small";
  if (/12\s*"?\s*x\s*24/.test(label) && /lumbar/.test(label)) return "lumbar_large";
  return null;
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
  // Also index aliases so FIN-BRV-MIS-17 resolves to canonical catalog row.
  for (const [alias, canonical] of Object.entries(STOREFRONT_ADDON_SKU_ALIASES)) {
    const row = catalogBySku.get(canonical);
    if (row && !catalogBySku.has(alias)) catalogBySku.set(alias, row);
  }
  const armCount =
    context?.armCount != null && Number.isFinite(Number(context.armCount))
      ? Math.max(0, Math.floor(Number(context.armCount)))
      : armCountForAddonPricing(context?.globalSku);
  const out: Array<ResolvedStorefrontAddon & { sortOrder: number }> = [];
  const seen = new Set<string>();
  const seenPillowSlots = new Set<string>();
  for (const entry of assignedAddons ?? []) {
    if (!entry || entry.enabled !== true) continue;
    const key = canonicalizeStorefrontAddonSku(String(entry.addonSku ?? ""));
    if (!key || seen.has(key) || isRemovedStorefrontAddon(key)) continue;
    const addon = catalogBySku.get(key);
    if (!addon) continue;
    const slot = pillowAddonDedupeSlot(key, addon.displayName);
    if (slot && seenPillowSlots.has(slot)) continue;
    seen.add(key);
    if (slot) seenPillowSlots.add(slot);
    const pricingMode = normalizePricingMode(addon.pricingMode, addon.addonSku);
    const requiresDektonFinish = addonRequiresDektonFinish(addon.addonSku);
    const overrideNum =
      entry.priceOverride != null && entry.priceOverride !== undefined
        ? Number(entry.priceOverride)
        : NaN;
    const singleQty = isSingleQtyStructuralAddon(addon.addonSku);
    const qtyFlags = singleQty
      ? { allowQuantity: false as const, maxQty: 1 as const }
      : { allowQuantity: true as const, maxQty: 6 as const };
    const choiceFields = normalizeAddonChoiceFields(entry);
    const entryPosition = normalizeAddonPosition(entry.position);
    const positionField = entryPosition !== undefined ? { position: entryPosition } : {};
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
        ...qtyFlags,
        weightLb: estimateAddonWeightLb(addon.addonSku),
        katanaVariantId: addon.katanaVariantId ?? null,
        katanaSku: addon.katanaMatchedSku ?? addon.addonSku,
        requiresDektonFinish,
        imageUrl: addon.imageUrl ?? null,
        model3dGlbUrl: addon.model3dGlbUrl ?? null,
        model3dUsdzUrl: addon.model3dUsdzUrl ?? null,
        ...choiceFields,
        ...positionField,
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
      ...qtyFlags,
      weightLb: estimateAddonWeightLb(addon.addonSku),
      katanaVariantId: addon.katanaVariantId ?? null,
      katanaSku: addon.katanaMatchedSku ?? addon.addonSku,
      requiresDektonFinish,
      ...choiceFields,
      imageUrl: addon.imageUrl ?? null,
      model3dGlbUrl: addon.model3dGlbUrl ?? null,
      model3dUsdzUrl: addon.model3dUsdzUrl ?? null,
      ...positionField,
      sortOrder: addon.sortOrder,
    });
  }
  const usePosition = assignedAddonsHavePosition(out);
  out.sort(
    (a, b) =>
      compareAddonsByPositionThenSku(a, b, usePosition) ||
      a.sortOrder - b.sortOrder ||
      a.addonSku.localeCompare(b.addonSku),
  );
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
  // Headrest Fabric renders as WAPF image swatches (not a bottom checkbox).
  // PR #26: also collapse duplicate pillow slots (canonical SKU wins).
  const pillowSeen = new Set<string>();
  // Phase 5.1: operator `position` wins when any add-on defines one; array order
  // is the contract with the WP plugin, so `position` itself is not serialized.
  const usePosition = assignedAddonsHavePosition(addons);
  const filtered = [...addons]
    .filter(
      (a) =>
        canonicalizeStorefrontAddonSku(a.addonSku) !== HEADREST_FABRIC_ADDON_SKU,
    )
    .sort((a, b) => compareAddonsByPositionThenSku(a, b, usePosition))
    .filter((a) => {
      const slot = pillowAddonDedupeSlot(a.addonSku, a.label);
      if (!slot) return true;
      if (pillowSeen.has(slot)) return false;
      pillowSeen.add(slot);
      return true;
    })
    .map((a) => {
      const { position: _position, ...rest } = a;
      const canonical = canonicalizeStorefrontAddonSku(rest.addonSku);
      return canonical === rest.addonSku ? rest : { ...rest, addonSku: canonical };
    });
  return filtered.map((a) => {
    const requiresDektonFinish =
      a.requiresDektonFinish ?? addonRequiresDektonFinish(a.addonSku);
    const singleQty = isSingleQtyStructuralAddon(a.addonSku);
    const qtyFlags = singleQty
      ? { allowQuantity: false as const, maxQty: 1 as const }
      : {
          allowQuantity: a.allowQuantity !== false,
          maxQty: Math.max(1, Math.min(6, Number(a.maxQty) || 6)),
        };
    if (a.pricingMode === "per_arm") {
      const unit = Math.round(Math.max(0, Number(a.unitPrice) || 0) * 100) / 100;
      return {
        ...a,
        unitPrice: unit,
        priceDelta: unit,
        qty: 1,
        pricingMode: "per_arm" as const,
        requiresDektonFinish,
        ...qtyFlags,
      };
    }
    return {
      ...a,
      pricingMode: a.pricingMode ?? "flat",
      requiresDektonFinish,
      ...qtyFlags,
    };
  });
}

/**
 * Normalize assigned_addons from portal/DB: rewrite legacy aliases, drop retired SKUs.
 * Keeps enabled + priceOverride; never invents new assignments.
 */
export function normalizeAssignedAddonEntries(
  existing: readonly AssignedAddonEntry[] | null | undefined,
): AssignedAddonEntry[] {
  const out: AssignedAddonEntry[] = [];
  const seen = new Set<string>();
  for (const entry of existing ?? []) {
    if (!entry?.addonSku) continue;
    const sku = canonicalizeStorefrontAddonSku(entry.addonSku);
    if (!sku || isRemovedStorefrontAddon(sku) || seen.has(sku)) continue;
    seen.add(sku);
    const choice = normalizeAddonChoiceFields(entry);
    out.push({
      addonSku: sku,
      enabled: entry.enabled === true,
      priceOverride:
        entry.priceOverride != null && Number.isFinite(Number(entry.priceOverride))
          ? Number(entry.priceOverride)
          : null,
      ...(choice.options ? { options: choice.options } : {}),
      ...(choice.requiredChoiceLabel
        ? { requiredChoiceLabel: choice.requiredChoiceLabel }
        : {}),
      ...(choice.qboItemSku ? { qboItemSku: choice.qboItemSku } : {}),
      ...(normalizeAddonPosition(entry.position) !== undefined
        ? { position: normalizeAddonPosition(entry.position) }
        : {}),
    });
  }
  return out;
}

/** Bulk-enable an add-on on a product without wiping existing selections or custom price overrides. */
export function mergeAssignedAddonsForBulkApply(
  existing: readonly AssignedAddonEntry[] | null | undefined,
  addonSku: string,
): AssignedAddonEntry[] {
  const targetSku = canonicalizeStorefrontAddonSku(addonSku);
  const list = normalizeAssignedAddonEntries(existing);
  const idx = list.findIndex((e) => e.addonSku.trim().toUpperCase() === targetSku);
  if (idx >= 0) {
    list[idx] = { ...list[idx]!, enabled: true };
  } else {
    list.push({ addonSku: targetSku, enabled: true, priceOverride: null });
  }
  return list;
}

/**
 * Horizon 1.2 — non-destructive Woo → Hub assigned_addons merge.
 * Preserve any existing Hub add-on with `enabled === false` whose SKU is absent from
 * the incoming Woo `_ccpatio_addons_json` (protects staged ADD-PRO-COV Gray|Tan covers).
 */
export function mergeIncomingAddonsPreservingDisabledHubOnly(
  existingHub: readonly AssignedAddonEntry[] | null | undefined,
  incomingWoo: readonly AssignedAddonEntry[] | null | undefined,
): AssignedAddonEntry[] {
  const hub = normalizeAssignedAddonEntries(existingHub);
  // Phase 5.1: keep Hub operator ordering when the Woo payload carries none.
  const hubPositionBySku = new Map<string, number>();
  for (const a of hub) {
    if (a.position !== undefined) hubPositionBySku.set(a.addonSku.trim().toUpperCase(), a.position);
  }
  const incoming = normalizeAssignedAddonEntries(incomingWoo).map((a) => {
    if (a.position !== undefined) return a;
    const pos = hubPositionBySku.get(a.addonSku.trim().toUpperCase());
    return pos !== undefined ? { ...a, position: pos } : a;
  });
  const incomingSkus = new Set(incoming.map((a) => a.addonSku.trim().toUpperCase()));
  const preservedStaged = hub.filter(
    (a) => a.enabled === false && !incomingSkus.has(a.addonSku.trim().toUpperCase()),
  );
  return [...incoming, ...preservedStaged];
}

// ─── Phase A2: top-addon migration → Hub `_ccpatio_addons_json` ─────────────

function addonView(input: {
  addonSku: string;
  displayName: string;
  description: string;
  priceDelta: number;
  pricingMode?: StorefrontAddonPricingMode;
  archetypes?: string[];
  katanaMatchedSku?: string;
  sortOrder: number;
}): StorefrontAddonView {
  return {
    addonSku: input.addonSku,
    displayName: input.displayName,
    description: input.description,
    priceDelta: input.priceDelta,
    pricingMode: input.pricingMode ?? "flat",
    applicableArchetypes: input.archetypes ?? ["seating", "lounger", "dining", "table"],
    katanaVariantId: null,
    katanaMatchedSku: input.katanaMatchedSku ?? input.addonSku,
    katanaMatchedName: input.displayName,
    imageUrl: null,
    isActive: true,
    sortOrder: input.sortOrder,
    updatedAt: "1970-01-01T00:00:00.000Z",
  };
}

/**
 * Synthetic catalog rows for legacy top checkboxes + cover/pillows so pull/sync
 * can resolve them when DB rows are missing.
 */
export function topAddonMigrationCatalogViews(): StorefrontAddonView[] {
  return [
    addonView({
      addonSku: ARMS_ADDON_SKU,
      displayName: ARMS_DISPLAY_NAME,
      description: ARMS_VERBATIM_DESCRIPTION,
      priceDelta: ARMS_PRICE_USD,
      sortOrder: 10,
    }),
    addonView({
      addonSku: IRONWOOD_FRAME_UPGRADE_ADDON_SKU,
      displayName: IRONWOOD_ARMS_ACCENTS_DISPLAY_NAME,
      description: IRONWOOD_ARMS_ACCENTS_VERBATIM_DESCRIPTION,
      priceDelta: IRONWOOD_ARMS_ACCENTS_PRICE_USD,
      pricingMode: "flat",
      archetypes: ["seating", "lounger", "dining", "table"],
      sortOrder: 20,
    }),
    addonView({
      addonSku: IRONWOOD_ACCENTS_ADDON_SKU,
      displayName: "Ironwood Accents",
      description: "Ironwood arm accents priced per arm.",
      priceDelta: IRONWOOD_ACCENTS_UNIT_PRICE_USD,
      pricingMode: "per_arm",
      archetypes: ["seating", "lounger", "dining"],
      sortOrder: 21,
    }),
    addonView({
      addonSku: CASTERS_ADDON_SKU,
      displayName: CASTERS_DISPLAY_NAME,
      description: CASTERS_VERBATIM_DESCRIPTION,
      priceDelta: CASTERS_PRICE_USD,
      sortOrder: 30,
    }),
    addonView({
      addonSku: DEKTON_SIDEARM_UPGRADE_ADDON_SKU,
      displayName: DEKTON_SIDEARM_UPGRADE_DISPLAY_NAME,
      description: DEKTON_SIDEARM_VERBATIM_DESCRIPTION,
      priceDelta: DEKTON_SIDEARM_UPGRADE_PRICE_USD,
      pricingMode: "flat",
      archetypes: ["seating", "lounger", "dining"],
      sortOrder: 40,
    }),
    addonView({
      addonSku: DEKTON_SIDE_ARM_ADDON_SKU,
      displayName: DEKTON_SIDE_ARM_DISPLAY_NAME,
      description: "Welded Dekton side arm priced per side.",
      priceDelta: DEKTON_SIDE_ARM_UNIT_PRICE_USD,
      pricingMode: "per_arm",
      archetypes: ["seating", "lounger", "dining"],
      sortOrder: 41,
    }),
    addonView({
      addonSku: FLY_TABLE_ADDON_SKU,
      displayName: FLY_TABLE_DISPLAY_NAME,
      description: FLY_TABLE_VERBATIM_DESCRIPTION,
      priceDelta: FLY_TABLE_PRICE_USD,
      sortOrder: 50,
    }),
    addonView({
      addonSku: FLY_TABLE_13X30_ADDON_SKU,
      displayName: FLY_TABLE_13X30_DISPLAY_NAME,
      description: 'Fly table 13" × 30".',
      priceDelta: FLY_TABLE_13X30_PRICE_USD,
      sortOrder: 51,
    }),
    addonView({
      addonSku: FLY_TABLE_12X36_ADDON_SKU,
      displayName: FLY_TABLE_12X36_DISPLAY_NAME,
      description: 'Fly table 12" × 36" welded on back.',
      priceDelta: FLY_TABLE_12X36_PRICE_USD,
      sortOrder: 52,
    }),
    addonView({
      addonSku: FLY_TABLE_12X48_ADDON_SKU,
      displayName: FLY_TABLE_12X48_DISPLAY_NAME,
      description: 'Fly table 12" × 48" welded on back.',
      priceDelta: FLY_TABLE_12X48_PRICE_USD,
      sortOrder: 53,
    }),
    addonView({
      addonSku: FLY_TABLE_15X30_ADDON_SKU,
      displayName: FLY_TABLE_15X30_DISPLAY_NAME,
      description: 'Daybed fly table 15" × 30" (Dekton finish required).',
      priceDelta: FLY_TABLE_15X30_PRICE_USD,
      sortOrder: 54,
    }),
    addonView({
      addonSku: UMBRELLA_HOLDER_ADDON_SKU,
      displayName: UMBRELLA_HOLDER_DISPLAY_NAME,
      description: "Umbrella holder for daybeds.",
      priceDelta: UMBRELLA_HOLDER_PRICE_USD,
      sortOrder: 60,
    }),
    addonView({
      addonSku: HEADREST_FABRIC_ADDON_SKU,
      displayName: HEADREST_FABRIC_DISPLAY_NAME,
      description: HEADREST_FABRIC_VERBATIM_DESCRIPTION,
      priceDelta: 0,
      pricingMode: "flat",
      archetypes: ["lounger"],
      sortOrder: 61,
    }),
    addonView({
      addonSku: FUEL_TYPE_ADDON_SKU,
      displayName: FUEL_TYPE_DISPLAY_NAME,
      description: "Select Propane or Natural Gas for fire features.",
      priceDelta: 0,
      pricingMode: "flat",
      archetypes: ["table"],
      sortOrder: 62,
    }),
    addonView({
      addonSku: SQUARE_PILLOW_23_ADDON_SKU,
      displayName: '23" × 23" Additional Throw Pillow',
      description: "Large square additional throw pillow.",
      priceDelta: SQUARE_PILLOW_23_PRICE_USD,
      archetypes: ["seating", "lounger"],
      sortOrder: 70,
    }),
    addonView({
      addonSku: SQUARE_PILLOW_17_ADDON_SKU,
      displayName: '17" × 17" Additional Throw Pillow',
      description: "Medium square additional throw pillow.",
      priceDelta: SQUARE_PILLOW_17_PRICE_USD,
      archetypes: ["seating", "lounger"],
      sortOrder: 71,
    }),
    addonView({
      addonSku: SMALL_LUMBAR_ADDON_SKU,
      displayName: '12" × 22" Additional Lumbar Pillow',
      description: "Small lumbar additional throw pillow.",
      priceDelta: SMALL_LUMBAR_PRICE_USD,
      archetypes: ["seating", "lounger", "dining"],
      sortOrder: 72,
    }),
    addonView({
      addonSku: LARGE_LUMBAR_ADDON_SKU,
      displayName: '12" × 24" Pillow (Large Lumbar)',
      description: "Large lumbar throw pillow.",
      priceDelta: LARGE_LUMBAR_ADDON_PRICE_USD,
      archetypes: ["seating", "lounger", "dining"],
      katanaMatchedSku: "FIN-CAB-MIS-12X24",
      sortOrder: 73,
    }),
    addonView({
      addonSku: WEATHER_PROOF_COVER_ADDON_SKU,
      displayName: WEATHER_PROOF_COVER_DISPLAY_NAME,
      description: "Breathable all-weather protective furniture cover.",
      priceDelta: WEATHER_PROOF_COVER_PRICE_USD,
      sortOrder: 79,
    }),
  ];
}

/** Merge DB catalog with Phase A2 synthetic rows. Database rows always win; synthetic rows fill gaps only. */
export function mergeAddonCatalogWithTopMigration(
  catalog: readonly StorefrontAddonView[],
): StorefrontAddonView[] {
  const bySku = new Map<string, StorefrontAddonView>();
  for (const row of catalog) {
    const key = canonicalizeStorefrontAddonSku(row.addonSku);
    if (!key || isRemovedStorefrontAddon(key)) continue;
    bySku.set(key, row);
  }
  for (const syn of topAddonMigrationCatalogViews()) {
    const key = canonicalizeStorefrontAddonSku(syn.addonSku);
    const existing = bySku.get(key);
    if (!existing) {
      bySku.set(key, syn);
    }
  }
  return [...bySku.values()].sort(
    (a, b) =>
      compareStorefrontAddonSkus(a.addonSku, b.addonSku) ||
      a.sortOrder - b.sortOrder ||
      a.addonSku.localeCompare(b.addonSku),
  );
}

function entry(
  addonSku: string,
  priceOverride: number | null = null,
): AssignedAddonEntry {
  return { addonSku, enabled: true, priceOverride };
}

function standardPillowsAndCover(coverUsd: number): AssignedAddonEntry[] {
  return [
    entry(SQUARE_PILLOW_23_ADDON_SKU, SQUARE_PILLOW_23_PRICE_USD),
    entry(SQUARE_PILLOW_17_ADDON_SKU, SQUARE_PILLOW_17_PRICE_USD),
    entry(SMALL_LUMBAR_ADDON_SKU, SMALL_LUMBAR_PRICE_USD),
    entry(WEATHER_PROOF_COVER_ADDON_SKU, coverUsd),
  ];
}

function coverOnly(coverUsd: number): AssignedAddonEntry[] {
  return [entry(WEATHER_PROOF_COVER_ADDON_SKU, coverUsd)];
}

/** Canonical Bravada Club Chair Optional Add-Ons (2-item block — no Quick-Dry). */
export function bravadaClubChairCanonicalAssignments(): AssignedAddonEntry[] {
  return [
    entry(DEKTON_SIDE_ARM_ADDON_SKU),
    entry(IRONWOOD_ACCENTS_ADDON_SKU),
    entry(SMALL_LUMBAR_ADDON_SKU, SMALL_LUMBAR_PRICE_USD),
    entry(WEATHER_PROOF_COVER_ADDON_SKU, COVER_PRICE_OVERRIDE_USD.standard),
  ];
}

/**
 * Online Product family-key → Hub assigned_addons for Phase A2 migration.
 * Keys are lowercase website-family keys (see `listingWebsiteFamilyKey`).
 */
export const ONLINE_PRODUCT_TOP_ADDON_ASSIGNMENTS: Readonly<
  Record<string, readonly AssignedAddonEntry[]>
> = {
  "bravada club chair": bravadaClubChairCanonicalAssignments(),
  "bravada swivel chair": [
    entry(DEKTON_SIDE_ARM_ADDON_SKU),
    entry(IRONWOOD_ACCENTS_ADDON_SKU),
    ...standardPillowsAndCover(COVER_PRICE_OVERRIDE_USD.swivel),
  ],
  "bravada loveseat": [
    entry(IRONWOOD_ACCENTS_ADDON_SKU),
    entry(FLY_TABLE_ADDON_SKU, FLY_TABLE_PRICE_USD),
    ...standardPillowsAndCover(COVER_PRICE_OVERRIDE_USD.standard),
  ],
  "bravada mini loveseat": [
    entry(IRONWOOD_ACCENTS_ADDON_SKU),
    ...standardPillowsAndCover(COVER_PRICE_OVERRIDE_USD.standard),
  ],
  "bravada sofa": [
    entry(FLY_TABLE_ADDON_SKU, FLY_TABLE_PRICE_USD),
    ...standardPillowsAndCover(COVER_PRICE_OVERRIDE_USD.standard),
  ],
  "bravada armless sofa": [
    entry(FLY_TABLE_ADDON_SKU, FLY_TABLE_PRICE_USD),
    ...standardPillowsAndCover(COVER_PRICE_OVERRIDE_USD.standard),
  ],
  "bravada corner sofa": [
    entry(FLY_TABLE_ADDON_SKU, FLY_TABLE_PRICE_USD),
    ...standardPillowsAndCover(COVER_PRICE_OVERRIDE_USD.standard),
  ],
  "bravada double chaise lounge": [
    entry(ARMS_ADDON_SKU, ARMS_PRICE_USD),
    entry(CASTERS_ADDON_SKU, CASTERS_PRICE_USD),
    entry(IRONWOOD_FRAME_UPGRADE_ADDON_SKU, IRONWOOD_ARMS_ACCENTS_PRICE_USD),
    entry(HEADREST_FABRIC_ADDON_SKU, 0),
    entry(FLY_TABLE_ADDON_SKU, FLY_TABLE_PRICE_USD),
  ],
  "bravada single chaise lounge": [
    entry(ARMS_ADDON_SKU, ARMS_PRICE_USD),
    entry(CASTERS_ADDON_SKU, CASTERS_PRICE_USD),
    entry(IRONWOOD_FRAME_UPGRADE_ADDON_SKU, IRONWOOD_ARMS_ACCENTS_PRICE_USD),
    entry(HEADREST_FABRIC_ADDON_SKU, 0),
    entry(FLY_TABLE_ADDON_SKU, FLY_TABLE_PRICE_USD),
  ],
  "bravada round daybed": [],
  "bravada daybed": [
    entry(FLY_TABLE_15X30_ADDON_SKU, FLY_TABLE_15X30_PRICE_USD),
    entry(UMBRELLA_HOLDER_ADDON_SKU, UMBRELLA_HOLDER_PRICE_USD),
    ...standardPillowsAndCover(COVER_PRICE_OVERRIDE_USD.daybed),
  ],
  "bravada corner chaise": [
    ...standardPillowsAndCover(COVER_PRICE_OVERRIDE_USD.corner),
  ],
  "bravada coffee table": coverOnly(COVER_PRICE_OVERRIDE_USD.standard),
  "bravada ottoman": [
    ...standardPillowsAndCover(COVER_PRICE_OVERRIDE_USD.standard),
  ],
  "brooklyn double chaise lounge": [
    entry(ARMS_ADDON_SKU, ARMS_PRICE_USD),
    entry(CASTERS_ADDON_SKU, CASTERS_PRICE_USD),
    entry(IRONWOOD_FRAME_UPGRADE_ADDON_SKU, IRONWOOD_ARMS_ACCENTS_PRICE_USD),
    entry(HEADREST_FABRIC_ADDON_SKU, 0),
    entry(FLY_TABLE_ADDON_SKU, FLY_TABLE_PRICE_USD),
  ],
  "brooklyn single chaise lounge": [
    entry(ARMS_ADDON_SKU, ARMS_PRICE_USD),
    entry(CASTERS_ADDON_SKU, CASTERS_PRICE_USD),
    entry(IRONWOOD_FRAME_UPGRADE_ADDON_SKU, IRONWOOD_ARMS_ACCENTS_PRICE_USD),
    entry(HEADREST_FABRIC_ADDON_SKU, 0),
    entry(FLY_TABLE_ADDON_SKU, FLY_TABLE_PRICE_USD),
  ],
  "brooklyn transitional double chaise": [
    entry(ARMS_ADDON_SKU, ARMS_PRICE_USD),
    entry(CASTERS_ADDON_SKU, CASTERS_PRICE_USD),
    entry(IRONWOOD_FRAME_UPGRADE_ADDON_SKU, IRONWOOD_ARMS_ACCENTS_PRICE_USD),
    entry(HEADREST_FABRIC_ADDON_SKU, 0),
    entry(FLY_TABLE_13X30_ADDON_SKU, FLY_TABLE_13X30_PRICE_USD),
    entry(FLY_TABLE_12X36_ADDON_SKU, FLY_TABLE_12X36_PRICE_USD),
    entry(FLY_TABLE_12X48_ADDON_SKU, FLY_TABLE_12X48_PRICE_USD),
  ],
  "brooklyn transitional single chaise": [
    entry(ARMS_ADDON_SKU, ARMS_PRICE_USD),
    entry(CASTERS_ADDON_SKU, CASTERS_PRICE_USD),
    entry(IRONWOOD_FRAME_UPGRADE_ADDON_SKU, IRONWOOD_ARMS_ACCENTS_PRICE_USD),
    entry(HEADREST_FABRIC_ADDON_SKU, 0),
    entry(FLY_TABLE_13X30_ADDON_SKU, FLY_TABLE_13X30_PRICE_USD),
    entry(FLY_TABLE_12X36_ADDON_SKU, FLY_TABLE_12X36_PRICE_USD),
    entry(FLY_TABLE_12X48_ADDON_SKU, FLY_TABLE_12X48_PRICE_USD),
    ...standardPillowsAndCover(COVER_PRICE_OVERRIDE_USD.standard),
  ],
  "ocean swivel chair": [
    entry(DEKTON_SIDE_ARM_ADDON_SKU),
    entry(IRONWOOD_ACCENTS_ADDON_SKU),
    ...standardPillowsAndCover(COVER_PRICE_OVERRIDE_USD.swivel),
  ],
  "ocean club chair with metal arm": [
    entry(DEKTON_SIDE_ARM_ADDON_SKU),
    entry(IRONWOOD_ACCENTS_ADDON_SKU),
    entry(FLY_TABLE_ADDON_SKU, FLY_TABLE_PRICE_USD),
  ],
  "ocean mini loveseat": [
    entry(DEKTON_SIDE_ARM_ADDON_SKU),
    entry(IRONWOOD_ACCENTS_ADDON_SKU),
    ...standardPillowsAndCover(COVER_PRICE_OVERRIDE_USD.standard),
  ],
  "ocean loveseat": [
    entry(DEKTON_SIDE_ARM_ADDON_SKU),
    entry(IRONWOOD_ACCENTS_ADDON_SKU),
    ...standardPillowsAndCover(COVER_PRICE_OVERRIDE_USD.standard),
  ],
  "ocean double chaise lounge": [
    entry(ARMS_ADDON_SKU, ARMS_PRICE_USD),
    entry(CASTERS_ADDON_SKU, CASTERS_PRICE_USD),
    entry(IRONWOOD_FRAME_UPGRADE_ADDON_SKU, IRONWOOD_ARMS_ACCENTS_PRICE_USD),
    entry(HEADREST_FABRIC_ADDON_SKU, 0),
    entry(FLY_TABLE_ADDON_SKU, FLY_TABLE_PRICE_USD),
  ],
  "ocean single chaise lounge": [
    entry(ARMS_ADDON_SKU, ARMS_PRICE_USD),
    entry(CASTERS_ADDON_SKU, CASTERS_PRICE_USD),
    entry(IRONWOOD_FRAME_UPGRADE_ADDON_SKU, IRONWOOD_ARMS_ACCENTS_PRICE_USD),
    entry(HEADREST_FABRIC_ADDON_SKU, 0),
    entry(FLY_TABLE_ADDON_SKU, FLY_TABLE_PRICE_USD),
  ],
  "propane fire pit table": [entry(FUEL_TYPE_ADDON_SKU, 0)],
  "daisy base fire pit dining table": [entry(FUEL_TYPE_ADDON_SKU, 0)],
  "waterfall fire pit table": [entry(FUEL_TYPE_ADDON_SKU, 0)],
  "fire pit table": [entry(FUEL_TYPE_ADDON_SKU, 0)],
  "fire pit dining table": [entry(FUEL_TYPE_ADDON_SKU, 0)],
  "ocean coffee table": coverOnly(COVER_PRICE_OVERRIDE_USD.standard),
  "ocean ottoman": [
    ...standardPillowsAndCover(COVER_PRICE_OVERRIDE_USD.standard),
  ],
  "milan ottoman": [
    ...standardPillowsAndCover(COVER_PRICE_OVERRIDE_USD.standard),
  ],
  "t table": coverOnly(COVER_PRICE_OVERRIDE_USD.standard),
  "fly table": coverOnly(COVER_PRICE_OVERRIDE_USD.standard),
  "cube ottoman": [],
};

export function normalizeOnlineProductFamilyKey(
  familyKey: string | null | undefined,
): string {
  return String(familyKey ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

/** Look up canonical Phase A2 assignments for an Online Product family key. */
export function canonicalTopAddonAssignmentsForFamily(
  familyKey: string | null | undefined,
): AssignedAddonEntry[] | null {
  const key = normalizeOnlineProductFamilyKey(familyKey);
  if (!key) return null;
  const direct = ONLINE_PRODUCT_TOP_ADDON_ASSIGNMENTS[key];
  if (direct) return direct.map((e) => ({ ...e }));
  // Ocean Club Chair catalog card alias → With Metal Arm PDP key.
  if (key === "ocean club chair" || key.startsWith("ocean club chair ")) {
    const ocean = ONLINE_PRODUCT_TOP_ADDON_ASSIGNMENTS["ocean club chair with metal arm"];
    return ocean ? ocean.map((e) => ({ ...e })) : null;
  }
  return null;
}

/**
 * Keep normalized Hub listing assignments when present. Any stored Array
 * (including an empty `[]`) is operator-owned and sticky — an explicit empty
 * assignment is never re-seeded from the matrix. The Online Product migration
 * matrix is only a fallback when `existing` is null/undefined (never saved).
 */
export function applyTopAddonMigrationAssignments(
  existing: readonly AssignedAddonEntry[] | null | undefined,
  familyKey: string | null | undefined,
): AssignedAddonEntry[] {
  const normalizedExisting = normalizeAssignedAddonEntries(existing);
  if (Array.isArray(existing)) {
    return normalizedExisting;
  }
  const canonical = canonicalTopAddonAssignmentsForFamily(familyKey);
  if (canonical) {
    return normalizeAssignedAddonEntries(canonical);
  }
  return normalizedExisting;
}

export type TopAddonMigrationSeedRow = {
  addon_sku: string;
  display_name: string;
  description: string;
  price_delta: string;
  pricing_mode: StorefrontAddonPricingMode;
  applicable_archetypes: string[];
  katana_matched_sku: string | null;
  katana_matched_name: string | null;
  is_active: boolean;
  sort_order: number;
};

/**
 * Missing-row seed definitions for the legacy top add-ons and pillow choices.
 * Callers must insert with conflict-ignore semantics so existing rows stay untouched.
 */
export function topAddonMigrationSeedRows(): TopAddonMigrationSeedRow[] {
  const seedSkus = new Set([
    IRONWOOD_FRAME_UPGRADE_ADDON_SKU,
    DEKTON_SIDEARM_UPGRADE_ADDON_SKU,
    ARMS_ADDON_SKU,
    CASTERS_ADDON_SKU,
    FLY_TABLE_ADDON_SKU,
    FLY_TABLE_13X30_ADDON_SKU,
    FLY_TABLE_12X36_ADDON_SKU,
    FLY_TABLE_12X48_ADDON_SKU,
    FLY_TABLE_15X30_ADDON_SKU,
    UMBRELLA_HOLDER_ADDON_SKU,
    SQUARE_PILLOW_23_ADDON_SKU,
    SQUARE_PILLOW_17_ADDON_SKU,
    SMALL_LUMBAR_ADDON_SKU,
    LARGE_LUMBAR_ADDON_SKU,
  ]);
  return topAddonMigrationCatalogViews()
    .filter((row) => seedSkus.has(row.addonSku))
    .map((row) => ({
      addon_sku: row.addonSku,
      display_name: row.displayName,
      description: row.description,
      price_delta: row.priceDelta.toFixed(2),
      pricing_mode: normalizePricingMode(row.pricingMode, row.addonSku),
      applicable_archetypes: [...row.applicableArchetypes],
      katana_matched_sku: row.katanaMatchedSku ?? null,
      katana_matched_name: row.katanaMatchedName ?? null,
      is_active: row.isActive,
      sort_order: row.sortOrder,
    }));
}

/**
 * Standard catalog upgrade seed rows (idempotent conflict-ignore insert):
 * ensures Ironwood Frame Upgrade ($200) sits alongside Casters, Arm Upgrade,
 * Fly Table, and Umbrella Holder without duplicating existing rows.
 */
export function standardCatalogUpgradeSeedRows(): TopAddonMigrationSeedRow[] {
  return topAddonMigrationSeedRows();
}

/** Mint a clean unique custom add-on code from a plain-English operator label. */
export function mintCustomAddonSku(
  label: string,
  existingSkus?: ReadonlySet<string>,
): string {
  const slug = label
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28);
  const base = `ADDON-${slug || "CUSTOM-UPGRADE"}`;
  if (!existingSkus || !existingSkus.has(base)) return base;
  let suffix = 2;
  while (existingSkus.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  return `${base}-${suffix}`;
}

/** True when every resolved add-on exposes a finite upfront dollar delta. */
export function storefrontAddonsHaveUpfrontPrices(
  addons: readonly ResolvedStorefrontAddon[],
): boolean {
  return addons.every((a) => {
    const unit = Number(a.unitPrice);
    const delta = Number(a.priceDelta);
    return Number.isFinite(unit) && unit >= 0 && Number.isFinite(delta) && delta >= 0;
  });
}

/** Operator / plugin label with always-visible `+$X.XX` (or `/ arm`). */
export function formatUpfrontAddonPriceLabel(
  unitPrice: number,
  pricingMode: StorefrontAddonPricingMode = "flat",
): string {
  return formatAddonPriceLabel(unitPrice, pricingMode);
}

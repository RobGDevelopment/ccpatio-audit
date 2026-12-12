/**
 * Phase 1 Launch filter / toggle helpers.
 * launch_phase lives on ecommerce_listings: 'phase_1' | 'later' (default 'later').
 *
 * Seed SSOT: Mia's Initial Products Launch = 23 product families
 * (all size / single-double / left-right variants nested under each family).
 */

import { websiteFamilyKeyFor } from "@/server/ecommerce/website-families";
import { isExcludedFromMiaStorefrontTabs } from "@/server/ecommerce/storefront-tab-filter";

export type LaunchPhase = "phase_1" | "later";
export type LaunchPhaseScope = "phase1_only" | "phase2_only" | "all_phases";

export const DEFAULT_LAUNCH_PHASE: LaunchPhase = "later";
export const DEFAULT_LAUNCH_PHASE_SCOPE: LaunchPhaseScope = "phase1_only";

export const LAUNCH_PHASE_SCOPE_LABELS: Record<LaunchPhaseScope, string> = {
  phase1_only: "Phase 1",
  phase2_only: "Phase 2 (Showroom / Holding)",
  all_phases: "All Storefront",
};

/** PR #42 — Phase-1 pill shows families + SKUs (not raw child-row count alone). */
export const PHASE1_FAMILY_COUNT = 41;
export const PHASE1_SKU_COUNT = 112;

export function phase1ScopePillLabel(skuCount = PHASE1_SKU_COUNT): string {
  return `Phase 1 · ${PHASE1_FAMILY_COUNT} Families · ${skuCount} SKUs`;
}

export function buyOnlineLegendLabel(
  familyCount = PHASE1_FAMILY_COUNT,
  skuCount = PHASE1_SKU_COUNT,
): string {
  return `BUY ONLINE · ${familyCount} FAMILIES · ${skuCount} SKUs`;
}

/**
 * Certified Woo push only understands Phase 1 vs all. A Phase 2 view never widens
 * the push — it falls back to the Phase 1 launch cohort.
 */
export function pushPhaseScopeFor(scope: LaunchPhaseScope): "phase1_only" | "all_phases" {
  return scope === "all_phases" ? "all_phases" : "phase1_only";
}

export type StorefrontCommerceBadge = "buy_online" | "showroom_quote" | "hold_needs_photo";

export const STOREFRONT_COMMERCE_BADGE_LABELS: Record<StorefrontCommerceBadge, string> = {
  buy_online: "BUY ONLINE · 41 FAMILIES · 112 SKUs",
  showroom_quote: "SHOWROOM QUOTE • AWAITING 3D",
  hold_needs_photo: "HOLD • NEEDS PHOTO",
};

/**
 * Same two-mode rule as the Woo pull feed: Phase 1 + Hub hero photo is buyable;
 * Phase 1 without a hero is held; every Later listing is a showroom quote.
 */
export function storefrontCommerceBadge(input: {
  launchPhase: unknown;
  heroImageUrl: string | null | undefined;
}): StorefrontCommerceBadge {
  if (!isPhase1Launch(input.launchPhase)) return "showroom_quote";
  return String(input.heroImageUrl ?? "").trim() ? "buy_online" : "hold_needs_photo";
}

/** Mia's 23 Initial Launch families (human labels). */
export const MIA_PHASE1_LAUNCH_FAMILY_LABELS = [
  "Bravada Club Chair",
  "Bravada Swivel Chair",
  "Bravada Sofa",
  "Bravada Armless Sofa",
  "Bravada Corner Sofa",
  "Bravada Corner Chaise",
  "Ocean Club Chair",
  "Ocean Swivel Chair",
  "Ocean Sofa",
  "Ocean Mini Loveseat",
  "Ocean Loveseat",
  "Bravada Daybed",
  "Bravada Round Daybed",
  "Ocean Chaise Lounge",
  "Bravada Chaise Lounge",
  "Ocean Ottoman",
  "Bravada Ottoman",
  "Ocean Coffee Table",
  "Bravada Coffee Table",
  "T Table",
  "Fly Table",
  "Lido Umbrella",
  "Cantilever Umbrella",
] as const;

/**
 * Exact website-family keys (from websiteFamilyKeyFor) that constitute Phase 1.
 * Chaise Lounge expands to Single + Double; Ocean Club Chair includes "with metal arm";
 * Cantilever includes "with base".
 */
export const MIA_PHASE1_WEBSITE_FAMILY_KEYS = [
  "bravada club chair",
  "bravada swivel chair",
  "bravada sofa",
  "bravada armless sofa",
  "bravada corner sofa",
  "bravada corner chaise",
  "ocean club chair with metal arm",
  "ocean swivel chair",
  "ocean sofa",
  "ocean mini loveseat",
  "ocean loveseat",
  "bravada daybed",
  "bravada round daybed",
  "ocean single chaise lounge",
  "ocean double chaise lounge",
  "bravada single chaise lounge",
  "bravada double chaise lounge",
  "ocean ottoman",
  "bravada ottoman",
  "ocean coffee table",
  "bravada coffee table",
  "t table",
  "fly table",
  "lido umbrella",
  "cantilever umbrella with base",
] as const;

const MIA_PHASE1_KEY_SET = new Set<string>(MIA_PHASE1_WEBSITE_FAMILY_KEYS);

export function normalizeFamilyKey(raw: string | null | undefined): string {
  return String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

/**
 * True when a website-family key belongs to Mia's Initial Launch roster.
 * Accepts exact keys plus a few stable aliases (Ocean Club Chair / Cantilever /
 * Chaise Lounge umbrella labels).
 */
export function isMiaPhase1LaunchFamilyKey(familyKey: string): boolean {
  const key = normalizeFamilyKey(familyKey);
  if (!key) return false;
  if (MIA_PHASE1_KEY_SET.has(key)) return true;

  // Aliases for Mia's human labels → live website-family keys
  if (key === "ocean club chair" || key.startsWith("ocean club chair ")) {
    return true;
  }
  if (key === "cantilever umbrella" || key.startsWith("cantilever umbrella ")) {
    return true;
  }
  if (key === "bravada swivel" || key === "bravada swivel chair") return true;
  if (
    key === "ocean chaise lounge" ||
    key === "ocean single chaise lounge" ||
    key === "ocean double chaise lounge"
  ) {
    return true;
  }
  if (
    key === "bravada chaise lounge" ||
    key === "bravada single chaise lounge" ||
    key === "bravada double chaise lounge"
  ) {
    return true;
  }
  return false;
}

export type ListingFamilySource = {
  globalSku: string;
  productName?: string | null;
  storefrontDisplayTitle?: string | null;
  wooSku?: string | null;
};

export function listingWebsiteFamilyKey(row: ListingFamilySource): string {
  return websiteFamilyKeyFor({
    globalSku: row.globalSku,
    productName: row.productName ?? "",
    storefrontDisplayTitle: row.storefrontDisplayTitle ?? null,
  });
}

export function isMiaPhase1LaunchListing(row: ListingFamilySource): boolean {
  return isMiaPhase1LaunchFamilyKey(listingWebsiteFamilyKey(row));
}

export type MiaPhase1FamilyMatch = {
  familyKey: string;
  listingIds: string[];
  skus: string[];
};

/**
 * Partition listings into Mia Phase 1 vs Later using website-family keys.
 * Does not mutate prices / copy / mia_approved — pure classification only.
 */
export function classifyListingsByMiaPhase1Launch<
  T extends ListingFamilySource & { id: string },
>(
  listings: T[],
): {
  phase1: T[];
  later: T[];
  byFamily: MiaPhase1FamilyMatch[];
  matchedFamilyKeys: string[];
  missingFamilyKeys: string[];
} {
  const phase1: T[] = [];
  const later: T[] = [];
  const byFamilyMap = new Map<string, MiaPhase1FamilyMatch>();

  for (const row of listings) {
    const familyKey = listingWebsiteFamilyKey(row);
    if (isMiaPhase1LaunchFamilyKey(familyKey)) {
      phase1.push(row);
      const entry = byFamilyMap.get(familyKey) ?? {
        familyKey,
        listingIds: [],
        skus: [],
      };
      entry.listingIds.push(row.id);
      entry.skus.push(row.globalSku);
      byFamilyMap.set(familyKey, entry);
    } else {
      later.push(row);
    }
  }

  const matchedFamilyKeys = [...byFamilyMap.keys()].sort();
  const missingFamilyKeys = MIA_PHASE1_WEBSITE_FAMILY_KEYS.filter(
    (k) => !byFamilyMap.has(k),
  );

  return {
    phase1,
    later,
    byFamily: [...byFamilyMap.values()].sort((a, b) =>
      a.familyKey.localeCompare(b.familyKey),
    ),
    matchedFamilyKeys,
    missingFamilyKeys: [...missingFamilyKeys],
  };
}

export function normalizeLaunchPhase(value: unknown): LaunchPhase {
  const raw = String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (raw === "phase_1" || raw === "phase1" || raw === "1") return "phase_1";
  return "later";
}

export function isPhase1Launch(value: unknown): boolean {
  return normalizeLaunchPhase(value) === "phase_1";
}

export function toggleLaunchPhase(current: unknown): LaunchPhase {
  return isPhase1Launch(current) ? "later" : "phase_1";
}

export function launchPhaseLabel(phase: unknown): string {
  return isPhase1Launch(phase) ? "Phase 1" : "Later Phase";
}

export function filterByLaunchPhaseScope<
  T extends { launchPhase?: string | null; globalSku?: string | null },
>(rows: T[], scope: LaunchPhaseScope = DEFAULT_LAUNCH_PHASE_SCOPE): T[] {
  // PR #26: never surface 3P-* / canary / factory sub-parts on Mia storefront tabs.
  const eligible = rows.filter((r) => {
    const sku =
      typeof r.globalSku === "string" ? r.globalSku : null;
    return !isExcludedFromMiaStorefrontTabs(sku);
  });
  if (scope === "all_phases") return eligible;
  if (scope === "phase2_only")
    return eligible.filter((r) => !isPhase1Launch(r.launchPhase));
  return eligible.filter((r) => isPhase1Launch(r.launchPhase));
}

export function countLaunchPhases(
  rows: Array<{ launchPhase?: string | null }>,
): { phase1: number; later: number; total: number } {
  let phase1 = 0;
  let later = 0;
  for (const row of rows) {
    if (isPhase1Launch(row.launchPhase)) phase1 += 1;
    else later += 1;
  }
  return { phase1, later, total: rows.length };
}

/**
 * Storefront Sentinel check codes (PR #42 Tier-1).
 */

/**
 * Phase 6 "Google & AI search" checks (FINAL_VERIFIED_BUILD_PLAN.md §6.4). The DB column is `text`,
 * so new codes need no DDL. Only `seo_schema_price_mismatch` and `seo_unverified_rating` are hard
 * blocks (staff cannot accept them); every other code is a warning.
 */
export const ALL_EO_SENTINEL_CHECK_CODES = [
  "seo_schema_missing", // warning
  "seo_schema_price_mismatch", // HARD BLOCK (cannot be accepted, canAcceptCheckCode)
  "seo_unverified_rating", // HARD BLOCK
  "seo_nav_dead_link", // warning
  "seo_dimension_mismatch", // warning (crate vs net on the live page)
  "seo_nap_mismatch", // warning (page text vs tracked NAP constants only)
  "seo_meta_truncated", // warning
  "seo_image_alt_missing", // warning
  "seo_sitemap_dirty", // warning
  "seo_duplicate_title", // warning
] as const;

const TIER1_SENTINEL_CHECK_CODES = [
  "variation_purchasability",
  "aluminum_msrp_parity",
  "intra_product_duplicate_photo",
  "shared_hero_photo",
  "shared_secondary_collection_photo",
  "studio_or_cad_backdrop_suspect",
  "stand_in_3d_geometry",
  "duplicate_wapf_pillow_group", // retired as hard error (PR #47) — kept for fingerprint BC
  "standard_pillows_needs_confirmation",
  "standard_pillow_missing_color_swatches",
  "w3d_and_swatch_health",
  "archive_grid_health",
] as const;

export const SENTINEL_CHECK_CODES = [
  ...TIER1_SENTINEL_CHECK_CODES,
  ...ALL_EO_SENTINEL_CHECK_CODES,
] as const;

export type SentinelCheckCode = (typeof SENTINEL_CHECK_CODES)[number];

export const SENTINEL_ACCEPTABLE_CHECK_CODES: ReadonlySet<SentinelCheckCode> = new Set([
  "shared_secondary_collection_photo",
  "studio_or_cad_backdrop_suspect",
  "shared_hero_photo", // allow Accept with reason; UI still shows high-priority warning
]);

/** Hard errors — Accept control locked / omitted. */
export const SENTINEL_HARD_BLOCK_CHECK_CODES: ReadonlySet<SentinelCheckCode> = new Set([
  "variation_purchasability",
  "aluminum_msrp_parity",
  "stand_in_3d_geometry",
  "seo_schema_price_mismatch",
  "seo_unverified_rating",
  // PR #47: duplicate_wapf_pillow_group retired — use calm confirmation instead
]);

export const SENTINEL_INBOX_FILTERS = [
  { id: "all", label: "All", codes: null },
  {
    id: "hero",
    label: "Hero Photo Collisions",
    codes: ["shared_hero_photo"] as SentinelCheckCode[],
  },
  {
    id: "secondary",
    label: "Shared Collection Shots",
    codes: ["shared_secondary_collection_photo"] as SentinelCheckCode[],
  },
  {
    id: "standin",
    label: "3D Stand-Ins (7)",
    codes: ["stand_in_3d_geometry"] as SentinelCheckCode[],
  },
  {
    id: "studio",
    label: "Studio/Backdrop",
    codes: ["studio_or_cad_backdrop_suspect"] as SentinelCheckCode[],
  },
  {
    id: "pricing",
    label: "Pricing & Swatches",
    codes: [
      "variation_purchasability",
      "aluminum_msrp_parity",
      "w3d_and_swatch_health",
      "intra_product_duplicate_photo",
      "archive_grid_health",
      "standard_pillow_missing_color_swatches",
    ] as SentinelCheckCode[],
  },
  {
    id: "wapf",
    label: "Standard Pillows Confirm",
    codes: [
      "standard_pillows_needs_confirmation",
      "standard_pillow_missing_color_swatches",
    ] as SentinelCheckCode[],
  },
  {
    id: "seo",
    label: "Google & AI search",
    codes: [...ALL_EO_SENTINEL_CHECK_CODES] as SentinelCheckCode[],
  },
  { id: "notes", label: "Team Notes", codes: null },
] as const;

export type SentinelInboxFilterId = (typeof SENTINEL_INBOX_FILTERS)[number]["id"];

export function isSentinelCheckCode(value: unknown): value is SentinelCheckCode {
  return (
    typeof value === "string" &&
    (SENTINEL_CHECK_CODES as readonly string[]).includes(value)
  );
}

export function canAcceptCheckCode(code: SentinelCheckCode): boolean {
  return !SENTINEL_HARD_BLOCK_CHECK_CODES.has(code);
}

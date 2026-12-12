/**
 * Storefront Sentinel check codes (PR #42 Tier-1).
 */

export const SENTINEL_CHECK_CODES = [
  "variation_purchasability",
  "aluminum_msrp_parity",
  "intra_product_duplicate_photo",
  "shared_hero_photo",
  "shared_secondary_collection_photo",
  "studio_or_cad_backdrop_suspect",
  "stand_in_3d_geometry",
  "duplicate_wapf_pillow_group",
  "w3d_and_swatch_health",
  "archive_grid_health",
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
  "duplicate_wapf_pillow_group",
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
      "duplicate_wapf_pillow_group",
    ] as SentinelCheckCode[],
  },
  {
    id: "wapf",
    label: "Ghost WAPF Pillows",
    codes: ["duplicate_wapf_pillow_group"] as SentinelCheckCode[],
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

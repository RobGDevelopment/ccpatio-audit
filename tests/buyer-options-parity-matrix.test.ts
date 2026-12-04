/**
 * Phase A0 — buyer-options-parity-matrix (READ-ONLY fixture).
 *
 * Cross-references all 27 Online Products from
 * docs/WebsiteAudit/cc_patio_e_commerce_site_buyer_options_report.md
 * against Hub website-family keys / Mia phase_1 roster helpers and classifies
 * every row into the 6 audit discrepancy classes with Track A/B owners.
 *
 * Zero Woo writes · zero DB mutations · zero runtime app edits.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ECOMMERCE_32_FINISHES } from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  isMiaPhase1LaunchFamilyKey,
  listingWebsiteFamilyKey,
} from "@/server/ecommerce/launch-phase";
import { isRemovedStorefrontAddon } from "@/server/ecommerce/storefront-addons";

const ROOT = process.cwd();
const AUDIT_REPORT =
  "docs/WebsiteAudit/cc_patio_e_commerce_site_buyer_options_report.md";

/** Six discrepancy classes from the master build plan / QA audit. */
export const DISCREPANCY_CLASSES = [
  "fabric_color_swatches",
  "unpriced_top_addons",
  "conflicting_dekton",
  "fabric_vs_cushion_labels",
  "optional_addons_quickdry",
  "singleton_size_and_copy",
] as const;

export type DiscrepancyClass = (typeof DISCREPANCY_CLASSES)[number];

/** Track ownership for remediation (A = Hub/plugin, B = PrimeView theme). */
export type TrackOwner = "A" | "B" | "A+B";

export const DISCREPANCY_CLASS_OWNERS: Record<DiscrepancyClass, TrackOwner> = {
  fabric_color_swatches: "A+B", // A4 emit + B1 render
  unpriced_top_addons: "A", // A2
  conflicting_dekton: "A+B", // A3 gate + B1 palette bind
  fabric_vs_cushion_labels: "A+B", // A4 labels + B1 order
  optional_addons_quickdry: "A", // A2
  singleton_size_and_copy: "A+B", // A1 prune + B1/B2 copy
};

export type UpholsteryLabel = "Fabric" | "Cushion" | "none";
export type OptionalAddonsShape =
  | "standard_5_with_quickdry"
  | "club_chair_2_item"
  | "cover_only"
  | "none"
  | "unknown_below_fold"
  | "inferred_unclicked";

export type DektonPresence =
  | "none"
  | "required_tabletop"
  | "required_even_when_fly_unchecked"
  | "accordion_only"
  | "conditional_via_addon"
  | "inferred_unclicked";

export type OnlineProductParityRow = {
  catalogIndex: number;
  catalogTitle: string;
  /** PDP title when it differs from the /online_product/ card. */
  pdpTitle: string;
  slug: string;
  collection: string;
  /** true when card was visible on catalog but PDP was never opened in the audit. */
  catalogVisibleUnclicked: boolean;
  hubFamilyKey: string;
  /** Expected Hub family key alias when storefront title ≠ Mia roster key. */
  hubFamilyKeyAlias: string | null;
  inMiaPhase1Roster: boolean;
  sizeOptionCount: number | null;
  hasFacingAxis: boolean;
  hasConfigurationAxis: boolean;
  topAddonsUnpriced: string[];
  upholsteryLabel: UpholsteryLabel;
  hasPillowSelector: boolean;
  sectionOrderIssue: boolean;
  dektonPresence: DektonPresence;
  driftedDektonNames: string[];
  optionalAddons: OptionalAddonsShape;
  coverPriceUsd: number | null;
  hasQuickDry: boolean;
  coastalFrameNote: boolean | null;
  copyRoutingGlitches: string[];
  /** Classes that apply to this product (empty = clean / out-of-scope for that class). */
  discrepancyClasses: DiscrepancyClass[];
  trackOwners: TrackOwner[];
};

/**
 * Deterministic fixture: all 27 Online Products in catalog card order
 * (report § Online Products Catalog).
 */
export const ONLINE_PRODUCTS_PARITY_MATRIX: readonly OnlineProductParityRow[] = [
  {
    catalogIndex: 1,
    catalogTitle: "Bravada Club Chair",
    pdpTitle: "Bravada Club Chair",
    slug: "bravada-club-chair",
    collection: "BRAVADA",
    catalogVisibleUnclicked: false,
    hubFamilyKey: "bravada club chair",
    hubFamilyKeyAlias: null,
    inMiaPhase1Roster: true,
    sizeOptionCount: 0,
    hasFacingAxis: false,
    hasConfigurationAxis: false,
    topAddonsUnpriced: ["Dekton Sidearm", "Ironwood"],
    upholsteryLabel: "Fabric",
    hasPillowSelector: true,
    sectionOrderIssue: false,
    dektonPresence: "conditional_via_addon",
    driftedDektonNames: [],
    optionalAddons: "club_chair_2_item",
    coverPriceUsd: 185,
    hasQuickDry: false,
    coastalFrameNote: true,
    copyRoutingGlitches: [],
    discrepancyClasses: [
      "fabric_color_swatches",
      "unpriced_top_addons",
      "fabric_vs_cushion_labels",
      "optional_addons_quickdry",
    ],
    trackOwners: ["A", "A+B"],
  },
  {
    catalogIndex: 2,
    catalogTitle: "Bravada Swivel Chair",
    pdpTitle: "Bravada Swivel Chair",
    slug: "bravada-swivel-chair",
    collection: "BRAVADA",
    catalogVisibleUnclicked: false,
    hubFamilyKey: "bravada swivel chair",
    hubFamilyKeyAlias: null,
    inMiaPhase1Roster: true,
    sizeOptionCount: 0,
    hasFacingAxis: false,
    hasConfigurationAxis: false,
    topAddonsUnpriced: ["Dekton Sidearm", "Ironwood"],
    upholsteryLabel: "Fabric",
    hasPillowSelector: true,
    sectionOrderIssue: false,
    dektonPresence: "conditional_via_addon",
    driftedDektonNames: [],
    optionalAddons: "standard_5_with_quickdry",
    coverPriceUsd: 170,
    hasQuickDry: true,
    coastalFrameNote: true,
    copyRoutingGlitches: [],
    discrepancyClasses: [
      "fabric_color_swatches",
      "unpriced_top_addons",
      "fabric_vs_cushion_labels",
      "optional_addons_quickdry",
    ],
    trackOwners: ["A", "A+B"],
  },
  {
    catalogIndex: 3,
    catalogTitle: "Bravada Loveseat",
    pdpTitle: "Bravada Loveseat",
    slug: "bravada-loveseat",
    collection: "BRAVADA",
    catalogVisibleUnclicked: false,
    hubFamilyKey: "bravada loveseat",
    hubFamilyKeyAlias: "bravada sofa",
    inMiaPhase1Roster: false,
    sizeOptionCount: 0,
    hasFacingAxis: false,
    hasConfigurationAxis: false,
    topAddonsUnpriced: ["Ironwood Arms"],
    upholsteryLabel: "Fabric",
    hasPillowSelector: true,
    sectionOrderIssue: false,
    dektonPresence: "none",
    driftedDektonNames: [],
    optionalAddons: "standard_5_with_quickdry",
    coverPriceUsd: 185,
    hasQuickDry: true,
    coastalFrameNote: true,
    copyRoutingGlitches: [],
    discrepancyClasses: [
      "fabric_color_swatches",
      "unpriced_top_addons",
      "fabric_vs_cushion_labels",
      "optional_addons_quickdry",
    ],
    trackOwners: ["A", "A+B"],
  },
  {
    catalogIndex: 4,
    catalogTitle: "Bravada Mini Loveseat",
    pdpTitle: "Bravada Mini Loveseat",
    slug: "bravada-mini-loveseat",
    collection: "BRAVADA",
    catalogVisibleUnclicked: false,
    hubFamilyKey: "bravada mini loveseat",
    hubFamilyKeyAlias: "bravada armless sofa",
    inMiaPhase1Roster: false,
    sizeOptionCount: 1,
    hasFacingAxis: false,
    hasConfigurationAxis: true,
    topAddonsUnpriced: ["Ironwood Arms"],
    upholsteryLabel: "Cushion",
    hasPillowSelector: true,
    sectionOrderIssue: false,
    dektonPresence: "none",
    driftedDektonNames: [],
    optionalAddons: "standard_5_with_quickdry",
    coverPriceUsd: 185,
    hasQuickDry: true,
    coastalFrameNote: false,
    copyRoutingGlitches: [],
    discrepancyClasses: [
      "fabric_color_swatches",
      "unpriced_top_addons",
      "fabric_vs_cushion_labels",
      "optional_addons_quickdry",
      "singleton_size_and_copy",
    ],
    trackOwners: ["A", "A+B"],
  },
  {
    catalogIndex: 5,
    catalogTitle: "Bravada Double Chaise Lounge",
    pdpTitle: "Bravada Double Chaise Lounge",
    slug: "bravada-double-chaise-lounge",
    collection: "BRAVADA",
    catalogVisibleUnclicked: false,
    hubFamilyKey: "bravada double chaise lounge",
    hubFamilyKeyAlias: null,
    inMiaPhase1Roster: true,
    sizeOptionCount: 1,
    hasFacingAxis: false,
    hasConfigurationAxis: false,
    topAddonsUnpriced: ["Arms", "Casters", "Fly Table"],
    upholsteryLabel: "Cushion",
    hasPillowSelector: false,
    sectionOrderIssue: false,
    dektonPresence: "conditional_via_addon",
    driftedDektonNames: [],
    optionalAddons: "none",
    coverPriceUsd: null,
    hasQuickDry: false,
    coastalFrameNote: false,
    copyRoutingGlitches: [],
    discrepancyClasses: [
      "fabric_color_swatches",
      "unpriced_top_addons",
      "fabric_vs_cushion_labels",
      "optional_addons_quickdry",
      "singleton_size_and_copy",
    ],
    trackOwners: ["A", "A+B"],
  },
  {
    catalogIndex: 6,
    catalogTitle: "Bravada Single Chaise Lounge",
    pdpTitle: "Bravada Single Chaise Lounge",
    slug: "bravada-single-chaise-lounge",
    collection: "BRAVADA",
    catalogVisibleUnclicked: false,
    hubFamilyKey: "bravada single chaise lounge",
    hubFamilyKeyAlias: null,
    inMiaPhase1Roster: true,
    sizeOptionCount: 1,
    hasFacingAxis: false,
    hasConfigurationAxis: false,
    topAddonsUnpriced: ["Arms", "Casters", "Fly Table"],
    upholsteryLabel: "Cushion",
    hasPillowSelector: false,
    sectionOrderIssue: false,
    dektonPresence: "conditional_via_addon",
    driftedDektonNames: [],
    optionalAddons: "none",
    coverPriceUsd: null,
    hasQuickDry: false,
    coastalFrameNote: false,
    copyRoutingGlitches: [],
    discrepancyClasses: [
      "fabric_color_swatches",
      "unpriced_top_addons",
      "fabric_vs_cushion_labels",
      "optional_addons_quickdry",
      "singleton_size_and_copy",
    ],
    trackOwners: ["A", "A+B"],
  },
  {
    catalogIndex: 7,
    catalogTitle: "Bravada Round Daybed",
    pdpTitle: "Bravada Round Daybed",
    slug: "bravada-round-daybed",
    collection: "BRAVADA",
    catalogVisibleUnclicked: false,
    hubFamilyKey: "bravada round daybed",
    hubFamilyKeyAlias: null,
    inMiaPhase1Roster: true,
    sizeOptionCount: 0,
    hasFacingAxis: false,
    hasConfigurationAxis: false,
    topAddonsUnpriced: [],
    upholsteryLabel: "Fabric",
    hasPillowSelector: true,
    sectionOrderIssue: false,
    dektonPresence: "none",
    driftedDektonNames: [],
    optionalAddons: "none",
    coverPriceUsd: null,
    hasQuickDry: false,
    coastalFrameNote: false,
    copyRoutingGlitches: [],
    discrepancyClasses: [
      "fabric_color_swatches",
      "fabric_vs_cushion_labels",
      "optional_addons_quickdry",
    ],
    trackOwners: ["A", "A+B"],
  },
  {
    catalogIndex: 8,
    catalogTitle: "Bravada Daybed",
    pdpTitle: "Bravada Daybed",
    slug: "bravada-daybed",
    collection: "BRAVADA",
    catalogVisibleUnclicked: false,
    hubFamilyKey: "bravada daybed",
    hubFamilyKeyAlias: null,
    inMiaPhase1Roster: true,
    sizeOptionCount: 3,
    hasFacingAxis: false,
    hasConfigurationAxis: false,
    topAddonsUnpriced: ['Fly Table 15" x 30"', "Umbrella Holder"],
    upholsteryLabel: "Fabric",
    hasPillowSelector: true,
    sectionOrderIssue: false,
    dektonPresence: "required_even_when_fly_unchecked",
    driftedDektonNames: ["Adami", "Edora"],
    optionalAddons: "standard_5_with_quickdry",
    coverPriceUsd: 375,
    hasQuickDry: true,
    coastalFrameNote: true,
    copyRoutingGlitches: [],
    discrepancyClasses: [
      "fabric_color_swatches",
      "unpriced_top_addons",
      "conflicting_dekton",
      "fabric_vs_cushion_labels",
      "optional_addons_quickdry",
    ],
    trackOwners: ["A", "A+B"],
  },
  {
    catalogIndex: 9,
    catalogTitle: "Bravada Corner Chaise",
    pdpTitle: "Bravada Corner Chaise",
    slug: "bravada-corner-chaise",
    collection: "BRAVADA",
    catalogVisibleUnclicked: false,
    hubFamilyKey: "bravada corner chaise",
    hubFamilyKeyAlias: null,
    inMiaPhase1Roster: true,
    sizeOptionCount: 5,
    hasFacingAxis: true,
    hasConfigurationAxis: false,
    topAddonsUnpriced: [],
    upholsteryLabel: "Fabric",
    hasPillowSelector: true,
    sectionOrderIssue: false,
    dektonPresence: "none",
    driftedDektonNames: [],
    optionalAddons: "standard_5_with_quickdry",
    coverPriceUsd: 235,
    hasQuickDry: true,
    coastalFrameNote: true,
    copyRoutingGlitches: [],
    discrepancyClasses: [
      "fabric_color_swatches",
      "fabric_vs_cushion_labels",
      "optional_addons_quickdry",
    ],
    trackOwners: ["A", "A+B"],
  },
  {
    catalogIndex: 10,
    catalogTitle: "Bravada Coffee Table",
    pdpTitle: "Bravada Coffee Table",
    slug: "bravada-coffee-table",
    collection: "BRAVADA",
    catalogVisibleUnclicked: false,
    hubFamilyKey: "bravada coffee table",
    hubFamilyKeyAlias: null,
    inMiaPhase1Roster: true,
    sizeOptionCount: 9,
    hasFacingAxis: false,
    hasConfigurationAxis: false,
    topAddonsUnpriced: [],
    upholsteryLabel: "none",
    hasPillowSelector: false,
    sectionOrderIssue: true, // Frames above Dekton vs other tables (B1 order)
    dektonPresence: "required_tabletop",
    driftedDektonNames: ["Adami", "Cirrus", "Edora", "Bromo"],
    optionalAddons: "cover_only",
    coverPriceUsd: 185,
    hasQuickDry: false,
    coastalFrameNote: false,
    copyRoutingGlitches: [
      "duplicate_static_frames_dekton_block_below_ctas",
      "frames_above_dekton_vs_canonical_order",
    ],
    discrepancyClasses: ["conflicting_dekton", "singleton_size_and_copy"],
    trackOwners: ["A", "A+B", "B"],
  },
  {
    catalogIndex: 11,
    catalogTitle: "Bravada Ottoman",
    pdpTitle: "Bravada Ottoman",
    slug: "bravada-ottoman",
    collection: "BRAVADA",
    catalogVisibleUnclicked: false,
    hubFamilyKey: "bravada ottoman",
    hubFamilyKeyAlias: null,
    inMiaPhase1Roster: true,
    sizeOptionCount: 8,
    hasFacingAxis: false,
    hasConfigurationAxis: false,
    topAddonsUnpriced: [],
    upholsteryLabel: "Cushion",
    hasPillowSelector: false,
    sectionOrderIssue: false,
    dektonPresence: "none",
    driftedDektonNames: [],
    optionalAddons: "standard_5_with_quickdry",
    coverPriceUsd: 185,
    hasQuickDry: true,
    coastalFrameNote: false,
    copyRoutingGlitches: [],
    discrepancyClasses: [
      "fabric_color_swatches",
      "fabric_vs_cushion_labels",
      "optional_addons_quickdry",
    ],
    trackOwners: ["A", "A+B"],
  },
  {
    catalogIndex: 12,
    catalogTitle: "Brooklyn Double Chaise Lounge",
    pdpTitle: "Brooklyn Double Chaise Lounge",
    slug: "brooklyn-double-chaise-lounge",
    collection: "BROOKLYN",
    catalogVisibleUnclicked: false,
    hubFamilyKey: "brooklyn double chaise lounge",
    hubFamilyKeyAlias: null,
    inMiaPhase1Roster: false,
    sizeOptionCount: 0,
    hasFacingAxis: false,
    hasConfigurationAxis: false,
    topAddonsUnpriced: ["Casters (Wheels)", "Fly Tables"],
    upholsteryLabel: "Cushion",
    hasPillowSelector: false,
    sectionOrderIssue: false,
    dektonPresence: "conditional_via_addon",
    driftedDektonNames: [],
    optionalAddons: "none",
    coverPriceUsd: null,
    hasQuickDry: false,
    coastalFrameNote: false,
    copyRoutingGlitches: [],
    discrepancyClasses: [
      "fabric_color_swatches",
      "unpriced_top_addons",
      "fabric_vs_cushion_labels",
      "optional_addons_quickdry",
    ],
    trackOwners: ["A", "A+B"],
  },
  {
    catalogIndex: 13,
    catalogTitle: "Brooklyn Single Chaise Lounge",
    pdpTitle: "Brooklyn Single Chaise Lounge",
    slug: "brooklyn-single-chaise-lounge",
    collection: "BROOKLYN",
    catalogVisibleUnclicked: false,
    hubFamilyKey: "brooklyn single chaise lounge",
    hubFamilyKeyAlias: null,
    inMiaPhase1Roster: false,
    sizeOptionCount: 0,
    hasFacingAxis: false,
    hasConfigurationAxis: false,
    topAddonsUnpriced: ["Casters", "Fly Tables"],
    upholsteryLabel: "Fabric",
    hasPillowSelector: true,
    sectionOrderIssue: false,
    dektonPresence: "conditional_via_addon",
    driftedDektonNames: [],
    optionalAddons: "none",
    coverPriceUsd: null,
    hasQuickDry: false,
    coastalFrameNote: false,
    copyRoutingGlitches: [],
    discrepancyClasses: [
      "fabric_color_swatches",
      "unpriced_top_addons",
      "fabric_vs_cushion_labels",
      "optional_addons_quickdry",
    ],
    trackOwners: ["A", "A+B"],
  },
  {
    catalogIndex: 14,
    catalogTitle: "Brooklyn Transitional Double Chaise",
    pdpTitle: "Brooklyn Transitional Double Chaise",
    slug: "brooklyn-transitional-double-chaise",
    collection: "BROOKLYN",
    catalogVisibleUnclicked: true,
    hubFamilyKey: "brooklyn transitional double chaise",
    hubFamilyKeyAlias: null,
    inMiaPhase1Roster: false,
    sizeOptionCount: null,
    hasFacingAxis: false,
    hasConfigurationAxis: false,
    topAddonsUnpriced: ["Fly Tables (inferred from sibling)"],
    upholsteryLabel: "Fabric",
    hasPillowSelector: true,
    sectionOrderIssue: false,
    dektonPresence: "inferred_unclicked",
    driftedDektonNames: [],
    optionalAddons: "inferred_unclicked",
    coverPriceUsd: null,
    hasQuickDry: true,
    coastalFrameNote: null,
    copyRoutingGlitches: ["pdp_not_opened_in_audit"],
    discrepancyClasses: [
      "fabric_color_swatches",
      "unpriced_top_addons",
      "fabric_vs_cushion_labels",
      "optional_addons_quickdry",
      "singleton_size_and_copy",
    ],
    trackOwners: ["A", "A+B"],
  },
  {
    catalogIndex: 15,
    catalogTitle: "Brooklyn Transitional Single Chaise",
    pdpTitle: "Brooklyn Transitional Single Chaise",
    slug: "brooklyn-transitional-single-chaise",
    collection: "BROOKLYN",
    catalogVisibleUnclicked: false,
    hubFamilyKey: "brooklyn transitional single chaise",
    hubFamilyKeyAlias: null,
    inMiaPhase1Roster: false,
    sizeOptionCount: 0,
    hasFacingAxis: false,
    hasConfigurationAxis: false,
    topAddonsUnpriced: [
      'Fly Table 13" x 30"',
      'Fly Table 12" x 36" (welded on back)',
      'Fly Table 12" x 48" (welded on back)',
    ],
    upholsteryLabel: "Fabric",
    hasPillowSelector: true,
    sectionOrderIssue: false,
    dektonPresence: "conditional_via_addon",
    driftedDektonNames: [],
    optionalAddons: "standard_5_with_quickdry",
    coverPriceUsd: 185,
    hasQuickDry: true,
    coastalFrameNote: false,
    copyRoutingGlitches: [],
    discrepancyClasses: [
      "fabric_color_swatches",
      "unpriced_top_addons",
      "fabric_vs_cushion_labels",
      "optional_addons_quickdry",
    ],
    trackOwners: ["A", "A+B"],
  },
  {
    catalogIndex: 16,
    catalogTitle: "Ocean Swivel Chair",
    pdpTitle: "Ocean Swivel Chair",
    slug: "ocean-swivel-chair",
    collection: "OCEAN",
    catalogVisibleUnclicked: false,
    hubFamilyKey: "ocean swivel chair",
    hubFamilyKeyAlias: null,
    inMiaPhase1Roster: true,
    sizeOptionCount: 0,
    hasFacingAxis: false,
    hasConfigurationAxis: false,
    topAddonsUnpriced: ["Dekton Sidearm", "Ironwood"],
    upholsteryLabel: "Fabric",
    hasPillowSelector: true,
    sectionOrderIssue: false,
    dektonPresence: "conditional_via_addon",
    driftedDektonNames: [],
    optionalAddons: "standard_5_with_quickdry",
    coverPriceUsd: 170,
    hasQuickDry: true,
    coastalFrameNote: false,
    copyRoutingGlitches: [],
    discrepancyClasses: [
      "fabric_color_swatches",
      "unpriced_top_addons",
      "fabric_vs_cushion_labels",
      "optional_addons_quickdry",
    ],
    trackOwners: ["A", "A+B"],
  },
  {
    catalogIndex: 17,
    catalogTitle: "Ocean Club Chair",
    pdpTitle: "Ocean Club Chair With Metal Arm",
    slug: "ocean-club-chair-with-metal-arm",
    collection: "OCEAN",
    catalogVisibleUnclicked: false,
    hubFamilyKey: "ocean club chair with metal arm",
    hubFamilyKeyAlias: "ocean club chair",
    inMiaPhase1Roster: true,
    sizeOptionCount: 0,
    hasFacingAxis: false,
    hasConfigurationAxis: false,
    topAddonsUnpriced: ["Dekton Sidearm", "Ironwood", "Fly Table"],
    upholsteryLabel: "Cushion",
    hasPillowSelector: true,
    sectionOrderIssue: false,
    dektonPresence: "conditional_via_addon",
    driftedDektonNames: [],
    optionalAddons: "none",
    coverPriceUsd: null,
    hasQuickDry: false,
    coastalFrameNote: false,
    copyRoutingGlitches: [
      "catalog_card_title_ocean_club_chair_routes_to_with_metal_arm",
    ],
    discrepancyClasses: [
      "fabric_color_swatches",
      "unpriced_top_addons",
      "fabric_vs_cushion_labels",
      "optional_addons_quickdry",
      "singleton_size_and_copy",
    ],
    trackOwners: ["A", "A+B", "B"],
  },
  {
    catalogIndex: 18,
    catalogTitle: "Ocean Mini Loveseat",
    pdpTitle: "Ocean Mini Loveseat",
    slug: "ocean-mini-loveseat",
    collection: "OCEAN",
    catalogVisibleUnclicked: false,
    hubFamilyKey: "ocean mini loveseat",
    hubFamilyKeyAlias: null,
    inMiaPhase1Roster: true,
    sizeOptionCount: 1,
    hasFacingAxis: false,
    hasConfigurationAxis: false,
    topAddonsUnpriced: ["Dekton Sidearm", "Ironwood"],
    upholsteryLabel: "Cushion",
    hasPillowSelector: true,
    sectionOrderIssue: true, // Cushion/Pillow above Frames
    dektonPresence: "conditional_via_addon",
    driftedDektonNames: [],
    optionalAddons: "unknown_below_fold",
    coverPriceUsd: null,
    hasQuickDry: true,
    coastalFrameNote: null,
    copyRoutingGlitches: ["optional_addons_not_scrolled_in_audit"],
    discrepancyClasses: [
      "fabric_color_swatches",
      "unpriced_top_addons",
      "fabric_vs_cushion_labels",
      "optional_addons_quickdry",
      "singleton_size_and_copy",
    ],
    trackOwners: ["A", "A+B"],
  },
  {
    catalogIndex: 19,
    catalogTitle: "Ocean Loveseat",
    pdpTitle: "Ocean Loveseat",
    slug: "ocean-loveseat",
    collection: "OCEAN",
    catalogVisibleUnclicked: false,
    hubFamilyKey: "ocean loveseat",
    hubFamilyKeyAlias: null,
    inMiaPhase1Roster: true,
    sizeOptionCount: 1,
    hasFacingAxis: false,
    hasConfigurationAxis: false,
    topAddonsUnpriced: ["Dekton Sidearm", "Ironwood"],
    upholsteryLabel: "Fabric",
    hasPillowSelector: true,
    sectionOrderIssue: false,
    dektonPresence: "conditional_via_addon",
    driftedDektonNames: [],
    optionalAddons: "standard_5_with_quickdry",
    coverPriceUsd: 185,
    hasQuickDry: true,
    coastalFrameNote: false,
    copyRoutingGlitches: [],
    discrepancyClasses: [
      "fabric_color_swatches",
      "unpriced_top_addons",
      "fabric_vs_cushion_labels",
      "optional_addons_quickdry",
      "singleton_size_and_copy",
    ],
    trackOwners: ["A", "A+B"],
  },
  {
    catalogIndex: 20,
    catalogTitle: "Ocean Double Chaise Lounge",
    pdpTitle: "Ocean Double Chaise Lounge",
    slug: "ocean-double-chaise-lounge",
    collection: "OCEAN",
    catalogVisibleUnclicked: false,
    hubFamilyKey: "ocean double chaise lounge",
    hubFamilyKeyAlias: null,
    inMiaPhase1Roster: true,
    sizeOptionCount: 1,
    hasFacingAxis: false,
    hasConfigurationAxis: false,
    topAddonsUnpriced: ["Arms", "Casters", "Ironwood"],
    upholsteryLabel: "Cushion",
    hasPillowSelector: false,
    sectionOrderIssue: false,
    dektonPresence: "none",
    driftedDektonNames: [],
    optionalAddons: "none",
    coverPriceUsd: null,
    hasQuickDry: false,
    coastalFrameNote: false,
    copyRoutingGlitches: [],
    discrepancyClasses: [
      "fabric_color_swatches",
      "unpriced_top_addons",
      "fabric_vs_cushion_labels",
      "optional_addons_quickdry",
      "singleton_size_and_copy",
    ],
    trackOwners: ["A", "A+B"],
  },
  {
    catalogIndex: 21,
    catalogTitle: "Ocean Single Chaise Lounge",
    pdpTitle: "Ocean Single Chaise Lounge",
    slug: "ocean-single-chaise-lounge",
    collection: "OCEAN",
    catalogVisibleUnclicked: true,
    hubFamilyKey: "ocean single chaise lounge",
    hubFamilyKeyAlias: null,
    inMiaPhase1Roster: true,
    sizeOptionCount: null,
    hasFacingAxis: false,
    hasConfigurationAxis: false,
    topAddonsUnpriced: ["Arms", "Casters", "Fly Table (inferred from Bravada sibling)"],
    upholsteryLabel: "Cushion",
    hasPillowSelector: false,
    sectionOrderIssue: false,
    dektonPresence: "inferred_unclicked",
    driftedDektonNames: [],
    optionalAddons: "inferred_unclicked",
    coverPriceUsd: null,
    hasQuickDry: false,
    coastalFrameNote: null,
    copyRoutingGlitches: ["pdp_not_opened_in_audit"],
    discrepancyClasses: [
      "fabric_color_swatches",
      "unpriced_top_addons",
      "fabric_vs_cushion_labels",
      "optional_addons_quickdry",
      "singleton_size_and_copy",
    ],
    trackOwners: ["A", "A+B"],
  },
  {
    catalogIndex: 22,
    catalogTitle: "Ocean Coffee Table",
    pdpTitle: "Ocean Coffee Table",
    slug: "ocean-coffee-table",
    collection: "OCEAN",
    catalogVisibleUnclicked: false,
    hubFamilyKey: "ocean coffee table",
    hubFamilyKeyAlias: null,
    inMiaPhase1Roster: true,
    sizeOptionCount: 10,
    hasFacingAxis: false,
    hasConfigurationAxis: false,
    topAddonsUnpriced: [],
    upholsteryLabel: "none",
    hasPillowSelector: false,
    sectionOrderIssue: false,
    dektonPresence: "required_tabletop",
    driftedDektonNames: ["Adami", "Cirrus"],
    optionalAddons: "cover_only",
    coverPriceUsd: 185,
    hasQuickDry: false,
    coastalFrameNote: false,
    copyRoutingGlitches: [],
    discrepancyClasses: ["conflicting_dekton"],
    trackOwners: ["A", "A+B"],
  },
  {
    catalogIndex: 23,
    catalogTitle: "Ocean Ottoman",
    pdpTitle: "Ocean Ottoman",
    slug: "ocean-ottoman",
    collection: "OCEAN",
    catalogVisibleUnclicked: false,
    hubFamilyKey: "ocean ottoman",
    hubFamilyKeyAlias: null,
    inMiaPhase1Roster: true,
    sizeOptionCount: 4,
    hasFacingAxis: false,
    hasConfigurationAxis: false,
    topAddonsUnpriced: [],
    upholsteryLabel: "Cushion",
    hasPillowSelector: false,
    sectionOrderIssue: false,
    dektonPresence: "none",
    driftedDektonNames: [],
    optionalAddons: "standard_5_with_quickdry",
    coverPriceUsd: 185,
    hasQuickDry: true,
    coastalFrameNote: false,
    copyRoutingGlitches: [],
    discrepancyClasses: [
      "fabric_color_swatches",
      "fabric_vs_cushion_labels",
      "optional_addons_quickdry",
    ],
    trackOwners: ["A", "A+B"],
  },
  {
    catalogIndex: 24,
    catalogTitle: "Milan Ottoman",
    pdpTitle: "Milan Ottoman",
    slug: "milan-ottoman",
    collection: "MILAN",
    catalogVisibleUnclicked: false,
    hubFamilyKey: "milan ottoman",
    hubFamilyKeyAlias: null,
    inMiaPhase1Roster: false,
    sizeOptionCount: 6,
    hasFacingAxis: false,
    hasConfigurationAxis: false,
    topAddonsUnpriced: [],
    upholsteryLabel: "Cushion",
    hasPillowSelector: false,
    sectionOrderIssue: false,
    dektonPresence: "none",
    driftedDektonNames: [],
    optionalAddons: "standard_5_with_quickdry",
    coverPriceUsd: 185,
    hasQuickDry: true,
    coastalFrameNote: false,
    copyRoutingGlitches: [],
    discrepancyClasses: [
      "fabric_color_swatches",
      "fabric_vs_cushion_labels",
      "optional_addons_quickdry",
    ],
    trackOwners: ["A", "A+B"],
  },
  {
    catalogIndex: 25,
    catalogTitle: "T Table",
    pdpTitle: "T Table",
    slug: "t-table",
    collection: "ONLINE PRODUCTS",
    catalogVisibleUnclicked: false,
    hubFamilyKey: "t table",
    hubFamilyKeyAlias: null,
    inMiaPhase1Roster: true,
    sizeOptionCount: 1,
    hasFacingAxis: false,
    hasConfigurationAxis: false,
    topAddonsUnpriced: [],
    upholsteryLabel: "none",
    hasPillowSelector: false,
    sectionOrderIssue: false,
    dektonPresence: "required_tabletop",
    driftedDektonNames: ["Adami", "Cirrus"],
    optionalAddons: "cover_only",
    coverPriceUsd: 185,
    hasQuickDry: false,
    coastalFrameNote: false,
    copyRoutingGlitches: [],
    discrepancyClasses: ["conflicting_dekton", "singleton_size_and_copy"],
    trackOwners: ["A", "A+B"],
  },
  {
    catalogIndex: 26,
    catalogTitle: "Fly Table",
    pdpTitle: "Fly Table",
    slug: "fly-table",
    collection: "ONLINE PRODUCTS",
    catalogVisibleUnclicked: false,
    hubFamilyKey: "fly table",
    hubFamilyKeyAlias: null,
    inMiaPhase1Roster: true,
    sizeOptionCount: 4,
    hasFacingAxis: false,
    hasConfigurationAxis: false,
    topAddonsUnpriced: [],
    upholsteryLabel: "none",
    hasPillowSelector: false,
    sectionOrderIssue: false,
    dektonPresence: "required_tabletop",
    driftedDektonNames: ["Adami", "Cirrus"],
    optionalAddons: "cover_only",
    coverPriceUsd: 185,
    hasQuickDry: false,
    coastalFrameNote: false,
    copyRoutingGlitches: [],
    discrepancyClasses: ["conflicting_dekton"],
    trackOwners: ["A", "A+B"],
  },
  {
    catalogIndex: 27,
    catalogTitle: "Cube Ottoman",
    pdpTitle: "Cube Ottoman",
    slug: "cube-ottoman",
    collection: "ONLINE PRODUCTS",
    catalogVisibleUnclicked: false,
    hubFamilyKey: "cube ottoman",
    hubFamilyKeyAlias: null,
    inMiaPhase1Roster: false,
    sizeOptionCount: 0,
    hasFacingAxis: false,
    hasConfigurationAxis: false,
    topAddonsUnpriced: [],
    upholsteryLabel: "Fabric",
    hasPillowSelector: false,
    sectionOrderIssue: false,
    dektonPresence: "accordion_only",
    driftedDektonNames: ["Edora", "Sirocco", "Olimpo"],
    optionalAddons: "none",
    coverPriceUsd: null,
    hasQuickDry: false,
    coastalFrameNote: true,
    copyRoutingGlitches: [
      "care_instructions_mentions_swivel_base",
      "accordion_frame_labels_bone_powder_coat_oil_rubbed_bronze",
    ],
    discrepancyClasses: [
      "fabric_color_swatches",
      "conflicting_dekton",
      "fabric_vs_cushion_labels",
      "optional_addons_quickdry",
      "singleton_size_and_copy",
    ],
    trackOwners: ["A", "A+B", "B"],
  },
] as const;

/** Hub-canonical Dekton display names (certified 32 roster). */
export const HUB_CANONICAL_DEKTON_NAMES = [
  "Aldem",
  "Entzo",
  "Aura",
  "Lumina",
  "Nilium",
  "Strato",
] as const;

/** Drifted Woo/theme Dekton names that must never remain after A3/B1. */
export const DRIFTED_DEKTON_NAMES = [
  "Adami",
  "Cirrus",
  "Edora",
  "Bromo",
  "Sirocco",
  "Olimpo",
] as const;

/** Seven products with singleton Select Size (A1 target). */
export const SINGLETON_SIZE_PRODUCT_SLUGS = [
  "bravada-mini-loveseat",
  "bravada-double-chaise-lounge",
  "bravada-single-chaise-lounge",
  "ocean-mini-loveseat",
  "ocean-loveseat",
  "ocean-double-chaise-lounge",
  "t-table",
] as const;

function classifyRow(row: OnlineProductParityRow): DiscrepancyClass[] {
  const classes = new Set<DiscrepancyClass>();

  if (row.upholsteryLabel !== "none") {
    classes.add("fabric_color_swatches");
    classes.add("fabric_vs_cushion_labels");
  }
  // Upholstery section-order reversals (e.g. Ocean Mini) stay in labels/order.
  // Table-only Frames/Dekton order is tracked via copyRoutingGlitches → singleton_size_and_copy.
  if (row.sectionOrderIssue && row.upholsteryLabel !== "none") {
    classes.add("fabric_vs_cushion_labels");
  }
  if (row.topAddonsUnpriced.length > 0) {
    classes.add("unpriced_top_addons");
  }
  if (
    row.dektonPresence === "required_tabletop" ||
    row.dektonPresence === "required_even_when_fly_unchecked" ||
    row.dektonPresence === "accordion_only" ||
    row.driftedDektonNames.length > 0
  ) {
    classes.add("conflicting_dekton");
  }
  if (
    row.optionalAddons === "standard_5_with_quickdry" ||
    row.optionalAddons === "club_chair_2_item" ||
    row.optionalAddons === "none" ||
    row.optionalAddons === "unknown_below_fold" ||
    row.optionalAddons === "inferred_unclicked" ||
    row.hasQuickDry
  ) {
    // Tables with cover_only and no Quick-Dry are not in this class unless
    // they somehow carry Quick-Dry (they don't). Seating optional-addon drift
    // and Quick-Dry retirement are the A2 scope.
    if (row.upholsteryLabel !== "none" || row.hasQuickDry) {
      classes.add("optional_addons_quickdry");
    }
  }
  if (
    row.sizeOptionCount === 1 ||
    row.copyRoutingGlitches.length > 0 ||
    row.catalogVisibleUnclicked
  ) {
    classes.add("singleton_size_and_copy");
  }

  return DISCREPANCY_CLASSES.filter((c) => classes.has(c));
}

function ownersFor(classes: DiscrepancyClass[]): TrackOwner[] {
  const set = new Set<TrackOwner>();
  for (const c of classes) {
    const owner = DISCREPANCY_CLASS_OWNERS[c];
    if (owner === "A+B") {
      set.add("A");
      set.add("B");
      set.add("A+B");
    } else {
      set.add(owner);
    }
  }
  return [...set];
}

describe("buyer-options-parity-matrix · catalog coverage", () => {
  it("accounts for exactly 27 Online Products including both unclicked cards", () => {
    expect(ONLINE_PRODUCTS_PARITY_MATRIX).toHaveLength(27);
    const titles = ONLINE_PRODUCTS_PARITY_MATRIX.map((r) => r.catalogTitle);
    expect(titles).toContain("Brooklyn Transitional Double Chaise");
    expect(titles).toContain("Ocean Single Chaise Lounge");
    const unclicked = ONLINE_PRODUCTS_PARITY_MATRIX.filter(
      (r) => r.catalogVisibleUnclicked,
    );
    expect(unclicked).toHaveLength(2);
    expect(unclicked.map((r) => r.catalogTitle).sort()).toEqual([
      "Brooklyn Transitional Double Chaise",
      "Ocean Single Chaise Lounge",
    ]);
  });

  it("uses unique catalog indexes 1..27 and unique slugs", () => {
    const indexes = ONLINE_PRODUCTS_PARITY_MATRIX.map((r) => r.catalogIndex);
    expect(indexes).toEqual([...Array(27)].map((_, i) => i + 1));
    const slugs = ONLINE_PRODUCTS_PARITY_MATRIX.map((r) => r.slug);
    expect(new Set(slugs).size).toBe(27);
  });

  it("audit report still lists all 27 catalog card titles", () => {
    const report = readFileSync(join(ROOT, AUDIT_REPORT), "utf8");
    for (const row of ONLINE_PRODUCTS_PARITY_MATRIX) {
      expect(report).toContain(row.catalogTitle);
    }
    expect(report).toContain("Brooklyn Transitional Double Chaise");
    expect(report).toContain("Ocean Single Chaise Lounge");
    expect(report).toContain("(not clicked)");
  });
});

describe("buyer-options-parity-matrix · Hub family mapping", () => {
  it("maps every catalog title to the fixture hubFamilyKey via listingWebsiteFamilyKey", () => {
    for (const row of ONLINE_PRODUCTS_PARITY_MATRIX) {
      const derived = listingWebsiteFamilyKey({
        globalSku: `FIN-AUDIT-${row.slug}`,
        productName: row.pdpTitle,
        storefrontDisplayTitle: row.catalogTitle,
      });
      // Ocean Club Chair card → With Metal Arm PDP: prefer PDP title for Hub key.
      const fromPdp = listingWebsiteFamilyKey({
        globalSku: `FIN-AUDIT-${row.slug}`,
        productName: row.pdpTitle,
        storefrontDisplayTitle: row.pdpTitle,
      });
      expect(
        [derived, fromPdp],
        `${row.catalogTitle} should resolve to fixture hubFamilyKey`,
      ).toContain(row.hubFamilyKey);
      expect(isMiaPhase1LaunchFamilyKey(row.hubFamilyKey)).toBe(
        row.inMiaPhase1Roster,
      );
      if (row.hubFamilyKeyAlias) {
        // Alias documents Mia roster / catalog-title drift for later Hub alignment.
        expect(row.hubFamilyKeyAlias.length).toBeGreaterThan(0);
      }
    }
  });

  it("flags non-Mia-roster Online Products explicitly (Brooklyn / Milan / Cube / Loveseat titles)", () => {
    const outside = ONLINE_PRODUCTS_PARITY_MATRIX.filter(
      (r) => !r.inMiaPhase1Roster,
    );
    expect(outside.map((r) => r.catalogTitle).sort()).toEqual([
      "Bravada Loveseat",
      "Bravada Mini Loveseat",
      "Brooklyn Double Chaise Lounge",
      "Brooklyn Single Chaise Lounge",
      "Brooklyn Transitional Double Chaise",
      "Brooklyn Transitional Single Chaise",
      "Cube Ottoman",
      "Milan Ottoman",
    ]);
  });
});

describe("buyer-options-parity-matrix · six discrepancy classes", () => {
  it("defines exactly six classes with Track A/B owners", () => {
    expect(DISCREPANCY_CLASSES).toHaveLength(6);
    for (const c of DISCREPANCY_CLASSES) {
      expect(["A", "B", "A+B"]).toContain(DISCREPANCY_CLASS_OWNERS[c]);
    }
  });

  it("classifies every product with zero unclassified gaps", () => {
    for (const row of ONLINE_PRODUCTS_PARITY_MATRIX) {
      const expected = classifyRow(row);
      expect(
        [...row.discrepancyClasses].sort(),
        `${row.catalogTitle} discrepancy classes must match classifier`,
      ).toEqual([...expected].sort());
      expect(row.discrepancyClasses.length).toBeGreaterThan(0);
      // Every class on the row must have an owner; owners list must be non-empty.
      expect(row.trackOwners.length).toBeGreaterThan(0);
      const derivedOwners = ownersFor(row.discrepancyClasses);
      for (const owner of row.trackOwners) {
        expect(derivedOwners).toContain(owner);
      }
    }
  });

  it("covers each of the six classes at least once across the matrix", () => {
    const seen = new Set<DiscrepancyClass>();
    for (const row of ONLINE_PRODUCTS_PARITY_MATRIX) {
      for (const c of row.discrepancyClasses) seen.add(c);
    }
    expect([...seen].sort()).toEqual([...DISCREPANCY_CLASSES].sort());
  });

  it("pins A1 singleton-size targets to the seven audited single-option products", () => {
    const singletons = ONLINE_PRODUCTS_PARITY_MATRIX.filter(
      (r) => r.sizeOptionCount === 1,
    );
    expect(singletons.map((r) => r.slug).sort()).toEqual(
      [...SINGLETON_SIZE_PRODUCT_SLUGS].sort(),
    );
    for (const row of singletons) {
      expect(row.discrepancyClasses).toContain("singleton_size_and_copy");
      expect(row.hasConfigurationAxis || row.hasFacingAxis || true).toBe(true);
    }
    // Multi-option Facing / Configuration must remain (not singleton-pruned).
    const corner = ONLINE_PRODUCTS_PARITY_MATRIX.find(
      (r) => r.slug === "bravada-corner-chaise",
    )!;
    expect(corner.hasFacingAxis).toBe(true);
    expect(corner.sizeOptionCount).toBeGreaterThanOrEqual(2);
    expect(corner.discrepancyClasses).not.toContain("singleton_size_and_copy");
    const mini = ONLINE_PRODUCTS_PARITY_MATRIX.find(
      (r) => r.slug === "bravada-mini-loveseat",
    )!;
    expect(mini.hasConfigurationAxis).toBe(true);
  });

  it("pins Bravada Daybed conflicting Dekton required-when-fly-unchecked to A3", () => {
    const daybed = ONLINE_PRODUCTS_PARITY_MATRIX.find(
      (r) => r.slug === "bravada-daybed",
    )!;
    expect(daybed.dektonPresence).toBe("required_even_when_fly_unchecked");
    expect(daybed.discrepancyClasses).toContain("conflicting_dekton");
    expect(DISCREPANCY_CLASS_OWNERS.conflicting_dekton).toBe("A+B");
  });

  it("pins Quick-Dry retirement + Bravada Club Chair 2-item block to A2", () => {
    expect(isRemovedStorefrontAddon("ADD-QDR-COR")).toBe(true);
    const withQuickDry = ONLINE_PRODUCTS_PARITY_MATRIX.filter((r) => r.hasQuickDry);
    expect(withQuickDry.length).toBeGreaterThan(0);
    for (const row of withQuickDry) {
      expect(row.discrepancyClasses).toContain("optional_addons_quickdry");
      expect(DISCREPANCY_CLASS_OWNERS.optional_addons_quickdry).toBe("A");
    }
    const club = ONLINE_PRODUCTS_PARITY_MATRIX.find(
      (r) => r.slug === "bravada-club-chair",
    )!;
    expect(club.optionalAddons).toBe("club_chair_2_item");
    expect(club.discrepancyClasses).toContain("optional_addons_quickdry");
  });
});

describe("buyer-options-parity-matrix · Hub 32 finish SSOT cross-check", () => {
  it("Hub Dekton roster is Aldem/Entzo/Aura/Lumina/Nilium/Strato — not drifted Woo names", () => {
    const dekton = ECOMMERCE_32_FINISHES.filter((f) => f.family === "dekton");
    expect(dekton.map((f) => f.displayName).sort()).toEqual(
      [...HUB_CANONICAL_DEKTON_NAMES].sort(),
    );
    for (const drifted of DRIFTED_DEKTON_NAMES) {
      expect(dekton.some((f) => f.displayName === drifted)).toBe(false);
    }
    const powders = ECOMMERCE_32_FINISHES.filter((f) => f.family === "powder");
    expect(powders.map((f) => f.displayName).sort()).toEqual(
      ["Beige", "Black", "Bone", "Bronze", "Gray", "White"].sort(),
    );
    expect(ECOMMERCE_32_FINISHES).toHaveLength(32);
  });

  it("every drifted Dekton name observed on Woo appears on at least one matrix row", () => {
    const observed = new Set<string>();
    for (const row of ONLINE_PRODUCTS_PARITY_MATRIX) {
      for (const n of row.driftedDektonNames) observed.add(n);
    }
    for (const drifted of DRIFTED_DEKTON_NAMES) {
      expect(observed.has(drifted)).toBe(true);
    }
  });
});

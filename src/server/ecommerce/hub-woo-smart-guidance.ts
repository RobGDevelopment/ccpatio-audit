/**
 * Plain-English Smart Guidance for Hub vs Woo comparison sections.
 * Copy is written for showroom / office staff with zero technical background.
 * Do not introduce developer jargon in any user-facing string.
 */

import type { WooHubDiffField } from "@/server/ecommerce/woo-hub-comparison-fields-pure";

export type SmartGuidanceSource = "hub" | "woo";

export type HubWooSmartGuidance = {
  field: WooHubDiffField;
  /** Operator-facing section title (plain English). */
  plainLabel: string;
  recommended: SmartGuidanceSource;
  recommendedBadge: "Recommended: Hub" | "Recommended: Website";
  whyRecommended: string;
  otherOptionConsequence: string;
  /** Optional prominent warning shown on sensitive website-owned fields. */
  warningBanner?: string | null;
  /** Always set when Use Woo is disabled; shown in the UI (not hover-only). */
  useWooDisabledReason: string | null;
  /** Always set when Use Hub would be disabled (rare); shown in the UI. */
  useHubDisabledReason: string | null;
};

export type SmartGuidanceFieldInput = {
  field: WooHubDiffField;
  acceptAllowed: boolean;
  ssotProtected?: boolean;
  differs?: boolean;
  hubValue?: string | number | null;
  wooValue?: string | number | null;
};

const PLAIN_LABELS: Record<WooHubDiffField, string> = {
  aluminum_msrp: "Website Price",
  sale_price: "Sale Price",
  storefront_display_title: "Product Title on Website",
  marketing_description: "Full Product Story",
  construction_details: "Materials & Care",
  warranty_summary: "Warranty",
  seo_title: "Google Search Title",
  seo_description: "Google Search Summary",
  subheader_text: "Product Subtitle / Size Line (Under Title on Website)",
  image_url: "Main Product Photo",
  gallery_images: "Extra Gallery Photos",
  sku: "Product Code",
  stock_status: "For Sale Status",
  category_attributes: "Website Categories & Options",
  dimensions_summary: "Product Sizes & Weight",
  model_3d_glb_url: "3D Preview File",
  model_3d_usdz_url: "Phone AR Preview File",
  product_video_url: "Product Video Link",
  acf_meta_summary: "Website Extra Fields (read-only)",
  slug: "Website Address Name",
  variations: "Product Sizes (Size Menu)",
};

function isEmpty(value: string | number | null | undefined): boolean {
  if (value == null) return true;
  if (typeof value === "number") return false;
  return value.trim() === "" || value.trim() === "—";
}

function recommendHub(
  field: WooHubDiffField,
  why: string,
  other: string,
  useWooDisabledReason: string | null,
): HubWooSmartGuidance {
  return {
    field,
    plainLabel: PLAIN_LABELS[field],
    recommended: "hub",
    recommendedBadge: "Recommended: Hub",
    whyRecommended: why,
    otherOptionConsequence: other,
    warningBanner: null,
    useWooDisabledReason,
    useHubDisabledReason: null,
  };
}

function recommendWebsite(
  field: WooHubDiffField,
  why: string,
  other: string,
  warningBanner: string | null = null,
): HubWooSmartGuidance {
  return {
    field,
    plainLabel: PLAIN_LABELS[field],
    recommended: "woo",
    recommendedBadge: "Recommended: Website",
    whyRecommended: why,
    otherOptionConsequence: other,
    warningBanner,
    useWooDisabledReason: null,
    useHubDisabledReason: null,
  };
}

/**
 * Rule-based guidance for one Hub vs Woo comparison section.
 * Hub is the default recommended source for every writable merchandising field.
 */
export function buildHubWooSmartGuidance(
  input: SmartGuidanceFieldInput,
): HubWooSmartGuidance {
  const { field, acceptAllowed } = input;
  const hubEmpty = isEmpty(input.hubValue);

  switch (field) {
    case "aluminum_msrp":
      return recommendHub(
        field,
        "The Hub holds the approved showroom price used for quotes and the website.",
        "If you pick the website price instead, the live price can drift away from the approved price list and confuse quotes.",
        acceptAllowed
          ? null
          : "Use Website is off because there is no website price to copy.",
      );

    case "sale_price":
      return recommendHub(
        field,
        "Sale prices should be set in the Hub so promotions stay controlled.",
        "Picking the website sale price can put an old or unexpected discount live without Hub review.",
        acceptAllowed
          ? null
          : "Use Website is off because there is no website sale price to copy, or this field is locked.",
      );

    case "sku":
      return recommendHub(
        field,
        "Product codes come from the Hub so the factory, quotes, and website all match.",
        "The website cannot safely change a product code — that would break matching across systems.",
        "Use Website is turned off for product codes. Codes are owned by the Hub only.",
      );

    case "stock_status":
      return recommendHub(
        field,
        "For-sale visibility is managed from the Hub listing controls.",
        "This row is for comparison only and cannot copy website status into the Hub.",
        "Use Website is turned off — this status row is view-only.",
      );

    case "category_attributes":
      return recommendWebsite(
        field,
        "The website controls which featured pages and main catalog pages display this product. Keeping Use Website leaves existing website categories intact.",
        "Warning: overwriting website categories can hide this product from featured pages and main catalog pages on the website.",
        "Warning: overwriting website categories can hide this product from featured pages and main catalog pages. Keep Use Website selected unless you intentionally want to change categories on the website.",
      );

    case "acf_meta_summary":
      return recommendHub(
        field,
        "Extra website fields are shown so you can spot mismatches; they are not edited here.",
        "These website-only extras cannot be imported into the Hub from this screen.",
        "Use Website is turned off — this section is for viewing only.",
      );

    case "dimensions_summary":
      return recommendHub(
        field,
        "Factory product sizes and weight live in the Hub and drive shipping and size menus.",
        "Picking website sizes can overwrite factory measurements and throw off freight and size labels.",
        acceptAllowed
          ? null
          : "Use Website is turned off unless Hub sizes are empty. We never overwrite Hub factory sizes that already exist.",
      );

    case "subheader_text":
      return recommendHub(
        field,
        "This is the size / subtitle line shown under the product title on the website. The selected size displays here automatically on the website.",
        "Picking the website version can replace Mia’s under-title line with older website wording.",
        acceptAllowed
          ? null
          : !hubEmpty
            ? "Use Website is turned off because the Hub already has a subtitle. Clear or edit it in the Hub if you need a different line."
            : "Use Website is turned off for this field right now.",
      );

    case "construction_details":
      return recommendHub(
        field,
        "Materials & Care explains the marine-grade aluminum frame construction and cleaning steps for customers.",
        "Picking website wording directly can bring back old steel-frame copy unless it is cleaned first.",
        acceptAllowed
          ? null
          : !hubEmpty
            ? "Use Website is turned off because the Hub already has Materials & Care details."
            : "Use Website is turned off for this field right now.",
      );

    case "warranty_summary":
      return recommendHub(
        field,
        "Warranty stays consistent in the Hub: 5-Year CC Patio Structural Warranty for Phoenix-built pieces and 1-Year Manufacturer Warranty for partner brands.",
        "Picking unreviewed website warranty wording can show the wrong warranty length to buyers.",
        acceptAllowed
          ? null
          : !hubEmpty
            ? "Use Website is turned off because the Hub already has a warranty saved."
            : "Use Website is turned off for this field right now.",
      );

    case "seo_title":
      return recommendHub(
        field,
        "A clean Google Search Title under 60 characters helps shoppers find this exact product on Google.",
        "Picking an older website title can bring back messy size numbers or repeated category words.",
        acceptAllowed
          ? null
          : !hubEmpty
            ? "Use Website is turned off because the Hub already has a Google Search Title."
            : "Use Website is turned off for this field right now.",
      );

    case "storefront_display_title":
      return recommendHub(
        field,
        "The Hub product title is what customers should see as the main name on the website.",
        "Picking the website title can bring back an older or messy name.",
        acceptAllowed
          ? null
          : !hubEmpty
            ? "Use Website is turned off because the Hub already has a title. Edit the Hub title if it needs fixing."
            : "Use Website is turned off for this field right now.",
      );

    case "marketing_description":
      return recommendHub(
        field,
        "The full product story should be approved in the Hub before it goes live.",
        "Picking the website story can restore outdated marketing copy on quotes and the site.",
        acceptAllowed
          ? null
          : !hubEmpty
            ? "Use Website is turned off because the Hub already has a product story."
            : "Use Website is turned off for this field right now.",
      );

    case "seo_description":
      return recommendHub(
        field,
        "The short blurb under cards and listings should be curated in the Hub.",
        "Picking the website blurb can put unreviewed short text live.",
        acceptAllowed
          ? null
          : !hubEmpty
            ? "Use Website is turned off because the Hub already has a short blurb."
            : "Use Website is turned off for this field right now.",
      );

    case "image_url":
      return recommendHub(
        field,
        "The main product photo should come from the Hub media library so the catalog stays consistent.",
        "Picking the website photo can replace a curated Hub image with an older website shot.",
        acceptAllowed
          ? null
          : "Use Website is turned off unless the Hub photo is empty and the website has one to fill in.",
      );

    case "gallery_images":
      return recommendHub(
        field,
        "Extra photos should be managed in the Hub gallery studio.",
        "Picking website photos can wipe or reshuffle the Hub gallery set.",
        acceptAllowed
          ? null
          : "Use Website is turned off unless the Hub gallery is empty and the website has photos to fill in.",
      );

    case "model_3d_glb_url":
      return recommendHub(
        field,
        "The interactive 3D preview file should be staged from the Hub studio.",
        "Picking the website file can replace a Hub-approved 3D preview.",
        acceptAllowed
          ? null
          : "Use Website is turned off unless the Hub 3D preview is empty and the website has a file.",
      );

    case "model_3d_usdz_url":
      return recommendHub(
        field,
        "The phone AR preview file should be staged from the Hub studio.",
        "Picking the website file can replace a Hub-approved phone preview.",
        acceptAllowed
          ? null
          : "Use Website is turned off unless the Hub phone preview is empty and the website has a file.",
      );

    case "product_video_url":
      return recommendHub(
        field,
        "Product video links should be saved in the Hub so they sync cleanly to the website.",
        "Picking the website video link can restore an outdated or broken link.",
        acceptAllowed
          ? null
          : !hubEmpty
            ? "Use Website is turned off because the Hub already has a video link."
            : "Use Website is turned off for this field right now.",
      );

    case "slug":
      return recommendHub(
        field,
        "The website address name should stay stable. For left/right or size child rows, the shared address belongs to the parent product — not the child row.",
        "Picking a different website address name can change the product page link customers already use, or fight the parent product's shared address.",
        acceptAllowed
          ? null
          : !hubEmpty
            ? "Use Website is turned off because the Hub already has a website address name, or this child row cannot change the parent's shared address."
            : "Use Website is turned off for this field right now — child rows cannot override the parent website address name.",
      );

    case "variations":
      return recommendHub(
        field,
        "Product sizes in the Hub drive the website size menu and pricing per size.",
        "Picking website sizes records the website set for undo, but can leave Hub size codes out of date until you refresh sizes in Edit Details.",
        acceptAllowed
          ? null
          : "Use Website is turned off unless the website shows size differences to review.",
      );

    default: {
      const _exhaustive: never = field;
      return recommendHub(
        _exhaustive,
        "Keep the Hub as the main product record.",
        "Picking the website value can overwrite Hub data.",
        acceptAllowed ? null : "Use Website is turned off for this field.",
      );
    }
  }
}

/** Build guidance for every field in a comparison list. */
export function buildHubWooSmartGuidanceForFields(
  fields: SmartGuidanceFieldInput[],
): HubWooSmartGuidance[] {
  return fields.map(buildHubWooSmartGuidance);
}

/** Forbidden jargon that must never appear in operator-facing guidance copy. */
export const SMART_GUIDANCE_FORBIDDEN_JARGON = [
  "SSOT",
  "ACF",
  "JSON",
  "GLB",
  "USDZ",
  "API",
  "metadata",
  "schema",
  "payload",
] as const;

export function guidanceCopyContainsForbiddenJargon(text: string): string | null {
  const upper = text.toUpperCase();
  for (const term of SMART_GUIDANCE_FORBIDDEN_JARGON) {
    if (upper.includes(term.toUpperCase())) return term;
  }
  return null;
}

export function assertGuidancePlainEnglish(g: HubWooSmartGuidance): void {
  const blobs = [
    g.plainLabel,
    g.recommendedBadge,
    g.whyRecommended,
    g.otherOptionConsequence,
    g.warningBanner ?? "",
    g.useWooDisabledReason ?? "",
    g.useHubDisabledReason ?? "",
  ];
  for (const blob of blobs) {
    const hit = guidanceCopyContainsForbiddenJargon(blob);
    if (hit) {
      throw new Error(`Smart guidance for ${g.field} contains forbidden jargon: ${hit}`);
    }
  }
}

/**
 * Map Hub product subtitle / size line into the Hub → Woo meta entry used by
 * surgical sync and the website under-title script.
 */
export function mapSubheaderTextToWooMeta(
  subheaderText: string | null | undefined,
): { key: "_ccpatio_subheader_text"; value: string } | null {
  if (typeof subheaderText !== "string") return null;
  return {
    key: "_ccpatio_subheader_text",
    value: subheaderText.trim(),
  };
}

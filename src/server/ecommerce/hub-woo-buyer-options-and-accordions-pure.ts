/**
 * Hub vs Woo buyer-selection options + bottom product-page accordion previews.
 * Plain English only — no developer jargon in operator-facing strings.
 * Read-only comparison helpers; never flips live mutation / ledger modes.
 */

import {
  ecommerceFinishesByCategory,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  buildFinishLabelSectionMeta,
  COASTAL_ALUMINUM_FRAME_NOTE,
  FRAME_SECTION_LABEL,
  surfaceProfileRequiresDekton,
  websiteFamilyKeyFor,
} from "@/server/ecommerce/website-families";
import {
  applyTopAddonMigrationAssignments,
  mergeAddonCatalogWithTopMigration,
  resolveListingStorefrontAddons,
  topAddonMigrationCatalogViews,
  type AssignedAddonEntry,
  type StorefrontAddonView,
} from "@/server/ecommerce/storefront-addons";
import { inferSurfaceProfile } from "@/server/ecommerce/portal-readiness";
import { guidanceCopyContainsForbiddenJargon } from "@/server/ecommerce/hub-woo-smart-guidance";

export const HUB_WOO_ACCORDION_SECTION_TITLES = [
  "Product Details",
  "Care Instructions",
  "Powder-Coated Frames",
  "Sunbrella® & Ultraleather® Fabrics",
  "Dekton®",
] as const;

export type HubWooAccordionSectionTitle =
  (typeof HUB_WOO_ACCORDION_SECTION_TITLES)[number];

export type HubWooComparisonSideSummary = {
  title: string;
  hubValue: string;
  wooValue: string;
  differs: boolean;
  recommendation: "Recommended: Hub" | "Recommended: Website" | "Match";
  whyRecommended: string;
};

export type HubWooBuyerOptionsComparison = {
  sections: HubWooComparisonSideSummary[];
};

export type HubWooAccordionComparison = {
  sections: HubWooComparisonSideSummary[];
};

export type HubWooBuyerOptionsInput = {
  globalSku: string;
  productName?: string | null;
  storefrontDisplayTitle?: string | null;
  attributes?: Record<string, unknown> | null;
  assignedAddons?: AssignedAddonEntry[] | null;
  /** Optional database add-on catalog merged with standard upgrades. */
  catalogAddons?: StorefrontAddonView[] | null;
  /** Website meta / attribute summaries already parsed for Hub vs Woo. */
  woo?: {
    upholsteryLabel?: string | null;
    pillowLabel?: string | null;
    frameSectionLabel?: string | null;
    coastalFrameNote?: boolean | null;
    coastalFrameNoteText?: string | null;
    powderSwatchNames?: string[] | null;
    fabricSwatchNames?: string[] | null;
    dektonSwatchNames?: string[] | null;
    addonLabels?: string[] | null;
    dektonRequired?: boolean | null;
    attributesSummary?: string | null;
  } | null;
};

const POWDER_NAMES = () =>
  ecommerceFinishesByCategory("powder").map((f) => f.displayName);

const SUNBRELLA_NAMES = () =>
  ecommerceFinishesByCategory("fabric")
    .filter((f) => f.family === "sunbrella")
    .map((f) => f.displayName);

const ULTRALEATHER_NAMES = () =>
  ecommerceFinishesByCategory("fabric")
    .filter((f) => f.family === "ultraleather")
    .map((f) => f.displayName);

const DEKTON_NAMES = () =>
  ecommerceFinishesByCategory("dekton").map((f) => f.displayName);

/** Canonical CC Patio catalog copy for bottom expandable sections. */
export const HUB_CATALOG_ACCORDION_COPY: Record<
  HubWooAccordionSectionTitle,
  string
> = {
  "Product Details":
    "American steel or aluminum frame built in Phoenix, AZ. Zinc-gel epoxy primer and outdoor powder coat. Sunbrella® fabrics with high-density outdoor foam. Rubber adjusters and straps included where the design calls for them.",
  "Care Instructions":
    "Clean covers and frames with mild soap and water. Follow the Sunbrella cleaning guide for fabric care. Review warranty notes for finish and fabric coverage. Avoid harsh solvents on powder-coated frames.",
  "Powder-Coated Frames":
    `10-year structural / 5-year finish warranty. Aluminum is recommended within 15 miles of the ocean. Storefront colors: ${POWDER_NAMES().join(", ")}.`,
  "Sunbrella® & Ultraleather® Fabrics":
    `Sunbrella® fabrics (5-year warranty) and Ultraleather® fabrics (5-year warranty). Sunbrella colors: ${SUNBRELLA_NAMES().join(", ")}. Ultraleather colors: ${ULTRALEATHER_NAMES().join(", ")}. Additional fabric colors available upon request.`,
  "Dekton®":
    `25-year manufacturer's warranty. Hub stone colors when this product or an add-on needs a stone top: ${DEKTON_NAMES().join(", ")}. Additional Dekton colors available upon request.`,
};

function joinList(items: string[]): string {
  return items.filter((s) => s.trim().length > 0).join(", ");
}

function parseSwatchNames(raw: unknown): string[] {
  if (raw == null) return [];
  if (Array.isArray(raw)) {
    return raw
      .map((row) => {
        if (typeof row === "string") return row.trim();
        if (!row || typeof row !== "object") return "";
        const rec = row as Record<string, unknown>;
        for (const key of [
          "display_name",
          "displayName",
          "label",
          "name",
        ] as const) {
          const val = rec[key];
          if (typeof val === "string" && val.trim()) return val.trim();
        }
        return "";
      })
      .filter(Boolean);
  }
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!text) return [];
    try {
      return parseSwatchNames(JSON.parse(text));
    } catch {
      return text
        .split(/[,;|]/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return [];
}

function parseAddonLabels(raw: unknown): string[] {
  if (raw == null) return [];
  if (Array.isArray(raw)) {
    return raw
      .map((row) => {
        if (typeof row === "string") return row.trim();
        if (!row || typeof row !== "object") return "";
        const rec = row as Record<string, unknown>;
        for (const key of ["label", "displayName", "display_name", "name"] as const) {
          const val = rec[key];
          if (typeof val === "string" && val.trim()) return val.trim();
        }
        return "";
      })
      .filter(Boolean);
  }
  if (typeof raw === "string") {
    const text = raw.trim();
    if (!text) return [];
    try {
      return parseAddonLabels(JSON.parse(text));
    } catch {
      return text
        .split(/[,;|]/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
  }
  return [];
}

function normalizeCompareText(value: string): string {
  return value
    .toLowerCase()
    .replace(/®/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function sideSummary(input: {
  title: string;
  hubValue: string;
  wooValue: string;
  whyHub: string;
}): HubWooComparisonSideSummary {
  const hub = input.hubValue.trim() || "Not set in Hub";
  const woo = input.wooValue.trim() || "Not set on website";
  const differs = normalizeCompareText(hub) !== normalizeCompareText(woo);
  return {
    title: input.title,
    hubValue: hub,
    wooValue: woo,
    differs,
    recommendation: differs ? "Recommended: Hub" : "Match",
    whyRecommended: differs
      ? input.whyHub
      : "Hub and the website already match for this section.",
  };
}

function assertPlain(text: string, context: string): void {
  const hit = guidanceCopyContainsForbiddenJargon(text);
  if (hit) {
    throw new Error(`${context} contains forbidden jargon: ${hit}`);
  }
  if (/\b(glb|usdz|acf|ssot|json|api|payload|schema)\b/i.test(text)) {
    throw new Error(`${context} contains forbidden file/tech jargon`);
  }
}

/**
 * Build Hub vs website buyer-selection comparison rows (frames, fabric/pillow,
 * optional add-ons, conditional stone tops).
 */
export function buildHubWooBuyerOptionsComparison(
  input: HubWooBuyerOptionsInput,
): HubWooBuyerOptionsComparison {
  const familyKey = websiteFamilyKeyFor({
    globalSku: input.globalSku,
    productName: input.productName ?? input.storefrontDisplayTitle ?? input.globalSku,
    storefrontDisplayTitle: input.storefrontDisplayTitle ?? null,
    attributes: input.attributes ?? null,
  });
  const finishMeta = buildFinishLabelSectionMeta(familyKey);
  const surfaceProfile = inferSurfaceProfile({
    productName: input.productName ?? input.storefrontDisplayTitle ?? null,
    attributes: input.attributes ?? null,
  });
  const productNeedsDekton = surfaceProfileRequiresDekton(surfaceProfile);

  const assigned = applyTopAddonMigrationAssignments(
    Array.isArray(input.assignedAddons) ? input.assignedAddons : null,
    familyKey,
  );
  const catalog =
    input.catalogAddons && input.catalogAddons.length > 0
      ? mergeAddonCatalogWithTopMigration(input.catalogAddons)
      : topAddonMigrationCatalogViews();
  const resolvedAddons = resolveListingStorefrontAddons(assigned, catalog, {
    globalSku: input.globalSku,
  });
  const hubAddonLabels = resolvedAddons.map((a) =>
    a.priceDelta > 0
      ? `${a.label} (+$${a.priceDelta.toFixed(2)})`
      : a.label,
  );

  const hubFrameColors = joinList(POWDER_NAMES());
  const hubFrameLines = [
    `${FRAME_SECTION_LABEL}: ${hubFrameColors}`,
    finishMeta._ccpatio_coastal_frame_note === "1"
      ? finishMeta._ccpatio_coastal_frame_note_text || COASTAL_ALUMINUM_FRAME_NOTE
      : null,
  ].filter(Boolean);

  const upholstery = finishMeta._ccpatio_upholstery_label;
  const pillow = finishMeta._ccpatio_pillow_label;
  const hubFabricLines: string[] = [];
  if (upholstery) {
    hubFabricLines.push(
      `${upholstery}: Premium Sunbrella® or Premium Ultraleather®`,
      `Sunbrella colors: ${joinList(SUNBRELLA_NAMES())}`,
      `Ultraleather colors: ${joinList(ULTRALEATHER_NAMES())}`,
    );
  } else {
    hubFabricLines.push("Fabric / cushion selector: not used on this product");
  }
  if (pillow) {
    hubFabricLines.push(
      `${pillow}: Premium Sunbrella® or Premium Ultraleather® (same color families)`,
    );
  } else {
    hubFabricLines.push("Pillow selector: not used on this product");
  }

  const hubAddonText =
    hubAddonLabels.length > 0
      ? joinList(hubAddonLabels)
      : "No optional add-ons assigned in Hub";

  const hubDektonText = productNeedsDekton
    ? `Required stone top colors: ${joinList(DEKTON_NAMES())}`
    : resolvedAddons.some((a) => a.requiresDektonFinish)
      ? `Only when a checked add-on needs stone: ${joinList(DEKTON_NAMES())}`
      : "Not required for this product unless a stone add-on is offered";

  const woo = input.woo ?? null;
  const wooFrameColors =
    joinList(woo?.powderSwatchNames ?? []) ||
    (woo?.frameSectionLabel ? "Frame section present (colors not listed)" : "");
  const wooFrameLines = [
    woo?.frameSectionLabel
      ? `${woo.frameSectionLabel}: ${wooFrameColors || "colors not listed"}`
      : wooFrameColors
        ? `${FRAME_SECTION_LABEL}: ${wooFrameColors}`
        : "",
    woo?.coastalFrameNote
      ? woo.coastalFrameNoteText || COASTAL_ALUMINUM_FRAME_NOTE
      : null,
  ].filter((s): s is string => Boolean(s && String(s).trim()));

  const wooUpholstery = (woo?.upholsteryLabel ?? "").trim();
  const wooPillow = (woo?.pillowLabel ?? "").trim();
  const wooFabricNames = joinList(woo?.fabricSwatchNames ?? []);
  const wooFabricLines: string[] = [];
  if (wooUpholstery) {
    wooFabricLines.push(
      `${wooUpholstery}: Premium Sunbrella® or Premium Ultraleather®`,
    );
  }
  if (wooFabricNames) {
    wooFabricLines.push(`Listed fabric colors: ${wooFabricNames}`);
  }
  if (wooPillow) {
    wooFabricLines.push(`${wooPillow} selector present`);
  }
  if (wooFabricLines.length === 0 && woo?.attributesSummary) {
    wooFabricLines.push(woo.attributesSummary);
  }

  const wooAddonText =
    joinList(woo?.addonLabels ?? []) ||
    "No optional add-ons listed on website product fields";
  const wooDektonNames = joinList(woo?.dektonSwatchNames ?? []);
  const wooDektonText =
    woo?.dektonRequired === true
      ? `Required stone top${wooDektonNames ? `: ${wooDektonNames}` : ""}`
      : wooDektonNames
        ? `Stone colors listed: ${wooDektonNames}`
        : "No stone-top requirement flagged on website product fields";

  const sections = [
    sideSummary({
      title: "Powder-coated frame options",
      hubValue: hubFrameLines.join("\n"),
      wooValue: wooFrameLines.join("\n") || "Not set on website",
      whyHub:
        "Keep Hub frame colors and coastal note so the website matches the approved showroom palette.",
    }),
    sideSummary({
      title: "Fabric / pillow options",
      hubValue: hubFabricLines.join("\n"),
      wooValue: wooFabricLines.join("\n") || "Not set on website",
      whyHub:
        "Keep Hub fabric and pillow selectors so shoppers see the approved Sunbrella® and Ultraleather® choices.",
    }),
    sideSummary({
      title: "Optional add-ons",
      hubValue: hubAddonText,
      wooValue: wooAddonText,
      whyHub:
        "Keep Hub optional add-ons (covers, pillows, arms, casters, fly tables, and similar extras) so website extras match the catalog.",
    }),
    sideSummary({
      title: "Stone top (Dekton) options",
      hubValue: hubDektonText,
      wooValue: wooDektonText,
      whyHub:
        "Keep Hub stone-top rules so Dekton only appears when the product or a checked add-on truly needs it.",
    }),
  ];

  for (const section of sections) {
    assertPlain(section.title, section.title);
    assertPlain(section.hubValue, `${section.title} Hub`);
    assertPlain(section.wooValue, `${section.title} Website`);
    assertPlain(section.whyRecommended, `${section.title} guidance`);
  }

  return { sections };
}

/**
 * Build Hub vs website previews for the five bottom expandable product-page
 * sections used on CC Patio listings.
 */
export function buildHubWooAccordionComparison(
  input: HubWooBuyerOptionsInput,
): HubWooAccordionComparison {
  const buyer = buildHubWooBuyerOptionsComparison(input);
  const frameSection = buyer.sections.find((s) =>
    /powder-coated frame/i.test(s.title),
  );
  const fabricSection = buyer.sections.find((s) =>
    /fabric \/ pillow/i.test(s.title),
  );
  const dektonSection = buyer.sections.find((s) =>
    /stone top/i.test(s.title),
  );

  const wooFrameBody = frameSection?.wooValue ?? "Not set on website";
  const wooFabricBody = fabricSection?.wooValue ?? "Not set on website";
  const wooDektonBody = dektonSection?.wooValue ?? "Not set on website";

  const sections: HubWooComparisonSideSummary[] = [
    sideSummary({
      title: "Product Details",
      hubValue: HUB_CATALOG_ACCORDION_COPY["Product Details"],
      wooValue:
        "Website theme expandable section — confirm the live product page still matches Hub catalog copy.",
      whyHub:
        "Use Hub Product Details copy so every listing tells the same Phoenix-built frame and materials story.",
    }),
    sideSummary({
      title: "Care Instructions",
      hubValue: HUB_CATALOG_ACCORDION_COPY["Care Instructions"],
      wooValue:
        "Website theme expandable section — confirm cleaning and warranty notes (no swivel-base copy on ottomans).",
      whyHub:
        "Use Hub Care Instructions so cleaning and warranty guidance stays accurate and product-appropriate.",
    }),
    sideSummary({
      title: "Powder-Coated Frames",
      hubValue: HUB_CATALOG_ACCORDION_COPY["Powder-Coated Frames"],
      wooValue: wooFrameBody,
      whyHub:
        "Use Hub frame warranty copy and the six approved frame colors (Black, Bone, Gray, Beige, Bronze, White).",
    }),
    sideSummary({
      title: "Sunbrella® & Ultraleather® Fabrics",
      hubValue: HUB_CATALOG_ACCORDION_COPY["Sunbrella® & Ultraleather® Fabrics"],
      wooValue: wooFabricBody,
      whyHub:
        "Use Hub fabric accordion copy so Sunbrella® and Ultraleather® colors stay aligned with the approved catalog.",
    }),
    sideSummary({
      title: "Dekton®",
      hubValue: HUB_CATALOG_ACCORDION_COPY["Dekton®"],
      wooValue: wooDektonBody,
      whyHub:
        "Use Hub Dekton® accordion copy and the Hub stone palette when a product or add-on needs a stone top.",
    }),
  ];

  for (const section of sections) {
    assertPlain(section.title, section.title);
    assertPlain(section.hubValue, `${section.title} Hub`);
    assertPlain(section.wooValue, `${section.title} Website`);
    assertPlain(section.whyRecommended, `${section.title} guidance`);
  }

  return { sections };
}

/** Parse website meta bag into buyer-option comparison inputs. */
export function parseWooBuyerOptionMeta(
  meta: Array<{ key: string; value: unknown }> | null | undefined,
): NonNullable<HubWooBuyerOptionsInput["woo"]> {
  const rows = Array.isArray(meta) ? meta : [];
  const byKey = new Map(rows.map((r) => [r.key, r.value] as const));

  const powder = parseSwatchNames(byKey.get("acf_powder_swatches_json"));
  const fabric = parseSwatchNames(byKey.get("acf_fabric_swatches_json"));
  const dekton = parseSwatchNames(byKey.get("acf_dekton_swatches_json"));
  const addons = parseAddonLabels(byKey.get("_ccpatio_addons_json"));

  const upholsteryRaw = byKey.get("_ccpatio_upholstery_label");
  const pillowRaw = byKey.get("_ccpatio_pillow_label");
  const frameRaw = byKey.get("_ccpatio_frame_section_label");
  const coastalFlag = byKey.get("_ccpatio_coastal_frame_note");
  const coastalText = byKey.get("_ccpatio_coastal_frame_note_text");
  const dektonRequiredRaw = byKey.get("_ccpatio_dekton_required");

  return {
    upholsteryLabel:
      typeof upholsteryRaw === "string" && upholsteryRaw.trim()
        ? upholsteryRaw.trim()
        : null,
    pillowLabel:
      typeof pillowRaw === "string" && pillowRaw.trim()
        ? pillowRaw.trim()
        : null,
    frameSectionLabel:
      typeof frameRaw === "string" && frameRaw.trim()
        ? frameRaw.trim()
        : FRAME_SECTION_LABEL,
    coastalFrameNote:
      coastalFlag === "1" || coastalFlag === 1 || coastalFlag === true,
    coastalFrameNoteText:
      typeof coastalText === "string" && coastalText.trim()
        ? coastalText.trim()
        : null,
    powderSwatchNames: powder,
    fabricSwatchNames: fabric,
    dektonSwatchNames: dekton,
    addonLabels: addons,
    dektonRequired:
      dektonRequiredRaw === "1" ||
      dektonRequiredRaw === 1 ||
      dektonRequiredRaw === true,
  };
}

/**
 * Global storefront layout policy (Master Catalog · Layout Preview).
 * Persisted in `vendor_credentials` as `storefront_layout_policy` — no migration.
 *
 * Mia picks one of three shopper experiences; Hub sync stamps
 * `_ccpatio_storefront_layout` and PrimeView receives plain-English build notes.
 * Theme/Elementor bind is Track B1 — this module only stores the choice + directives.
 */
import { BRAVADA_CLUB_ALU110 } from "@/server/ecommerce/alu10-pricing";
import { ecommerceFinishesByCategory } from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  addonRequiresDektonFinish,
  applyTopAddonMigrationAssignments,
  canonicalizeStorefrontAddonSku,
  FLY_TABLE_15X30_ADDON_SKU,
  formatAddonPriceLabel,
  HEADREST_FABRIC_ADDON_SKU,
  normalizePricingMode,
  resolveListingStorefrontAddons,
  topAddonMigrationCatalogViews,
  type AssignedAddonEntry,
  type ResolvedStorefrontAddon,
} from "@/server/ecommerce/storefront-addons";
import { inferProductArchetype } from "@/server/ecommerce/build-dims";
import {
  inferSurfaceProfile,
  storefrontDisplayTitle,
} from "@/server/ecommerce/portal-readiness";
import {
  buildFinishLabelSectionMeta,
  FRAME_SECTION_LABEL,
  surfaceProfileRequiresDekton,
  websiteFamilyKeyFor,
} from "@/server/ecommerce/website-families";
import {
  disambiguateSiblingVariationLabels,
  formatNetLwhLabel,
} from "@/server/ecommerce/woo-variation-label-pure";
import { storyHtmlToPlainText } from "@/server/pim/html-sanitize";

export const STOREFRONT_LAYOUT_POLICY_SERVICE_NAME = "storefront_layout_policy";

export const STOREFRONT_LAYOUT_IDS = ["stacked", "guided", "showroom"] as const;
export type StorefrontLayoutId = (typeof STOREFRONT_LAYOUT_IDS)[number];

export const STOREFRONT_LAYOUT_META_KEY = "_ccpatio_storefront_layout";

export type StorefrontLayoutPolicy = {
  layoutId: StorefrontLayoutId;
  updatedAt: string;
  updatedByEmail: string | null;
};

export const DEFAULT_STOREFRONT_LAYOUT_POLICY: StorefrontLayoutPolicy = {
  layoutId: "stacked",
  updatedAt: "",
  updatedByEmail: null,
};

/** Banned tokens in Mia-facing / partner-facing copy (case-insensitive whole-word-ish). */
export const STOREFRONT_LAYOUT_BANNED_JARGON = [
  "SSOT",
  "ACF",
  "JSON",
  "API",
  "payload",
  "schema",
  "GLB",
  "USDZ",
] as const;

export const STOREFRONT_LAYOUT_CONSEQUENCE_WARNING =
  "This becomes the layout every shopper sees after Hub sync and the PrimeView build. Switching later means the website team must rebuild the product page to match.";

export type StorefrontLayoutGuidance = {
  layoutId: StorefrontLayoutId;
  label: string;
  bestFor: string;
  whatShoppersSee: string;
};

export const STOREFRONT_LAYOUT_GUIDANCE: readonly StorefrontLayoutGuidance[] = [
  {
    layoutId: "stacked",
    label: "Clean Stacked Sections",
    bestFor: "Shoppers who like to scroll and see every choice in one clear list.",
    whatShoppersSee:
      "One vertical product page with every finish and add-on in order. Hub sync tells the website to use stacked sections.",
  },
  {
    layoutId: "guided",
    label: "Step-by-Step Guided Flow",
    bestFor: "Shoppers who prefer numbered steps and a running summary of what they picked.",
    whatShoppersSee:
      "A guided flow with a live Your choices panel and running price so shoppers never lose track.",
  },
  {
    layoutId: "showroom",
    label: "Split / Tabbed Showroom View",
    bestFor:
      "Shoppers who want product details and price always nearby while browsing finishes and extras in tabs.",
    whatShoppersSee:
      "A split page with details and price on one side, and finishes plus extras in clean tabs.",
  },
] as const;

export type StorefrontLayoutDirective = {
  layoutId: StorefrontLayoutId;
  label: string;
  summary: string;
  sectionOrder: string[];
  alwaysVisible: string[];
  movesIntoStepsOrTabs: string[];
  notesForPrimeView: string[];
};

const DIRECTIVES: Record<StorefrontLayoutId, StorefrontLayoutDirective> = {
  stacked: {
    layoutId: "stacked",
    label: "Clean Stacked Sections",
    summary:
      "Build one vertical product page. Keep every approved finish and priced add-on visible in a single scroll.",
    sectionOrder: [
      "Product title and base price",
      "Powder-Coated Frames",
      "Cushion / Fabric with Sunbrella and Ultraleather color swatches",
      "Conditional Dekton (only when the product or a checked add-on needs it)",
      "Optional add-ons with upfront +$ prices",
      "Pillow selections",
      "Running total and Add To Cart",
      "Details & Care accordions",
    ],
    alwaysVisible: [
      "Product title",
      "Base price and live running total",
      "Add To Cart",
      "Powder-Coated Frames",
      "Fabric / cushion color swatches",
      "Upfront add-on prices",
      "Details & Care",
    ],
    movesIntoStepsOrTabs: [],
    notesForPrimeView: [
      "Preserve Frame → Fabric → conditional surface → optional extras → price/cart → Details & Care order.",
      "Do not hide Dekton rules, fabric colors, or priced add-ons behind a second click.",
      "After Hub Pull & Sync, bind the product page to Clean Stacked Sections.",
    ],
  },
  guided: {
    layoutId: "guided",
    label: "Step-by-Step Guided Flow",
    summary:
      "Build a numbered guided flow with a sticky Your choices summary and live running total.",
    sectionOrder: [
      "Step 1 — Powder-Coated Frames",
      "Step 2 — Cushion / Fabric colors",
      "Step 3 — Conditional Dekton when required",
      "Step 4 — Optional add-ons and pillows",
      "Sticky Your choices summary with running total and Add To Cart",
      "Details & Care accordions",
    ],
    alwaysVisible: [
      "Your choices summary",
      "Running total",
      "Add To Cart",
      "Current step controls",
    ],
    movesIntoStepsOrTabs: [
      "Frame swatches into Step 1",
      "Fabric / cushion swatches into Step 2",
      "Dekton into Step 3 when required",
      "Optional add-ons and pillows into Step 4",
      "When Fly Table (or another Dekton-needed add-on) is checked on Step 4, show Dekton swatches on that same step",
    ],
    notesForPrimeView: [
      "Keep the sticky Your choices panel visible on desktop and stacked under steps on mobile.",
      "Daybed Fly Table must turn Dekton on and off live when checked, with Dekton colors visible beside the add-on on Step 4 — not only on a separate earlier step.",
      "After Hub Pull & Sync, bind the product page to Step-by-Step Guided Flow.",
    ],
  },
  showroom: {
    layoutId: "showroom",
    label: "Split / Tabbed Showroom View",
    summary:
      "Build a split showroom: product details, price, and Add To Cart on one rail; finishes and extras in tabs.",
    sectionOrder: [
      "Left rail — title, base price, running total, Add To Cart, Details & Care",
      "Right panel — Finishes tab (frames, fabric, conditional Dekton)",
      "Right panel — Extras tab (optional add-ons and pillows with upfront +$ prices)",
    ],
    alwaysVisible: [
      "Product title",
      "Base price and live running total",
      "Add To Cart",
      "Active finishes / extras tab",
    ],
    movesIntoStepsOrTabs: [
      "Powder-Coated Frames and fabric swatches into the Finishes tab",
      "Optional add-ons and pillows into the Extras tab",
      "When a Dekton-needed add-on is checked on Extras, show Dekton swatches on that same Extras panel",
      "On mobile, stack the left rail above the tabs",
    ],
    notesForPrimeView: [
      "Mobile must stack the price rail above the tabs without dropping any options.",
      "Conditional Dekton appears in Finishes, and again beside Extras when an add-on requires it so shoppers do not hunt another tab.",
      "After Hub Pull & Sync, bind the product page to Split / Tabbed Showroom View.",
    ],
  },
};

export const LAYOUT_PREVIEW_PRODUCTS = [
  {
    id: "club_chair" as const,
    sku: "FIN-BRV-CLB-CHA-34X34",
    title: "Bravada Club Chair",
    familyKey: "bravada club chair",
    basePriceUsd: BRAVADA_CLUB_ALU110,
  },
  {
    id: "daybed" as const,
    sku: "FIN-BRV-DYB-72X72",
    title: "Bravada Daybed",
    familyKey: "bravada daybed",
    basePriceUsd: 7480,
  },
] as const;

export type LayoutPreviewProductId = (typeof LAYOUT_PREVIEW_PRODUCTS)[number]["id"];

/** Featured quick-picks pinned at the top of the Layout Preview product picker. */
export const LAYOUT_PREVIEW_FEATURED_SKUS = LAYOUT_PREVIEW_PRODUCTS.map((p) => p.sku);

export const LAYOUT_PREVIEW_MISSING_HERO_LABEL =
  "No main photo yet — add one in Edit Details.";
export const LAYOUT_PREVIEW_MISSING_GALLERY_LABEL =
  "No extra photos yet — add them in Edit Details.";
export const LAYOUT_PREVIEW_MISSING_STORY_LABEL =
  "No product story yet — add one in Edit Details.";
export const LAYOUT_PREVIEW_QUICK_EDIT_LABEL = "Quick Edit Details";
export const LAYOUT_PREVIEW_PRODUCT_PICKER_LABEL = "Choose a product to preview";
export const LAYOUT_PREVIEW_FEATURED_PICKS_LABEL = "Favorites";
export const LAYOUT_PREVIEW_ALL_PRODUCTS_LABEL = "All Master Catalog products";

export type LayoutPreviewSwatch = {
  sku: string;
  displayName: string;
  family: string;
  hex: string;
};

export type LayoutPreviewSpecRow = {
  label: string;
  value: string;
};

export type LayoutPreviewPickerOption = {
  sku: string;
  title: string;
  listingId: string | null;
  isFeatured: boolean;
  featuredId: LayoutPreviewProductId | null;
};

export type LayoutPreviewVariationOption = {
  sku: string;
  label: string;
  lwhLabel: string | null;
  msrp: number;
  listingId: string | null;
  model3dGlbUrl: string | null;
};

export type LayoutPreviewFaq = {
  question: string;
  answer: string;
};

export type LayoutPreviewProductDescriptor = {
  /** Featured id (`club_chair` / `daybed`) or the product SKU for any other catalog item. */
  id: string;
  featuredId: LayoutPreviewProductId | null;
  listingId: string | null;
  sku: string;
  title: string;
  familyKey: string;
  basePriceUsd: number;
  surfaceProfile: string;
  heroImageUrl: string | null;
  galleryImageUrls: string[];
  description: string;
  subheaderText: string | null;
  specs: LayoutPreviewSpecRow[];
  activeNotes: string[];
  frameSectionLabel: string;
  upholsteryLabel: string;
  pillowLabel: string;
  coastalFrameNote: string | null;
  frames: LayoutPreviewSwatch[];
  sunbrella: LayoutPreviewSwatch[];
  ultraleather: LayoutPreviewSwatch[];
  dekton: LayoutPreviewSwatch[];
  /** Chaise Headrest Fabric — 16 Sunbrella + 4 Ultraleather at $0 / 0% (not a checkbox). */
  headrestSwatches: {
    sunbrella: LayoutPreviewSwatch[];
    ultraleather: LayoutPreviewSwatch[];
  } | null;
  addons: Array<{
    addonSku: string;
    label: string;
    description: string;
    priceDelta: number;
    priceLabel: string;
    requiresDektonFinish: boolean;
  }>;
  detailsCare: string[];
  /** True when product profile itself always requires Dekton. */
  productRequiresDekton: boolean;
  model3dGlbUrl: string | null;
  variations: LayoutPreviewVariationOption[];
  disclaimerHtml: string | null;
  installPdfUrl: string | null;
  faqs: LayoutPreviewFaq[];
};

export function isStorefrontLayoutId(value: unknown): value is StorefrontLayoutId {
  return (
    typeof value === "string" &&
    (STOREFRONT_LAYOUT_IDS as readonly string[]).includes(value)
  );
}

export function storefrontLayoutLabel(layoutId: StorefrontLayoutId): string {
  return (
    STOREFRONT_LAYOUT_GUIDANCE.find((g) => g.layoutId === layoutId)?.label ??
    layoutId
  );
}

/**
 * True when Hub still holds the factory default (Clean Stacked Sections) and Mia
 * has not yet made an explicit Save — Phase B1 should wait for her final choice.
 */
export function isStorefrontLayoutPendingMiaSave(
  policy: Pick<StorefrontLayoutPolicy, "layoutId" | "updatedAt" | "updatedByEmail">,
): boolean {
  const neverSaved =
    !policy.updatedAt?.trim() || !policy.updatedByEmail?.trim();
  return policy.layoutId === DEFAULT_STOREFRONT_LAYOUT_POLICY.layoutId && neverSaved;
}

export const STOREFRONT_LAYOUT_PENDING_MIA_WARNING =
  "Still on the default Clean Stacked Sections — waiting for Mia's final save before you bind the live product page.";

export function guidanceForLayout(layoutId: StorefrontLayoutId): StorefrontLayoutGuidance {
  return (
    STOREFRONT_LAYOUT_GUIDANCE.find((g) => g.layoutId === layoutId) ??
    STOREFRONT_LAYOUT_GUIDANCE[0]!
  );
}

export function buildPrimeViewLayoutDirectives(
  layoutId: StorefrontLayoutId = "stacked",
): StorefrontLayoutDirective {
  return { ...DIRECTIVES[layoutId] };
}

/**
 * Guided / Extras-step Dekton co-visibility.
 * Step 3 is the dedicated Dekton step; Step 4 (optional add-ons) must also show
 * Dekton swatches immediately when Fly Table or another Dekton-gated add-on is on.
 */
export function guidedStepShowsDekton(
  guidedStep: number | undefined,
  dektonRequired: boolean,
): boolean {
  if (!dektonRequired) return false;
  return guidedStep === 3 || guidedStep === 4;
}

/** Pull-feed / meta helper — always a known layout id. */
export function storefrontLayoutMetaValue(
  policy: StorefrontLayoutPolicy | StorefrontLayoutId | null | undefined,
): StorefrontLayoutId {
  if (!policy) return DEFAULT_STOREFRONT_LAYOUT_POLICY.layoutId;
  if (typeof policy === "string") {
    return isStorefrontLayoutId(policy)
      ? policy
      : DEFAULT_STOREFRONT_LAYOUT_POLICY.layoutId;
  }
  return isStorefrontLayoutId(policy.layoutId)
    ? policy.layoutId
    : DEFAULT_STOREFRONT_LAYOUT_POLICY.layoutId;
}

export function findBannedJargonInText(text: string): string[] {
  const hits: string[] = [];
  for (const token of STOREFRONT_LAYOUT_BANNED_JARGON) {
    const re = new RegExp(`\\b${token}\\b`, "i");
    if (re.test(text)) hits.push(token);
  }
  return hits;
}

export function assertNoBannedJargon(
  texts: readonly string[],
  context = "storefront layout copy",
): void {
  for (const text of texts) {
    const hits = findBannedJargonInText(text);
    if (hits.length > 0) {
      throw new Error(
        `${context} contains banned jargon (${hits.join(", ")}): ${text.slice(0, 120)}`,
      );
    }
  }
}

export function collectPlainEnglishLayoutCopy(
  layoutId: StorefrontLayoutId = "stacked",
): string[] {
  const guidance = guidanceForLayout(layoutId);
  const directive = buildPrimeViewLayoutDirectives(layoutId);
  return [
    guidance.label,
    guidance.bestFor,
    guidance.whatShoppersSee,
    STOREFRONT_LAYOUT_CONSEQUENCE_WARNING,
    STOREFRONT_LAYOUT_PENDING_MIA_WARNING,
    "Currently Active Layout",
    "Set By",
    "Date",
    "Reset to saved layout",
    "Set as storefront layout",
    "What Shoppers See",
    "Best For",
    "Desktop",
    "Mobile",
    "Add To Cart",
    "Details & Care",
    "Your choices",
    "Mia's saved layout",
    "Default pending Mia's final save",
    LAYOUT_PREVIEW_PRODUCT_PICKER_LABEL,
    LAYOUT_PREVIEW_FEATURED_PICKS_LABEL,
    LAYOUT_PREVIEW_ALL_PRODUCTS_LABEL,
    LAYOUT_PREVIEW_QUICK_EDIT_LABEL,
    LAYOUT_PREVIEW_MISSING_HERO_LABEL,
    LAYOUT_PREVIEW_MISSING_GALLERY_LABEL,
    LAYOUT_PREVIEW_MISSING_STORY_LABEL,
    "Product details",
    "SKU",
    "Dimensions",
    "Surface profile",
    directive.summary,
    ...directive.sectionOrder,
    ...directive.alwaysVisible,
    ...directive.movesIntoStepsOrTabs,
    ...directive.notesForPrimeView,
  ];
}

function toPreviewSwatch(
  f: { sku: string; displayName: string; family: string; hex: string },
): LayoutPreviewSwatch {
  return {
    sku: f.sku,
    displayName: f.displayName,
    family: f.family,
    hex: f.hex,
  };
}

function formatDimValue(raw: string | number | null | undefined): string | null {
  if (raw == null) return null;
  const text = String(raw).trim();
  if (!text) return null;
  const n = Number(text);
  if (Number.isFinite(n)) return `${n}"`;
  return text;
}

export function buildLayoutPreviewSpecRows(input: {
  surfaceProfile: string;
  overallWidthIn?: string | number | null;
  overallDepthIn?: string | number | null;
  overallHeightIn?: string | number | null;
  seatHeightIn?: string | number | null;
  backHeightIn?: string | number | null;
  armHeightIn?: string | number | null;
  tableHeightIn?: string | number | null;
  diameterIn?: string | number | null;
  productArchetype?: string | null;
  variationNote?: string | null;
}): LayoutPreviewSpecRow[] {
  const rows: LayoutPreviewSpecRow[] = [
    { label: "Surface profile", value: input.surfaceProfile || "Not set yet" },
  ];
  const w = formatDimValue(input.overallWidthIn);
  const d = formatDimValue(input.overallDepthIn);
  const h = formatDimValue(input.overallHeightIn);
  if (w || d || h) {
    rows.push({
      label: "Dimensions",
      value: [w && `W ${w}`, d && `D ${d}`, h && `H ${h}`].filter(Boolean).join(" × "),
    });
  } else {
    rows.push({ label: "Dimensions", value: "Not set yet" });
  }
  const seat = formatDimValue(input.seatHeightIn);
  const back = formatDimValue(input.backHeightIn);
  const arm = formatDimValue(input.armHeightIn);
  if (seat) rows.push({ label: "Seat height", value: seat });
  if (back) rows.push({ label: "Back height", value: back });
  if (arm) rows.push({ label: "Arm height", value: arm });
  const tableH = formatDimValue(input.tableHeightIn);
  if (tableH) rows.push({ label: "Table height", value: tableH });
  const diameter = formatDimValue(input.diameterIn);
  if (diameter) rows.push({ label: "Diameter", value: diameter });
  if (input.productArchetype) {
    const archetypeLabel: Record<string, string> = {
      seating: "Seating",
      daybed: "Daybed",
      lounger: "Lounger",
      sectional: "Sectional",
      table: "Table",
      fire_table: "Fire table",
      umbrella: "Umbrella",
      heater_lamp: "Heater / lamp",
      pool: "Pool",
      pillow_accessory: "Pillow / accessory",
    };
    rows.push({
      label: "Frame / seating type",
      value: archetypeLabel[input.productArchetype] ?? "Standard product",
    });
  }
  if (input.variationNote?.trim()) {
    rows.push({ label: "Size / facing options", value: input.variationNote.trim() });
  }
  return rows;
}

function resolveGalleryUrls(
  heroImageUrl: string | null | undefined,
  galleryImageUrls: unknown,
): string[] {
  const gallery = Array.isArray(galleryImageUrls)
    ? galleryImageUrls.map((u) => String(u).trim()).filter(Boolean)
    : [];
  const hero = heroImageUrl?.trim() || null;
  const out: string[] = [];
  if (hero) out.push(hero);
  for (const url of gallery) {
    if (!out.includes(url)) out.push(url);
  }
  return out;
}

function isChaiseFamily(familyKey: string, sku: string, productName?: string | null): boolean {
  const blob = `${familyKey} ${sku} ${productName ?? ""}`.toLowerCase();
  return /\bchaise\b|\blounger\b|chs-|chaises?/.test(blob);
}

function hubOptionBlocks(input: {
  familyKey: string;
  sku: string;
  productName?: string | null;
  assignedAddons?: AssignedAddonEntry[] | null;
}): Pick<
  LayoutPreviewProductDescriptor,
  | "frameSectionLabel"
  | "upholsteryLabel"
  | "pillowLabel"
  | "coastalFrameNote"
  | "frames"
  | "sunbrella"
  | "ultraleather"
  | "dekton"
  | "headrestSwatches"
  | "addons"
  | "detailsCare"
> {
  const finishMeta = buildFinishLabelSectionMeta(input.familyKey);
  const assigned = applyTopAddonMigrationAssignments(
    Array.isArray(input.assignedAddons) ? input.assignedAddons : null,
    input.familyKey,
  );
  const catalog = topAddonMigrationCatalogViews();
  const resolved: ResolvedStorefrontAddon[] = resolveListingStorefrontAddons(
    assigned,
    catalog,
    { globalSku: input.sku },
  );
  const frames = ecommerceFinishesByCategory("powder").map(toPreviewSwatch);
  const fabrics = ecommerceFinishesByCategory("fabric");
  const sunbrella = fabrics.filter((f) => f.family === "sunbrella").map(toPreviewSwatch);
  const ultraleather = fabrics
    .filter((f) => f.family === "ultraleather")
    .map(toPreviewSwatch);
  const hasHeadrestAssignment = assigned.some(
    (a) =>
      canonicalizeStorefrontAddonSku(a.addonSku) === HEADREST_FABRIC_ADDON_SKU &&
      a.enabled !== false,
  );
  const showHeadrest =
    hasHeadrestAssignment ||
    isChaiseFamily(input.familyKey, input.sku, input.productName);
  const checkboxAddons = resolved.filter(
    (a) => canonicalizeStorefrontAddonSku(a.addonSku) !== HEADREST_FABRIC_ADDON_SKU,
  );
  return {
    frameSectionLabel: FRAME_SECTION_LABEL,
    upholsteryLabel: finishMeta._ccpatio_upholstery_label || "Fabric",
    pillowLabel: finishMeta._ccpatio_pillow_label || "Pillow",
    // PR #23: zero coastal copy in Layout Preview buy-box.
    coastalFrameNote: null,
    frames,
    sunbrella,
    ultraleather,
    dekton: ecommerceFinishesByCategory("dekton").map(toPreviewSwatch),
    headrestSwatches: showHeadrest
      ? {
          sunbrella,
          ultraleather,
        }
      : null,
    addons: checkboxAddons.map((a) => ({
      addonSku: a.addonSku,
      label: a.label,
      description: a.description ?? "",
      priceDelta: a.priceDelta,
      priceLabel: formatAddonPriceLabel(
        a.unitPrice,
        normalizePricingMode(a.pricingMode, a.addonSku),
      ),
      requiresDektonFinish: a.requiresDektonFinish,
    })),
    detailsCare: [
      "Powder-coated aluminum frames are built for outdoor living.",
      "Sunbrella® and Ultraleather® covers wipe clean with mild soap and water.",
      "Protective covers extend finish life in harsh sun and monsoon seasons.",
    ],
  };
}

export function featuredIdForSku(sku: string): LayoutPreviewProductId | null {
  const hit = LAYOUT_PREVIEW_PRODUCTS.find(
    (p) => p.sku.toUpperCase() === sku.trim().toUpperCase(),
  );
  return hit?.id ?? null;
}

/** Hub-backed option catalog for the Layout Preview shells (no parallel fake list). */
export function buildLayoutPreviewProductDescriptor(
  productId: LayoutPreviewProductId,
): LayoutPreviewProductDescriptor {
  const product = LAYOUT_PREVIEW_PRODUCTS.find((p) => p.id === productId)!;
  const options = hubOptionBlocks({
    familyKey: product.familyKey,
    sku: product.sku,
    productName: product.title,
  });
  const surfaceProfile = inferSurfaceProfile({
    productName: product.title,
    attributes: null,
  });
  const archetype = inferProductArchetype({
    productName: product.title,
    globalSku: product.sku,
  });
  return {
    id: product.id,
    featuredId: product.id,
    listingId: null,
    sku: product.sku,
    title: product.title,
    familyKey: product.familyKey,
    basePriceUsd: product.basePriceUsd,
    surfaceProfile,
    heroImageUrl: null,
    galleryImageUrls: [],
    description: "",
    subheaderText: null,
    specs: buildLayoutPreviewSpecRows({
      surfaceProfile,
      productArchetype: archetype,
    }),
    activeNotes: [],
    ...options,
    productRequiresDekton: surfaceProfileRequiresDekton(surfaceProfile),
    model3dGlbUrl: null,
    variations: [
      {
        sku: product.sku,
        label: product.title,
        lwhLabel: null,
        msrp: product.basePriceUsd,
        listingId: null,
        model3dGlbUrl: null,
      },
    ],
    disclaimerHtml: null,
    installPdfUrl: null,
    faqs: [],
  };
}

function parseFaqsJson(raw: unknown): LayoutPreviewFaq[] {
  if (!Array.isArray(raw)) return [];
  const out: LayoutPreviewFaq[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const q = String((item as { question?: unknown }).question ?? "").trim();
    const a = String((item as { answer?: unknown }).answer ?? "").trim();
    if (q && a) out.push({ question: q, answer: a });
  }
  return out;
}

/** Build a full preview descriptor from a Master Catalog / listing row. */
export function buildLayoutPreviewDescriptorFromCatalogRow(row: {
  listingId?: string | null;
  sku: string;
  productName?: string | null;
  storefrontDisplayTitle?: string | null;
  collectionLabel?: string | null;
  marketingDescription?: string | null;
  subheaderText?: string | null;
  aluminumMsrp?: number | null;
  imageUrl?: string | null;
  galleryImageUrls?: unknown;
  assignedAddons?: AssignedAddonEntry[] | null;
  attributes?: Record<string, unknown> | null;
  overallWidthIn?: string | number | null;
  overallDepthIn?: string | number | null;
  overallHeightIn?: string | number | null;
  seatHeightIn?: string | number | null;
  backHeightIn?: string | number | null;
  armHeightIn?: string | number | null;
  tableHeightIn?: string | number | null;
  diameterIn?: string | number | null;
  variationNote?: string | null;
  activeNotes?: string[] | null;
  model3dGlbUrl?: string | null;
  disclaimerHtml?: string | null;
  installPdfUrl?: string | null;
  faqsJson?: unknown;
  variations?: LayoutPreviewVariationOption[] | null;
}): LayoutPreviewProductDescriptor {
  const sku = row.sku.trim().toUpperCase();
  const featuredId = featuredIdForSku(sku);
  const featured = featuredId
    ? LAYOUT_PREVIEW_PRODUCTS.find((p) => p.id === featuredId)
    : null;
  const title =
    row.storefrontDisplayTitle?.trim() ||
    storefrontDisplayTitle(row.productName) ||
    row.productName?.trim() ||
    featured?.title ||
    sku;
  const familyKey =
    featured?.familyKey ||
    websiteFamilyKeyFor({
      globalSku: sku,
      productName: row.productName ?? title,
      storefrontDisplayTitle: row.storefrontDisplayTitle ?? title,
      attributes: row.attributes ?? null,
    });
  const surfaceProfile = inferSurfaceProfile({
    productName: row.productName ?? title,
    collectionLabel: row.collectionLabel ?? null,
    attributes: row.attributes ?? null,
  });
  const basePriceUsd =
    typeof row.aluminumMsrp === "number" && Number.isFinite(row.aluminumMsrp)
      ? row.aluminumMsrp
      : featured?.basePriceUsd ?? 0;
  const galleryImageUrls = resolveGalleryUrls(row.imageUrl, row.galleryImageUrls);
  const heroImageUrl = galleryImageUrls[0] ?? null;
  const description = storyHtmlToPlainText(row.marketingDescription);
  const archetype = inferProductArchetype({
    productName: row.productName ?? title,
    globalSku: sku,
    collectionLabel: row.collectionLabel,
  });
  const options = hubOptionBlocks({
    familyKey,
    sku,
    productName: row.productName ?? title,
    assignedAddons: row.assignedAddons,
  });
  const activeNotes = (row.activeNotes ?? [])
    .map((n) => String(n).trim())
    .filter(Boolean);
  const subheader = row.subheaderText?.trim() || null;
  if (subheader) activeNotes.unshift(subheader);

  const model3dGlbUrl = row.model3dGlbUrl?.trim() || null;
  const lwhLabel = formatNetLwhLabel({
    lengthIn: row.overallWidthIn,
    widthIn: row.overallDepthIn,
    depthIn: row.overallDepthIn,
    heightIn: row.overallHeightIn,
  });
  const variations =
    row.variations && row.variations.length > 0
      ? row.variations
      : [
          {
            sku,
            label: lwhLabel ? `${title} · ${lwhLabel}` : title,
            lwhLabel,
            msrp: basePriceUsd,
            listingId: row.listingId?.trim() || null,
            model3dGlbUrl,
          },
        ];

  return {
    id: featuredId ?? sku,
    featuredId,
    listingId: row.listingId?.trim() || null,
    sku,
    title,
    familyKey,
    basePriceUsd,
    surfaceProfile,
    heroImageUrl,
    galleryImageUrls,
    description,
    subheaderText: subheader,
    specs: buildLayoutPreviewSpecRows({
      surfaceProfile,
      overallWidthIn: row.overallWidthIn,
      overallDepthIn: row.overallDepthIn,
      overallHeightIn: row.overallHeightIn,
      seatHeightIn: row.seatHeightIn,
      backHeightIn: row.backHeightIn,
      armHeightIn: row.armHeightIn,
      tableHeightIn: row.tableHeightIn,
      diameterIn: row.diameterIn,
      productArchetype: archetype,
      variationNote: row.variationNote,
    }),
    activeNotes,
    ...options,
    productRequiresDekton: surfaceProfileRequiresDekton(surfaceProfile),
    model3dGlbUrl,
    variations,
    disclaimerHtml: row.disclaimerHtml?.trim() || null,
    installPdfUrl: row.installPdfUrl?.trim() || null,
    faqs: parseFaqsJson(row.faqsJson),
  };
}

export function buildAllLayoutPreviewDescriptors(): LayoutPreviewProductDescriptor[] {
  return LAYOUT_PREVIEW_PRODUCTS.map((p) => buildLayoutPreviewProductDescriptor(p.id));
}

export function sortLayoutPreviewPickerOptions(
  options: LayoutPreviewPickerOption[],
): LayoutPreviewPickerOption[] {
  const featuredOrder = new Map(
    LAYOUT_PREVIEW_PRODUCTS.map((p, idx) => [p.sku.toUpperCase(), idx]),
  );
  return [...options].sort((a, b) => {
    const aFeat = featuredOrder.has(a.sku.toUpperCase());
    const bFeat = featuredOrder.has(b.sku.toUpperCase());
    if (aFeat && bFeat) {
      return (
        (featuredOrder.get(a.sku.toUpperCase()) ?? 0) -
        (featuredOrder.get(b.sku.toUpperCase()) ?? 0)
      );
    }
    if (aFeat !== bFeat) return aFeat ? -1 : 1;
    return a.title.localeCompare(b.title) || a.sku.localeCompare(b.sku);
  });
}

/**
 * Load searchable Master Catalog picker options (favorites pinned first).
 * Dynamic DB import keeps Client Component type-imports safe.
 */
export async function loadLayoutPreviewPickerOptions(): Promise<
  LayoutPreviewPickerOption[]
> {
  const { and, isNull, or, sql } = await import("drizzle-orm");
  const { getDb } = await import("@/server/db/client");
  const { ecommerce_listings } = await import("@/server/db/schema");
  const db = getDb();
  const rows = await db
    .select({
      listingId: ecommerce_listings.id,
      sku: ecommerce_listings.global_sku,
      wooSku: ecommerce_listings.woo_sku,
      productName: ecommerce_listings.product_name,
      storefrontDisplayTitle: ecommerce_listings.storefront_display_title,
    })
    .from(ecommerce_listings)
    .where(
      and(
        isNull(ecommerce_listings.archived_at),
        or(
          sql`upper(${ecommerce_listings.global_sku}) like 'FIN-%'`,
          sql`upper(${ecommerce_listings.global_sku}) like '3P-%'`,
        ),
      ),
    )
    .orderBy(ecommerce_listings.product_name)
    .limit(800);

  const bySku = new Map<string, LayoutPreviewPickerOption>();
  for (const row of rows) {
    const sku = (row.sku || row.wooSku || "").trim().toUpperCase();
    if (!sku) continue;
    if (/-(LS|RS)$/i.test(sku)) continue;
    const featuredId = featuredIdForSku(sku);
    const title =
      row.storefrontDisplayTitle?.trim() ||
      storefrontDisplayTitle(row.productName) ||
      row.productName?.trim() ||
      sku;
    const existing = bySku.get(sku);
    if (existing && existing.listingId) continue;
    bySku.set(sku, {
      sku,
      title,
      listingId: row.listingId,
      isFeatured: featuredId != null,
      featuredId,
    });
  }

  // Ensure favorites always appear even if a listing row is temporarily missing.
  for (const featured of LAYOUT_PREVIEW_PRODUCTS) {
    if (!bySku.has(featured.sku)) {
      bySku.set(featured.sku, {
        sku: featured.sku,
        title: featured.title,
        listingId: null,
        isFeatured: true,
        featuredId: featured.id,
      });
    }
  }

  return sortLayoutPreviewPickerOptions([...bySku.values()]);
}

/**
 * Load one catalog product into a Layout Preview descriptor (visuals + Hub options).
 */
export async function loadLayoutPreviewProductDescriptor(
  rawSku: string,
): Promise<LayoutPreviewProductDescriptor | null> {
  const sku = rawSku.trim().toUpperCase();
  if (!sku) return null;

  const featuredId = featuredIdForSku(sku);
  const { eq, or } = await import("drizzle-orm");
  const { getDb } = await import("@/server/db/client");
  const {
    ecommerce_listings,
    finished_goods_catalog,
    sku_mappings,
  } = await import("@/server/db/schema");
  const db = getDb();

  const [row] = await db
    .select({
      listingId: ecommerce_listings.id,
      sku: ecommerce_listings.global_sku,
      wooSku: ecommerce_listings.woo_sku,
      productName: ecommerce_listings.product_name,
      storefrontDisplayTitle: ecommerce_listings.storefront_display_title,
      collectionLabel: ecommerce_listings.collection_label,
      marketingDescription: ecommerce_listings.marketing_description,
      subheaderText: ecommerce_listings.subheader_text,
      aluminumMsrp: ecommerce_listings.aluminum_msrp,
      assignedAddons: ecommerce_listings.assigned_addons,
      galleryImageUrls: ecommerce_listings.gallery_image_urls,
      model3dGlbUrl: ecommerce_listings.model_3d_glb_url,
      disclaimerHtml: ecommerce_listings.storefront_disclaimer_html,
      installPdfUrl: ecommerce_listings.storefront_install_pdf_url,
      faqsJson: ecommerce_listings.storefront_faqs_json,
      imageUrl: finished_goods_catalog.image_url,
      overallWidthIn: finished_goods_catalog.overall_width_in,
      overallDepthIn: finished_goods_catalog.overall_depth_in,
      overallHeightIn: finished_goods_catalog.overall_height_in,
      seatHeightIn: finished_goods_catalog.seat_height_in,
      backHeightIn: finished_goods_catalog.back_height_in,
      armHeightIn: finished_goods_catalog.arm_height_in,
      tableHeightIn: finished_goods_catalog.table_height_in,
      diameterIn: finished_goods_catalog.diameter_in,
      attributes: sku_mappings.attributes,
    })
    .from(ecommerce_listings)
    .leftJoin(
      finished_goods_catalog,
      eq(finished_goods_catalog.global_sku, ecommerce_listings.global_sku),
    )
    .leftJoin(sku_mappings, eq(sku_mappings.global_sku, ecommerce_listings.global_sku))
    .where(
      or(
        eq(ecommerce_listings.global_sku, sku),
        eq(ecommerce_listings.woo_sku, sku),
      ),
    )
    .limit(1);

  if (!row) {
    if (featuredId) return buildLayoutPreviewProductDescriptor(featuredId);
    return null;
  }

  const msrpRaw = row.aluminumMsrp;
  const msrp =
    msrpRaw != null && String(msrpRaw).trim() !== ""
      ? Number(String(msrpRaw).replace(/[^0-9.-]+/g, ""))
      : null;

  const primarySku = (row.sku || row.wooSku || sku).trim().toUpperCase();
  const familyKey = websiteFamilyKeyFor({
    globalSku: primarySku,
    productName: row.productName,
    storefrontDisplayTitle: row.storefrontDisplayTitle,
    attributes:
      row.attributes && typeof row.attributes === "object"
        ? (row.attributes as Record<string, unknown>)
        : null,
  });

  // Load family siblings for size/configuration select (active + held).
  const siblingRows = await db
    .select({
      listingId: ecommerce_listings.id,
      sku: ecommerce_listings.global_sku,
      productName: ecommerce_listings.product_name,
      storefrontDisplayTitle: ecommerce_listings.storefront_display_title,
      aluminumMsrp: ecommerce_listings.aluminum_msrp,
      model3dGlbUrl: ecommerce_listings.model_3d_glb_url,
      attributes: sku_mappings.attributes,
      overallWidthIn: finished_goods_catalog.overall_width_in,
      overallDepthIn: finished_goods_catalog.overall_depth_in,
      overallHeightIn: finished_goods_catalog.overall_height_in,
    })
    .from(ecommerce_listings)
    .leftJoin(
      finished_goods_catalog,
      eq(finished_goods_catalog.global_sku, ecommerce_listings.global_sku),
    )
    .leftJoin(sku_mappings, eq(sku_mappings.global_sku, ecommerce_listings.global_sku))
    .limit(200);

  const familySiblings = siblingRows.filter((s) => {
    const sibSku = (s.sku || "").trim().toUpperCase();
    if (!sibSku) return false;
    const key = websiteFamilyKeyFor({
      globalSku: sibSku,
      productName: s.productName,
      storefrontDisplayTitle: s.storefrontDisplayTitle,
      attributes:
        s.attributes && typeof s.attributes === "object"
          ? (s.attributes as Record<string, unknown>)
          : null,
    });
    return key === familyKey;
  });

  const labelInputs = familySiblings.map((s) => ({
    globalSku: (s.sku || "").trim().toUpperCase(),
    lengthIn: s.overallWidthIn,
    widthIn: s.overallDepthIn,
    depthIn: s.overallDepthIn,
    heightIn: s.overallHeightIn,
    productName: s.productName,
  }));
  const labels = disambiguateSiblingVariationLabels(labelInputs);

  const variations: LayoutPreviewVariationOption[] = familySiblings
    .map((s) => {
      const sibSku = (s.sku || "").trim().toUpperCase();
      const rawMsrp = s.aluminumMsrp;
      const sibMsrp =
        rawMsrp != null && String(rawMsrp).trim() !== ""
          ? Number(String(rawMsrp).replace(/[^0-9.-]+/g, ""))
          : NaN;
      const lwh = formatNetLwhLabel({
        lengthIn: s.overallWidthIn,
        widthIn: s.overallDepthIn,
        depthIn: s.overallDepthIn,
        heightIn: s.overallHeightIn,
      });
      const label = labels.get(sibSku) || lwh || sibSku;
      return {
        sku: sibSku,
        label: Number.isFinite(sibMsrp)
          ? `${label} · $${Math.round(sibMsrp).toLocaleString("en-US")}`
          : label,
        lwhLabel: lwh,
        msrp: Number.isFinite(sibMsrp) ? sibMsrp : 0,
        listingId: s.listingId,
        model3dGlbUrl: s.model3dGlbUrl?.trim() || null,
      };
    })
    .sort((a, b) => a.label.localeCompare(b.label));

  return buildLayoutPreviewDescriptorFromCatalogRow({
    listingId: row.listingId,
    sku: primarySku,
    productName: row.productName,
    storefrontDisplayTitle: row.storefrontDisplayTitle,
    collectionLabel: row.collectionLabel,
    marketingDescription: row.marketingDescription,
    subheaderText: row.subheaderText,
    aluminumMsrp: Number.isFinite(msrp) ? msrp : null,
    imageUrl: row.imageUrl,
    galleryImageUrls: row.galleryImageUrls,
    assignedAddons: Array.isArray(row.assignedAddons)
      ? (row.assignedAddons as AssignedAddonEntry[])
      : [],
    attributes:
      row.attributes && typeof row.attributes === "object"
        ? (row.attributes as Record<string, unknown>)
        : null,
    overallWidthIn: row.overallWidthIn,
    overallDepthIn: row.overallDepthIn,
    overallHeightIn: row.overallHeightIn,
    seatHeightIn: row.seatHeightIn,
    backHeightIn: row.backHeightIn,
    armHeightIn: row.armHeightIn,
    tableHeightIn: row.tableHeightIn,
    diameterIn: row.diameterIn,
    model3dGlbUrl: row.model3dGlbUrl,
    disclaimerHtml: row.disclaimerHtml,
    installPdfUrl: row.installPdfUrl,
    faqsJson: row.faqsJson,
    variations:
      variations.length > 0
        ? variations
        : [
            {
              sku: primarySku,
              label: primarySku,
              lwhLabel: formatNetLwhLabel({
                widthIn: row.overallWidthIn,
                depthIn: row.overallDepthIn,
                heightIn: row.overallHeightIn,
              }),
              msrp: Number.isFinite(msrp) ? (msrp as number) : 0,
              listingId: row.listingId,
              model3dGlbUrl: row.model3dGlbUrl?.trim() || null,
            },
          ],
  });
}

export async function loadFeaturedLayoutPreviewDescriptors(): Promise<
  LayoutPreviewProductDescriptor[]
> {
  const out: LayoutPreviewProductDescriptor[] = [];
  for (const featured of LAYOUT_PREVIEW_PRODUCTS) {
    const loaded = await loadLayoutPreviewProductDescriptor(featured.sku);
    out.push(loaded ?? buildLayoutPreviewProductDescriptor(featured.id));
  }
  return out;
}

/** Live Dekton gate for preview selection state (A3 rule). */
export function previewRequiresDekton(input: {
  productRequiresDekton: boolean;
  selectedAddonSkus: readonly string[];
}): boolean {
  if (input.productRequiresDekton) return true;
  return input.selectedAddonSkus.some((sku) => addonRequiresDektonFinish(sku));
}

export function isDaybedFlyTableSku(addonSku: string): boolean {
  return addonSku.trim().toUpperCase() === FLY_TABLE_15X30_ADDON_SKU;
}

let policyOverrideForTest: StorefrontLayoutPolicy | null = null;

export function setStorefrontLayoutPolicyOverrideForTest(
  policy: StorefrontLayoutPolicy | null,
): void {
  policyOverrideForTest = policy ? { ...policy } : null;
}

function parsePolicyJson(raw: string | null | undefined): StorefrontLayoutPolicy {
  if (!raw?.trim()) return { ...DEFAULT_STOREFRONT_LAYOUT_POLICY };
  try {
    const parsed = JSON.parse(raw) as Partial<StorefrontLayoutPolicy>;
    return {
      layoutId: isStorefrontLayoutId(parsed.layoutId)
        ? parsed.layoutId
        : DEFAULT_STOREFRONT_LAYOUT_POLICY.layoutId,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
      updatedByEmail:
        typeof parsed.updatedByEmail === "string" ? parsed.updatedByEmail : null,
    };
  } catch {
    return { ...DEFAULT_STOREFRONT_LAYOUT_POLICY };
  }
}

/**
 * Persist via dynamic DB imports so this module's pure helpers stay safe to
 * type-import from Client Components. Never statically import getDb here.
 */
export async function loadStorefrontLayoutPolicy(): Promise<StorefrontLayoutPolicy> {
  if (policyOverrideForTest) return { ...policyOverrideForTest };
  const { eq } = await import("drizzle-orm");
  const { getDb } = await import("@/server/db/client");
  const { vendor_credentials } = await import("@/server/db/schema");
  const db = getDb();
  const [row] = await db
    .select({ encrypted_token: vendor_credentials.encrypted_token })
    .from(vendor_credentials)
    .where(eq(vendor_credentials.service_name, STOREFRONT_LAYOUT_POLICY_SERVICE_NAME))
    .limit(1);
  return parsePolicyJson(row?.encrypted_token);
}

export async function saveStorefrontLayoutPolicy(input: {
  layoutId: StorefrontLayoutId;
  updatedByEmail?: string | null;
}): Promise<{ before: StorefrontLayoutPolicy; after: StorefrontLayoutPolicy }> {
  const before = await loadStorefrontLayoutPolicy();
  const layoutId = isStorefrontLayoutId(input.layoutId)
    ? input.layoutId
    : DEFAULT_STOREFRONT_LAYOUT_POLICY.layoutId;
  const after: StorefrontLayoutPolicy = {
    layoutId,
    updatedAt: new Date().toISOString(),
    updatedByEmail: input.updatedByEmail?.trim() || null,
  };
  const { eq } = await import("drizzle-orm");
  const { getDb } = await import("@/server/db/client");
  const { vendor_credentials } = await import("@/server/db/schema");
  const db = getDb();
  const payload = JSON.stringify(after);
  const existing = await db
    .select({ id: vendor_credentials.id })
    .from(vendor_credentials)
    .where(eq(vendor_credentials.service_name, STOREFRONT_LAYOUT_POLICY_SERVICE_NAME))
    .limit(1);
  if (existing[0]?.id) {
    await db
      .update(vendor_credentials)
      .set({
        encrypted_token: payload,
        updated_at: new Date(),
        updated_by: null,
      })
      .where(eq(vendor_credentials.id, existing[0].id));
  } else {
    await db.insert(vendor_credentials).values({
      service_name: STOREFRONT_LAYOUT_POLICY_SERVICE_NAME,
      encrypted_token: payload,
      updated_by: null,
    });
  }
  if (policyOverrideForTest) {
    policyOverrideForTest = { ...after };
  }
  return { before, after };
}

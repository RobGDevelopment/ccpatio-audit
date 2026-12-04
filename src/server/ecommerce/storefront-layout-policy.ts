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
  FLY_TABLE_15X30_ADDON_SKU,
  formatAddonPriceLabel,
  normalizePricingMode,
  resolveListingStorefrontAddons,
  topAddonMigrationCatalogViews,
  type ResolvedStorefrontAddon,
} from "@/server/ecommerce/storefront-addons";
import {
  buildFinishLabelSectionMeta,
  FRAME_SECTION_LABEL,
  surfaceProfileRequiresDekton,
} from "@/server/ecommerce/website-families";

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
      "Match Hub sync layout key stacked after Pull & Sync.",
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
      "Match Hub sync layout key guided after Pull & Sync.",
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
      "Match Hub sync layout key showroom after Pull & Sync.",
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
    surfaceProfile: "Frame Only",
  },
  {
    id: "daybed" as const,
    sku: "FIN-BRV-DAY-72X78",
    title: "Bravada Daybed",
    familyKey: "bravada daybed",
    basePriceUsd: 7480,
    surfaceProfile: "Frame Only",
  },
] as const;

export type LayoutPreviewProductId = (typeof LAYOUT_PREVIEW_PRODUCTS)[number]["id"];

export type LayoutPreviewSwatch = {
  sku: string;
  displayName: string;
  family: string;
  hex: string;
};

export type LayoutPreviewProductDescriptor = {
  id: LayoutPreviewProductId;
  sku: string;
  title: string;
  familyKey: string;
  basePriceUsd: number;
  surfaceProfile: string;
  frameSectionLabel: string;
  upholsteryLabel: string;
  pillowLabel: string;
  coastalFrameNote: string | null;
  frames: LayoutPreviewSwatch[];
  sunbrella: LayoutPreviewSwatch[];
  ultraleather: LayoutPreviewSwatch[];
  dekton: LayoutPreviewSwatch[];
  addons: Array<{
    addonSku: string;
    label: string;
    priceDelta: number;
    priceLabel: string;
    requiresDektonFinish: boolean;
  }>;
  detailsCare: string[];
  /** True when product profile itself always requires Dekton (neither preview subject). */
  productRequiresDekton: boolean;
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

/** Hub-backed option catalog for the Layout Preview shells (no parallel fake list). */
export function buildLayoutPreviewProductDescriptor(
  productId: LayoutPreviewProductId,
): LayoutPreviewProductDescriptor {
  const product = LAYOUT_PREVIEW_PRODUCTS.find((p) => p.id === productId)!;
  const finishMeta = buildFinishLabelSectionMeta(product.familyKey);
  const assigned = applyTopAddonMigrationAssignments([], product.familyKey);
  const catalog = topAddonMigrationCatalogViews();
  const resolved: ResolvedStorefrontAddon[] = resolveListingStorefrontAddons(
    assigned,
    catalog,
    { globalSku: product.sku },
  );
  const frames = ecommerceFinishesByCategory("powder").map(toPreviewSwatch);
  const fabrics = ecommerceFinishesByCategory("fabric");
  return {
    id: product.id,
    sku: product.sku,
    title: product.title,
    familyKey: product.familyKey,
    basePriceUsd: product.basePriceUsd,
    surfaceProfile: product.surfaceProfile,
    frameSectionLabel: FRAME_SECTION_LABEL,
    upholsteryLabel: finishMeta._ccpatio_upholstery_label || "Fabric",
    pillowLabel: finishMeta._ccpatio_pillow_label || "Pillow",
    coastalFrameNote:
      finishMeta._ccpatio_coastal_frame_note === "1"
        ? finishMeta._ccpatio_coastal_frame_note_text
        : null,
    frames,
    sunbrella: fabrics.filter((f) => f.family === "sunbrella").map(toPreviewSwatch),
    ultraleather: fabrics
      .filter((f) => f.family === "ultraleather")
      .map(toPreviewSwatch),
    dekton: ecommerceFinishesByCategory("dekton").map(toPreviewSwatch),
    addons: resolved.map((a) => ({
      addonSku: a.addonSku,
      label: a.label,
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
    productRequiresDekton: surfaceProfileRequiresDekton(product.surfaceProfile),
  };
}

export function buildAllLayoutPreviewDescriptors(): LayoutPreviewProductDescriptor[] {
  return LAYOUT_PREVIEW_PRODUCTS.map((p) => buildLayoutPreviewProductDescriptor(p.id));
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

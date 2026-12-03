/**
 * Per-row Hub vs Woo (dev2) discrepancy preview + operator-choice apply.
 * Price / aluminum_msrp defaults to Keep Hub; Accept Woo requires explicit choice.
 * Never flips ledger modes. Batch harvest stays fill-empty-only elsewhere.
 */

import { and, eq, ilike, isNull, or, sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import {
  ecommerce_listings,
  finished_goods_catalog,
  sku_mappings,
} from "@/server/db/schema";
import {
  decideWooInboundFieldUpdate,
  isWooInboundPortalOwnedField,
} from "@/server/ecommerce/portal-merchandising";
import { WOO_HARVEST_SSOT_DENYLIST } from "@/server/ecommerce/woo-harvest-catalog";
import {
  resolveInboundProductToHubSku,
  type HubSkuRosterEntry,
} from "@/server/ecommerce/measurement-aware-sku-normalizer";
import {
  createPortalAuditBatchId,
  writePortalAuditEntry,
  type PortalAuditActor,
} from "@/server/ecommerce/portal-audit-log";
import {
  catalogSkuLookupCandidates,
  wooV3Fetch,
} from "@/server/woocommerce/woo-catalog-sync";
import { extractWp3dMeta } from "@/server/ecommerce/woo-store-provisioner";
import { deriveFamilyStem, familyVariantSizeLabel } from "@/server/ecommerce/family-variant-builder-pure";
import {
  diffHubWooVariations,
  formatVariationDiffSummary,
  type HubWooVariationDiffRow,
  type HubWooVariationSide,
} from "@/server/ecommerce/fin-sku-dim-remint-pure";
import { joinGallerySummary } from "@/lib/photo-picker-candidates";
import {
  flagDuplicateStandaloneWooPages,
  parseWooSizeFamilyMembership,
  resolveWooProductShape,
  wooProductShapeLabel,
  type DuplicateStandaloneWooFlag,
  type WooProductShapeKind,
} from "@/server/ecommerce/woo-size-family-membership-pure";
import {
  hubVisibilityParityLabel,
  hubWooStatusEquivalent,
} from "@/lib/woo-hub-status-parity";

export type WooFieldChoice = "keep_hub" | "accept_woo";

export type WooHubDiffField =
  | "aluminum_msrp"
  | "storefront_display_title"
  | "marketing_description"
  | "seo_description"
  | "image_url"
  | "gallery_images"
  | "sku"
  | "stock_status"
  | "category_attributes"
  | "model_3d_glb_url"
  | "model_3d_usdz_url"
  | "slug"
  | "variations";

export type WooHubFieldDiff = {
  field: WooHubDiffField;
  label: string;
  hubValue: string | number | null;
  wooValue: string | number | null;
  differs: boolean;
  /** Default operator choice — price + SSOT denylist always keep_hub. */
  defaultChoice: WooFieldChoice;
  /** True when Accept Woo would overwrite Hub SSOT (requires explicit confirm). */
  ssotProtected: boolean;
  acceptAllowed: boolean;
};

export type WooVariationSnapshot = {
  id: number | null;
  sku: string;
  sizeLabel: string | null;
  regularPrice: number | null;
  imageUrl?: string | null;
};

export type WooProductSnapshot = {
  wooProductId: number | null;
  sku: string;
  name: string;
  slug: string | null;
  regularPrice: number | null;
  description: string | null;
  shortDescription: string | null;
  imageUrl: string | null;
  galleryImageUrls?: string[];
  stockStatus?: string | null;
  categoriesSummary?: string | null;
  attributesSummary?: string | null;
  glbUrl: string | null;
  usdzUrl: string | null;
  productType?: string | null;
  variations?: WooVariationSnapshot[];
};

export type HubRowSnapshot = {
  id: string;
  globalSku: string;
  wooSku: string | null;
  productName: string | null;
  storefrontDisplayTitle: string | null;
  marketingDescription: string | null;
  seoDescription: string | null;
  slug: string | null;
  aluminumMsrp: number | null;
  imageUrl: string | null;
  galleryImageUrls?: string[] | null;
  model3dPosterUrl?: string | null;
  model3dGlbUrl: string | null;
  model3dUsdzUrl: string | null;
  isWebVisible?: boolean | null;
  syncToWoo?: boolean | null;
  categoryAttributesSummary?: string | null;
  operatorLockedFields?: string[] | null;
  overallWidthIn?: number | null;
  overallDepthIn?: number | null;
  diameterIn?: number | null;
  /** sku_mappings.attributes — size-family membership overrides. */
  attributes?: Record<string, unknown> | null;
};

export type WooHubRowDiscrepancy = {
  globalSku: string;
  woo: WooProductSnapshot | null;
  fields: WooHubFieldDiff[];
  diffCount: number;
  priceConflict: boolean;
  priceConflictReason: string | null;
  /** Structured variation rows for the full-text Hub vs Woo modal. */
  variations: HubWooVariationDiffRow[];
  variationDiffCount: number;
  variationChoiceDefault: WooFieldChoice;
  /** Hub/Woo product shape for operator clarity. */
  productShape: WooProductShapeKind;
  productShapeLabel: string;
  /** Top-level Woo simples that collide with Hub size-family children. */
  duplicateStandaloneWooPages: DuplicateStandaloneWooFlag[];
};

const FIELD_LABELS: Record<WooHubDiffField, string> = {
  aluminum_msrp: "Website Price (Aluminum)",
  storefront_display_title: "Storefront Title",
  marketing_description: "Long Description",
  seo_description: "Short Description",
  image_url: "Primary Image",
  gallery_images: "Gallery Images",
  sku: "SKU",
  stock_status: "Stock / Status",
  category_attributes: "Category / Attributes",
  model_3d_glb_url: "3D Model (.glb)",
  model_3d_usdz_url: "AR Model (.usdz)",
  slug: "Slug",
  variations: "Size Variations",
};

function hubStockStatusLabel(hub: HubRowSnapshot): string | null {
  return hubVisibilityParityLabel({
    isWebVisible: hub.isWebVisible,
    syncToWoo: hub.syncToWoo,
  });
}

function summarizeWooCategories(raw: unknown): string | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const names = raw
    .map((c) => {
      if (!c || typeof c !== "object") return null;
      const name = (c as { name?: unknown }).name;
      return typeof name === "string" && name.trim() ? name.trim() : null;
    })
    .filter((n): n is string => Boolean(n));
  return names.length ? names.join(", ") : null;
}

function summarizeWooAttributes(raw: unknown): string | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const parts: string[] = [];
  for (const a of raw) {
    if (!a || typeof a !== "object") continue;
    const row = a as { name?: unknown; options?: unknown; option?: unknown };
    const name = typeof row.name === "string" ? row.name.trim() : "";
    if (!name) continue;
    let opts = "";
    if (Array.isArray(row.options)) {
      opts = row.options
        .filter((o): o is string => typeof o === "string" && o.trim().length > 0)
        .join("|");
    } else if (typeof row.option === "string" && row.option.trim()) {
      opts = row.option.trim();
    }
    parts.push(opts ? `${name}: ${opts}` : name);
  }
  return parts.length ? parts.join("; ") : null;
}

const SSOT_DENY = new Set<string>(WOO_HARVEST_SSOT_DENYLIST);

function normText(v: unknown): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  return s.length ? s : null;
}

function normPrice(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = Number(String(v).replace(/[^0-9.-]+/g, ""));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

function valuesEqual(
  a: string | number | null,
  b: string | number | null,
): boolean {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  if (typeof a === "number" || typeof b === "number") {
    return normPrice(a) === normPrice(b);
  }
  return String(a).trim() === String(b).trim();
}

function stripHtml(raw: string): string {
  return raw
    .replace(/\[\/?[\w\-]+[^\]]*\]/g, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function sizeLabelFromHubDims(hub: {
  overallWidthIn?: number | null;
  overallDepthIn?: number | null;
  diameterIn?: number | null;
  productName?: string | null;
}): string | null {
  const fromDims = familyVariantSizeLabel({
    widthIn: hub.overallWidthIn,
    depthIn: hub.overallDepthIn,
    diameterIn: hub.diameterIn,
  });
  if (fromDims) return fromDims;
  return null;
}

/** Pure: build field diffs + default Keep Hub on SSOT price. */
export function computeWooHubRowDiffs(input: {
  hub: HubRowSnapshot;
  woo: WooProductSnapshot | null;
  portalEditedLocks?: Set<string> | null;
  hubVariations?: HubWooVariationSide[] | null;
}): WooHubRowDiscrepancy {
  const { hub, woo } = input;
  const locks = input.portalEditedLocks ?? null;
  const operatorLocked = hub.operatorLockedFields ?? [];

  const hubVariations: HubWooVariationSide[] =
    input.hubVariations && input.hubVariations.length > 0
      ? input.hubVariations
      : [
          {
            sku: hub.globalSku,
            sizeLabel:
              sizeLabelFromHubDims(hub) ||
              normText(hub.storefrontDisplayTitle) ||
              normText(hub.productName),
          },
        ];
  const wooVariations: HubWooVariationSide[] = (woo?.variations ?? [])
    .filter((v) => v.sku || v.sizeLabel)
    .map((v) => ({ sku: v.sku || `woo-${v.id ?? "x"}`, sizeLabel: v.sizeLabel }));
  // Simple products: treat the parent itself as the lone Woo variation when none listed.
  if (woo && wooVariations.length === 0 && (woo.sku || woo.name)) {
    wooVariations.push({
      sku: woo.sku || hub.globalSku,
      sizeLabel: sizeLabelFromHubDims(hub) ? null : normText(woo.name),
    });
  }
  const variationRows = diffHubWooVariations(hubVariations, wooVariations);
  const variationSummary = formatVariationDiffSummary(variationRows);

  const hubPrimaryImage =
    normText(hub.imageUrl) || normText(hub.model3dPosterUrl);
  const hubGallery = joinGallerySummary(hub.galleryImageUrls ?? null);
  const wooGallery = joinGallerySummary(woo?.galleryImageUrls ?? null);
  const hubCategoryAttrs = normText(hub.categoryAttributesSummary);
  const wooCategoryAttrs =
    [normText(woo?.categoriesSummary), normText(woo?.attributesSummary)]
      .filter(Boolean)
      .join(" · ") || null;

  const candidates: Array<{
    field: WooHubDiffField;
    hubValue: string | number | null;
    wooValue: string | number | null;
  }> = [
    {
      field: "aluminum_msrp",
      hubValue: hub.aluminumMsrp,
      wooValue: woo?.regularPrice ?? null,
    },
    {
      field: "storefront_display_title",
      hubValue: normText(hub.storefrontDisplayTitle) ?? normText(hub.productName),
      wooValue: normText(woo?.name),
    },
    {
      field: "marketing_description",
      hubValue: normText(hub.marketingDescription),
      wooValue: woo?.description ? stripHtml(woo.description) || null : null,
    },
    {
      field: "seo_description",
      hubValue: normText(hub.seoDescription),
      wooValue: woo?.shortDescription
        ? stripHtml(woo.shortDescription) || null
        : null,
    },
    {
      field: "image_url",
      hubValue: hubPrimaryImage,
      wooValue: normText(woo?.imageUrl),
    },
    {
      field: "gallery_images",
      hubValue: hubGallery,
      wooValue: wooGallery,
    },
    {
      field: "sku",
      hubValue: normText(hub.wooSku) ?? normText(hub.globalSku),
      wooValue: normText(woo?.sku),
    },
    {
      field: "stock_status",
      hubValue: hubStockStatusLabel(hub),
      wooValue: normText(woo?.stockStatus),
    },
    {
      field: "category_attributes",
      hubValue: hubCategoryAttrs,
      wooValue: wooCategoryAttrs,
    },
    {
      field: "model_3d_glb_url",
      hubValue: normText(hub.model3dGlbUrl),
      wooValue: normText(woo?.glbUrl),
    },
    {
      field: "model_3d_usdz_url",
      hubValue: normText(hub.model3dUsdzUrl),
      wooValue: normText(woo?.usdzUrl),
    },
    {
      field: "slug",
      hubValue: normText(hub.slug),
      wooValue: normText(woo?.slug),
    },
    {
      field: "variations",
      hubValue: variationSummary.hubText,
      wooValue: variationSummary.wooText === "—" ? null : variationSummary.wooText,
    },
  ];

  const fields: WooHubFieldDiff[] = candidates.map((c) => {
    const variationField = c.field === "variations";
    const skuField = c.field === "sku";
    const stockField = c.field === "stock_status";
    // Diff when either side has a value and they disagree — includes Hub-only
    // media (not yet live on Woo) so operators see red Out of Sync, not a false Match.
    // stock_status: normalize Hub web_visible ↔ Woo instock so equivalent sellability
    // is not a false Out-of-Sync.
    const unequal = stockField
      ? !hubWooStatusEquivalent(
          c.hubValue == null ? null : String(c.hubValue),
          c.wooValue == null ? null : String(c.wooValue),
        )
      : !valuesEqual(c.hubValue, c.wooValue);
    const eitherPresent = c.hubValue != null || c.wooValue != null;
    const differs = variationField
      ? variationSummary.diffCount > 0
      : Boolean(woo) && unequal && eitherPresent;
    const priceField = c.field === "aluminum_msrp";
    const ssotProtected = SSOT_DENY.has(c.field) || priceField || skuField;
    const portalOwned = isWooInboundPortalOwnedField(c.field);
    const decision = decideWooInboundFieldUpdate({
      field: c.field,
      existingValue: c.hubValue,
      proposedValue: c.wooValue,
      operatorLockedFields: operatorLocked,
      portalEditedLocks: locks,
      sku: hub.globalSku,
      fillEmptyOnly: false,
    });
    const skipReason =
      decision.action === "skip" ? decision.reason : null;
    const lockedOrOwned =
      skipReason === "immutable_sku" ||
      skipReason === "portal_owned" ||
      skipReason === "locked" ||
      portalOwned;
    // Price: Accept Woo is offered but never the default (Hub SSOT).
    // Variations: Accept Woo allowed when Woo has extras/changes (dims may remint later).
    // SKU: never Accept Woo (immutable identity).
    // Other fields: Accept only when Woo has a differing value and field is not owned/locked.
    const informationalOnly =
      c.field === "stock_status" || c.field === "category_attributes";
    const canAccept = skuField || informationalOnly
      ? false
      : priceField
        ? c.wooValue != null
        : variationField
          ? variationSummary.diffCount > 0 && Boolean(c.wooValue)
          : Boolean(differs && c.wooValue != null && !ssotProtected && !lockedOrOwned);

    return {
      field: c.field,
      label: FIELD_LABELS[c.field],
      hubValue: c.hubValue,
      wooValue: c.wooValue,
      differs,
      defaultChoice: "keep_hub" as const,
      ssotProtected: variationField ? false : ssotProtected,
      acceptAllowed: canAccept,
    };
  });

  const membership = parseWooSizeFamilyMembership(hub.attributes);
  const hubVariationCount = hubVariations.length;
  const hubExpectsVariable =
    hubVariationCount > 1 || membership.wooSizeVariationOf;
  const productShape = resolveWooProductShape({
    membership,
    hubVariationCount,
    wooProductType: woo?.productType ?? null,
    familyProductKind: hubExpectsVariable ? "variable_parent" : "simple",
  });
  const duplicateStandaloneWooPages = flagDuplicateStandaloneWooPages({
    hubChildSkus: hubVariations.map((v) => v.sku),
    wooProducts: [],
    matchedWoo: woo
      ? {
          sku: woo.sku,
          wooProductId: woo.wooProductId,
          productType: woo.productType,
        }
      : null,
    hubExpectsVariable,
  });

  return {
    globalSku: hub.globalSku,
    woo,
    fields,
    diffCount: fields.filter((f) => f.differs).length,
    priceConflict: false,
    priceConflictReason: null,
    variations: variationRows,
    variationDiffCount: variationSummary.diffCount,
    variationChoiceDefault: "keep_hub",
    productShape,
    productShapeLabel: wooProductShapeLabel(productShape),
    duplicateStandaloneWooPages,
  };
}

/** Attach measurement-aware price_conflict banner (pure when roster provided). */
export function attachPriceConflictBanner(
  discrepancy: WooHubRowDiscrepancy,
  hubRoster: HubSkuRosterEntry[],
): WooHubRowDiscrepancy {
  if (!discrepancy.woo) return discrepancy;
  const guarded = resolveInboundProductToHubSku(
    {
      title: discrepancy.woo.name,
      externalSku: discrepancy.woo.sku || discrepancy.globalSku,
      slug: discrepancy.woo.slug,
      aluminumMsrp: discrepancy.woo.regularPrice,
    },
    hubRoster,
  );
  if (guarded.result.collision === "price_conflict") {
    return {
      ...discrepancy,
      variations: discrepancy.variations ?? [],
      variationDiffCount: discrepancy.variationDiffCount ?? 0,
      variationChoiceDefault: discrepancy.variationChoiceDefault ?? "keep_hub",
      priceConflict: true,
      priceConflictReason:
        guarded.result.reasons[0] ??
        "Hub price SSOT preserved — Accept Woo on price only if intentional",
    };
  }
  return discrepancy;
}

/**
 * Pure apply planner: which fields would write given operator choices.
 * aluminum_msrp only when choice === accept_woo (never implicit).
 */
/** Fields that are informational in Hub vs Woo — never written back on Accept Woo. */
const NON_WRITABLE_DIFF_FIELDS = new Set<WooHubDiffField>([
  "sku",
  "stock_status",
  "category_attributes",
]);

export function planWooHubFieldApplies(input: {
  fields: WooHubFieldDiff[];
  choices: Partial<Record<WooHubDiffField, WooFieldChoice>>;
}): Array<{ field: WooHubDiffField; wooValue: string | number; hubBefore: string | number | null }> {
  const out: Array<{
    field: WooHubDiffField;
    wooValue: string | number;
    hubBefore: string | number | null;
  }> = [];
  for (const row of input.fields) {
    if (NON_WRITABLE_DIFF_FIELDS.has(row.field)) continue;
    const choice = input.choices[row.field] ?? row.defaultChoice;
    if (choice !== "accept_woo") continue;
    if (row.wooValue == null) continue;
    if (!row.acceptAllowed && row.field !== "aluminum_msrp") continue;
    // Explicit Accept Woo on price is the only path past SSOT denylist.
    if (row.field === "aluminum_msrp" || row.ssotProtected) {
      if (choice !== "accept_woo") continue;
    }
    out.push({
      field: row.field,
      wooValue: row.wooValue,
      hubBefore: row.hubValue,
    });
  }
  return out;
}

function wooSizeLabelFromAttributes(attrs: unknown): string | null {
  if (!Array.isArray(attrs)) return null;
  for (const a of attrs) {
    if (!a || typeof a !== "object") continue;
    const row = a as { name?: unknown; option?: unknown; options?: unknown };
    const name = String(row.name ?? "").toLowerCase();
    if (!/size|dimension|width|depth|diameter/.test(name)) continue;
    if (typeof row.option === "string" && row.option.trim()) return row.option.trim();
    if (Array.isArray(row.options) && row.options.length === 1) {
      const only = row.options[0];
      if (typeof only === "string" && only.trim()) return only.trim();
    }
  }
  // Fall back: first attribute option on a variation.
  for (const a of attrs) {
    if (!a || typeof a !== "object") continue;
    const row = a as { option?: unknown };
    if (typeof row.option === "string" && row.option.trim()) return row.option.trim();
  }
  return null;
}

function parseWooVariationRow(raw: Record<string, unknown>): WooVariationSnapshot {
  const img =
    raw.image && typeof raw.image === "object"
      ? (raw.image as { src?: unknown }).src
      : null;
  return {
    id:
      typeof raw.id === "number"
        ? raw.id
        : Number.isFinite(Number(raw.id))
          ? Number(raw.id)
          : null,
    sku: String(raw.sku ?? "").trim().toUpperCase(),
    sizeLabel: wooSizeLabelFromAttributes(raw.attributes),
    regularPrice: normPrice(raw.regular_price ?? raw.price),
    imageUrl: typeof img === "string" ? normText(img) : null,
  };
}

function parseWooProductRow(raw: Record<string, unknown>): WooProductSnapshot {
  const metaRaw = Array.isArray(raw.meta_data) ? raw.meta_data : [];
  const meta = metaRaw
    .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === "object"))
    .map((m) => ({ key: String(m.key ?? ""), value: m.value }));
  const threeD = extractWp3dMeta(meta);
  const images = Array.isArray(raw.images) ? raw.images : [];
  const imageSrcs = images
    .map((i) => {
      if (!i || typeof i !== "object") return null;
      const src = (i as { src?: unknown }).src;
      return typeof src === "string" ? normText(src) : null;
    })
    .filter((s): s is string => Boolean(s));
  const imageUrl =
    imageSrcs[0] ||
    (typeof raw.primary_image_url === "string" ? normText(raw.primary_image_url) : null);
  const galleryImageUrls = imageSrcs.slice(1);

  return {
    wooProductId:
      typeof raw.id === "number"
        ? raw.id
        : Number.isFinite(Number(raw.id))
          ? Number(raw.id)
          : null,
    sku: String(raw.sku ?? "").trim().toUpperCase(),
    name: String(raw.name ?? ""),
    slug: normText(raw.slug),
    regularPrice: normPrice(raw.regular_price ?? raw.price),
    description: normText(raw.description),
    shortDescription: normText(raw.short_description),
    imageUrl: normText(imageUrl),
    galleryImageUrls,
    stockStatus: normText(raw.stock_status) ?? (raw.in_stock === false ? "outofstock" : null),
    categoriesSummary: summarizeWooCategories(raw.categories),
    attributesSummary: summarizeWooAttributes(raw.attributes),
    glbUrl: threeD.glbUrl,
    usdzUrl: threeD.usdzUrl,
    productType: normText(raw.type),
    variations: [],
  };
}

async function fetchWooVariationsForProduct(
  productId: number,
): Promise<WooVariationSnapshot[]> {
  const res = await wooV3Fetch<unknown[]>(
    `/products/${productId}/variations?per_page=100&status=any`,
  );
  const rows = Array.isArray(res.data) ? res.data : [];
  const out: WooVariationSnapshot[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    out.push(parseWooVariationRow(row as Record<string, unknown>));
  }
  return out;
}

export async function fetchWooSnapshotForHubSku(
  globalSku: string,
): Promise<WooProductSnapshot | null> {
  const sku = globalSku.trim().toUpperCase();
  if (!sku) return null;
  const candidates = catalogSkuLookupCandidates(sku, {
    isVariable: /-PARENT$/i.test(sku),
  });
  for (const candidate of candidates) {
    const res = await wooV3Fetch<unknown[]>(
      `/products?sku=${encodeURIComponent(candidate)}&status=any&per_page=5`,
    );
    const rows = Array.isArray(res.data) ? res.data : [];
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const snap = parseWooProductRow(row as Record<string, unknown>);
      if (!snap.sku && !snap.wooProductId) continue;
      if (
        snap.wooProductId &&
        (snap.productType === "variable" || /-PARENT$/i.test(snap.sku))
      ) {
        try {
          snap.variations = await fetchWooVariationsForProduct(snap.wooProductId);
        } catch {
          snap.variations = [];
        }
      }
      return snap;
    }
  }
  return null;
}

/** Hub family size sides for variation-aware Hub vs Woo diff (stem + explicit parent key). */
export async function loadHubFamilyVariationSides(
  globalSku: string,
): Promise<HubWooVariationSide[]> {
  const sku = globalSku.trim().toUpperCase();
  if (!sku) return [];
  const stem = deriveFamilyStem(sku);
  const db = getDb();

  const [seedAttr] = await db
    .select({ attributes: sku_mappings.attributes })
    .from(sku_mappings)
    .where(eq(sku_mappings.global_sku, sku))
    .limit(1);
  const membership = parseWooSizeFamilyMembership(
    (seedAttr?.attributes as Record<string, unknown> | null) ?? null,
  );
  const parentKey = membership.wooSizeParentKey;

  const rows = await db
    .select({
      globalSku: ecommerce_listings.global_sku,
      wooSku: ecommerce_listings.woo_sku,
      productName: ecommerce_listings.product_name,
      storefrontDisplayTitle: ecommerce_listings.storefront_display_title,
      overallWidthIn: finished_goods_catalog.overall_width_in,
      overallDepthIn: finished_goods_catalog.overall_depth_in,
      diameterIn: finished_goods_catalog.diameter_in,
      attributes: sku_mappings.attributes,
    })
    .from(ecommerce_listings)
    .leftJoin(
      finished_goods_catalog,
      eq(finished_goods_catalog.global_sku, ecommerce_listings.global_sku),
    )
    .leftJoin(
      sku_mappings,
      eq(sku_mappings.global_sku, ecommerce_listings.global_sku),
    )
    .where(
      and(
        isNull(ecommerce_listings.archived_at),
        parentKey
          ? or(
              ilike(ecommerce_listings.global_sku, `${stem}%`),
              sql`lower(coalesce(${sku_mappings.attributes}->>'woo_size_parent_key', '')) = ${parentKey}`,
            )
          : ilike(ecommerce_listings.global_sku, `${stem}%`),
      ),
    );

  const seen = new Set<string>();
  const sides: HubWooVariationSide[] = [];
  for (const row of rows) {
    const rowSku = row.globalSku.trim().toUpperCase();
    if (seen.has(rowSku)) continue;
    // When an explicit parent key is set, only keep stem siblings OR same parent key.
    if (parentKey) {
      const rowMembership = parseWooSizeFamilyMembership(
        (row.attributes as Record<string, unknown> | null) ?? null,
      );
      const stemHit = rowSku.startsWith(stem);
      const keyHit = rowMembership.wooSizeParentKey === parentKey;
      if (!stemHit && !keyHit) continue;
    }
    seen.add(rowSku);
    const width = normPrice(row.overallWidthIn);
    const depth = normPrice(row.overallDepthIn);
    const diameter = normPrice(row.diameterIn);
    const sizeLabel =
      familyVariantSizeLabel({
        widthIn: width,
        depthIn: depth,
        diameterIn: diameter,
      }) || null;
    sides.push({
      sku: row.globalSku,
      sizeLabel,
    });
  }
  if (sides.length === 0) {
    sides.push({ sku, sizeLabel: null });
  }
  return sides;
}

export async function loadHubRowSnapshot(
  globalSku: string,
): Promise<HubRowSnapshot | null> {
  const sku = globalSku.trim().toUpperCase();
  const db = getDb();
  const [row] = await db
    .select({
      id: ecommerce_listings.id,
      globalSku: ecommerce_listings.global_sku,
      wooSku: ecommerce_listings.woo_sku,
      productName: ecommerce_listings.product_name,
      storefrontDisplayTitle: ecommerce_listings.storefront_display_title,
      marketingDescription: ecommerce_listings.marketing_description,
      seoDescription: ecommerce_listings.seo_description,
      slug: ecommerce_listings.slug,
      aluminumMsrp: ecommerce_listings.aluminum_msrp,
      model3dGlbUrl: ecommerce_listings.model_3d_glb_url,
      model3dUsdzUrl: ecommerce_listings.model_3d_usdz_url,
      model3dPosterUrl: ecommerce_listings.model_3d_poster_url,
      galleryImageUrls: ecommerce_listings.gallery_image_urls,
      operatorLockedFields: ecommerce_listings.operator_locked_fields,
      imageUrl: finished_goods_catalog.image_url,
      isWebVisible: finished_goods_catalog.is_web_visible,
      overallWidthIn: finished_goods_catalog.overall_width_in,
      overallDepthIn: finished_goods_catalog.overall_depth_in,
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
      and(
        isNull(ecommerce_listings.archived_at),
        eq(ecommerce_listings.global_sku, sku),
      ),
    )
    .limit(1);
  if (!row) return null;
  return {
    id: row.id,
    globalSku: row.globalSku,
    wooSku: row.wooSku,
    productName: row.productName,
    storefrontDisplayTitle: row.storefrontDisplayTitle,
    marketingDescription: row.marketingDescription,
    seoDescription: row.seoDescription,
    slug: row.slug,
    aluminumMsrp: normPrice(row.aluminumMsrp),
    imageUrl: row.imageUrl,
    galleryImageUrls: Array.isArray(row.galleryImageUrls)
      ? (row.galleryImageUrls as string[])
      : [],
    model3dPosterUrl: row.model3dPosterUrl,
    model3dGlbUrl: row.model3dGlbUrl,
    model3dUsdzUrl: row.model3dUsdzUrl,
    isWebVisible: row.isWebVisible ?? null,
    syncToWoo: null,
    categoryAttributesSummary: null,
    operatorLockedFields: Array.isArray(row.operatorLockedFields)
      ? (row.operatorLockedFields as string[])
      : [],
    overallWidthIn: normPrice(row.overallWidthIn),
    overallDepthIn: normPrice(row.overallDepthIn),
    diameterIn: normPrice(row.diameterIn),
    attributes: (row.attributes as Record<string, unknown> | null) ?? null,
  };
}

export async function applyWooHubFieldChoices(input: {
  hub: HubRowSnapshot;
  fields: WooHubFieldDiff[];
  choices: Partial<Record<WooHubDiffField, WooFieldChoice>>;
  actor: PortalAuditActor;
}): Promise<{
  applied: Array<{ field: WooHubDiffField; before: unknown; after: unknown }>;
  batchId: string | null;
}> {
  const planned = planWooHubFieldApplies({
    fields: input.fields,
    choices: input.choices,
  });
  if (planned.length === 0) {
    return { applied: [], batchId: null };
  }

  const db = getDb();
  const batchId = createPortalAuditBatchId();
  const listingSet: Record<string, unknown> = { updated_at: new Date() };
  const catalogSet: Record<string, unknown> = {};
  const beforeState: Record<string, unknown> = {};
  const afterState: Record<string, unknown> = {};
  const applied: Array<{ field: WooHubDiffField; before: unknown; after: unknown }> =
    [];

  for (const item of planned) {
    beforeState[item.field] = item.hubBefore;
    afterState[item.field] = item.wooValue;
    applied.push({
      field: item.field,
      before: item.hubBefore,
      after: item.wooValue,
    });
    switch (item.field) {
      case "aluminum_msrp":
        listingSet.aluminum_msrp = Number(item.wooValue).toFixed(2);
        break;
      case "storefront_display_title":
        listingSet.storefront_display_title = String(item.wooValue);
        break;
      case "marketing_description":
        listingSet.marketing_description = String(item.wooValue);
        break;
      case "seo_description":
        listingSet.seo_description = String(item.wooValue);
        break;
      case "slug":
        listingSet.slug = String(item.wooValue);
        break;
      case "model_3d_glb_url":
        listingSet.model_3d_glb_url = String(item.wooValue);
        listingSet.model_3d_updated_at = new Date();
        break;
      case "model_3d_usdz_url":
        listingSet.model_3d_usdz_url = String(item.wooValue);
        listingSet.model_3d_updated_at = new Date();
        break;
      case "image_url":
        catalogSet.image_url = String(item.wooValue);
        catalogSet.updated_at = new Date();
        catalogSet.updated_by = "woo-row-discrepancy";
        listingSet.model_3d_poster_url = String(item.wooValue);
        listingSet.model_3d_updated_at = new Date();
        break;
      case "gallery_images": {
        const urls = String(item.wooValue)
          .split(/\n+|\s*\|\s*/)
          .map((s) => s.trim())
          .filter(Boolean);
        listingSet.gallery_image_urls = urls;
        break;
      }
      case "stock_status":
      case "category_attributes":
      case "sku":
        // Display / sync indicators only — never mutate Hub SKU or invent stock from Woo.
        break;
      case "variations":
        // Variation Accept Woo is audited for undo; Hub size remint is operator-driven
        // via Edit Details Suggested SKU (never silent price overwrite).
        beforeState.variations_note =
          "Accepted Woo variation set snapshot; pushSkuToWoo may rebuild Hub→Woo on Keep Hub.";
        afterState.variations_woo = item.wooValue;
        break;
      default:
        break;
    }
  }

  await db
    .update(ecommerce_listings)
    .set(listingSet)
    .where(eq(ecommerce_listings.id, input.hub.id));

  if (Object.keys(catalogSet).length > 0) {
    await db
      .update(finished_goods_catalog)
      .set(catalogSet)
      .where(eq(finished_goods_catalog.global_sku, input.hub.globalSku));
  }

  await writePortalAuditEntry({
    actor: input.actor,
    actionType: "woo_discrepancy_resolved",
    entityType: "product",
    entityId: input.hub.id,
    entitySku: input.hub.globalSku,
    summary: `Accepted Woo values for ${input.hub.globalSku}: ${applied.map((a) => a.field).join(", ")}`,
    beforeState,
    afterState,
    undoable: true,
    batchId,
  });

  return { applied, batchId };
}

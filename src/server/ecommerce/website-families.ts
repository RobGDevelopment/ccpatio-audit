/**
 * Visual Website Family nesting for GHL Tab 3 + PrimeView Products tab.
 * Groups canonical FIN-* SKUs under clean storefront family parents with
 * Size / Configuration variation previews (1:1 LS/RS safety).
 */

import { deriveCleanFamilyTitle, parseConfigFromRawTitle } from "@/server/ecommerce/title-clean";
import { stripFacingSuffix, facingSuffix } from "@/server/ecommerce/grouped-sku-resolve";

export type WebsiteFamilyChild = {
  globalSku: string;
  wooSku: string | null;
  storefrontDisplayTitle: string;
  configPill: string | null;
  sizeLabel: string | null;
  facingLabel: string | null;
  aluminumMsrp: number | null;
  aluminumMsrpLabel: string | null;
  katanaVariantId: string | null;
  buildDimsLabel: string | null;
  crateDimsLabel: string | null;
  hasMedia: boolean;
  miaApproved: boolean;
  listingId: string | null;
};

export type WebsiteFamilyCard = {
  familyKey: string;
  familyTitle: string;
  productKind: "variable_parent" | "simple";
  variationSummary: string;
  sizeOptions: string[];
  configurationOptions: string[];
  childCount: number;
  certifiedCount: number;
  readinessLabel: string;
  children: WebsiteFamilyChild[];
};

export type WebsiteFamilySourceRow = {
  id?: string | null;
  globalSku: string;
  wooSku?: string | null;
  productName: string;
  storefrontDisplayTitle?: string | null;
  aluminumMsrpValue?: number | null;
  aluminumMsrp?: string | null;
  attributes?: Record<string, unknown> | null;
  hubWeight?: number | string | null;
  hubLength?: number | string | null;
  hubDepth?: number | string | null;
  hubHeight?: number | string | null;
  overallWidthIn?: number | string | null;
  overallDepthIn?: number | string | null;
  overallHeightIn?: number | string | null;
  imageUrl?: string | null;
  model3dGlbUrl?: string | null;
  miaApproved?: boolean | null;
  katanaVariantId?: string | null;
  collectionLabel?: string | null;
};

function dimLabel(
  w?: number | string | null,
  d?: number | string | null,
  h?: number | string | null,
): string | null {
  if (w == null && d == null && h == null) return null;
  return `${w ?? "—"}×${d ?? "—"}×${h ?? "—"} in`;
}

function stripFacingWords(title: string): string {
  return title
    .replace(/\b(?:left|right)[- ]?side(?:\s+facing)?\b/gi, " ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** Shared Website Family bucket key (LS/RS siblings and size variants nest together). */
export function websiteFamilyKeyFor(
  row: Pick<WebsiteFamilySourceRow, "globalSku" | "productName" | "storefrontDisplayTitle">,
): string {
  return familyKeyFor(row as WebsiteFamilySourceRow);
}

function familyKeyFor(row: WebsiteFamilySourceRow): string {
  // Always derive a clean family key (strip dims / facing) so seeded titles like
  // "Bravada Ottoman 22x42" and "Bravada Ottoman 32x32" nest under one parent.
  // Display still uses storefrontDisplayTitle verbatim on each child card.
  const source = (row.productName || row.storefrontDisplayTitle || "").trim();
  const parsed = parseConfigFromRawTitle(source);
  const base = stripFacingWords(
    parsed.familyTitle ||
      deriveCleanFamilyTitle(source) ||
      stripFacingSuffix(row.globalSku),
  );
  return base.toLowerCase().replace(/\s+/g, " ");
}

function variationSummary(children: WebsiteFamilyChild[]): {
  kind: "variable_parent" | "simple";
  summary: string;
  sizes: string[];
  configs: string[];
} {
  if (children.length <= 1) {
    const only = children[0];
    const facing = only?.facingLabel;
    if (!facing && !only?.sizeLabel) {
      return { kind: "simple", summary: "Simple Product", sizes: [], configs: [] };
    }
  }
  const sizes = Array.from(
    new Set(children.map((c) => c.sizeLabel).filter((s): s is string => Boolean(s))),
  ).sort();
  const configs = Array.from(
    new Set(
      children
        .map((c) => c.facingLabel || c.configPill)
        .filter((s): s is string => Boolean(s)),
    ),
  ).sort();
  const hasFacing = children.some((c) => {
    const sku = c.globalSku;
    return facingSuffix(sku) != null || Boolean(c.facingLabel);
  });
  if (hasFacing && sizes.length > 0) {
    return {
      kind: "variable_parent",
      summary: "Variable Parent · Size × Left/Right Orientation",
      sizes,
      configs: configs.length ? configs : ["Left-Side", "Right-Side"],
    };
  }
  if (hasFacing) {
    return {
      kind: "variable_parent",
      summary: "Variable Parent · Left/Right Orientation",
      sizes,
      configs: configs.length ? configs : ["Left-Side", "Right-Side"],
    };
  }
  if (sizes.length > 1) {
    return {
      kind: "variable_parent",
      summary: `Variable Parent · ${sizes.length} Sizes`,
      sizes,
      configs,
    };
  }
  if (children.length > 1) {
    return {
      kind: "variable_parent",
      summary: `Variable Parent · ${children.length} Variations`,
      sizes,
      configs,
    };
  }
  return { kind: "simple", summary: "Simple Product", sizes, configs };
}

/** Group flat product rows into expandable Website Family cards. */
export function buildWebsiteFamilyCards(
  rows: WebsiteFamilySourceRow[],
): WebsiteFamilyCard[] {
  const buckets = new Map<string, WebsiteFamilySourceRow[]>();
  for (const row of rows) {
    const key = familyKeyFor(row);
    const list = buckets.get(key) ?? [];
    list.push(row);
    buckets.set(key, list);
  }

  const cards: WebsiteFamilyCard[] = [];
  for (const [familyKey, members] of buckets) {
    const sorted = [...members].sort((a, b) =>
      a.globalSku.localeCompare(b.globalSku),
    );
    const children: WebsiteFamilyChild[] = sorted.map((row) => {
      const parsed = parseConfigFromRawTitle(row.productName);
      const attrs = (row.attributes ?? {}) as Record<string, unknown>;
      const facing =
        parsed.facingLabel ||
        (facingSuffix(row.globalSku) === "LS"
          ? "Left-Side"
          : facingSuffix(row.globalSku) === "RS"
            ? "Right-Side"
            : null);
      const sizeLabel =
        parsed.sizeLabel ||
        parsed.diameterLabel ||
        (typeof attrs.size_label === "string" ? attrs.size_label : null);
      const configPill =
        (typeof attrs.config_pill === "string" && attrs.config_pill) ||
        facing ||
        sizeLabel ||
        null;
      return {
        globalSku: row.globalSku,
        wooSku: row.wooSku ?? null,
        storefrontDisplayTitle:
          row.storefrontDisplayTitle?.trim() ||
          deriveCleanFamilyTitle(row.productName) ||
          row.productName,
        configPill,
        sizeLabel,
        facingLabel: facing,
        aluminumMsrp: row.aluminumMsrpValue ?? null,
        aluminumMsrpLabel: row.aluminumMsrp ?? null,
        katanaVariantId:
          row.katanaVariantId ??
          (typeof attrs._ccpatio_katana_variant_id === "string"
            ? attrs._ccpatio_katana_variant_id
            : typeof attrs.katana_variant_id === "string"
              ? attrs.katana_variant_id
              : null),
        buildDimsLabel: dimLabel(
          row.overallWidthIn,
          row.overallDepthIn,
          row.overallHeightIn,
        ),
        crateDimsLabel: dimLabel(row.hubLength, row.hubDepth, row.hubHeight),
        hasMedia: Boolean(row.imageUrl || row.model3dGlbUrl),
        miaApproved: Boolean(row.miaApproved),
        listingId: row.id ?? null,
      };
    });

    const titleSource = sorted[0]!;
    const familyTitle =
      deriveCleanFamilyTitle(titleSource.productName) ||
      titleSource.storefrontDisplayTitle?.trim() ||
      titleSource.productName;
    const { kind, summary, sizes, configs } = variationSummary(children);
    const certifiedCount = children.filter((c) => c.miaApproved).length;
    const readinessLabel =
      certifiedCount === children.length
        ? "Certified & Complete"
        : certifiedCount === 0
          ? "Needs Attention"
          : `${certifiedCount}/${children.length} Certified`;

    cards.push({
      familyKey,
      familyTitle,
      productKind: kind,
      variationSummary: summary,
      sizeOptions: sizes,
      configurationOptions: configs,
      childCount: children.length,
      certifiedCount,
      readinessLabel,
      children,
    });
  }

  return cards.sort((a, b) => a.familyTitle.localeCompare(b.familyTitle));
}

/** Assert LS and RS never collapse into one purchasable child. */
export function assertHandednessSafety(card: WebsiteFamilyCard): boolean {
  const ls = card.children.filter((c) => facingSuffix(c.globalSku) === "LS");
  const rs = card.children.filter((c) => facingSuffix(c.globalSku) === "RS");
  if (ls.length === 0 || rs.length === 0) return true;
  // Every LS must have a distinct RS sibling — never a merged L+R SKU.
  return !card.children.some((c) => /-(LSRS|LRS|BOTH)$/i.test(c.globalSku));
}

/**
 * FIN-* SKUs that belong as Variable Family child variations (not standalone Simple).
 * Used by store provisioner / catalog sync collision clearance.
 */
export function collectChildVariationSkus(
  cards: WebsiteFamilyCard[],
): Set<string> {
  const out = new Set<string>();
  for (const card of cards) {
    if (card.productKind !== "variable_parent") continue;
    for (const child of card.children) {
      const sku = child.globalSku.trim().toUpperCase();
      if (sku.startsWith("FIN-")) out.add(sku);
      const woo = (child.wooSku ?? "").trim().toUpperCase();
      if (woo.startsWith("FIN-")) out.add(woo);
    }
  }
  return out;
}

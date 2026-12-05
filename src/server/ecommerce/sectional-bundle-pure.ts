/**
 * Multi-Piece Sectional / Set pure domain logic (zero I/O, zero schema changes).
 *
 * Persists bundle configuration inside existing `ecommerce_listings.model_3d_material_slots`
 * JSONB array using tagged metadata entries so 3D material slots and sectional
 * set configs coexist cleanly without altering the database schema.
 */

export const SECTIONAL_BUNDLE_META_KIND = "sectional_bundle_v1" as const;
export const SECTIONAL_MEMBER_META_KIND = "sectional_member_v1" as const;

export type SectionalPricingMode = "sum_pieces" | "custom_set_price";

export type SectionalStandaloneMode =
  | "also_sold_individually"
  | "set_only_hide_standalone";

export type SectionalComponentOrientation = "standard" | "LS" | "RS";

export type SectionalBundleComponent = {
  sku: string;
  qty: number;
  pieceLabel: string;
  orientation?: SectionalComponentOrientation | null;
};

export type SectionalBundleConfig = {
  isMultiPieceSet: boolean;
  setPieceCountLabel: string;
  components: SectionalBundleComponent[];
  pricingMode: SectionalPricingMode;
  componentStandaloneMode: SectionalStandaloneMode;
};

export type SectionalMemberLink = {
  parentSetSku: string;
  standaloneMode: SectionalStandaloneMode;
};

export type SectionalComponentCatalogInfo = {
  sku: string;
  title?: string | null;
  aluminumMsrp?: number | null;
  widthIn?: number | null;
  depthIn?: number | null;
  heightIn?: number | null;
  weightLb?: number | null;
  katanaSku?: string | null;
  katanaVariantId?: string | number | null;
};

type StoredBundleMetaEntry = {
  __kind: typeof SECTIONAL_BUNDLE_META_KIND;
  bundle: SectionalBundleConfig;
};

type StoredMemberMetaEntry = {
  __kind: typeof SECTIONAL_MEMBER_META_KIND;
  parentSetSku: string;
  standaloneMode: SectionalStandaloneMode;
};

function normSku(raw: string | null | undefined): string {
  return (raw ?? "").trim().toUpperCase();
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isBundleMetaEntry(value: unknown): value is StoredBundleMetaEntry {
  return (
    isObjectRecord(value) &&
    value.__kind === SECTIONAL_BUNDLE_META_KIND &&
    isObjectRecord(value.bundle)
  );
}

function isMemberMetaEntry(value: unknown): value is StoredMemberMetaEntry {
  return (
    isObjectRecord(value) &&
    value.__kind === SECTIONAL_MEMBER_META_KIND &&
    typeof value.parentSetSku === "string"
  );
}

function isSectionalMetaEntry(value: unknown): boolean {
  return isBundleMetaEntry(value) || isMemberMetaEntry(value);
}

function normalizeOrientation(
  raw: unknown,
): SectionalComponentOrientation | null {
  if (raw === "LS" || raw === "RS" || raw === "standard") return raw;
  return null;
}

/** Normalize and sanitize a SectionalBundleConfig for persistence or evaluation. */
export function normalizeSectionalBundleConfig(
  raw: Partial<SectionalBundleConfig> | null | undefined,
): SectionalBundleConfig | null {
  if (!raw || raw.isMultiPieceSet !== true) return null;

  const rawComponents = Array.isArray(raw.components) ? raw.components : [];
  const merged = new Map<string, SectionalBundleComponent>();
  for (const item of rawComponents) {
    if (!item || typeof item !== "object") continue;
    const sku = normSku(item.sku);
    if (!sku) continue;
    const qtyNum = Number(item.qty);
    const qty =
      Number.isFinite(qtyNum) && qtyNum >= 1 ? Math.min(20, Math.round(qtyNum)) : 1;
    const pieceLabel =
      typeof item.pieceLabel === "string" && item.pieceLabel.trim()
        ? item.pieceLabel.trim()
        : sku;
    const orientation = normalizeOrientation(item.orientation);
    const existing = merged.get(sku);
    if (existing) {
      existing.qty = Math.min(20, existing.qty + qty);
      if (pieceLabel && pieceLabel !== sku && existing.pieceLabel === sku) {
        existing.pieceLabel = pieceLabel;
      }
    } else {
      merged.set(sku, {
        sku,
        qty,
        pieceLabel,
        ...(orientation ? { orientation } : {}),
      });
    }
  }

  const components = [...merged.values()];
  if (components.length < 2) return null;

  const totalPieces = components.reduce((sum, c) => sum + c.qty, 0);
  const rawLabel =
    typeof raw.setPieceCountLabel === "string"
      ? raw.setPieceCountLabel.trim()
      : "";
  const setPieceCountLabel = rawLabel || `${totalPieces}-Piece Sectional`;

  const pricingMode: SectionalPricingMode =
    raw.pricingMode === "custom_set_price" ? "custom_set_price" : "sum_pieces";

  const componentStandaloneMode: SectionalStandaloneMode =
    raw.componentStandaloneMode === "set_only_hide_standalone"
      ? "set_only_hide_standalone"
      : "also_sold_individually";

  return {
    isMultiPieceSet: true,
    setPieceCountLabel,
    components,
    pricingMode,
    componentStandaloneMode,
  };
}

/** Read the sectional bundle config from `ecommerce_listings.model_3d_material_slots`. */
export function readSectionalBundleFromListingMeta(
  slots: unknown,
): SectionalBundleConfig | null {
  if (!Array.isArray(slots)) return null;
  for (const entry of slots) {
    if (isBundleMetaEntry(entry)) {
      return normalizeSectionalBundleConfig(entry.bundle);
    }
  }
  return null;
}

/** Write (or clear when null) sectional bundle config into `model_3d_material_slots` while preserving 3D slots and member links. */
export function writeSectionalBundleToListingMeta(
  slots: unknown,
  config: SectionalBundleConfig | null,
): unknown[] {
  const base = Array.isArray(slots)
    ? slots.filter((entry) => !isBundleMetaEntry(entry))
    : [];
  const normalized = normalizeSectionalBundleConfig(config);
  if (!normalized) return base;
  return [
    ...base,
    {
      __kind: SECTIONAL_BUNDLE_META_KIND,
      bundle: normalized,
    } satisfies StoredBundleMetaEntry,
  ];
}

/** Read parent set membership markers stored on a component listing's `model_3d_material_slots`. */
export function readSectionalMemberLinksFromListingMeta(
  slots: unknown,
): SectionalMemberLink[] {
  if (!Array.isArray(slots)) return [];
  const out: SectionalMemberLink[] = [];
  const seen = new Set<string>();
  for (const entry of slots) {
    if (!isMemberMetaEntry(entry)) continue;
    const parentSetSku = normSku(entry.parentSetSku);
    if (!parentSetSku || seen.has(parentSetSku)) continue;
    seen.add(parentSetSku);
    out.push({
      parentSetSku,
      standaloneMode:
        entry.standaloneMode === "set_only_hide_standalone"
          ? "set_only_hide_standalone"
          : "also_sold_individually",
    });
  }
  return out;
}

/** Add, update, or remove a parent set membership marker on a component listing. */
export function writeSectionalMemberLinkToListingMeta(
  slots: unknown,
  parentSetSku: string,
  standaloneMode: SectionalStandaloneMode | null,
): unknown[] {
  const targetParent = normSku(parentSetSku);
  const base = Array.isArray(slots)
    ? slots.filter(
        (entry) =>
          !(isMemberMetaEntry(entry) && normSku(entry.parentSetSku) === targetParent),
      )
    : [];
  if (!targetParent || !standaloneMode) return base;
  return [
    ...base,
    {
      __kind: SECTIONAL_MEMBER_META_KIND,
      parentSetSku: targetParent,
      standaloneMode,
    } satisfies StoredMemberMetaEntry,
  ];
}

/** Return only real 3D material slot entries (strips sectional metadata records). */
export function stripSectionalMetaFromMaterialSlots<T = unknown>(slots: unknown): T[] {
  if (!Array.isArray(slots)) return [];
  return slots.filter((entry) => !isSectionalMetaEntry(entry)) as T[];
}

/** Extract sectional metadata entries so 3D slot writers can preserve them untouched. */
export function extractPreservedSectionalMetaEntries(slots: unknown): unknown[] {
  if (!Array.isArray(slots)) return [];
  return slots.filter((entry) => isSectionalMetaEntry(entry));
}

/** Compact badge text for Catalog rows (e.g. `3-Piece Set`). */
export function formatSectionalSetBadge(
  config: SectionalBundleConfig | null | undefined,
): string | null {
  if (!config?.isMultiPieceSet || config.components.length < 2) return null;
  const totalPieces = config.components.reduce((sum, c) => sum + Math.max(1, c.qty), 0);
  if (/^\d+-Piece\b/i.test(config.setPieceCountLabel)) {
    const m = /^(\d+)-Piece/i.exec(config.setPieceCountLabel);
    if (m) return `${m[1]}-Piece Set`;
  }
  return `${totalPieces}-Piece Set`;
}

function roundMoney(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * Compute effective aluminum MSRP for a Multi-Piece Set.
 * - `sum_pieces`: sums component aluminum MSRPs × qty.
 * - `custom_set_price`: uses the set's own MSRP (falling back to sum when omitted).
 */
export function calculateSectionalSetPrice(
  config: SectionalBundleConfig,
  catalogBySku: ReadonlyMap<string, SectionalComponentCatalogInfo>,
  customSetMsrp?: number | null,
): {
  effectiveMsrp: number | null;
  summedPiecesMsrp: number | null;
  missingPriceSkus: string[];
  pricingMode: SectionalPricingMode;
} {
  let sum = 0;
  let pricedCount = 0;
  const missingPriceSkus: string[] = [];

  for (const comp of config.components) {
    const key = normSku(comp.sku);
    const info = catalogBySku.get(key);
    const unit = info?.aluminumMsrp;
    if (typeof unit === "number" && Number.isFinite(unit) && unit > 0) {
      sum += unit * Math.max(1, comp.qty);
      pricedCount += 1;
    } else {
      missingPriceSkus.push(key);
    }
  }

  const summedPiecesMsrp = pricedCount > 0 ? roundMoney(sum) : null;
  const cleanCustom =
    typeof customSetMsrp === "number" && Number.isFinite(customSetMsrp) && customSetMsrp > 0
      ? roundMoney(customSetMsrp)
      : null;

  if (config.pricingMode === "custom_set_price") {
    return {
      effectiveMsrp: cleanCustom ?? summedPiecesMsrp,
      summedPiecesMsrp,
      missingPriceSkus,
      pricingMode: "custom_set_price",
    };
  }

  return {
    effectiveMsrp: summedPiecesMsrp ?? cleanCustom,
    summedPiecesMsrp,
    missingPriceSkus,
    pricingMode: "sum_pieces",
  };
}

function fmtDim(n: number): string {
  return n % 1 === 0 ? String(n) : n.toFixed(1);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatComponentDims(info: SectionalComponentCatalogInfo | undefined): string | null {
  if (!info) return null;
  const parts: string[] = [];
  if (info.widthIn && info.depthIn && info.heightIn) {
    parts.push(`${fmtDim(info.widthIn)}" W × ${fmtDim(info.depthIn)}" D × ${fmtDim(info.heightIn)}" H`);
  } else if (info.widthIn && info.depthIn) {
    parts.push(`${fmtDim(info.widthIn)}" W × ${fmtDim(info.depthIn)}" D`);
  } else if (info.widthIn) {
    parts.push(`${fmtDim(info.widthIn)}" W`);
  }
  if (info.weightLb && info.weightLb > 0) {
    parts.push(`${fmtDim(info.weightLb)} lb`);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

/**
 * Summarize included pieces, combined weight, and formatted breakdown blocks
 * for Catalog / Hub vs Woo (`Product Details` & `Product Sizes`) and Woo Push.
 */
export function summarizeSectionalDimensions(
  config: SectionalBundleConfig,
  catalogBySku: ReadonlyMap<string, SectionalComponentCatalogInfo>,
): {
  pieceCount: number;
  totalWeightLb: number | null;
  pieceLines: string[];
  summaryText: string;
  includedPiecesPlainText: string;
  includedPiecesHtml: string;
} {
  let pieceCount = 0;
  let weightSum = 0;
  let hasWeight = false;
  const pieceLines: string[] = [];

  for (const comp of config.components) {
    const qty = Math.max(1, comp.qty);
    pieceCount += qty;
    const key = normSku(comp.sku);
    const info = catalogBySku.get(key);
    if (info?.weightLb && info.weightLb > 0) {
      weightSum += info.weightLb * qty;
      hasWeight = true;
    }
    const dims = formatComponentDims(info);
    const label = comp.pieceLabel || info?.title || key;
    const orient =
      comp.orientation === "LS"
        ? " (Left-Side)"
        : comp.orientation === "RS"
          ? " (Right-Side)"
          : "";
    const qtyPrefix = qty > 1 ? `${qty}× ` : "";
    const line = dims
      ? `${qtyPrefix}${label}${orient} — ${dims}`
      : `${qtyPrefix}${label}${orient} (${key})`;
    pieceLines.push(line);
  }

  const totalWeightLb = hasWeight ? Math.round(weightSum * 10) / 10 : null;
  const heading = "Included Pieces & Dimensions";
  const includedPiecesPlainText = [
    `${heading} (${config.setPieceCountLabel})`,
    ...pieceLines.map((l) => `• ${l}`),
    ...(totalWeightLb != null ? [`Combined estimated weight: ${fmtDim(totalWeightLb)} lb`] : []),
  ].join("\n");

  const includedPiecesHtml = [
    `<div class="ccpatio-included-pieces">`,
    `<h4>${escapeHtml(heading)}</h4>`,
    `<ul>`,
    ...pieceLines.map((l) => `<li>${escapeHtml(l)}</li>`),
    `</ul>`,
    `</div>`,
  ].join("");

  const summaryText = [
    config.setPieceCountLabel,
    ...pieceLines,
    ...(totalWeightLb != null ? [`Total ${fmtDim(totalWeightLb)} lb`] : []),
  ].join(" | ");

  return {
    pieceCount,
    totalWeightLb,
    pieceLines,
    summaryText,
    includedPiecesPlainText,
    includedPiecesHtml,
  };
}

/**
 * Append the itemized "Included Pieces & Dimensions" block to a product description
 * idempotently (does not duplicate if already present).
 */
export function appendIncludedPiecesToDescription(
  baseDescriptionHtml: string | null | undefined,
  config: SectionalBundleConfig,
  catalogBySku: ReadonlyMap<string, SectionalComponentCatalogInfo>,
): string {
  const base = (baseDescriptionHtml ?? "").trim();
  const { includedPiecesHtml } = summarizeSectionalDimensions(config, catalogBySku);
  if (base.includes("ccpatio-included-pieces") || base.includes("Included Pieces &amp; Dimensions") || base.includes("Included Pieces & Dimensions")) {
    return base;
  }
  return base ? `${base}\n${includedPiecesHtml}` : includedPiecesHtml;
}

/**
 * Determine whether a component SKU should be suppressed/drafted from standalone
 * WooCommerce catalog pushes because it belongs to an active set configured with
 * `set_only_hide_standalone`. Hub record and Katana BOM remain active.
 */
export function shouldSuppressStandaloneWooPush(
  sku: string,
  input: {
    listingMeta?: unknown;
    allBundles?: Iterable<{ setSku: string; config: SectionalBundleConfig }>;
  } = {},
): {
  suppressed: boolean;
  status: "draft" | "publish";
  parentSetSkus: string[];
  reason: string | null;
} {
  const target = normSku(sku);
  if (!target) {
    return { suppressed: false, status: "publish", parentSetSkus: [], reason: null };
  }

  const parentSets = new Set<string>();

  for (const link of readSectionalMemberLinksFromListingMeta(input.listingMeta)) {
    if (link.standaloneMode === "set_only_hide_standalone" && link.parentSetSku !== target) {
      parentSets.add(link.parentSetSku);
    }
  }

  if (input.allBundles) {
    for (const row of input.allBundles) {
      const setSku = normSku(row.setSku);
      if (!row.config?.isMultiPieceSet || setSku === target) continue;
      if (row.config.componentStandaloneMode !== "set_only_hide_standalone") continue;
      if (row.config.components.some((c) => normSku(c.sku) === target)) {
        parentSets.add(setSku);
      }
    }
  }

  if (parentSets.size > 0) {
    const parentSetSkus = [...parentSets];
    return {
      suppressed: true,
      status: "draft",
      parentSetSkus,
      reason: `Set-only component of ${parentSetSkus.join(", ")} — hidden from standalone website push while Hub & Katana BOM stay active.`,
    };
  }

  return { suppressed: false, status: "publish", parentSetSkus: [], reason: null };
}

/**
 * Expand WooCommerce checkout cart items for `/api/shipping/quote`:
 * any SKU configured as a Multi-Piece Set expands into its component SKUs (`sku × qty * item.quantity`)
 * so crate packing and FedEx LTL weight/volume math sum all pieces accurately.
 */
export function expandCartItemsForSectionalBundles<
  T extends { sku: string; quantity: number },
>(
  items: readonly T[],
  bundlesBySku: ReadonlyMap<string, SectionalBundleConfig>,
): {
  expandedItems: Array<{ sku: string; quantity: number; fromSetSku?: string }>;
  expandedSetSkus: string[];
} {
  const expandedItems: Array<{ sku: string; quantity: number; fromSetSku?: string }> = [];
  const expandedSetSkus = new Set<string>();

  for (const item of items) {
    const key = normSku(item.sku);
    const qty = Math.max(1, Math.round(Number(item.quantity) || 1));
    const bundle = bundlesBySku.get(key);
    if (bundle?.isMultiPieceSet && bundle.components.length >= 2) {
      expandedSetSkus.add(key);
      for (const comp of bundle.components) {
        const compSku = normSku(comp.sku);
        if (!compSku) continue;
        expandedItems.push({
          sku: compSku,
          quantity: qty * Math.max(1, Math.round(Number(comp.qty) || 1)),
          fromSetSku: key,
        });
      }
    } else {
      expandedItems.push({ sku: key, quantity: qty });
    }
  }

  return {
    expandedItems,
    expandedSetSkus: [...expandedSetSkus],
  };
}

export type ManufacturingExplodedLine = {
  hubSku: string;
  katanaSku: string;
  qty: number;
  pieceLabel: string;
  fromSetSku: string;
};

/**
 * Pure order-intake / Katana manufacturing resolver.
 * Expands a Multi-Piece Set SKU into its underlying component Katana SKUs
 * while keeping customer-facing order totals untouched.
 */
export function expandSetComponentsForManufacturing(
  sku: string,
  qty: number,
  lookup?:
    | ReadonlyMap<string, SectionalBundleConfig>
    | ((sku: string) => SectionalBundleConfig | null | undefined),
  katanaSkuResolver?: (componentSku: string) => string | null | undefined,
): {
  isMultiPieceSet: boolean;
  setSku: string;
  requestedQty: number;
  manufacturingLines: ManufacturingExplodedLine[];
} {
  const setSku = normSku(sku);
  const requestedQty = Math.max(1, Math.round(Number(qty) || 1));
  const config =
    typeof lookup === "function"
      ? lookup(setSku) ?? null
      : lookup instanceof Map || (lookup && typeof lookup.get === "function")
        ? lookup.get(setSku) ?? null
        : null;

  if (!config?.isMultiPieceSet || config.components.length < 2) {
    const resolvedKatana = normSku(katanaSkuResolver?.(setSku) ?? setSku) || setSku;
    return {
      isMultiPieceSet: false,
      setSku,
      requestedQty,
      manufacturingLines: [
        {
          hubSku: setSku,
          katanaSku: resolvedKatana,
          qty: requestedQty,
          pieceLabel: setSku,
          fromSetSku: setSku,
        },
      ],
    };
  }

  const manufacturingLines: ManufacturingExplodedLine[] = config.components.map(
    (comp: SectionalBundleComponent) => {
    const hubSku = normSku(comp.sku);
    const katanaSku = normSku(katanaSkuResolver?.(hubSku) ?? hubSku) || hubSku;
    return {
      hubSku,
      katanaSku,
      qty: requestedQty * Math.max(1, Math.round(Number(comp.qty) || 1)),
      pieceLabel: comp.pieceLabel || hubSku,
      fromSetSku: setSku,
    };
  });

  return {
    isMultiPieceSet: true,
    setSku,
    requestedQty,
    manufacturingLines,
  };
}

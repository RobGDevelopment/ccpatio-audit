/**
 * Single canonical product / finish SSOT readers for GHL Tabs 1–4, showroom,
 * factory-bom, shipping quote, and PrimeView handoff.
 *
 * Operator-saved storefront_display_title / display_name are returned VERBATIM —
 * never re-TitleCased. Derived clean family titles are used only when no
 * operator title is locked.
 */
import { eq, and, inArray, isNull, sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import {
  catalog_ship_profiles,
  ecommerce_finish_assets,
  ecommerce_listings,
  finished_goods_catalog,
  logistics_profiles,
  mia_resolution_items,
  sku_mappings,
} from "@/server/db/schema";
import {
  deriveCleanFamilyTitle,
  formatDimPill,
  isLikelyOperatorCustomTitle,
  parseConfigFromRawTitle,
  scrubRecordingNotes,
} from "@/server/ecommerce/title-clean";
import {
  allowsTableTopSlot,
  archetypeRequiredBuildComplete,
  inferGeometryShape,
  inferProductArchetype,
  parseFgcTextDim,
  type ProductArchetype,
  type GeometryShape,
} from "@/server/ecommerce/build-dims";
import { miaApprovedState } from "@/server/ecommerce/mia-resolution";

type ListingRow = typeof ecommerce_listings.$inferSelect;
type FgcRow = typeof finished_goods_catalog.$inferSelect;
type ShipRow = typeof catalog_ship_profiles.$inferSelect;
type LogisticsRow = typeof logistics_profiles.$inferSelect;
type FinishRow = typeof ecommerce_finish_assets.$inferSelect;

function num(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function mergeLocked(existing: string[] | null | undefined, keys: string[]): string[] {
  return Array.from(new Set([...(existing ?? []), ...keys]));
}

export type ProductSSOT = {
  globalSku: string;
  wooSku: string | null;
  listingId: string | null;
  /** Workbook / factory raw name (never TitleCased into uniqueness key). */
  productNameRaw: string;
  /** Verbatim operator title OR derived clean family title. */
  storefrontDisplayTitle: string;
  titleIsOperatorLocked: boolean;
  configPill: string | null;
  sizeLabel: string | null;
  facingLabel: string | null;
  heightTierLabel: string | null;
  diameterLabel: string | null;
  description: string | null;
  aluminumMsrp: number | null;
  collectionLabel: string | null;
  drawingSection: string | null;
  productArchetype: ProductArchetype;
  geometryShape: GeometryShape;
  build: {
    overallWidthIn: number | null;
    overallDepthIn: number | null;
    overallHeightIn: number | null;
    netWeightLbs: number | null;
    diameterIn: number | null;
    radiusIn: number | null;
    seatHeightIn: number | null;
    backHeightIn: number | null;
    armHeightIn: number | null;
    tableHeightIn: number | null;
    heightTier: string | null;
  };
  freight: {
    weightLb: number | null;
    lengthIn: number | null;
    widthIn: number | null;
    heightIn: number | null;
    autoDerived: boolean;
  };
  buildDimsComplete: boolean;
  freightComplete: boolean;
  highResMediaCount: number;
  overwriteLegacyMedia: boolean;
  operatorLockedFields: string[];
  allowsTableTop: boolean;
  miaApproved: boolean;
  miaApprovalState: "slate" | "amber" | "green";
  openMiaConflicts: number;
};

export type FinishSSOT = {
  sku: string;
  displayName: string;
  displayNameIsOperatorLocked: boolean;
  finishCategory: "fabric" | "powder" | "dekton" | "tenjam" | "ironwood" | "accent";
  texture2kUrl: string | null;
  swatchThumbUrl: string | null;
  textureSha256: string | null;
  cacheBustQuery: string;
  sourceType: "studio_photo" | "synthetic_fallback" | null;
  qualityStatus: "placeholder_lowres" | "photoshoot_verified";
  vendorSku: string | null;
  operatorLockedFields: string[];
  isPhotoshootOverwrite: boolean;
};

/** Pure finish SSOT mapper (no I/O) — used by single + bulk pull-feed paths. */
export function buildFinishSSOTFromRow(row: FinishRow): FinishSSOT {
  const locked = (row.operator_locked_fields as string[] | null) ?? [];
  const sha = row.texture_sha256?.slice(0, 8) ?? "";
  const isPhotoshoot =
    row.quality_status === "photoshoot_verified" &&
    row.source_type === "studio_photo" &&
    !!row.texture_2k_url;

  return {
    sku: row.sku,
    displayName: row.display_name,
    displayNameIsOperatorLocked: locked.includes("display_name"),
    finishCategory: row.finish_category,
    texture2kUrl: row.texture_2k_url,
    swatchThumbUrl: row.swatch_thumb_url,
    textureSha256: row.texture_sha256,
    cacheBustQuery: sha ? `?v=${sha}` : "",
    sourceType: row.source_type ?? null,
    qualityStatus: row.quality_status,
    vendorSku: row.vendor_sku ?? null,
    operatorLockedFields: locked,
    isPhotoshootOverwrite: isPhotoshoot,
  };
}

/** Pure product SSOT mapper (no I/O) — used by single + bulk pull-feed paths. */
export function buildProductSSOTFromSources(input: {
  globalSku: string;
  listing: ListingRow | null | undefined;
  fgc: FgcRow | null | undefined;
  ship: ShipRow | null | undefined;
  logistics: LogisticsRow | null | undefined;
  mappingAttrs?: Record<string, unknown> | null;
  openConflicts?: number;
}): ProductSSOT {
  const wooMatch = input.listing ?? null;
  const fgc = input.fgc ?? null;
  const ship = input.ship ?? null;
  const logistics = input.logistics ?? null;
  const globalSku = input.globalSku.trim().toUpperCase();
  const attrs = input.mappingAttrs ?? {};
  const miaApproved = attrs.mia_phase1_approved === true;
  const openConflicts = Number(input.openConflicts ?? 0) || 0;

  const rawName = scrubRecordingNotes(
    wooMatch?.product_name ?? fgc?.seo_title ?? globalSku,
  );
  const locked = (wooMatch?.operator_locked_fields as string[] | null) ?? [];
  const storedTitle = scrubRecordingNotes(wooMatch?.storefront_display_title);
  const titleLocked =
    locked.includes("storefront_display_title") ||
    (storedTitle.length > 0 && isLikelyOperatorCustomTitle(storedTitle));

  const parsed = parseConfigFromRawTitle(rawName);
  const storefrontDisplayTitle =
    storedTitle.length > 0
      ? storedTitle
      : titleLocked
        ? rawName
        : deriveCleanFamilyTitle(rawName) || parsed.familyTitle || rawName;

  const overallWidthIn =
    num(fgc?.overall_width_in) ?? parseFgcTextDim(fgc?.length ?? null);
  const overallDepthIn =
    num(fgc?.overall_depth_in) ?? parseFgcTextDim(fgc?.depth ?? null);
  const overallHeightIn =
    num(fgc?.overall_height_in) ?? parseFgcTextDim(fgc?.height ?? null);
  const netWeightLbs =
    num(fgc?.net_weight_lbs) ?? parseFgcTextDim(fgc?.weight ?? null);
  const diameterIn = num(fgc?.diameter_in);
  const radiusIn = num(fgc?.radius_in);
  const seatHeightIn =
    num(fgc?.seat_height_in) ?? parseFgcTextDim(fgc?.sit_height ?? null);
  const armHeightIn =
    num(fgc?.arm_height_in) ?? parseFgcTextDim(fgc?.arm_height ?? null);
  const backHeightIn = num(fgc?.back_height_in);
  const tableHeightIn = num(fgc?.table_height_in);

  const freight = {
    weightLb:
      num(ship?.weight_lb) ??
      num(logistics?.weight_lb) ??
      netWeightLbs,
    lengthIn:
      num(ship?.length_in) ??
      num(logistics?.length_in) ??
      overallWidthIn ??
      diameterIn,
    widthIn:
      num(ship?.width_in) ??
      num(logistics?.width_in) ??
      overallDepthIn ??
      diameterIn,
    heightIn:
      num(ship?.height_in) ??
      num(logistics?.height_in) ??
      overallHeightIn,
    autoDerived: ship?.freight_auto_derived === true,
  };

  const archetype =
    (wooMatch?.product_archetype as ProductArchetype | null) ??
    inferProductArchetype({
      productName: storefrontDisplayTitle || rawName,
      globalSku,
      collectionLabel: wooMatch?.collection_label,
    });
  const geometryShape =
    (wooMatch?.geometry_shape as GeometryShape | null) ??
    inferGeometryShape({
      productName: storefrontDisplayTitle || rawName,
      globalSku,
      diameterIn,
      widthIn: overallWidthIn,
      depthIn: overallDepthIn,
    });

  const gallery = (wooMatch?.gallery_image_urls as string[] | null) ?? [];
  const highResMediaCount =
    gallery.length +
    (wooMatch?.model_3d_glb_url ? 1 : 0) +
    (wooMatch?.product_video_url ? 1 : 0) +
    (fgc?.image_url ? 1 : 0);

  const buildDimsComplete = archetypeRequiredBuildComplete(archetype, {
    overallWidthIn,
    overallDepthIn,
    overallHeightIn,
    diameterIn,
    netWeightLbs,
    seatHeightIn,
    tableHeightIn,
  });
  const freightComplete = [freight.weightLb, freight.lengthIn, freight.widthIn, freight.heightIn].every(
    (v) => v != null && v > 0,
  );

  const missing: string[] = [];
  if (!storefrontDisplayTitle || !(num(wooMatch?.aluminum_msrp) ?? 0)) missing.push("copy_price");
  if (!buildDimsComplete) missing.push("build_dims");
  if (!freightComplete) missing.push("freight_crate");
  if (highResMediaCount < 1) missing.push("high_res_media");

  const configPill =
    formatDimPill({
      w: overallWidthIn ?? undefined,
      d: overallDepthIn ?? undefined,
      h: overallHeightIn ?? undefined,
      diameter: diameterIn ?? undefined,
      radius: radiusIn ?? undefined,
      facing: parsed.facingLabel ?? undefined,
    }) ||
    parsed.sizeLabel ||
    parsed.diameterLabel ||
    null;

  return {
    globalSku,
    wooSku: wooMatch?.woo_sku ?? null,
    listingId: wooMatch?.id ?? null,
    productNameRaw: rawName,
    storefrontDisplayTitle,
    titleIsOperatorLocked: titleLocked || locked.includes("storefront_display_title"),
    configPill,
    sizeLabel: parsed.sizeLabel,
    facingLabel: parsed.facingLabel,
    heightTierLabel: parsed.heightTierLabel,
    diameterLabel: parsed.diameterLabel,
    description: scrubRecordingNotes(
      wooMatch?.marketing_description ?? fgc?.description ?? null,
    ) || null,
    aluminumMsrp: num(wooMatch?.aluminum_msrp),
    collectionLabel: wooMatch?.collection_label ?? null,
    drawingSection: wooMatch?.drawing_section ?? null,
    productArchetype: archetype,
    geometryShape,
    build: {
      overallWidthIn,
      overallDepthIn,
      overallHeightIn,
      netWeightLbs,
      diameterIn,
      radiusIn,
      seatHeightIn,
      backHeightIn,
      armHeightIn,
      tableHeightIn,
      heightTier: fgc?.height_tier ?? parsed.heightTierLabel,
    },
    freight,
    buildDimsComplete,
    freightComplete,
    highResMediaCount,
    overwriteLegacyMedia: highResMediaCount >= 1,
    operatorLockedFields: locked,
    allowsTableTop: allowsTableTopSlot(archetype),
    miaApproved,
    miaApprovalState: miaApprovedState({
      miaApproved,
      missingStorefront: missing,
      openConflicts,
    }),
    openMiaConflicts: openConflicts,
  };
}

/** Resolve one product SKU to the unified storefront SSOT. */
export async function resolveProductSSOT(
  sku: string,
): Promise<ProductSSOT | null> {
  const db = getDb();
  const key = sku.trim().toUpperCase();
  if (!key) return null;

  const [listing] = await db
    .select()
    .from(ecommerce_listings)
    .where(
      and(
        eq(ecommerce_listings.global_sku, key),
        isNull(ecommerce_listings.archived_at),
      ),
    )
    .limit(1);

  const wooMatch =
    listing ??
    (
      await db
        .select()
        .from(ecommerce_listings)
        .where(
          and(
            eq(ecommerce_listings.woo_sku, key),
            isNull(ecommerce_listings.archived_at),
          ),
        )
        .limit(1)
    )[0];

  const globalSku = (wooMatch?.global_sku ?? key).toUpperCase();

  const [[fgc], [ship], [logistics], [mapping], openConflicts] = await Promise.all([
    db
      .select()
      .from(finished_goods_catalog)
      .where(eq(finished_goods_catalog.global_sku, globalSku))
      .limit(1),
    db
      .select()
      .from(catalog_ship_profiles)
      .where(eq(catalog_ship_profiles.global_sku, globalSku))
      .limit(1),
    db
      .select()
      .from(logistics_profiles)
      .where(eq(logistics_profiles.variant_sku, globalSku))
      .limit(1),
    db
      .select({ attributes: sku_mappings.attributes })
      .from(sku_mappings)
      .where(eq(sku_mappings.global_sku, globalSku))
      .limit(1),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(mia_resolution_items)
      .where(
        and(
          eq(mia_resolution_items.status, "open"),
          sql`(${mia_resolution_items.sku_a} = ${globalSku} OR ${mia_resolution_items.sku_b} = ${globalSku})`,
        ),
      )
      .then((r) => Number(r[0]?.n ?? 0))
      .catch(() => 0),
  ]);

  return buildProductSSOTFromSources({
    globalSku,
    listing: wooMatch ?? null,
    fgc: fgc ?? null,
    ship: ship ?? null,
    logistics: logistics ?? null,
    mappingAttrs: (mapping?.attributes as Record<string, unknown>) ?? {},
    openConflicts,
  });
}

/** Resolve one finish SKU to unified finish SSOT (verbatim display_name when locked). */
export async function resolveFinishSSOT(
  finishSku: string,
): Promise<FinishSSOT | null> {
  const db = getDb();
  const key = finishSku.trim().toUpperCase();
  if (!key) return null;

  const [row] = await db
    .select()
    .from(ecommerce_finish_assets)
    .where(eq(ecommerce_finish_assets.sku, key))
    .limit(1);
  if (!row) return null;
  return buildFinishSSOTFromRow(row);
}

/**
 * Bulk-load every table needed to materialize ProductSSOT / FinishSSOT for the
 * pull-feed. All DB reads run in one Promise.all; callers index via Maps.
 */
export async function loadCatalogSsotBulkMaps(): Promise<{
  finishBySku: Map<string, FinishSSOT>;
  fgcBySku: Map<string, FgcRow>;
  shipBySku: Map<string, ShipRow>;
  logisticsBySku: Map<string, LogisticsRow>;
  mappingAttrsBySku: Map<string, Record<string, unknown>>;
  openConflictsBySku: Map<string, number>;
}> {
  const db = getDb();
  const [finishRows, fgcRows, shipRows, logisticsRows, mappingRows, openConflictRows] =
    await Promise.all([
      db.select().from(ecommerce_finish_assets),
      db.select().from(finished_goods_catalog),
      db.select().from(catalog_ship_profiles),
      db.select().from(logistics_profiles),
      db
        .select({
          globalSku: sku_mappings.global_sku,
          attributes: sku_mappings.attributes,
        })
        .from(sku_mappings),
      Promise.resolve(
        db
          .select({
            skuA: mia_resolution_items.sku_a,
            skuB: mia_resolution_items.sku_b,
          })
          .from(mia_resolution_items)
          .where(eq(mia_resolution_items.status, "open")),
      ).catch(
        () => [] as Array<{ skuA: string | null; skuB: string | null }>,
      ),
    ]);

  const finishBySku = new Map<string, FinishSSOT>();
  for (const row of finishRows) {
    finishBySku.set(row.sku.trim().toUpperCase(), buildFinishSSOTFromRow(row));
  }

  const fgcBySku = new Map<string, FgcRow>();
  for (const row of fgcRows) {
    fgcBySku.set(row.global_sku.trim().toUpperCase(), row);
  }

  const shipBySku = new Map<string, ShipRow>();
  for (const row of shipRows) {
    shipBySku.set(row.global_sku.trim().toUpperCase(), row);
  }

  const logisticsBySku = new Map<string, LogisticsRow>();
  for (const row of logisticsRows) {
    logisticsBySku.set(row.variant_sku.trim().toUpperCase(), row);
  }

  const mappingAttrsBySku = new Map<string, Record<string, unknown>>();
  for (const row of mappingRows) {
    mappingAttrsBySku.set(
      row.globalSku.trim().toUpperCase(),
      (row.attributes as Record<string, unknown>) ?? {},
    );
  }

  const openConflictsBySku = new Map<string, number>();
  for (const row of openConflictRows) {
    for (const raw of [row.skuA, row.skuB]) {
      const sku = typeof raw === "string" ? raw.trim().toUpperCase() : "";
      if (!sku) continue;
      openConflictsBySku.set(sku, (openConflictsBySku.get(sku) ?? 0) + 1);
    }
  }

  return {
    finishBySku,
    fgcBySku,
    shipBySku,
    logisticsBySku,
    mappingAttrsBySku,
    openConflictsBySku,
  };
}

/**
 * Cold-path index maps for paginated woo-pull-feed: finishes + Mia mapping attrs
 * + open conflicts — no full-table FGC / ship / logistics scan.
 */
export async function loadCatalogSsotIndexMaps(): Promise<{
  finishBySku: Map<string, FinishSSOT>;
  mappingAttrsBySku: Map<string, Record<string, unknown>>;
  openConflictsBySku: Map<string, number>;
}> {
  const db = getDb();
  const [finishRows, mappingRows, openConflictRows] = await Promise.all([
    db.select().from(ecommerce_finish_assets),
    db
      .select({
        globalSku: sku_mappings.global_sku,
        attributes: sku_mappings.attributes,
      })
      .from(sku_mappings),
    Promise.resolve(
      db
        .select({
          skuA: mia_resolution_items.sku_a,
          skuB: mia_resolution_items.sku_b,
        })
        .from(mia_resolution_items)
        .where(eq(mia_resolution_items.status, "open")),
    ).catch(() => [] as Array<{ skuA: string | null; skuB: string | null }>),
  ]);

  const finishBySku = new Map<string, FinishSSOT>();
  for (const row of finishRows) {
    finishBySku.set(row.sku.trim().toUpperCase(), buildFinishSSOTFromRow(row));
  }

  const mappingAttrsBySku = new Map<string, Record<string, unknown>>();
  for (const row of mappingRows) {
    mappingAttrsBySku.set(
      row.globalSku.trim().toUpperCase(),
      (row.attributes as Record<string, unknown>) ?? {},
    );
  }

  const openConflictsBySku = new Map<string, number>();
  for (const row of openConflictRows) {
    for (const raw of [row.skuA, row.skuB]) {
      const sku = typeof raw === "string" ? raw.trim().toUpperCase() : "";
      if (!sku) continue;
      openConflictsBySku.set(sku, (openConflictsBySku.get(sku) ?? 0) + 1);
    }
  }

  return { finishBySku, mappingAttrsBySku, openConflictsBySku };
}

/**
 * Page-scoped FGC / ship / logistics rows for the current pull-feed family batch.
 * Avoids full-table scans on cold paginated requests (limit=6/8/12).
 */
export async function loadCatalogSsotPageMaps(skus: string[]): Promise<{
  fgcBySku: Map<string, FgcRow>;
  shipBySku: Map<string, ShipRow>;
  logisticsBySku: Map<string, LogisticsRow>;
}> {
  const unique = [
    ...new Set(
      skus
        .map((s) => s.trim().toUpperCase())
        .filter((s) => s.length > 0),
    ),
  ];
  const fgcBySku = new Map<string, FgcRow>();
  const shipBySku = new Map<string, ShipRow>();
  const logisticsBySku = new Map<string, LogisticsRow>();
  if (unique.length === 0) {
    return { fgcBySku, shipBySku, logisticsBySku };
  }

  const db = getDb();
  const [fgcRows, shipRows, logisticsRows] = await Promise.all([
    db
      .select()
      .from(finished_goods_catalog)
      .where(inArray(finished_goods_catalog.global_sku, unique)),
    db
      .select()
      .from(catalog_ship_profiles)
      .where(inArray(catalog_ship_profiles.global_sku, unique)),
    db
      .select()
      .from(logistics_profiles)
      .where(inArray(logistics_profiles.variant_sku, unique)),
  ]);

  for (const row of fgcRows) {
    fgcBySku.set(row.global_sku.trim().toUpperCase(), row);
  }
  for (const row of shipRows) {
    shipBySku.set(row.global_sku.trim().toUpperCase(), row);
  }
  for (const row of logisticsRows) {
    logisticsBySku.set(row.variant_sku.trim().toUpperCase(), row);
  }

  return { fgcBySku, shipBySku, logisticsBySku };
}

export { mergeLocked };

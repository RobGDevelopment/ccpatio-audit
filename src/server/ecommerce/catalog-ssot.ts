/**
 * Single canonical product / finish SSOT readers for GHL Tabs 1–4, showroom,
 * factory-bom, shipping quote, and PrimeView handoff.
 *
 * Operator-saved storefront_display_title / display_name are returned VERBATIM —
 * never re-TitleCased. Derived clean family titles are used only when no
 * operator title is locked.
 */
import { eq, and, isNull, sql } from "drizzle-orm";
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
  finishCategory: "fabric" | "powder" | "dekton";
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

  const [fgc] = await db
    .select()
    .from(finished_goods_catalog)
    .where(eq(finished_goods_catalog.global_sku, globalSku))
    .limit(1);

  const [ship] = await db
    .select()
    .from(catalog_ship_profiles)
    .where(eq(catalog_ship_profiles.global_sku, globalSku))
    .limit(1);

  const [logistics] = await db
    .select()
    .from(logistics_profiles)
    .where(eq(logistics_profiles.variant_sku, globalSku))
    .limit(1);

  const [mapping] = await db
    .select({ attributes: sku_mappings.attributes })
    .from(sku_mappings)
    .where(eq(sku_mappings.global_sku, globalSku))
    .limit(1);

  const attrs = (mapping?.attributes as Record<string, unknown>) ?? {};
  const miaApproved = attrs.mia_phase1_approved === true;

  const openConflicts = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(mia_resolution_items)
    .where(
      and(
        eq(mia_resolution_items.status, "open"),
        sql`(${mia_resolution_items.sku_a} = ${globalSku} OR ${mia_resolution_items.sku_b} = ${globalSku})`,
      ),
    )
    .then((r) => Number(r[0]?.n ?? 0))
    .catch(() => 0);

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

export { mergeLocked };

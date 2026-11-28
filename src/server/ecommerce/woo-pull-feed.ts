/**
 * SSOT bundle for GET /api/ecommerce/woo-pull-feed and the WP 1-click importer.
 * Built strictly from resolveFinishSSOT / resolveProductSSOT (+ family grouping).
 */

import { isNull } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { ecommerce_listings } from "@/server/db/schema";
import {
  resolveFinishSSOT,
  resolveProductSSOT,
  type FinishSSOT,
  type ProductSSOT,
} from "@/server/ecommerce/catalog-ssot";
import {
  ECOMMERCE_32_FINISHES,
  ECOMMERCE_32_FINISH_COUNT,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  buildWebsiteFamilyCards,
  type WebsiteFamilyCard,
} from "@/server/ecommerce/website-families";
import { deriveCleanFamilyTitle, parseConfigFromRawTitle } from "@/server/ecommerce/title-clean";

export type WooPullFeedBundle = {
  generatedAt: string;
  overwrite_legacy_media: boolean;
  finishes32: Array<
    FinishSSOT & {
      family: string;
      patternRepeatWIn: number | null;
      patternRepeatHIn: number | null;
      textureScaleIn: number | null;
      hex: string | null;
      wooMetaKey: string;
      apf_group: string;
      sku_aliases: string[];
      display_name: string;
      vendor_sku: string | null;
    }
  >;
  storefrontAddOns: Array<{ title: string; description: string }>;
  productFamilies: WebsiteFamilyCard[];
  standaloneSimpleProducts: ProductSSOT[];
  flatSkus: Array<{
    globalSku: string;
    wooSku: string | null;
    storefrontDisplayTitle: string;
    configPill: string | null;
    sizeLabel: string | null;
    facingLabel: string | null;
    aluminumMsrp: number | null;
    katanaVariantId: string | null;
    build: ProductSSOT["build"];
    freight: ProductSSOT["freight"];
    additionalInformation: Record<string, string | number | null>;
    highResImageUrls: string[];
    overwrite_legacy_media: boolean;
    _ccpatio_product_video_url: string | null;
    _ccpatio_glb_url: string | null;
    _ccpatio_katana_variant_id: string | null;
  }>;
};

const ADDONS = [
  { title: "Cushion Core/Fill", description: "Foam density, quick-dry fill, Dacron wrap options." },
  { title: "Accent Pillows", description: "Lumbar & throw pillow pairings per finish family." },
  { title: "Protective Covers", description: "All-weather covers matched to product dimensions." },
  { title: "Dekton Tabletop Rules", description: "Slab size constraints and edge-profile selections." },
  { title: "Umbrella Bases", description: "Weight & bolt-down base pairings per umbrella SKU." },
] as const;

function additionalInfo(p: ProductSSOT): Record<string, string | number | null> {
  const b = p.build;
  const overall =
    b.overallWidthIn != null && b.overallDepthIn != null && b.overallHeightIn != null
      ? `${b.overallWidthIn}" × ${b.overallDepthIn}" × ${b.overallHeightIn}"`
      : null;
  const diam =
    b.diameterIn != null
      ? `Ø ${b.diameterIn}"${b.radiusIn != null ? ` / R ${b.radiusIn}"` : ""}`
      : null;
  return {
    "Overall Dimensions": overall,
    "Diameter / Radius": diam,
    "Seat Height": b.seatHeightIn,
    "Back Height": b.backHeightIn,
    "Arm Height": b.armHeightIn,
    "Table Height": b.tableHeightIn,
    "Apron Clearance": null,
  };
}

/** Build the complete pull-feed SSOT bundle (DB-backed). */
export async function buildWooPullFeedBundle(): Promise<WooPullFeedBundle> {
  const finishes32: WooPullFeedBundle["finishes32"] = [];
  for (const def of ECOMMERCE_32_FINISHES) {
    const ssot = await resolveFinishSSOT(def.sku);
    finishes32.push({
      sku: def.sku,
      displayName: ssot?.displayName ?? def.displayName,
      displayNameIsOperatorLocked: ssot?.displayNameIsOperatorLocked ?? false,
      finishCategory: def.category,
      texture2kUrl: ssot?.texture2kUrl ?? null,
      swatchThumbUrl: ssot?.swatchThumbUrl ?? null,
      textureSha256: ssot?.textureSha256 ?? null,
      cacheBustQuery: ssot?.cacheBustQuery ?? "",
      sourceType: ssot?.sourceType ?? null,
      qualityStatus: ssot?.qualityStatus ?? "placeholder_lowres",
      vendorSku: ssot?.vendorSku ?? null,
      operatorLockedFields: ssot?.operatorLockedFields ?? [],
      isPhotoshootOverwrite: ssot?.isPhotoshootOverwrite ?? false,
      family: def.family,
      patternRepeatWIn: def.patternRepeatIn?.w ?? null,
      patternRepeatHIn: def.patternRepeatIn?.h ?? null,
      textureScaleIn: def.patternRepeatIn?.w ?? null,
      hex: def.hex,
      wooMetaKey: def.wooMetaKey,
      // WP APF finish-map fields (ccpatio_hub_finish_map).
      apf_group: def.category,
      sku_aliases: [...def.aliases],
      display_name: ssot?.displayName ?? def.displayName,
      vendor_sku: ssot?.vendorSku ?? null,
    });
  }

  const db = getDb();
  const listings = await db
    .select({
      id: ecommerce_listings.id,
      globalSku: ecommerce_listings.global_sku,
      wooSku: ecommerce_listings.woo_sku,
      productName: ecommerce_listings.product_name,
      storefrontDisplayTitle: ecommerce_listings.storefront_display_title,
      aluminumMsrp: ecommerce_listings.aluminum_msrp,
      collectionLabel: ecommerce_listings.collection_label,
      model3dGlbUrl: ecommerce_listings.model_3d_glb_url,
      productVideoUrl: ecommerce_listings.product_video_url,
      galleryImageUrls: ecommerce_listings.gallery_image_urls,
    })
    .from(ecommerce_listings)
    .where(isNull(ecommerce_listings.archived_at));

  const products: ProductSSOT[] = [];
  for (const row of listings) {
    const ssot = await resolveProductSSOT(row.wooSku || row.globalSku);
    if (ssot) products.push(ssot);
  }

  const familySource = products.map((p) => ({
    id: p.listingId,
    globalSku: p.globalSku,
    wooSku: p.wooSku,
    productName: p.productNameRaw,
    storefrontDisplayTitle: p.storefrontDisplayTitle,
    aluminumMsrpValue: p.aluminumMsrp,
    overallWidthIn: p.build.overallWidthIn,
    overallDepthIn: p.build.overallDepthIn,
    overallHeightIn: p.build.overallHeightIn,
    hubWeight: p.freight.weightLb,
    hubLength: p.freight.lengthIn,
    hubDepth: p.freight.widthIn,
    hubHeight: p.freight.heightIn,
    imageUrl: null as string | null,
    model3dGlbUrl: null as string | null,
    miaApproved: p.miaApproved,
    attributes: {
      config_pill: p.configPill,
      size_label: p.sizeLabel,
    },
  }));

  const productFamilies = buildWebsiteFamilyCards(familySource);
  const standaloneSimpleProducts = products.filter((p) => {
    const card = productFamilies.find((f) =>
      f.children.some((c) => c.globalSku === p.globalSku),
    );
    return !card || card.productKind === "simple";
  });

  const anyHighResFinish = finishes32.some(
    (f) => f.qualityStatus === "photoshoot_verified" || f.isPhotoshootOverwrite,
  );
  const anyHighResProduct = products.some((p) => p.overwriteLegacyMedia || p.highResMediaCount > 0);
  const overwrite = anyHighResFinish || anyHighResProduct;

  const flatSkus: WooPullFeedBundle["flatSkus"] = products.map((p) => {
    const listing = listings.find(
      (l) => l.globalSku === p.globalSku || l.wooSku === p.wooSku,
    );
    const gallery = Array.isArray(listing?.galleryImageUrls)
      ? listing!.galleryImageUrls
      : [];
    return {
      globalSku: p.globalSku,
      wooSku: p.wooSku,
      storefrontDisplayTitle: p.storefrontDisplayTitle,
      configPill: p.configPill,
      sizeLabel: p.sizeLabel,
      facingLabel: p.facingLabel,
      aluminumMsrp: p.aluminumMsrp,
      katanaVariantId: null,
      build: p.build,
      freight: p.freight,
      additionalInformation: additionalInfo(p),
      highResImageUrls: gallery,
      overwrite_legacy_media: overwrite || p.overwriteLegacyMedia,
      // Omit empty 3D/video URLs so WP Pull & Sync never overwrites PrimeView-wired meta with "".
      _ccpatio_product_video_url: listing?.productVideoUrl?.trim()
        ? listing.productVideoUrl.trim()
        : null,
      _ccpatio_glb_url: listing?.model3dGlbUrl?.trim()
        ? listing.model3dGlbUrl.trim()
        : null,
      _ccpatio_katana_variant_id: null,
    };
  });

  return {
    generatedAt: new Date().toISOString(),
    overwrite_legacy_media: overwrite,
    finishes32,
    storefrontAddOns: ADDONS.map((a) => ({
      title: a.title,
      description: a.description,
    })),
    productFamilies,
    standaloneSimpleProducts,
    flatSkus,
  };
}

/** Pure parity fingerprint for 7-surface tests (no I/O). */
export function ssotParityFingerprint(input: {
  title: string;
  sku: string;
  katanaVariantId?: string | null;
  msrp?: number | null;
  buildW?: number | null;
  buildD?: number | null;
  buildH?: number | null;
  crateW?: number | null;
  crateD?: number | null;
  crateH?: number | null;
  crateWeight?: number | null;
  imageUrl?: string | null;
}): string {
  const title =
    input.title.trim() ||
    deriveCleanFamilyTitle(input.title) ||
    parseConfigFromRawTitle(input.title).familyTitle;
  return [
    title,
    input.sku.trim().toUpperCase(),
    input.katanaVariantId ?? "",
    input.msrp ?? "",
    input.buildW ?? "",
    input.buildD ?? "",
    input.buildH ?? "",
    input.crateW ?? "",
    input.crateD ?? "",
    input.crateH ?? "",
    input.crateWeight ?? "",
    input.imageUrl ?? "",
  ].join("|");
}

export { ECOMMERCE_32_FINISH_COUNT };

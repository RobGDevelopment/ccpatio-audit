/**
 * Deterministic FIN-* minting for the Dark Executive New Storefront Product modal.
 * Collision-checks finished_goods_catalog, ecommerce_listings, and sku_aliases.
 * Pure helpers live in storefront-product-mint-pure.ts (client-safe).
 */

import { and, eq, isNull, or, sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import {
  catalog_ship_profiles,
  ecommerce_listings,
  finished_goods_catalog,
  sku_aliases,
  sku_mappings,
} from "@/server/db/schema";
import {
  generateCollisionCheckedSku,
  type FacingMode,
} from "@/server/ecommerce/auto-sku-engine";
import {
  deriveFreightFromBuildDims,
  inferGeometryShape,
  mirrorBuildDimsToFgcText,
  syncDiameterRadius,
} from "@/server/ecommerce/build-dims";
import { SURFACE_PROFILE_OPTIONS, type SurfaceProfile } from "@/server/ecommerce/portal-readiness";
import { sanitizePortalActionError } from "@/server/ecommerce/portal-action-errors";
import {
  ARCHETYPE_TYPE_CODES,
  armStyleLabel,
  normalizeMintVariationKind,
  type MintStorefrontProductInput,
  type MintVariationInput,
  previewMintSkuPure,
} from "@/server/ecommerce/storefront-product-mint-pure";

export {
  ARCHETYPE_TYPE_CODES,
  STOREFRONT_COLLECTIONS,
  VARIATION_KIND_LABELS,
  appendVariation,
  armStyleLabel,
  createDraftVariation,
  isSingleOnlyDraft,
  normalizeMintVariationKind,
  previewMintSkuPure,
  removeVariation,
  resetVariationsToSingle,
  toMintVariations,
  type DraftVariation,
  type MintArmStyle,
  type MintVariationInput,
  type MintVariationKind,
  type MintStorefrontProductInput,
} from "@/server/ecommerce/storefront-product-mint-pure";

export type MintedSkuRow = {
  globalSku: string;
  wooSku: string;
  productName: string;
  storefrontDisplayTitle: string;
  aluminumMsrp: number | null;
  facing: FacingMode;
};

function cleanCollection(code: string): string {
  return code.trim().toUpperCase().replace(/[^A-Z0-9]/g, "") || "CUS";
}

async function skuExists(sku: string): Promise<boolean> {
  const db = getDb();
  const key = sku.trim().toUpperCase();
  const [fgc] = await db
    .select({ s: finished_goods_catalog.global_sku })
    .from(finished_goods_catalog)
    .where(eq(finished_goods_catalog.global_sku, key))
    .limit(1);
  if (fgc) return true;
  const [listing] = await db
    .select({ s: ecommerce_listings.global_sku })
    .from(ecommerce_listings)
    .where(
      and(
        isNull(ecommerce_listings.archived_at),
        or(
          eq(ecommerce_listings.global_sku, key),
          eq(ecommerce_listings.woo_sku, key),
        ),
      ),
    )
    .limit(1);
  if (listing) return true;
  const [alias] = await db
    .select({ s: sku_aliases.alias_sku })
    .from(sku_aliases)
    .where(or(eq(sku_aliases.alias_sku, key), eq(sku_aliases.canonical_sku, key)))
    .limit(1);
  return Boolean(alias);
}

function resolveDims(v: MintVariationInput) {
  let width = v.lengthIn ?? null;
  let depth = v.depthIn ?? null;
  let diameter = v.diameterIn ?? null;
  let radius = v.radiusIn ?? null;
  if (diameter != null && diameter > 0) {
    const synced = syncDiameterRadius({ diameterIn: diameter, changed: "diameter" });
    diameter = synced.diameterIn;
    radius = synced.radiusIn;
    width = synced.overallWidthIn;
    depth = synced.overallDepthIn;
  } else if (radius != null && radius > 0) {
    const synced = syncDiameterRadius({ radiusIn: radius, changed: "radius" });
    diameter = synced.diameterIn;
    radius = synced.radiusIn;
    width = synced.overallWidthIn;
    depth = synced.overallDepthIn;
  }
  return {
    width,
    depth,
    height: v.heightIn ?? null,
    diameter,
    radius,
    netWeightLbs: v.netWeightLbs ?? null,
  };
}

/** Preview deterministic FIN-* SKUs without writing. */
export async function previewStorefrontMintSkus(
  input: MintStorefrontProductInput,
): Promise<MintedSkuRow[]> {
  const col = cleanCollection(input.collectionCode);
  const typeDef = ARCHETYPE_TYPE_CODES[input.archetype];
  const out: MintedSkuRow[] = [];

  for (const v of input.variations) {
    const kind = normalizeMintVariationKind(v.kind);
    const dims = resolveDims(v);
    const facing: FacingMode =
      kind === "handed" ? (v.facing === "RS" ? "RS" : "LS") : v.facing ?? "standard";
    const furnitureTypeCode = (v.furnitureTypeCode || typeDef.code).toUpperCase();
    const furnitureTypeLabel = v.furnitureTypeLabel || typeDef.label;
    const built = await generateCollisionCheckedSku(
      {
        origin: "manufactured",
        collectionCode: col,
        furnitureTypeCode,
        lengthIn: dims.width,
        depthIn: dims.depth,
        heightIn: dims.height,
        facing,
        collectionLabel: input.collectionLabel,
        furnitureTypeLabel,
        msrp: v.aluminumMsrp ?? null,
      },
      skuExists,
    );
    let sku = built.sku;
    if (input.qaTestPrefix && !sku.includes("-QA-")) {
      sku = sku.replace(/^FIN-([A-Z0-9]+)-/, "FIN-$1-QA-");
      if (!sku.startsWith("FIN-")) sku = `FIN-QA-${sku}`;
    }
    const sizeBit =
      kind === "single"
        ? ""
        : dims.diameter != null
          ? `${dims.diameter}" Diameter`
          : dims.width != null && dims.depth != null
            ? `${dims.width}" × ${dims.depth}"${dims.height != null ? ` × ${dims.height}"` : ""}`
            : "";
    const facingBit =
      facing === "LS" ? "Left-Side" : facing === "RS" ? "Right-Side" : "";
    const armBit = kind === "arm" ? armStyleLabel(v.armStyle) : null;
    const productName = [input.familyTitle, sizeBit, armBit, facingBit]
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    out.push({
      globalSku: sku,
      wooSku: sku,
      productName,
      storefrontDisplayTitle: input.familyTitle.trim(),
      aluminumMsrp: v.aluminumMsrp ?? null,
      facing,
    });
  }
  return out;
}

/** Insert FGC + listings + ship profiles for each variation. */
export async function mintStorefrontProduct(
  input: MintStorefrontProductInput,
  actorEmail?: string | null,
): Promise<{ ok: true; minted: MintedSkuRow[] } | { ok: false; error: string }> {
  if (!input.familyTitle.trim()) {
    return { ok: false, error: "Clean storefront family title is required." };
  }
  if (!input.variations.length) {
    return { ok: false, error: "Add at least one size / orientation variation." };
  }
  if (!(SURFACE_PROFILE_OPTIONS as readonly string[]).includes(input.surfaceProfile)) {
    return { ok: false, error: "Invalid surface profile." };
  }

  const previews = await previewStorefrontMintSkus(input);
  const db = getDb();
  const sheetBase = input.sheetOrderBase ?? 9000;
  const locked = [
    "storefront_display_title",
    "overall_width_in",
    "overall_depth_in",
    "overall_height_in",
    "net_weight_lbs",
    "aluminum_msrp",
  ];

  try {
    await db.transaction(async (tx) => {
      for (let i = 0; i < previews.length; i += 1) {
        const preview = previews[i]!;
        const v = input.variations[i]!;
        const dims = resolveDims(v);
        const freight = deriveFreightFromBuildDims({
          overallWidthIn: dims.width,
          overallDepthIn: dims.depth,
          overallHeightIn: dims.height,
          diameterIn: dims.diameter,
          netWeightLbs: dims.netWeightLbs,
        });
        const geometry = inferGeometryShape({
          productName: preview.productName,
          globalSku: preview.globalSku,
          diameterIn: dims.diameter,
          widthIn: dims.width,
          depthIn: dims.depth,
        });
        const mirrored = mirrorBuildDimsToFgcText({
          overallWidthIn: dims.width,
          overallDepthIn: dims.depth,
          overallHeightIn: dims.height,
          netWeightLbs: dims.netWeightLbs,
          seatHeightIn: v.seatHeightIn ?? null,
          armHeightIn: v.armHeightIn ?? null,
        });

        await tx
          .insert(sku_mappings)
          .values({
            global_sku: preview.globalSku,
            product_origin: "manufactured",
            category: input.collectionLabel,
            item_type: "finished_good",
            original_name: preview.productName,
            source_file: "storefront-product-mint",
            is_active: true,
          })
          .onConflictDoNothing();

        await tx
          .insert(finished_goods_catalog)
          .values({
            global_sku: preview.globalSku,
            msrp:
              preview.aluminumMsrp != null ? String(preview.aluminumMsrp) : null,
            length: mirrored.length,
            depth: mirrored.depth,
            height: mirrored.height,
            sit_height: mirrored.sit_height,
            arm_height: mirrored.arm_height,
            weight: mirrored.weight,
            description: input.description ?? null,
            image_url: input.heroImageUrl ?? null,
            is_web_visible: true,
            overall_width_in:
              dims.width != null ? String(dims.width) : null,
            overall_depth_in:
              dims.depth != null ? String(dims.depth) : null,
            overall_height_in:
              dims.height != null ? String(dims.height) : null,
            net_weight_lbs:
              dims.netWeightLbs != null ? String(dims.netWeightLbs) : null,
            diameter_in:
              dims.diameter != null ? String(dims.diameter) : null,
            radius_in: dims.radius != null ? String(dims.radius) : null,
            seat_height_in:
              v.seatHeightIn != null ? String(v.seatHeightIn) : null,
            back_height_in:
              v.backHeightIn != null ? String(v.backHeightIn) : null,
            arm_height_in:
              v.armHeightIn != null ? String(v.armHeightIn) : null,
            table_height_in:
              v.tableHeightIn != null ? String(v.tableHeightIn) : null,
            apron_clearance_in:
              v.apronClearanceIn != null ? String(v.apronClearanceIn) : null,
            operator_locked_fields: locked,
            updated_by: actorEmail ?? "storefront-mint",
          })
          .onConflictDoNothing();

        const kind = normalizeMintVariationKind(v.kind);
        const armBit = kind === "arm" ? armStyleLabel(v.armStyle) : null;
        const configPill =
          preview.facing === "LS"
            ? "Left-Side"
            : preview.facing === "RS"
              ? "Right-Side"
              : armBit
                ? armBit
                : kind !== "single" && dims.diameter != null
                  ? `Ø ${dims.diameter}"`
                  : kind !== "single" && dims.width != null && dims.depth != null
                    ? `${dims.width}" × ${dims.depth}"`
                    : null;

        const orientationMode =
          preview.facing === "LS"
            ? "LS"
            : preview.facing === "RS"
              ? "RS"
              : kind === "arm"
                ? (v.armStyle === "with_arms" ? "with_arms" : "armless")
                : "standard";

        await tx.insert(ecommerce_listings).values({
          global_sku: preview.globalSku,
          woo_sku: preview.wooSku,
          product_name: preview.productName,
          storefront_display_title: preview.storefrontDisplayTitle,
          operator_locked_fields: locked,
          product_archetype: input.archetype,
          geometry_shape: geometry,
          drawing_section: ARCHETYPE_TYPE_CODES[input.archetype].label,
          collection_label: input.collectionLabel,
          aluminum_msrp:
            preview.aluminumMsrp != null
              ? String(preview.aluminumMsrp)
              : null,
          marketing_description: input.description ?? null,
          sheet_order: sheetBase + i,
          gallery_image_urls: input.galleryImageUrls ?? [],
          product_video_url: input.productVideoUrl ?? null,
          model_3d_glb_url: input.model3dGlbUrl ?? null,
          variation_kind: kind,
          orientation_mode: orientationMode,
          tags: [
            "storefront-mint",
            input.surfaceProfile,
            `variation:${kind}`,
            ...(configPill ? [configPill] : []),
          ],
        });

        await tx
          .insert(catalog_ship_profiles)
          .values({
            global_sku: preview.globalSku,
            length_in:
              freight.lengthIn != null ? String(freight.lengthIn) : null,
            width_in:
              freight.widthIn != null ? String(freight.widthIn) : null,
            height_in:
              freight.heightIn != null ? String(freight.heightIn) : null,
            weight_lb:
              freight.weightLb != null ? String(freight.weightLb) : null,
            ship_mode: "ltl",
            ltl_class: "175",
            freight_auto_derived: true,
          })
          .onConflictDoUpdate({
            target: catalog_ship_profiles.global_sku,
            set: {
              length_in:
                freight.lengthIn != null ? String(freight.lengthIn) : null,
              width_in:
                freight.widthIn != null ? String(freight.widthIn) : null,
              height_in:
                freight.heightIn != null ? String(freight.heightIn) : null,
              weight_lb:
                freight.weightLb != null ? String(freight.weightLb) : null,
              freight_auto_derived: true,
              updated_at: sql`now()`,
            },
          });
      }
    });
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e ?? "");
    if (/ecommerce_listings.*product_name|duplicate key.*product_name/i.test(raw)) {
      return {
        ok: false,
        error:
          "A listing with this product name already exists. Change the family title or variation dims and try again.",
      };
    }
    if (/ecommerce_listings.*woo_sku|duplicate key.*woo_sku/i.test(raw)) {
      return {
        ok: false,
        error:
          "A listing with this Woo SKU already exists. Adjust size / facing so the FIN-* code is unique.",
      };
    }
    return {
      ok: false,
      error: sanitizePortalActionError(
        e,
        "Could not mint storefront listing. Check collection, title, and variations, then try again.",
      ),
    };
  }

  return { ok: true, minted: previews };
}

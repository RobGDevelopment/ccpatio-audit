/**
 * Idempotent seeding of standard catalog upgrades (Ironwood Frame Upgrade $200,
 * Dekton Sidearm Upgrade $300, Casters, Arm Upgrade, Fly Table, Umbrella Holder)
 * in `ecommerce_storefront_addons`.
 * Zero schema changes; never duplicates or overwrites existing operator rows.
 */

import { asc } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { ecommerce_storefront_addons } from "@/server/db/schema";
import {
  isRemovedStorefrontAddon,
  mergeAddonCatalogWithTopMigration,
  normalizePricingMode,
  standardCatalogUpgradeSeedRows,
  type StorefrontAddonView,
} from "@/server/ecommerce/storefront-addons";

export function mapStorefrontAddonRowToView(
  a: typeof ecommerce_storefront_addons.$inferSelect,
): StorefrontAddonView {
  return {
    addonSku: a.addon_sku,
    displayName: a.display_name,
    description: a.description,
    priceDelta: Number(a.price_delta ?? 0),
    pricingMode: normalizePricingMode(a.pricing_mode, a.addon_sku),
    applicableArchetypes: Array.isArray(a.applicable_archetypes)
      ? a.applicable_archetypes
      : [],
    katanaVariantId: a.katana_variant_id ?? null,
    katanaMatchedSku: a.katana_matched_sku ?? null,
    katanaMatchedName: a.katana_matched_name ?? null,
    imageUrl: a.image_url ?? null,
    model3dGlbUrl: a.model_3d_glb_url ?? null,
    model3dUsdzUrl: a.model_3d_usdz_url ?? null,
    isActive: a.is_active,
    sortOrder: a.sort_order,
    updatedAt: a.updated_at.toISOString(),
  };
}

/**
 * Idempotently ensure `Ironwood Frame Upgrade` ($200.00) alongside Casters,
 * Arm Upgrade, Fly Table, and Umbrella Holder exist in `ecommerce_storefront_addons`.
 * Uses conflict-ignore on primary key `addon_sku` so existing rows are never
 * duplicated, overwritten, or reactivated.
 */
export async function ensureStandardCatalogUpgradesSeeded(): Promise<{
  insertedCount: number;
  insertedSkus: string[];
}> {
  const db = getDb();
  const seedRows = standardCatalogUpgradeSeedRows();
  const inserted = await db
    .insert(ecommerce_storefront_addons)
    .values(seedRows)
    .onConflictDoNothing({
      target: ecommerce_storefront_addons.addon_sku,
    })
    .returning({ addon_sku: ecommerce_storefront_addons.addon_sku });

  return {
    insertedCount: inserted.length,
    insertedSkus: inserted.map((r) => r.addon_sku),
  };
}

/** Load active + DB-authoritative storefront add-ons merged with standard upgrade definitions. */
export async function loadMergedStorefrontAddonCatalog(): Promise<
  StorefrontAddonView[]
> {
  try {
    await ensureStandardCatalogUpgradesSeeded();
  } catch {
    // Non-fatal in read-only or minimal test DB environments; fallback merge still includes standard rows.
  }
  const db = getDb();
  const rows = await db
    .select()
    .from(ecommerce_storefront_addons)
    .orderBy(
      asc(ecommerce_storefront_addons.sort_order),
      asc(ecommerce_storefront_addons.addon_sku),
    );
  const views = rows
    .filter((r) => !isRemovedStorefrontAddon(r.addon_sku))
    .map(mapStorefrontAddonRowToView);
  return mergeAddonCatalogWithTopMigration(views);
}

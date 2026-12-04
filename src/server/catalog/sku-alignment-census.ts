/**
 * Read-only Hub ↔ Woo ↔ Katana ↔ QBO ↔ Clover SKU / item-id alignment census.
 * Never writes. Safe to run against live for pre-flight quoting readiness.
 */

import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import {
  ecommerce_storefront_addons,
  finished_goods_catalog,
  logistics_profiles,
  sku_mappings,
} from "@/server/db/schema";

export type SkuAlignmentCensus = {
  generatedAt: string;
  quoteableFinishedGoods: {
    /** Active FIN-* rows in sku_mappings joined to finished_goods_catalog. */
    total: number;
    missingKatanaVariantId: number;
    missingLogisticsProfile: number;
    missingWooProductId: number;
    missingQboItemId: number;
    missingCloverItemId: number;
    /** Ready for Order Desk catalog search (has katana_variant_id). */
    quoteReadyKatanaLinked: number;
  };
  storefrontAddons: {
    totalActive: number;
    missingKatanaVariantId: number;
  };
  notes: string[];
};

/**
 * Counts mapping gaps for quoteable finished goods and active add-ons.
 * Quoteable = active manufactured FIN-* with a finished_goods_catalog row.
 */
export async function runSkuAlignmentCensus(): Promise<SkuAlignmentCensus> {
  const db = getDb();

  const [fg] = await db
    .select({
      total: sql<number>`count(*)::int`,
      missingKatanaVariantId: sql<number>`count(*) filter (where ${sku_mappings.katana_variant_id} is null)::int`,
      missingWooProductId: sql<number>`count(*) filter (where ${sku_mappings.woo_product_id} is null or btrim(${sku_mappings.woo_product_id}) = '')::int`,
      missingQboItemId: sql<number>`count(*) filter (where ${sku_mappings.qbo_item_id} is null or btrim(${sku_mappings.qbo_item_id}) = '')::int`,
      missingCloverItemId: sql<number>`count(*) filter (where ${sku_mappings.clover_item_id} is null or btrim(${sku_mappings.clover_item_id}) = '')::int`,
      quoteReadyKatanaLinked: sql<number>`count(*) filter (where ${sku_mappings.katana_variant_id} is not null)::int`,
    })
    .from(sku_mappings)
    .innerJoin(
      finished_goods_catalog,
      eq(finished_goods_catalog.global_sku, sku_mappings.global_sku),
    )
    .where(
      and(
        eq(sku_mappings.is_active, true),
        sql`${sku_mappings.global_sku} like 'FIN-%'`,
      ),
    );

  const [missingLogistics] = await db
    .select({
      count: sql<number>`count(*)::int`,
    })
    .from(sku_mappings)
    .innerJoin(
      finished_goods_catalog,
      eq(finished_goods_catalog.global_sku, sku_mappings.global_sku),
    )
    .leftJoin(
      logistics_profiles,
      eq(logistics_profiles.katana_variant_id, sku_mappings.katana_variant_id),
    )
    .where(
      and(
        eq(sku_mappings.is_active, true),
        sql`${sku_mappings.global_sku} like 'FIN-%'`,
        isNotNull(sku_mappings.katana_variant_id),
        isNull(logistics_profiles.id),
      ),
    );

  const [addons] = await db
    .select({
      totalActive: sql<number>`count(*)::int`,
      missingKatanaVariantId: sql<number>`count(*) filter (where ${ecommerce_storefront_addons.katana_variant_id} is null)::int`,
    })
    .from(ecommerce_storefront_addons)
    .where(eq(ecommerce_storefront_addons.is_active, true));

  const total = Number(fg?.total ?? 0);
  const missingKatana = Number(fg?.missingKatanaVariantId ?? 0);
  const quoteReady = Number(fg?.quoteReadyKatanaLinked ?? 0);

  return {
    generatedAt: new Date().toISOString(),
    quoteableFinishedGoods: {
      total,
      missingKatanaVariantId: missingKatana,
      missingLogisticsProfile: Number(missingLogistics?.count ?? 0),
      missingWooProductId: Number(fg?.missingWooProductId ?? 0),
      missingQboItemId: Number(fg?.missingQboItemId ?? 0),
      missingCloverItemId: Number(fg?.missingCloverItemId ?? 0),
      quoteReadyKatanaLinked: quoteReady,
    },
    storefrontAddons: {
      totalActive: Number(addons?.totalActive ?? 0),
      missingKatanaVariantId: Number(addons?.missingKatanaVariantId ?? 0),
    },
    notes: [
      "Order Desk catalog search requires non-null sku_mappings.katana_variant_id.",
      "Missing woo_product_id / qbo_item_id / clover_item_id do not block GHL quote freeze/send.",
      "Missing logistics_profiles blocks freight/promise for that Katana-linked SKU.",
      "Census is read-only — no rows were updated.",
    ],
  };
}

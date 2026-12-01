/**
 * Read-only Hub → `HubSkuRosterEntry[]` loader for the measurement-aware SKU
 * normalizer. No ledger-mode flips, no catalog writes.
 */
import { eq, isNull } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import {
  ecommerce_listings,
  finished_goods_catalog,
  sku_aliases,
} from "@/server/db/schema";
import type { HubSkuRosterEntry } from "@/server/ecommerce/measurement-aware-sku-normalizer";

function toNum(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = Number(String(value).replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Load active Hub e-com listings joined to catalog dims/prices, with
 * `sku_aliases` attached as alias candidates on the canonical FIN-*.
 */
export async function loadHubSkuRoster(): Promise<HubSkuRosterEntry[]> {
  const db = getDb();

  const [listingRows, aliasRows] = await Promise.all([
    db
      .select({
        globalSku: ecommerce_listings.global_sku,
        productName: ecommerce_listings.product_name,
        slug: ecommerce_listings.slug,
        wooSku: ecommerce_listings.woo_sku,
        steelMsrp: ecommerce_listings.steel_msrp,
        aluminumMsrp: ecommerce_listings.aluminum_msrp,
        length: finished_goods_catalog.length,
        depth: finished_goods_catalog.depth,
        height: finished_goods_catalog.height,
        catalogMsrp: finished_goods_catalog.msrp,
      })
      .from(ecommerce_listings)
      .leftJoin(
        finished_goods_catalog,
        eq(ecommerce_listings.global_sku, finished_goods_catalog.global_sku),
      )
      .where(isNull(ecommerce_listings.archived_at)),
    db
      .select({
        alias: sku_aliases.alias_sku,
        canonical: sku_aliases.canonical_sku,
      })
      .from(sku_aliases),
  ]);

  const aliasesByCanonical = new Map<string, string[]>();
  for (const row of aliasRows) {
    const canonical = String(row.canonical ?? "")
      .trim()
      .toUpperCase();
    const alias = String(row.alias ?? "")
      .trim()
      .toUpperCase();
    if (!canonical || !alias) continue;
    const list = aliasesByCanonical.get(canonical) ?? [];
    list.push(alias);
    aliasesByCanonical.set(canonical, list);
  }

  const out: HubSkuRosterEntry[] = [];
  for (const row of listingRows) {
    const globalSku = String(row.globalSku ?? "")
      .trim()
      .toUpperCase();
    if (!globalSku.startsWith("FIN-")) continue;
    out.push({
      globalSku,
      productName: row.productName,
      slug: row.slug,
      wooSku: row.wooSku,
      lengthIn: toNum(row.length),
      depthIn: toNum(row.depth),
      heightIn: toNum(row.height),
      steelMsrp: toNum(row.steelMsrp) ?? toNum(row.catalogMsrp),
      aluminumMsrp: toNum(row.aluminumMsrp),
      aliases: aliasesByCanonical.get(globalSku) ?? [],
    });
  }
  return out;
}

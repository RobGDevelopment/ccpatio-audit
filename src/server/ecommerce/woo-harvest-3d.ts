/**
 * Harvest .glb / .usdz URLs from WooCommerce into Hub ecommerce_listings SSOT.
 * Non-destructive: only fills empty unlocked Hub fields (never overwrites locked/non-empty).
 */

import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { ecommerce_listings } from "@/server/db/schema";
import {
  extractWp3dMeta,
  parseProducts,
  type ProductHit,
  type WooProvisionFetch,
  createDefaultWooProvisionFetch,
} from "@/server/ecommerce/woo-store-provisioner";
import { wooV3Fetch } from "@/server/woocommerce/woo-catalog-sync";

export type Harvest3dMode = "dry_run" | "apply";

export type Harvest3dHit = {
  sku: string;
  wooProductId: number;
  glbUrl: string | null;
  usdzUrl: string | null;
  action: "would_update" | "updated" | "skipped_hub_has_value" | "skipped_locked" | "skipped_no_listing";
};

export type Harvest3dResult = {
  ok: boolean;
  mode: Harvest3dMode;
  scanned: number;
  matchedFinSkus: number;
  wouldUpdate: number;
  updated: number;
  skippedLocked: number;
  skippedHubHasValue: number;
  skippedNoListing: number;
  errors: string[];
  hits: Harvest3dHit[];
};

export type HarvestListingRow = {
  id: string;
  global_sku: string;
  woo_sku: string | null;
  model_3d_glb_url: string | null;
  model_3d_usdz_url: string | null;
  operator_locked_fields: string[] | null;
};

function isLocked(locked: string[] | null | undefined, field: string): boolean {
  if (!Array.isArray(locked)) return false;
  return locked.includes(field) || locked.includes("glb_url") || locked.includes("model_3d");
}

function isEmptyUrl(v: string | null | undefined): boolean {
  return !v || !String(v).trim();
}

export function pickHarvestUrls(product: ProductHit): {
  sku: string;
  glbUrl: string | null;
  usdzUrl: string | null;
} | null {
  const sku = product.sku.trim().toUpperCase();
  if (!sku.startsWith("FIN-")) return null;
  const meta = extractWp3dMeta(product.meta_data);
  if (!meta.glbUrl && !meta.usdzUrl) return null;
  return { sku, glbUrl: meta.glbUrl, usdzUrl: meta.usdzUrl };
}

async function defaultPaginateProducts(
  fetchFn: WooProvisionFetch,
): Promise<ProductHit[]> {
  const out: ProductHit[] = [];
  const seen = new Set<number>();
  for (let page = 1; page <= 10; page += 1) {
    const res = await fetchFn(
      `/products?status=any&per_page=100&page=${page}`,
    );
    const rows = parseProducts(res.json);
    for (const p of rows) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      out.push(p);
    }
    if (rows.length < 100) break;
  }
  // Also scan variations under variable parents (SKU often lives on variation).
  for (const parent of out.filter((p) => p.type === "variable")) {
    for (let page = 1; page <= 5; page += 1) {
      const res = await fetchFn(
        `/products/${parent.id}/variations?per_page=100&page=${page}`,
      );
      const rows = parseProducts(res.json).map((v) => ({
        ...v,
        parent_id: parent.id,
        type: "variation",
      }));
      for (const p of rows) {
        if (seen.has(p.id)) continue;
        seen.add(p.id);
        out.push(p);
      }
      if (rows.length < 100) break;
    }
  }
  return out;
}

export type Harvest3dDeps = {
  fetch?: WooProvisionFetch;
  listListingsBySkus?: (skus: string[]) => Promise<HarvestListingRow[]>;
  updateListing3d?: (input: {
    id: string;
    glbUrl?: string | null;
    usdzUrl?: string | null;
  }) => Promise<void>;
  paginateProducts?: (fetchFn: WooProvisionFetch) => Promise<ProductHit[]>;
};

async function defaultListListingsBySkus(skus: string[]): Promise<HarvestListingRow[]> {
  if (skus.length === 0) return [];
  const db = getDb();
  const upper = skus.map((s) => s.toUpperCase());
  const rows = await db
    .select({
      id: ecommerce_listings.id,
      global_sku: ecommerce_listings.global_sku,
      woo_sku: ecommerce_listings.woo_sku,
      model_3d_glb_url: ecommerce_listings.model_3d_glb_url,
      model_3d_usdz_url: ecommerce_listings.model_3d_usdz_url,
      operator_locked_fields: ecommerce_listings.operator_locked_fields,
    })
    .from(ecommerce_listings)
    .where(
      and(
        isNull(ecommerce_listings.archived_at),
        or(
          inArray(sql`upper(${ecommerce_listings.global_sku})`, upper),
          inArray(sql`upper(coalesce(${ecommerce_listings.woo_sku}, ''))`, upper),
        ),
      ),
    );
  return rows.map((r) => ({
    ...r,
    operator_locked_fields: (r.operator_locked_fields as string[] | null) ?? [],
  }));
}

async function defaultUpdateListing3d(input: {
  id: string;
  glbUrl?: string | null;
  usdzUrl?: string | null;
}): Promise<void> {
  const db = getDb();
  const set: Partial<typeof ecommerce_listings.$inferInsert> = {
    model_3d_updated_at: new Date(),
    model_3d_uploaded_by: "woo-harvest-3d",
  };
  if (input.glbUrl) set.model_3d_glb_url = input.glbUrl;
  if (input.usdzUrl) set.model_3d_usdz_url = input.usdzUrl;
  await db
    .update(ecommerce_listings)
    .set(set)
    .where(eq(ecommerce_listings.id, input.id));
}

/** Build a WooProvisionFetch from wooV3Fetch for harvest when no soft-fetch injected. */
export async function createHarvestWooFetch(): Promise<WooProvisionFetch> {
  try {
    return await createDefaultWooProvisionFetch();
  } catch {
    return async (pathname, options = {}) => {
      try {
        const { data, status } = await wooV3Fetch(pathname, options);
        return {
          ok: status >= 200 && status < 300,
          status,
          contentType: "application/json",
          json: data,
          text: JSON.stringify(data ?? null),
          isHtmlFatal: false,
        };
      } catch (err) {
        return {
          ok: false,
          status: 0,
          contentType: null,
          json: null,
          text: err instanceof Error ? err.message : String(err),
          isHtmlFatal: false,
        };
      }
    };
  }
}

export async function runWooHarvest3d(
  input: { mode: Harvest3dMode },
  deps: Harvest3dDeps = {},
): Promise<Harvest3dResult> {
  const mode: Harvest3dMode = input.mode === "apply" ? "apply" : "dry_run";
  const errors: string[] = [];
  const hits: Harvest3dHit[] = [];
  const fetchFn = deps.fetch ?? (await createHarvestWooFetch());
  const paginate = deps.paginateProducts ?? defaultPaginateProducts;
  const listListings = deps.listListingsBySkus ?? defaultListListingsBySkus;
  const updateListing = deps.updateListing3d ?? defaultUpdateListing3d;

  let products: ProductHit[] = [];
  try {
    products = await paginate(fetchFn);
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
    return {
      ok: false,
      mode,
      scanned: 0,
      matchedFinSkus: 0,
      wouldUpdate: 0,
      updated: 0,
      skippedLocked: 0,
      skippedHubHasValue: 0,
      skippedNoListing: 0,
      errors,
      hits,
    };
  }

  const candidates = products
    .map(pickHarvestUrls)
    .filter((c): c is NonNullable<typeof c> => Boolean(c));

  const bySku = new Map<string, { sku: string; wooProductId: number; glbUrl: string | null; usdzUrl: string | null }>();
  for (const p of products) {
    const picked = pickHarvestUrls(p);
    if (!picked) continue;
    const prev = bySku.get(picked.sku);
    if (!prev) {
      bySku.set(picked.sku, {
        sku: picked.sku,
        wooProductId: p.id,
        glbUrl: picked.glbUrl,
        usdzUrl: picked.usdzUrl,
      });
    } else {
      if (!prev.glbUrl && picked.glbUrl) prev.glbUrl = picked.glbUrl;
      if (!prev.usdzUrl && picked.usdzUrl) prev.usdzUrl = picked.usdzUrl;
    }
  }

  const skus = [...bySku.keys()];
  let listings: HarvestListingRow[] = [];
  try {
    listings = await listListings(skus);
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

  const listingBySku = new Map<string, HarvestListingRow>();
  for (const row of listings) {
    listingBySku.set(row.global_sku.trim().toUpperCase(), row);
    if (row.woo_sku) listingBySku.set(row.woo_sku.trim().toUpperCase(), row);
  }

  let wouldUpdate = 0;
  let updated = 0;
  let skippedLocked = 0;
  let skippedHubHasValue = 0;
  let skippedNoListing = 0;

  for (const [sku, cand] of bySku) {
    const listing = listingBySku.get(sku);
    if (!listing) {
      skippedNoListing += 1;
      hits.push({
        sku,
        wooProductId: cand.wooProductId,
        glbUrl: cand.glbUrl,
        usdzUrl: cand.usdzUrl,
        action: "skipped_no_listing",
      });
      continue;
    }

    const locked = listing.operator_locked_fields;
    const glbLocked = isLocked(locked, "model_3d_glb_url");
    const usdzLocked = isLocked(locked, "model_3d_usdz_url");

    const wantGlb =
      Boolean(cand.glbUrl) && isEmptyUrl(listing.model_3d_glb_url) && !glbLocked;
    const wantUsdz =
      Boolean(cand.usdzUrl) && isEmptyUrl(listing.model_3d_usdz_url) && !usdzLocked;

    if (
      cand.glbUrl &&
      isEmptyUrl(listing.model_3d_glb_url) &&
      glbLocked
    ) {
      skippedLocked += 1;
      hits.push({
        sku,
        wooProductId: cand.wooProductId,
        glbUrl: cand.glbUrl,
        usdzUrl: cand.usdzUrl,
        action: "skipped_locked",
      });
      continue;
    }

    if (
      cand.glbUrl &&
      !isEmptyUrl(listing.model_3d_glb_url) &&
      !wantUsdz
    ) {
      skippedHubHasValue += 1;
      hits.push({
        sku,
        wooProductId: cand.wooProductId,
        glbUrl: cand.glbUrl,
        usdzUrl: cand.usdzUrl,
        action: "skipped_hub_has_value",
      });
      continue;
    }

    if (!wantGlb && !wantUsdz) {
      if (cand.glbUrl && !isEmptyUrl(listing.model_3d_glb_url)) {
        skippedHubHasValue += 1;
        hits.push({
          sku,
          wooProductId: cand.wooProductId,
          glbUrl: cand.glbUrl,
          usdzUrl: cand.usdzUrl,
          action: "skipped_hub_has_value",
        });
      }
      continue;
    }

    if (mode === "dry_run") {
      wouldUpdate += 1;
      hits.push({
        sku,
        wooProductId: cand.wooProductId,
        glbUrl: wantGlb ? cand.glbUrl : null,
        usdzUrl: wantUsdz ? cand.usdzUrl : null,
        action: "would_update",
      });
      continue;
    }

    try {
      await updateListing({
        id: listing.id,
        glbUrl: wantGlb ? cand.glbUrl : undefined,
        usdzUrl: wantUsdz ? cand.usdzUrl : undefined,
      });
      updated += 1;
      hits.push({
        sku,
        wooProductId: cand.wooProductId,
        glbUrl: wantGlb ? cand.glbUrl : null,
        usdzUrl: wantUsdz ? cand.usdzUrl : null,
        action: "updated",
      });
    } catch (err) {
      errors.push(
        `${sku}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  void candidates;

  return {
    ok: errors.length === 0,
    mode,
    scanned: products.length,
    matchedFinSkus: bySku.size,
    wouldUpdate,
    updated,
    skippedLocked,
    skippedHubHasValue,
    skippedNoListing,
    errors,
    hits,
  };
}

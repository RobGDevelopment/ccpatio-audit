/**
 * Harvest .glb / .usdz URLs and primary product photos from WooCommerce into Hub SSOT.
 * - 3D: ecommerce_listings.model_3d_* (empty unlocked fields only).
 * - Photos: finished_goods_catalog.image_url (the showroom / portal image SSOT), empty
 *   unlocked field only, matched through the FIN-* listing's global_sku.
 * Non-destructive: never overwrites locked/non-empty Hub values.
 * Never touches Hub SSOT pricing floors (ALU10), Katana links, freight dims, or SKUs.
 *
 * Strike M1: generalized field-group harvest (Copy + Gallery + 3D + Slugs) lives in
 * `woo-harvest-catalog.ts` and re-uses `runWooHarvest3d` for the 3D/hero path.
 * Apply writes undoable portal_audit_log rows (before/after) attributable to the
 * import actor (Yardi / PrimeView (Yardi) / System / …).
 */

import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { ecommerce_listings, finished_goods_catalog } from "@/server/db/schema";
import { isOperatorFieldLocked } from "@/server/ecommerce/portal-merchandising";
import {
  writePortalAuditEntry,
  type PortalAuditActor,
} from "@/server/ecommerce/portal-audit-log";
import { loadHubSkuRoster } from "@/server/ecommerce/hub-sku-roster";
import {
  resolveInboundProductToHubSku,
  type HubSkuRosterEntry,
} from "@/server/ecommerce/measurement-aware-sku-normalizer";
import {
  canAutoFillWooMatch,
  pickBestWooMatch,
  type HubMatchTarget,
  type WooMatchCandidate,
} from "@/server/ecommerce/woo-sku-matcher";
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

export type HarvestImageHit = {
  sku: string;
  wooProductId: number;
  imageUrl: string;
  action:
    | "would_update"
    | "updated"
    | "skipped_hub_has_value"
    | "skipped_locked"
    | "skipped_no_listing"
    | "skipped_no_catalog";
};

export type Harvest3dResult = {
  ok: boolean;
  mode: Harvest3dMode;
  httpStatus?: number;
  error?: string;
  scanned: number;
  matchedFinSkus: number;
  wouldUpdate: number;
  updated: number;
  skippedLocked: number;
  skippedHubHasValue: number;
  skippedNoListing: number;
  errors: string[];
  hits: Harvest3dHit[];
  /** FIN-* Woo products that carry a primary photo. */
  matchedImageSkus: number;
  imagesWouldUpdate: number;
  imagesUpdated: number;
  imagesSkippedLocked: number;
  imagesSkippedHubHasValue: number;
  imagesSkippedNoListing: number;
  imagesSkippedNoCatalog: number;
  imageHits: HarvestImageHit[];
};

export type HarvestListingRow = {
  id: string;
  global_sku: string;
  woo_sku: string | null;
  product_name?: string | null;
  slug?: string | null;
  collection_label?: string | null;
  model_3d_glb_url: string | null;
  model_3d_usdz_url: string | null;
  operator_locked_fields: string[] | null;
  /** finished_goods_catalog.image_url for this listing's global_sku (photo SSOT). */
  catalog_image_url?: string | null;
  /** false when the listing has no finished_goods_catalog row (cannot store a photo). */
  catalog_exists?: boolean;
  catalog_locked_fields?: string[] | null;
  catalog_na_fields?: string[] | null;
};

/** Woo ships a generic placeholder when a product has no photo — never harvest it. */
function isPlaceholderImage(url: string): boolean {
  return /woocommerce-placeholder|placeholder\.(?:png|jpe?g|webp)/i.test(url);
}

/** Preview-safe media extract — does not require Woo SKU to be FIN-* (Hub identity stays Hub). */
export function extractHarvestMediaLoose(product: ProductHit): {
  glbUrl: string | null;
  usdzUrl: string | null;
  imageUrl: string | null;
} {
  const meta = extractWp3dMeta(product.meta_data);
  const imageUrl = (product.primary_image_url ?? "").trim();
  const safeImage =
    /^https?:\/\//i.test(imageUrl) && !isPlaceholderImage(imageUrl) ? imageUrl : null;
  return {
    glbUrl: meta.glbUrl,
    usdzUrl: meta.usdzUrl,
    imageUrl: safeImage,
  };
}

function productToMatchCandidate(
  product: ProductHit & { slug?: string | null },
): WooMatchCandidate {
  return {
    sku: product.sku || null,
    slug: product.slug ?? null,
    name: product.name || null,
    collection: null,
    lengthIn: null,
    depthIn: null,
  };
}

function listingToMatchTarget(row: HarvestListingRow): HubMatchTarget {
  return {
    globalSku: row.global_sku,
    wooSku: row.woo_sku,
    slug: row.slug ?? null,
    productName: row.product_name ?? null,
    collectionLabel: row.collection_label ?? null,
  };
}

/**
 * Resolve a Woo product (often missing FIN-* after Yardi restructures) onto a Hub
 * FIN-* listing via measurement-aware normalizer, then exact SKU / woo_sku / slug /
 * high-confidence title match.
 * Never returns a mutation of Hub global_sku — callers use the Hub row as identity.
 * Quarantined collisions (price/dim/generic stem) return null so harvest skips.
 */
export function resolveHubListingForWooProduct(
  product: ProductHit & { slug?: string | null; price?: number | string | null },
  listings: readonly HarvestListingRow[],
  roster: readonly HubSkuRosterEntry[] = [],
): { listing: HarvestListingRow; confidence: number; reason: string } | null {
  if (listings.length === 0) return null;
  const listingBySku = new Map<string, HarvestListingRow>();
  for (const row of listings) {
    listingBySku.set(row.global_sku.trim().toUpperCase(), row);
    if (row.woo_sku) listingBySku.set(row.woo_sku.trim().toUpperCase(), row);
  }

  if (roster.length > 0) {
    const resolved = resolveInboundProductToHubSku(
      {
        title: product.name,
        externalSku: product.sku || null,
        slug: product.slug ?? null,
        // Omit inbound price — harvest never writes Hub MSRP; price conflicts
        // must not block fill-empty of photos/3D (Hub SSOT prices stay intact).
      },
      [...roster],
    );
    const hardCollision =
      resolved.result.collision === "dimension_conflict" ||
      resolved.result.collision === "generic_stem_collision" ||
      resolved.result.collision === "unresolved_duplicate" ||
      resolved.result.collision === "height_collision";
    if (resolved.quarantine && hardCollision) {
      return null;
    }
    if (!resolved.quarantine && resolved.hubSku) {
      const listing = listingBySku.get(resolved.hubSku);
      if (listing) {
        return {
          listing,
          confidence: 0.99,
          reason: `normalizer_${resolved.result.action}`,
        };
      }
    }
  }

  const wooSku = product.sku.trim().toUpperCase();
  if (wooSku.startsWith("FIN-")) {
    const exact =
      listingBySku.get(wooSku) ??
      listings.find((l) => l.global_sku.trim().toUpperCase() === wooSku) ??
      listings.find(
        (l) => (l.woo_sku ?? "").trim().toUpperCase() === wooSku,
      );
    if (exact) {
      return { listing: exact, confidence: 1, reason: "exact_fin_sku" };
    }
  }
  const candidates = [productToMatchCandidate(product)];
  let best: {
    listing: HarvestListingRow;
    confidence: number;
    reason: string;
  } | null = null;
  for (const listing of listings) {
    const scored = pickBestWooMatch(listingToMatchTarget(listing), candidates);
    if (!canAutoFillWooMatch(scored) || !scored.candidate) continue;
    if (!best || scored.confidence > best.confidence) {
      best = {
        listing,
        confidence: scored.confidence,
        reason: scored.reason,
      };
    }
  }
  return best;
}

const IMAGE_LOCK_KEYS = ["image_url", "image", "hero_image", "media"] as const;

function isImageLocked(row: HarvestListingRow): boolean {
  return IMAGE_LOCK_KEYS.some(
    (key) =>
      isOperatorFieldLocked(row.operator_locked_fields, key) ||
      isOperatorFieldLocked(row.catalog_locked_fields, key) ||
      isOperatorFieldLocked(row.catalog_na_fields, key),
  );
}

function isLocked(locked: string[] | null | undefined, field: string): boolean {
  // Keep glb_url / model_3d aliases as lock synonyms for legacy operator_locked rows.
  if (isOperatorFieldLocked(locked, field)) return true;
  if (!Array.isArray(locked)) return false;
  return locked.includes("glb_url") || locked.includes("model_3d");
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

export function pickHarvestImage(product: ProductHit): {
  sku: string;
  imageUrl: string;
} | null {
  const sku = product.sku.trim().toUpperCase();
  if (!sku.startsWith("FIN-")) return null;
  const imageUrl = (product.primary_image_url ?? "").trim();
  if (!/^https?:\/\//i.test(imageUrl) || isPlaceholderImage(imageUrl)) return null;
  return { sku, imageUrl };
}

class HarvestHttpError extends Error {
  httpStatus: number;
  constructor(message: string, httpStatus: number) {
    super(message);
    this.httpStatus = httpStatus;
  }
}

function formatHarvestWooError(status: number, text: string): string {
  if (status === 401) {
    return "WooCommerce REST Key Rejected (HTTP 401) — Paste a Read/Write Consumer Key & Secret in Connect WooCommerce Store.";
  }
  if (status === 403) {
    return "WooCommerce REST Access Denied / WAF Blocked (HTTP 403) — Check Read/Write REST Key in Connect WooCommerce Store or Pull & Sync from WP Admin.";
  }
  const snippet = (text ?? "").trim().slice(0, 180);
  return `WooCommerce HTTP ${status || 0}${snippet ? `: ${snippet}` : ""}`;
}

function enrichProductsWithSlug(
  parsed: ProductHit[],
  rawJson: unknown,
): Array<ProductHit & { slug?: string | null }> {
  const rawRows = Array.isArray(rawJson) ? rawJson : [];
  const slugById = new Map<number, string>();
  for (const row of rawRows) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const id = typeof r.id === "number" ? r.id : Number(r.id);
    const slug = String(r.slug ?? "").trim().toLowerCase();
    if (Number.isFinite(id) && slug) slugById.set(id, slug);
  }
  return parsed.map((p) => {
    const slug = slugById.get(p.id);
    return slug ? { ...p, slug } : p;
  });
}

async function defaultPaginateProducts(
  fetchFn: WooProvisionFetch,
): Promise<Array<ProductHit & { slug?: string | null }>> {
  const out: Array<ProductHit & { slug?: string | null }> = [];
  const seen = new Set<number>();
  for (let page = 1; page <= 10; page += 1) {
    const res = await fetchFn(
      `/products?status=any&per_page=100&page=${page}`,
    );
    if (!res.ok) {
      throw new HarvestHttpError(
        formatHarvestWooError(res.status, res.text),
        res.status || 500,
      );
    }
    const rows = enrichProductsWithSlug(parseProducts(res.json), res.json);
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
      if (!res.ok) {
        throw new HarvestHttpError(
          formatHarvestWooError(res.status, res.text),
          res.status || 500,
        );
      }
      const rows = enrichProductsWithSlug(parseProducts(res.json), res.json).map(
        (v) => ({
          ...v,
          parent_id: parent.id,
          type: "variation" as const,
        }),
      );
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
  /** Returns true when a row was written (guarded: only while image_url is still empty). */
  updateCatalogImage?: (input: { globalSku: string; imageUrl: string }) => Promise<boolean>;
  paginateProducts?: (fetchFn: WooProvisionFetch) => Promise<ProductHit[]>;
};

async function defaultListListingsBySkus(skus: string[]): Promise<HarvestListingRow[]> {
  const db = getDb();
  const upper = skus.map((s) => s.toUpperCase()).filter(Boolean);
  // When SKUs are known, prefer that subset; otherwise load the full active Hub
  // roster so title/slug fallback can resolve Woo rows missing FIN-* SKUs.
  const rows = await db
    .select({
      id: ecommerce_listings.id,
      global_sku: ecommerce_listings.global_sku,
      woo_sku: ecommerce_listings.woo_sku,
      product_name: ecommerce_listings.product_name,
      slug: ecommerce_listings.slug,
      collection_label: ecommerce_listings.collection_label,
      model_3d_glb_url: ecommerce_listings.model_3d_glb_url,
      model_3d_usdz_url: ecommerce_listings.model_3d_usdz_url,
      operator_locked_fields: ecommerce_listings.operator_locked_fields,
      catalog_sku: finished_goods_catalog.global_sku,
      catalog_image_url: finished_goods_catalog.image_url,
      catalog_locked_fields: finished_goods_catalog.operator_locked_fields,
      catalog_na_fields: finished_goods_catalog.na_fields,
    })
    .from(ecommerce_listings)
    .leftJoin(
      finished_goods_catalog,
      eq(finished_goods_catalog.global_sku, ecommerce_listings.global_sku),
    )
    .where(
      and(
        isNull(ecommerce_listings.archived_at),
        upper.length === 0
          ? sql`true`
          : or(
              inArray(sql`upper(${ecommerce_listings.global_sku})`, upper),
              inArray(sql`upper(coalesce(${ecommerce_listings.woo_sku}, ''))`, upper),
              // Always include FIN-* Hub rows so title-fallback can map non-FIN Woo.
              sql`upper(${ecommerce_listings.global_sku}) like 'FIN-%'`,
            ),
      ),
    );
  return rows.map(({ catalog_sku, ...r }) => ({
    ...r,
    operator_locked_fields: (r.operator_locked_fields as string[] | null) ?? [],
    catalog_exists: catalog_sku != null,
  }));
}

async function defaultUpdateCatalogImage(input: {
  globalSku: string;
  imageUrl: string;
}): Promise<boolean> {
  const db = getDb();
  const updatedRows = await db
    .update(finished_goods_catalog)
    .set({
      image_url: input.imageUrl,
      updated_by: "woo-harvest-3d",
      updated_at: new Date(),
    })
    .where(
      and(
        eq(finished_goods_catalog.global_sku, input.globalSku),
        sql`coalesce(trim(${finished_goods_catalog.image_url}), '') = ''`,
      ),
    )
    .returning({ sku: finished_goods_catalog.global_sku });
  return updatedRows.length > 0;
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
  input: {
    mode: Harvest3dMode;
    actor?: PortalAuditActor;
    batchId?: string | null;
  },
  deps: Harvest3dDeps = {},
): Promise<Harvest3dResult> {
  const mode: Harvest3dMode = input.mode === "apply" ? "apply" : "dry_run";
  const actor: PortalAuditActor = input.actor ?? {
    email: "system@ccpatio.com",
    label: "System",
  };
  const batchId = input.batchId ?? null;
  const errors: string[] = [];
  const hits: Harvest3dHit[] = [];
  const fetchFn = deps.fetch ?? (await createHarvestWooFetch());
  const paginate = deps.paginateProducts ?? defaultPaginateProducts;
  const listListings = deps.listListingsBySkus ?? defaultListListingsBySkus;
  const updateListing = deps.updateListing3d ?? defaultUpdateListing3d;
  const updateCatalogImage = deps.updateCatalogImage ?? defaultUpdateCatalogImage;
  const imageHits: HarvestImageHit[] = [];

  let products: ProductHit[] = [];
  try {
    products = await paginate(fetchFn);
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const httpStatus =
      err instanceof HarvestHttpError ? err.httpStatus : undefined;
    errors.push(errMsg);
    return {
      ok: false,
      mode,
      ...(httpStatus !== undefined ? { httpStatus } : {}),
      error: errMsg,
      scanned: 0,
      matchedFinSkus: 0,
      wouldUpdate: 0,
      updated: 0,
      skippedLocked: 0,
      skippedHubHasValue: 0,
      skippedNoListing: 0,
      errors,
      hits,
      matchedImageSkus: 0,
      imagesWouldUpdate: 0,
      imagesUpdated: 0,
      imagesSkippedLocked: 0,
      imagesSkippedHubHasValue: 0,
      imagesSkippedNoListing: 0,
      imagesSkippedNoCatalog: 0,
      imageHits,
    };
  }

  const candidates = products
    .map(pickHarvestUrls)
    .filter((c): c is NonNullable<typeof c> => Boolean(c));

  // Path A — exact FIN-* Woo SKUs (legacy / post-cutover stores).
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

  // Primary photo per FIN-* SKU (first product wins; Woo order is stable per page).
  const imageBySku = new Map<string, { sku: string; wooProductId: number; imageUrl: string }>();
  for (const p of products) {
    const pickedImage = pickHarvestImage(p);
    if (!pickedImage || imageBySku.has(pickedImage.sku)) continue;
    imageBySku.set(pickedImage.sku, {
      sku: pickedImage.sku,
      wooProductId: p.id,
      imageUrl: pickedImage.imageUrl,
    });
  }

  const skus = [...new Set([...bySku.keys(), ...imageBySku.keys()])];
  let listings: HarvestListingRow[] = [];
  let hubRoster: HubSkuRosterEntry[] = [];
  try {
    // Load Hub FIN-* roster (title/slug fallback needs names even when Woo SKUs are blank).
    listings = await listListings(skus);
    hubRoster = await loadHubSkuRoster();
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

  const listingBySku = new Map<string, HarvestListingRow>();
  for (const row of listings) {
    listingBySku.set(row.global_sku.trim().toUpperCase(), row);
    if (row.woo_sku) listingBySku.set(row.woo_sku.trim().toUpperCase(), row);
  }

  // Path B — measurement-aware normalizer + title / slug / woo_sku fallback for
  // Woo rows missing FIN-* SKUs. Quarantined collisions never auto-fill.
  // Hub global_sku is the only identity written; Woo SKUs are never copied onto Hub.
  const claimedHubSkus = new Set<string>([...bySku.keys(), ...imageBySku.keys()]);
  for (const p of products) {
    const wooSku = p.sku.trim().toUpperCase();
    if (wooSku.startsWith("FIN-")) continue;
    const media = extractHarvestMediaLoose(p);
    if (!media.glbUrl && !media.usdzUrl && !media.imageUrl) continue;
    const resolved = resolveHubListingForWooProduct(p, listings, hubRoster);
    if (!resolved) continue;
    const hubSku = resolved.listing.global_sku.trim().toUpperCase();
    if (!hubSku.startsWith("FIN-")) continue;
    if (claimedHubSkus.has(hubSku)) continue;
    claimedHubSkus.add(hubSku);
    listingBySku.set(hubSku, resolved.listing);
    if (resolved.listing.woo_sku) {
      listingBySku.set(resolved.listing.woo_sku.trim().toUpperCase(), resolved.listing);
    }
    if (media.glbUrl || media.usdzUrl) {
      bySku.set(hubSku, {
        sku: hubSku,
        wooProductId: p.id,
        glbUrl: media.glbUrl,
        usdzUrl: media.usdzUrl,
      });
    }
    if (media.imageUrl && !imageBySku.has(hubSku)) {
      imageBySku.set(hubSku, {
        sku: hubSku,
        wooProductId: p.id,
        imageUrl: media.imageUrl,
      });
    }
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
      const beforeState = {
        model_3d_glb_url: listing.model_3d_glb_url,
        model_3d_usdz_url: listing.model_3d_usdz_url,
      };
      const afterState = {
        model_3d_glb_url: wantGlb ? cand.glbUrl : listing.model_3d_glb_url,
        model_3d_usdz_url: wantUsdz ? cand.usdzUrl : listing.model_3d_usdz_url,
      };
      await updateListing({
        id: listing.id,
        glbUrl: wantGlb ? cand.glbUrl : undefined,
        usdzUrl: wantUsdz ? cand.usdzUrl : undefined,
      });
      await writePortalAuditEntry({
        actor,
        actionType: "woo_harvest_applied",
        entityType: "product",
        entityId: listing.id,
        entitySku: listing.global_sku,
        summary: `Harvested 3D model URLs for ${listing.global_sku}`,
        beforeState,
        afterState,
        batchId,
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

  // ── Photos → finished_goods_catalog.image_url (empty + unlocked only) ──────
  let imagesWouldUpdate = 0;
  let imagesUpdated = 0;
  let imagesSkippedLocked = 0;
  let imagesSkippedHubHasValue = 0;
  let imagesSkippedNoListing = 0;
  let imagesSkippedNoCatalog = 0;

  for (const [sku, cand] of imageBySku) {
    const base = { sku, wooProductId: cand.wooProductId, imageUrl: cand.imageUrl };
    const listing = listingBySku.get(sku);
    if (!listing) {
      imagesSkippedNoListing += 1;
      imageHits.push({ ...base, action: "skipped_no_listing" });
      continue;
    }
    if (listing.catalog_exists === false) {
      imagesSkippedNoCatalog += 1;
      imageHits.push({ ...base, action: "skipped_no_catalog" });
      continue;
    }
    if (!isEmptyUrl(listing.catalog_image_url)) {
      imagesSkippedHubHasValue += 1;
      imageHits.push({ ...base, action: "skipped_hub_has_value" });
      continue;
    }
    if (isImageLocked(listing)) {
      imagesSkippedLocked += 1;
      imageHits.push({ ...base, action: "skipped_locked" });
      continue;
    }
    if (mode === "dry_run") {
      imagesWouldUpdate += 1;
      imageHits.push({ ...base, action: "would_update" });
      continue;
    }
    try {
      const wrote = await updateCatalogImage({
        globalSku: listing.global_sku,
        imageUrl: cand.imageUrl,
      });
      if (wrote) {
        await writePortalAuditEntry({
          actor,
          actionType: "woo_harvest_applied",
          entityType: "product",
          entityId: listing.id,
          entitySku: listing.global_sku,
          summary: `Harvested hero image for ${listing.global_sku}`,
          beforeState: { image_url: listing.catalog_image_url ?? null },
          afterState: { image_url: cand.imageUrl },
          batchId,
        });
        imagesUpdated += 1;
        imageHits.push({ ...base, action: "updated" });
      } else {
        // Lost a race: another writer filled image_url first. Non-destructive skip.
        imagesSkippedHubHasValue += 1;
        imageHits.push({ ...base, action: "skipped_hub_has_value" });
      }
    } catch (err) {
      errors.push(`${sku} (image): ${err instanceof Error ? err.message : String(err)}`);
    }
  }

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
    matchedImageSkus: imageBySku.size,
    imagesWouldUpdate,
    imagesUpdated,
    imagesSkippedLocked,
    imagesSkippedHubHasValue,
    imagesSkippedNoListing,
    imagesSkippedNoCatalog,
    imageHits,
  };
}

/**
 * Read-only WooCommerce .GLB harvest → Hub Supabase Storage + paired .USDZ.
 *
 * Strictly GET-only against WooCommerce (Yardi edits remain untouched).
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/harvest-woo-3d-assets.ts
 *   npx dotenv -e .env.local -- tsx scripts/ops/harvest-woo-3d-assets.ts --apply
 *   npx dotenv -e .env.local -- tsx scripts/ops/harvest-woo-3d-assets.ts --apply --sku=FIN-BRV-CLB-CHA
 */
import { eq, and, isNull, or, sql, inArray } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { ecommerce_listings, sku_mappings } from "@/server/db/schema";
import {
  createDefaultWooProvisionFetch,
  parseProducts,
  type WooProvisionFetch,
} from "@/server/ecommerce/woo-store-provisioner";
import { convertGlbToUsdz } from "@/server/ecommerce/glb-usdz-convert";
import { inspectGlbBytes } from "@/lib/intake/glb-mesh-inspect";
import {
  buildUsdzPairingMeta,
  discoverGlbUrlsFromWooProduct,
  discoverUsdzUrlsFromWooProduct,
  harvestedModelStoragePath,
  mapMeshNamesToMaterialSlots,
  mergeMaterialSlots,
  preserveWpGalleryImages,
  sha256HexOfBytes,
  shouldSkipHarvest,
} from "@/server/ecommerce/woo-3d-asset-pipeline";
import {
  CAD_MODELS_BUCKET,
  getPublicObjectUrl,
  getSupabaseAdmin,
} from "@/lib/supabase-storage";

const APPLY = process.argv.includes("--apply");
const SKU_FILTER = (() => {
  const arg = process.argv.find((a) => a.startsWith("--sku="));
  return arg ? arg.slice("--sku=".length).trim().toUpperCase() : null;
})();

type Hit = {
  sku: string;
  wooProductId: number;
  glbSourceUrl: string;
  action:
    | "would_harvest"
    | "harvested"
    | "skipped_same_sha"
    | "skipped_no_listing"
    | "skipped_download"
    | "skipped_convert"
    | "error";
  glbSha256?: string;
  glbByteSize?: number;
  hubGlbUrl?: string | null;
  hubUsdzUrl?: string | null;
  materialSlots?: ReturnType<typeof mapMeshNamesToMaterialSlots>;
  galleryPreserved?: boolean;
  error?: string;
};

async function paginateProducts(fetchFn: WooProvisionFetch) {
  const out: ReturnType<typeof parseProducts> = [];
  const seen = new Set<number>();
  for (let page = 1; page <= 20; page += 1) {
    const res = await fetchFn(`/products?status=any&per_page=100&page=${page}`);
    if (!res.ok) {
      throw new Error(`WooCommerce HTTP ${res.status}: ${res.text.slice(0, 200)}`);
    }
    const rows = parseProducts(res.json);
    for (const p of rows) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      out.push(p);
    }
    if (rows.length < 100) break;
  }
  return out;
}

async function downloadBytes(url: string): Promise<Buffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download HTTP ${res.status} for ${url}`);
  const ab = await res.arrayBuffer();
  return Buffer.from(ab);
}

async function uploadCad(
  path: string,
  bytes: Uint8Array | Buffer,
  contentType: string,
): Promise<string> {
  const supabase = getSupabaseAdmin();
  const { error } = await supabase.storage.from(CAD_MODELS_BUCKET).upload(path, bytes, {
    upsert: true,
    contentType,
    cacheControl: "31536000",
  });
  if (error) throw new Error(error.message);
  return getPublicObjectUrl(CAD_MODELS_BUCKET, path);
}

async function main() {
  console.log(
    JSON.stringify({
      phase: "harvest-woo-3d-assets",
      mode: APPLY ? "apply" : "dry_run",
      skuFilter: SKU_FILTER,
      note: "WooCommerce is read-only (GET /wp-json/wc/v3/products only)",
    }),
  );

  const fetchFn = await createDefaultWooProvisionFetch();
  const products = await paginateProducts(fetchFn);
  console.log(`Scanned ${products.length} Woo products`);

  const candidates: Array<{
    product: (typeof products)[number];
    glbUrl: string;
    usdzUrls: string[];
  }> = [];

  for (const p of products) {
    const sku = (p.sku || "").trim().toUpperCase();
    if (!sku) continue;
    if (SKU_FILTER && sku !== SKU_FILTER && !sku.includes(SKU_FILTER)) continue;
    // Re-fetch richer product JSON for description/images when meta alone is thin.
    let rich: Record<string, unknown> = {};
    try {
      const detail = await fetchFn(`/products/${p.id}`);
      if (detail.ok && detail.json && typeof detail.json === "object") {
        rich = detail.json as Record<string, unknown>;
      }
    } catch {
      rich = {};
    }
    const meta = Array.isArray(rich.meta_data)
      ? (rich.meta_data as Array<{ key: string; value: unknown }>)
      : p.meta_data;
    const payload = {
      meta_data: meta,
      description: typeof rich.description === "string" ? rich.description : null,
      short_description:
        typeof rich.short_description === "string" ? rich.short_description : null,
      images: Array.isArray(rich.images)
        ? (rich.images as Array<{ src?: string | null }>)
        : null,
      downloads: Array.isArray(rich.downloads)
        ? (rich.downloads as Array<{ file?: string | null }>)
        : null,
    };
    const glbs = discoverGlbUrlsFromWooProduct(payload);
    if (glbs.length === 0) continue;
    candidates.push({
      product: p,
      glbUrl: glbs[0]!.url,
      usdzUrls: discoverUsdzUrlsFromWooProduct(payload),
    });
  }

  console.log(`Found ${candidates.length} products with .GLB URLs`);

  const skus = [
    ...new Set(
      candidates
        .map((c) => c.product.sku.trim().toUpperCase())
        .filter(Boolean),
    ),
  ];
  const db = getDb();
  const listings =
    skus.length === 0
      ? []
      : await db
          .select({
            id: ecommerce_listings.id,
            global_sku: ecommerce_listings.global_sku,
            woo_sku: ecommerce_listings.woo_sku,
            model_3d_glb_url: ecommerce_listings.model_3d_glb_url,
            model_3d_usdz_url: ecommerce_listings.model_3d_usdz_url,
            model_3d_material_slots: ecommerce_listings.model_3d_material_slots,
            gallery_image_urls: ecommerce_listings.gallery_image_urls,
          })
          .from(ecommerce_listings)
          .where(
            and(
              isNull(ecommerce_listings.archived_at),
              or(
                inArray(sql`upper(${ecommerce_listings.global_sku})`, skus),
                inArray(sql`upper(coalesce(${ecommerce_listings.woo_sku}, ''))`, skus),
              ),
            ),
          );

  const listingBySku = new Map<string, (typeof listings)[number]>();
  for (const row of listings) {
    listingBySku.set(row.global_sku.trim().toUpperCase(), row);
    if (row.woo_sku) listingBySku.set(row.woo_sku.trim().toUpperCase(), row);
  }

  const hits: Hit[] = [];

  for (const cand of candidates) {
    const sku = cand.product.sku.trim().toUpperCase();
    const listing = listingBySku.get(sku);
    if (!listing) {
      hits.push({
        sku,
        wooProductId: cand.product.id,
        glbSourceUrl: cand.glbUrl,
        action: "skipped_no_listing",
      });
      continue;
    }

    let glbBuf: Buffer;
    try {
      glbBuf = await downloadBytes(cand.glbUrl);
    } catch (err) {
      hits.push({
        sku,
        wooProductId: cand.product.id,
        glbSourceUrl: cand.glbUrl,
        action: "skipped_download",
        error: err instanceof Error ? err.message : String(err),
      });
      continue;
    }

    const glbSha = sha256HexOfBytes(glbBuf);
    const inspect = inspectGlbBytes(glbBuf);
    const harvestedSlots = mapMeshNamesToMaterialSlots(inspect.allNames ?? []);
    const gallery = preserveWpGalleryImages(
      Array.isArray(listing.gallery_image_urls)
        ? (listing.gallery_image_urls as string[])
        : [],
    );

    const [mapping] = await db
      .select({ attributes: sku_mappings.attributes })
      .from(sku_mappings)
      .where(eq(sku_mappings.global_sku, listing.global_sku))
      .limit(1);
    const attrs = (mapping?.attributes as Record<string, unknown> | null) ?? {};
    const hubGlbSha =
      typeof attrs.model_3d_glb_sha256 === "string" ? attrs.model_3d_glb_sha256 : null;

    const skip = shouldSkipHarvest({
      hubGlbSha256: hubGlbSha,
      incomingGlbSha256: glbSha,
      hubUsdzUrl: listing.model_3d_usdz_url,
      requireUsdz: true,
    });

    if (skip.skip) {
      hits.push({
        sku,
        wooProductId: cand.product.id,
        glbSourceUrl: cand.glbUrl,
        action: "skipped_same_sha",
        glbSha256: glbSha,
        glbByteSize: glbBuf.byteLength,
        hubGlbUrl: listing.model_3d_glb_url,
        hubUsdzUrl: listing.model_3d_usdz_url,
        materialSlots: harvestedSlots,
        galleryPreserved: gallery.preserved,
      });
      continue;
    }

    if (!APPLY) {
      hits.push({
        sku,
        wooProductId: cand.product.id,
        glbSourceUrl: cand.glbUrl,
        action: "would_harvest",
        glbSha256: glbSha,
        glbByteSize: glbBuf.byteLength,
        materialSlots: harvestedSlots,
        galleryPreserved: gallery.preserved,
      });
      continue;
    }

    try {
      const glbPath = harvestedModelStoragePath(listing.global_sku, "glb", glbSha);
      const hubGlbUrl = await uploadCad(glbPath, glbBuf, "model/gltf-binary");

      let hubUsdzUrl: string | null = listing.model_3d_usdz_url;
      let usdzSha: string | null = null;
      let usdzBytes: Uint8Array | null = null;
      let convertWarning: string | null = null;

      // Prefer converting Hub GLB; fall back to downloading an existing Woo USDZ if convert fails.
      const converted = await convertGlbToUsdz(glbBuf);
      if (converted.ok) {
        usdzBytes = converted.usdz;
        usdzSha = sha256HexOfBytes(converted.usdz);
        const usdzPath = harvestedModelStoragePath(listing.global_sku, "usdz", usdzSha);
        hubUsdzUrl = await uploadCad(usdzPath, converted.usdz, "model/vnd.usdz+zip");
      } else if (cand.usdzUrls[0]) {
        try {
          const remoteUsdz = await downloadBytes(cand.usdzUrls[0]!);
          usdzBytes = new Uint8Array(remoteUsdz);
          usdzSha = sha256HexOfBytes(remoteUsdz);
          const usdzPath = harvestedModelStoragePath(listing.global_sku, "usdz", usdzSha);
          hubUsdzUrl = await uploadCad(usdzPath, remoteUsdz, "model/vnd.usdz+zip");
        } catch (usdzErr) {
          convertWarning = `${converted.error}; usdz fallback: ${
            usdzErr instanceof Error ? usdzErr.message : String(usdzErr)
          }`;
        }
      } else {
        convertWarning = converted.error;
      }

      const mergedSlots = mergeMaterialSlots(
        Array.isArray(listing.model_3d_material_slots)
          ? (listing.model_3d_material_slots as Array<{ slot: string; mesh_name?: string | null }>)
          : [],
        harvestedSlots,
      );

      // NEVER touch gallery_image_urls — preserveWpGalleryImages documents intent.
      void gallery;

      await db
        .update(ecommerce_listings)
        .set({
          model_3d_glb_url: hubGlbUrl,
          ...(hubUsdzUrl ? { model_3d_usdz_url: hubUsdzUrl } : {}),
          model_3d_file_size: glbBuf.byteLength,
          model_3d_material_slots: mergedSlots.map(({ slot, mesh_name }) => ({
            slot,
            mesh_name,
          })),
          model_3d_uploaded_by: "harvest-woo-3d-assets",
          model_3d_updated_at: new Date(),
          // gallery_image_urls intentionally omitted — Preserve WP Gallery Images
        })
        .where(eq(ecommerce_listings.id, listing.id));

      const pairing = buildUsdzPairingMeta({
        glbSha256: glbSha,
        glbByteSize: glbBuf.byteLength,
        usdzBytes,
        usdzUrl: hubUsdzUrl,
        boundsMeters: inspect.boundsMeters ?? null,
        unitsLookOdd: inspect.unitsLookOdd,
      });

      if (mapping) {
        const prev = (mapping.attributes as Record<string, unknown> | null) ?? {};
        await db
          .update(sku_mappings)
          .set({
            attributes: {
              ...prev,
              model_3d_glb_sha256: glbSha,
              ...(usdzSha ? { model_3d_usdz_sha256: usdzSha } : {}),
              model_3d_usdz_pairing: pairing,
            },
            updated_at: new Date(),
          })
          .where(eq(sku_mappings.global_sku, listing.global_sku));
      }

      hits.push({
        sku,
        wooProductId: cand.product.id,
        glbSourceUrl: cand.glbUrl,
        action: convertWarning && !usdzSha ? "skipped_convert" : "harvested",
        glbSha256: glbSha,
        glbByteSize: glbBuf.byteLength,
        hubGlbUrl,
        hubUsdzUrl,
        materialSlots: mergedSlots,
        galleryPreserved: true,
        ...(convertWarning ? { error: convertWarning } : {}),
      });
    } catch (err) {
      hits.push({
        sku,
        wooProductId: cand.product.id,
        glbSourceUrl: cand.glbUrl,
        action: "error",
        error: err instanceof Error ? err.message : String(err),
        galleryPreserved: true,
      });
    }
  }

  const summary = {
    ok: hits.every((h) => h.action !== "error"),
    mode: APPLY ? "apply" : "dry_run",
    scanned: products.length,
    withGlb: candidates.length,
    wouldHarvest: hits.filter((h) => h.action === "would_harvest").length,
    harvested: hits.filter((h) => h.action === "harvested").length,
    skippedSameSha: hits.filter((h) => h.action === "skipped_same_sha").length,
    skippedNoListing: hits.filter((h) => h.action === "skipped_no_listing").length,
    skippedDownload: hits.filter((h) => h.action === "skipped_download").length,
    skippedConvert: hits.filter((h) => h.action === "skipped_convert").length,
    errors: hits.filter((h) => h.action === "error").length,
    galleryAlwaysPreserved: hits.every(
      (h) => h.galleryPreserved !== false,
    ),
    hits,
  };
  console.log(JSON.stringify(summary, null, 2));
  if (!summary.ok) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

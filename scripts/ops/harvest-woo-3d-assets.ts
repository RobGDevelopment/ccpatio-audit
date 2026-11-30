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
import { normalizeModelBytesToGlb } from "@/server/ecommerce/obj-to-glb";
import { inspectGlbBytes } from "@/lib/intake/glb-mesh-inspect";
import {
  buildUsdzPairingMeta,
  discoverGlbUrlsFromWooProduct,
  discoverUsdzUrlsFromWooProduct,
  harvestedModelStoragePath,
  infer3dModelFormat,
  mapMeshNamesToMaterialSlots,
  mapW3dPluginMaterialsToSlots,
  mergeMaterialSlots,
  preserveWpGalleryImages,
  sha256HexOfBytes,
  shouldSkipHarvest,
  type DiscoveredGlb,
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
  productName?: string;
  wooProductId: number;
  glbSourceUrl: string;
  sourceFormat?: string;
  metaKey?: string;
  action:
    | "would_harvest"
    | "harvested"
    | "skipped_same_sha"
    | "skipped_no_listing"
    | "skipped_no_sku"
    | "skipped_download"
    | "skipped_normalize"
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

function skuLookupKeys(sku: string): string[] {
  const u = sku.trim().toUpperCase();
  if (!u) return [];
  const keys = [u];
  if (u.endsWith("-PARENT")) keys.push(u.slice(0, -"-PARENT".length));
  return [...new Set(keys)];
}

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
    productName: string;
    model: DiscoveredGlb;
    usdzUrls: string[];
    w3dSlots: ReturnType<typeof mapW3dPluginMaterialsToSlots>;
    meta: Array<{ key: string; value: unknown }>;
  }> = [];

  for (const p of products) {
    const sku = (p.sku || "").trim().toUpperCase();
    const productName = (p.name || "").trim();
    if (
      SKU_FILTER &&
      sku !== SKU_FILTER &&
      !sku.includes(SKU_FILTER) &&
      !productName.toUpperCase().includes(SKU_FILTER)
    ) {
      continue;
    }
    // Re-fetch richer product JSON for W3D meta / description when list payload is thin.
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
    const models = discoverGlbUrlsFromWooProduct(payload);
    if (models.length === 0) continue;
    candidates.push({
      product: { ...p, sku: sku || String(p.sku || ""), name: productName || p.name },
      productName: productName || String(rich.name ?? p.name ?? ""),
      model: models[0]!,
      usdzUrls: discoverUsdzUrlsFromWooProduct(payload),
      w3dSlots: mapW3dPluginMaterialsToSlots(meta),
      meta,
    });
  }

  console.log(
    `Found ${candidates.length} products with 3D models (_w3d_model_url / .glb / .obj / .gltf)`,
  );
  console.log(
    JSON.stringify(
      {
        byFormat: candidates.reduce<Record<string, number>>((acc, c) => {
          const f = c.model.format ?? infer3dModelFormat(c.model.url);
          acc[f] = (acc[f] ?? 0) + 1;
          return acc;
        }, {}),
        byMetaKey: candidates.reduce<Record<string, number>>((acc, c) => {
          const k = c.model.metaKey ?? "(none)";
          acc[k] = (acc[k] ?? 0) + 1;
          return acc;
        }, {}),
        sample: candidates.slice(0, 8).map((c) => ({
          id: c.product.id,
          name: c.productName,
          sku: c.product.sku,
          url: c.model.url,
          format: c.model.format,
          metaKey: c.model.metaKey,
        })),
      },
      null,
      2,
    ),
  );

  const skus = [
    ...new Set(
      candidates
        .flatMap((c) => skuLookupKeys(c.product.sku.trim().toUpperCase()))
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
    for (const key of skuLookupKeys(row.global_sku)) {
      listingBySku.set(key, row);
    }
    if (row.woo_sku) {
      for (const key of skuLookupKeys(row.woo_sku)) {
        listingBySku.set(key, row);
      }
    }
  }

  const hits: Hit[] = [];

  for (const cand of candidates) {
    const sku = cand.product.sku.trim().toUpperCase();
    const sourceFormat = cand.model.format ?? infer3dModelFormat(cand.model.url);
    const baseHit = {
      sku: sku || `(unnamed#${cand.product.id})`,
      productName: cand.productName,
      wooProductId: cand.product.id,
      glbSourceUrl: cand.model.url,
      sourceFormat,
      metaKey: cand.model.metaKey,
    };

    if (!sku) {
      hits.push({ ...baseHit, action: "skipped_no_sku", galleryPreserved: true });
      continue;
    }

    let listing = listingBySku.get(sku) ?? null;
    if (!listing) {
      for (const key of skuLookupKeys(sku)) {
        listing = listingBySku.get(key) ?? null;
        if (listing) break;
      }
    }
    if (!listing) {
      hits.push({ ...baseHit, action: "skipped_no_listing", galleryPreserved: true });
      continue;
    }

    let rawBuf: Buffer;
    try {
      rawBuf = await downloadBytes(cand.model.url);
    } catch (err) {
      hits.push({
        ...baseHit,
        action: "skipped_download",
        error: err instanceof Error ? err.message : String(err),
        galleryPreserved: true,
      });
      continue;
    }

    const normalized = await normalizeModelBytesToGlb({
      bytes: rawBuf,
      format: sourceFormat,
      sourceUrl: cand.model.url,
    });
    if (!normalized.ok) {
      hits.push({
        ...baseHit,
        action: "skipped_normalize",
        error: normalized.error,
        galleryPreserved: true,
      });
      continue;
    }
    const glbBuf = Buffer.from(normalized.glb);

    const glbSha = sha256HexOfBytes(glbBuf);
    const inspect = inspectGlbBytes(glbBuf);
    const fromMeshes = mapMeshNamesToMaterialSlots(inspect.allNames ?? []);
    const harvestedSlots = mergeMaterialSlots(cand.w3dSlots, fromMeshes);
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
        ...baseHit,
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
        ...baseHit,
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
              model_3d_source_format: sourceFormat,
              model_3d_source_url: cand.model.url,
            },
            updated_at: new Date(),
          })
          .where(eq(sku_mappings.global_sku, listing.global_sku));
      }

      hits.push({
        ...baseHit,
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
        ...baseHit,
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
    with3dModels: candidates.length,
    wouldHarvest: hits.filter((h) => h.action === "would_harvest").length,
    harvested: hits.filter((h) => h.action === "harvested").length,
    skippedSameSha: hits.filter((h) => h.action === "skipped_same_sha").length,
    skippedNoListing: hits.filter((h) => h.action === "skipped_no_listing").length,
    skippedNoSku: hits.filter((h) => h.action === "skipped_no_sku").length,
    skippedDownload: hits.filter((h) => h.action === "skipped_download").length,
    skippedNormalize: hits.filter((h) => h.action === "skipped_normalize").length,
    skippedConvert: hits.filter((h) => h.action === "skipped_convert").length,
    errors: hits.filter((h) => h.action === "error").length,
    galleryAlwaysPreserved: hits.every((h) => h.galleryPreserved !== false),
    note:
      "Yardi W3D plugin stores models in meta `_w3d_model_url` (typically .obj). No product named Dover on connected store; swivel chairs are Bravada/Ocean.",
    hits,
  };
  console.log(JSON.stringify(summary, null, 2));
  if (!summary.ok) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

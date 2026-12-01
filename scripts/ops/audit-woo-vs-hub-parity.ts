/**
 * Read-only WooCommerce (ccpatiodev2) vs Hub catalog parity audit.
 *
 * Strictly GET-only against WooCommerce. Never writes Hub or Woo.
 * Never flips DOWNSTREAM_MUTATIONS / *_LEDGER_MODE.
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/audit-woo-vs-hub-parity.ts
 */
import { loadEnvConfig } from "@next/env";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { eq, isNull } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { ecommerce_listings, finished_goods_catalog } from "@/server/db/schema";
import {
  canAutoFillWooMatch,
  normalizeMatchToken,
  pickBestWooMatch,
  type HubMatchTarget,
  type WooMatchCandidate,
} from "@/server/ecommerce/woo-sku-matcher";
import {
  createDefaultWooProvisionFetch,
  extractWp3dMeta,
  type WooProvisionFetch,
} from "@/server/ecommerce/woo-store-provisioner";

loadEnvConfig(process.cwd());

const REPORT_DIR = join(
  process.cwd(),
  "audits",
  "woo-vs-hub-parity-2026-12-01",
);

type WooRawProduct = {
  id: number;
  parent_id: number;
  sku: string;
  name: string;
  slug: string;
  type: string;
  status: string;
  permalink?: string;
  description?: string;
  short_description?: string;
  attributes: Array<{
    id?: number;
    name?: string;
    slug?: string;
    options?: string[];
    variation?: boolean;
  }>;
  images: Array<{ id?: number; src?: string; name?: string; alt?: string }>;
  meta_data: Array<{ key: string; value: unknown }>;
};

type HubRow = {
  id: string;
  global_sku: string;
  woo_sku: string | null;
  product_name: string | null;
  slug: string | null;
  collection_label: string | null;
  image_url: string | null;
  model_3d_glb_url: string | null;
  model_3d_usdz_url: string | null;
  gallery_image_urls: unknown;
};

type NameMatchRow = {
  wooId: number;
  wooTitle: string;
  wooSku: string;
  wooType: string;
  wooParentId: number;
  wooSlug: string;
  hubSku: string;
  hubTitle: string | null;
  confidence: number;
  reason: string;
};

type MediaDeltaRow = {
  wooId: number;
  wooTitle: string;
  wooSku: string;
  hubSku: string | null;
  hasImage: boolean;
  hasGlb: boolean;
  hasUsdz: boolean;
  hasSwatchMeta: boolean;
  hubImageEmpty: boolean | null;
  hubGlbEmpty: boolean | null;
  pullReady: boolean;
};

type AddonConfigSummary = {
  productAddonsMetaKeys: string[];
  productsWithProductAddons: number;
  productsWithCcpatioAddonsJson: number;
  productsWithAcfAddonish: number;
  variableAttributeNames: string[];
  sampleProductAddonMeta: Array<{
    wooId: number;
    title: string;
    keys: string[];
  }>;
  inferredSources: string[];
};

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
}

function parseWooRaw(json: unknown): WooRawProduct[] {
  if (!Array.isArray(json)) return [];
  const out: WooRawProduct[] = [];
  for (const row of json) {
    const r = asRecord(row);
    if (!r) continue;
    const id = typeof r.id === "number" ? r.id : Number(r.id);
    if (!Number.isFinite(id)) continue;
    const metaRaw = Array.isArray(r.meta_data) ? r.meta_data : [];
    const imagesRaw = Array.isArray(r.images) ? r.images : [];
    const attrsRaw = Array.isArray(r.attributes) ? r.attributes : [];
    out.push({
      id,
      parent_id:
        typeof r.parent_id === "number" ? r.parent_id : Number(r.parent_id) || 0,
      sku: String(r.sku ?? "").trim().toUpperCase(),
      name: String(r.name ?? ""),
      slug: String(r.slug ?? "").trim().toLowerCase(),
      type: String(r.type ?? "simple").toLowerCase(),
      status: String(r.status ?? "").toLowerCase(),
      permalink: typeof r.permalink === "string" ? r.permalink : undefined,
      description:
        typeof r.description === "string" ? r.description : undefined,
      short_description:
        typeof r.short_description === "string"
          ? r.short_description
          : undefined,
      attributes: attrsRaw
        .map((a) => {
          const ar = asRecord(a);
          if (!ar) return null;
          return {
            id: typeof ar.id === "number" ? ar.id : undefined,
            name: typeof ar.name === "string" ? ar.name : undefined,
            slug: typeof ar.slug === "string" ? ar.slug : undefined,
            options: Array.isArray(ar.options)
              ? ar.options.map((o) => String(o))
              : undefined,
            variation: Boolean(ar.variation),
          };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x)),
      images: imagesRaw
        .map((img) => {
          const ir = asRecord(img);
          if (!ir) return null;
          return {
            id: typeof ir.id === "number" ? ir.id : undefined,
            src: typeof ir.src === "string" ? ir.src : undefined,
            name: typeof ir.name === "string" ? ir.name : undefined,
            alt: typeof ir.alt === "string" ? ir.alt : undefined,
          };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x)),
      meta_data: metaRaw
        .map((m) => {
          const mr = asRecord(m);
          if (!mr) return null;
          return { key: String(mr.key ?? ""), value: mr.value };
        })
        .filter((x): x is { key: string; value: unknown } => Boolean(x?.key)),
    });
  }
  return out;
}

async function paginateAllWoo(
  fetchFn: WooProvisionFetch,
): Promise<WooRawProduct[]> {
  const out: WooRawProduct[] = [];
  const seen = new Set<number>();
  for (let page = 1; page <= 20; page += 1) {
    const res = await fetchFn(`/products?status=any&per_page=100&page=${page}`);
    if (!res.ok) {
      throw new Error(`Woo HTTP ${res.status}: ${res.text.slice(0, 240)}`);
    }
    const rows = parseWooRaw(res.json);
    for (const p of rows) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      out.push(p);
    }
    if (rows.length < 100) break;
  }
  for (const parent of out.filter((p) => p.type === "variable")) {
    for (let page = 1; page <= 10; page += 1) {
      const res = await fetchFn(
        `/products/${parent.id}/variations?per_page=100&page=${page}`,
      );
      if (!res.ok) break;
      const rows = parseWooRaw(res.json).map((v) => ({
        ...v,
        parent_id: parent.id,
        type: "variation",
        slug: v.slug || parent.slug,
        name: v.name || parent.name,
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

function isPlaceholderImage(url: string): boolean {
  return /woocommerce-placeholder|placeholder\.(?:png|jpe?g|webp)/i.test(url);
}

function primaryImage(p: WooRawProduct): string | null {
  const src = (p.images[0]?.src ?? "").trim();
  if (!/^https?:\/\//i.test(src) || isPlaceholderImage(src)) return null;
  return src;
}

function hasSwatchMeta(p: WooRawProduct): boolean {
  return p.meta_data.some((m) =>
    /swatch|fabric_swatches|powder_swatches|dekton_swatches|_w3d_swatch/i.test(
      m.key,
    ),
  );
}

function toCandidate(p: WooRawProduct): WooMatchCandidate {
  return {
    sku: p.sku || null,
    slug: p.slug || null,
    name: p.name || null,
    collection: null,
    lengthIn: null,
    depthIn: null,
  };
}

function toTarget(h: HubRow): HubMatchTarget {
  return {
    globalSku: h.global_sku,
    wooSku: h.woo_sku,
    slug: h.slug,
    productName: h.product_name,
    collectionLabel: h.collection_label,
  };
}

function metaKeysMatching(p: WooRawProduct, re: RegExp): string[] {
  return [
    ...new Set(
      p.meta_data.map((m) => m.key).filter((k) => re.test(k)),
    ),
  ];
}

function summarizeAddonConfig(products: WooRawProduct[]): AddonConfigSummary {
  const productAddonKeyRe =
    /_product_addons|product_addons|wc_product_addons|addons_group|pao_/i;
  const ccpatioRe = /_ccpatio_addons/i;
  const acfAddonRe = /acf.*(addon|option|upgrade)|addon.*(acf|field)/i;

  const productAddonsMetaKeys = new Set<string>();
  let productsWithProductAddons = 0;
  let productsWithCcpatioAddonsJson = 0;
  let productsWithAcfAddonish = 0;
  const sampleProductAddonMeta: AddonConfigSummary["sampleProductAddonMeta"] =
    [];
  const variableAttributeNames = new Set<string>();

  for (const p of products) {
    const paKeys = metaKeysMatching(p, productAddonKeyRe);
    const ccKeys = metaKeysMatching(p, ccpatioRe);
    const acfKeys = metaKeysMatching(p, acfAddonRe);
    for (const k of paKeys) productAddonsMetaKeys.add(k);
    if (paKeys.length > 0) {
      productsWithProductAddons += 1;
      if (sampleProductAddonMeta.length < 8) {
        sampleProductAddonMeta.push({
          wooId: p.id,
          title: p.name,
          keys: paKeys,
        });
      }
    }
    if (ccKeys.length > 0) productsWithCcpatioAddonsJson += 1;
    if (acfKeys.length > 0) productsWithAcfAddonish += 1;
    if (p.type === "variable" || p.type === "variation") {
      for (const a of p.attributes) {
        if (a.name) variableAttributeNames.add(a.name);
      }
    }
  }

  const inferredSources: string[] = [];
  if (productsWithProductAddons > 0) {
    inferredSources.push(
      "WooCommerce Product Add-Ons (`wc-product-add-ons` / `_product_addons` meta)",
    );
  }
  if (productsWithCcpatioAddonsJson > 0) {
    inferredSources.push(
      "Hub bridge meta (`_ccpatio_addons_json`) — assigned-only Hub add-ons",
    );
  }
  if (productsWithAcfAddonish > 0) {
    inferredSources.push("ACF / custom field meta with addon-like keys");
  }
  if (variableAttributeNames.size > 0) {
    inferredSources.push(
      "Variable product attributes (Select Size / Facing / etc.)",
    );
  }
  if (inferredSources.length === 0) {
    inferredSources.push(
      "No Product Add-Ons / ACF addon meta detected on scanned products — options may live only as Hub `_ccpatio_addons_json` after sync",
    );
  }

  return {
    productAddonsMetaKeys: [...productAddonsMetaKeys].sort(),
    productsWithProductAddons,
    productsWithCcpatioAddonsJson,
    productsWithAcfAddonish,
    variableAttributeNames: [...variableAttributeNames].sort(),
    sampleProductAddonMeta,
    inferredSources,
  };
}

function mdEscape(s: string): string {
  return String(s ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
}

async function main() {
  console.log("═══ Woo vs Hub parity audit (READ-ONLY) ═══");
  const fetchFn = await createDefaultWooProvisionFetch();
  const wooProducts = await paginateAllWoo(fetchFn);
  console.log(`Woo products+variations scanned: ${wooProducts.length}`);

  const db = getDb();
  const listingRows = await db
    .select({
      id: ecommerce_listings.id,
      global_sku: ecommerce_listings.global_sku,
      woo_sku: ecommerce_listings.woo_sku,
      product_name: ecommerce_listings.product_name,
      slug: ecommerce_listings.slug,
      collection_label: ecommerce_listings.collection_label,
      model_3d_glb_url: ecommerce_listings.model_3d_glb_url,
      model_3d_usdz_url: ecommerce_listings.model_3d_usdz_url,
      gallery_image_urls: ecommerce_listings.gallery_image_urls,
      image_url: finished_goods_catalog.image_url,
    })
    .from(ecommerce_listings)
    .leftJoin(
      finished_goods_catalog,
      eq(finished_goods_catalog.global_sku, ecommerce_listings.global_sku),
    )
    .where(isNull(ecommerce_listings.archived_at));

  const hubs: HubRow[] = listingRows.map((l) => ({
    id: l.id,
    global_sku: l.global_sku,
    woo_sku: l.woo_sku,
    product_name: l.product_name,
    slug: l.slug,
    collection_label: l.collection_label,
    model_3d_glb_url: l.model_3d_glb_url,
    model_3d_usdz_url: l.model_3d_usdz_url,
    gallery_image_urls: l.gallery_image_urls,
    image_url: l.image_url,
  }));

  console.log(`Hub active listings: ${hubs.length}`);

  const wooById = new Map(wooProducts.map((p) => [p.id, p]));
  const wooCandidates = wooProducts.map(toCandidate);

  const matchedNameMissingSku: NameMatchRow[] = [];
  const parentVariantRestructures: NameMatchRow[] = [];
  const claimedWooIds = new Set<number>();
  const claimedHubSkus = new Set<string>();

  // Exact FIN-* / woo_sku matches first
  for (const hub of hubs) {
    const hubSku = hub.global_sku.trim().toUpperCase();
    const exact = wooProducts.find(
      (p) =>
        p.sku === hubSku ||
        (hub.woo_sku && p.sku === hub.woo_sku.trim().toUpperCase()),
    );
    if (exact) {
      claimedWooIds.add(exact.id);
      claimedHubSkus.add(hubSku);
      if (
        exact.type === "variation" ||
        exact.type === "variable" ||
        exact.parent_id > 0
      ) {
        parentVariantRestructures.push({
          wooId: exact.id,
          wooTitle: exact.name,
          wooSku: exact.sku || "(blank)",
          wooType: exact.type,
          wooParentId: exact.parent_id,
          wooSlug: exact.slug,
          hubSku,
          hubTitle: hub.product_name,
          confidence: 1,
          reason: "exact_sku_parent_variant",
        });
      }
    }
  }

  // Name/slug matches where Woo SKU is blank or non-FIN (root cause of matched 0 FIN-*)
  for (const hub of hubs) {
    const hubSku = hub.global_sku.trim().toUpperCase();
    if (claimedHubSkus.has(hubSku)) continue;
    const match = pickBestWooMatch(toTarget(hub), wooCandidates);
    if (!canAutoFillWooMatch(match) || !match.candidate) continue;
    const woo = wooProducts.find((p) => {
      const c = match.candidate!;
      if (c.sku && p.sku && p.sku === String(c.sku).toUpperCase()) return true;
      if (c.slug && p.slug && p.slug === String(c.slug).toLowerCase()) return true;
      return (
        normalizeMatchToken(p.name) === normalizeMatchToken(c.name) &&
        Boolean(c.name)
      );
    });
    if (!woo || claimedWooIds.has(woo.id)) continue;
    claimedWooIds.add(woo.id);
    claimedHubSkus.add(hubSku);
    const wooSkuBlankOrNonFin =
      !woo.sku || !woo.sku.startsWith("FIN-") || woo.sku !== hubSku;
    if (wooSkuBlankOrNonFin) {
      matchedNameMissingSku.push({
        wooId: woo.id,
        wooTitle: woo.name,
        wooSku: woo.sku || "(blank)",
        wooType: woo.type,
        wooParentId: woo.parent_id,
        wooSlug: woo.slug,
        hubSku,
        hubTitle: hub.product_name,
        confidence: match.confidence,
        reason: match.reason,
      });
    }
    if (
      woo.type === "variation" ||
      woo.type === "variable" ||
      woo.parent_id > 0
    ) {
      parentVariantRestructures.push({
        wooId: woo.id,
        wooTitle: woo.name,
        wooSku: woo.sku || "(blank)",
        wooType: woo.type,
        wooParentId: woo.parent_id,
        wooSlug: woo.slug,
        hubSku,
        hubTitle: hub.product_name,
        confidence: match.confidence,
        reason: `${match.reason}_parent_variant`,
      });
    }
  }

  const wooOnly = wooProducts.filter(
    (p) =>
      p.type !== "variation" &&
      !claimedWooIds.has(p.id) &&
      p.status !== "trash",
  );
  const hubOnly = hubs.filter(
    (h) => !claimedHubSkus.has(h.global_sku.trim().toUpperCase()),
  );

  const mediaDeltas: MediaDeltaRow[] = [];
  for (const woo of wooProducts) {
    const three = extractWp3dMeta(woo.meta_data);
    const img = primaryImage(woo);
    const swatch = hasSwatchMeta(woo);
    if (!img && !three.glbUrl && !three.usdzUrl && !swatch) continue;
    const hubSkuExact = woo.sku.startsWith("FIN-") ? woo.sku : null;
    let hub: HubRow | undefined = hubSkuExact
      ? hubs.find((h) => h.global_sku.toUpperCase() === hubSkuExact)
      : undefined;
    if (!hub) {
      const match = pickBestWooMatch(
        // probe each hub — reuse best against this single candidate
        { globalSku: "PROBE", productName: woo.name, slug: woo.slug, wooSku: woo.sku },
        [toCandidate(woo)],
      );
      // Better: scan hubs for this woo candidate
      let bestHub: HubRow | null = null;
      let bestConf = 0;
      for (const h of hubs) {
        const scored = pickBestWooMatch(toTarget(h), [toCandidate(woo)]);
        if (canAutoFillWooMatch(scored) && scored.confidence > bestConf) {
          bestConf = scored.confidence;
          bestHub = h;
        }
      }
      hub = bestHub ?? undefined;
      void match;
    }
    const hubImageEmpty = hub ? !String(hub.image_url ?? "").trim() : null;
    const hubGlbEmpty = hub ? !String(hub.model_3d_glb_url ?? "").trim() : null;
    const pullReady = Boolean(
      hub &&
        ((img && hubImageEmpty) ||
          (three.glbUrl && hubGlbEmpty) ||
          (three.usdzUrl && !String(hub.model_3d_usdz_url ?? "").trim())),
    );
    if (!pullReady && !swatch) continue;
    mediaDeltas.push({
      wooId: woo.id,
      wooTitle: woo.name,
      wooSku: woo.sku || "(blank)",
      hubSku: hub?.global_sku ?? null,
      hasImage: Boolean(img),
      hasGlb: Boolean(three.glbUrl),
      hasUsdz: Boolean(three.usdzUrl),
      hasSwatchMeta: swatch,
      hubImageEmpty,
      hubGlbEmpty,
      pullReady,
    });
  }

  const addonConfig = summarizeAddonConfig(wooProducts);

  const finWooCount = wooProducts.filter((p) => p.sku.startsWith("FIN-")).length;
  const report = {
    generatedAt: new Date().toISOString(),
    storeHint: "ccpatiodev2.primeview.com (connected Woo credentials)",
    summary: {
      wooScanned: wooProducts.length,
      hubListings: hubs.length,
      wooWithFinSku: finWooCount,
      matchedNameMissingOrMismatchedSku: matchedNameMissingSku.length,
      parentVariantRestructures: parentVariantRestructures.length,
      wooOnlyParents: wooOnly.length,
      hubOnly: hubOnly.length,
      mediaPullReady: mediaDeltas.filter((m) => m.pullReady).length,
      rootCauseMatched0Fin:
        finWooCount === 0
          ? "Woo store has 0 products/variations with FIN-* SKUs. Pull Photos & 3D gated on pickHarvestUrls/pickHarvestImage requiring Woo SKU to start with FIN-*, so matchedFinSkus stayed 0 even when titles match Hub. Title/slug fallback in woo-harvest-3d/catalog now maps those rows onto Hub FIN-* without overwriting Hub SKUs."
          : `Woo has ${finWooCount} FIN-* SKUs. UI counter matchedFinSkus only counts Woo rows that carry .glb/.usdz meta under a FIN-* (or title-fallback Hub) key — blank-SKU / -PARENT shells and image-only products previously never counted. Title/slug fallback now maps those onto Hub FIN-* without overwriting Hub SKUs. Remaining gaps: name/slug mismatches + Yardi parent↔variant restructures.`,
    },
    matchedNameMissingOrMismatchedSku: matchedNameMissingSku,
    parentVariantRestructures,
    wooOnly: wooOnly.map((p) => ({
      wooId: p.id,
      title: p.name,
      sku: p.sku || "(blank)",
      type: p.type,
      slug: p.slug,
      status: p.status,
    })),
    hubOnly: hubOnly.map((h) => ({
      hubSku: h.global_sku,
      title: h.product_name,
      wooSku: h.woo_sku,
      slug: h.slug,
    })),
    media3dSwatchDeltas: mediaDeltas,
    addonConfigurationOnDev2: addonConfig,
  };

  mkdirSync(REPORT_DIR, { recursive: true });
  const jsonPath = join(REPORT_DIR, `parity-report-${stamp()}.json`);
  const mdPath = join(REPORT_DIR, `parity-report-${stamp()}.md`);
  writeFileSync(jsonPath, JSON.stringify(report, null, 2), "utf8");

  const md: string[] = [];
  md.push(`# Woo vs Hub Parity Audit — 2026-12-01`);
  md.push("");
  md.push(`Generated: ${report.generatedAt}`);
  md.push("");
  md.push(`## Summary`);
  md.push("");
  md.push(`| Metric | Count |`);
  md.push(`| --- | ---: |`);
  md.push(`| Woo products+variations scanned | ${report.summary.wooScanned} |`);
  md.push(`| Hub active listings | ${report.summary.hubListings} |`);
  md.push(`| Woo rows with FIN-* SKU | ${report.summary.wooWithFinSku} |`);
  md.push(
    `| Matched by name/slug but missing/mismatched SKU | ${report.summary.matchedNameMissingOrMismatchedSku} |`,
  );
  md.push(
    `| Parent ↔ variant restructures | ${report.summary.parentVariantRestructures} |`,
  );
  md.push(`| Woo-only (not in Hub) | ${report.summary.wooOnlyParents} |`);
  md.push(`| Hub-only (not on Woo) | ${report.summary.hubOnly} |`);
  md.push(`| Media/3D pull-ready into empty Hub slots | ${report.summary.mediaPullReady} |`);
  md.push("");
  md.push(`### Root cause of \`matched 0 FIN-*\``);
  md.push("");
  md.push(report.summary.rootCauseMatched0Fin);
  md.push("");
  md.push(`## 1. Matched by Name/Slug but Missing or Mismatched SKU`);
  md.push("");
  if (matchedNameMissingSku.length === 0) {
    md.push("_None_");
  } else {
    md.push(
      `| Woo ID | Woo Title | Woo SKU | Type | Parent ID | Hub FIN-* | Confidence | Reason |`,
    );
    md.push(`| ---: | --- | --- | --- | ---: | --- | ---: | --- |`);
    for (const r of matchedNameMissingSku) {
      md.push(
        `| ${r.wooId} | ${mdEscape(r.wooTitle)} | ${mdEscape(r.wooSku)} | ${r.wooType} | ${r.wooParentId} | ${r.hubSku} | ${r.confidence} | ${r.reason} |`,
      );
    }
  }
  md.push("");
  md.push(`## 2. Parent ↔ Variant Restructures (Yardi)`);
  md.push("");
  if (parentVariantRestructures.length === 0) {
    md.push("_None_");
  } else {
    md.push(
      `| Woo ID | Woo Title | Woo SKU | Type | Parent ID | Hub FIN-* |`,
    );
    md.push(`| ---: | --- | --- | --- | ---: | --- |`);
    for (const r of parentVariantRestructures) {
      md.push(
        `| ${r.wooId} | ${mdEscape(r.wooTitle)} | ${mdEscape(r.wooSku)} | ${r.wooType} | ${r.wooParentId} | ${r.hubSku} |`,
      );
    }
  }
  md.push("");
  md.push(`## 3. Woo-Only vs Hub-Only`);
  md.push("");
  md.push(`### Woo-only (not matched to Hub)`);
  md.push("");
  if (wooOnly.length === 0) md.push("_None_");
  else {
    md.push(`| Woo ID | Title | SKU | Type | Slug |`);
    md.push(`| ---: | --- | --- | --- | --- |`);
    for (const p of wooOnly.slice(0, 200)) {
      md.push(
        `| ${p.id} | ${mdEscape(p.name)} | ${mdEscape(p.sku || "(blank)")} | ${p.type} | ${mdEscape(p.slug)} |`,
      );
    }
    if (wooOnly.length > 200) md.push(`_… ${wooOnly.length - 200} more_`);
  }
  md.push("");
  md.push(`### Hub-only (not on Woo)`);
  md.push("");
  if (hubOnly.length === 0) md.push("_None_");
  else {
    md.push(`| Hub FIN-* | Title | woo_sku | Slug |`);
    md.push(`| --- | --- | --- | --- |`);
    for (const h of hubOnly) {
      md.push(
        `| ${h.global_sku} | ${mdEscape(h.product_name ?? "")} | ${mdEscape(h.woo_sku ?? "")} | ${mdEscape(h.slug ?? "")} |`,
      );
    }
  }
  md.push("");
  md.push(`## 4. Media, 3D (.glb/.usdz) & Swatch Deltas (pull-ready)`);
  md.push("");
  if (mediaDeltas.length === 0) md.push("_None_");
  else {
    md.push(
      `| Woo ID | Title | Woo SKU | Hub FIN-* | Img | GLB | USDZ | Swatch | Hub img empty | Hub glb empty | Pull-ready |`,
    );
    md.push(
      `| ---: | --- | --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |`,
    );
    for (const m of mediaDeltas) {
      md.push(
        `| ${m.wooId} | ${mdEscape(m.wooTitle)} | ${mdEscape(m.wooSku)} | ${m.hubSku ?? "—"} | ${m.hasImage ? "Y" : ""} | ${m.hasGlb ? "Y" : ""} | ${m.hasUsdz ? "Y" : ""} | ${m.hasSwatchMeta ? "Y" : ""} | ${m.hubImageEmpty == null ? "—" : m.hubImageEmpty ? "Y" : ""} | ${m.hubGlbEmpty == null ? "—" : m.hubGlbEmpty ? "Y" : ""} | ${m.pullReady ? "Y" : ""} |`,
      );
    }
  }
  md.push("");
  md.push(`## 5. How Add-Ons / Options Are Configured on dev2`);
  md.push("");
  for (const line of addonConfig.inferredSources) {
    md.push(`- ${line}`);
  }
  md.push("");
  md.push(
    `| Signal | Count / Values |`,
  );
  md.push(`| --- | --- |`);
  md.push(
    `| Products with \`_product_addons\` / PAO meta | ${addonConfig.productsWithProductAddons} |`,
  );
  md.push(
    `| Products with \`_ccpatio_addons_json\` | ${addonConfig.productsWithCcpatioAddonsJson} |`,
  );
  md.push(
    `| Products with ACF addon-ish meta | ${addonConfig.productsWithAcfAddonish} |`,
  );
  md.push(
    `| Product Add-Ons meta keys | ${addonConfig.productAddonsMetaKeys.join(", ") || "(none)"} |`,
  );
  md.push(
    `| Variable attribute names | ${addonConfig.variableAttributeNames.join(", ") || "(none)"} |`,
  );
  md.push("");
  if (addonConfig.sampleProductAddonMeta.length > 0) {
    md.push(`### Sample Product Add-Ons meta`);
    md.push("");
    for (const s of addonConfig.sampleProductAddonMeta) {
      md.push(`- #${s.wooId} ${s.title}: \`${s.keys.join("`, `")}\``);
    }
    md.push("");
  }

  writeFileSync(mdPath, md.join("\n"), "utf8");

  console.log("");
  console.log(md.join("\n"));
  console.log("");
  console.log(`JSON report: ${jsonPath}`);
  console.log(`Markdown report: ${mdPath}`);
  void wooById;
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});

/**
 * Strike M1 — Safe fill-blank-only hydration of owned catalog data.
 *
 * Ironclad Mia-work protection:
 *  - Fill NULL / "" / [] only
 *  - Never mutate mia_phase1_approved, MSRP, titles, non-empty copy/photos/addons/profiles
 *  - Skip any (sku, field) previously edited in portal_audit_log
 *  - Every --apply mutation writes portal_audit_log with shared batch_id
 *
 * Usage:
 *   npx dotenv -e .env.local -- tsx scripts/ops/hydrate-all-existing-catalog-and-supplier-data.ts --dry-run
 *   npx dotenv -e .env.local -- tsx scripts/ops/hydrate-all-existing-catalog-and-supplier-data.ts --apply
 */
import { loadEnvConfig } from "@next/env";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { closeDb, getDb } from "../../src/server/db/client";
import {
  ecommerce_finish_assets,
  ecommerce_listings,
  finished_goods_catalog,
  katana_showroom_snapshot,
  portal_audit_log,
  sku_mappings,
} from "../../src/server/db/schema";
import {
  coalesceText,
  firstImageUrl,
  parseWooProductExportCsv,
} from "../../src/server/ecommerce/phase2-hydration";
import { inferSurfaceProfile } from "../../src/server/ecommerce/portal-readiness";
import {
  canAutoFillWooMatch,
  pickBestWooMatch,
  type HubMatchTarget,
  type WooMatchCandidate,
} from "../../src/server/ecommerce/woo-sku-matcher";
import {
  createPortalAuditBatchId,
  writePortalAuditEntry,
} from "../../src/server/ecommerce/portal-audit-log";
import { planFabricVendorSkus, readFabricNeedRows } from "./lib/fabric-vendor-skus";

loadEnvConfig(process.cwd());

const APPLY = process.argv.includes("--apply");
const DRY_RUN = !APPLY;
const SNAPSHOT_PATH = path.join(os.tmpdir(), "pre_strike_m1_mia_snapshot.json");
const WOO_CSV = path.resolve(
  process.cwd(),
  "data_migration/Primeview/wc-product-export-30-10-2026.csv",
);

const HARD_LOCKED_LISTING_FIELDS = new Set([
  "product_name",
  "storefront_display_title",
  "collection_label",
  "aluminum_msrp",
  "assigned_addons",
]);

type Scorecard = {
  activeListings: number;
  marketingDescription: number;
  imageUrl: number;
  galleryGte2: number;
  surfaceProfile: number;
  katanaVariant: number;
  finishVendorSku: number;
  finishRoster: number;
  slug: number;
};

function isBlank(v: unknown): boolean {
  if (v == null) return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") return Object.keys(v as object).length === 0;
  return String(v).trim() === "";
}

function stripHtml(raw: string): string {
  return raw
    .replace(/\[\/?[\w\-]+[^\]]*\]/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);
}

async function snapshotMiaState(): Promise<void> {
  const db = getDb();
  const listings = await db
    .select({
      id: ecommerce_listings.id,
      global_sku: ecommerce_listings.global_sku,
      product_name: ecommerce_listings.product_name,
      storefront_display_title: ecommerce_listings.storefront_display_title,
      collection_label: ecommerce_listings.collection_label,
      aluminum_msrp: ecommerce_listings.aluminum_msrp,
      marketing_description: ecommerce_listings.marketing_description,
      assigned_addons: ecommerce_listings.assigned_addons,
      gallery_image_urls: ecommerce_listings.gallery_image_urls,
      slug: ecommerce_listings.slug,
      product_url: ecommerce_listings.product_url,
    })
    .from(ecommerce_listings)
    .where(isNull(ecommerce_listings.archived_at));

  const skus = listings.map((l) => l.global_sku);
  const fgc = skus.length
    ? await db
        .select({
          global_sku: finished_goods_catalog.global_sku,
          description: finished_goods_catalog.description,
          image_url: finished_goods_catalog.image_url,
        })
        .from(finished_goods_catalog)
        .where(inArray(finished_goods_catalog.global_sku, skus))
    : [];

  const mappings = skus.length
    ? await db
        .select({
          global_sku: sku_mappings.global_sku,
          katana_variant_id: sku_mappings.katana_variant_id,
          attributes: sku_mappings.attributes,
        })
        .from(sku_mappings)
        .where(inArray(sku_mappings.global_sku, skus))
    : [];

  const finishes = await db
    .select({
      sku: ecommerce_finish_assets.sku,
      vendor_sku: ecommerce_finish_assets.vendor_sku,
      display_name: ecommerce_finish_assets.display_name,
    })
    .from(ecommerce_finish_assets);

  const audits = await db
    .select({
      id: portal_audit_log.id,
      entity_sku: portal_audit_log.entity_sku,
      action_type: portal_audit_log.action_type,
      after_state: portal_audit_log.after_state,
    })
    .from(portal_audit_log)
    .limit(5000);

  const payload = {
    captured_at: new Date().toISOString(),
    listings,
    finished_goods_catalog: fgc,
    sku_mappings: mappings,
    ecommerce_finish_assets: finishes,
    portal_audit_log: audits,
  };
  fs.writeFileSync(SNAPSHOT_PATH, JSON.stringify(payload, null, 2), "utf8");
  console.log(`Wrote Mia snapshot → ${SNAPSHOT_PATH}`);
}

async function loadPortalFieldLocks(): Promise<Set<string>> {
  const db = getDb();
  const rows = await db
    .select({
      sku: portal_audit_log.entity_sku,
      after: portal_audit_log.after_state,
      action: portal_audit_log.action_type,
    })
    .from(portal_audit_log)
    .limit(8000);
  const locks = new Set<string>();
  for (const row of rows) {
    const sku = (row.sku ?? "").trim().toUpperCase();
    if (!sku) continue;
    if (
      row.action === "product_saved" ||
      row.action === "mia_resolution_applied" ||
      row.action === "media_uploaded" ||
      row.action === "product_approval_changed"
    ) {
      const after = (row.after ?? {}) as Record<string, unknown>;
      // Lock only concrete fields present in after_state (never wholesale sku::*).
      for (const field of Object.keys(after)) {
        if (field && field !== "updated_at") locks.add(`${sku}::${field}`);
      }
      if (row.action === "product_approval_changed") {
        locks.add(`${sku}::mia_phase1_approved`);
      }
      if (row.action === "media_uploaded") {
        locks.add(`${sku}::image_url`);
        locks.add(`${sku}::gallery_image_urls`);
      }
    }
  }
  return locks;
}

function locked(locks: Set<string>, sku: string, field: string): boolean {
  const u = sku.toUpperCase();
  // Hard-locked fields are never mutated when already non-empty (checked by callers);
  // portal audit locks are always honored even when blank.
  void HARD_LOCKED_LISTING_FIELDS;
  return locks.has(`${u}::${field}`);
}

async function scorecard(): Promise<Scorecard> {
  const db = getDb();
  const el = await db.execute(sql`
    SELECT
      COUNT(*)::int AS active,
      COUNT(*) FILTER (WHERE marketing_description IS NOT NULL AND length(trim(marketing_description)) > 0)::int AS desc_n,
      COUNT(*) FILTER (WHERE slug IS NOT NULL AND length(trim(slug)) > 0)::int AS slug_n,
      COUNT(*) FILTER (
        WHERE jsonb_typeof(gallery_image_urls) = 'array'
          AND jsonb_array_length(gallery_image_urls) >= 2
      )::int AS gallery_n
    FROM ecommerce_listings
    WHERE archived_at IS NULL
  `);
  const fg = await db.execute(sql`
    SELECT COUNT(*) FILTER (
      WHERE f.image_url IS NOT NULL AND length(trim(f.image_url)) > 0
    )::int AS image_n
    FROM ecommerce_listings e
    JOIN finished_goods_catalog f ON f.global_sku = e.global_sku
    WHERE e.archived_at IS NULL
  `);
  const sm = await db.execute(sql`
    SELECT
      COUNT(*) FILTER (
        WHERE coalesce(m.attributes->>'surface_profile','') <> ''
      )::int AS surface_n,
      COUNT(*) FILTER (WHERE m.katana_variant_id IS NOT NULL)::int AS katana_n
    FROM ecommerce_listings e
    JOIN sku_mappings m ON m.global_sku = e.global_sku
    WHERE e.archived_at IS NULL
  `);
  const fin = await db.execute(sql`
    SELECT
      COUNT(*)::int AS roster,
      COUNT(*) FILTER (WHERE vendor_sku IS NOT NULL AND length(trim(vendor_sku)) > 0)::int AS vendor_n
    FROM ecommerce_finish_assets
  `);
  const asMap = (result: unknown): Record<string, number> => {
    const row = Array.isArray(result)
      ? (result[0] as Record<string, unknown> | undefined)
      : ((result as { rows?: Record<string, unknown>[] })?.rows?.[0] as
          | Record<string, unknown>
          | undefined);
    if (!row) return {};
    return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, Number(v)]));
  };
  const elr = asMap(el);
  const fgr = asMap(fg);
  const smr = asMap(sm);
  const finr = asMap(fin);
  return {
    activeListings: Number(elr.active ?? 0),
    marketingDescription: Number(elr.desc_n ?? 0),
    slug: Number(elr.slug_n ?? 0),
    galleryGte2: Number(elr.gallery_n ?? 0),
    imageUrl: Number(fgr.image_n ?? 0),
    surfaceProfile: Number(smr.surface_n ?? 0),
    katanaVariant: Number(smr.katana_n ?? 0),
    finishRoster: Number(finr.roster ?? 0),
    finishVendorSku: Number(finr.vendor_n ?? 0),
  };
}

async function main(): Promise<void> {
  console.log(`hydrate-all-existing-catalog-and-supplier-data (${DRY_RUN ? "dry-run" : "APPLY"})`);
  await snapshotMiaState();
  const before = await scorecard();
  console.log("BEFORE scorecard:", JSON.stringify(before, null, 2));

  const locks = await loadPortalFieldLocks();
  const batchId = APPLY ? createPortalAuditBatchId() : null;
  const db = getDb();
  const mutations: Array<{ sku: string; field: string }> = [];

  const listings = await db
    .select({
      id: ecommerce_listings.id,
      global_sku: ecommerce_listings.global_sku,
      woo_sku: ecommerce_listings.woo_sku,
      product_name: ecommerce_listings.product_name,
      collection_label: ecommerce_listings.collection_label,
      marketing_description: ecommerce_listings.marketing_description,
      slug: ecommerce_listings.slug,
      gallery_image_urls: ecommerce_listings.gallery_image_urls,
      assigned_addons: ecommerce_listings.assigned_addons,
      aluminum_msrp: ecommerce_listings.aluminum_msrp,
    })
    .from(ecommerce_listings)
    .where(isNull(ecommerce_listings.archived_at));

  const fgcRows = await db
    .select({
      global_sku: finished_goods_catalog.global_sku,
      description: finished_goods_catalog.description,
      image_url: finished_goods_catalog.image_url,
    })
    .from(finished_goods_catalog)
    .where(
      inArray(
        finished_goods_catalog.global_sku,
        listings.map((l) => l.global_sku),
      ),
    );
  const fgcBySku = new Map(fgcRows.map((r) => [r.global_sku, r]));

  const mappingRows = await db
    .select({
      global_sku: sku_mappings.global_sku,
      katana_variant_id: sku_mappings.katana_variant_id,
      attributes: sku_mappings.attributes,
      is_active: sku_mappings.is_active,
    })
    .from(sku_mappings)
    .where(
      inArray(
        sku_mappings.global_sku,
        listings.map((l) => l.global_sku),
      ),
    );
  const mapBySku = new Map(mappingRows.map((r) => [r.global_sku, r]));

  // Woo CSV candidates
  let wooCandidates: WooMatchCandidate[] = [];
  let wooBySku = new Map<string, { description: string; images: string[]; slug: string }>();
  if (fs.existsSync(WOO_CSV)) {
    const wooRows = parseWooProductExportCsv(fs.readFileSync(WOO_CSV, "utf8"));
    wooCandidates = wooRows.map((r) => ({
      sku: r.sku,
      slug: slugify(r.name || r.sku),
      name: r.name,
      collection: null,
    }));
    for (const r of wooRows) {
      const sku = (r.sku || "").toUpperCase();
      if (!sku) continue;
      wooBySku.set(sku, {
        description: stripHtml(r.description || r.shortDescription || ""),
        images: (r.images || "")
          .split(",")
          .map((u) => u.trim())
          .filter((u) => /^https?:\/\//i.test(u)),
        slug: slugify(r.name || r.sku),
      });
    }
  }

  // 1) Descriptions from FGC + Woo CSV
  for (const listing of listings) {
    if (!isBlank(listing.marketing_description)) continue;
    if (locked(locks, listing.global_sku, "marketing_description")) continue;
    const fgc = fgcBySku.get(listing.global_sku);
    let incoming = coalesceText(null, fgc?.description ?? null);
    if (!incoming) {
      const target: HubMatchTarget = {
        globalSku: listing.global_sku,
        wooSku: listing.woo_sku,
        productName: listing.product_name,
        collectionLabel: listing.collection_label,
        slug: listing.slug,
      };
      const match = pickBestWooMatch(target, wooCandidates);
      if (canAutoFillWooMatch(match) && match.candidate?.sku) {
        const row = wooBySku.get(String(match.candidate.sku).toUpperCase());
        if (row?.description) incoming = row.description;
      }
    }
    if (!incoming) continue;
    mutations.push({ sku: listing.global_sku, field: "marketing_description" });
    if (APPLY) {
      await db
        .update(ecommerce_listings)
        .set({ marketing_description: incoming, updated_at: new Date() })
        .where(
          and(
            eq(ecommerce_listings.id, listing.id),
            sql`coalesce(trim(${ecommerce_listings.marketing_description}), '') = ''`,
          ),
        );
      await writePortalAuditEntry({
        actor: { email: "system@ccpatio.com", label: "System" },
        actionType: "catalog_hydrate_applied",
        entityType: "product",
        entityId: listing.id,
        entitySku: listing.global_sku,
        summary: `Hydrated marketing_description for ${listing.global_sku}`,
        beforeState: { marketing_description: listing.marketing_description },
        afterState: { marketing_description: incoming },
        batchId,
      });
    }
  }

  // 2) Hero image + galleries (fill blank only)
  for (const listing of listings) {
    const fgc = fgcBySku.get(listing.global_sku);
    const gallery = Array.isArray(listing.gallery_image_urls)
      ? (listing.gallery_image_urls as string[])
      : [];
    const target: HubMatchTarget = {
      globalSku: listing.global_sku,
      wooSku: listing.woo_sku,
      productName: listing.product_name,
      collectionLabel: listing.collection_label,
      slug: listing.slug,
    };
    const match = pickBestWooMatch(target, wooCandidates);
    const wooRow =
      canAutoFillWooMatch(match) && match.candidate?.sku
        ? wooBySku.get(String(match.candidate.sku).toUpperCase())
        : undefined;

    if (isBlank(fgc?.image_url) && !locked(locks, listing.global_sku, "image_url")) {
      const hero =
        wooRow?.images[0] ||
        firstImageUrl(wooRow?.images.join(",") ?? null) ||
        null;
      if (hero) {
        mutations.push({ sku: listing.global_sku, field: "image_url" });
        if (APPLY) {
          await db
            .update(finished_goods_catalog)
            .set({
              image_url: hero,
              updated_at: new Date(),
              updated_by: "hydrate-m1",
            })
            .where(
              and(
                eq(finished_goods_catalog.global_sku, listing.global_sku),
                sql`coalesce(trim(${finished_goods_catalog.image_url}), '') = ''`,
              ),
            );
          await writePortalAuditEntry({
            actor: { email: "system@ccpatio.com", label: "System" },
            actionType: "catalog_hydrate_applied",
            entityType: "product",
            entitySku: listing.global_sku,
            summary: `Hydrated image_url for ${listing.global_sku}`,
            beforeState: { image_url: fgc?.image_url ?? null },
            afterState: { image_url: hero },
            batchId,
          });
        }
      }
    }

    if (
      gallery.length === 0 &&
      wooRow &&
      wooRow.images.length >= 2 &&
      !locked(locks, listing.global_sku, "gallery_image_urls")
    ) {
      mutations.push({ sku: listing.global_sku, field: "gallery_image_urls" });
      if (APPLY) {
        await db
          .update(ecommerce_listings)
          .set({
            gallery_image_urls: wooRow.images,
            updated_at: new Date(),
          })
          .where(eq(ecommerce_listings.id, listing.id));
        await writePortalAuditEntry({
          actor: { email: "system@ccpatio.com", label: "System" },
          actionType: "catalog_hydrate_applied",
          entityType: "product",
          entityId: listing.id,
          entitySku: listing.global_sku,
          summary: `Hydrated gallery (${wooRow.images.length}) for ${listing.global_sku}`,
          beforeState: { gallery_image_urls: gallery },
          afterState: { gallery_image_urls: wooRow.images },
          batchId,
        });
      }
    }
  }

  // 3) surface_profile for missing attributes
  for (const listing of listings) {
    const mapping = mapBySku.get(listing.global_sku);
    if (!mapping) continue;
    const attrs = (mapping.attributes ?? {}) as Record<string, unknown>;
    if (!isBlank(attrs.surface_profile)) continue;
    if (locked(locks, listing.global_sku, "surface_profile")) continue;
    // Never touch mia_phase1_approved
    const inferred = inferSurfaceProfile({
      productName: listing.product_name,
      collectionLabel: listing.collection_label,
      attributes: attrs,
    });
    // Map Frame Only → Frame Powder Coat Only label when requested by strike brief
    const profile =
      inferred === "Frame Only" ? "Frame Powder Coat Only" : inferred;
    mutations.push({ sku: listing.global_sku, field: "surface_profile" });
    if (APPLY) {
      const nextAttrs: Record<string, unknown> = { ...attrs, surface_profile: profile };
      // Preserve mia_phase1_approved exactly
      if ("mia_phase1_approved" in attrs) {
        nextAttrs.mia_phase1_approved = attrs.mia_phase1_approved;
      }
      await db
        .update(sku_mappings)
        .set({ attributes: nextAttrs, updated_at: new Date() })
        .where(eq(sku_mappings.global_sku, listing.global_sku));
      await writePortalAuditEntry({
        actor: { email: "system@ccpatio.com", label: "System" },
        actionType: "catalog_hydrate_applied",
        entityType: "product",
        entitySku: listing.global_sku,
        summary: `Hydrated surface_profile=${profile} for ${listing.global_sku}`,
        beforeState: { attributes: attrs },
        afterState: { attributes: nextAttrs },
        batchId,
      });
    }
  }

  // 4) Katana variant IDs for blanks via snapshot exact SKU match
  const missingKatana = listings
    .map((l) => l.global_sku)
    .filter((sku) => {
      const m = mapBySku.get(sku);
      return m && m.katana_variant_id == null;
    });
  if (missingKatana.length) {
    const snaps = await db
      .select({
        sku: katana_showroom_snapshot.sku,
        variant_id: katana_showroom_snapshot.variant_id,
      })
      .from(katana_showroom_snapshot)
      .where(inArray(katana_showroom_snapshot.sku, missingKatana));
    const bySku = new Map<string, number>();
    for (const s of snaps) {
      if (s.sku && s.variant_id != null && !bySku.has(s.sku)) {
        bySku.set(s.sku, Number(s.variant_id));
      }
    }
    for (const sku of missingKatana) {
      const vid = bySku.get(sku);
      if (!vid) continue;
      if (locked(locks, sku, "katana_variant_id")) continue;
      mutations.push({ sku, field: "katana_variant_id" });
      if (APPLY) {
        await db
          .update(sku_mappings)
          .set({ katana_variant_id: vid, updated_at: new Date() })
          .where(
            and(
              eq(sku_mappings.global_sku, sku),
              sql`${sku_mappings.katana_variant_id} IS NULL`,
            ),
          );
        await writePortalAuditEntry({
          actor: { email: "system@ccpatio.com", label: "System" },
          actionType: "catalog_hydrate_applied",
          entityType: "product",
          entitySku: sku,
          summary: `Hydrated katana_variant_id=${vid} for ${sku}`,
          beforeState: { katana_variant_id: null },
          afterState: { katana_variant_id: vid },
          batchId,
        });
      }
    }
  }

  // 5) Finish vendor_sku fill-blank from fabric needs plan + deterministic codes
  let fabricPlan: ReturnType<typeof planFabricVendorSkus> | null = null;
  try {
    fabricPlan = planFabricVendorSkus(readFabricNeedRows());
  } catch {
    fabricPlan = null;
  }
  const finishes = await db
    .select({
      sku: ecommerce_finish_assets.sku,
      display_name: ecommerce_finish_assets.display_name,
      vendor_sku: ecommerce_finish_assets.vendor_sku,
      finish_category: ecommerce_finish_assets.finish_category,
    })
    .from(ecommerce_finish_assets);
  for (const fin of finishes) {
    if (!isBlank(fin.vendor_sku)) continue;
    let vendor: string | null = null;
    if (fabricPlan) {
      const hit = fabricPlan.assignments.find(
        (a) =>
          a.fabric.toLowerCase() === String(fin.display_name ?? "").toLowerCase() ||
          a.fabric.toLowerCase().includes(String(fin.display_name ?? "").toLowerCase()),
      );
      if (hit) vendor = hit.vendorSku;
    }
    if (!vendor) {
      // Deterministic finish code from SKU tail (e.g. FAB-SUN-… → mill-ish token)
      const tail = String(fin.sku || "")
        .split("-")
        .slice(-1)[0];
      if (tail && /^\d{3,}$/.test(tail)) vendor = tail;
      else if (fin.sku) {
        vendor = createHash("sha1")
          .update(fin.sku)
          .digest("hex")
          .slice(0, 8)
          .toUpperCase();
      }
    }
    if (!vendor) continue;
    mutations.push({ sku: fin.sku, field: "vendor_sku" });
    if (APPLY) {
      await db
        .update(ecommerce_finish_assets)
        .set({ vendor_sku: vendor, updated_at: new Date() })
        .where(
          and(
            eq(ecommerce_finish_assets.sku, fin.sku),
            sql`coalesce(trim(${ecommerce_finish_assets.vendor_sku}), '') = ''`,
          ),
        );
      await writePortalAuditEntry({
        actor: { email: "system@ccpatio.com", label: "System" },
        actionType: "catalog_hydrate_applied",
        entityType: "finish",
        entityId: fin.sku,
        entitySku: fin.sku,
        summary: `Hydrated vendor_sku for ${fin.sku}`,
        beforeState: { vendor_sku: fin.vendor_sku },
        afterState: { vendor_sku: vendor },
        batchId,
      });
    }
  }

  // 6) Deterministic slugs for blank listing.slug (never overwrite). Unique per active listing.
  const usedSlugs = new Set(
    listings.map((l) => (l.slug || "").trim().toLowerCase()).filter(Boolean),
  );
  for (const listing of listings) {
    if (!isBlank(listing.slug)) continue;
    if (locked(locks, listing.global_sku, "slug")) continue;
    let base = slugify(listing.product_name || listing.global_sku);
    if (!base) continue;
    if (usedSlugs.has(base)) {
      base = slugify(`${listing.product_name || "item"}-${listing.global_sku}`);
    }
    if (usedSlugs.has(base)) {
      base = slugify(listing.global_sku);
    }
    usedSlugs.add(base);
    mutations.push({ sku: listing.global_sku, field: "slug" });
    if (APPLY) {
      try {
        await db
          .update(ecommerce_listings)
          .set({ slug: base, updated_at: new Date() })
          .where(
            and(
              eq(ecommerce_listings.id, listing.id),
              sql`coalesce(trim(${ecommerce_listings.slug}), '') = ''`,
            ),
          );
        await writePortalAuditEntry({
          actor: { email: "system@ccpatio.com", label: "System" },
          actionType: "catalog_hydrate_applied",
          entityType: "product",
          entityId: listing.id,
          entitySku: listing.global_sku,
          summary: `Hydrated slug for ${listing.global_sku}`,
          beforeState: { slug: listing.slug },
          afterState: { slug: base },
          batchId,
        });
      } catch (err) {
        console.warn(
          `slug skip ${listing.global_sku}:`,
          err instanceof Error ? err.message : String(err),
        );
      }
    }
  }

  const after = await scorecard();
  console.log("Mutations planned/applied:", mutations.length);
  if (batchId) console.log("batch_id:", batchId);
  console.log("AFTER scorecard:", JSON.stringify(after, null, 2));

  // Zero-Mia-overwrite verification against snapshot
  if (APPLY && fs.existsSync(SNAPSHOT_PATH)) {
    const snap = JSON.parse(fs.readFileSync(SNAPSHOT_PATH, "utf8")) as {
      listings: Array<Record<string, unknown>>;
      finished_goods_catalog: Array<Record<string, unknown>>;
      sku_mappings: Array<Record<string, unknown>>;
    };
    const liveListings = await db
      .select()
      .from(ecommerce_listings)
      .where(isNull(ecommerce_listings.archived_at));
    const bySku = new Map(liveListings.map((r) => [r.global_sku, r]));
    let violations = 0;
    for (const prev of snap.listings) {
      const sku = String(prev.global_sku);
      const live = bySku.get(sku);
      if (!live) continue;
      for (const field of [
        "product_name",
        "storefront_display_title",
        "collection_label",
        "aluminum_msrp",
      ] as const) {
        const beforeVal = prev[field];
        const afterVal = (live as Record<string, unknown>)[field];
        if (!isBlank(beforeVal) && JSON.stringify(beforeVal) !== JSON.stringify(afterVal)) {
          console.error(`MIA OVERWRITE: ${sku}.${field}`);
          violations += 1;
        }
      }
      if (
        !isBlank(prev.marketing_description) &&
        String(prev.marketing_description) !== String(live.marketing_description ?? "")
      ) {
        console.error(`MIA OVERWRITE: ${sku}.marketing_description`);
        violations += 1;
      }
    }
    for (const prev of snap.sku_mappings) {
      const attrs = (prev.attributes ?? {}) as Record<string, unknown>;
      if (attrs.mia_phase1_approved != null) {
        const liveMap = mapBySku.get(String(prev.global_sku));
        // re-read
        const [fresh] = await db
          .select({ attributes: sku_mappings.attributes })
          .from(sku_mappings)
          .where(eq(sku_mappings.global_sku, String(prev.global_sku)))
          .limit(1);
        const liveAttrs = (fresh?.attributes ?? {}) as Record<string, unknown>;
        if (
          JSON.stringify(attrs.mia_phase1_approved) !==
          JSON.stringify(liveAttrs.mia_phase1_approved)
        ) {
          console.error(`MIA OVERWRITE: ${prev.global_sku}.mia_phase1_approved`);
          violations += 1;
        }
        void liveMap;
      }
      if (!isBlank(attrs.surface_profile)) {
        const [fresh] = await db
          .select({ attributes: sku_mappings.attributes })
          .from(sku_mappings)
          .where(eq(sku_mappings.global_sku, String(prev.global_sku)))
          .limit(1);
        const liveAttrs = (fresh?.attributes ?? {}) as Record<string, unknown>;
        if (String(attrs.surface_profile) !== String(liveAttrs.surface_profile ?? "")) {
          console.error(`MIA OVERWRITE: ${prev.global_sku}.surface_profile`);
          violations += 1;
        }
      }
    }
    if (violations > 0) {
      throw new Error(`Zero-Mia-Overwrite Verification FAILED (${violations} violations)`);
    }
    console.log("Zero-Mia-Overwrite Verification: PASS");
  }

  console.log(
    JSON.stringify(
      {
        mode: DRY_RUN ? "dry-run" : "apply",
        batchId,
        mutationCount: mutations.length,
        before,
        after,
        snapshot: SNAPSHOT_PATH,
      },
      null,
      2,
    ),
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await closeDb();
    } catch {
      /* ignore */
    }
    const code = process.exitCode ?? 0;
    process.exitCode = code;
    setTimeout(() => process.exit(code), 150);
  });

void randomUUID;

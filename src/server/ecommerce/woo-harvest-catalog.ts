/**
 * Generalized Woo → Hub catalog harvester (Strike M1).
 * Field groups: descriptions · hero+gallery · 3D · product URLs/slugs.
 * Fill-empty-only + portal_audit_log.batch_id for 1-click undo.
 *
 * Hub SSOT preserved on every inbound merge: never overwrite canonical SKUs,
 * Katana links, ALU10 pricing floors, verified freight dims, or finish swatches.
 * Parent ↔ variant restructures from Woo are surfaced in Preview Pull (Dry Run)
 * as skipped/portal-owned so operators can inspect before Apply.
 */
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import {
  ecommerce_listings,
  finished_goods_catalog,
  portal_audit_log,
} from "@/server/db/schema";
import {
  createHarvestWooFetch,
  runWooHarvest3d,
  type Harvest3dMode,
  type Harvest3dResult,
} from "@/server/ecommerce/woo-harvest-3d";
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
  createPortalAuditBatchId,
  writePortalAuditEntry,
  type PortalAuditActor,
} from "@/server/ecommerce/portal-audit-log";
import {
  decideWooInboundFieldUpdate,
  isOperatorFieldLocked,
} from "@/server/ecommerce/portal-merchandising";
import {
  parseProducts,
  type ProductHit,
  type WooProvisionFetch,
} from "@/server/ecommerce/woo-store-provisioner";
import {
  isParentShellSku,
  wooParentContainerSku,
} from "@/server/woocommerce/woo-catalog-sync";

/** Fields that inbound Woo harvest must never write (Hub SSOT / identity). */
export const WOO_HARVEST_SSOT_DENYLIST = [
  "global_sku",
  "sku",
  "parentSku",
  "parent_sku",
  "woo_sku",
  "katana_variant_id",
  "katanaVariantId",
  "aluminum_msrp",
  "steel_msrp",
  "freight_weight_lb",
  "freight_length_in",
  "freight_width_in",
  "freight_height_in",
  "acf_fabric_swatches_json",
  "acf_powder_swatches_json",
  "acf_dekton_swatches_json",
] as const;

export type HarvestFieldGroup =
  | "descriptions"
  | "gallery"
  | "models_3d"
  | "slugs";

export type HarvestCatalogMode = Harvest3dMode;

export type HarvestCatalogDiff = {
  sku: string;
  field: string;
  before: unknown;
  after: unknown;
  confidence: number;
  reason: string;
  action:
    | "would_update"
    | "updated"
    | "skipped_hub_has_value"
    | "skipped_locked"
    | "skipped_low_confidence"
    | "skipped_quarantine";
};

export type HarvestCatalogResult = {
  ok: boolean;
  mode: HarvestCatalogMode;
  batchId: string | null;
  fillEmptyOnly: true;
  fieldGroups: HarvestFieldGroup[];
  scanned: number;
  diffs: HarvestCatalogDiff[];
  wouldUpdate: number;
  updated: number;
  skipped: number;
  errors: string[];
  /** Backward-compatible 3D/image harvest summary when models_3d/gallery requested. */
  legacy3d?: Harvest3dResult;
};

const ALL_GROUPS: HarvestFieldGroup[] = [
  "descriptions",
  "gallery",
  "models_3d",
  "slugs",
];

function isBlankText(v: unknown): boolean {
  if (v == null) return true;
  if (Array.isArray(v)) return v.length === 0;
  return String(v).trim() === "";
}

function stripHtml(raw: string): string {
  return raw
    .replace(/\[\/?[\w\-]+[^\]]*\]/g, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

type HarvestWooProduct = ProductHit & { slug?: string | null };

function productToCandidate(p: HarvestWooProduct): WooMatchCandidate {
  return {
    sku: p.sku || null,
    slug: p.slug ?? null,
    name: p.name || null,
    collection: null,
    lengthIn: null,
    depthIn: null,
  };
}

function enrichParsedWithSlug(
  parsed: ProductHit[],
  rawJson: unknown,
): HarvestWooProduct[] {
  const rawRows = Array.isArray(rawJson) ? rawJson : [];
  const slugById = new Map<number, string>();
  for (const row of rawRows) {
    if (!row || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const id = typeof r.id === "number" ? r.id : Number(r.id);
    const slug = String(r.slug ?? "").trim().toLowerCase();
    if (Number.isFinite(id) && slug) slugById.set(id, slug);
  }
  return parsed.map((p) => ({
    ...p,
    slug: slugById.get(p.id) ?? null,
  }));
}

async function paginateWooProducts(
  fetchFn: WooProvisionFetch,
): Promise<HarvestWooProduct[]> {
  const out: HarvestWooProduct[] = [];
  const seen = new Set<number>();
  for (let page = 1; page <= 10; page += 1) {
    const res = await fetchFn(`/products?status=any&per_page=100&page=${page}`);
    if (!res.ok) break;
    const rows = enrichParsedWithSlug(parseProducts(res.json), res.json);
    for (const p of rows) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      out.push(p);
    }
    if (rows.length < 100) break;
  }
  // Variations often carry the real SKU / media after Yardi parent regrouping.
  for (const parent of out.filter((p) => p.type === "variable")) {
    for (let page = 1; page <= 5; page += 1) {
      const res = await fetchFn(
        `/products/${parent.id}/variations?per_page=100&page=${page}`,
      );
      if (!res.ok) break;
      const rows = enrichParsedWithSlug(parseProducts(res.json), res.json).map(
        (v) => ({
          ...v,
          parent_id: parent.id,
          type: "variation" as const,
          // Inherit parent slug for title/slug fallback when variation slug is blank.
          slug: v.slug || parent.slug || null,
          name: v.name || parent.name,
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

async function loadActiveListings(): Promise<
  Array<{
    id: string;
    global_sku: string;
    woo_sku: string | null;
    product_name: string | null;
    collection_label: string | null;
    marketing_description: string | null;
    slug: string | null;
    product_url: string | null;
    gallery_image_urls: unknown;
    model_3d_glb_url: string | null;
    model_3d_usdz_url: string | null;
    operator_locked_fields: string[] | null;
    catalog_image_url: string | null;
  }>
> {
  const db = getDb();
  const rows = await db
    .select({
      id: ecommerce_listings.id,
      global_sku: ecommerce_listings.global_sku,
      woo_sku: ecommerce_listings.woo_sku,
      product_name: ecommerce_listings.product_name,
      collection_label: ecommerce_listings.collection_label,
      marketing_description: ecommerce_listings.marketing_description,
      slug: ecommerce_listings.slug,
      product_url: ecommerce_listings.product_url,
      gallery_image_urls: ecommerce_listings.gallery_image_urls,
      model_3d_glb_url: ecommerce_listings.model_3d_glb_url,
      model_3d_usdz_url: ecommerce_listings.model_3d_usdz_url,
      operator_locked_fields: ecommerce_listings.operator_locked_fields,
      catalog_image_url: finished_goods_catalog.image_url,
    })
    .from(ecommerce_listings)
    .leftJoin(
      finished_goods_catalog,
      eq(finished_goods_catalog.global_sku, ecommerce_listings.global_sku),
    )
    .where(isNull(ecommerce_listings.archived_at));
  return rows.map((r) => ({
    ...r,
    operator_locked_fields: (r.operator_locked_fields as string[] | null) ?? [],
  }));
}

/** SKUs that have a prior human portal edit for a given field — hard locked. */
export async function loadPortalEditedFieldLocks(): Promise<Set<string>> {
  const db = getDb();
  const rows = await db
    .select({
      sku: portal_audit_log.entity_sku,
      action: portal_audit_log.action_type,
      after: portal_audit_log.after_state,
    })
    .from(portal_audit_log)
    .where(
      and(
        sql`${portal_audit_log.entity_sku} IS NOT NULL`,
        or(
          eq(portal_audit_log.action_type, "product_saved"),
          eq(portal_audit_log.action_type, "mia_resolution_applied"),
          eq(portal_audit_log.action_type, "media_uploaded"),
        ),
      ),
    )
    .limit(5000);
  const locks = new Set<string>();
  for (const row of rows) {
    const sku = (row.sku ?? "").trim().toUpperCase();
    if (!sku) continue;
    const after = (row.after ?? {}) as Record<string, unknown>;
    for (const field of Object.keys(after)) {
      if (field && field !== "updated_at") locks.add(`${sku}::${field}`);
    }
  }
  return locks;
}

function isFieldLocked(
  locks: Set<string>,
  sku: string,
  field: string,
  operatorLocked: string[] | null | undefined,
): boolean {
  return isOperatorFieldLocked(operatorLocked, field, locks, sku);
}

/** Shared fill-empty + lock + portal-owned gate for harvestable listing columns. */
function canHarvestListingField(input: {
  field: string;
  existingValue: unknown;
  proposedValue: unknown;
  sku: string;
  locks: Set<string>;
  operatorLocked: string[] | null | undefined;
}): boolean {
  const decision = decideWooInboundFieldUpdate({
    field: input.field,
    existingValue: input.existingValue,
    proposedValue: input.proposedValue,
    operatorLockedFields: input.operatorLocked,
    portalEditedLocks: input.locks,
    sku: input.sku,
    fillEmptyOnly: true,
  });
  return decision.action === "apply";
}

export async function runWooHarvestCatalog(input: {
  mode: HarvestCatalogMode;
  fieldGroups?: HarvestFieldGroup[];
  fillEmptyOnly?: boolean;
  actor?: PortalAuditActor;
}): Promise<HarvestCatalogResult> {
  const mode: HarvestCatalogMode = input.mode === "apply" ? "apply" : "dry_run";
  const fillEmptyOnly = true; // hard-locked ON
  const fieldGroups =
    input.fieldGroups && input.fieldGroups.length > 0
      ? input.fieldGroups
      : ALL_GROUPS;
  const actor: PortalAuditActor = input.actor ?? {
    email: "system@ccpatio.com",
    label: "System",
  };
  const errors: string[] = [];
  const diffs: HarvestCatalogDiff[] = [];
  const batchId = mode === "apply" ? createPortalAuditBatchId() : null;

  let products: HarvestWooProduct[] = [];
  try {
    const fetchFn = await createHarvestWooFetch();
    products = await paginateWooProducts(fetchFn);
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }

  const listings = await loadActiveListings();
  const locks = await loadPortalEditedFieldLocks();
  let hubRoster: HubSkuRosterEntry[] = [];
  try {
    hubRoster = await loadHubSkuRoster();
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
  }
  const candidates: WooMatchCandidate[] = products.map(productToCandidate);

  let wouldUpdate = 0;
  let updated = 0;
  let skipped = 0;

  for (const listing of listings) {
    const target: HubMatchTarget = {
      globalSku: listing.global_sku,
      wooSku: listing.woo_sku,
      slug: listing.slug,
      productName: listing.product_name,
      collectionLabel: listing.collection_label,
    };
    const match = pickBestWooMatch(target, candidates);
    if (!canAutoFillWooMatch(match) || !match.candidate) {
      continue;
    }
    // Resolve Woo row by SKU, slug, or normalized title — never rewrite Hub FIN-*.
    const woo: HarvestWooProduct | undefined = products.find((p) => {
      const candSku = String(match.candidate?.sku ?? "").toUpperCase();
      const pSku = String(p.sku ?? "").toUpperCase();
      if (candSku && pSku && candSku === pSku) return true;
      const candSlug = normalizeSlug(match.candidate?.slug);
      const pSlug = normalizeSlug(p.slug ?? null);
      if (candSlug && pSlug && candSlug === pSlug) return true;
      return (
        normalizeSlug(p.name) === normalizeSlug(match.candidate?.name) &&
        Boolean(match.candidate?.name)
      );
    });
    if (!woo) continue;

    // Measurement-aware collision guard. Price conflicts are logged but do NOT
    // block fill-empty of descriptions/media — Hub pricing stays on the SSOT
    // denylist (FIN-BRV-ARM-SOF-72X34 never overwritten by Woo Row 19 / $3864).
    // Hard collisions (dims / generic stem / unresolved duplicates) skip auto-fill.
    if (hubRoster.length > 0) {
      const inboundPrice =
        (woo as { price?: number | string | null }).price ?? null;
      const guarded = resolveInboundProductToHubSku(
        {
          title: woo.name,
          externalSku: woo.sku || listing.global_sku,
          slug: woo.slug ?? null,
          collection: listing.collection_label,
          aluminumMsrp: inboundPrice,
        },
        hubRoster,
      );
      const hardCollision =
        guarded.result.collision === "dimension_conflict" ||
        guarded.result.collision === "generic_stem_collision" ||
        guarded.result.collision === "unresolved_duplicate" ||
        guarded.result.collision === "height_collision";
      if (guarded.quarantine && hardCollision) {
        skipped += 1;
        diffs.push({
          sku: listing.global_sku,
          field: "sku_collision_guard",
          before: listing.global_sku,
          after: guarded.result.proposedSku,
          confidence: match.confidence,
          reason: guarded.result.reasons[0] ?? guarded.result.collision,
          action: "skipped_quarantine",
        });
        continue;
      }
      if (guarded.quarantine && guarded.result.collision === "price_conflict") {
        diffs.push({
          sku: listing.global_sku,
          field: "sku_collision_guard",
          before: listing.global_sku,
          after: guarded.result.proposedSku,
          confidence: match.confidence,
          reason: `${guarded.result.reasons[0] ?? "price_conflict"} (Hub price SSOT preserved; media/copy fill-empty still allowed)`,
          action: "skipped_quarantine",
        });
        // continue into field fills — prices remain denylisted
      } else if (
        guarded.hubSku &&
        !guarded.quarantine &&
        guarded.hubSku !== listing.global_sku.trim().toUpperCase()
      ) {
        skipped += 1;
        diffs.push({
          sku: listing.global_sku,
          field: "sku_collision_guard",
          before: listing.global_sku,
          after: guarded.hubSku,
          confidence: match.confidence,
          reason: `normalizer_canonical_mismatch:${guarded.hubSku}`,
          action: "skipped_quarantine",
        });
        continue;
      }
    }

    // Descriptions
    if (fieldGroups.includes("descriptions")) {
      const desc = stripHtml(
        String(
          (woo as { description?: string }).description ??
            (woo as { short_description?: string }).short_description ??
            "",
        ),
      );
      if (
        desc &&
        canHarvestListingField({
          field: "marketing_description",
          existingValue: listing.marketing_description,
          proposedValue: desc,
          sku: listing.global_sku,
          locks,
          operatorLocked: listing.operator_locked_fields,
        })
      ) {
        const action =
          mode === "apply" ? ("updated" as const) : ("would_update" as const);
        diffs.push({
          sku: listing.global_sku,
          field: "marketing_description",
          before: listing.marketing_description,
          after: desc,
          confidence: match.confidence,
          reason: match.reason,
          action,
        });
        if (mode === "dry_run") wouldUpdate += 1;
        else {
          const db = getDb();
          await db
            .update(ecommerce_listings)
            .set({
              marketing_description: desc,
              updated_at: new Date(),
            })
            .where(
              and(
                eq(ecommerce_listings.id, listing.id),
                sql`coalesce(trim(${ecommerce_listings.marketing_description}), '') = ''`,
              ),
            );
          await writePortalAuditEntry({
            actor,
            actionType: "woo_harvest_applied",
            entityType: "product",
            entityId: listing.id,
            entitySku: listing.global_sku,
            summary: `Harvested marketing_description for ${listing.global_sku}`,
            beforeState: { marketing_description: listing.marketing_description },
            afterState: { marketing_description: desc },
            batchId,
          });
          updated += 1;
        }
      } else if (desc) {
        skipped += 1;
        const locked = isFieldLocked(
          locks,
          listing.global_sku,
          "marketing_description",
          listing.operator_locked_fields,
        );
        diffs.push({
          sku: listing.global_sku,
          field: "marketing_description",
          before: listing.marketing_description,
          after: desc,
          confidence: match.confidence,
          reason: locked ? "operator_locked" : "hub_has_value",
          action: locked ? "skipped_locked" : "skipped_hub_has_value",
        });
      }
    }

    // Gallery URLs (fill empty array only)
    if (fieldGroups.includes("gallery")) {
      const wooImages = (woo as unknown as { images?: Array<{ src?: string }> }).images;
      const gallery = Array.isArray(wooImages)
        ? wooImages
            .map((i) => (i.src ?? "").trim())
            .filter((u) => /^https?:\/\//i.test(u))
        : [];
      const existingGallery = Array.isArray(listing.gallery_image_urls)
        ? (listing.gallery_image_urls as string[])
        : [];
      if (
        gallery.length >= 2 &&
        canHarvestListingField({
          field: "gallery_image_urls",
          existingValue: existingGallery,
          proposedValue: gallery,
          sku: listing.global_sku,
          locks,
          operatorLocked: listing.operator_locked_fields,
        })
      ) {
        const action =
          mode === "apply" ? ("updated" as const) : ("would_update" as const);
        diffs.push({
          sku: listing.global_sku,
          field: "gallery_image_urls",
          before: existingGallery,
          after: gallery,
          confidence: match.confidence,
          reason: match.reason,
          action,
        });
        if (mode === "dry_run") wouldUpdate += 1;
        else {
          const db = getDb();
          await db
            .update(ecommerce_listings)
            .set({
              gallery_image_urls: gallery,
              updated_at: new Date(),
            })
            .where(eq(ecommerce_listings.id, listing.id));
          if (isBlankText(listing.catalog_image_url) && gallery[0]) {
            await db
              .update(finished_goods_catalog)
              .set({
                image_url: gallery[0],
                updated_at: new Date(),
                updated_by: "woo-harvest-catalog",
              })
              .where(
                and(
                  eq(finished_goods_catalog.global_sku, listing.global_sku),
                  sql`coalesce(trim(${finished_goods_catalog.image_url}), '') = ''`,
                ),
              );
          }
          await writePortalAuditEntry({
            actor,
            actionType: "woo_harvest_applied",
            entityType: "product",
            entityId: listing.id,
            entitySku: listing.global_sku,
            summary: `Harvested gallery (${gallery.length}) for ${listing.global_sku}`,
            beforeState: {
              gallery_image_urls: existingGallery,
              image_url: listing.catalog_image_url,
            },
            afterState: {
              gallery_image_urls: gallery,
              image_url: listing.catalog_image_url || gallery[0],
            },
            batchId,
          });
          updated += 1;
        }
      }
    }

    // Slugs / product URLs
    if (fieldGroups.includes("slugs")) {
      const wooSlug = String(
        (woo as { slug?: string }).slug ?? "",
      )
        .trim()
        .toLowerCase();
      if (
        wooSlug &&
        canHarvestListingField({
          field: "slug",
          existingValue: listing.slug,
          proposedValue: wooSlug,
          sku: listing.global_sku,
          locks,
          operatorLocked: listing.operator_locked_fields,
        })
      ) {
        const action =
          mode === "apply" ? ("updated" as const) : ("would_update" as const);
        diffs.push({
          sku: listing.global_sku,
          field: "slug",
          before: listing.slug,
          after: wooSlug,
          confidence: match.confidence,
          reason: match.reason,
          action,
        });
        if (mode === "dry_run") wouldUpdate += 1;
        else {
          const db = getDb();
          await db
            .update(ecommerce_listings)
            .set({ slug: wooSlug, updated_at: new Date() })
            .where(
              and(
                eq(ecommerce_listings.id, listing.id),
                sql`coalesce(trim(${ecommerce_listings.slug}), '') = ''`,
              ),
            );
          await writePortalAuditEntry({
            actor,
            actionType: "woo_harvest_applied",
            entityType: "product",
            entityId: listing.id,
            entitySku: listing.global_sku,
            summary: `Harvested slug for ${listing.global_sku}`,
            beforeState: { slug: listing.slug },
            afterState: { slug: wooSlug },
            batchId,
          });
          updated += 1;
        }
      }
    }

    // Parent ↔ variant relationship preview (never applied — Hub SSOT).
    const parentPreview = buildParentVariantPreviewDiff({
      sku: listing.global_sku,
      woo,
      confidence: match.confidence,
      reason: match.reason,
    });
    if (parentPreview) {
      diffs.push(parentPreview);
      skipped += 1;
    }

    // Finish / W3D swatch meta preview (Hub finish SSOT never overwritten).
    const swatchMeta = extractWooSwatchPreviewMeta(woo);
    if (swatchMeta) {
      diffs.push({
        sku: listing.global_sku,
        field: "finish_swatches",
        before: {
          note: "Hub finish / ACF swatch SSOT preserved (pull-feed is authoritative)",
        },
        after: swatchMeta,
        confidence: match.confidence,
        reason: "preview_only_hub_ssot_swatches_preserved",
        action: "skipped_hub_has_value",
      });
      skipped += 1;
    }
  }

  let legacy3d: Harvest3dResult | undefined;
  if (fieldGroups.includes("models_3d") || fieldGroups.includes("gallery")) {
    try {
      legacy3d = await runWooHarvest3d({ mode, actor, batchId });
      // Fold 3D + hero image hits into diffs so Preview Pull surfaces them clearly.
      for (const hit of legacy3d.hits) {
        if (hit.action !== "would_update" && hit.action !== "updated") continue;
        if (hit.glbUrl) {
          diffs.push({
            sku: hit.sku,
            field: "model_3d_glb_url",
            before: null,
            after: hit.glbUrl,
            confidence: 1,
            reason: "woo_3d_harvest",
            action: hit.action,
          });
        }
        if (hit.usdzUrl) {
          diffs.push({
            sku: hit.sku,
            field: "model_3d_usdz_url",
            before: null,
            after: hit.usdzUrl,
            confidence: 1,
            reason: "woo_3d_harvest",
            action: hit.action,
          });
        }
      }
      for (const hit of legacy3d.imageHits) {
        if (hit.action !== "would_update" && hit.action !== "updated") continue;
        diffs.push({
          sku: hit.sku,
          field: "image_url",
          before: null,
          after: hit.imageUrl,
          confidence: 1,
          reason: "woo_image_harvest",
          action: hit.action,
        });
      }
      if (mode === "dry_run") {
        wouldUpdate += (legacy3d.wouldUpdate ?? 0) + (legacy3d.imagesWouldUpdate ?? 0);
      } else {
        updated += (legacy3d.updated ?? 0) + (legacy3d.imagesUpdated ?? 0);
      }
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  void fillEmptyOnly;
  void inArray;

  return {
    ok: errors.length === 0,
    mode,
    batchId,
    fillEmptyOnly: true,
    fieldGroups,
    scanned: products.length,
    diffs,
    wouldUpdate,
    updated,
    skipped,
    errors,
    legacy3d,
  };
}

function normalizeSlug(value: string | null | undefined): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/** Read Yardi / ACF swatch-related meta keys without mutating Hub finish SSOT. */
export function extractWooSwatchPreviewMeta(
  product: ProductHit,
): Record<string, string> | null {
  const meta = Array.isArray(product.meta_data) ? product.meta_data : [];
  const out: Record<string, string> = {};
  for (const row of meta) {
    if (!row || typeof row !== "object") continue;
    const key = String((row as { key?: string }).key ?? "").trim();
    if (!key) continue;
    const lower = key.toLowerCase();
    if (
      !/swatch|fabric_swatches|powder_swatches|dekton_swatches|_w3d_swatch/i.test(
        lower,
      )
    ) {
      continue;
    }
    const raw = (row as { value?: unknown }).value;
    const value =
      typeof raw === "string"
        ? raw.trim()
        : raw == null
          ? ""
          : JSON.stringify(raw).slice(0, 240);
    if (value) out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Preview-only parent ↔ variant relationship from Woo (never applied).
 * Hub keeps `-PARENT` / anchor SSOT; Yardi restructures show up in dry-run diffs.
 */
export function buildParentVariantPreviewDiff(input: {
  sku: string;
  woo: ProductHit;
  confidence: number;
  reason: string;
}): HarvestCatalogDiff | null {
  const woo = input.woo;
  const isVariation =
    String(woo.type ?? "").toLowerCase() === "variation" ||
    (typeof woo.parent_id === "number" && woo.parent_id > 0);
  const isVariableParent = String(woo.type ?? "").toLowerCase() === "variable";
  if (!isVariation && !isVariableParent) return null;

  const hubParentSku = wooParentContainerSku(input.sku, true);
  const hubIsShell = isParentShellSku(input.sku);
  return {
    sku: input.sku,
    field: "woo_parent_variant_relationship",
    before: {
      hubParentSku,
      hubIsParentShell: hubIsShell,
      note: "Hub SSOT parent/anchor preserved",
    },
    after: {
      wooProductId: woo.id,
      wooType: woo.type,
      wooParentId: woo.parent_id ?? 0,
      wooSku: woo.sku || null,
      note: isVariation
        ? "Woo variation under parent — Hub parent SKU not rewritten"
        : "Woo variable parent — Hub -PARENT shell rules unchanged",
    },
    confidence: input.confidence,
    reason: "preview_only_hub_ssot_parent_preserved",
    action: "skipped_hub_has_value",
  };
}

/**
 * Transactional FIN-* SKU remint when Edit Details build dimensions change.
 * Cascades sku_mappings.global_sku, records sku_aliases + previous_skus,
 * writes portal_audit_log before/after for Activity Log & Undo.
 * Never flips ledger modes. Never overwrites Hub SSOT prices.
 */

import { eq } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import {
  ecommerce_listings,
  finished_goods_catalog,
  sku_aliases,
  sku_mappings,
} from "@/server/db/schema";
import {
  mergePreviousSkusIntoAttributes,
  proposeFinSkuFromBuildDims,
  type BuildDimsForRemint,
} from "@/server/ecommerce/fin-sku-dim-remint-pure";
import {
  writePortalAuditEntry,
  type PortalAuditActor,
} from "@/server/ecommerce/portal-audit-log";

export type RemintFinSkuResult =
  | {
      ok: true;
      fromSku: string;
      toSku: string;
      listingId: string | null;
      aliasCreated: boolean;
    }
  | { ok: false; error: string };

export async function remintFinSkuFromDims(input: {
  currentSku: string;
  dims: BuildDimsForRemint;
  /** Optional explicit target; defaults to proposeFinSkuFromBuildDims. */
  suggestedSku?: string | null;
  actor: PortalAuditActor;
  /** When true, also write FGC numeric dims (width/depth/diameter). */
  persistDims?: boolean;
}): Promise<RemintFinSkuResult> {
  const fromSku = input.currentSku.trim().toUpperCase();
  if (!fromSku) return { ok: false, error: "Current SKU is required." };

  const proposal = proposeFinSkuFromBuildDims({
    currentSku: fromSku,
    dims: input.dims,
  });
  const toSku = (input.suggestedSku?.trim().toUpperCase() || proposal.suggestedSku).trim();
  if (!toSku) return { ok: false, error: "Suggested SKU is empty." };
  if (toSku === fromSku) {
    return { ok: false, error: "Suggested SKU matches the current SKU — nothing to remint." };
  }

  const db = getDb();

  const [existing] = await db
    .select({
      globalSku: sku_mappings.global_sku,
      attributes: sku_mappings.attributes,
      version: sku_mappings.version,
      originalName: sku_mappings.original_name,
    })
    .from(sku_mappings)
    .where(eq(sku_mappings.global_sku, fromSku))
    .limit(1);
  if (!existing) return { ok: false, error: `SKU not found: ${fromSku}` };

  const [conflict] = await db
    .select({ globalSku: sku_mappings.global_sku })
    .from(sku_mappings)
    .where(eq(sku_mappings.global_sku, toSku))
    .limit(1);
  if (conflict) {
    return {
      ok: false,
      error: `Cannot remint to ${toSku} — that SKU already exists. Link as alias instead of creating a duplicate listing.`,
    };
  }

  const [listing] = await db
    .select({
      id: ecommerce_listings.id,
      globalSku: ecommerce_listings.global_sku,
      wooSku: ecommerce_listings.woo_sku,
      productName: ecommerce_listings.product_name,
      storefrontDisplayTitle: ecommerce_listings.storefront_display_title,
      aluminumMsrp: ecommerce_listings.aluminum_msrp,
      steelMsrp: ecommerce_listings.steel_msrp,
      version: ecommerce_listings.version,
    })
    .from(ecommerce_listings)
    .where(eq(ecommerce_listings.global_sku, fromSku))
    .limit(1);

  const [fgc] = await db
    .select({
      globalSku: finished_goods_catalog.global_sku,
      overallWidthIn: finished_goods_catalog.overall_width_in,
      overallDepthIn: finished_goods_catalog.overall_depth_in,
      diameterIn: finished_goods_catalog.diameter_in,
      msrp: finished_goods_catalog.msrp,
    })
    .from(finished_goods_catalog)
    .where(eq(finished_goods_catalog.global_sku, fromSku))
    .limit(1);

  const prevAttrs =
    (existing.attributes as Record<string, unknown> | null) ?? {};
  const nextAttrs = mergePreviousSkusIntoAttributes(prevAttrs, fromSku);

  const beforeState = {
    sku_mapping: {
      global_sku: fromSku,
      attributes: prevAttrs,
      version: existing.version,
    },
    listings: listing
      ? [
          {
            id: listing.id,
            global_sku: listing.globalSku,
            woo_sku: listing.wooSku,
            product_name: listing.productName,
            storefront_display_title: listing.storefrontDisplayTitle,
            aluminum_msrp: listing.aluminumMsrp,
            steel_msrp: listing.steelMsrp,
          },
        ]
      : [],
    finished_goods: fgc
      ? [
          {
            global_sku: fgc.globalSku,
            overall_width_in: fgc.overallWidthIn,
            overall_depth_in: fgc.overallDepthIn,
            diameter_in: fgc.diameterIn,
            msrp: fgc.msrp,
          },
        ]
      : [],
    aliases_created: [] as Array<{ alias_sku: string; canonical_sku: string }>,
    remint: { from_sku: fromSku, to_sku: toSku },
  };

  let aliasCreated = false;

  await db.transaction(async (tx) => {
    if (input.persistDims !== false && fgc) {
      const dims = input.dims;
      const width = dims.widthIn ?? dims.overallWidthIn ?? null;
      const depth = dims.depthIn ?? dims.overallDepthIn ?? null;
      const diameter = dims.diameterIn ?? null;
      await tx
        .update(finished_goods_catalog)
        .set({
          ...(width != null && Number.isFinite(width) && width > 0
            ? { overall_width_in: String(width) }
            : {}),
          ...(depth != null && Number.isFinite(depth) && depth > 0
            ? { overall_depth_in: String(depth) }
            : {}),
          ...(diameter != null && Number.isFinite(diameter) && diameter > 0
            ? { diameter_in: String(diameter) }
            : {}),
          updated_at: new Date(),
          updated_by: input.actor.email ?? "portal-dim-remint",
        })
        .where(eq(finished_goods_catalog.global_sku, fromSku));
    }

    // PK rename cascades to ecommerce_listings / FGC / ship profiles via FK onUpdate.
    await tx
      .update(sku_mappings)
      .set({
        global_sku: toSku,
        attributes: nextAttrs,
        sync_to_woo: true,
        updated_at: new Date(),
        updated_by: input.actor.email ?? "portal-dim-remint",
        version: (existing.version ?? 0) + 1,
      })
      .where(eq(sku_mappings.global_sku, fromSku));

    await tx
      .insert(sku_aliases)
      .values({
        alias_sku: fromSku,
        canonical_sku: toSku,
        reason: "dim_remint",
      })
      .onConflictDoNothing();
    aliasCreated = true;

    if (listing) {
      const wooSku =
        listing.wooSku && listing.wooSku.trim().toUpperCase() === fromSku
          ? toSku
          : listing.wooSku;
      await tx
        .update(ecommerce_listings)
        .set({
          woo_sku: wooSku,
          updated_at: new Date(),
          version: (listing.version ?? 0) + 1,
        })
        .where(eq(ecommerce_listings.id, listing.id));
    }
  });

  beforeState.aliases_created.push({
    alias_sku: fromSku,
    canonical_sku: toSku,
  });

  const afterState = {
    sku_mapping: {
      global_sku: toSku,
      attributes: nextAttrs,
    },
    remint: { from_sku: fromSku, to_sku: toSku },
    aliases_created: beforeState.aliases_created,
    previous_skus: nextAttrs.previous_skus,
    // Pricing floors are never rewritten by remint.
    pricing_preserved: {
      aluminum_msrp: listing?.aluminumMsrp ?? null,
      steel_msrp: listing?.steelMsrp ?? null,
      fgc_msrp: fgc?.msrp ?? null,
    },
  };

  await writePortalAuditEntry({
    actor: input.actor,
    actionType: "product_sku_reminted",
    entityType: "product",
    entityId: listing?.id ?? toSku,
    entitySku: toSku,
    summary: `Reminted SKU ${fromSku} → ${toSku} after dimension change (alias retained)`,
    beforeState,
    afterState,
    undoable: true,
  });

  // Dimension-driven remint without matching new CAD → flag linked BOMs stale.
  try {
    const { flagStaleBomForDimensionChange } = await import(
      "@/server/ecommerce/cad-stale-bom"
    );
    await flagStaleBomForDimensionChange({
      canonicalSku: toSku,
      dimensionsChanged: true,
      matchingNewCadGeometryDigest: null,
      actor: input.actor,
    });
    // Also flag prior SKU lineage rows that have not yet cascaded.
    await flagStaleBomForDimensionChange({
      canonicalSku: fromSku,
      dimensionsChanged: true,
      matchingNewCadGeometryDigest: null,
      actor: input.actor,
    });
  } catch (error: unknown) {
    // Stale-BOM bookkeeping must never block remint.
    console.error("[cad-stale-bom] flag after SKU remint failed (non-blocking)", {
      fromSku,
      toSku,
      reason: "dimensions_changed_without_cad",
      error:
        error instanceof Error
          ? { name: error.name, message: error.message, stack: error.stack }
          : { message: String(error) },
    });
  }

  return {
    ok: true,
    fromSku,
    toSku,
    listingId: listing?.id ?? null,
    aliasCreated,
  };
}

/**
 * Undo a dim remint: reverse PK rename (to → from), drop dim_remint alias,
 * restore previous_skus attributes when present in before_state.
 */
export async function restoreSkuRemint(
  before: Record<string, unknown>,
): Promise<void> {
  const remint = before.remint as
    | { from_sku?: string; to_sku?: string }
    | undefined;
  const fromSku = remint?.from_sku?.trim().toUpperCase();
  const toSku = remint?.to_sku?.trim().toUpperCase();
  if (!fromSku || !toSku) return;

  const db = getDb();
  const mappingBefore = before.sku_mapping as
    | { attributes?: Record<string, unknown>; version?: number }
    | undefined;

  const [live] = await db
    .select({ globalSku: sku_mappings.global_sku })
    .from(sku_mappings)
    .where(eq(sku_mappings.global_sku, toSku))
    .limit(1);
  if (!live) return;

  const [fromOccupied] = await db
    .select({ globalSku: sku_mappings.global_sku })
    .from(sku_mappings)
    .where(eq(sku_mappings.global_sku, fromSku))
    .limit(1);
  if (fromOccupied) {
    // Cannot reverse PK safely — only drop the remint alias.
  } else {
    await db
      .update(sku_mappings)
      .set({
        global_sku: fromSku,
        attributes: mappingBefore?.attributes ?? {},
        updated_at: new Date(),
        updated_by: "portal-audit-undo",
        version: (mappingBefore?.version ?? 0) + 1,
      })
      .where(eq(sku_mappings.global_sku, toSku));
  }

  const aliasesToRemove = (before.aliases_created ?? []) as Array<{
    alias_sku: string;
    canonical_sku: string;
  }>;
  for (const a of aliasesToRemove) {
    await db
      .delete(sku_aliases)
      .where(
        eq(sku_aliases.alias_sku, a.alias_sku),
      );
  }

  const listings = (before.listings ?? []) as Array<{
    id?: string;
    woo_sku?: string | null;
  }>;
  for (const row of listings) {
    if (!row?.id) continue;
    await db
      .update(ecommerce_listings)
      .set({
        woo_sku: row.woo_sku ?? null,
        updated_at: new Date(),
      })
      .where(eq(ecommerce_listings.id, row.id));
  }

  const fgcRows = (before.finished_goods ?? []) as Array<{
    global_sku?: string;
    overall_width_in?: string | null;
    overall_depth_in?: string | null;
    diameter_in?: string | null;
  }>;
  for (const row of fgcRows) {
    const sku = (row.global_sku ?? fromSku).trim().toUpperCase();
    if (!sku) continue;
    await db
      .update(finished_goods_catalog)
      .set({
        overall_width_in: row.overall_width_in ?? null,
        overall_depth_in: row.overall_depth_in ?? null,
        diameter_in: row.diameter_in ?? null,
        updated_at: new Date(),
        updated_by: "portal-audit-undo",
      })
      .where(eq(finished_goods_catalog.global_sku, sku));
  }
}

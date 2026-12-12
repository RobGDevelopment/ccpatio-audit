/**
 * Transactional name-driven SKU remint for FIN-* products and finish assets.
 * Cascades PKs, records sku_aliases + previous_skus, writes portal_audit_log,
 * and marks sync_to_woo dirty so Hub→Woo push picks up the rename.
 * Never flips ledger modes. Never overwrites Hub SSOT prices.
 * Certified roster finishes are rejected (immutable SKU identity).
 */

import { eq } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import {
  ecommerce_finish_assets,
  ecommerce_listings,
  finished_goods_catalog,
  sku_aliases,
  sku_mappings,
} from "@/server/db/schema";
import {
  mergePreviousSkusIntoAttributes,
} from "@/server/ecommerce/fin-sku-dim-remint-pure";
import {
  isCertifiedRosterFinishSku,
  proposeFinSkuFromProductName,
  proposeFinishSkuFromDisplayName,
  type FinishNameRemintSuggestion,
  type ProductNameRemintSuggestion,
} from "@/server/ecommerce/fin-sku-name-remint-pure";
import {
  writePortalAuditEntry,
  type PortalAuditActor,
} from "@/server/ecommerce/portal-audit-log";
import { restoreSkuRemint } from "@/server/ecommerce/remint-fin-sku-from-dims";

export type RemintNameSkuResult =
  | {
      ok: true;
      fromSku: string;
      toSku: string;
      kind: "product" | "finish";
      listingId: string | null;
      aliasCreated: boolean;
      syncToWoo: boolean;
    }
  | { ok: false; error: string };

/** Remint a FIN-* product SKU after an operator renames the product. */
export async function remintFinSkuFromProductName(input: {
  currentSku: string;
  productName: string;
  suggestedSku?: string | null;
  collection?: string | null;
  length?: string | null;
  depth?: string | null;
  actor: PortalAuditActor;
}): Promise<RemintNameSkuResult> {
  const fromSku = input.currentSku.trim().toUpperCase();
  if (!fromSku) return { ok: false, error: "Current SKU is required." };

  const proposal: ProductNameRemintSuggestion = proposeFinSkuFromProductName({
    currentSku: fromSku,
    productName: input.productName,
    collection: input.collection,
    length: input.length,
    depth: input.depth,
  });
  const toSku = (
    input.suggestedSku?.trim().toUpperCase() || proposal.suggestedSku
  ).trim();
  if (!toSku) return { ok: false, error: "Suggested SKU is empty." };
  if (toSku === fromSku) {
    return {
      ok: false,
      error: "Suggested SKU matches the current SKU — nothing to remint.",
    };
  }
  if (!toSku.startsWith("FIN-")) {
    return { ok: false, error: "Name remint target must remain a FIN-* SKU." };
  }

  const db = getDb();
  const [existing] = await db
    .select({
      globalSku: sku_mappings.global_sku,
      attributes: sku_mappings.attributes,
      version: sku_mappings.version,
      syncToWoo: sku_mappings.sync_to_woo,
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
      msrp: finished_goods_catalog.msrp,
    })
    .from(finished_goods_catalog)
    .where(eq(finished_goods_catalog.global_sku, fromSku))
    .limit(1);

  const prevAttrs =
    (existing.attributes as Record<string, unknown> | null) ?? {};
  const nextAttrs = mergePreviousSkusIntoAttributes(prevAttrs, fromSku);
  const actorEmail = input.actor.email ?? "portal-name-remint";

  const beforeState = {
    sku_mapping: {
      global_sku: fromSku,
      attributes: prevAttrs,
      version: existing.version,
      sync_to_woo: existing.syncToWoo,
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
      ? [{ global_sku: fgc.globalSku, msrp: fgc.msrp }]
      : [],
    aliases_created: [] as Array<{ alias_sku: string; canonical_sku: string }>,
    remint: { from_sku: fromSku, to_sku: toSku, reason: "name_remint" },
  };

  let aliasCreated = false;

  await db.transaction(async (tx) => {
    await tx
      .update(sku_mappings)
      .set({
        global_sku: toSku,
        attributes: nextAttrs,
        sync_to_woo: true,
        updated_at: new Date(),
        updated_by: actorEmail,
        version: (existing.version ?? 0) + 1,
      })
      .where(eq(sku_mappings.global_sku, fromSku));

    await tx
      .insert(sku_aliases)
      .values({
        alias_sku: fromSku,
        canonical_sku: toSku,
        reason: "name_remint",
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
          ...(input.productName.trim()
            ? { product_name: input.productName.trim() }
            : {}),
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

  await writePortalAuditEntry({
    actor: input.actor,
    actionType: "product_sku_reminted",
    entityType: "product",
    entityId: listing?.id ?? toSku,
    entitySku: toSku,
    summary: `Reminted SKU ${fromSku} → ${toSku} after name change (alias retained, sync_to_woo)`,
    beforeState,
    afterState: {
      sku_mapping: { global_sku: toSku, attributes: nextAttrs, sync_to_woo: true },
      remint: { from_sku: fromSku, to_sku: toSku, reason: "name_remint" },
      aliases_created: beforeState.aliases_created,
      previous_skus: nextAttrs.previous_skus,
      pricing_preserved: {
        aluminum_msrp: listing?.aluminumMsrp ?? null,
        steel_msrp: listing?.steelMsrp ?? null,
        fgc_msrp: fgc?.msrp ?? null,
      },
    },
    undoable: true,
  });

  return {
    ok: true,
    fromSku,
    toSku,
    kind: "product",
    listingId: listing?.id ?? null,
    aliasCreated,
    syncToWoo: true,
  };
}

/** Remint a finish asset SKU after an operator renames the display name. */
export async function remintFinishSkuFromDisplayName(input: {
  currentSku: string;
  displayName: string;
  suggestedSku?: string | null;
  category?: "fabric" | "powder" | "dekton" | "tenjam" | "ironwood" | "accent" | null;
  actor: PortalAuditActor;
}): Promise<RemintNameSkuResult> {
  const fromSku = input.currentSku.trim().toUpperCase();
  if (!fromSku) return { ok: false, error: "Current SKU is required." };
  if (isCertifiedRosterFinishSku(fromSku)) {
    return {
      ok: false,
      error: `Certified roster finish ${fromSku} has immutable SKU identity. Update display name only.`,
    };
  }

  const proposal: FinishNameRemintSuggestion = proposeFinishSkuFromDisplayName({
    currentSku: fromSku,
    displayName: input.displayName,
    category: input.category,
  });
  if (proposal.rosterLocked) {
    return { ok: false, error: proposal.reason };
  }

  const toSku = (
    input.suggestedSku?.trim().toUpperCase() || proposal.suggestedSku
  ).trim();
  if (!toSku) return { ok: false, error: "Suggested SKU is empty." };
  if (toSku === fromSku) {
    return {
      ok: false,
      error: "Suggested SKU matches the current SKU — nothing to remint.",
    };
  }

  const db = getDb();
  const [finish] = await db
    .select()
    .from(ecommerce_finish_assets)
    .where(eq(ecommerce_finish_assets.sku, fromSku))
    .limit(1);
  if (!finish) return { ok: false, error: `Finish SKU not found: ${fromSku}` };

  const [conflictFinish] = await db
    .select({ sku: ecommerce_finish_assets.sku })
    .from(ecommerce_finish_assets)
    .where(eq(ecommerce_finish_assets.sku, toSku))
    .limit(1);
  if (conflictFinish) {
    return {
      ok: false,
      error: `Cannot remint to ${toSku} — that finish SKU already exists.`,
    };
  }

  const [mapping] = await db
    .select({
      globalSku: sku_mappings.global_sku,
      attributes: sku_mappings.attributes,
      version: sku_mappings.version,
      syncToWoo: sku_mappings.sync_to_woo,
      productOrigin: sku_mappings.product_origin,
      originalName: sku_mappings.original_name,
    })
    .from(sku_mappings)
    .where(eq(sku_mappings.global_sku, fromSku))
    .limit(1);

  if (mapping) {
    const [mapConflict] = await db
      .select({ globalSku: sku_mappings.global_sku })
      .from(sku_mappings)
      .where(eq(sku_mappings.global_sku, toSku))
      .limit(1);
    if (mapConflict) {
      return {
        ok: false,
        error: `Cannot remint to ${toSku} — sku_mappings already has that key.`,
      };
    }
  }

  const actorEmail = input.actor.email ?? "portal-finish-name-remint";
  const displayName = input.displayName.trim() || finish.display_name;
  const prevAttrs =
    (mapping?.attributes as Record<string, unknown> | null) ?? {};
  const nextAttrs = mapping
    ? mergePreviousSkusIntoAttributes(prevAttrs, fromSku)
    : prevAttrs;

  const beforeState = {
    finish_assets: [
      {
        sku: finish.sku,
        display_name: finish.display_name,
        finish_category: finish.finish_category,
      },
    ],
    sku_mapping: mapping
      ? {
          global_sku: fromSku,
          attributes: prevAttrs,
          version: mapping.version,
          sync_to_woo: mapping.syncToWoo,
        }
      : null,
    aliases_created: [] as Array<{ alias_sku: string; canonical_sku: string }>,
    remint: { from_sku: fromSku, to_sku: toSku, reason: "name_remint" },
  };

  let aliasCreated = false;
  let syncToWoo = false;

  await db.transaction(async (tx) => {
    // Rename finish PK (no FK cascade from finish assets).
    await tx
      .update(ecommerce_finish_assets)
      .set({
        sku: toSku,
        display_name: displayName,
        updated_at: new Date(),
      })
      .where(eq(ecommerce_finish_assets.sku, fromSku));

    if (mapping) {
      await tx
        .update(sku_mappings)
        .set({
          global_sku: toSku,
          attributes: nextAttrs,
          original_name: displayName,
          sync_to_woo: true,
          updated_at: new Date(),
          updated_by: actorEmail,
          version: (mapping.version ?? 0) + 1,
        })
        .where(eq(sku_mappings.global_sku, fromSku));

      await tx
        .insert(sku_aliases)
        .values({
          alias_sku: fromSku,
          canonical_sku: toSku,
          reason: "name_remint",
        })
        .onConflictDoNothing();
      aliasCreated = true;
      syncToWoo = true;
    } else {
      // Lightweight mapping stub so sku_aliases FK resolves (origin NULL for non-FIN/3P).
      await tx
        .insert(sku_mappings)
        .values({
          global_sku: toSku,
          original_name: displayName,
          product_origin: null,
          category: finish.finish_category,
          item_type: "raw_material",
          sync_to_woo: true,
          attributes: mergePreviousSkusIntoAttributes({}, fromSku),
          updated_by: actorEmail,
        })
        .onConflictDoNothing();
      await tx
        .insert(sku_aliases)
        .values({
          alias_sku: fromSku,
          canonical_sku: toSku,
          reason: "name_remint",
        })
        .onConflictDoNothing();
      aliasCreated = true;
      syncToWoo = true;
    }
  });

  beforeState.aliases_created.push({
    alias_sku: fromSku,
    canonical_sku: toSku,
  });

  await writePortalAuditEntry({
    actor: input.actor,
    actionType: "product_sku_reminted",
    entityType: "finish",
    entityId: toSku,
    entitySku: toSku,
    summary: `Reminted finish SKU ${fromSku} → ${toSku} after name change (alias retained)`,
    beforeState,
    afterState: {
      finish_assets: [
        { sku: toSku, display_name: displayName, finish_category: finish.finish_category },
      ],
      remint: { from_sku: fromSku, to_sku: toSku, reason: "name_remint" },
      aliases_created: beforeState.aliases_created,
      sync_to_woo: syncToWoo,
    },
    undoable: true,
  });

  return {
    ok: true,
    fromSku,
    toSku,
    kind: "finish",
    listingId: null,
    aliasCreated,
    syncToWoo,
  };
}

/** Undo helper shared with dim remint (product path). Finish undo restores asset row. */
export async function restoreNameRemint(
  before: Record<string, unknown>,
): Promise<void> {
  const remint = before.remint as
    | { from_sku?: string; to_sku?: string; reason?: string }
    | undefined;
  const fromSku = remint?.from_sku?.trim().toUpperCase();
  const toSku = remint?.to_sku?.trim().toUpperCase();
  if (!fromSku || !toSku) return;

  const finishAssets = (before.finish_assets ?? []) as Array<{
    sku?: string;
    display_name?: string;
    finish_category?: string;
  }>;

  if (finishAssets.length > 0) {
    const db = getDb();
    const [live] = await db
      .select({ sku: ecommerce_finish_assets.sku })
      .from(ecommerce_finish_assets)
      .where(eq(ecommerce_finish_assets.sku, toSku))
      .limit(1);
    const [fromOccupied] = await db
      .select({ sku: ecommerce_finish_assets.sku })
      .from(ecommerce_finish_assets)
      .where(eq(ecommerce_finish_assets.sku, fromSku))
      .limit(1);

    if (live && !fromOccupied) {
      const prior = finishAssets[0];
      await db
        .update(ecommerce_finish_assets)
        .set({
          sku: fromSku,
          ...(prior?.display_name ? { display_name: prior.display_name } : {}),
          updated_at: new Date(),
        })
        .where(eq(ecommerce_finish_assets.sku, toSku));
    }

    const aliasesToRemove = (before.aliases_created ?? []) as Array<{
      alias_sku: string;
    }>;
    for (const a of aliasesToRemove) {
      await db.delete(sku_aliases).where(eq(sku_aliases.alias_sku, a.alias_sku));
    }
  }

  // Product (sku_mappings) path — reuse dim remint undo.
  await restoreSkuRemint(before);
}

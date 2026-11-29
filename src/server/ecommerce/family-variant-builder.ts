/**
 * Strike J — server side of Mia's 1-click "+ Add Size / Configuration" builder.
 *
 * Pure planning + payload inheritance lives in `family-variant-builder-pure.ts`; this module
 * only loads the seed, enforces the collision guard against Postgres, and writes the rows
 * transactionally. One undoable `portal_audit_log` entry covers the whole mint.
 */

import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import {
  catalog_ship_profiles,
  ecommerce_listings,
  finished_goods_catalog,
  logistics_profiles,
  sku_aliases,
  sku_mappings,
} from "@/server/db/schema";
import {
  buildFamilyVariantRowPayloads,
  planFamilyVariants,
  type AddFamilyVariantInput,
  type FamilySeedBundle,
} from "@/server/ecommerce/family-variant-builder-pure";
import { writeMiaApproval } from "@/server/ecommerce/phase1-portal";
import {
  writePortalAuditEntry,
  type PortalAuditActor,
} from "@/server/ecommerce/portal-audit-log";

export type CreatedFamilyVariantRow = {
  listingId: string | null;
  globalSku: string;
  wooSku: string;
  productName: string;
  storefrontDisplayTitle: string;
  aluminumMsrp: number | null;
  sizeLabel: string;
  configLabel: string | null;
  crateDims: string | null;
};

export type AddFamilyVariantResult =
  | {
      ok: true;
      created: CreatedFamilyVariantRow[];
      familyKey: string;
      auditId: string | null;
      katanaNote: string | null;
    }
  | { ok: false; error: string };

function numOrNull(v: string | number | null | undefined): number | null {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[^\d.]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

export async function loadFamilySeedBundle(
  seedListingId: string | null | undefined,
  seedGlobalSku: string,
): Promise<FamilySeedBundle | null> {
  const db = getDb();
  const sku = seedGlobalSku.trim().toUpperCase();
  const [listing] = await db
    .select()
    .from(ecommerce_listings)
    .where(
      seedListingId?.trim()
        ? eq(ecommerce_listings.id, seedListingId.trim())
        : and(eq(ecommerce_listings.global_sku, sku), isNull(ecommerce_listings.archived_at)),
    )
    .limit(1);
  if (!listing) return null;
  const [mapping] = await db
    .select()
    .from(sku_mappings)
    .where(eq(sku_mappings.global_sku, listing.global_sku))
    .limit(1);
  const [fgc] = await db
    .select()
    .from(finished_goods_catalog)
    .where(eq(finished_goods_catalog.global_sku, listing.global_sku))
    .limit(1);
  const [ship] = await db
    .select()
    .from(catalog_ship_profiles)
    .where(eq(catalog_ship_profiles.global_sku, listing.global_sku))
    .limit(1);

  return {
    listing: {
      id: listing.id,
      globalSku: listing.global_sku,
      productName: listing.product_name,
      storefrontDisplayTitle: listing.storefront_display_title,
      collectionLabel: listing.collection_label,
      drawingSection: listing.drawing_section,
      marketingDescription: listing.marketing_description,
      constructionDetails: listing.construction_details,
      productArchetype: listing.product_archetype,
      geometryShape: listing.geometry_shape,
      sheetOrder: listing.sheet_order,
      aluminumMsrp: listing.aluminum_msrp,
      steelMsrp: listing.steel_msrp,
      assignedAddons: Array.isArray(listing.assigned_addons) ? listing.assigned_addons : [],
      model3dMaterialSlots: Array.isArray(listing.model_3d_material_slots)
        ? listing.model_3d_material_slots
        : [],
      tags: Array.isArray(listing.tags) ? listing.tags : [],
    },
    mapping: {
      category: mapping?.category ?? listing.collection_label,
      attributes: (mapping?.attributes ?? {}) as Record<string, unknown>,
      katanaVariantId: mapping?.katana_variant_id ?? null,
    },
    fgc: fgc
      ? {
          overallWidthIn: numOrNull(fgc.overall_width_in),
          overallDepthIn: numOrNull(fgc.overall_depth_in),
          overallHeightIn: numOrNull(fgc.overall_height_in),
          diameterIn: numOrNull(fgc.diameter_in),
          netWeightLbs: numOrNull(fgc.net_weight_lbs),
          isWebVisible: fgc.is_web_visible,
        }
      : null,
    ship: ship
      ? {
          lengthIn: numOrNull(ship.length_in),
          widthIn: numOrNull(ship.width_in),
          heightIn: numOrNull(ship.height_in),
          weightLb: numOrNull(ship.weight_lb),
        }
      : null,
  };
}

/** Every live SKU / product name that would collide with the planned mint. */
export async function findExistingSkuCollisions(
  skus: string[],
  productNames: string[],
): Promise<{ skus: Set<string>; productNames: Set<string> }> {
  const db = getDb();
  const keys = Array.from(new Set(skus.map((s) => s.trim().toUpperCase())));
  const names = Array.from(new Set(productNames.map((n) => n.trim())));
  const out = { skus: new Set<string>(), productNames: new Set<string>() };
  if (keys.length) {
    const maps = await db
      .select({ s: sku_mappings.global_sku })
      .from(sku_mappings)
      .where(inArray(sku_mappings.global_sku, keys));
    for (const m of maps) out.skus.add(m.s.toUpperCase());
    const fgc = await db
      .select({ s: finished_goods_catalog.global_sku })
      .from(finished_goods_catalog)
      .where(inArray(finished_goods_catalog.global_sku, keys));
    for (const m of fgc) out.skus.add(m.s.toUpperCase());
    const listings = await db
      .select({ g: ecommerce_listings.global_sku, w: ecommerce_listings.woo_sku })
      .from(ecommerce_listings)
      .where(
        or(
          inArray(ecommerce_listings.global_sku, keys),
          inArray(ecommerce_listings.woo_sku, keys),
        ),
      );
    for (const l of listings) {
      out.skus.add(l.g.toUpperCase());
      if (l.w) out.skus.add(l.w.toUpperCase());
    }
    const aliases = await db
      .select({ a: sku_aliases.alias_sku, c: sku_aliases.canonical_sku })
      .from(sku_aliases)
      .where(or(inArray(sku_aliases.alias_sku, keys), inArray(sku_aliases.canonical_sku, keys)));
    for (const a of aliases) {
      out.skus.add(a.a.toUpperCase());
      out.skus.add(a.c.toUpperCase());
    }
  }
  if (names.length) {
    const rows = await db
      .select({ n: ecommerce_listings.product_name })
      .from(ecommerce_listings)
      .where(inArray(ecommerce_listings.product_name, names));
    for (const r of rows) out.productNames.add(r.n.toUpperCase());
  }
  return out;
}

export async function addFamilyVariantSkus(
  input: AddFamilyVariantInput,
  actor: PortalAuditActor,
): Promise<AddFamilyVariantResult> {
  const msrp = input.aluminumMsrp;
  if (msrp == null || !Number.isFinite(msrp) || msrp <= 0) {
    return { ok: false, error: "Enter the Aluminum MSRP for the new size." };
  }
  for (const [label, v] of [
    ["Width", input.widthIn],
    ["Depth", input.depthIn],
    ["Height", input.heightIn],
    ["Diameter", input.diameterIn],
  ] as const) {
    if (v != null && (!Number.isFinite(v) || v < 0 || v > 400)) {
      return { ok: false, error: `${label} must be between 0 and 400 inches.` };
    }
  }

  const seed = await loadFamilySeedBundle(input.seedListingId, input.seedGlobalSku);
  if (!seed) return { ok: false, error: "Seed product not found — refresh and try again." };

  // 1st pass: names/SKUs; 2nd pass: collision-guarded.
  const draft = planFamilyVariants(seed.listing, input, { skus: new Set() });
  if (!draft.ok) return { ok: false, error: draft.error };
  const existing = await findExistingSkuCollisions(
    draft.variants.map((v) => v.sku),
    draft.variants.map((v) => v.productName),
  );
  const plan = planFamilyVariants(seed.listing, input, existing);
  if (!plan.ok) return { ok: false, error: plan.error };

  const rawKatana = input.katanaVariantId;
  let katanaNote: string | null = null;
  if (rawKatana != null && String(rawKatana).trim() !== "" && plan.variants.length > 1) {
    katanaNote =
      "A Katana variant can only bind one SKU, so the Left/Right pair was created without a Katana link — match each side from its row.";
  }
  const bindKatana =
    plan.variants.length === 1 && rawKatana != null && String(rawKatana).trim() !== "";
  if (bindKatana) {
    const kid = Number(rawKatana);
    if (!Number.isFinite(kid) || kid <= 0) {
      return { ok: false, error: "Katana variant id is invalid." };
    }
    const [dupe] = await getDb()
      .select({ s: logistics_profiles.variant_sku })
      .from(logistics_profiles)
      .where(eq(logistics_profiles.katana_variant_id, kid))
      .limit(1);
    if (dupe && dupe.s.toUpperCase() !== plan.variants[0]!.sku.toUpperCase()) {
      return {
        ok: false,
        error: `Katana variant ${kid} is already bound to ${dupe.s}. Pick the Katana variant for the new size.`,
      };
    }
  }

  const payloads = buildFamilyVariantRowPayloads(seed, input, plan.variants);
  const db = getDb();
  const now = new Date();
  const created: CreatedFamilyVariantRow[] = [];

  try {
    await db.transaction(async (tx) => {
      for (const p of payloads) {
        const attrs = writeMiaApproval(p.skuMapping.attributes, true, now);
        await tx.insert(sku_mappings).values({
          ...p.skuMapping,
          attributes: attrs,
          katana_matched_at: p.skuMapping.katana_variant_id != null ? now : null,
          katana_matched_by: p.skuMapping.katana_variant_id != null ? (actor.email ?? "family-variant-builder") : null,
          updated_by: actor.email ?? "family-variant-builder",
        });
        await tx.insert(finished_goods_catalog).values({
          ...p.finishedGood,
          updated_by: actor.email ?? "family-variant-builder",
        });
        await tx
          .insert(catalog_ship_profiles)
          .values({ ...p.shipProfile, ship_mode: "ltl", ltl_class: "175" })
          .onConflictDoUpdate({
            target: catalog_ship_profiles.global_sku,
            set: {
              length_in: p.shipProfile.length_in,
              width_in: p.shipProfile.width_in,
              height_in: p.shipProfile.height_in,
              weight_lb: p.shipProfile.weight_lb,
              freight_auto_derived: true,
              updated_at: sql`now()`,
            },
          });
        if (p.logisticsProfile) {
          await tx
            .insert(logistics_profiles)
            .values(p.logisticsProfile)
            .onConflictDoUpdate({
              target: logistics_profiles.variant_sku,
              set: {
                length_in: p.logisticsProfile.length_in,
                width_in: p.logisticsProfile.width_in,
                height_in: p.logisticsProfile.height_in,
                weight_lb: p.logisticsProfile.weight_lb,
                updated_at: sql`now()`,
              },
            });
        }
        const [row] = await tx
          .insert(ecommerce_listings)
          .values({
            ...p.listing,
            url_source: "missing",
          })
          .returning({ id: ecommerce_listings.id });
        created.push({
          listingId: row?.id ?? null,
          globalSku: p.sku,
          wooSku: p.listing.woo_sku,
          productName: p.listing.product_name,
          storefrontDisplayTitle: p.listing.storefront_display_title,
          aluminumMsrp: input.aluminumMsrp ?? null,
          sizeLabel: plan.variants.find((v) => v.sku === p.sku)?.sizeLabel ?? "",
          configLabel: plan.variants.find((v) => v.sku === p.sku)?.configLabel ?? null,
          crateDims: [p.shipProfile.length_in, p.shipProfile.width_in, p.shipProfile.height_in]
            .filter(Boolean)
            .map((n) => `${n}"`)
            .join(" × ") || null,
        });
      }
    });
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message.split("\n")[0]!.slice(0, 200) : "Could not create the new size.",
    };
  }

  let auditId: string | null = null;
  try {
    const audit = await writePortalAuditEntry({
      actor,
      actionType: "product_family_variants_added",
      entityType: "product",
      entityId: created[0]?.listingId ?? created[0]?.globalSku ?? null,
      entitySku: created.map((c) => c.globalSku).join(", "),
      summary: `Added ${created.length} size/configuration SKU${created.length === 1 ? "" : "s"} to ${plan.familyKey}: ${created.map((c) => c.globalSku).join(", ")}`,
      beforeState: {
        created_family_variant_skus: created.map((c) => c.globalSku),
        seed_sku: seed.listing.globalSku,
      },
      afterState: { created, family_key: plan.familyKey },
      undoable: true,
    });
    auditId = audit.id;
  } catch {
    // Audit table may be mid-migration in sandboxes — never block the mint.
  }

  return { ok: true, created, familyKey: plan.familyKey, auditId, katanaNote };
}

/**
 * Undo for `product_family_variants_added`: remove (or, if downstream rows block deletion,
 * archive) exactly the SKUs the mint created.
 */
export async function undoCreatedFamilyVariants(skus: string[]): Promise<void> {
  const keys = Array.from(new Set(skus.map((s) => s.trim().toUpperCase()).filter(Boolean)));
  if (keys.length === 0) return;
  const db = getDb();
  try {
    await db.transaction(async (tx) => {
      await tx.delete(ecommerce_listings).where(inArray(ecommerce_listings.global_sku, keys));
      await tx.delete(logistics_profiles).where(inArray(logistics_profiles.variant_sku, keys));
      await tx.delete(catalog_ship_profiles).where(inArray(catalog_ship_profiles.global_sku, keys));
      await tx.delete(finished_goods_catalog).where(inArray(finished_goods_catalog.global_sku, keys));
      await tx.delete(sku_mappings).where(inArray(sku_mappings.global_sku, keys));
    });
  } catch {
    // Downstream rows reference the SKU — archive instead of deleting.
    await db
      .update(ecommerce_listings)
      .set({ archived_at: new Date(), woo_sku: null, updated_at: new Date() })
      .where(inArray(ecommerce_listings.global_sku, keys));
    await db
      .update(sku_mappings)
      .set({ is_active: false, sync_to_woo: false, updated_at: new Date() })
      .where(inArray(sku_mappings.global_sku, keys));
  }
}

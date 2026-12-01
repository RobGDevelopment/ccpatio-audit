"use server";

/**
 * Phase-scoped Hub add-on create / remove / assign actions.
 * Re-exports existing storefront add-on actions and adds remove + per-product
 * assign/unassign with undoable portal_audit_log before/after rows.
 */

import { revalidatePath } from "next/cache";
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import {
  ecommerce_listings,
  ecommerce_storefront_addons,
} from "@/server/db/schema";
import {
  isRemovedStorefrontAddon,
  normalizeAssignedAddonEntries,
  normalizePricingMode,
  type AssignedAddonEntry,
  type StorefrontAddonView,
} from "@/server/ecommerce/storefront-addons";
import { getPimSession, isEmbedPrincipal } from "@/lib/pim-audit";
import { canEditCatalogMerchandising } from "@/server/ecommerce/ecommerce-32-finish-roster";
import { isPartnerSession } from "@/server/ecommerce/partner-portal-access";
import { sanitizePortalActionError } from "@/server/ecommerce/portal-action-errors";

type PortalSession = NonNullable<Awaited<ReturnType<typeof getPimSession>>> & {
  email: string;
  name?: string | null;
  ghl_role?: string | null;
};

async function resolvePortalSession(
  embedToken?: string | null,
): Promise<PortalSession | null> {
  const session = await getPimSession(embedToken ?? undefined);
  if (!session?.email) return null;
  return session as PortalSession;
}

function toStorefrontAddonView(
  a: typeof ecommerce_storefront_addons.$inferSelect,
): StorefrontAddonView {
  return {
    addonSku: a.addon_sku,
    displayName: a.display_name,
    description: a.description,
    priceDelta: Number(a.price_delta ?? 0),
    pricingMode: normalizePricingMode(
      (a as { pricing_mode?: string | null }).pricing_mode,
      a.addon_sku,
    ),
    applicableArchetypes: Array.isArray(a.applicable_archetypes)
      ? a.applicable_archetypes
      : [],
    katanaVariantId: a.katana_variant_id != null ? Number(a.katana_variant_id) : null,
    katanaMatchedSku: a.katana_matched_sku ?? null,
    katanaMatchedName: a.katana_matched_name ?? null,
    imageUrl: a.image_url ?? null,
    isActive: a.is_active,
    sortOrder: a.sort_order,
    updatedAt: a.updated_at.toISOString(),
  };
}

/** Create a new storefront add-on (immutable SKU) with audit trail. */
export async function createStorefrontAddonAction(input: {
  addonSku: string;
  displayName: string;
  description?: string;
  priceDelta: number | string;
  applicableArchetypes?: string[];
  pricingMode?: string | null;
  sortOrder?: number;
  embedToken?: string | null;
}): Promise<
  { ok: true; addon: StorefrontAddonView } | { ok: false; error: string }
> {
  const { saveStorefrontAddonAction } = await import("../actions");
  return saveStorefrontAddonAction({
    addonSku: input.addonSku,
    displayName: input.displayName,
    description: input.description,
    priceDelta: input.priceDelta,
    applicableArchetypes: input.applicableArchetypes ?? [],
    isActive: true,
    pricingMode: input.pricingMode,
    sortOrder: input.sortOrder,
    embedToken: input.embedToken,
  });
}

/**
 * Soft-remove (deactivate) a storefront add-on and strip it from all product
 * assignments. Writes undoable portal_audit_log before/after.
 */
export async function removeStorefrontAddonAction(input: {
  addonSku: string;
  embedToken?: string | null;
}): Promise<
  | { ok: true; addon: StorefrontAddonView; unassignedCount: number }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  if (
    !canEditCatalogMerchandising({
      email: session.email,
      role: session.ghl_role,
      embedSession: isEmbedPrincipal(session),
      partnerSession: isPartnerSession(session),
    })
  ) {
    return { ok: false, error: "Forbidden: catalog merchandising edit denied." };
  }

  const addonSku = input.addonSku.trim().toUpperCase();
  if (!addonSku) return { ok: false, error: "Add-On SKU is required." };
  if (isRemovedStorefrontAddon(addonSku)) {
    return {
      ok: false,
      error: `${addonSku} is permanently retired and cannot be managed here.`,
    };
  }

  try {
    const db = getDb();
    const [existing] = await db
      .select()
      .from(ecommerce_storefront_addons)
      .where(eq(ecommerce_storefront_addons.addon_sku, addonSku))
      .limit(1);
    if (!existing) return { ok: false, error: `Add-on ${addonSku} not found.` };

    const listingRows = await db
      .select({
        id: ecommerce_listings.id,
        globalSku: ecommerce_listings.global_sku,
        assignedAddons: ecommerce_listings.assigned_addons,
      })
      .from(ecommerce_listings)
      .where(isNull(ecommerce_listings.archived_at));

    const beforeListings: Array<{
      id: string;
      global_sku: string;
      assigned_addons: AssignedAddonEntry[];
    }> = [];
    let unassignedCount = 0;

    for (const row of listingRows) {
      const current = normalizeAssignedAddonEntries(
        Array.isArray(row.assignedAddons) ? row.assignedAddons : [],
      );
      const next = current.filter(
        (e) => e.addonSku.trim().toUpperCase() !== addonSku,
      );
      if (next.length === current.length) continue;
      beforeListings.push({
        id: row.id,
        global_sku: row.globalSku,
        assigned_addons: current,
      });
      await db
        .update(ecommerce_listings)
        .set({ assigned_addons: next, updated_at: new Date() })
        .where(eq(ecommerce_listings.id, row.id));
      unassignedCount += 1;
    }

    const [saved] = await db
      .update(ecommerce_storefront_addons)
      .set({ is_active: false, updated_at: new Date() })
      .where(eq(ecommerce_storefront_addons.addon_sku, addonSku))
      .returning();

    if (!saved) return { ok: false, error: "Failed to deactivate add-on." };

    try {
      const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
        "@/server/ecommerce/portal-audit-log"
      );
      await writePortalAuditEntry({
        actor: {
          email: session.email,
          label: resolvePortalActorLabel(session.email, session.name),
        },
        actionType: "storefront_addon_saved",
        entityType: "addon",
        entityId: addonSku,
        entitySku: addonSku,
        summary: `Removed add-on ${addonSku} (deactivated + unassigned from ${unassignedCount} product(s))`,
        beforeState: {
          storefront_addons: [
            {
              addon_sku: existing.addon_sku,
              display_name: existing.display_name,
              description: existing.description,
              price_delta: existing.price_delta,
              pricing_mode: (existing as { pricing_mode?: string }).pricing_mode,
              applicable_archetypes: existing.applicable_archetypes,
              is_active: existing.is_active,
              sort_order: existing.sort_order,
            },
          ],
          listings: beforeListings,
        },
        afterState: {
          addon_sku: saved.addon_sku,
          is_active: false,
          unassignedCount,
        },
        undoable: true,
      });
    } catch {
      // audit must never block
    }

    revalidatePath("/embed/admin/master-catalog");
    revalidatePath("/partner/primeview-handoff");
    return {
      ok: true,
      addon: toStorefrontAddonView(saved),
      unassignedCount,
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Failed to remove storefront add-on"),
    };
  }
}

/** Assign (enable) or unassign (remove) an add-on on a single Hub product. */
export async function setProductAddonAssignmentAction(input: {
  listingId?: string | null;
  globalSku: string;
  addonSku: string;
  enabled: boolean;
  priceOverride?: number | null;
  embedToken?: string | null;
}): Promise<
  | {
      ok: true;
      globalSku: string;
      assignedAddons: AssignedAddonEntry[];
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  if (
    !canEditCatalogMerchandising({
      email: session.email,
      role: session.ghl_role,
      embedSession: isEmbedPrincipal(session),
      partnerSession: isPartnerSession(session),
    })
  ) {
    return { ok: false, error: "Forbidden: catalog merchandising edit denied." };
  }

  const globalSku = input.globalSku.trim().toUpperCase();
  const addonSku = input.addonSku.trim().toUpperCase();
  if (!globalSku || !addonSku) {
    return { ok: false, error: "Product SKU and Add-On SKU are required." };
  }
  if (isRemovedStorefrontAddon(addonSku)) {
    return { ok: false, error: `${addonSku} is retired and cannot be assigned.` };
  }

  try {
    const db = getDb();
    const [listing] = await db
      .select({
        id: ecommerce_listings.id,
        globalSku: ecommerce_listings.global_sku,
        assignedAddons: ecommerce_listings.assigned_addons,
      })
      .from(ecommerce_listings)
      .where(
        and(
          isNull(ecommerce_listings.archived_at),
          input.listingId
            ? eq(ecommerce_listings.id, input.listingId)
            : eq(ecommerce_listings.global_sku, globalSku),
        ),
      )
      .limit(1);

    if (!listing) return { ok: false, error: `Listing ${globalSku} not found.` };

    const before = normalizeAssignedAddonEntries(
      Array.isArray(listing.assignedAddons) ? listing.assignedAddons : [],
    );
    let after = before.filter(
      (e) => e.addonSku.trim().toUpperCase() !== addonSku,
    );
    if (input.enabled) {
      after.push({
        addonSku,
        enabled: true,
        priceOverride:
          input.priceOverride != null && Number.isFinite(Number(input.priceOverride))
            ? Number(input.priceOverride)
            : null,
      });
    }
    after = normalizeAssignedAddonEntries(after);

    await db
      .update(ecommerce_listings)
      .set({ assigned_addons: after, updated_at: new Date() })
      .where(eq(ecommerce_listings.id, listing.id));

    try {
      const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
        "@/server/ecommerce/portal-audit-log"
      );
      await writePortalAuditEntry({
        actor: {
          email: session.email,
          label: resolvePortalActorLabel(session.email, session.name),
        },
        actionType: "product_saved",
        entityType: "product",
        entityId: listing.id,
        entitySku: listing.globalSku,
        summary: input.enabled
          ? `Assigned add-on ${addonSku} to ${listing.globalSku}`
          : `Unassigned add-on ${addonSku} from ${listing.globalSku}`,
        beforeState: { assigned_addons: before },
        afterState: { assigned_addons: after },
        undoable: true,
      });
    } catch {
      // never block
    }

    revalidatePath("/embed/admin/master-catalog");
    return { ok: true, globalSku: listing.globalSku, assignedAddons: after };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(
        error,
        "Failed to update product add-on assignment",
      ),
    };
  }
}

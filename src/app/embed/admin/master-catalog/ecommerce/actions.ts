"use server";

/**
 * Phase-scoped Hub add-on create / remove / assign actions.
 * Re-exports existing storefront add-on actions and adds remove + per-product
 * assign/unassign with undoable portal_audit_log before/after rows.
 */

import { revalidatePath } from "next/cache";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import {
  ecommerce_listings,
  ecommerce_storefront_addons,
  finished_goods_catalog,
} from "@/server/db/schema";
import {
  calculateSectionalSetPrice,
  normalizeSectionalBundleConfig,
  readSectionalBundleFromListingMeta,
  writeSectionalBundleToListingMeta,
  writeSectionalMemberLinkToListingMeta,
  type SectionalBundleConfig,
  type SectionalComponentCatalogInfo,
} from "@/server/ecommerce/sectional-bundle-pure";
import { normalizeSizeChildDisplayTitle } from "@/server/ecommerce/title-clean";
import {
  isRemovedStorefrontAddon,
  normalizeAssignedAddonEntries,
  normalizePricingMode,
  type AssignedAddonEntry,
  type StorefrontAddonView,
} from "@/server/ecommerce/storefront-addons";
import { getPimSession, isEmbedPrincipal } from "@/lib/pim-audit";
import {
  AdminPriceGuardError,
  hasPriceValueChanged,
  requireAdminPriceEditAccess,
} from "@/server/ecommerce/admin-price-guard";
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
    model3dGlbUrl: a.model_3d_glb_url ?? null,
    model3dUsdzUrl: a.model_3d_usdz_url ?? null,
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
  imageUrl?: string | null;
  model3dGlbUrl?: string | null;
  model3dUsdzUrl?: string | null;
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
    imageUrl: input.imageUrl,
    model3dGlbUrl: input.model3dGlbUrl,
    model3dUsdzUrl: input.model3dUsdzUrl,
    sortOrder: input.sortOrder,
    embedToken: input.embedToken,
  });
}

/** Update an existing storefront add-on (full details including image/3D URLs). */
export async function updateStorefrontAddonAction(input: {
  addonSku: string;
  displayName: string;
  description?: string;
  priceDelta: number | string;
  applicableArchetypes?: string[];
  pricingMode?: string | null;
  imageUrl?: string | null;
  model3dGlbUrl?: string | null;
  model3dUsdzUrl?: string | null;
  isActive?: boolean;
  sortOrder?: number;
  embedToken?: string | null;
}): Promise<
  { ok: true; addon: StorefrontAddonView } | { ok: false; error: string }
> {
  const { saveStorefrontAddonAction } = await import("../actions");
  return saveStorefrontAddonAction({
    addonSku: input.addonSku,
    expectedAddonSku: input.addonSku,
    displayName: input.displayName,
    description: input.description,
    priceDelta: input.priceDelta,
    applicableArchetypes: input.applicableArchetypes ?? [],
    // Preserve existing Active state when the editor omits the flag (never force-on).
    ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
    pricingMode: input.pricingMode,
    imageUrl: input.imageUrl,
    model3dGlbUrl: input.model3dGlbUrl,
    model3dUsdzUrl: input.model3dUsdzUrl,
    sortOrder: input.sortOrder,
    embedToken: input.embedToken,
  });
}

/** One-click Active / storefront visibility toggle for a storefront add-on. */
export async function setStorefrontAddonActiveAction(input: {
  addonSku: string;
  isActive: boolean;
  embedToken?: string | null;
}): Promise<
  { ok: true; addon: StorefrontAddonView } | { ok: false; error: string }
> {
  const { setStorefrontAddonActiveFlagAction } = await import("../actions");
  return setStorefrontAddonActiveFlagAction(input);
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
              image_url: existing.image_url,
              model_3d_glb_url: existing.model_3d_glb_url,
              model_3d_usdz_url: existing.model_3d_usdz_url,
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

/**
 * 1-click Phase 1 Launch toggle on a single ecommerce listing.
 * Flips launch_phase between 'phase_1' and 'later' with undoable audit.
 * Never mutates prices, descriptions, or mia_approved.
 */
export async function toggleListingLaunchPhaseAction(input: {
  globalSku: string;
  listingId?: string | null;
  /** Explicit next phase; when omitted, toggles current value. */
  launchPhase?: "phase_1" | "later" | null;
  embedToken?: string | null;
}): Promise<
  | { ok: true; globalSku: string; launchPhase: "phase_1" | "later" }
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
  if (!globalSku) return { ok: false, error: "Product SKU is required." };

  try {
    const {
      normalizeLaunchPhase,
      toggleLaunchPhase,
      launchPhaseLabel,
    } = await import("@/server/ecommerce/launch-phase");
    const db = getDb();
    const [listing] = await db
      .select({
        id: ecommerce_listings.id,
        globalSku: ecommerce_listings.global_sku,
        launchPhase: ecommerce_listings.launch_phase,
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

    const beforePhase = normalizeLaunchPhase(listing.launchPhase);
    const afterPhase = input.launchPhase
      ? normalizeLaunchPhase(input.launchPhase)
      : toggleLaunchPhase(beforePhase);

    if (beforePhase === afterPhase) {
      return { ok: true, globalSku: listing.globalSku, launchPhase: afterPhase };
    }

    await db
      .update(ecommerce_listings)
      .set({ launch_phase: afterPhase, updated_at: new Date() })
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
        actionType: "listing_launch_phase_changed",
        entityType: "product",
        entityId: listing.id,
        entitySku: listing.globalSku,
        summary: `Set ${listing.globalSku} launch phase to ${launchPhaseLabel(afterPhase)}`,
        beforeState: {
          listings: [
            {
              id: listing.id,
              global_sku: listing.globalSku,
              launch_phase: beforePhase,
            },
          ],
        },
        afterState: {
          listings: [
            {
              id: listing.id,
              global_sku: listing.globalSku,
              launch_phase: afterPhase,
            },
          ],
        },
        undoable: true,
      });
    } catch {
      // Audit must never block the mutation
    }

    revalidatePath("/embed/admin/master-catalog");
    return { ok: true, globalSku: listing.globalSku, launchPhase: afterPhase };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(
        error,
        "Failed to toggle listing launch phase",
      ),
    };
  }
}

/** Read-only Hub vs Woo (dev2) discrepancy preview for one catalog row. */
export async function previewWooHubRowDiscrepancyAction(input: {
  globalSku: string;
  embedToken?: string | null;
}): Promise<
  | {
      ok: true;
      discrepancy: import("@/server/ecommerce/woo-row-discrepancy").WooHubRowDiscrepancy;
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };

  try {
    const {
      loadHubRowSnapshot,
      fetchWooSnapshotForHubSku,
      computeWooHubRowDiffs,
      attachPriceConflictBanner,
      loadHubFamilyVariationSides,
    } = await import("@/server/ecommerce/woo-row-discrepancy");
    const { loadHubSkuRoster } = await import(
      "@/server/ecommerce/hub-sku-roster"
    );

    const hub = await loadHubRowSnapshot(input.globalSku);
    if (!hub) {
      return { ok: false, error: `Listing ${input.globalSku} not found.` };
    }
    const { loadMergedStorefrontAddonCatalog } = await import(
      "@/server/ecommerce/standard-catalog-upgrades"
    );
    const [woo, hubVariations, catalogAddons] = await Promise.all([
      fetchWooSnapshotForHubSku(hub.wooSku || hub.globalSku),
      loadHubFamilyVariationSides(hub.globalSku),
      loadMergedStorefrontAddonCatalog().catch(() => null),
    ]);
    const { stagingPushGuardrailMessage } = await import(
      "@/server/ecommerce/portal-readiness"
    );
    let discrepancy = computeWooHubRowDiffs({
      hub,
      woo,
      hubVariations,
      liveWriteActive: stagingPushGuardrailMessage().liveWrite,
      catalogAddons,
    });
    try {
      const roster = await loadHubSkuRoster();
      discrepancy = attachPriceConflictBanner(discrepancy, roster);
    } catch {
      // Roster optional for preview banner
    }
    return { ok: true, discrepancy };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(
        error,
        "Failed to preview Hub vs Woo discrepancy",
      ),
    };
  }
}

/**
 * Apply operator Keep Hub / Accept Woo choices for one SKU, then 1-by-1 push
 * to Woo (Hub-assigned add-ons exclusive, media/3D, catalog fields).
 */
export async function resolveAndSyncHubWooRowAction(input: {
  globalSku: string;
  fieldChoices?: Partial<
    Record<
      import("@/server/ecommerce/woo-row-discrepancy").WooHubDiffField,
      import("@/server/ecommerce/woo-row-discrepancy").WooFieldChoice
    >
  >;
  embedToken?: string | null;
}): Promise<
  | {
      ok: true;
      globalSku: string;
      appliedFields: string[];
      pushed: boolean;
      dryRun?: boolean;
      liveWriteActive?: boolean;
      preservedWebsiteCategories?: boolean;
      pushError?: string;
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
  if (!globalSku) return { ok: false, error: "Product SKU is required." };

  try {
    const {
      loadHubRowSnapshot,
      fetchWooSnapshotForHubSku,
      computeWooHubRowDiffs,
      applyWooHubFieldChoices,
      loadHubFamilyVariationSides,
    } = await import("@/server/ecommerce/woo-row-discrepancy");
    const { resolvePortalActorLabel, writePortalAuditEntry } = await import(
      "@/server/ecommerce/portal-audit-log"
    );
    const { pushSkuToWoo } = await import("../actions");

    const hub = await loadHubRowSnapshot(globalSku);
    if (!hub) return { ok: false, error: `Listing ${globalSku} not found.` };

    const { loadMergedStorefrontAddonCatalog } = await import(
      "@/server/ecommerce/standard-catalog-upgrades"
    );
    const [woo, hubVariations, catalogAddons] = await Promise.all([
      fetchWooSnapshotForHubSku(hub.wooSku || hub.globalSku),
      loadHubFamilyVariationSides(hub.globalSku),
      loadMergedStorefrontAddonCatalog().catch(() => null),
    ]);
    const { stagingPushGuardrailMessage } = await import(
      "@/server/ecommerce/portal-readiness"
    );
    const { blockChildSlugSyncChoice, resolveCategorySyncProtection } =
      await import("@/server/ecommerce/hub-woo-child-variation-pure");
    const discrepancy = computeWooHubRowDiffs({
      hub,
      woo,
      hubVariations,
      liveWriteActive: stagingPushGuardrailMessage().liveWrite,
      catalogAddons,
    });
    const actor = {
      email: session.email,
      label: resolvePortalActorLabel(session.email, session.name),
    };

    // Hard guard: child -LS/-RS / size rows can never Accept Woo (or keep-hub push)
    // a Website Address Name onto the shared parent product listing.
    // Category protection: Website Categories & Options defaults to Use Website
    // ("accept_woo") so existing featured/catalog page assignments are preserved
    // unless the operator explicitly chooses Use Hub ("keep_hub").
    const safeChoices: Partial<
      Record<
        import("@/server/ecommerce/woo-row-discrepancy").WooHubDiffField,
        import("@/server/ecommerce/woo-row-discrepancy").WooFieldChoice
      >
    > = { ...(input.fieldChoices ?? {}) };
    const slugBlock = blockChildSlugSyncChoice({
      field: "slug",
      isChildVariation: discrepancy.isChildVariation,
      slugOwnedByParent: discrepancy.slugOwnedByParent,
    });
    if (slugBlock.blocked) {
      safeChoices.slug = "keep_hub";
    }
    const categoryProtection = resolveCategorySyncProtection(
      safeChoices.category_attributes,
    );
    safeChoices.category_attributes = categoryProtection.effectiveChoice;

    const applied = await applyWooHubFieldChoices({
      hub,
      fields: discrepancy.fields,
      choices: safeChoices,
      actor,
    });

    const pushed = await pushSkuToWoo(globalSku, input.embedToken, {
      preserveWebsiteCategories: categoryProtection.preserveWebsiteCategories,
    });
    try {
      await writePortalAuditEntry({
        actor,
        actionType: "woo_catalog_pushed",
        entityType: "woo_sync",
        entityId: hub.id,
        entitySku: globalSku,
        summary: pushed.ok
          ? `Sync This Item pushed ${globalSku} to Woo (applied: ${applied.applied.map((a) => a.field).join(", ") || "keep_hub"}; website categories: ${categoryProtection.preserveWebsiteCategories ? "preserved" : "explicit_override"})`
          : `Sync This Item push failed for ${globalSku}: ${"error" in pushed ? pushed.error : "unknown"}`,
        beforeState: {
          fieldChoices: safeChoices,
          preserveWebsiteCategories: categoryProtection.preserveWebsiteCategories,
          applied: applied.applied,
        },
        afterState: {
          pushOk: pushed.ok,
          preserveWebsiteCategories: categoryProtection.preserveWebsiteCategories,
          ...(pushed.ok
            ? { productId: "productId" in pushed ? pushed.productId : null }
            : { error: "error" in pushed ? pushed.error : null }),
        },
        undoable: false,
        batchId: applied.batchId,
      });
    } catch {
      // never block
    }

    revalidatePath("/embed/admin/master-catalog");
    if (!pushed.ok) {
      return {
        ok: true,
        globalSku,
        appliedFields: applied.applied.map((a) => a.field),
        pushed: false,
        dryRun: false,
        liveWriteActive: discrepancy.liveWriteActive,
        preservedWebsiteCategories: categoryProtection.preserveWebsiteCategories,
        pushError: pushed.error,
      };
    }
    return {
      ok: true,
      globalSku,
      appliedFields: applied.applied.map((a) => a.field),
      pushed: true,
      dryRun: "dryRun" in pushed ? Boolean(pushed.dryRun) : false,
      liveWriteActive: discrepancy.liveWriteActive,
      preservedWebsiteCategories: categoryProtection.preserveWebsiteCategories,
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(
        error,
        "Failed to resolve/sync Hub vs Woo row",
      ),
    };
  }
}

/** Discover multi-source photo candidates for the +Photo line-item picker. */
export async function discoverProductPhotoCandidatesAction(input: {
  globalSku: string;
  embedToken?: string | null;
}): Promise<
  | {
      ok: true;
      candidates: import("@/lib/photo-picker-candidates").PhotoCandidate[];
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };

  const globalSku = input.globalSku.trim().toUpperCase();
  if (!globalSku) return { ok: false, error: "Product SKU is required." };

  try {
    const { collectPhotoCandidates } = await import("@/lib/photo-picker-candidates");
    const { getDb } = await import("@/server/db/client");
    const { and, desc, eq, isNull } = await import("drizzle-orm");
    const {
      ecommerce_listings,
      finished_goods_catalog,
      cad_asset_revisions,
    } = await import("@/server/db/schema");
    const { fetchWooSnapshotForHubSku } = await import(
      "@/server/ecommerce/woo-row-discrepancy"
    );

    const db = getDb();
    const [listing] = await db
      .select({
        globalSku: ecommerce_listings.global_sku,
        wooSku: ecommerce_listings.woo_sku,
        posterUrl: ecommerce_listings.model_3d_poster_url,
        galleryImageUrls: ecommerce_listings.gallery_image_urls,
        imageUrl: finished_goods_catalog.image_url,
      })
      .from(ecommerce_listings)
      .leftJoin(
        finished_goods_catalog,
        eq(finished_goods_catalog.global_sku, ecommerce_listings.global_sku),
      )
      .where(
        and(
          isNull(ecommerce_listings.archived_at),
          eq(ecommerce_listings.global_sku, globalSku),
        ),
      )
      .limit(1);

    if (!listing) {
      return { ok: false, error: `Listing ${globalSku} not found.` };
    }

    const [cadRow] = await db
      .select({
        renderUrls: cad_asset_revisions.render_urls,
        glbUrl: cad_asset_revisions.glb_url,
      })
      .from(cad_asset_revisions)
      .where(eq(cad_asset_revisions.canonical_sku, globalSku))
      .orderBy(desc(cad_asset_revisions.revision))
      .limit(1);

    let wooPrimary: string | null = null;
    let wooGallery: string[] = [];
    let wooVariationUrls: string[] = [];
    try {
      const woo = await fetchWooSnapshotForHubSku(listing.wooSku || globalSku);
      wooPrimary = woo?.imageUrl ?? null;
      wooGallery = woo?.galleryImageUrls ?? [];
      wooVariationUrls = (woo?.variations ?? [])
        .map((v) => v.imageUrl)
        .filter((u): u is string => Boolean(u));
    } catch {
      // Woo optional for candidate discovery
    }

    const cadRenders = Array.isArray(cadRow?.renderUrls)
      ? (cadRow!.renderUrls as string[])
      : [];

    const candidates = collectPhotoCandidates({
      hubImageUrl: listing.imageUrl,
      posterUrl: listing.posterUrl,
      galleryUrls: Array.isArray(listing.galleryImageUrls)
        ? (listing.galleryImageUrls as string[])
        : [],
      wooPrimaryUrl: wooPrimary,
      wooGalleryUrls: wooGallery,
      wooVariationUrls,
      cadRenderUrls: cadRenders,
      katanaImageUrl: null,
      drizzleUrls: [
        listing.imageUrl,
        listing.posterUrl,
        ...(Array.isArray(listing.galleryImageUrls)
          ? (listing.galleryImageUrls as string[])
          : []),
      ].filter((u): u is string => typeof u === "string" && u.trim().length > 0),
    });

    return { ok: true, candidates };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(
        error,
        "Failed to discover product photo candidates",
      ),
    };
  }
}

/** Set Hub primary image (+ listing poster) from an existing URL ? undoable. */
export async function setProductPrimaryImageAction(input: {
  globalSku: string;
  imageUrl: string;
  embedToken?: string | null;
}): Promise<{ ok: true; imageUrl: string } | { ok: false; error: string }> {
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
  const imageUrl = input.imageUrl.trim();
  if (!globalSku) return { ok: false, error: "Product SKU is required." };
  if (!imageUrl || !/^https?:\/\//i.test(imageUrl)) {
    return { ok: false, error: "A valid http(s) image URL is required." };
  }
  if (/\.(glb|gltf|usdz)(\?|$)/i.test(imageUrl)) {
    return { ok: false, error: "Mesh URLs cannot be set as the primary photo." };
  }

  try {
    const db = getDb();
    const [listing] = await db
      .select({
        id: ecommerce_listings.id,
        globalSku: ecommerce_listings.global_sku,
        wooSku: ecommerce_listings.woo_sku,
        posterUrl: ecommerce_listings.model_3d_poster_url,
      })
      .from(ecommerce_listings)
      .where(
        and(
          isNull(ecommerce_listings.archived_at),
          eq(ecommerce_listings.global_sku, globalSku),
        ),
      )
      .limit(1);
    if (!listing) return { ok: false, error: `Listing ${globalSku} not found.` };

    const [catalog] = await db
      .select({ imageUrl: finished_goods_catalog.image_url })
      .from(finished_goods_catalog)
      .where(eq(finished_goods_catalog.global_sku, globalSku))
      .limit(1);

    const before = {
      image_url: catalog?.imageUrl ?? null,
      model_3d_poster_url: listing.posterUrl ?? null,
    };
    const after = {
      image_url: imageUrl,
      model_3d_poster_url: imageUrl,
    };

    await db
      .insert(finished_goods_catalog)
      .values({
        global_sku: globalSku,
        image_url: imageUrl,
        updated_at: new Date(),
        updated_by: session.email,
      })
      .onConflictDoUpdate({
        target: finished_goods_catalog.global_sku,
        set: {
          image_url: imageUrl,
          updated_at: new Date(),
          updated_by: session.email,
        },
      });

    await db
      .update(ecommerce_listings)
      .set({
        model_3d_poster_url: imageUrl,
        model_3d_updated_at: new Date(),
        updated_at: new Date(),
      })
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
        actionType: "media_uploaded",
        entityType: "product",
        entityId: listing.id,
        entitySku: globalSku,
        summary: `Set primary product photo for ${globalSku} from existing source`,
        beforeState: {
          listings: [
            {
              id: listing.id,
              global_sku: listing.globalSku,
              woo_sku: listing.wooSku,
              model_3d_poster_url: before.model_3d_poster_url,
            },
          ],
          catalog: [{ global_sku: globalSku, image_url: before.image_url }],
        },
        afterState: {
          listings: [
            {
              id: listing.id,
              global_sku: listing.globalSku,
              woo_sku: listing.wooSku,
              model_3d_poster_url: after.model_3d_poster_url,
            },
          ],
          catalog: [{ global_sku: globalSku, image_url: after.image_url }],
        },
        undoable: true,
      });
    } catch {
      // audit must never block
    }

    revalidatePath("/embed/admin/master-catalog");
    return { ok: true, imageUrl };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Failed to set primary product image"),
    };
  }
}

/** Clear Hub primary image (+ listing poster) ? undoable. */
export async function clearProductPrimaryImageAction(input: {
  globalSku: string;
  embedToken?: string | null;
}): Promise<{ ok: true } | { ok: false; error: string }> {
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
  if (!globalSku) return { ok: false, error: "Product SKU is required." };

  try {
    const db = getDb();
    const [listing] = await db
      .select({
        id: ecommerce_listings.id,
        globalSku: ecommerce_listings.global_sku,
        wooSku: ecommerce_listings.woo_sku,
        posterUrl: ecommerce_listings.model_3d_poster_url,
      })
      .from(ecommerce_listings)
      .where(
        and(
          isNull(ecommerce_listings.archived_at),
          eq(ecommerce_listings.global_sku, globalSku),
        ),
      )
      .limit(1);
    if (!listing) return { ok: false, error: `Listing ${globalSku} not found.` };

    const [catalog] = await db
      .select({ imageUrl: finished_goods_catalog.image_url })
      .from(finished_goods_catalog)
      .where(eq(finished_goods_catalog.global_sku, globalSku))
      .limit(1);

    const before = {
      image_url: catalog?.imageUrl ?? null,
      model_3d_poster_url: listing.posterUrl ?? null,
    };

    await db
      .insert(finished_goods_catalog)
      .values({
        global_sku: globalSku,
        image_url: null,
        updated_at: new Date(),
        updated_by: session.email,
      })
      .onConflictDoUpdate({
        target: finished_goods_catalog.global_sku,
        set: {
          image_url: null,
          updated_at: new Date(),
          updated_by: session.email,
        },
      });

    await db
      .update(ecommerce_listings)
      .set({
        model_3d_poster_url: null,
        model_3d_updated_at: new Date(),
        updated_at: new Date(),
      })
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
        actionType: "media_uploaded",
        entityType: "product",
        entityId: listing.id,
        entitySku: globalSku,
        summary: `Cleared primary product photo for ${globalSku}`,
        beforeState: {
          listings: [
            {
              id: listing.id,
              global_sku: listing.globalSku,
              woo_sku: listing.wooSku,
              model_3d_poster_url: before.model_3d_poster_url,
            },
          ],
          catalog: [{ global_sku: globalSku, image_url: before.image_url }],
        },
        afterState: {
          listings: [
            {
              id: listing.id,
              global_sku: listing.globalSku,
              woo_sku: listing.wooSku,
              model_3d_poster_url: null,
            },
          ],
          catalog: [{ global_sku: globalSku, image_url: null }],
        },
        undoable: true,
      });
    } catch {
      // audit must never block
    }

    revalidatePath("/embed/admin/master-catalog");
    return { ok: true };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Failed to clear primary product image"),
    };
  }
}

export async function getStorefrontLayoutPolicyAction(
  embedToken?: string | null,
): Promise<
  | {
      ok: true;
      policy: import("@/server/ecommerce/storefront-layout-policy").StorefrontLayoutPolicy;
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  const { loadStorefrontLayoutPolicy } = await import(
    "@/server/ecommerce/storefront-layout-policy"
  );
  const policy = await loadStorefrontLayoutPolicy();
  return { ok: true, policy };
}

/** Live partner / PrimeView handoff — saved layout + plain-English build directives. */
export async function getPartnerStorefrontLayoutHandoffAction(
  embedToken?: string | null,
): Promise<
  | {
      ok: true;
      storefrontLayout: import("@/server/ecommerce/primeview-handoff-ssot").PartnerStorefrontLayoutHandoff;
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  const { buildPartnerStorefrontLayoutHandoff } = await import(
    "@/server/ecommerce/primeview-handoff-ssot"
  );
  const storefrontLayout = await buildPartnerStorefrontLayoutHandoff();
  return { ok: true, storefrontLayout };
}

/** Client-safe preview bundle — keeps DB policy module off the browser graph. */
export async function getStorefrontLayoutPreviewBundleAction(
  embedToken?: string | null,
): Promise<
  | {
      ok: true;
      policy: import("@/server/ecommerce/storefront-layout-policy").StorefrontLayoutPolicy;
      guidance: readonly import("@/server/ecommerce/storefront-layout-policy").StorefrontLayoutGuidance[];
      consequenceWarning: string;
      products: import("@/server/ecommerce/storefront-layout-policy").LayoutPreviewProductDescriptor[];
      pickerOptions: import("@/server/ecommerce/storefront-layout-policy").LayoutPreviewPickerOption[];
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  const {
    STOREFRONT_LAYOUT_CONSEQUENCE_WARNING,
    STOREFRONT_LAYOUT_GUIDANCE,
    buildAllLayoutPreviewDescriptors,
    loadFeaturedLayoutPreviewDescriptors,
    loadLayoutPreviewPickerOptions,
    loadStorefrontLayoutPolicy,
  } = await import("@/server/ecommerce/storefront-layout-policy");
  const policy = await loadStorefrontLayoutPolicy();
  let products = buildAllLayoutPreviewDescriptors();
  let pickerOptions: import("@/server/ecommerce/storefront-layout-policy").LayoutPreviewPickerOption[] =
    [];
  try {
    const [featured, options] = await Promise.all([
      loadFeaturedLayoutPreviewDescriptors(),
      loadLayoutPreviewPickerOptions(),
    ]);
    products = featured;
    pickerOptions = options;
  } catch {
    // Fall back to pure featured descriptors when catalog read is unavailable.
    pickerOptions = products.map((p) => ({
      sku: p.sku,
      title: p.title,
      listingId: p.listingId,
      isFeatured: true,
      featuredId: p.featuredId,
    }));
  }
  return {
    ok: true,
    policy,
    guidance: STOREFRONT_LAYOUT_GUIDANCE,
    consequenceWarning: STOREFRONT_LAYOUT_CONSEQUENCE_WARNING,
    products,
    pickerOptions,
  };
}

export async function getStorefrontLayoutPreviewProductAction(input: {
  sku: string;
  embedToken?: string | null;
}): Promise<
  | {
      ok: true;
      product: import("@/server/ecommerce/storefront-layout-policy").LayoutPreviewProductDescriptor;
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  const sku = String(input.sku ?? "").trim();
  if (!sku) {
    return { ok: false, error: "Choose a product to preview." };
  }
  try {
    const {
      loadLayoutPreviewProductDescriptor,
      featuredIdForSku,
      buildLayoutPreviewProductDescriptor,
    } = await import("@/server/ecommerce/storefront-layout-policy");
    const product = await loadLayoutPreviewProductDescriptor(sku);
    if (product) return { ok: true, product };
    const featuredId = featuredIdForSku(sku);
    if (featuredId) {
      return { ok: true, product: buildLayoutPreviewProductDescriptor(featuredId) };
    }
    return {
      ok: false,
      error: "That product was not found in the Master Catalog. Pick another product.",
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Failed to load product for layout preview"),
    };
  }
}

export async function setStorefrontLayoutPolicyAction(input: {
  layoutId: import("@/server/ecommerce/storefront-layout-policy").StorefrontLayoutId;
  embedToken?: string | null;
}): Promise<
  | {
      ok: true;
      policy: import("@/server/ecommerce/storefront-layout-policy").StorefrontLayoutPolicy;
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  if (isPartnerSession(session)) {
    return {
      ok: false,
      error: "Only CC Patio internal operators can change the storefront layout.",
    };
  }
  const {
    isStorefrontLayoutId,
    saveStorefrontLayoutPolicy,
  } = await import("@/server/ecommerce/storefront-layout-policy");
  if (!isStorefrontLayoutId(input.layoutId)) {
    return { ok: false, error: "Choose Clean Stacked Sections, Step-by-Step Guided Flow, or Split / Tabbed Showroom View." };
  }
  try {
    const { after } = await saveStorefrontLayoutPolicy({
      layoutId: input.layoutId,
      updatedByEmail: session.email,
    });
    revalidatePath("/embed/admin/master-catalog");
    revalidatePath("/partner/primeview-handoff");
    return { ok: true, policy: after };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Failed to save storefront layout"),
    };
  }
}

export type ModalHubAddonChecklistItem = {
  addonSku: string;
  displayName: string;
  description: string;
  catalogPrice: number;
  pricingMode: "flat" | "per_arm";
  enabled: boolean;
  priceOverride: number | null;
  effectivePrice: number;
  websiteUpgradePrice: number | null;
  websiteUpgradeLabel: string | null;
};

async function rebuildHubWooDiscrepancyForModal(input: {
  globalSku: string;
  cachedWoo?: import("@/server/ecommerce/woo-row-discrepancy").WooProductSnapshot | null;
  catalogAddons?: StorefrontAddonView[] | null;
  assignedAddonsOverride?: AssignedAddonEntry[] | null;
}): Promise<
  import("@/server/ecommerce/woo-row-discrepancy").WooHubRowDiscrepancy | null
> {
  const {
    loadHubRowSnapshot,
    fetchWooSnapshotForHubSku,
    computeWooHubRowDiffs,
    attachPriceConflictBanner,
    loadHubFamilyVariationSides,
  } = await import("@/server/ecommerce/woo-row-discrepancy");
  const { loadMergedStorefrontAddonCatalog } = await import(
    "@/server/ecommerce/standard-catalog-upgrades"
  );
  const { stagingPushGuardrailMessage } = await import(
    "@/server/ecommerce/portal-readiness"
  );
  const { loadHubSkuRoster } = await import("@/server/ecommerce/hub-sku-roster");

  const loadedHub = await loadHubRowSnapshot(input.globalSku);
  if (!loadedHub) return null;
  const hub =
    input.assignedAddonsOverride != null
      ? { ...loadedHub, assignedAddons: input.assignedAddonsOverride }
      : loadedHub;

  const [woo, hubVariations, catalogAddons] = await Promise.all([
    input.cachedWoo != null
      ? Promise.resolve(input.cachedWoo)
      : fetchWooSnapshotForHubSku(hub.wooSku || hub.globalSku),
    loadHubFamilyVariationSides(hub.globalSku),
    input.catalogAddons && input.catalogAddons.length > 0
      ? Promise.resolve(input.catalogAddons)
      : loadMergedStorefrontAddonCatalog().catch(() => null),
  ]);

  let discrepancy = computeWooHubRowDiffs({
    hub,
    woo,
    hubVariations,
    liveWriteActive: stagingPushGuardrailMessage().liveWrite,
    catalogAddons,
  });
  try {
    const roster = await loadHubSkuRoster();
    discrepancy = attachPriceConflictBanner(discrepancy, roster);
  } catch {
    // Roster banner optional
  }
  return discrepancy;
}

/**
 * Load all active Hub catalog add-ons + current SKU assignments + family siblings
 * + detected website extra-field upgrades for the inline Hub vs Woo modal editor.
 */
export async function loadProductHubAddonsForModalAction(
  input:
    | string
    | {
        sku: string;
        embedToken?: string | null;
        websiteExtraFields?: string | null;
      },
): Promise<
  | {
      ok: true;
      sku: string;
      productName: string;
      catalogAddons: StorefrontAddonView[];
      assignedAddons: AssignedAddonEntry[];
      items: ModalHubAddonChecklistItem[];
      familySiblingSkus: string[];
      familySiblingCount: number;
      detectedWebsiteUpgrades: import("@/server/ecommerce/hub-woo-upgrade-matcher-pure").ParsedWebsiteUpgrade[];
    }
  | { ok: false; error: string }
> {
  const opts = typeof input === "string" ? { sku: input } : input;
  const session = await resolvePortalSession(opts.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };

  const sku = opts.sku.trim().toUpperCase();
  if (!sku) return { ok: false, error: "Product code is required." };

  try {
    const { loadMergedStorefrontAddonCatalog } = await import(
      "@/server/ecommerce/standard-catalog-upgrades"
    );
    const {
      armCountForAddonPricing,
      canonicalizeStorefrontAddonSku,
      computeAddonLinePrice,
      applyTopAddonMigrationAssignments,
    } = await import("@/server/ecommerce/storefront-addons");
    const { websiteFamilyKeyFor } = await import(
      "@/server/ecommerce/website-families"
    );
    const {
      matchCatalogAddonForUpgrade,
      parseWebsiteExtraFieldUpgrades,
    } = await import("@/server/ecommerce/hub-woo-upgrade-matcher-pure");

    const db = getDb();
    const [catalogAddons, [listing]] = await Promise.all([
      loadMergedStorefrontAddonCatalog(),
      db
        .select({
          id: ecommerce_listings.id,
          globalSku: ecommerce_listings.global_sku,
          productName: ecommerce_listings.product_name,
          storefrontDisplayTitle: ecommerce_listings.storefront_display_title,
          assignedAddons: ecommerce_listings.assigned_addons,
        })
        .from(ecommerce_listings)
        .where(
          and(
            isNull(ecommerce_listings.archived_at),
            eq(ecommerce_listings.global_sku, sku),
          ),
        )
        .limit(1),
    ]);

    if (!listing) {
      return { ok: false, error: `Product ${sku} was not found in Hub.` };
    }

    const targetFamilyKey = websiteFamilyKeyFor({
      globalSku: listing.globalSku,
      productName: listing.productName,
      storefrontDisplayTitle: null,
    });
    const allListings = await db
      .select({
        id: ecommerce_listings.id,
        globalSku: ecommerce_listings.global_sku,
        productName: ecommerce_listings.product_name,
      })
      .from(ecommerce_listings)
      .where(isNull(ecommerce_listings.archived_at));

    const familySiblingSkus = allListings
      .filter(
        (row) =>
          row.id !== listing.id &&
          websiteFamilyKeyFor({
            globalSku: row.globalSku,
            productName: row.productName,
            storefrontDisplayTitle: null,
          }) === targetFamilyKey,
      )
      .map((row) => row.globalSku);

    const assignedAddons = applyTopAddonMigrationAssignments(
      Array.isArray(listing.assignedAddons)
        ? (listing.assignedAddons as AssignedAddonEntry[])
        : [],
      targetFamilyKey,
    );
    const assignedBySku = new Map<string, AssignedAddonEntry>();
    for (const entry of assignedAddons) {
      assignedBySku.set(canonicalizeStorefrontAddonSku(entry.addonSku), entry);
    }

    const parsedExtras = parseWebsiteExtraFieldUpgrades(
      opts.websiteExtraFields ?? null,
    );
    const upgradeByAddonSku = new Map<
      string,
      { price: number; label: string }
    >();
    for (const u of parsedExtras.upgrades) {
      const catHit = matchCatalogAddonForUpgrade(catalogAddons, u.key);
      const keySku = canonicalizeStorefrontAddonSku(
        catHit?.addonSku ?? u.canonicalAddonSku,
      );
      upgradeByAddonSku.set(keySku, { price: u.websitePrice, label: u.label });
    }

    const armCount = armCountForAddonPricing(listing.globalSku);
    const activeCatalog = catalogAddons.filter(
      (a) => a.isActive && !isRemovedStorefrontAddon(a.addonSku),
    );
    const items: ModalHubAddonChecklistItem[] = activeCatalog.map((addon) => {
      const canonical = canonicalizeStorefrontAddonSku(addon.addonSku);
      const entry = assignedBySku.get(canonical);
      const pricingMode = normalizePricingMode(addon.pricingMode, addon.addonSku);
      const unit =
        entry?.priceOverride != null && Number.isFinite(entry.priceOverride)
          ? entry.priceOverride
          : addon.priceDelta;
      const computed = computeAddonLinePrice({
        unitPrice: unit,
        pricingMode,
        armCount,
      });
      const webUpgrade = upgradeByAddonSku.get(canonical) ?? null;
      return {
        addonSku: addon.addonSku,
        displayName: addon.displayName,
        description: addon.description,
        catalogPrice: addon.priceDelta,
        pricingMode,
        enabled: Boolean(entry?.enabled),
        priceOverride: entry?.priceOverride ?? null,
        effectivePrice: computed.priceDelta,
        websiteUpgradePrice: webUpgrade?.price ?? null,
        websiteUpgradeLabel: webUpgrade?.label ?? null,
      };
    });

    return {
      ok: true,
      sku: listing.globalSku,
      productName:
        listing.storefrontDisplayTitle || listing.productName || listing.globalSku,
      catalogAddons: activeCatalog,
      assignedAddons,
      items,
      familySiblingSkus,
      familySiblingCount: familySiblingSkus.length,
      detectedWebsiteUpgrades: parsedExtras.upgrades,
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(
        error,
        "Failed to load Hub add-ons for this product",
      ),
    };
  }
}

/**
 * Save checked Hub add-ons & per-item prices from inside the Hub vs Woo modal,
 * optionally applying to all sizes in the product family, and return updated
 * Hub vs Woo comparison data so the modal refreshes in place without closing.
 */
export async function saveProductHubAddonsFromModalAction(input: {
  sku: string;
  assignments: AssignedAddonEntry[];
  applyToWebsiteFamily?: boolean;
  embedToken?: string | null;
  cachedWoo?: import("@/server/ecommerce/woo-row-discrepancy").WooProductSnapshot | null;
}): Promise<
  | {
      ok: true;
      sku: string;
      assignedAddons: AssignedAddonEntry[];
      updatedSiblingSkus: string[];
      discrepancy: import("@/server/ecommerce/woo-row-discrepancy").WooHubRowDiscrepancy | null;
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

  const sku = input.sku.trim().toUpperCase();
  if (!sku) return { ok: false, error: "Product code is required." };

  try {
    const { loadMergedStorefrontAddonCatalog } = await import(
      "@/server/ecommerce/standard-catalog-upgrades"
    );
    const { websiteFamilyKeyFor } = await import(
      "@/server/ecommerce/website-families"
    );
    const catalogAddons = await loadMergedStorefrontAddonCatalog();
    const normalized = normalizeAssignedAddonEntries(input.assignments ?? []);

    const db = getDb();
    const [listing] = await db
      .select({
        id: ecommerce_listings.id,
        globalSku: ecommerce_listings.global_sku,
        productName: ecommerce_listings.product_name,
        assignedAddons: ecommerce_listings.assigned_addons,
      })
      .from(ecommerce_listings)
      .where(
        and(
          isNull(ecommerce_listings.archived_at),
          eq(ecommerce_listings.global_sku, sku),
        ),
      )
      .limit(1);

    if (!listing) {
      return { ok: false, error: `Product ${sku} was not found in Hub.` };
    }

    const beforePrimary = normalizeAssignedAddonEntries(
      Array.isArray(listing.assignedAddons)
        ? (listing.assignedAddons as AssignedAddonEntry[])
        : [],
    );

    await db
      .update(ecommerce_listings)
      .set({ assigned_addons: normalized, updated_at: new Date() })
      .where(eq(ecommerce_listings.id, listing.id));

    const updatedSiblingSkus: string[] = [];
    const beforeSiblings: Array<{
      id: string;
      global_sku: string;
      assigned_addons: AssignedAddonEntry[];
    }> = [];

    if (input.applyToWebsiteFamily) {
      const targetFamilyKey = websiteFamilyKeyFor({
        globalSku: listing.globalSku,
        productName: listing.productName,
        storefrontDisplayTitle: null,
      });
      const allListings = await db
        .select({
          id: ecommerce_listings.id,
          globalSku: ecommerce_listings.global_sku,
          productName: ecommerce_listings.product_name,
          assignedAddons: ecommerce_listings.assigned_addons,
        })
        .from(ecommerce_listings)
        .where(isNull(ecommerce_listings.archived_at));

      for (const sib of allListings) {
        if (sib.id === listing.id) continue;
        const sibKey = websiteFamilyKeyFor({
          globalSku: sib.globalSku,
          productName: sib.productName,
          storefrontDisplayTitle: null,
        });
        if (sibKey !== targetFamilyKey) continue;
        beforeSiblings.push({
          id: sib.id,
          global_sku: sib.globalSku,
          assigned_addons: normalizeAssignedAddonEntries(
            Array.isArray(sib.assignedAddons)
              ? (sib.assignedAddons as AssignedAddonEntry[])
              : [],
          ),
        });
        await db
          .update(ecommerce_listings)
          .set({ assigned_addons: normalized, updated_at: new Date() })
          .where(eq(ecommerce_listings.id, sib.id));
        updatedSiblingSkus.push(sib.globalSku);
      }
    }

    try {
      const { writePortalAuditEntry, resolvePortalActorLabel } = await import(
        "@/server/ecommerce/portal-audit-log"
      );
      const enabledCount = normalized.filter((a) => a.enabled).length;
      await writePortalAuditEntry({
        actor: {
          email: session.email,
          label: resolvePortalActorLabel(session.email, session.name),
        },
        actionType: "product_updated",
        entityType: "product",
        entityId: listing.id,
        entitySku: listing.globalSku,
        summary:
          updatedSiblingSkus.length > 0
            ? `Saved ${enabledCount} Hub add-on(s) on ${listing.globalSku} and ${updatedSiblingSkus.length} family size(s)`
            : `Saved ${enabledCount} Hub add-on(s) on ${listing.globalSku}`,
        beforeState: {
          assigned_addons: beforePrimary,
          family_siblings: beforeSiblings,
        },
        afterState: {
          assigned_addons: normalized,
          updated_sibling_skus: updatedSiblingSkus,
        },
        undoable: true,
      });
    } catch {
      // Audit best-effort
    }

    revalidatePath("/embed/admin/master-catalog");
    revalidatePath("/partner/primeview-handoff");

    const discrepancy = await rebuildHubWooDiscrepancyForModal({
      globalSku: listing.globalSku,
      cachedWoo: input.cachedWoo,
      catalogAddons,
      assignedAddonsOverride: normalized,
    });

    return {
      ok: true,
      sku: listing.globalSku,
      assignedAddons: normalized,
      updatedSiblingSkus,
      discrepancy,
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(
        error,
        "Failed to save Hub add-ons for this product",
      ),
    };
  }
}

/**
 * Create a brand-new Hub upgrade option from inside the Hub vs Woo modal and
 * immediately assign it to the current SKU.
 */
export async function createCatalogAddonFromModalAction(input: {
  label: string;
  defaultPriceDollars: number | string;
  description?: string;
  sku?: string;
  applyToWebsiteFamily?: boolean;
  embedToken?: string | null;
  cachedWoo?: import("@/server/ecommerce/woo-row-discrepancy").WooProductSnapshot | null;
}): Promise<
  | {
      ok: true;
      addon: StorefrontAddonView;
      assignedAddons: AssignedAddonEntry[];
      discrepancy: import("@/server/ecommerce/woo-row-discrepancy").WooHubRowDiscrepancy | null;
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

  const label = (input.label ?? "").trim();
  if (!label) return { ok: false, error: "Upgrade option name is required." };
  const priceNum = Number(input.defaultPriceDollars);
  if (!Number.isFinite(priceNum) || priceNum < 0) {
    return { ok: false, error: "Price must be a valid dollar amount (0 or higher)." };
  }

  try {
    const {
      ensureStandardCatalogUpgradesSeeded,
      loadMergedStorefrontAddonCatalog,
    } = await import("@/server/ecommerce/standard-catalog-upgrades");
    const { mintCustomAddonSku } = await import(
      "@/server/ecommerce/storefront-addons"
    );

    await ensureStandardCatalogUpgradesSeeded().catch(() => null);
    const db = getDb();
    const existingRows = await db
      .select({ addonSku: ecommerce_storefront_addons.addon_sku })
      .from(ecommerce_storefront_addons);
    const existingSet = new Set(
      existingRows.map((r) => r.addonSku.trim().toUpperCase()),
    );
    const newSku = mintCustomAddonSku(label, existingSet);

    const [created] = await db
      .insert(ecommerce_storefront_addons)
      .values({
        addon_sku: newSku,
        display_name: label,
        description: (input.description ?? "").trim() || `${label} option.`,
        price_delta: priceNum.toFixed(2),
        pricing_mode: "flat",
        applicable_archetypes: ["seating", "lounger", "dining", "table"],
        is_active: true,
        sort_order: 95,
        updated_at: new Date(),
      })
      .returning();

    if (!created) {
      return { ok: false, error: "Failed to save new upgrade option." };
    }

    const addonView = toStorefrontAddonView(created);
    let assignedAddons: AssignedAddonEntry[] = [];
    let discrepancy:
      | import("@/server/ecommerce/woo-row-discrepancy").WooHubRowDiscrepancy
      | null = null;

    if (input.sku?.trim()) {
      const targetSku = input.sku.trim().toUpperCase();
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
            eq(ecommerce_listings.global_sku, targetSku),
          ),
        )
        .limit(1);

      if (listing) {
        const current = normalizeAssignedAddonEntries(
          Array.isArray(listing.assignedAddons)
            ? (listing.assignedAddons as AssignedAddonEntry[])
            : [],
        );
        const merged = normalizeAssignedAddonEntries([
          ...current.filter((e) => e.addonSku !== newSku),
          { addonSku: newSku, enabled: true, priceOverride: null },
        ]);
        const saved = await saveProductHubAddonsFromModalAction({
          sku: listing.globalSku,
          assignments: merged,
          applyToWebsiteFamily: input.applyToWebsiteFamily,
          embedToken: input.embedToken,
          cachedWoo: input.cachedWoo,
        });
        if (saved.ok) {
          assignedAddons = saved.assignedAddons;
          discrepancy = saved.discrepancy;
        }
      }
    } else {
      await loadMergedStorefrontAddonCatalog().catch(() => null);
    }

    revalidatePath("/embed/admin/master-catalog");
    revalidatePath("/partner/primeview-handoff");

    return { ok: true, addon: addonView, assignedAddons, discrepancy };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(
        error,
        "Failed to create new upgrade option",
      ),
    };
  }
}

/**
 * 1-click "Add Website Upgrades to Hub": maps detected legacy website upgrade
 * prices (Ironwood, Dekton Sidearm, Arm, Casters, Fly Table, Umbrella Holder)
 * onto Hub add-ons at matching prices and refreshes Hub vs Woo comparison data in place.
 */
export async function importWebsiteUpgradesToHubAction(input: {
  sku: string;
  websiteExtraFields: string;
  applyToWebsiteFamily?: boolean;
  embedToken?: string | null;
  cachedWoo?: import("@/server/ecommerce/woo-row-discrepancy").WooProductSnapshot | null;
}): Promise<
  | {
      ok: true;
      sku: string;
      imported: Array<{ addonSku: string; label: string; price: number }>;
      assignedAddons: AssignedAddonEntry[];
      discrepancy: import("@/server/ecommerce/woo-row-discrepancy").WooHubRowDiscrepancy | null;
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

  const sku = input.sku.trim().toUpperCase();
  if (!sku) return { ok: false, error: "Product code is required." };

  try {
    const { loadMergedStorefrontAddonCatalog } = await import(
      "@/server/ecommerce/standard-catalog-upgrades"
    );
    const { buildWebsiteUpgradeImportAssignments } = await import(
      "@/server/ecommerce/hub-woo-upgrade-matcher-pure"
    );
    const { applyTopAddonMigrationAssignments } = await import(
      "@/server/ecommerce/storefront-addons"
    );
    const { websiteFamilyKeyFor } = await import(
      "@/server/ecommerce/website-families"
    );

    const db = getDb();
    const [catalogAddons, [listing]] = await Promise.all([
      loadMergedStorefrontAddonCatalog(),
      db
        .select({
          id: ecommerce_listings.id,
          globalSku: ecommerce_listings.global_sku,
          productName: ecommerce_listings.product_name,
          assignedAddons: ecommerce_listings.assigned_addons,
        })
        .from(ecommerce_listings)
        .where(
          and(
            isNull(ecommerce_listings.archived_at),
            eq(ecommerce_listings.global_sku, sku),
          ),
        )
        .limit(1),
    ]);

    if (!listing) {
      return { ok: false, error: `Product ${sku} was not found in Hub.` };
    }

    const familyKey = websiteFamilyKeyFor({
      globalSku: listing.globalSku,
      productName: listing.productName,
      storefrontDisplayTitle: null,
    });
    const current = applyTopAddonMigrationAssignments(
      Array.isArray(listing.assignedAddons)
        ? (listing.assignedAddons as AssignedAddonEntry[])
        : [],
      familyKey,
    );

    const plan = buildWebsiteUpgradeImportAssignments({
      currentAssignments: current,
      catalogAddons,
      parsedWebsiteExtraFields: input.websiteExtraFields,
    });

    const saved = await saveProductHubAddonsFromModalAction({
      sku: listing.globalSku,
      assignments: plan.nextAssignments,
      applyToWebsiteFamily: input.applyToWebsiteFamily,
      embedToken: input.embedToken,
      cachedWoo: input.cachedWoo,
    });

    if (!saved.ok) return saved;

    return {
      ok: true,
      sku: listing.globalSku,
      imported: plan.imported,
      assignedAddons: saved.assignedAddons,
      discrepancy: saved.discrepancy,
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(
        error,
        "Failed to add website upgrades to Hub",
      ),
    };
  }
}

function canEditCatalog(session: PortalSession): boolean {
  return canEditCatalogMerchandising({
    email: session.email,
    role: session.ghl_role ?? null,
    embedSession: isEmbedPrincipal(session),
    partnerSession: isPartnerSession(session),
  });
}

/**
 * 1-click idempotent persistence for a size-child SKU whose stored title baked in
 * a sibling's dimension (e.g. `FIN-BRV-SOF-84X34` displaying `"Bravada Sofa 72\""`).
 */
export async function fixSizeChildTitleAction(input: {
  listingId?: string | null;
  globalSku: string;
  embedToken?: string | null;
}): Promise<
  | { ok: true; globalSku: string; title: string; changed: boolean }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session || !canEditCatalog(session)) {
    return { ok: false, error: "Unauthorized — catalog edit access required." };
  }
  const sku = input.globalSku.trim().toUpperCase();
  if (!sku) return { ok: false, error: "Product SKU is required." };

  try {
    const db = getDb();
    const [row] = await db
      .select({
        id: ecommerce_listings.id,
        globalSku: ecommerce_listings.global_sku,
        productName: ecommerce_listings.product_name,
        storefrontDisplayTitle: ecommerce_listings.storefront_display_title,
        overallWidthIn: finished_goods_catalog.overall_width_in,
        overallDepthIn: finished_goods_catalog.overall_depth_in,
        diameterIn: finished_goods_catalog.diameter_in,
      })
      .from(ecommerce_listings)
      .leftJoin(
        finished_goods_catalog,
        eq(finished_goods_catalog.global_sku, ecommerce_listings.global_sku),
      )
      .where(
        input.listingId
          ? eq(ecommerce_listings.id, input.listingId)
          : and(
              isNull(ecommerce_listings.archived_at),
              eq(ecommerce_listings.global_sku, sku),
            ),
      )
      .limit(1);

    if (!row) {
      return { ok: false, error: `Product ${sku} was not found in Hub.` };
    }

    const normalized = normalizeSizeChildDisplayTitle({
      globalSku: row.globalSku,
      title: row.storefrontDisplayTitle || row.productName,
      productName: row.productName,
      widthIn: row.overallWidthIn,
      depthIn: row.overallDepthIn,
      diameterIn: row.diameterIn,
    });

    if (!normalized.titleHadMismatchedSize || !normalized.suggestedTitle) {
      return {
        ok: true,
        globalSku: row.globalSku,
        title: normalized.displayTitle,
        changed: false,
      };
    }

    await db
      .update(ecommerce_listings)
      .set({
        storefront_display_title: normalized.suggestedTitle,
        updated_at: new Date(),
      })
      .where(eq(ecommerce_listings.id, row.id));

    revalidatePath("/embed/admin/master-catalog");
    revalidatePath("/partner/primeview-handoff");

    return {
      ok: true,
      globalSku: row.globalSku,
      title: normalized.suggestedTitle,
      changed: true,
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Could not update product size title."),
    };
  }
}

/**
 * Persist a Multi-Piece Sectional / Set configuration directly in existing
 * `ecommerce_listings.model_3d_material_slots` JSONB metadata (zero schema changes),
 * update component standalone markers, and optionally sync the set's aluminum MSRP.
 */
export async function saveSectionalBundleAction(input: {
  targetSku: string;
  listingId?: string | null;
  config: SectionalBundleConfig | null;
  customSetMsrp?: number | null;
  embedToken?: string | null;
}): Promise<
  | {
      ok: true;
      targetSku: string;
      config: SectionalBundleConfig | null;
      effectiveMsrp: number | null;
      updatedComponentSkus: string[];
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session || !canEditCatalog(session)) {
    return { ok: false, error: "Unauthorized — catalog edit access required." };
  }

  const targetSku = input.targetSku.trim().toUpperCase();
  if (!targetSku) {
    return { ok: false, error: "Choose a target product for this sectional set." };
  }

  const normalized = normalizeSectionalBundleConfig(input.config);
  if (input.config?.isMultiPieceSet && !normalized) {
    return {
      ok: false,
      error: "Select at least 2 included pieces to save a Multi-Piece Set.",
    };
  }
  if (
    normalized &&
    normalized.components.some((c) => c.sku.toUpperCase() === targetSku)
  ) {
    return {
      ok: false,
      error: "A sectional set cannot list itself as one of its own included pieces.",
    };
  }

  try {
    const db = getDb();
    const [target] = await db
      .select({
        id: ecommerce_listings.id,
        globalSku: ecommerce_listings.global_sku,
        aluminumMsrp: ecommerce_listings.aluminum_msrp,
        slots: ecommerce_listings.model_3d_material_slots,
      })
      .from(ecommerce_listings)
      .where(
        input.listingId
          ? eq(ecommerce_listings.id, input.listingId)
          : and(
              isNull(ecommerce_listings.archived_at),
              eq(ecommerce_listings.global_sku, targetSku),
            ),
      )
      .limit(1);

    if (!target) {
      return { ok: false, error: `Target product ${targetSku} was not found.` };
    }

    const priorBundle = readSectionalBundleFromListingMeta(target.slots);
    const priorSkus = new Set(
      (priorBundle?.components ?? []).map((c) => c.sku.toUpperCase()),
    );
    const nextSkus = new Set(
      (normalized?.components ?? []).map((c) => c.sku.toUpperCase()),
    );
    const allAffectedSkus = [...new Set([...priorSkus, ...nextSkus])];

    const compRows =
      allAffectedSkus.length > 0
        ? await db
            .select({
              id: ecommerce_listings.id,
              globalSku: ecommerce_listings.global_sku,
              aluminumMsrp: ecommerce_listings.aluminum_msrp,
              slots: ecommerce_listings.model_3d_material_slots,
            })
            .from(ecommerce_listings)
            .where(
              and(
                isNull(ecommerce_listings.archived_at),
                inArray(ecommerce_listings.global_sku, allAffectedSkus),
              ),
            )
        : [];

    const catalogMap = new Map<string, SectionalComponentCatalogInfo>();
    for (const row of compRows) {
      const priceNum = row.aluminumMsrp != null ? Number(row.aluminumMsrp) : null;
      catalogMap.set(row.globalSku.toUpperCase(), {
        sku: row.globalSku.toUpperCase(),
        aluminumMsrp: Number.isFinite(priceNum) ? priceNum : null,
      });
    }

    const existingSetPrice =
      target.aluminumMsrp != null && Number.isFinite(Number(target.aluminumMsrp))
        ? Number(target.aluminumMsrp)
        : null;
    const priceCalc = normalized
      ? calculateSectionalSetPrice(
          normalized,
          catalogMap,
          input.customSetMsrp ?? existingSetPrice,
        )
      : { effectiveMsrp: existingSetPrice };

    const nextTargetSlots = writeSectionalBundleToListingMeta(
      target.slots,
      normalized,
    );

    const targetUpdate: Record<string, unknown> = {
      model_3d_material_slots: nextTargetSlots,
      updated_at: new Date(),
    };
    if (normalized && priceCalc.effectiveMsrp != null && priceCalc.effectiveMsrp > 0) {
      const nextAlu = priceCalc.effectiveMsrp.toFixed(2);
      if (hasPriceValueChanged(target.aluminumMsrp, nextAlu)) {
        try {
          await requireAdminPriceEditAccess(input.embedToken);
        } catch (err) {
          return {
            ok: false,
            error:
              err instanceof AdminPriceGuardError
                ? err.message
                : "Forbidden: Only Hub Admin / SuperAdmin may edit set pricing.",
          };
        }
      }
      targetUpdate.aluminum_msrp = nextAlu;
    }

    await db
      .update(ecommerce_listings)
      .set(targetUpdate)
      .where(eq(ecommerce_listings.id, target.id));

    const updatedComponentSkus: string[] = [];
    for (const row of compRows) {
      const skuKey = row.globalSku.toUpperCase();
      const inNext = nextSkus.has(skuKey);
      const nextCompSlots = writeSectionalMemberLinkToListingMeta(
        row.slots,
        target.globalSku,
        inNext && normalized ? normalized.componentStandaloneMode : null,
      );
      await db
        .update(ecommerce_listings)
        .set({
          model_3d_material_slots: nextCompSlots,
          updated_at: new Date(),
        })
        .where(eq(ecommerce_listings.id, row.id));
      updatedComponentSkus.push(skuKey);
    }

    revalidatePath("/embed/admin/master-catalog");
    revalidatePath("/partner/primeview-handoff");

    return {
      ok: true,
      targetSku: target.globalSku,
      config: normalized,
      effectiveMsrp: priceCalc.effectiveMsrp,
      updatedComponentSkus,
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(
        error,
        "Could not save Multi-Piece Sectional configuration.",
      ),
    };
  }
}

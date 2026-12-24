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
import { bustWooPullFeedCache } from "@/server/ecommerce/pull-feed-cache-bust";
import {
  validateGalleryPermutation,
  withGalleryCuratedLock,
} from "@/server/ecommerce/gallery-curation-pure";
import {
  isRemovedStorefrontAddon,
  mergeFamilyAddonsForSibling,
  mergeIncomingAddonsPreservingDisabledHubOnly,
  normalizeAssignedAddonEntries,
  normalizePricingMode,
  type AssignedAddonEntry,
  type StorefrontAddonView,
} from "@/server/ecommerce/storefront-addons";
import { getPimSession, isEmbedPrincipal } from "@/lib/pim-audit";
import {
  AdminPriceGuardError,
  hasAddonPriceOverrideMutation,
  hasPriceValueChanged,
  requireAdminPriceEditAccess,
} from "@/server/ecommerce/admin-price-guard";
import {
  canApproveCatalogProducts,
  canEditCatalogMerchandising,
  NAMED_APPROVER_REQUIRED_ERROR,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import { isPartnerSession } from "@/server/ecommerce/partner-portal-access";
import { upgradeToVerifiedCatalogApprover } from "@/server/staff/staff-auth";
import { sanitizePortalActionError } from "@/server/ecommerce/portal-action-errors";
import {
  applyHeroAndGalleryInvariant,
  dedupeGalleryImageUrls,
  normalizeLiveMediaHost,
} from "@/server/ecommerce/three-way-catalog-truth";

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
    const prior = before.find((e) => e.addonSku.trim().toUpperCase() === addonSku);
    let after = before.filter(
      (e) => e.addonSku.trim().toUpperCase() !== addonSku,
    );
    // Staged choice data (e.g. QBO cover price + Gray/Tan) survives assign / unassign.
    const stagedChoice = {
      ...(prior?.options?.length ? { options: prior.options } : {}),
      ...(prior?.requiredChoiceLabel ? { requiredChoiceLabel: prior.requiredChoiceLabel } : {}),
      ...(prior?.qboItemSku ? { qboItemSku: prior.qboItemSku } : {}),
    };
    const hasStagedChoice = Object.keys(stagedChoice).length > 0;
    if (input.enabled) {
      after.push({
        addonSku,
        enabled: true,
        priceOverride:
          input.priceOverride != null && Number.isFinite(Number(input.priceOverride))
            ? Number(input.priceOverride)
            : input.priceOverride === undefined
              ? (prior?.priceOverride ?? null)
              : null,
        ...stagedChoice,
      });
    } else if (hasStagedChoice) {
      after.push({
        addonSku,
        enabled: false,
        priceOverride: prior?.priceOverride ?? null,
        ...stagedChoice,
      });
    }
    after = normalizeAssignedAddonEntries(after);

    if (hasAddonPriceOverrideMutation(before, after)) {
      await requireAdminPriceEditAccess(input.embedToken);
    }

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
    await bustWooPullFeedCache();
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
    const { lookupLiveWebsiteSnapshotForSku } = await import(
      "@/server/ecommerce/three-way-harvest-store"
    );
    const [woo, live, hubVariations, catalogAddons] = await Promise.all([
      fetchWooSnapshotForHubSku(hub.wooSku || hub.globalSku),
      lookupLiveWebsiteSnapshotForSku(hub.globalSku, {
        slug: hub.slug,
        title: hub.storefrontDisplayTitle,
        productName: hub.productName,
        allowNetworkFallback: true,
      }).catch(() => null),
      loadHubFamilyVariationSides(hub.globalSku),
      loadMergedStorefrontAddonCatalog().catch(() => null),
    ]);
    const { stagingPushGuardrailMessage } = await import(
      "@/server/ecommerce/portal-readiness"
    );
    let discrepancy = computeWooHubRowDiffs({
      hub,
      woo,
      live,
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
  /** Inline-edited values for non-price customer-facing fields. */
  customValues?: Partial<
    Record<
      import("@/server/ecommerce/woo-row-discrepancy").WooHubDiffField,
      string
    >
  >;
  /** When true, saves approved/edited choices atomically to Hub Postgres without pushing to Woo. */
  saveHubOnly?: boolean;
  embedToken?: string | null;
}): Promise<
  | {
      ok: true;
      globalSku: string;
      appliedFields: string[];
      pushed: boolean;
      savedHubOnly?: boolean;
      batchId?: string | null;
      dryRun?: boolean;
      /** Phase 0a: true when the Website Push Lock kept this a Practice run. */
      practice?: boolean;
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
    const { assertNoPriceFieldsInDecision } = await import(
      "@/server/ecommerce/three-way-catalog-truth"
    );
    if (input.customValues) {
      assertNoPriceFieldsInDecision(input.customValues);
    }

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
    const { lookupLiveWebsiteSnapshotForSku } = await import(
      "@/server/ecommerce/three-way-harvest-store"
    );
    const [woo, live, hubVariations, catalogAddons] = await Promise.all([
      fetchWooSnapshotForHubSku(hub.wooSku || hub.globalSku),
      lookupLiveWebsiteSnapshotForSku(hub.globalSku, {
        slug: hub.slug,
        title: hub.storefrontDisplayTitle,
        productName: hub.productName,
        allowNetworkFallback: true,
      }).catch(() => null),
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
      live,
      hubVariations,
      liveWriteActive: stagingPushGuardrailMessage().liveWrite,
      catalogAddons,
    });
    const actor = {
      email: session.email,
      label: resolvePortalActorLabel(session.email, session.name),
    };

    const safeChoices: Partial<
      Record<
        import("@/server/ecommerce/woo-row-discrepancy").WooHubDiffField,
        import("@/server/ecommerce/woo-row-discrepancy").WooFieldChoice
      >
    > = { ...(input.fieldChoices ?? {}) };
    // Never mutate prices via Hub vs Woo modal (Admin-only in Hub).
    safeChoices.aluminum_msrp = "keep_hub";
    safeChoices.sale_price = "keep_hub";

    const slugBlock = blockChildSlugSyncChoice({
      field: "slug",
      isChildVariation: discrepancy.isChildVariation,
      slugOwnedByParent: discrepancy.slugOwnedByParent,
    });
    if (slugBlock.blocked) {
      safeChoices.slug = "keep_hub";
    }
    const categoryProtection = resolveCategorySyncProtection(
      safeChoices.category_attributes === "keep_hub" ? "keep_hub" : "accept_woo",
    );
    safeChoices.category_attributes = categoryProtection.effectiveChoice;

    const applied = await applyWooHubFieldChoices({
      hub,
      fields: discrepancy.fields,
      choices: safeChoices,
      customValues: input.customValues,
      allowPriceMutation: false,
      actor,
    });

    if (input.saveHubOnly) {
      // Horizon 1.2: restore any disabled Hub-staged add-ons (ADD-PRO-COV) wiped
      // by a Woo-shaped assigned_addons write during this saveHubOnly pass.
      try {
        const db = getDb();
        const [current] = await db
          .select({
            id: ecommerce_listings.id,
            assignedAddons: ecommerce_listings.assigned_addons,
          })
          .from(ecommerce_listings)
          .where(eq(ecommerce_listings.id, hub.id))
          .limit(1);
        if (current) {
          const pre = normalizeAssignedAddonEntries(
            Array.isArray(hub.assignedAddons) ? hub.assignedAddons : [],
          );
          const now = normalizeAssignedAddonEntries(
            Array.isArray(current.assignedAddons) ? current.assignedAddons : [],
          );
          const restored = mergeIncomingAddonsPreservingDisabledHubOnly(pre, now);
          if (JSON.stringify(restored) !== JSON.stringify(now)) {
            await db
              .update(ecommerce_listings)
              .set({ assigned_addons: restored, updated_at: new Date() })
              .where(eq(ecommerce_listings.id, current.id));
          }
        }
      } catch {
        // Never block Hub-only save on the cover-preservation safety net.
      }
      revalidatePath("/embed/admin/master-catalog");
      return {
        ok: true,
        globalSku,
        appliedFields: applied.applied.map((a) => a.field),
        pushed: false,
        savedHubOnly: true,
        batchId: applied.batchId,
        liveWriteActive: discrepancy.liveWriteActive,
        preservedWebsiteCategories: categoryProtection.preserveWebsiteCategories,
      };
    }

    // Phase 0a Website Push Lock: Hub choices above are saved; the website push is
    // Practice (no Woo I/O, no Woo-push audit row) until both catalog switches are live.
    const { assertCatalogWriteAllowed, CATALOG_PRACTICE_MESSAGE } = await import(
      "@/server/catalog/publish-guard"
    );
    if (!assertCatalogWriteAllowed().allowed) {
      revalidatePath("/embed/admin/master-catalog");
      return {
        ok: true,
        globalSku,
        appliedFields: applied.applied.map((a) => a.field),
        pushed: false,
        dryRun: true,
        practice: true,
        liveWriteActive: false,
        preservedWebsiteCategories: categoryProtection.preserveWebsiteCategories,
        pushError: CATALOG_PRACTICE_MESSAGE,
      };
    }

    const pushed = await pushSkuToWoo(globalSku, input.embedToken, {
      preserveWebsiteCategories: categoryProtection.preserveWebsiteCategories,
      // An explicit "Keep Hub" on a photo field is the operator's overwrite request;
      // otherwise the live WordPress gallery is preserved (Phase 0a default).
      overwriteLegacyMedia:
        safeChoices.image_url === "keep_hub" || safeChoices.gallery_images === "keep_hub",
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

/**
 * Atomic Hub↔Woo family sync: always resolve to the parent/anchor SKU, apply
 * shared field choices there, then push parent PUT + variations/batch via
 * `pushSkuToWoo` (family-aware). Child rows never push independently.
 */
export async function resolveAndSyncHubWooFamilyAction(input: {
  globalSku: string;
  /** Optional child SKU focus — sync still runs on the parent/anchor. */
  focusVariationSku?: string | null;
  fieldChoices?: Partial<
    Record<
      import("@/server/ecommerce/woo-row-discrepancy").WooHubDiffField,
      import("@/server/ecommerce/woo-row-discrepancy").WooFieldChoice
    >
  >;
  customValues?: Partial<
    Record<
      import("@/server/ecommerce/woo-row-discrepancy").WooHubDiffField,
      string
    >
  >;
  saveHubOnly?: boolean;
  embedToken?: string | null;
}): Promise<
  | {
      ok: true;
      globalSku: string;
      familyAnchorSku: string;
      focusVariationSku: string | null;
      appliedFields: string[];
      pushed: boolean;
      savedHubOnly?: boolean;
      batchId?: string | null;
      dryRun?: boolean;
      practice?: boolean;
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

  const requestedSku = input.globalSku.trim().toUpperCase();
  if (!requestedSku) return { ok: false, error: "Product SKU is required." };

  try {
    const { loadHubRowSnapshot } = await import(
      "@/server/ecommerce/woo-row-discrepancy"
    );
    const { resolveFamilySyncAnchorSku } = await import(
      "@/server/ecommerce/hub-woo-child-variation-pure"
    );

    const seedHub = await loadHubRowSnapshot(requestedSku);
    if (!seedHub) {
      return { ok: false, error: `Listing ${requestedSku} not found.` };
    }
    const familyAnchorSku = resolveFamilySyncAnchorSku({
      globalSku: seedHub.globalSku,
      attributes: seedHub.attributes ?? null,
    });
    const focusVariationSku = (input.focusVariationSku ?? requestedSku)
      .trim()
      .toUpperCase();

    const rowResult = await resolveAndSyncHubWooRowAction({
      globalSku: familyAnchorSku,
      fieldChoices: input.fieldChoices,
      customValues: input.customValues,
      saveHubOnly: input.saveHubOnly,
      embedToken: input.embedToken,
    });
    if (!rowResult.ok) return rowResult;
    return {
      ...rowResult,
      familyAnchorSku,
      focusVariationSku:
        focusVariationSku && focusVariationSku !== familyAnchorSku
          ? focusVariationSku
          : null,
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(
        error,
        "Failed to resolve/sync Hub vs Woo family",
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

/**
 * Set Hub primary hero image (Woo Featured) + listing poster from an existing URL.
 * Atomically demotes the previous hero into gallery_image_urls, host-normalizes,
 * path-dedupes, and excludes the active hero from the secondary gallery.
 */
export async function setProductPrimaryImageAction(input: {
  globalSku: string;
  imageUrl: string;
  embedToken?: string | null;
}): Promise<
  | { ok: true; imageUrl: string; galleryUrls: string[] }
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
  const rawImageUrl = input.imageUrl.trim();
  if (!globalSku) return { ok: false, error: "Product SKU is required." };
  if (!rawImageUrl || !/^https?:\/\//i.test(rawImageUrl)) {
    return { ok: false, error: "A valid http(s) image URL is required." };
  }
  if (/\.(glb|gltf|usdz)(\?|$)/i.test(rawImageUrl)) {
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
        galleryImageUrls: ecommerce_listings.gallery_image_urls,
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

    const previousGallery = Array.isArray(listing.galleryImageUrls)
      ? (listing.galleryImageUrls as string[])
      : [];
    const applied = applyHeroAndGalleryInvariant({
      nextHeroUrl: rawImageUrl,
      previousHeroUrl: catalog?.imageUrl ?? null,
      galleryUrls: previousGallery,
    });
    const imageUrl = applied.heroImageUrl;
    if (!imageUrl) {
      return { ok: false, error: "A valid http(s) image URL is required." };
    }
    const galleryUrls = applied.galleryUrls;

    const before = {
      image_url: catalog?.imageUrl ?? null,
      model_3d_poster_url: listing.posterUrl ?? null,
      gallery_image_urls: previousGallery,
    };
    const after = {
      image_url: imageUrl,
      model_3d_poster_url: imageUrl,
      gallery_image_urls: galleryUrls,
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
        gallery_image_urls: galleryUrls,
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
        summary: `Set Woo Featured hero photo for ${globalSku} (gallery hero-excluded)`,
        beforeState: {
          listings: [
            {
              id: listing.id,
              global_sku: listing.globalSku,
              woo_sku: listing.wooSku,
              model_3d_poster_url: before.model_3d_poster_url,
              gallery_image_urls: before.gallery_image_urls,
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
              gallery_image_urls: after.gallery_image_urls,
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
    return { ok: true, imageUrl, galleryUrls };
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
      }
    }

    // NEW P1-6 / Phase 5.1: Check priceOverride mutations across primary AND every target
    // family sibling BEFORE executing any database write. Each sibling is evaluated against
    // its OWN merged-after list (existing overrides carried forward for SKUs whose primary
    // override this save did not change), so partner saves never trip the admin guard.
    const siblingNext = new Map<string, AssignedAddonEntry[]>();
    for (const sib of beforeSiblings) {
      siblingNext.set(
        sib.id,
        mergeFamilyAddonsForSibling({
          primaryBefore: beforePrimary,
          primaryAfter: normalized,
          siblingBefore: sib.assigned_addons,
        }),
      );
    }
    const anyPriceOverrideMutation =
      hasAddonPriceOverrideMutation(beforePrimary, normalized) ||
      beforeSiblings.some((sib) =>
        hasAddonPriceOverrideMutation(sib.assigned_addons, siblingNext.get(sib.id) ?? []),
      );
    if (anyPriceOverrideMutation) {
      await requireAdminPriceEditAccess(input.embedToken);
    }

    await db
      .update(ecommerce_listings)
      .set({ assigned_addons: normalized, updated_at: new Date() })
      .where(eq(ecommerce_listings.id, listing.id));

    const updatedSiblingSkus: string[] = [];
    for (const sib of beforeSiblings) {
      await db
        .update(ecommerce_listings)
        .set({ assigned_addons: siblingNext.get(sib.id) ?? normalized, updated_at: new Date() })
        .where(eq(ecommerce_listings.id, sib.id));
      updatedSiblingSkus.push(sib.global_sku);
    }
    await bustWooPullFeedCache();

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
    // Setting price_delta on a new catalog add-on is strictly Admin/SuperAdmin-only (P0-3)
    await requireAdminPriceEditAccess(input.embedToken);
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

    if (hasAddonPriceOverrideMutation(current, plan.nextAssignments)) {
      await requireAdminPriceEditAccess(input.embedToken);
    }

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

// ── Native 3-Way Needs Review Backfill, Off-Website Factory Catalog & Web Cleanup

export async function loadNeedsReviewBackfillSummaryAction(
  embedToken?: string | null,
): Promise<
  | {
      ok: true;
      summary: import("@/server/ecommerce/three-way-harvest-store").NeedsReviewBackfillSummary;
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const { buildNeedsReviewBackfillSummary } = await import(
      "@/server/ecommerce/three-way-harvest-store"
    );
    const summary = await buildNeedsReviewBackfillSummary();
    return { ok: true, summary };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(
        error,
        "Could not load blank Hub fields summary.",
      ),
    };
  }
}

/**
 * 1-Click Fill Blank Hub Fields inside Needs Review.
 * Fill-blank-only (zero overwrites of curated Hub fields), zero price changes,
 * zero Inngest events, backed by a single portal_audit_log Undo batch.
 */
export async function applyBlankHubFieldsAction(input: {
  embedToken?: string | null;
  /** Optional inline edits keyed by `${globalSku}::${field}`. */
  overrides?: Record<string, string>;
  /** Optional subset of SKUs to apply (defaults to all ready items). */
  onlySkus?: string[];
}): Promise<
  | {
      ok: true;
      updatedProducts: number;
      updatedFields: number;
      batchId: string | null;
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
    return { ok: false, error: "Forbidden: catalog editing is not enabled for this account." };
  }

  try {
    const { buildNeedsReviewBackfillSummary } = await import(
      "@/server/ecommerce/three-way-harvest-store"
    );
    const {
      assertNoPriceFieldsInDecision,
      looksLikeRawSku,
      scrubPolicyCopy,
      slugifyClean,
    } = await import("@/server/ecommerce/three-way-catalog-truth");
    const {
      createPortalAuditBatchId,
      resolvePortalActorLabel,
    } = await import("@/server/ecommerce/portal-audit-log");
    const { getDb } = await import("@/server/db/client");
    const {
      ecommerce_listings,
      finished_goods_catalog,
      portal_audit_log,
    } = await import("@/server/db/schema");
    const { eq, inArray } = await import("drizzle-orm");

    if (input.overrides) {
      assertNoPriceFieldsInDecision(input.overrides);
    }

    const summary = await buildNeedsReviewBackfillSummary();
    const allowSet =
      input.onlySkus && input.onlySkus.length > 0
        ? new Set(input.onlySkus.map((s) => s.trim().toUpperCase()))
        : null;
    const targets = summary.items.filter(
      (item) => !allowSet || allowSet.has(item.globalSku.toUpperCase()),
    );
    if (targets.length === 0) {
      return { ok: true, updatedProducts: 0, updatedFields: 0, batchId: null };
    }

    const db = getDb();
    const batchId = createPortalAuditBatchId();
    const actor = {
      email: session.email,
      label: resolvePortalActorLabel(session.email, session.name),
    };

    const targetListingIds = [...new Set(targets.map((t) => t.listingId))];
    const targetSkus = [...new Set(targets.map((t) => t.globalSku))];

    const { updatedProducts, updatedFields } = await db.transaction(async (tx) => {
      // Batched reads inside the single atomic transaction so we capture EXACT prior DB values
      const [existingListings, existingCatalogs] = await Promise.all([
        tx
          .select({
            id: ecommerce_listings.id,
            global_sku: ecommerce_listings.global_sku,
            storefront_display_title: ecommerce_listings.storefront_display_title,
            marketing_description: ecommerce_listings.marketing_description,
            construction_details: ecommerce_listings.construction_details,
            seo_title: ecommerce_listings.seo_title,
            seo_description: ecommerce_listings.seo_description,
            subheader_text: ecommerce_listings.subheader_text,
            slug: ecommerce_listings.slug,
            gallery_image_urls: ecommerce_listings.gallery_image_urls,
            model_3d_poster_url: ecommerce_listings.model_3d_poster_url,
          })
          .from(ecommerce_listings)
          .where(inArray(ecommerce_listings.id, targetListingIds)),
        tx
          .select({
            global_sku: finished_goods_catalog.global_sku,
            image_url: finished_goods_catalog.image_url,
            warranty_term_months: finished_goods_catalog.warranty_term_months,
            warranty_covers: finished_goods_catalog.warranty_covers,
          })
          .from(finished_goods_catalog)
          .where(inArray(finished_goods_catalog.global_sku, targetSkus)),
      ]);

      const listingById = new Map(existingListings.map((r) => [r.id, r]));
      const catalogBySku = new Map(
        existingCatalogs.map((r) => [r.global_sku.toUpperCase(), r]),
      );

      let productsUpdated = 0;
      let fieldsUpdated = 0;
      const now = new Date();
      const auditRows: Array<typeof portal_audit_log.$inferInsert> = [];

      for (const item of targets) {
        const prevListing = listingById.get(item.listingId);
        const prevCatalog = catalogBySku.get(item.globalSku.toUpperCase());

        const listingSet: Record<string, unknown> = { updated_at: now };
        const catalogSet: Record<string, unknown> = {};
        const beforeState: Record<string, unknown> = {};
        const afterState: Record<string, unknown> = {};
        let fieldCountForRow = 0;

        for (const f of item.fields) {
          const overrideKey = `${item.globalSku}::${f.field}`;
          const hasOverride =
            typeof input.overrides?.[overrideKey] === "string" &&
            input.overrides[overrideKey].trim().length > 0;
          const rawVal = hasOverride
            ? input.overrides![overrideKey].trim()
            : f.proposedValue.trim();
          if (!rawVal) continue;

          switch (f.field) {
            case "image_url": {
              const prevGallery = Array.isArray(prevListing?.gallery_image_urls)
                ? (prevListing.gallery_image_urls as string[])
                : [];
              const applied = applyHeroAndGalleryInvariant({
                nextHeroUrl: rawVal,
                previousHeroUrl: prevCatalog?.image_url ?? null,
                galleryUrls:
                  typeof listingSet.gallery_image_urls !== "undefined"
                    ? (listingSet.gallery_image_urls as string[])
                    : prevGallery,
              });
              const nextHero =
                applied.heroImageUrl ?? normalizeLiveMediaHost(rawVal) ?? rawVal;
              catalogSet.image_url = nextHero;
              catalogSet.updated_at = now;
              catalogSet.updated_by = actor.email;
              listingSet.model_3d_poster_url = nextHero;
              listingSet.gallery_image_urls = applied.galleryUrls;
              beforeState.image_url = prevCatalog?.image_url ?? null;
              beforeState.model_3d_poster_url = prevListing?.model_3d_poster_url ?? null;
              beforeState.gallery_image_urls = prevGallery;
              afterState.image_url = nextHero;
              afterState.model_3d_poster_url = nextHero;
              afterState.gallery_image_urls = applied.galleryUrls;
              fieldCountForRow += 1;
              break;
            }
            case "gallery_image_urls": {
              const urls = dedupeGalleryImageUrls(
                rawVal.split(/\n+|\s*\|\s*/).map((s) => s.trim()).filter(Boolean),
                {
                  excludeHeroUrl:
                    (typeof catalogSet.image_url === "string"
                      ? catalogSet.image_url
                      : null) ??
                    prevCatalog?.image_url ??
                    null,
                },
              );
              if (urls.length === 0) break;
              listingSet.gallery_image_urls = urls;
              beforeState.gallery_image_urls = Array.isArray(prevListing?.gallery_image_urls)
                ? prevListing.gallery_image_urls
                : [];
              afterState.gallery_image_urls = urls;
              fieldCountForRow += 1;
              break;
            }
            case "marketing_description": {
              const cleaned = scrubPolicyCopy(rawVal).cleaned;
              if (!cleaned) break;
              listingSet.marketing_description = cleaned;
              beforeState.marketing_description = prevListing?.marketing_description ?? null;
              afterState.marketing_description = cleaned;
              fieldCountForRow += 1;
              break;
            }
            case "construction_details": {
              const cleaned = scrubPolicyCopy(rawVal).cleaned;
              if (!cleaned) break;
              listingSet.construction_details = cleaned;
              beforeState.construction_details = prevListing?.construction_details ?? null;
              afterState.construction_details = cleaned;
              fieldCountForRow += 1;
              break;
            }
            case "warranty_summary": {
              const cleaned = scrubPolicyCopy(rawVal).cleaned;
              if (!cleaned) break;
              const term = f.warrantyTermMonths ?? (item.isThirdParty ? 12 : 60);
              // Honor operator-edited inline warrantyCovers over auto-generated default text (P0-2)
              const covers = hasOverride ? cleaned : (f.warrantyCovers || cleaned);
              catalogSet.warranty_term_months = term;
              catalogSet.warranty_covers = covers;
              catalogSet.updated_at = now;
              catalogSet.updated_by = actor.email;
              beforeState.warranty_term_months = prevCatalog?.warranty_term_months ?? null;
              beforeState.warranty_covers = prevCatalog?.warranty_covers ?? null;
              afterState.warranty_term_months = term;
              afterState.warranty_covers = covers;
              fieldCountForRow += 1;
              break;
            }
            case "seo_title": {
              const cleaned = scrubPolicyCopy(rawVal).cleaned.slice(0, 60).trim();
              if (!cleaned) break;
              listingSet.seo_title = cleaned;
              beforeState.seo_title = prevListing?.seo_title ?? null;
              afterState.seo_title = cleaned;
              fieldCountForRow += 1;
              break;
            }
            case "seo_description": {
              const cleaned = scrubPolicyCopy(rawVal).cleaned;
              if (!cleaned) break;
              listingSet.seo_description = cleaned;
              beforeState.seo_description = prevListing?.seo_description ?? null;
              afterState.seo_description = cleaned;
              fieldCountForRow += 1;
              break;
            }
            case "slug": {
              const cleanSlug = slugifyClean(rawVal);
              if (!cleanSlug) break;
              listingSet.slug = cleanSlug;
              beforeState.slug = prevListing?.slug ?? null;
              afterState.slug = cleanSlug;
              fieldCountForRow += 1;
              break;
            }
            case "storefront_display_title": {
              const cleaned = scrubPolicyCopy(rawVal).cleaned;
              if (!cleaned || looksLikeRawSku(cleaned)) break;
              listingSet.storefront_display_title = cleaned;
              beforeState.storefront_display_title = prevListing?.storefront_display_title ?? null;
              afterState.storefront_display_title = cleaned;
              fieldCountForRow += 1;
              break;
            }
          }
        }

        if (fieldCountForRow === 0) continue;

        if (Object.keys(listingSet).length > 1) {
          await tx
            .update(ecommerce_listings)
            .set(listingSet)
            .where(eq(ecommerce_listings.id, item.listingId));
        }
        if (Object.keys(catalogSet).length > 0) {
          await tx
            .update(finished_goods_catalog)
            .set(catalogSet)
            .where(eq(finished_goods_catalog.global_sku, item.globalSku));
        }

        auditRows.push({
          actor_email: actor.email,
          actor_label: actor.label,
          action_type: "woo_harvest_applied",
          entity_type: "product",
          entity_id: item.listingId,
          entity_sku: item.globalSku,
          summary: `Filled ${fieldCountForRow} Hub field${fieldCountForRow === 1 ? "" : "s"} for ${item.friendlyName}`,
          before_state: beforeState,
          after_state: afterState,
          undoable: true,
          batch_id: batchId,
        });

        productsUpdated += 1;
        fieldsUpdated += fieldCountForRow;
      }

      // NEW P2-2: Single batched multi-row INSERT for all audit entries in this transaction.
      if (auditRows.length > 0) {
        await tx.insert(portal_audit_log).values(auditRows);
      }

      return { updatedProducts: productsUpdated, updatedFields: fieldsUpdated };
    });

    revalidatePath("/embed/admin/master-catalog");
    return {
      ok: true,
      updatedProducts,
      updatedFields,
      batchId: updatedFields > 0 ? batchId : null,
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(
        error,
        "Could not fill blank Hub fields right now.",
      ),
    };
  }
}

export async function hideStandaloneFromWebsiteAction(input: {
  globalSku: string;
  embedToken?: string | null;
}): Promise<{ ok: true; globalSku: string; batchId: string } | { ok: false; error: string }> {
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
    return { ok: false, error: "Forbidden: catalog editing is not enabled for this account." };
  }

  const sku = input.globalSku.trim().toUpperCase();
  if (!sku) return { ok: false, error: "Product code is required." };

  try {
    if (isPartnerSession(session)) {
      const { isStandaloneHideCandidateSku } = await import(
        "@/server/ecommerce/three-way-harvest-store"
      );
      if (!isStandaloneHideCandidateSku(sku)) {
        return {
          ok: false,
          error: `Forbidden: ${sku} is not one of the standalone uncurated items partners may hide.`,
        };
      }
    }
    const { getDb } = await import("@/server/db/client");
    const { finished_goods_catalog, sku_mappings } = await import(
      "@/server/db/schema"
    );
    const { eq } = await import("drizzle-orm");
    const {
      createPortalAuditBatchId,
      resolvePortalActorLabel,
      writePortalAuditEntry,
    } = await import("@/server/ecommerce/portal-audit-log");

    const db = getDb();
    const [existing] = await db
      .select({
        syncToWoo: sku_mappings.sync_to_woo,
        isWebVisible: finished_goods_catalog.is_web_visible,
      })
      .from(sku_mappings)
      .leftJoin(
        finished_goods_catalog,
        eq(finished_goods_catalog.global_sku, sku_mappings.global_sku),
      )
      .where(eq(sku_mappings.global_sku, sku))
      .limit(1);

    if (!existing) return { ok: false, error: `Item ${sku} not found.` };

    await db
      .update(sku_mappings)
      .set({ sync_to_woo: false, updated_at: new Date(), updated_by: session.email })
      .where(eq(sku_mappings.global_sku, sku));

    await db
      .update(finished_goods_catalog)
      .set({ is_web_visible: false, updated_at: new Date(), updated_by: session.email })
      .where(eq(finished_goods_catalog.global_sku, sku));

    const batchId = createPortalAuditBatchId();
    await writePortalAuditEntry({
      actor: {
        email: session.email,
        label: resolvePortalActorLabel(session.email, session.name),
      },
      actionType: "listing_launch_phase_changed",
      entityType: "product",
      entityId: sku,
      entitySku: sku,
      summary: `Moved ${sku} to Drafts (hidden from website)`,
      beforeState: {
        sync_to_woo: existing.syncToWoo,
        is_web_visible: existing.isWebVisible,
      },
      afterState: { sync_to_woo: false, is_web_visible: false },
      undoable: true,
      batchId,
    });

    revalidatePath("/embed/admin/master-catalog");
    return { ok: true, globalSku: sku, batchId };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Could not hide item from website."),
    };
  }
}

export async function listOffWebsiteFactoryCatalogAction(input: {
  q?: string;
  limit?: number;
  offset?: number;
  embedToken?: string | null;
}): Promise<
  | {
      ok: true;
      totalCount: number;
      rows: import("@/server/ecommerce/three-way-harvest-store").OffWebsiteFactoryCatalogRow[];
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(input.embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const { listOffWebsiteFactoryCatalog } = await import(
      "@/server/ecommerce/three-way-harvest-store"
    );
    const out = await listOffWebsiteFactoryCatalog({
      q: input.q,
      limit: input.limit,
      offset: input.offset,
    });
    return { ok: true, ...out };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(
        error,
        "Could not load Off Website / Factory Catalog.",
      ),
    };
  }
}

export type StagedDraftListingPayload = {
  id: string;
  globalSku: string;
  wooSku: string | null;
  productName: string;
  storefrontDisplayTitle: string | null;
  aluminumMsrp: string | null;
  aluminumMsrpValue: number | null;
  marketingDescription: string | null;
  imageUrl: string | null;
  model3dPosterUrl: string | null;
  hubLength: string | null;
  hubDepth: string | null;
  hubHeight: string | null;
  hubWeight: string | null;
};

export async function stageFactoryItemToDraftAction(input: {
  globalSku: string;
  embedToken?: string | null;
}): Promise<
  | {
      ok: true;
      listingId: string;
      globalSku: string;
      listing: StagedDraftListingPayload;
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
    return { ok: false, error: "Forbidden: catalog editing is not enabled for this account." };
  }

  const sku = input.globalSku.trim().toUpperCase();
  if (!sku) return { ok: false, error: "Product code is required." };

  try {
    const { getDb } = await import("@/server/db/client");
    const {
      ecommerce_listings,
      finished_goods_catalog,
      sku_mappings,
    } = await import("@/server/db/schema");
    const { and, eq, isNull } = await import("drizzle-orm");
    const { generateCleanFriendlyProductName } = await import(
      "@/server/ecommerce/three-way-catalog-truth"
    );
    const { resolvePortalActorLabel, writePortalAuditEntry } = await import(
      "@/server/ecommerce/portal-audit-log"
    );

    const db = getDb();
    const [fg] = await db
      .select({
        originalName: sku_mappings.original_name,
        category: sku_mappings.category,
        imageUrl: finished_goods_catalog.image_url,
        fgMsrp: finished_goods_catalog.msrp,
        length: finished_goods_catalog.length,
        depth: finished_goods_catalog.depth,
        height: finished_goods_catalog.height,
        weight: finished_goods_catalog.weight,
      })
      .from(finished_goods_catalog)
      .leftJoin(
        sku_mappings,
        eq(sku_mappings.global_sku, finished_goods_catalog.global_sku),
      )
      .where(eq(finished_goods_catalog.global_sku, sku))
      .limit(1);

    const [existing] = await db
      .select({
        id: ecommerce_listings.id,
        globalSku: ecommerce_listings.global_sku,
        wooSku: ecommerce_listings.woo_sku,
        productName: ecommerce_listings.product_name,
        storefrontDisplayTitle: ecommerce_listings.storefront_display_title,
        aluminumMsrp: ecommerce_listings.aluminum_msrp,
        marketingDescription: ecommerce_listings.marketing_description,
        model3dPosterUrl: ecommerce_listings.model_3d_poster_url,
      })
      .from(ecommerce_listings)
      .where(
        and(
          eq(ecommerce_listings.global_sku, sku),
          isNull(ecommerce_listings.archived_at),
        ),
      )
      .limit(1);

    const toPayload = (row: {
      id: string;
      globalSku: string;
      wooSku: string | null;
      productName: string;
      storefrontDisplayTitle: string | null;
      aluminumMsrp: string | null;
      marketingDescription: string | null;
      model3dPosterUrl: string | null;
    }): StagedDraftListingPayload => {
      const msrpRaw = row.aluminumMsrp ?? fg?.fgMsrp ?? null;
      const msrpNum = msrpRaw != null ? Number(String(msrpRaw).replace(/[^0-9.-]/g, "")) : NaN;
      return {
        id: row.id,
        globalSku: row.globalSku,
        wooSku: row.wooSku,
        productName: row.productName,
        storefrontDisplayTitle: row.storefrontDisplayTitle,
        aluminumMsrp: msrpRaw ? String(msrpRaw) : null,
        aluminumMsrpValue: Number.isFinite(msrpNum) && msrpNum > 0 ? msrpNum : null,
        marketingDescription: row.marketingDescription,
        imageUrl: fg?.imageUrl ?? row.model3dPosterUrl ?? null,
        model3dPosterUrl: row.model3dPosterUrl ?? fg?.imageUrl ?? null,
        hubLength: fg?.length ?? null,
        hubDepth: fg?.depth ?? null,
        hubHeight: fg?.height ?? null,
        hubWeight: fg?.weight ?? null,
      };
    };

    if (existing) {
      return {
        ok: true,
        listingId: existing.id,
        globalSku: sku,
        listing: toPayload(existing),
      };
    }

    const friendly = generateCleanFriendlyProductName(fg?.originalName);
    const baseProductName = (fg?.originalName || sku).trim() || sku;
    // Disambiguate cleanly against ecommerce_listings_product_name_uidx collisions (P1-2)
    let resolvedProductName = baseProductName;
    const [nameCollision] = await db
      .select({ id: ecommerce_listings.id })
      .from(ecommerce_listings)
      .where(eq(ecommerce_listings.product_name, resolvedProductName))
      .limit(1);
    if (nameCollision) {
      const dimTag =
        fg?.length && fg?.depth ? `${fg.length}x${fg.depth}` : null;
      const disambiguated =
        dimTag && !resolvedProductName.toLowerCase().includes(dimTag.toLowerCase())
          ? `${baseProductName} ${dimTag} (${sku})`
          : `${baseProductName} (${sku})`;
      const [secondCollision] = await db
        .select({ id: ecommerce_listings.id })
        .from(ecommerce_listings)
        .where(eq(ecommerce_listings.product_name, disambiguated))
        .limit(1);
      resolvedProductName = secondCollision ? `${sku} — ${baseProductName}` : disambiguated;
    }

    const insertRow = async (productNameToUse: string) => {
      const [row] = await db
        .insert(ecommerce_listings)
        .values({
          global_sku: sku,
          product_name: productNameToUse,
          storefront_display_title: friendly.needsFriendlyName
            ? null
            : friendly.cleanTitle,
          collection_label:
            fg?.category && !/^finished good$/i.test(fg.category)
              ? fg.category
              : "CC Patio",
          drawing_section: fg?.category || "Outdoor Furniture",
          sheet_order: 9999,
          launch_phase: "later",
          model_3d_poster_url: fg?.imageUrl ?? null,
          updated_at: new Date(),
        })
        .onConflictDoNothing({ target: ecommerce_listings.product_name })
        .returning({
          id: ecommerce_listings.id,
          globalSku: ecommerce_listings.global_sku,
          wooSku: ecommerce_listings.woo_sku,
          productName: ecommerce_listings.product_name,
          storefrontDisplayTitle: ecommerce_listings.storefront_display_title,
          aluminumMsrp: ecommerce_listings.aluminum_msrp,
          marketingDescription: ecommerce_listings.marketing_description,
          model3dPosterUrl: ecommerce_listings.model_3d_poster_url,
        });
      return row ?? null;
    };

    let inserted = await insertRow(resolvedProductName);
    if (!inserted) {
      // Conflict fallback if concurrent request claimed resolvedProductName
      inserted = await insertRow(`${baseProductName} (${sku} · ${Date.now().toString(36)})`);
    }
    if (!inserted) {
      return { ok: false, error: "Could not stage draft listing right now." };
    }

    await writePortalAuditEntry({
      actor: {
        email: session.email,
        label: resolvePortalActorLabel(session.email, session.name),
      },
      actionType: "product_minted",
      entityType: "product",
      entityId: inserted.id,
      entitySku: sku,
      summary: `Opened ${sku} as a website draft for photo & copy editing`,
      beforeState: undefined,
      afterState: { launch_phase: "later", sync_to_woo: false },
      undoable: false,
    });

    revalidatePath("/embed/admin/master-catalog");
    return {
      ok: true,
      listingId: inserted.id,
      globalSku: sku,
      listing: toPayload(inserted),
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Could not open draft for editing."),
    };
  }
}

export async function toggleFactoryItemOnWebsiteAction(input: {
  globalSku: string;
  showOnWebsite: boolean;
  embedToken?: string | null;
}): Promise<{ ok: true; globalSku: string; showOnWebsite: boolean } | { ok: false; error: string }> {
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
    return { ok: false, error: "Forbidden: catalog editing is not enabled for this account." };
  }

  const sku = input.globalSku.trim().toUpperCase();
  if (!sku) return { ok: false, error: "Product code is required." };

  try {
    const { getDb } = await import("@/server/db/client");
    const {
      catalog_ship_profiles,
      finished_goods_catalog,
      sku_mappings,
    } = await import("@/server/db/schema");
    const { eq } = await import("drizzle-orm");
    const { plainEnglishReadinessPills } = await import(
      "@/server/ecommerce/three-way-catalog-truth"
    );
    const { resolvePortalActorLabel, writePortalAuditEntry } = await import(
      "@/server/ecommerce/portal-audit-log"
    );

    const db = getDb();
    const [row] = await db
      .select({
        katanaVariantId: sku_mappings.katana_variant_id,
        syncToWoo: sku_mappings.sync_to_woo,
        baseCost: sku_mappings.base_cost,
        fgMsrp: finished_goods_catalog.msrp,
        fgCost: finished_goods_catalog.cost,
        shipLength: catalog_ship_profiles.length_in,
        shipWidth: catalog_ship_profiles.width_in,
        shipHeight: catalog_ship_profiles.height_in,
        shipWeight: catalog_ship_profiles.weight_lb,
      })
      .from(finished_goods_catalog)
      .leftJoin(
        sku_mappings,
        eq(sku_mappings.global_sku, finished_goods_catalog.global_sku),
      )
      .leftJoin(
        catalog_ship_profiles,
        eq(catalog_ship_profiles.global_sku, finished_goods_catalog.global_sku),
      )
      .where(eq(finished_goods_catalog.global_sku, sku))
      .limit(1);

    if (!row) return { ok: false, error: `Product ${sku} not found.` };

    if (input.showOnWebsite) {
      const msrp = Number(row.fgMsrp ?? 0);
      const cost = Number(row.fgCost ?? row.baseCost ?? 0);
      const readiness = plainEnglishReadinessPills({
        hasKatanaLink: Number(row.katanaVariantId ?? 0) > 0,
        hasBoxSize:
          Number(row.shipLength ?? 0) > 0 &&
          Number(row.shipWidth ?? 0) > 0 &&
          Number(row.shipHeight ?? 0) > 0 &&
          Number(row.shipWeight ?? 0) > 0,
        hasAdminPrice: msrp > 0,
        hasFactoryCost: cost > 0,
        hasPositiveMargin: msrp > 0 && cost > 0 && msrp > cost,
      });
      if (!readiness.ready) {
        return {
          ok: false,
          error: `Not ready for Website yet: ${readiness.pills.join(", ")}.`,
        };
      }
    }

    await db
      .update(sku_mappings)
      .set({
        sync_to_woo: input.showOnWebsite,
        updated_at: new Date(),
        updated_by: session.email,
      })
      .where(eq(sku_mappings.global_sku, sku));

    await db
      .update(finished_goods_catalog)
      .set({
        is_web_visible: input.showOnWebsite,
        updated_at: new Date(),
        updated_by: session.email,
      })
      .where(eq(finished_goods_catalog.global_sku, sku));

    await writePortalAuditEntry({
      actor: {
        email: session.email,
        label: resolvePortalActorLabel(session.email, session.name),
      },
      actionType: "listing_launch_phase_changed",
      entityType: "product",
      entityId: sku,
      entitySku: sku,
      summary: input.showOnWebsite
        ? `Enabled Show on Website for ${sku}`
        : `Hid ${sku} from Website`,
      beforeState: { sync_to_woo: row.syncToWoo },
      afterState: { sync_to_woo: input.showOnWebsite },
      undoable: true,
    });

    revalidatePath("/embed/admin/master-catalog");
    return { ok: true, globalSku: sku, showOnWebsite: input.showOnWebsite };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(
        error,
        "Could not update website visibility.",
      ),
    };
  }
}

export async function loadWebsitePageCleanupAction(
  embedToken?: string | null,
): Promise<
  | {
      ok: true;
      generatedAt: string | null;
      items: import("@/server/ecommerce/three-way-harvest-store").WebsitePageCleanupItem[];
      countsByIssue: Array<{ issueType: string; count: number }>;
    }
  | { ok: false; error: string }
> {
  const session = await resolvePortalSession(embedToken);
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  try {
    const { loadWebsitePageCleanupList } = await import(
      "@/server/ecommerce/three-way-harvest-store"
    );
    const data = loadWebsitePageCleanupList();
    return { ok: true, ...data };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(
        error,
        "Could not load Website Page Cleanup list.",
      ),
    };
  }
}

/** Alias for Mia's parent-page Phase 1 / Phase 2 variant toggles. */
export async function setVariantLaunchPhaseAction(input: {
  globalSku: string;
  listingId?: string | null;
  launchPhase: "phase_1" | "later";
  embedToken?: string | null;
}): Promise<
  | { ok: true; globalSku: string; launchPhase: "phase_1" | "later" }
  | { ok: false; error: string }
> {
  return toggleListingLaunchPhaseAction({
    globalSku: input.globalSku,
    listingId: input.listingId,
    launchPhase: input.launchPhase,
    embedToken: input.embedToken,
  });
}

/**
 * Save parent Mia notes (`mia_notes`) across active family listings.
 * Also stamps mia_reviewed_by / mia_reviewed_at.
 */
export async function saveMiaParentReviewAction(input: {
  parentSku: string;
  childSkus?: string[];
  notes: string;
  embedToken?: string | null;
}): Promise<
  | {
      ok: true;
      reviewedBy: string;
      reviewedAt: string;
      updatedSkus: string[];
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

  const parentSku = input.parentSku.trim().toUpperCase();
  const skus = [
    ...new Set(
      [parentSku, ...(input.childSkus ?? []).map((s) => s.trim().toUpperCase())].filter(
        Boolean,
      ),
    ),
  ];
  if (skus.length === 0) return { ok: false, error: "Parent SKU is required." };

  try {
    const db = getDb();
    const now = new Date();
    const notes = String(input.notes ?? "");
    await db
      .update(ecommerce_listings)
      .set({
        mia_notes: notes,
        mia_reviewed_by: session.email,
        mia_reviewed_at: now,
        updated_at: now,
      })
      .where(
        and(
          isNull(ecommerce_listings.archived_at),
          inArray(ecommerce_listings.global_sku, skus),
        ),
      );
    revalidatePath("/embed/admin/master-catalog");
    return {
      ok: true,
      reviewedBy: session.email,
      reviewedAt: now.toISOString(),
      updatedSkus: skus,
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Failed to save Mia notes"),
    };
  }
}

/**
 * Set Mia approval status across a parent's active listings and keep
 * `sku_mappings.attributes.mia_phase1_approved` in sync for the Products Grid.
 */
export async function setMiaParentApprovalAction(input: {
  parentSku: string;
  childSkus?: string[];
  status: "pending" | "approved" | "needs_changes";
  embedToken?: string | null;
}): Promise<
  | { ok: true; status: "pending" | "approved" | "needs_changes"; updatedSkus: string[] }
  | { ok: false; error: string }
> {
  // P0-9: approve / needs-changes / reset is a named-approver decision. The
  // anonymous `?key=` embed principal and partner sessions get a 403 with
  // Staff Sign-In guidance even though they may edit merchandising. A verified
  // Staff Sign-In approver (header token or cookie) upgrades the iframe session
  // for this decision only.
  const canApprove = (s: { email: string; ghl_role?: string | null }) =>
    canApproveCatalogProducts({
      email: s.email,
      role: s.ghl_role,
      embedSession: isEmbedPrincipal(s as PortalSession),
      partnerSession: isPartnerSession(s),
    });
  const session = await upgradeToVerifiedCatalogApprover(
    await resolvePortalSession(input.embedToken),
    canApprove,
  );
  if (!session) return { ok: false, error: "Unauthorized embed session." };
  if (!canApprove(session)) {
    return { ok: false, error: NAMED_APPROVER_REQUIRED_ERROR };
  }

  const status = input.status;
  if (status !== "pending" && status !== "approved" && status !== "needs_changes") {
    return { ok: false, error: "Invalid Mia approval status." };
  }

  const parentSku = input.parentSku.trim().toUpperCase();
  const skus = [
    ...new Set(
      [parentSku, ...(input.childSkus ?? []).map((s) => s.trim().toUpperCase())].filter(
        Boolean,
      ),
    ),
  ];
  if (skus.length === 0) return { ok: false, error: "Parent SKU is required." };

  try {
    const { writeMiaApproval } = await import("@/server/ecommerce/phase1-portal");
    const { sku_mappings } = await import("@/server/db/schema");
    const db = getDb();
    const now = new Date();
    const approved = status === "approved";

    await db
      .update(ecommerce_listings)
      .set({
        mia_approval_status: status,
        mia_reviewed_by: session.email,
        mia_reviewed_at: now,
        updated_at: now,
      })
      .where(
        and(
          isNull(ecommerce_listings.archived_at),
          inArray(ecommerce_listings.global_sku, skus),
        ),
      );

    for (const sku of skus) {
      const [row] = await db
        .select({
          attributes: sku_mappings.attributes,
          version: sku_mappings.version,
        })
        .from(sku_mappings)
        .where(eq(sku_mappings.global_sku, sku))
        .limit(1);
      if (!row) continue;
      const prevAttrs = (row.attributes as Record<string, unknown>) ?? {};
      const next = writeMiaApproval(prevAttrs, approved);
      await db
        .update(sku_mappings)
        .set({
          attributes: next,
          updated_at: now,
          updated_by: session.email,
          version: row.version + 1,
        })
        .where(eq(sku_mappings.global_sku, sku));
    }

    revalidatePath("/embed/admin/master-catalog");
    return { ok: true, status, updatedSkus: skus };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Failed to update Mia approval"),
    };
  }
}

/** PR #20: Hub-managed disclaimer / install PDF / FAQs (anti-bulldozer blanks). */
export async function saveStorefrontCopyFieldsAction(input: {
  parentSku: string;
  childSkus?: string[];
  disclaimerHtml?: string | null;
  installPdfUrl?: string | null;
  faqsJson?: string | null;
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

  const parentSku = input.parentSku.trim().toUpperCase();
  const skus = [
    ...new Set(
      [parentSku, ...(input.childSkus ?? []).map((s) => s.trim().toUpperCase())].filter(
        Boolean,
      ),
    ),
  ];
  if (!parentSku) return { ok: false, error: "Parent SKU is required." };

  let faqs: Array<{ question: string; answer: string }> = [];
  const rawFaqs = String(input.faqsJson ?? "").trim();
  if (rawFaqs) {
    try {
      const parsed = JSON.parse(rawFaqs) as unknown;
      if (!Array.isArray(parsed)) {
        return { ok: false, error: "FAQs must be a JSON array." };
      }
      faqs = parsed.map((row) => ({
        question: String((row as { question?: unknown })?.question ?? "").trim(),
        answer: String((row as { answer?: unknown })?.answer ?? "").trim(),
      }));
    } catch {
      return { ok: false, error: "FAQs JSON is invalid." };
    }
  }

  try {
    const db = getDb();
    await db
      .update(ecommerce_listings)
      .set({
        storefront_disclaimer_html:
          String(input.disclaimerHtml ?? "").trim() || null,
        storefront_install_pdf_url:
          String(input.installPdfUrl ?? "").trim() || null,
        storefront_faqs_json: faqs,
        updated_at: new Date(),
      })
      .where(
        and(
          isNull(ecommerce_listings.archived_at),
          inArray(ecommerce_listings.global_sku, skus),
        ),
      );
    revalidatePath("/embed/admin/master-catalog");
    return { ok: true };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Failed to save storefront copy"),
    };
  }
}

/** PR #20: toggle an assigned add-on on/off for a parent family from Hub preview. */
export async function toggleParentAssignedAddonAction(input: {
  parentSku: string;
  childSkus?: string[];
  addonSku: string;
  enabled: boolean;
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

  const addonSku = String(input.addonSku ?? "").trim().toUpperCase();
  if (!addonSku) return { ok: false, error: "addonSku is required." };

  const parentSku = input.parentSku.trim().toUpperCase();
  const skus = [
    ...new Set(
      [parentSku, ...(input.childSkus ?? []).map((s) => s.trim().toUpperCase())].filter(
        Boolean,
      ),
    ),
  ];

  try {
    const db = getDb();
    const rows = await db
      .select({
        id: ecommerce_listings.id,
        assigned: ecommerce_listings.assigned_addons,
      })
      .from(ecommerce_listings)
      .where(
        and(
          isNull(ecommerce_listings.archived_at),
          inArray(ecommerce_listings.global_sku, skus),
        ),
      );

    for (const row of rows) {
      const list = Array.isArray(row.assigned) ? [...row.assigned] : [];
      const idx = list.findIndex(
        (a) =>
          String((a as { addonSku?: string }).addonSku ?? "")
            .trim()
            .toUpperCase() === addonSku,
      );
      if (idx >= 0) {
        list[idx] = { ...list[idx], addonSku, enabled: input.enabled };
      } else if (input.enabled) {
        list.push({ addonSku, enabled: true });
      }
      await db
        .update(ecommerce_listings)
        .set({ assigned_addons: list, updated_at: new Date() })
        .where(eq(ecommerce_listings.id, row.id));
    }

    revalidatePath("/embed/admin/master-catalog");
    await bustWooPullFeedCache();
    return { ok: true };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Failed to toggle add-on"),
    };
  }
}

/**
 * Delete one gallery/hero image URL. Gallery delete removes that URL;
 * hero delete promotes the first remaining clean lifestyle gallery URL
 * (or clears hero → blocks Go-Live Preflight until a clean Hero is chosen).
 */
export async function removeProductGalleryImageAction(input: {
  globalSku: string;
  imageUrl: string;
  /** When true, treat the URL as the current hero (finished_goods_catalog.image_url). */
  isHero?: boolean;
  embedToken?: string | null;
}): Promise<
  | { ok: true; imageUrl: string | null; galleryUrls: string[] }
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
  const targetUrl = input.imageUrl.trim();
  if (!globalSku || !targetUrl) {
    return { ok: false, error: "SKU and image URL are required." };
  }

  try {
    const { isCadPlaceholderHeroUrl, isCleanConsumerHeroUrl } = await import(
      "@/server/ecommerce/woo-parent-publish-gate-pure"
    );
    const db = getDb();
    const [listing] = await db
      .select({
        id: ecommerce_listings.id,
        galleryImageUrls: ecommerce_listings.gallery_image_urls,
        posterUrl: ecommerce_listings.model_3d_poster_url,
        operatorLockedFields: ecommerce_listings.operator_locked_fields,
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

    const prevGallery = Array.isArray(listing.galleryImageUrls)
      ? (listing.galleryImageUrls as string[])
      : [];
    const prevHero = catalog?.imageUrl ?? listing.posterUrl ?? null;
    const removingHero =
      input.isHero === true ||
      (prevHero != null &&
        prevHero.trim().toLowerCase() === targetUrl.toLowerCase());

    let nextGallery = prevGallery.filter(
      (u) => String(u).trim().toLowerCase() !== targetUrl.toLowerCase(),
    );
    let nextHero: string | null = prevHero;

    if (removingHero) {
      nextGallery = nextGallery.filter(
        (u) => String(u).trim().toLowerCase() !== String(prevHero ?? "").toLowerCase(),
      );
      const promoted =
        nextGallery.find((u) => isCleanConsumerHeroUrl(u) && !isCadPlaceholderHeroUrl(u)) ??
        null;
      nextHero = promoted;
      if (promoted) {
        nextGallery = nextGallery.filter(
          (u) => String(u).trim().toLowerCase() !== promoted.toLowerCase(),
        );
      }
    }

    await db
      .update(ecommerce_listings)
      .set({
        gallery_image_urls: nextGallery,
        model_3d_poster_url: nextHero,
        // Phase 5.1: mark the gallery operator-curated so the next Hub → Woo push sends
        // Hub's exact list (the deleted photo leaves WooCommerce too) and the fill-empty
        // harvest never re-fills a gallery the operator emptied on purpose.
        operator_locked_fields: withGalleryCuratedLock(
          Array.isArray(listing.operatorLockedFields)
            ? (listing.operatorLockedFields as unknown[])
            : [],
        ),
        model_3d_updated_at: new Date(),
        updated_at: new Date(),
      })
      .where(eq(ecommerce_listings.id, listing.id));

    await db
      .insert(finished_goods_catalog)
      .values({
        global_sku: globalSku,
        image_url: nextHero,
        updated_at: new Date(),
        updated_by: session.email,
      })
      .onConflictDoUpdate({
        target: finished_goods_catalog.global_sku,
        set: {
          image_url: nextHero,
          updated_at: new Date(),
          updated_by: session.email,
        },
      });

    revalidatePath("/embed/admin/master-catalog");
    await bustWooPullFeedCache();
    return { ok: true, imageUrl: nextHero, galleryUrls: nextGallery };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Failed to delete product image"),
    };
  }
}

/**
 * Phase 5.1: re-order a product's gallery photos. `urls` must be an exact
 * permutation of the stored `ecommerce_listings.gallery_image_urls` (no added,
 * missing or duplicate URLs); the hero is untouched. Marks the gallery
 * operator-curated so the next Hub → Woo push sends this exact order.
 */
export async function reorderProductGalleryImagesAction(input: {
  sku: string;
  urls: string[];
  embedToken?: string | null;
}): Promise<{ ok: true; galleryUrls: string[] } | { ok: false; error: string }> {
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

  const globalSku = String(input.sku ?? "").trim().toUpperCase();
  if (!globalSku) return { ok: false, error: "SKU is required." };

  try {
    const db = getDb();
    const [listing] = await db
      .select({
        id: ecommerce_listings.id,
        galleryImageUrls: ecommerce_listings.gallery_image_urls,
        operatorLockedFields: ecommerce_listings.operator_locked_fields,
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

    const prevGallery = Array.isArray(listing.galleryImageUrls)
      ? (listing.galleryImageUrls as unknown[])
      : [];
    const check = validateGalleryPermutation(prevGallery, input.urls);
    if (!check.ok) return { ok: false, error: check.error };

    await db
      .update(ecommerce_listings)
      .set({
        gallery_image_urls: check.urls,
        operator_locked_fields: withGalleryCuratedLock(
          Array.isArray(listing.operatorLockedFields)
            ? (listing.operatorLockedFields as unknown[])
            : [],
        ),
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
        actionType: "product_updated",
        entityType: "product",
        entityId: listing.id,
        entitySku: globalSku,
        summary: `Re-ordered ${check.urls.length} gallery photo(s) on ${globalSku}`,
        beforeState: { gallery_image_urls: prevGallery },
        afterState: { gallery_image_urls: check.urls },
        undoable: true,
      });
    } catch {
      // Audit best-effort
    }

    revalidatePath("/embed/admin/master-catalog");
    await bustWooPullFeedCache();
    return { ok: true, galleryUrls: check.urls };
  } catch (error: unknown) {
    return {
      ok: false,
      error: sanitizePortalActionError(error, "Failed to re-order product gallery"),
    };
  }
}

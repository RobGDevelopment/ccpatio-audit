/**
 * Phase N Hub data cleanup helpers (pure + transactional).
 * - Entzo / Nilium Cosentino SSOT display expectations
 * - Soft-deactivate Weather-Proof Covers (ADD-PRO-COV) + strip assignments
 * No schema changes. No ledger/mode flips.
 */

import { eq, isNull } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import {
  ecommerce_finish_assets,
  ecommerce_listings,
  ecommerce_storefront_addons,
} from "@/server/db/schema";
import {
  COSENTINO_ENTZO_DISPLAY_NAME,
  COSENTINO_ENTZO_FINISH_SKU,
  NILIUM_DISPLAY_NAME,
  NILIUM_FINISH_SKU,
  finishSsotDisplayExpectation,
} from "@/server/ecommerce/fin-sku-name-remint-pure";
import {
  WEATHER_PROOF_COVER_ADDON_SKU,
  isRemovedStorefrontAddon,
} from "@/server/ecommerce/storefront-addons";
import {
  writePortalAuditEntry,
  type PortalAuditActor,
} from "@/server/ecommerce/portal-audit-log";

export type FinishSsotRow = {
  sku: string;
  expectedDisplayName: string;
  actualDisplayName: string | null;
  aligned: boolean;
};

/** Pure: expected Cosentino / roster display names for cleanup review. */
export function expectedFinishSsotRows(): Array<{
  sku: string;
  expectedDisplayName: string;
}> {
  return [
    {
      sku: COSENTINO_ENTZO_FINISH_SKU,
      expectedDisplayName: COSENTINO_ENTZO_DISPLAY_NAME,
    },
    {
      sku: NILIUM_FINISH_SKU,
      expectedDisplayName: NILIUM_DISPLAY_NAME,
    },
  ];
}

export async function auditFinishSsotDisplayNames(): Promise<FinishSsotRow[]> {
  const db = getDb();
  const expected = expectedFinishSsotRows();
  const out: FinishSsotRow[] = [];
  for (const row of expected) {
    const [live] = await db
      .select({
        sku: ecommerce_finish_assets.sku,
        displayName: ecommerce_finish_assets.display_name,
      })
      .from(ecommerce_finish_assets)
      .where(eq(ecommerce_finish_assets.sku, row.sku))
      .limit(1);
    const actual = live?.displayName ?? null;
    out.push({
      sku: row.sku,
      expectedDisplayName: row.expectedDisplayName,
      actualDisplayName: actual,
      aligned: actual === row.expectedDisplayName,
    });
  }
  return out;
}

/**
 * Align Hub finish display names to Cosentino/roster SSOT without reminting SKUs.
 * DKT-EDORA → Entzo; DKT-NILIUM → Nilium.
 */
export async function alignFinishSsotDisplayNames(input: {
  actor: PortalAuditActor;
}): Promise<{ ok: true; updated: string[] } | { ok: false; error: string }> {
  const db = getDb();
  const updated: string[] = [];
  const beforeRows: Array<{ sku: string; display_name: string }> = [];

  for (const row of expectedFinishSsotRows()) {
    const expected = finishSsotDisplayExpectation(row.sku);
    if (!expected) continue;
    const [live] = await db
      .select({
        sku: ecommerce_finish_assets.sku,
        displayName: ecommerce_finish_assets.display_name,
      })
      .from(ecommerce_finish_assets)
      .where(eq(ecommerce_finish_assets.sku, row.sku))
      .limit(1);
    if (!live) continue;
    if (live.displayName === expected) continue;
    beforeRows.push({ sku: live.sku, display_name: live.displayName });
    await db
      .update(ecommerce_finish_assets)
      .set({ display_name: expected, updated_at: new Date() })
      .where(eq(ecommerce_finish_assets.sku, row.sku));
    updated.push(row.sku);
  }

  if (updated.length > 0) {
    await writePortalAuditEntry({
      actor: input.actor,
      actionType: "finish_saved",
      entityType: "finish",
      entityId: updated.join(","),
      entitySku: updated[0] ?? null,
      summary: `Aligned finish SSOT display names: ${updated.join(", ")}`,
      beforeState: { finish_assets: beforeRows },
      afterState: {
        aligned: expectedFinishSsotRows().filter((r) => updated.includes(r.sku)),
      },
      undoable: true,
    });
  }

  return { ok: true, updated };
}

/**
 * Soft-deactivate Weather-Proof Covers and strip enabled assignments.
 * Re-enableable via Active toggle (not hard-retired like ADD-QDR-COR).
 */
export async function deactivateWeatherProofCovers(input: {
  actor: PortalAuditActor;
}): Promise<
  | { ok: true; deactivated: boolean; unassignedCount: number }
  | { ok: false; error: string }
> {
  const addonSku = WEATHER_PROOF_COVER_ADDON_SKU;
  if (isRemovedStorefrontAddon(addonSku)) {
    return { ok: false, error: `${addonSku} is hard-retired; cannot soft-toggle.` };
  }

  const db = getDb();
  const [existing] = await db
    .select()
    .from(ecommerce_storefront_addons)
    .where(eq(ecommerce_storefront_addons.addon_sku, addonSku))
    .limit(1);

  let deactivated = false;
  if (existing?.is_active) {
    await db
      .update(ecommerce_storefront_addons)
      .set({ is_active: false, updated_at: new Date() })
      .where(eq(ecommerce_storefront_addons.addon_sku, addonSku));
    deactivated = true;
  } else if (!existing) {
    // Ensure a hidden stub exists so operators can re-enable later from Hub.
    await db
      .insert(ecommerce_storefront_addons)
      .values({
        addon_sku: addonSku,
        display_name: "Weather-Proof Covers",
        description: "Temporarily hidden from storefront (unpriced / ops hold).",
        price_delta: "250.00",
        pricing_mode: "flat",
        applicable_archetypes: [],
        is_active: false,
        sort_order: 900,
        updated_at: new Date(),
      })
      .onConflictDoNothing();
    deactivated = true;
  }

  const listings = await db
    .select({
      id: ecommerce_listings.id,
      assignedAddons: ecommerce_listings.assigned_addons,
    })
    .from(ecommerce_listings)
    .where(isNull(ecommerce_listings.archived_at));

  let unassignedCount = 0;
  for (const row of listings) {
    const current = Array.isArray(row.assignedAddons) ? row.assignedAddons : [];
    const next = current.map((e) =>
      e.addonSku.trim().toUpperCase() === addonSku ? { ...e, enabled: false } : e,
    );
    if (JSON.stringify(current) === JSON.stringify(next)) continue;
    await db
      .update(ecommerce_listings)
      .set({ assigned_addons: next, updated_at: new Date() })
      .where(eq(ecommerce_listings.id, row.id));
    unassignedCount += 1;
  }

  await writePortalAuditEntry({
    actor: input.actor,
    actionType: "storefront_addon_saved",
    entityType: "addon",
    entityId: addonSku,
    entitySku: addonSku,
    summary: `Phase N: deactivated ${addonSku} (Weather-Proof Covers) and stripped ${unassignedCount} assignment(s)`,
    beforeState: {
      storefront_addons: existing
        ? [{ addon_sku: existing.addon_sku, is_active: existing.is_active }]
        : [],
    },
    afterState: { addon_sku: addonSku, is_active: false, unassignedCount },
    undoable: true,
  });

  return { ok: true, deactivated, unassignedCount };
}

/** Pure predicate used by feed/tests: inactive or removed add-ons never serialize. */
export function shouldExcludeAddonFromWooFeed(input: {
  addonSku: string;
  isActive: boolean;
}): boolean {
  if (isRemovedStorefrontAddon(input.addonSku)) return true;
  if (!input.isActive) return true;
  return false;
}

/** Lightweight DB probe for cleanup status (no mode flips). */
export async function hubDataCleanupStatus(): Promise<{
  finishSsot: FinishSsotRow[];
  weatherProofCoversActive: boolean | null;
  quickDryHardRetired: boolean;
}> {
  const finishSsot = await auditFinishSsotDisplayNames();
  const db = getDb();
  const [cover] = await db
    .select({ isActive: ecommerce_storefront_addons.is_active })
    .from(ecommerce_storefront_addons)
    .where(eq(ecommerce_storefront_addons.addon_sku, WEATHER_PROOF_COVER_ADDON_SKU))
    .limit(1);
  return {
    finishSsot,
    weatherProofCoversActive: cover ? cover.isActive : null,
    quickDryHardRetired: isRemovedStorefrontAddon("ADD-QDR-COR"),
  };
}

/** Operator hint for reviewing red Hub↔Woo rows (docs / SOP). */
export const HUB_WOO_OUT_OF_SYNC_HINT =
  "Use Hub Sync & Health + Hub vs Woo green/red badges; push Hub SSOT to staging (ccpatiodev2.primeview.com) before production cutover.";

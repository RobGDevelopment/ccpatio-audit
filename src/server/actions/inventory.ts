"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { SHOWROOM_HOLD_TTL_DAYS } from "@/lib/inventory-holds";
import { getDb } from "@/server/db/client";
import { inventory_holds } from "@/server/db/schema";
import {
  fetchHoldOpportunity,
  resolveHoldActor,
  SHOWROOM_OPERATOR_ACTOR_ID,
} from "@/server/ghl/hold-actor";
import { createHold as insertHold, type CreateHoldResult } from "@/server/stock/create-hold";
import { extendActiveHold } from "@/server/stock/extend-hold";
import { releaseHoldById } from "@/server/stock/release-hold";

export type HoldActorHint = {
  ghlUserId?: string;
  ghlUserEmail?: string;
  /** Explicit Continue as Showroom Operator opt-in (never silent ghost). */
  continueAsShowroomOperator?: boolean;
  /** GHL iframe HMAC token when third-party cookies are stripped. */
  embedToken?: string | null;
};

export type CreateInventoryHoldInput = {
  variantId: number;
  sku: string;
  qty: number;
  ghlOpportunityId: string;
  note: string;
  ghlUserId?: string;
  ghlUserEmail?: string;
  continueAsShowroomOperator?: boolean;
  embedToken?: string | null;
};

function resolveActorFromHint(hint?: HoldActorHint) {
  const rawId = hint?.ghlUserId?.trim() ?? "";
  const isShowroomOperator = rawId === SHOWROOM_OPERATOR_ACTOR_ID;
  return resolveHoldActor({
    // Synthetic showroom-operator id must re-enter via the explicit CTA path,
    // not a GHL /users lookup.
    ghlUserId: isShowroomOperator ? null : hint?.ghlUserId,
    ghlUserEmail: hint?.ghlUserEmail,
    continueAsShowroomOperator:
      hint?.continueAsShowroomOperator === true || isShowroomOperator,
    embedToken: hint?.embedToken,
  });
}

function revalidateHoldSurfaces() {
  revalidatePath("/showroom");
  revalidatePath("/embed/showroom");
  revalidatePath("/embed/ops-inventory");
  revalidatePath("/admin/ops-inventory");
  revalidatePath("/admin/order-triage");
}

/** After hold mutate: refresh that variant in Hub snapshot so UI doesn't double-subtract. */
async function refreshVariantSnapshot(variantId: number): Promise<void> {
  try {
    const { refreshShowroomSnapshotFromKatana } = await import(
      "@/server/stock/showroom-snapshot"
    );
    // Full refresh is single-flight + Hub-persisted; preferred over stale committed.
    void refreshShowroomSnapshotFromKatana({ force: true }).catch(() => {
      // Non-blocking: sales projection still shows Held badge from inventory_holds.
    });
    void variantId;
  } catch {
    // ignore
  }
}

/**
 * Place a 14-day hold. `ghlUserId` is required for the embed principal and
 * ignored for a direct showroom login. Expiry is now + 14 days.
 */
export async function createHold(input: CreateInventoryHoldInput): Promise<CreateHoldResult> {
  const actor = await resolveActorFromHint({
    ghlUserId: input.ghlUserId,
    ghlUserEmail: input.ghlUserEmail,
    continueAsShowroomOperator: input.continueAsShowroomOperator,
    embedToken: input.embedToken,
  });
  if (!actor.ok) return actor;

  const opportunity = await fetchHoldOpportunity(input.ghlOpportunityId);
  if (!opportunity.ok) return opportunity;

  const result = await insertHold({
    variantId: input.variantId,
    sku: input.sku,
    qty: input.qty,
    note: input.note,
    actor,
    opportunity,
  });
  if (result.ok) {
    revalidateHoldSurfaces();
    await refreshVariantSnapshot(input.variantId);
  }
  return result;
}

/**
 * Release one hold and delete its HOLD- sales order.
 * Factory code with no browser session should call `releaseHoldById` directly.
 */
export async function releaseHold(
  holdId: string,
  actorHint?: HoldActorHint,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const actor = await resolveActorFromHint(actorHint ?? {});
  if (!actor.ok) return actor;

  const dbPeek = getDb();
  const [holdRow] = await dbPeek
    .select({ variantId: inventory_holds.katana_variant_id })
    .from(inventory_holds)
    .where(eq(inventory_holds.id, holdId.trim()))
    .limit(1);

  const outcome = await releaseHoldById(holdId, actor.ghlUserEmail ?? actor.ghlUserId);
  if (outcome === "released") {
    revalidateHoldSurfaces();
    if (holdRow?.variantId) await refreshVariantSnapshot(holdRow.variantId);
    return { ok: true };
  }
  if (outcome === "missed") {
    return { ok: false, error: "That hold is no longer active." };
  }

  const db = getDb();
  const [failed] = await db
    .select({ lastError: inventory_holds.last_error })
    .from(inventory_holds)
    .where(eq(inventory_holds.id, holdId.trim()))
    .limit(1);
  return { ok: false, error: failed?.lastError ?? "Katana did not release that hold." };
}

/** Push expiry to now + `days` and allow the 48-hour warning to fire again. */
export async function extendHold(
  holdId: string,
  days: number = SHOWROOM_HOLD_TTL_DAYS,
  actorHint?: HoldActorHint,
): Promise<{ ok: true; expiresAt: string } | { ok: false; error: string }> {
  const actor = await resolveActorFromHint(actorHint ?? {});
  if (!actor.ok) return actor;

  const result = await extendActiveHold(holdId, days);
  if (result.ok) revalidateHoldSurfaces();
  return result;
}

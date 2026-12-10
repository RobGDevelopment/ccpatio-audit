/**
 * Cookie-free Dekton soft-hold / release for GHL iframes.
 * `Authorization: Bearer <embedToken>` verified via getEmbedSessionVerifySecrets().
 * Returns authoritative hold state + available count — no revalidatePath / RSC remount.
 */
import { NextResponse } from "next/server";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  EMBED_TOKEN_HEADER,
  extractEmbedTokenFromHeaders,
  getEmbedSessionVerifySecrets,
  verifyEmbedSessionToken,
} from "@/lib/embed-auth";
import { getDb } from "@/server/db/client";
import { inventory_holds, katana_showroom_snapshot } from "@/server/db/schema";
import {
  fetchHoldOpportunity,
  resolveHoldActor,
} from "@/server/ghl/hold-actor";
import {
  canonicalizeDektonSlabSku,
  dektonSkuAliases,
  isDektonSlabSku,
} from "@/lib/dekton-sku";
import { createHold as insertHold } from "@/server/stock/create-hold";
import { extendActiveHold } from "@/server/stock/extend-hold";
import { releaseHoldById } from "@/server/stock/release-hold";
import { SHOWROOM_HOLD_TTL_DAYS } from "@/lib/inventory-holds";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" } as const;

type HoldAction = "place" | "release" | "extend";

function json(body: Record<string, unknown>, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

async function authorizeBearer(request: Request) {
  const token =
    extractEmbedTokenFromHeaders((n) => request.headers.get(n)) ??
    request.headers.get(EMBED_TOKEN_HEADER);
  const secrets = getEmbedSessionVerifySecrets();
  if (!secrets.length) return null;
  return verifyEmbedSessionToken(token, secrets);
}

function toQty(raw: string | number | null | undefined): number {
  const n = typeof raw === "number" ? raw : Number(raw ?? 0);
  return Number.isFinite(n) ? n : 0;
}

async function availableForVariant(
  variantId: number,
  sku: string,
): Promise<number> {
  const aliases = dektonSkuAliases(sku);
  const db = getDb();
  const [row] = await db
    .select({
      available: katana_showroom_snapshot.available,
    })
    .from(katana_showroom_snapshot)
    .where(
      and(
        eq(katana_showroom_snapshot.variant_id, variantId),
        aliases.length > 0
          ? inArray(katana_showroom_snapshot.sku, aliases)
          : sql`true`,
      ),
    )
    .limit(1);
  if (row) return toQty(row.available);
  const [byVariant] = await db
    .select({ available: katana_showroom_snapshot.available })
    .from(katana_showroom_snapshot)
    .where(eq(katana_showroom_snapshot.variant_id, variantId))
    .limit(1);
  return toQty(byVariant?.available);
}

async function activeHoldsForVariant(variantId: number) {
  const db = getDb();
  const rows = await db
    .select({
      id: inventory_holds.id,
      variantId: inventory_holds.katana_variant_id,
      sku: inventory_holds.sku,
      qty: inventory_holds.qty,
      salesperson: inventory_holds.ghl_user_name,
      opportunityName: inventory_holds.ghl_opportunity_name,
      note: inventory_holds.note,
      expiresAt: inventory_holds.expires_at,
      orderNo: inventory_holds.order_no,
    })
    .from(inventory_holds)
    .where(
      and(
        eq(inventory_holds.status, "active"),
        eq(inventory_holds.katana_variant_id, variantId),
      ),
    );
  return rows.map((r) => ({
    id: r.id,
    variantId: r.variantId,
    sku: canonicalizeDektonSlabSku(r.sku),
    qty: Number(r.qty),
    salesperson: r.salesperson,
    opportunityName: r.opportunityName,
    note: r.note,
    expiresAt: r.expiresAt.toISOString(),
    orderNo: r.orderNo,
  }));
}

export async function POST(request: Request) {
  const claims = await authorizeBearer(request);
  if (!claims) return json({ ok: false, error: "unauthorized" }, 401);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ ok: false, error: "invalid_json" }, 400);
  }

  const action = String(body.action ?? "").trim() as HoldAction;
  if (action !== "place" && action !== "release" && action !== "extend") {
    return json(
      { ok: false, error: "action must be place|release|extend" },
      400,
    );
  }

  const ghlUserId =
    typeof body.ghlUserId === "string" ? body.ghlUserId : undefined;
  const ghlUserEmail =
    typeof body.ghlUserEmail === "string" ? body.ghlUserEmail : undefined;

  if (action === "place") {
    const variantId = Number(body.variantId);
    const rawSku = String(body.sku ?? "");
    const sku = canonicalizeDektonSlabSku(rawSku);
    const qty = Number(body.qty);
    const ghlOpportunityId = String(body.ghlOpportunityId ?? "").trim();
    const note = String(body.note ?? "").trim();
    if (!Number.isFinite(variantId) || variantId <= 0) {
      return json({ ok: false, error: "variantId required" }, 400);
    }
    if (!isDektonSlabSku(rawSku) && !isDektonSlabSku(sku)) {
      return json(
        { ok: false, error: "SKU must be a Dekton slab (DKT-* / STN-DKT-*)" },
        400,
      );
    }
    if (!Number.isFinite(qty) || qty <= 0) {
      return json({ ok: false, error: "qty must be positive" }, 400);
    }
    if (!ghlOpportunityId) {
      return json({ ok: false, error: "ghlOpportunityId required" }, 400);
    }

    const actor = await resolveHoldActor({
      ghlUserId,
      ghlUserEmail,
      continueAsShowroomOperator: body.continueAsShowroomOperator === true,
      embedToken: extractEmbedTokenFromHeaders((n) => request.headers.get(n)),
    });
    if (!actor.ok) return json({ ok: false, error: actor.error }, 403);

    const opportunity = await fetchHoldOpportunity(ghlOpportunityId);
    if (!opportunity.ok)
      return json({ ok: false, error: opportunity.error }, 400);

    const result = await insertHold({
      variantId,
      sku,
      qty,
      note,
      actor,
      opportunity,
    });
    if (!result.ok) return json({ ok: false, error: result.error }, 409);

    const availableCount = await availableForVariant(variantId, sku);
    const holds = await activeHoldsForVariant(variantId);
    return json({
      ok: true,
      action: "place",
      hold: {
        id: result.holdId,
        orderNo: result.orderNo,
        expiresAt: result.expiresAt,
        variantId,
        sku,
        qty,
      },
      availableCount,
      holds,
    });
  }

  const holdId = String(body.holdId ?? "").trim();
  if (!holdId) return json({ ok: false, error: "holdId required" }, 400);

  if (action === "release") {
    const db = getDb();
    const [row] = await db
      .select({
        variantId: inventory_holds.katana_variant_id,
        sku: inventory_holds.sku,
      })
      .from(inventory_holds)
      .where(eq(inventory_holds.id, holdId))
      .limit(1);
    const actor = await resolveHoldActor({
      ghlUserId,
      ghlUserEmail,
      embedToken: extractEmbedTokenFromHeaders((n) => request.headers.get(n)),
    });
    if (!actor.ok) return json({ ok: false, error: actor.error }, 403);

    const outcome = await releaseHoldById(
      holdId,
      actor.ghlUserEmail ?? actor.ghlUserId,
    );
    if (outcome !== "released") {
      return json(
        {
          ok: false,
          error:
            outcome === "missed"
              ? "That hold is no longer active."
              : "Katana did not release that hold.",
        },
        409,
      );
    }
    const variantId = row?.variantId ?? 0;
    const sku = canonicalizeDektonSlabSku(row?.sku ?? "");
    const availableCount =
      variantId > 0 ? await availableForVariant(variantId, sku) : 0;
    const holds = variantId > 0 ? await activeHoldsForVariant(variantId) : [];
    return json({
      ok: true,
      action: "release",
      holdId,
      variantId,
      sku,
      availableCount,
      holds,
    });
  }

  // extend
  const days =
    typeof body.days === "number" && body.days > 0
      ? body.days
      : SHOWROOM_HOLD_TTL_DAYS;
  const extended = await extendActiveHold(holdId, days);
  if (!extended.ok) return json({ ok: false, error: extended.error }, 409);

  const db = getDb();
  const [row] = await db
    .select({
      variantId: inventory_holds.katana_variant_id,
      sku: inventory_holds.sku,
    })
    .from(inventory_holds)
    .where(eq(inventory_holds.id, holdId))
    .limit(1);
  const variantId = row?.variantId ?? 0;
  const sku = canonicalizeDektonSlabSku(row?.sku ?? "");
  const availableCount =
    variantId > 0 ? await availableForVariant(variantId, sku) : 0;
  const holds = variantId > 0 ? await activeHoldsForVariant(variantId) : [];
  return json({
    ok: true,
    action: "extend",
    holdId,
    expiresAt: extended.expiresAt,
    variantId,
    sku,
    availableCount,
    holds,
  });
}

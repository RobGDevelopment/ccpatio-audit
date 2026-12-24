/**
 * Live Orders — Send Status SMS/Email via GHL (Conversations or note+CF fallback).
 * Auth: internal staff/admin only. Actor email is bound from verified session.
 */
import { NextResponse } from "next/server";
import {
  authorizeEmbedRequest,
  authorizeInternalEmbedOperatorRequest,
} from "@/server/showroom/embed-route-auth";
import { sendEcomStatusMessage } from "@/server/ghl/ecom-status-message";
import { loadEcommerceMirrorByWooOrderId } from "@/server/ecommerce/ecom-stage-sync";
import { getDb } from "@/server/db/client";
import type { EcomCrmContext } from "@/server/ecommerce/ecom-order-stage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Body = {
  wooOrderId?: string;
  contactId?: string | null;
  conversationId?: string | null;
  channel?: "sms" | "email" | "auto";
  confirmed?: boolean;
  ghlUserId?: string | null;
  ghlUserEmail?: string | null;
};

export async function POST(request: Request) {
  if (!(await authorizeEmbedRequest(request))) {
    return NextResponse.json(
      { ok: false, error: "Unauthorized embed session." },
      { status: 401 },
    );
  }
  const auth = await authorizeInternalEmbedOperatorRequest(request);
  if (!auth.ok) {
    return NextResponse.json(
      { ok: false, error: "Forbidden: internal staff only." },
      { status: 403 },
    );
  }

  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON body." }, { status: 400 });
  }

  const wooOrderId = String(body.wooOrderId ?? "").trim();
  if (!wooOrderId) {
    return NextResponse.json(
      { ok: false, error: "wooOrderId is required." },
      { status: 400 },
    );
  }

  try {
    const db = getDb();
    const mirror = await loadEcommerceMirrorByWooOrderId(db, wooOrderId);
    if (!mirror) {
      return NextResponse.json(
        { ok: false, error: "Order mirror not found." },
        { status: 404 },
      );
    }

    const crm = (mirror.crm_context ?? null) as EcomCrmContext | null;
    const contactId =
      String(body.contactId ?? "").trim() ||
      String(mirror.ghl_contact_id ?? "").trim();
    if (!contactId) {
      return NextResponse.json(
        { ok: false, error: "contactId is required (mirror has no GHL contact)." },
        { status: 400 },
      );
    }

    const result = await sendEcomStatusMessage({
      // Server-side Woo order number from the order mirror; never a client-supplied opportunity id.
      wooOrderId: String(mirror.woo_order_id ?? "").trim() || wooOrderId,
      contactId,
      // Phase 1: the status custom field is model=opportunity; never taken from the request body.
      opportunityId: String(mirror.ghl_opportunity_id ?? "").trim() || null,
      // Null-mirror Opportunity search is scoped by the mirror's contact only, never body.contactId.
      opportunityLookupContactId: String(mirror.ghl_contact_id ?? "").trim() || null,
      conversationId: body.conversationId,
      channel: body.channel ?? "auto",
      ecommerceStage: mirror.ecommerce_stage,
      fulfillmentMode: mirror.fulfillment_mode,
      trackingOrBol: mirror.tracking_or_bol,
      customerName: crm?.customerName ?? null,
      promisedByIso: mirror.promised_by?.toISOString() ?? null,
      ghlUserId: body.ghlUserId,
      ghlUserEmail: auth.session.email,
      confirmed: body.confirmed === true,
    });

    if (!result.ok) {
      return NextResponse.json(
        { ok: false, error: result.error },
        { status: 400 },
      );
    }

    return NextResponse.json({
      ok: true,
      wooOrderId,
      mode: result.mode,
      dryRun: result.dryRun,
      route: result.route,
      routeReason: result.routeReason,
      composed: {
        subject: result.composed.subject,
        body: result.composed.body,
        stageLabel: result.composed.stageLabel,
        fulfillmentLabel: result.composed.fulfillmentLabel,
      },
      conversationMessageId: result.conversationMessageId,
      notePosted: result.notePosted,
      customFieldUpdated: result.customFieldUpdated,
      customFieldSkipReason: result.customFieldSkipReason ?? null,
    });
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : "Status message send failed.";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

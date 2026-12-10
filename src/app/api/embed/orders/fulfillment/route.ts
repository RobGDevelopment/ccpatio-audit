/**
 * Live Orders fulfillment mutations (Mark Picked Up / carrier flip / ship recognition).
 * Auth: internal staff/admin embed session only — Partners are hard-denied.
 * Actor identity is bound from the verified session (never from body ghlUserEmail alone).
 */
import { NextResponse } from "next/server";
import {
  authorizeEmbedRequest,
  authorizeInternalEmbedOperatorRequest,
} from "@/server/showroom/embed-route-auth";
import {
  flipEcommerceCarrierMode,
  markEcommerceOrderPickedUp,
  recognizeEcommerceShipment,
  type RecognitionAmounts,
} from "@/server/ecommerce/ecom-fulfillment-actions";
import { isFulfillmentCarrierMode } from "@/types/freight";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type FulfillmentBody = {
  action?: string;
  wooOrderId?: string;
  confirmed?: boolean;
  ghlUserId?: string | null;
  ghlUserEmail?: string | null;
  nextMode?: string;
  shippingAmountCents?: number;
  targetStage?: "dispatched" | "delivered";
  trackingOrBol?: string | null;
  amounts?: Partial<RecognitionAmounts> | null;
};

function parseAmounts(raw: Partial<RecognitionAmounts> | null | undefined): RecognitionAmounts {
  return {
    productRevenueCents:
      typeof raw?.productRevenueCents === "number" ? raw.productRevenueCents : 0,
    shippingRevenueCents:
      typeof raw?.shippingRevenueCents === "number" ? raw.shippingRevenueCents : 0,
    manufacturingCostCents:
      typeof raw?.manufacturingCostCents === "number" ? raw.manufacturingCostCents : 0,
    salesTaxCents: typeof raw?.salesTaxCents === "number" ? raw.salesTaxCents : 0,
    qboCustomerId: raw?.qboCustomerId ?? null,
  };
}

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

  let body: FulfillmentBody;
  try {
    body = (await request.json()) as FulfillmentBody;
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

  // Bind actor from verified session — body ghlUserEmail is never trusted as actor.
  const actor = {
    confirmed: body.confirmed === true,
    ghlUserId: body.ghlUserId ?? null,
    ghlUserEmail: auth.session.email,
  };
  const amounts = parseAmounts(body.amounts);
  const action = String(body.action ?? "").trim();

  try {
    if (action === "mark_picked_up") {
      const result = await markEcommerceOrderPickedUp({
        wooOrderId,
        actor,
        amounts,
      });
      if (!result.ok) {
        return NextResponse.json(
          { ok: false, error: result.reason, plan: result.plan },
          { status: 400 },
        );
      }
      return NextResponse.json({
        ok: true,
        action,
        wooOrderId,
        fulfillmentMode: result.mirror.fulfillment_mode,
        ecommerceStage: result.mirror.ecommerce_stage,
        qbo: result.qbo,
        plan: result.plan,
      });
    }

    if (action === "flip_carrier_mode") {
      if (!isFulfillmentCarrierMode(body.nextMode)) {
        return NextResponse.json(
          { ok: false, error: "nextMode must be FEDEX_LTL or FACTORY_DELIVERY_TEAM." },
          { status: 400 },
        );
      }
      const shippingAmountCents =
        typeof body.shippingAmountCents === "number" ? body.shippingAmountCents : 0;
      const result = await flipEcommerceCarrierMode({
        wooOrderId,
        nextMode: body.nextMode,
        shippingAmountCents,
        actor,
      });
      if (!result.ok) {
        return NextResponse.json(
          { ok: false, error: result.reason, plan: result.plan },
          { status: 400 },
        );
      }
      return NextResponse.json({
        ok: true,
        action,
        wooOrderId,
        fulfillmentMode: result.mirror.fulfillment_mode,
        ecommerceStage: result.mirror.ecommerce_stage,
        plan: result.plan,
      });
    }

    if (action === "recognize_shipment") {
      const targetStage =
        body.targetStage === "delivered" ? "delivered" : "dispatched";
      const result = await recognizeEcommerceShipment({
        wooOrderId,
        targetStage,
        actor,
        amounts,
        trackingOrBol: body.trackingOrBol,
      });
      if (!result.ok) {
        return NextResponse.json(
          { ok: false, error: result.reason, plan: result.plan },
          { status: 400 },
        );
      }
      return NextResponse.json({
        ok: true,
        action,
        wooOrderId,
        fulfillmentMode: result.mirror.fulfillment_mode,
        ecommerceStage: result.mirror.ecommerce_stage,
        qbo: result.qbo,
        plan: result.plan,
      });
    }

    return NextResponse.json(
      {
        ok: false,
        error:
          "Unknown action. Use mark_picked_up | flip_carrier_mode | recognize_shipment.",
      },
      { status: 400 },
    );
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : "Fulfillment action failed.";
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

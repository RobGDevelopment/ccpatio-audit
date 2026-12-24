/**
 * Phase 5 `/api/m/delivery/[wooOrderId]` POST endpoint.
 *
 * Order: Layer 2 auth (`requiredFeature: "orders_delivery"`, partners get 403 even when pilot is off!)
 * -> pilot switch (503) -> bounded JSON read (413) -> JSON validation -> service dispatch.
 *
 * Plain-English messages come strictly from `M_COPY`; raw `error.message` is never echoed.
 * Strictly isolated from fulfillment-recognition, ledger, and checkout-quote modules.
 */
import { logStructured } from "@/lib/log/structured";
import { M_COPY } from "@/lib/m/m-copy";
import {
  isValidWooOrderId,
  mobileDeliveryPilotEnabled,
  recordCrateAudit,
  recordDeliveryProof,
  recordQcChecklist,
  sendOrderStatusUpdate,
  type MobileOpsErrorCode,
} from "@/server/orders/mobile-order-ops-service";
import { mobileAuthErrorResponse, requireMobileStaff } from "@/server/staff/m-route-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_JSON_BODY_BYTES = 8192;

function jsonResponse(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
    },
  });
}

async function readBoundedText(request: Request): Promise<{ text: string; oversized: boolean }> {
  const declared = request.headers.get("content-length");
  const declaredLen = declared !== null && declared.trim() !== "" ? Number(declared) : Number.NaN;
  if (Number.isFinite(declaredLen) && declaredLen > MAX_JSON_BODY_BYTES) {
    return { text: "", oversized: true };
  }
  try {
    const text = await request.text();
    return { text, oversized: Buffer.byteLength(text, "utf8") > MAX_JSON_BODY_BYTES };
  } catch {
    return { text: "", oversized: false };
  }
}

const ERROR_MESSAGES: Record<MobileOpsErrorCode, string> = {
  invalid_request: M_COPY.ordersInvalidRequest,
  order_not_found: M_COPY.ordersNotFound,
  pending_migration: M_COPY.migrationPending,
  storage_paused: M_COPY.captureStoragePaused,
  staged_missing: M_COPY.captureUploadFailed,
  photo_rejected: M_COPY.captureError422,
  confirm_required: M_COPY.ordersStatusConfirmRequired,
  missing_contact: M_COPY.ordersStatusMissingContact,
  cooldown_active: M_COPY.ordersStatusCooldown,
  storage_error: M_COPY.ordersSaveFailed,
};

export async function POST(
  request: Request,
  context: { params: Promise<{ wooOrderId: string }> },
): Promise<Response> {
  const auth = await requireMobileStaff("/api/m/delivery/[wooOrderId]", { requiredFeature: "orders_delivery" });
  if (!auth.ok) return mobileAuthErrorResponse(auth);

  if (!mobileDeliveryPilotEnabled()) {
    return jsonResponse(
      { ok: false, error: "delivery_pilot_disabled", message: M_COPY.ordersPilotDisabled },
      503,
    );
  }

  const { text: rawText, oversized } = await readBoundedText(request);
  if (oversized) {
    return jsonResponse(
      { ok: false, error: "payload_too_large", message: M_COPY.ordersRequestTooLarge },
      413,
    );
  }

  const { wooOrderId } = await context.params;
  if (!isValidWooOrderId(wooOrderId)) {
    return jsonResponse(
      { ok: false, error: "invalid_request", message: M_COPY.ordersInvalidRequest },
      422,
    );
  }

  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawText) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonResponse(
        { ok: false, error: "invalid_request", message: M_COPY.ordersInvalidRequest },
        422,
      );
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse(
      { ok: false, error: "invalid_json", message: M_COPY.ordersInvalidRequest },
      422,
    );
  }

  const action = body.action;
  const clientKey = typeof body.clientKey === "string" ? body.clientKey : "";
  const payload =
    body.payload && typeof body.payload === "object" && !Array.isArray(body.payload)
      ? (body.payload as Record<string, unknown>)
      : {};
  const actor = {
    staffId: auth.staff.staffId,
    email: auth.staff.email,
    role: auth.staff.role,
  };

  try {
    if (action === "qc") {
      const out = await recordQcChecklist(
        { wooOrderId, clientKey, qcChecks: payload },
        actor,
      );
      if (!out.ok) {
        return jsonResponse(
          { ok: false, error: out.error, message: ERROR_MESSAGES[out.error] },
          out.status,
        );
      }
      return jsonResponse(
        {
          ...out,
          message: out.dryRun
            ? M_COPY.ordersQcPreviewSaved
            : out.deduplicated
              ? M_COPY.ordersDeduplicated
              : M_COPY.ordersQcSaved,
        },
        200,
      );
    }

    if (action === "proof") {
      const out = await recordDeliveryProof(
        {
          wooOrderId,
          clientCaptureUuid: clientKey,
          proofStage: payload.proofStage,
        },
        actor,
      );
      if (!out.ok) {
        return jsonResponse(
          { ok: false, error: out.error, message: ERROR_MESSAGES[out.error] },
          out.status,
        );
      }
      return jsonResponse(
        {
          ...out,
          message: out.dryRun
            ? M_COPY.ordersProofPreviewSaved
            : out.deduplicated
              ? M_COPY.ordersDeduplicated
              : M_COPY.ordersProofSaved,
        },
        200,
      );
    }

    if (action === "status") {
      const out = await sendOrderStatusUpdate(
        {
          wooOrderId,
          clientKey,
          channel: payload.channel,
          confirmed: payload.confirmed,
        },
        actor,
      );
      if (!out.ok) {
        return jsonResponse(
          {
            ok: false,
            error: out.error,
            message: ERROR_MESSAGES[out.error],
            ...(out.retryAfterSec ? { retryAfterSec: out.retryAfterSec } : {}),
          },
          out.status,
        );
      }
      return jsonResponse(
        {
          ...out,
          message: out.dryRun
            ? M_COPY.ordersStatusPreviewSent
            : out.deduplicated
              ? M_COPY.ordersDeduplicated
              : M_COPY.ordersStatusSent,
        },
        200,
      );
    }

    if (action === "crate") {
      const out = await recordCrateAudit(
        {
          wooOrderId,
          clientKey,
          actualLengthIn: payload.actualLengthIn,
          actualWidthIn: payload.actualWidthIn,
          actualHeightIn: payload.actualHeightIn,
          actualWeightLbs: payload.actualWeightLbs,
        },
        actor,
      );
      if (!out.ok) {
        return jsonResponse(
          { ok: false, error: out.error, message: ERROR_MESSAGES[out.error] },
          out.status,
        );
      }
      return jsonResponse(
        {
          ...out,
          message: out.dryRun
            ? M_COPY.ordersCratePreviewSaved
            : out.deduplicated
              ? M_COPY.ordersDeduplicated
              : M_COPY.ordersCrateSaved,
        },
        200,
      );
    }

    return jsonResponse(
      { ok: false, error: "invalid_action", message: M_COPY.ordersInvalidRequest },
      422,
    );
  } catch (error) {
    logStructured("error", "m_delivery_ops_failed", {
      errorName: error instanceof Error ? error.name : "unknown",
    });
    return jsonResponse(
      { ok: false, error: "save_failed", message: M_COPY.ordersSaveFailed },
      500,
    );
  }
}

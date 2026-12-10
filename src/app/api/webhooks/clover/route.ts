import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { inngest } from "@/inngest/client";
import { logError, logStructured } from "@/lib/log/structured";
import { isCloverMerchantAllowed } from "@/server/integrations/clover/merchant-allowlist";
import {
  insertIncomingWebhookOnce,
  updateIncomingWebhookStatus,
} from "@/server/webhooks/incoming-log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Constant-time compare of two secrets of any length (digest first, so length does not leak). */
function secretsMatch(received: string | null, expected: string): boolean {
  if (received === null) return false;
  const a = createHash("sha256").update(received).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

type CloverEvent = { type?: unknown; objectId?: unknown; ts?: unknown };

const CLOVER_PAYMENT_CREATED_EVENT = "clover/payment.created";
const CLOVER_PAYMENT_UPDATED_EVENT = "clover/payment.updated";
const CLOVER_REFUND_EVENT = "clover/refund.created";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function deliveryAuditKey(rawBody: string, authHeader: string | null): string {
  return createHash("sha256")
    .update(`clover|${authHeader ?? ""}|${rawBody}`)
    .digest("hex")
    .slice(0, 48);
}

/**
 * POST /api/webhooks/clover
 *
 * 400 invalid JSON (Clover must not retry a body that can never parse).
 * 401 missing or wrong X-Clover-Auth.
 * 500 server fault (secret not configured, Inngest down, anything unexpected). Clover
 *     retries a 5xx, and the event id below makes that retry idempotent.
 *
 * Phase 0 ringfence: authenticated deliveries are persisted to `incoming_webhooks`
 * (source `clover`). Payment CREATE / UPDATE (void check) and refund `R:` CREATE / UPDATE
 * events dispatch only for merchants on the `CLOVER_ALLOWED_MERCHANT_IDS` / `CLOVER_MERCHANT_ID`
 * allowlist (fail-closed when unset).
 */
async function handle(req: Request): Promise<Response> {
  const rawBody = await req.text();

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch (error) {
    const ref = logError("clover-webhook-invalid-json", error, { status: 400 });
    return NextResponse.json({ error: "Invalid JSON", ref }, { status: 400 });
  }
  if (!isRecord(body)) {
    logStructured("warn", "clover-webhook-invalid-body", { status: 400 });
    return NextResponse.json({ error: "Invalid body" }, { status: 400 });
  }

  // Clover setup verification ping. Logged once so the developer can finish subscribing.
  if (
    typeof body.verificationCode === "string" &&
    body.verificationCode.length > 0
  ) {
    logStructured("info", "clover-webhook-verification-code", {
      verificationCode: body.verificationCode,
    });
    return NextResponse.json({ success: true }, { status: 200 });
  }

  const secret = process.env.CLOVER_WEBHOOK_SECRET?.trim();
  if (!secret) {
    logStructured("error", "clover-webhook-secret-missing", { status: 500 });
    return NextResponse.json(
      { error: "Webhook not configured" },
      { status: 500 },
    );
  }
  const authHeader = req.headers.get("x-clover-auth");
  if (!secretsMatch(authHeader, secret)) {
    logStructured("warn", "clover-webhook-unauthorized", { status: 401 });
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const auditKey = deliveryAuditKey(rawBody, authHeader);
  const auditOutcome = await insertIncomingWebhookOnce({
    source: "clover",
    eventName: "clover.webhook",
    idempotencyKey: auditKey,
    payload: body,
    status: "received",
  });
  if (auditOutcome === "duplicate") {
    logStructured("info", "clover-webhook-duplicate", { auditKey });
    return NextResponse.json(
      { success: true, duplicate: true },
      { status: 200 },
    );
  }

  try {
    const merchants = body.merchants;
    if (!isRecord(merchants)) {
      // Authenticated but not a payment notification: acknowledge and ignore.
      await updateIncomingWebhookStatus(auditKey, "processed");
      return NextResponse.json(
        { success: true, ignored: true },
        { status: 200 },
      );
    }

    const eventsToDispatch: Array<
      | {
          id: string;
          name: typeof CLOVER_PAYMENT_CREATED_EVENT;
          data: { merchantId: string; paymentId: string };
        }
      | {
          id: string;
          name: typeof CLOVER_PAYMENT_UPDATED_EVENT;
          data: { merchantId: string; paymentId: string };
        }
      | {
          id: string;
          name: typeof CLOVER_REFUND_EVENT;
          data: { merchantId: string; refundId: string };
        }
    > = [];
    let rejectedMerchants = 0;

    for (const [merchantId, events] of Object.entries(merchants)) {
      if (!Array.isArray(events)) continue;
      if (!isCloverMerchantAllowed(merchantId)) {
        rejectedMerchants += 1;
        logStructured("warn", "clover-webhook-merchant-rejected", {
          merchantId,
          reason: "not_on_allowlist",
        });
        continue;
      }
      for (const raw of events as CloverEvent[]) {
        if (!isRecord(raw)) {
          logStructured("warn", "clover-webhook-skipped-event", {
            reason: "not_object",
          });
          continue;
        }
        const objectId = typeof raw.objectId === "string" ? raw.objectId : "";
        if (raw.type === "CREATE" && objectId.startsWith("P:")) {
          eventsToDispatch.push({
            // Inngest dedupes on id, so a Clover retry after a 5xx cannot double-post.
            id: `clover:${merchantId}:${objectId}`,
            name: CLOVER_PAYMENT_CREATED_EVENT,
            data: { merchantId, paymentId: objectId },
          });
        } else if (raw.type === "UPDATE" && objectId.startsWith("P:")) {
          // Clover's webhook carries no payment result: the worker re-reads the payment and only
          // reverses when `result === "VOIDED"` (CLV-RFD-<paymentId> DocNumber keeps it once).
          // Prefer Clover `ts`; if absent, hash the event so a tip UPDATE and a later VOIDED
          // UPDATE never collapse onto one Inngest id (retries of the same body still dedupe).
          const ts =
            typeof raw.ts === "number" || typeof raw.ts === "string"
              ? String(raw.ts).trim()
              : "";
          const updateToken =
            ts ||
            createHash("sha256")
              .update(JSON.stringify(raw))
              .digest("hex")
              .slice(0, 12);
          eventsToDispatch.push({
            id: `clover:${merchantId}:${objectId}:UPDATE:${updateToken}`,
            name: CLOVER_PAYMENT_UPDATED_EVENT,
            data: { merchantId, paymentId: objectId },
          });
        } else if (
          (raw.type === "CREATE" || raw.type === "UPDATE") &&
          objectId.startsWith("R:")
        ) {
          eventsToDispatch.push({
            // CREATE and UPDATE share one id: a refund is reversed once.
            id: `clover:${merchantId}:${objectId}`,
            name: CLOVER_REFUND_EVENT,
            data: { merchantId, refundId: objectId },
          });
        }
      }
    }

    if (eventsToDispatch.length > 0) {
      await inngest.send(eventsToDispatch);
      logStructured("info", "clover-webhook-dispatched", {
        count: eventsToDispatch.length,
        rejectedMerchants,
      });
    } else if (rejectedMerchants > 0) {
      logStructured("info", "clover-webhook-allowlist-blocked", {
        rejectedMerchants,
      });
    }

    await updateIncomingWebhookStatus(auditKey, "processed");
    return NextResponse.json(
      {
        success: true,
        dispatched: eventsToDispatch.length,
        rejectedMerchants,
      },
      { status: 200 },
    );
  } catch (error) {
    await updateIncomingWebhookStatus(
      auditKey,
      "failed",
      error instanceof Error ? error.name : "clover_webhook_failed",
    );
    throw error;
  }
}

export async function POST(req: Request) {
  try {
    return await handle(req);
  } catch (error) {
    const ref = logError("clover-webhook-failed", error, { status: 500 });
    return NextResponse.json({ error: "internal_error", ref }, { status: 500 });
  }
}

/**
 * POST /api/webhooks/woocommerce
 *
 * Roadmap step 6 (FINAL_INTEGRATION_ROADMAP.md, GOVERNANCE.md): paid WooCommerce orders enter the
 * hub here. This SUPERSEDES the earlier 410 "retired" stub described in
 * docs/MDM_MASTER_BLUEPRINT.md Phase 0.
 *
 * The route is a thin, fast ingress:
 *   verify -> structural parse -> classify -> (paid: baseline decision) -> validate against the
 *   live hub DB -> audit -> enqueue.
 * It performs NO Katana, QBO or Clover I/O. The Inngest function `process-woocommerce-order`
 * (src/inngest/woo-order.ts) does the heavy work behind ORDER_PIPELINE_MODE (default `log`,
 * i.e. a dry run) and LEDGER_PIPELINE_MODE (default `log`).
 *
 * Phase B1: SKU authority is the hub database (sku-resolver.ts), not a static dictionary. The
 * only accepted finish keys are fabric / powder_coat / frame (finish-keys.ts). A paid order that
 * changes after its first paid delivery was processed is quarantined as `post_payment_edit` and
 * alerted, never reprocessed (paid-baseline.ts).
 *
 * Non-2xx is reserved for: missing secret (503), bad signature (401), unparseable JSON (400)
 * and a persistence/enqueue failure (500). WooCommerce disables a webhook after repeated
 * non-2xx deliveries, so a validation problem is quarantined and acknowledged (202).
 */
import { NextResponse } from "next/server";
import { inngest } from "@/inngest/client";
import { sendOhCrapAlert } from "@/server/alerts/oh-crap";
import { getOrderPipelineMode } from "@/server/pipeline/mode";
import { sagaStore } from "@/server/sre/saga-store";
import {
  insertIncomingWebhookOnce,
  updateIncomingWebhookStatus,
} from "@/server/webhooks/incoming-log";
import {
  isWooPingBody,
  verifyWooWebhookSignature,
  WOO_ACCEPTED_TOPICS,
  WOO_DELIVERY_KEY_FIELD,
  WOO_ORDER_EVENT,
  WOO_ORDER_REVERSAL_EVENT,
  WOO_SAGA_TYPE,
  wooDeliveryKey,
  wooEventId,
  wooReversalEventId,
} from "@/server/woocommerce/ingress";
import {
  claimWooOrderSaga,
  claimWooReversal,
  classifyWooReversal,
  fp16Of,
  markWooClaimEnqueued,
  markWooReversalEnqueued,
  type WooReversalClassification,
} from "@/server/woocommerce/order-saga-claim";
import { readCutoverWatermark } from "@/server/woocommerce/pull-reconciler-policy";
import {
  formatQuarantineAlert,
  parseWooOrderWebhook,
  type SkuIngressIssue,
} from "@/server/woocommerce/ingress.schema";
import { classifyWooOrder } from "@/server/woocommerce/order-state";
import { fingerprintWooOrder } from "@/server/woocommerce/order-fingerprint";
import {
  decidePaidDelivery,
  markBaselineEnqueued,
} from "@/server/woocommerce/paid-baseline";
import {
  quarantineOnce,
  resolvePendingReviewForOrder,
} from "@/server/woocommerce/quarantine-store";
import { hubResolveDeps, resolveWooOrder } from "@/server/woocommerce/sku-resolver";
import {
  assertPennyExactOrderBalance,
  buildQboTaxPassthroughPayload,
  extractTaxJarTelemetry,
} from "@/server/woocommerce/taxjar-passthrough";
import {
  getCachedWooCredentialsOverride,
  hydrateWooConnectionFromDb,
  normalizeWooHostname,
} from "@/server/woocommerce/woo-credentials-store";
import {
  detectTestOrderMarkers,
  recordTestOrderAuditOnce,
  WOO_TEST_ORDER_EVENT_FIELD,
  type TestOrderDetection,
} from "@/server/woocommerce/test-order-markers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function logRoute(level: "log" | "error", tag: string, fields: Record<string, unknown>): void {
  // Never include the secret, the signature or the order payload (PII).
  console[level](JSON.stringify({ tag, route: "woocommerce-webhook", ...fields }));
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error";
}

function readOrderId(parsedJson: unknown): string | null {
  if (!parsedJson || typeof parsedJson !== "object") return null;
  const id = (parsedJson as { id?: unknown }).id;
  if (typeof id === "number" && Number.isFinite(id)) return String(id);
  if (typeof id === "string" && id.trim()) return id.trim();
  return null;
}

/**
 * Woo occasionally delivers a WP REST error JSON body (e.g. `woocommerce_rest_cannot_view`)
 * instead of the order resource — often when HPOS/REST payload generation lacks read caps.
 * That is NOT a valid order: answering 202 quarantines forever and Woo stops retrying.
 * Return 500 so delivery retries after the store-side credential/capability fix.
 */
export function isWooRestErrorEnvelope(payload: unknown): boolean {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  const code = (payload as { code?: unknown }).code;
  return typeof code === "string" && /^woocommerce_rest_/i.test(code.trim());
}

function paidAtOrNull(raw: unknown): Date | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function resolutionPathFor(externalId: string): string {
  return `/admin/quarantine?source=woocommerce&externalId=${encodeURIComponent(externalId)}`;
}

async function alertBestEffort(input: Parameters<typeof sendOhCrapAlert>[0]): Promise<void> {
  // The order is already persisted; an undeliverable alert must not turn a good delivery into a
  // non-2xx. It is logged loudly instead.
  try {
    const result = await sendOhCrapAlert(input);
    if (!result.ok) {
      logRoute("error", "woo-route-alert-undelivered", {
        externalId: input.externalId,
        reason: input.reason,
        error: result.error,
      });
    }
  } catch (error) {
    logRoute("error", "woo-route-alert-undelivered", {
      externalId: input.externalId,
      reason: input.reason,
      error: errorText(error),
    });
  }
}

/** The audit row is bookkeeping once the real outcome is persisted: a failure is logged, not fatal. */
async function markAudit(
  deliveryKey: string,
  orderId: string,
  status: "processed" | "failed",
  message: string,
): Promise<void> {
  try {
    await updateIncomingWebhookStatus(deliveryKey, status, message);
  } catch (error) {
    logRoute("error", "woo-audit-mark-failed", { orderId, status, error: errorText(error) });
  }
}

/**
 * Surface test-order markers in portal_audit_log once per Woo order.
 * Never skips signature / SKU resolution — call after parse, best-effort on write failure.
 */
async function noteTestOrderIfMarked(input: {
  orderId: string;
  detection: TestOrderDetection;
  topic: string;
  deliveryKey: string;
  orderClass: string;
}): Promise<{ noted: boolean; created: boolean }> {
  if (!input.detection.isTestOrder) return { noted: false, created: false };
  try {
    const result = await recordTestOrderAuditOnce({
      wooOrderId: input.orderId,
      detection: input.detection,
      topic: input.topic,
      deliveryKey: input.deliveryKey,
      orderClass: input.orderClass,
    });
    logRoute("log", "woo-test-order-marked", {
      orderId: input.orderId,
      created: result.created,
      markers: input.detection.markers.map((m) => m.label),
    });
    return { noted: true, created: result.created };
  } catch (error) {
    logRoute("error", "woo-test-order-audit-failed", {
      orderId: input.orderId,
      error: errorText(error),
    });
    return { noted: false, created: false };
  }
}

/** Only attach test-order fields when marked — keeps non-test response contracts stable. */
function testOrderResponseFields(
  detection: TestOrderDetection,
  note: { created: boolean },
): Record<string, unknown> {
  if (!detection.isTestOrder) return {};
  return {
    isTestOrder: true,
    testOrderBadge: detection.badgeLabel,
    testOrderAuditCreated: note.created,
  };
}

/** Persist a `pending_review` quarantine row, alert once, and answer 202. */
async function quarantineInvalid(input: {
  externalId: string;
  rawPayload: unknown;
  issues: SkuIngressIssue[];
}): Promise<NextResponse> {
  let result: Awaited<ReturnType<typeof quarantineOnce>>;
  try {
    // Persist BEFORE alerting so the order is never lost on the floor.
    result = await quarantineOnce({ ...input, status: "pending_review" });
  } catch (error) {
    logRoute("error", "woo-quarantine-persist-failed", {
      externalId: input.externalId,
      error: errorText(error),
    });
    return NextResponse.json({ error: "persistence_failed" }, { status: 500 });
  }
  if (result === "inserted") {
    await alertBestEffort({
      reason: "validation_failed",
      source: "woocommerce",
      externalId: input.externalId,
      message: formatQuarantineAlert({ orderId: input.externalId, issues: input.issues }),
      resolutionPath: resolutionPathFor(input.externalId),
    });
  }
  return NextResponse.json({ accepted: true, quarantined: true }, { status: 202 });
}

/**
 * Packet 2.2: claim the reversal under the order's xact lock and hand it to
 * `process-woocommerce-order-reversal`. Throws on persistence / enqueue failure (caller 500s so
 * Woo redelivers; the claim stays `claimed` and is re-sent).
 */
async function dispatchReversal(input: {
  orderId: string;
  orderIdRaw: number | string;
  reversal: WooReversalClassification;
}): Promise<{ dispatched: boolean; fulfillClaimed: boolean; tombstoned: boolean }> {
  const claim = await claimWooReversal({ wooOrderId: input.orderId, reversalKey: input.reversal.reversalKey });
  if (claim.dispatch) {
    await inngest.send({
      id: wooReversalEventId(input.reversal.reversalKey),
      name: WOO_ORDER_REVERSAL_EVENT,
      data: {
        id: input.orderIdRaw,
        kind: input.reversal.kind,
        reversalKey: input.reversal.reversalKey,
        refundIds: input.reversal.refundIds,
      },
    });
    try {
      await markWooReversalEnqueued(input.reversal.reversalKey);
    } catch (error) {
      logRoute("error", "woo-reversal-enqueue-mark-failed", { orderId: input.orderId, error: errorText(error) });
    }
  }
  return { dispatched: claim.dispatch, fulfillClaimed: claim.fulfillClaimed, tombstoned: claim.tombstoned === true };
}

/** A paid order whose manufacturing lines changed after the first paid run: quarantine, never rebuild. */
async function quarantinePostPaymentEdit(input: {
  order: unknown;
  orderId: string;
  deliveryKey: string;
  fingerprint: string;
  extra: Record<string, unknown>;
}): Promise<NextResponse> {
  const { orderId, deliveryKey } = input;
  const issues: SkuIngressIssue[] = [
    {
      path: "(order)",
      message:
        "Order changed after payment (line items, finishes, shipping address, or customer). The paid order is already in the pipeline and is NOT reprocessed. Review by hand.",
    },
    { path: "(fingerprint)", message: input.fingerprint },
  ];
  let result: Awaited<ReturnType<typeof quarantineOnce>>;
  try {
    result = await quarantineOnce({
      externalId: orderId,
      rawPayload: input.order,
      issues,
      status: "post_payment_edit",
    });
  } catch (error) {
    logRoute("error", "woo-quarantine-persist-failed", { orderId, error: errorText(error) });
    return NextResponse.json({ error: "persistence_failed" }, { status: 500 });
  }
  if (result !== "unchanged") {
    await alertBestEffort({
      reason: "unknown",
      source: "woocommerce",
      externalId: orderId,
      message: `WooCommerce order ${orderId} was edited AFTER payment. Katana was NOT updated and the order was NOT reprocessed. Compare the edit against the Katana sales order by hand.`,
      resolutionPath: resolutionPathFor(orderId),
    });
  }
  await markAudit(deliveryKey, orderId, "processed", `Order ${orderId}: post-payment edit quarantined.`);
  return NextResponse.json(
    {
      accepted: true,
      quarantined: true,
      reason: "post_payment_edit",
      ...input.extra,
    },
    { status: 202 },
  );
}

export async function POST(req: Request) {
  const rawBody = await req.text();

  const secret = process.env.WOOCOMMERCE_WEBHOOK_SECRET;
  if (!secret?.trim()) {
    logRoute("error", "woo-webhook-not-configured", {
      message: "WOOCOMMERCE_WEBHOOK_SECRET is not set; deliveries are refused.",
    });
    return NextResponse.json({ error: "webhook_not_configured" }, { status: 503 });
  }

  // WooCommerce WC_Webhook::deliver_ping() POSTs an UNSIGNED form body
  // `webhook_id=<digits>` when an admin saves a webhook. Accept ONLY that exact
  // ping shape BEFORE HMAC — zero DB writes, zero Inngest events.
  if (isWooPingBody(rawBody)) {
    return NextResponse.json({ ok: true, ping: true }, { status: 200 });
  }

  if (!verifyWooWebhookSignature(rawBody, req.headers.get("x-wc-webhook-signature"), secret)) {
    logRoute("error", "woo-webhook-invalid-signature", {
      deliveryId: req.headers.get("x-wc-webhook-delivery-id") ?? null,
    });
    return NextResponse.json({ error: "invalid_signature" }, { status: 401 });
  }

  // P0-7 Cutover Guard: validate x-wc-webhook-source against the active connected store host
  // so old staging deliveries (or headerless spoofs) never mutate Hub when a store host is pinned.
  const sourceHost = normalizeWooHostname(req.headers.get("x-wc-webhook-source"));
  const enforceRequiredHeader =
    process.env.VITEST !== "true" || process.env.WOO_ENFORCE_WEBHOOK_SOURCE_HOST === "1";
  if (sourceHost || enforceRequiredHeader) {
    try {
      await hydrateWooConnectionFromDb();
    } catch {
      // soft in DB-free unit test environments
    }
    const activeStoreHost = normalizeWooHostname(
      getCachedWooCredentialsOverride()?.baseUrl || process.env.WOOCOMMERCE_URL || "",
    );
    if (activeStoreHost && (!sourceHost || sourceHost !== activeStoreHost)) {
      logRoute("error", "woo-webhook-source-mismatch", {
        sourceHost: sourceHost || null,
        expectedHost: activeStoreHost,
        deliveryId: req.headers.get("x-wc-webhook-delivery-id") ?? null,
      });
      return NextResponse.json(
        { error: "source_host_mismatch", sourceHost: sourceHost || null, expectedHost: activeStoreHost },
        { status: 403 },
      );
    }
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    return NextResponse.json(
      { errors: [{ path: "(root)", message: "Body must be valid JSON" }] },
      { status: 400 },
    );
  }

  // Store-side REST failure posed as a webhook body (HMAC may still verify). Never 202/
  // quarantine these — Woo must retry after credentials/caps are fixed.
  if (isWooRestErrorEnvelope(parsedJson)) {
    const code =
      typeof (parsedJson as { code?: unknown }).code === "string"
        ? (parsedJson as { code: string }).code.trim()
        : null;
    logRoute("error", "woo-webhook-rest-error-envelope", {
      code,
      deliveryId: req.headers.get("x-wc-webhook-delivery-id") ?? null,
      topic: req.headers.get("x-wc-webhook-topic") ?? null,
    });
    return NextResponse.json(
      { error: "woo_rest_error_envelope", code },
      { status: 500 },
    );
  }

  const topic = req.headers.get("x-wc-webhook-topic")?.trim() ?? "";
  if (!WOO_ACCEPTED_TOPICS.has(topic)) {
    return NextResponse.json({ ignored: true, reason: "topic" }, { status: 200 });
  }

  const deliveryKey = wooDeliveryKey(req.headers, rawBody);
  const parsed = parseWooOrderWebhook(parsedJson);

  if (!parsed.ok) {
    // Classify non-paid draft / cancelled / failed orders with empty line_items BEFORE
    // quarantining so abandoned Woo Blocks checkout-draft webhooks do not alert ops.
    if (parsedJson && typeof parsedJson === "object") {
      const rec = parsedJson as {
        status?: unknown;
        date_paid?: unknown;
        line_items?: unknown;
      };
      const rawStatus = typeof rec.status === "string" ? rec.status.trim().toLowerCase() : "";
      const rawLineItems = rec.line_items;
      const isEmptyLines = !Array.isArray(rawLineItems) || rawLineItems.length === 0;
      const nonPaidEmptyStatuses = new Set([
        "checkout-draft",
        "draft",
        "auto-draft",
        "cancelled",
        "failed",
        "trash",
      ]);
      const preClass = classifyWooOrder(rec);
      if (isEmptyLines && preClass !== "paid" && preClass !== "terminal_after_paid_needs_human" && nonPaidEmptyStatuses.has(rawStatus)) {
        return NextResponse.json(
          { accepted: true, ignored: true, reason: "non_paid_empty_order", status: rawStatus },
          { status: 200 },
        );
      }
    }
    const externalId = readOrderId(parsedJson) ?? deliveryKey;
    return quarantineInvalid({ externalId, rawPayload: parsedJson, issues: parsed.issues });
  }

  const order = parsed.data;
  const orderId = String(order.id);
  const orderClass = classifyWooOrder(order);
  // Marker detection never skips HMAC (already verified) or SKU/floor resolution below.
  const testOrder = detectTestOrderMarkers(order);
  const rawStatus = typeof order.status === "string" ? order.status.trim().toLowerCase() : "";
  // `pending` (abandoned Klarna / 3DS) and `on-hold` (unsettled ACH / BACS / cheque) never
  // dispatch, even when Woo stamped `date_paid`: Katana waits for `processing`.
  const unsettled = rawStatus === "pending" || rawStatus === "on-hold";
  const reversal = classifyWooReversal(order);
  const prelaunchDenylisted = readCutoverWatermark().denylist.has(Number(orderId));

  // A cancelled/refunded/failed order whose saga already exists was paid at some point, even if
  // the payload no longer says so. That is a human case, never an automatic Katana delete.
  let terminalAfterPaid = orderClass === "terminal_after_paid_needs_human";
  if (orderClass === "terminal_unpaid") {
    try {
      terminalAfterPaid = (await sagaStore.get(WOO_SAGA_TYPE, orderId)) !== null;
    } catch (error) {
      logRoute("error", "woo-saga-lookup-failed", { orderId, error: errorText(error) });
      return NextResponse.json({ error: "persistence_failed" }, { status: 500 });
    }
  }

  const isPaid = orderClass === "paid" && !unsettled;
  let audit: "inserted" | "duplicate";
  try {
    audit = await insertIncomingWebhookOnce({
      source: "woocommerce",
      eventName: topic,
      idempotencyKey: deliveryKey,
      payload: order,
      status: isPaid ? "received" : "processed",
      errorMessage: isPaid
        ? undefined
        : terminalAfterPaid
          ? `Order ${orderId} is ${String(order.status)} after payment; reversal matrix + human review.`
          : `Order ${orderId} is ${unsettled ? "unsettled" : orderClass} (${String(order.status)}); no Katana work.`,
    });
  } catch (error) {
    logRoute("error", "woo-audit-persist-failed", { orderId, error: errorText(error) });
    return NextResponse.json({ error: "persistence_failed" }, { status: 500 });
  }

  const testOrderNote = await noteTestOrderIfMarked({
    orderId,
    detection: testOrder,
    topic,
    deliveryKey,
    orderClass,
  });

  if (terminalAfterPaid) {
    // Packet 2.2: NOT_STARTED -> safe cancel; IN_PROGRESS / DONE -> STOP WORK hold + dlq_events.
    // The reversal leg decides from LIVE Katana state; this route never touches Katana.
    let reversalOutcome: Awaited<ReturnType<typeof dispatchReversal>> | null = null;
    if (reversal && !prelaunchDenylisted) {
      try {
        reversalOutcome = await dispatchReversal({ orderId, orderIdRaw: order.id, reversal });
      } catch (error) {
        logRoute("error", "woo-reversal-dispatch-failed", { orderId, error: errorText(error) });
        return NextResponse.json({ error: "persistence_failed" }, { status: 500 });
      }
    }
    if (audit === "inserted") {
      await alertBestEffort({
        reason: "unknown",
        source: "woocommerce",
        externalId: orderId,
        message: `WooCommerce order ${orderId}: paid order changed to ${String(order.status)}, manual review. Katana order NOT touched by this webhook (never deleted); reversal leg ${reversalOutcome?.dispatched ? "dispatched" : "not dispatched"}.`,
        resolutionPath: resolutionPathFor(orderId),
      });
    }
    return NextResponse.json(
      {
        accepted: true,
        needsHuman: true,
        ...(reversal ? { reversal: reversal.kind, reversalDispatched: reversalOutcome?.dispatched === true } : {}),
        ...testOrderResponseFields(testOrder, testOrderNote),
      },
      { status: 200 },
    );
  }

  if (orderClass === "terminal_unpaid") {
    return NextResponse.json(
      {
        accepted: true,
        ignored: true,
        reason: "terminal_unpaid",
        ...testOrderResponseFields(testOrder, testOrderNote),
      },
      { status: 200 },
    );
  }

  if (orderClass === "awaiting_payment" || unsettled) {
    // Validate early so a bad SKU or finish is visible before the customer pays. A valid order
    // resolves this quarantine row when the paid delivery arrives.
    let early: Awaited<ReturnType<typeof resolveWooOrder>>;
    try {
      early = await resolveWooOrder(order, hubResolveDeps(), { requireKatanaIds: false });
    } catch (error) {
      logRoute("error", "woo-resolve-failed", { orderId, error: errorText(error) });
      return NextResponse.json({ error: "persistence_failed" }, { status: 500 });
    }
    if (!early.ok) {
      return quarantineInvalid({ externalId: orderId, rawPayload: order, issues: early.issues });
    }
    if (rawStatus === "pending") {
      return NextResponse.json(
        {
          accepted: true,
          ignored: true,
          reason: "ignored_pending",
          ...testOrderResponseFields(testOrder, testOrderNote),
        },
        { status: 200 },
      );
    }
    if (rawStatus === "on-hold") {
      return NextResponse.json(
        {
          accepted: true,
          held: true,
          reason: "on_hold_unsettled",
          ...testOrderResponseFields(testOrder, testOrderNote),
        },
        { status: 200 },
      );
    }
    return NextResponse.json(
      {
        accepted: true,
        awaiting_payment: true,
        ...testOrderResponseFields(testOrder, testOrderNote),
      },
      { status: 200 },
    );
  }

  // ---- Paid ------------------------------------------------------------------------------
  // Look-Ahead 3.2 lock 1: historical pre-launch orders never enter the live pipeline.
  if (prelaunchDenylisted) {
    await markAudit(deliveryKey, orderId, "processed", `Order ${orderId}: pre-launch denylist tombstone; no pipeline work.`);
    return NextResponse.json(
      {
        accepted: true,
        ignored: true,
        reason: "prelaunch_tombstone",
        ...testOrderResponseFields(testOrder, testOrderNote),
      },
      { status: 200 },
    );
  }

  // Packet 2.2 partial `shop_order_refund` on a processing order: hand to the reversal leg. An
  // order already in the pipeline stops here; one that never dispatched continues below.
  if (reversal?.kind === "partial_refund") {
    let outcome: Awaited<ReturnType<typeof dispatchReversal>>;
    try {
      outcome = await dispatchReversal({ orderId, orderIdRaw: order.id, reversal });
    } catch (error) {
      logRoute("error", "woo-reversal-dispatch-failed", { orderId, error: errorText(error) });
      return NextResponse.json({ error: "persistence_failed" }, { status: 500 });
    }
    if (outcome.fulfillClaimed || outcome.tombstoned) {
      await markAudit(deliveryKey, orderId, "processed", `Order ${orderId}: partial refund routed to the reversal leg.`);
      return NextResponse.json(
        {
          accepted: true,
          reversal: "partial_refund",
          reversalDispatched: outcome.dispatched,
          ...testOrderResponseFields(testOrder, testOrderNote),
        },
        { status: 200 },
      );
    }
  }

  const fingerprint = fingerprintWooOrder(order);
  let decision: Awaited<ReturnType<typeof decidePaidDelivery>>;
  try {
    decision = await decidePaidDelivery({
      orderId,
      deliveryKey,
      fingerprint,
      topic,
      storeHost: sourceHost,
    });
  } catch (error) {
    logRoute("error", "woo-baseline-failed", { orderId, error: errorText(error) });
    return NextResponse.json({ error: "persistence_failed" }, { status: 500 });
  }

  if (decision.kind === "unchanged") {
    await markAudit(
      deliveryKey,
      orderId,
      "processed",
      `Order ${orderId}: no manufacturing change since the paid delivery; acknowledged.`,
    );
    return NextResponse.json(
      {
        accepted: true,
        unchanged: true,
        ...testOrderResponseFields(testOrder, testOrderNote),
      },
      { status: 200 },
    );
  }

  if (decision.kind === "edited") {
    return quarantinePostPaymentEdit({
      order,
      orderId,
      deliveryKey,
      fingerprint,
      extra: testOrderResponseFields(testOrder, testOrderNote),
    });
  }

  // first | redelivery: validate against the live hub database before enqueueing.
  let resolution: Awaited<ReturnType<typeof resolveWooOrder>>;
  try {
    resolution = await resolveWooOrder(order, hubResolveDeps(), { requireKatanaIds: false });
  } catch (error) {
    logRoute("error", "woo-resolve-failed", { orderId, error: errorText(error) });
    return NextResponse.json({ error: "persistence_failed" }, { status: 500 });
  }
  if (!resolution.ok) {
    const response = await quarantineInvalid({
      externalId: orderId,
      rawPayload: order,
      issues: resolution.issues,
    });
    if (response.status === 202) {
      await markAudit(deliveryKey, orderId, "failed", `Order ${orderId} quarantined: validation failed.`);
    }
    return response;
  }

  // TaxJar + shipping telemetry: extract exact Woo taxes for QBO pass-through (never recalculate).
  const taxjarTelemetry = extractTaxJarTelemetry(order);
  const taxBalance = assertPennyExactOrderBalance(taxjarTelemetry);
  const qboTaxPassthrough = buildQboTaxPassthroughPayload(taxjarTelemetry);
  logRoute("log", "woo-taxjar-telemetry", {
    orderId,
    cart_tax: taxjarTelemetry.cart_tax,
    shipping_tax: taxjarTelemetry.shipping_tax,
    shipping_total: taxjarTelemetry.shipping_total,
    total_tax: taxjarTelemetry.total_tax,
    balanceOk: taxBalance.ok,
    quoteId: taxjarTelemetry.shipping_lines[0]?.quote_id ?? null,
    rateSource: taxjarTelemetry.shipping_lines[0]?.rate_source ?? null,
  });

  // Look-Ahead 3.1: zero-DDL atomic claim + paid line fingerprint under
  // pg_advisory_xact_lock(77410, id). Non-live claims stay PENDING (replayable after the flip).
  let claim: Awaited<ReturnType<typeof claimWooOrderSaga>>;
  try {
    claim = await claimWooOrderSaga({
      wooOrderId: orderId,
      fp16: fp16Of(order),
      live: getOrderPipelineMode() === "live",
      paidAt: paidAtOrNull(order.date_paid),
    });
  } catch (error) {
    logRoute("error", "woo-claim-failed", { orderId, error: errorText(error) });
    return NextResponse.json({ error: "persistence_failed" }, { status: 500 });
  }
  if (claim.kind === "POST_PAYMENT_MUTATION_HOLD") {
    return quarantinePostPaymentEdit({
      order,
      orderId,
      deliveryKey,
      fingerprint: `${fingerprint} (paid line fp ${fp16Of(order)} vs ${claim.knownFpKeys.join(",")})`,
      extra: testOrderResponseFields(testOrder, testOrderNote),
    });
  }
  if (claim.kind === "TOMBSTONED_NOOP" || claim.kind === "DEDUPLICATED_NOOP") {
    const reason = claim.kind === "TOMBSTONED_NOOP" ? "prelaunch_tombstone" : claim.reason;
    await markAudit(deliveryKey, orderId, "processed", `Order ${orderId}: claim ${reason}; not re-dispatched.`);
    return NextResponse.json(
      {
        accepted: true,
        deduplicated: true,
        reason,
        ...testOrderResponseFields(testOrder, testOrderNote),
      },
      { status: 200 },
    );
  }

  // ALWAYS send, even when the audit row was a duplicate: Inngest dedupes by event id, so a
  // re-send is free, whereas short-circuiting would lose the order whenever the first delivery
  // inserted the row and `inngest.send` then failed.
  try {
    await inngest.send({
      id: wooEventId(order),
      name: WOO_ORDER_EVENT,
      data: {
        ...order,
        [WOO_DELIVERY_KEY_FIELD]: deliveryKey,
        _ccpatio_taxjar: taxjarTelemetry,
        _ccpatio_qbo_tax_passthrough: qboTaxPassthrough,
        [WOO_TEST_ORDER_EVENT_FIELD]: testOrder.isTestOrder
          ? {
              isTestOrder: true,
              fullWriteThrough: testOrder.fullWriteThrough,
              badgeLabel: testOrder.badgeLabel,
              markers: testOrder.markers,
              auditCreated: testOrderNote.created,
            }
          : { isTestOrder: false, fullWriteThrough: false },
      },
      meta: {
        sessions: {
          order_id: String(order.id),
        },
      },
    });
  } catch (error) {
    const message = `inngest.send failed: ${errorText(error)}`;
    logRoute("error", "woo-enqueue-failed", { orderId, error: message });
    await markAudit(deliveryKey, orderId, "failed", message);
    return NextResponse.json({ error: "enqueue_failed" }, { status: 500 });
  }

  try {
    await markWooClaimEnqueued(orderId);
  } catch (error) {
    // The claim stays `claimed`: the next redelivery re-sends (Inngest dedupes the event id).
    logRoute("error", "woo-claim-enqueue-mark-failed", { orderId, error: errorText(error) });
  }

  try {
    await markBaselineEnqueued({
      orderId,
      deliveryKey,
      fingerprint,
      storeHost: sourceHost,
      penny: {
        pennyBalanceOk: taxBalance.ok,
        expectedTotal: taxBalance.expectedTotal,
        actualTotal: taxBalance.actualTotal,
        delta: taxBalance.delta,
        feeLinesTotal: taxjarTelemetry.fee_lines_total,
      },
    });
  } catch (error) {
    // The event is queued (Inngest dedupes a re-send). A 500 makes Woo redeliver, which re-pins
    // the baseline; answering 2xx here would leave an edit undetectable.
    logRoute("error", "woo-baseline-pin-failed", { orderId, error: errorText(error) });
    return NextResponse.json({ error: "persistence_failed" }, { status: 500 });
  }

  try {
    await resolvePendingReviewForOrder(orderId);
  } catch (error) {
    // The order is accepted and queued; a stale review row is cosmetic and visible in the log.
    logRoute("error", "woo-quarantine-autoresolve-failed", { orderId, error: errorText(error) });
  }

  return NextResponse.json(
    {
      accepted: true,
      orderId: order.id,
      pipelineMode: getOrderPipelineMode(),
      ...testOrderResponseFields(testOrder, testOrderNote),
    },
    { status: 202 },
  );
}

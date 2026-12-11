/**
 * Phase 10 Task 7 — `process-woocommerce-order`: the paid-order saga (roadmap step 6).
 *
 * Everything routes through the Phase 9 SRE primitives:
 *   - global DLQ (src/inngest/dlq.ts) is the ONLY alert authority; there is NO `onFailure`
 *     alert here, so one exhausted run produces exactly one `dlq_events` row and one alert,
 *   - `KATANA_TENANT_CONCURRENCY` + `runKatanaStep`/`katanaFetch` (shared 1 req/s bucket),
 *   - the saga ledger (`saga_runs`) and `planCompensation` (never a delete for a paid order).
 *
 * Gates (both default to `log`, fail closed, evaluated at RUNTIME, never at import):
 *   - ORDER_PIPELINE_MODE: only `live` may touch Katana. `log`/`approve` = dry run, zero
 *     Katana calls, saga left PENDING/`dry_run_logged` so the order is still processable after
 *     the live flip (replay tooling is roadmap step 9, out of scope).
 *   - Ledger: see ledger-leg.ts (follows the ORDER_PIPELINE_MODE master since PR #13.1).
 *
 * The Stripe fee (Entry 2) fans out via `step.sendEvent("fanout-stripe-fee")` to
 * `woo-stripe-fee.ts`; this saga never sleeps waiting for Stripe's balance transaction.
 */
import { createHash } from "node:crypto";
import { NonRetriableError } from "inngest";
import { inngest } from "@/inngest/client";
import { recordDlqEvent } from "@/inngest/dlq";
import { runKatanaStep } from "@/inngest/katana-step";
import {
  KatanaApiError,
  mapWooOrderToKatanaSalesOrder,
  readRowAttribute,
  WOO_LINE_KEY_ATTRIBUTE,
  type KatanaSalesOrderPayload,
} from "@/lib/katana";
import { sendOhCrapAlert } from "@/server/alerts/oh-crap";
import { WEB_ALUMINUM_ONLY_STAMP } from "@/server/ecommerce/alu10-pricing";
import { MET_ALUM_SKU } from "@/server/woocommerce/finish-keys";
import {
  extractSelectedAddonChoices,
  wooLineKey,
} from "@/server/woocommerce/line-specs";
import {
  readWooFulfillClaim,
  setWooFulfillClaimStatus,
  WOO_ORDER_DEPOSIT_SAGA,
  WOO_ORDER_REVERSAL_SAGA,
  wooOrderCorrelationKey,
  type FulfillClaimRow,
  type WooReversalKind,
} from "@/server/woocommerce/order-saga-claim";
import {
  defaultWooReversalKatanaDeps,
  planWooReversal,
  prependStamp,
  refundedLineItemIdsFromRefunds,
  SAFE_CANCEL_PREFIX,
  STOP_WORK_PREFIX,
  type KatanaProductionSnapshot,
  type WooReversalKatanaDeps,
} from "@/server/woocommerce/order-reversal";
import {
  TaxPassthroughInvariantError,
  verifyWooTaxPassthrough,
} from "@/server/woocommerce/taxjar-passthrough";
import {
  fetchWooOrder,
  fetchWooOrderRefunds,
} from "@/server/woocommerce/woo-rest-client";
import {
  getLedgerMode,
  type LedgerPipelineMode,
} from "@/server/pipeline/ledger-mode";
import {
  canMutateKatanaOrders,
  getOrderPipelineMode,
  pipelineModeLabel,
  type OrderPipelineMode,
} from "@/server/pipeline/mode";
import {
  IDEMPOTENCY_BY_EVENT_ID,
  katanaOrderNo,
  qboRequestId,
} from "@/server/sre/idempotency";
import { KATANA_TENANT_CONCURRENCY } from "@/server/sre/katana-throttle";
import {
  assertNeverDeletePaid,
  planCompensation,
  type SagaFailedLeg,
  type SagaStatusValue,
} from "@/server/sre/saga";
import { sagaStore, type SagaStore } from "@/server/sre/saga-store";
import { updateIncomingWebhookStatus } from "@/server/webhooks/incoming-log";
import {
  WOO_DELIVERY_KEY_FIELD,
  WOO_ORDER_EVENT,
  WOO_ORDER_REVERSAL_EVENT,
  WOO_SAGA_TYPE,
} from "@/server/woocommerce/ingress";
import {
  parseWooOrderWebhook,
  type WooOrderWebhook,
} from "@/server/woocommerce/ingress.schema";
import {
  defaultWooKatanaDeps,
  isOwnWooSalesOrder,
  matchSalesOrderRowsToLines,
  WOO_MAX_LINE_ITEMS,
  type KatanaSoRow,
  type WooKatanaDeps,
} from "@/server/woocommerce/katana-deps";
import {
  defaultWooLedgerQboDeps,
  runWooOrderLedgerLeg,
  WOO_STRIPE_FEE_SETTLE_EVENT,
  type WooLedgerQboDeps,
} from "@/server/woocommerce/ledger-leg";
import {
  buildWooRefundReversalEntry,
  extractWooRefundAmounts,
} from "@/server/woocommerce/woo-refund-ledger";
import { canPostToQbo } from "@/server/pipeline/ledger-mode";
import { evaluateWooOrderQboLedgerAdmission } from "@/server/ledger/qbo-ledger-cutover";
import {
  appendCcLineagePrivateNote,
  wooAttributionFromMeta,
} from "@/server/ledger/cc-lineage";
import {
  accountingDate,
  normalizeCustomerEmail,
} from "@/server/ledger/customer-deposit";
import {
  noQboPostLock,
  postIdempotentQboJournalOrDeposit,
} from "@/server/ledger/post-idempotent-qbo";
import { findOrCreateQboCustomer } from "@/server/integrations/qbo/client";
import {
  evaluatePriceFloor,
  loadPriceFloorReferences,
  PRICE_FLOOR_ANOMALY_HOLD,
  type PriceFloorReference,
} from "@/server/woocommerce/price-floor-hold";
import {
  hubResolveDeps,
  resolveWooOrder,
  type ResolvedWooLine,
  type WooResolveDeps,
} from "@/server/woocommerce/sku-resolver";
import {
  isControlledCanaryFullWriteThrough,
  readWooTestOrderGate,
} from "@/server/woocommerce/test-order-markers";

export type WooSagaStep = {
  run: <T>(id: string, fn: () => Promise<T>) => Promise<T>;
  /** Inngest `step.sendEvent`. Absent in legacy unit fakes (fan-out is then logged only). */
  sendEvent?: (
    id: string,
    payload: {
      id?: string;
      name: string;
      data: Record<string, unknown>;
      meta?: { sessions?: Record<string, string> };
    },
  ) => Promise<unknown>;
};

/** `woo/order.settle-stripe-fee` payload (Entry 2 runs in `woo-stripe-fee.ts`, never inline). */
export type WooStripeFeeFanout = {
  wooOrderId: string;
  docNumber: string;
  paymentId: string;
  txnDate: string;
};

/** Step-1 authoritative read outcome (step output must be plain JSON). */
export type AuthoritativeWooOrder =
  | { kind: "fresh"; order: Record<string, unknown> }
  | { kind: "not_found" }
  /** Non-live only: Woo unreachable/unconfigured, the webhook body is used for the dry run. */
  | { kind: "unavailable"; reason: string };

/** Wave 3B seams over `saga_runs` claim rows, Woo REST and `dlq_events`. */
export type WooSagaClaimDeps = {
  fetchAuthoritativeOrder(wooOrderId: string): Promise<AuthoritativeWooOrder>;
  readFulfillClaim(wooOrderId: string): Promise<FulfillClaimRow | null>;
  setFulfillClaim(
    wooOrderId: string,
    status: SagaStatusValue,
    extra?: { currentStep?: string; lastError?: string | null },
  ): Promise<void>;
  recordLegDlq(input: {
    wooOrderId: string;
    code: string;
    message: string;
    detail?: Record<string, unknown>;
  }): Promise<void>;
};

function shortHash(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 12);
}

export async function recordWooLegDlq(input: {
  wooOrderId: string;
  code: string;
  message: string;
  detail?: Record<string, unknown>;
}): Promise<void> {
  await recordDlqEvent({
    runId: `woo-leg:${input.code}:${input.wooOrderId}:${shortHash(JSON.stringify(input.detail ?? {}))}`,
    functionId: "process-woocommerce-order",
    eventName: WOO_ORDER_EVENT,
    errorName: input.code,
    errorMessage: input.message,
    originalEvent: {
      wooOrderId: input.wooOrderId,
      code: input.code,
      ...(input.detail ?? {}),
    },
  });
}

export const defaultWooSagaClaimDeps: WooSagaClaimDeps = {
  async fetchAuthoritativeOrder(wooOrderId) {
    const live = getOrderPipelineMode() === "live";
    if (!live && process.env.VITEST === "true") {
      return { kind: "unavailable", reason: "dry_run_under_test" };
    }
    try {
      const fresh = await fetchWooOrder(wooOrderId);
      return fresh ? { kind: "fresh", order: fresh } : { kind: "not_found" };
    } catch (error) {
      // Live: throw so Inngest retries the step (never build from a stale webhook body).
      if (live) throw error;
      return {
        kind: "unavailable",
        reason:
          error instanceof Error
            ? error.message.slice(0, 200)
            : "woo_get_failed",
      };
    }
  },
  readFulfillClaim: (wooOrderId) => readWooFulfillClaim(wooOrderId),
  setFulfillClaim: (wooOrderId, status, extra) =>
    setWooFulfillClaimStatus(wooOrderId, status, extra),
  recordLegDlq: recordWooLegDlq,
};

/**
 * Look-Ahead 2: forward `_ccpatio_selected_addons_v2` choices (`ADD-PRO-COV` Gray | Tan) to the
 * Katana SO so cut/sew knows the cover pattern AND fabric colour. Pure.
 */
export function applySelectedAddonChoicesToSalesOrder<
  T extends Pick<KatanaSalesOrderPayload, "salesOrderRows" | "additionalInfo">,
>(payload: T, order: WooOrderWebhook): T {
  const { choices } = extractSelectedAddonChoices(order);
  if (choices.length === 0) return payload;
  const notes: string[] = [];
  const rows = payload.salesOrderRows.map((row) => {
    const rowKey = readRowAttribute(row, WOO_LINE_KEY_ATTRIBUTE);
    const extra = choices
      .filter(
        (c) =>
          rowKey ===
          wooLineKey({
            index: c.lineIndex,
            wooLineItemId: c.wooLineItemId,
            addonKey: null,
          }),
      )
      .map((c) => ({
        key: `addon_choice_${c.sku}`,
        value: `${c.choice}${c.qboSku ? ` (${c.qboSku})` : ""} x${c.quantity}`,
      }));
    return extra.length > 0
      ? { ...row, attributes: [...(row.attributes ?? []), ...extra] }
      : row;
  });
  for (const c of choices) {
    const label = c.sku === "ADD-PRO-COV" ? "Cover Color" : `${c.sku} choice`;
    notes.push(
      `${label}: ${c.choice} (${[c.sku, c.qboSku].filter(Boolean).join(" ")}) line ${c.wooLineItemId ?? `#${c.lineIndex + 1}`} x${c.quantity}`,
    );
  }
  return {
    ...payload,
    salesOrderRows: rows,
    additionalInfo: [payload.additionalInfo, ...notes]
      .filter(Boolean)
      .join(" | "),
  };
}

export type WooSagaDeps = {
  store: SagaStore;
  katana: WooKatanaDeps;
  /** Hub database authority for SKUs, finishes and recipes (Phase B1). */
  resolve: WooResolveDeps;
  /** Updates the `incoming_webhooks` audit row (keyed by the delivery key). */
  updateAudit: (
    idempotencyKey: string,
    status: "processed" | "failed",
    message?: string,
  ) => Promise<void>;
  /** Both gates, read once per run and memoized in a step. */
  getModes: () => {
    orderMode: OrderPipelineMode;
    ledgerMode: LedgerPipelineMode;
  };
  /** Persists katana_so_id & katana_mo_ids onto ecommerce_order_mirrors for Hop 8 reverse sync. */
  syncMirrorKatanaLinks?: (input: {
    wooOrderId: string;
    katanaSoId: number;
    katanaMoIds: number[];
    order: WooOrderWebhook;
  }) => Promise<void>;
  /** Wave 3B claim / authoritative-GET / DLQ seams. Absent in unit fakes = legacy behaviour. */
  claims?: WooSagaClaimDeps;
  /** PR #13.1 Step-1 price floor. Absent in unit fakes = no hold. */
  priceFloor?: {
    loadReferences(skus: string[]): Promise<Map<string, PriceFloorReference>>;
  };
  now: () => Date;
};

export function defaultWooSagaDeps(): WooSagaDeps {
  return {
    store: sagaStore,
    katana: defaultWooKatanaDeps,
    resolve: hubResolveDeps(),
    updateAudit: updateIncomingWebhookStatus,
    getModes: () => ({
      orderMode: getOrderPipelineMode(),
      ledgerMode: getLedgerMode("woo"),
    }),
    syncMirrorKatanaLinks: async ({
      wooOrderId,
      katanaSoId,
      katanaMoIds,
      order,
    }) => {
      const { detectFulfillmentModeFromWoo, linkKatanaIdsToEcommerceMirror } =
        await import("@/server/ghl/ecom-order-upsert");
      await linkKatanaIdsToEcommerceMirror({
        wooOrderId,
        katanaSoId,
        katanaMoIds,
        fulfillmentMode: detectFulfillmentModeFromWoo(order),
      });
    },
    claims: defaultWooSagaClaimDeps,
    priceFloor: { loadReferences: (skus) => loadPriceFloorReferences(skus) },
    now: () => new Date(),
  };
}

/**
 * 4xx from Katana (bad SKU, bad quantity, auth) cannot be fixed by retrying: non-retriable, so
 * it goes straight to manual intervention + the DLQ. 408/409/429 stay retryable (a 409 on
 * create means "already exists"; the retry finds it via the order_no lookup). 5xx, timeouts and
 * throttle errors propagate untouched so Inngest retries them (`runKatanaStep` turns a 429 into
 * a `RetryAfterError` and the throttle's fatal codes into `NonRetriableError`).
 */
export function toWooSagaError(error: unknown): unknown {
  if (error instanceof NonRetriableError) return error;
  if (
    error instanceof KatanaApiError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408 &&
    error.status !== 409 &&
    error.status !== 429
  ) {
    return new NonRetriableError(error.message, { cause: error });
  }
  return error;
}

async function wooKatanaCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    throw toWooSagaError(error);
  }
}

function readDeliveryKey(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const value = (data as Record<string, unknown>)[WOO_DELIVERY_KEY_FIELD];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function paidAtFor(order: WooOrderWebhook, now: Date): Date {
  if (typeof order.date_paid === "string" && order.date_paid.trim()) {
    const parsed = new Date(order.date_paid);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return now;
}

/** Each Katana row paired with the index of its Woo line in the resolved `lines` array. */
type SalesOrderResult = {
  salesOrderId: number;
  rowLines: Array<{ rowId: number; lineIndex: number }>;
  created: boolean;
};

/**
 * Shop-floor weld stamp carried on Katana SO `additional_info` (and echoed in MO notes
 * via the SO→MO inheritance). Metal-framed web Make orders always bind MET-ALUM.
 */
export function wooAluminumWeldStamp(lines: ResolvedWooLine[]): string | null {
  const needs = lines.some(
    (line) =>
      !line.skipMo &&
      line.finishes.some((f) => f.slot === "frame" && f.sku === MET_ALUM_SKU),
  );
  return needs ? WEB_ALUMINUM_ONLY_STAMP : null;
}

async function ensureSalesOrder(
  order: WooOrderWebhook,
  orderNo: string,
  lines: ResolvedWooLine[],
  katana: WooKatanaDeps,
): Promise<SalesOrderResult> {
  const pair = (rows: KatanaSoRow[]) =>
    matchSalesOrderRowsToLines(rows, lines).map(({ line, rowId }) => ({
      rowId,
      lineIndex: lines.indexOf(line),
    }));

  const existing = await katana.findSalesOrderByOrderNo(orderNo);

  if (existing) {
    // PROVENANCE FIRST: never adopt (or write to) a foreign sales order.
    if (!isOwnWooSalesOrder(existing, order.id)) {
      throw new NonRetriableError(
        `Katana already has sales order ${orderNo} that does not belong to WooCommerce order ${order.id} ` +
          "(order_no collision). Not adopting it; manual review required.",
      );
    }
    const salesOrderId = Number(existing.id);
    if (!Number.isFinite(salesOrderId) || salesOrderId <= 0) {
      throw new KatanaApiError(
        `Katana sales order ${orderNo} has no usable id.`,
        { status: 422 },
      );
    }
    const rows = await katana.getSalesOrderRows(existing);
    return { salesOrderId, rowLines: pair(rows), created: false };
  }

  const payload = applySelectedAddonChoicesToSalesOrder(
    { ...mapWooOrderToKatanaSalesOrder(order, lines), idempotencyKey: orderNo },
    order,
  );
  const created = await katana.createSalesOrder(payload);
  const returned: KatanaSoRow[] = (created.salesOrderRows ?? []).map((r) => ({
    id: r.id,
    sku: r.sku ? r.sku : null,
    lineKey: r.lineKey ?? null,
  }));
  // The POST response may omit rows or row attributes: re-read the order in that case.
  const rows =
    returned.length === lines.length &&
    returned.every((r) => r.lineKey !== null)
      ? returned
      : await katana.getSalesOrderRows({ id: created.salesOrderId });
  return {
    salesOrderId: created.salesOrderId,
    rowLines: pair(rows),
    created: true,
  };
}

type MoRowResult = { rowId: number; moId: number; reused: boolean };

export async function runWooOrderSaga({
  event,
  step,
  deps = defaultWooSagaDeps(),
}: {
  event: { data: unknown };
  step: WooSagaStep;
  deps?: WooSagaDeps;
}) {
  const parsed = parseWooOrderWebhook(event.data);
  if (!parsed.ok) {
    const detail = parsed.issues
      .map((i) => `${i.path}: ${i.message}`)
      .join("; ");
    // The route already quarantines invalid orders; reaching here is a producer bug.
    throw new NonRetriableError(`Invalid WooCommerce order payload: ${detail}`);
  }
  let order = parsed.data;

  // 0. Step-1 authoritative convergence: never trust the winning webhook body.
  if (deps.claims) {
    const claims = deps.claims;
    const webhookOrderId = String(parsed.data.id);
    const authoritative = await step.run("fetch-authoritative-woo-order", () =>
      claims.fetchAuthoritativeOrder(webhookOrderId),
    );
    if (authoritative.kind === "not_found") {
      throw new NonRetriableError(
        `WooCommerce order ${webhookOrderId} returned 404 on the authoritative GET; not building from the webhook body.`,
      );
    }
    if (authoritative.kind === "fresh") {
      const fresh = parseWooOrderWebhook(authoritative.order);
      if (!fresh.ok) {
        const detail = fresh.issues
          .map((i) => `${i.path}: ${i.message}`)
          .join("; ");
        throw new NonRetriableError(
          `Authoritative WooCommerce order ${webhookOrderId} is invalid: ${detail}`,
        );
      }
      const freshStatus = String(fresh.data.status).trim().toLowerCase();
      if (freshStatus !== "processing" && freshStatus !== "completed") {
        // Fast-refund / cancel-after-capture race: if Woo already flipped to
        // refunded|cancelled but the order still shows capture proof, continue
        // so WOO-DEP-* / WOO-FEE-* can post (DocNumber idempotency prevents dupes).
        const captureProof =
          String(fresh.data.transaction_id ?? "").trim() !== "" ||
          String(fresh.data.date_paid ?? "").trim() !== "" ||
          String(fresh.data.date_paid_gmt ?? "").trim() !== "";
        const refundOrCancelAfterPay =
          (freshStatus === "refunded" || freshStatus === "cancelled") &&
          captureProof;
        if (!refundOrCancelAfterPay) {
          return {
            ok: true as const,
            skipped: true as const,
            reason: `authoritative_status_${freshStatus || "unknown"}`,
            orderId: fresh.data.id,
            orderNo: katanaOrderNo("woo", fresh.data.id),
          };
        }
      }
      order = fresh.data;
    }
  }

  const orderKey = String(order.id);
  // Phase B1: the Katana order number is strictly `WOO-<id>` (the Woo display `number` is ignored).
  const orderNo = katanaOrderNo("woo", order.id);
  const deliveryKey = readDeliveryKey(event.data);
  const testOrderGate = readWooTestOrderGate(event.data);
  const lineCount = order.line_items.length;

  const markAudit = async (
    status: "processed" | "failed",
    message?: string,
  ) => {
    if (deliveryKey) await deps.updateAudit(deliveryKey, status, message);
  };

  /** Hub DB authority. A rejection here is a data problem a retry cannot fix. */
  const resolveLines = async (
    requireKatanaIds: boolean,
  ): Promise<ResolvedWooLine[]> => {
    const resolution = await resolveWooOrder(order, deps.resolve, {
      requireKatanaIds,
    });
    if (!resolution.ok) {
      const detail = resolution.issues
        .map((i) => `${i.path}: ${i.message}`)
        .join("; ");
      throw new NonRetriableError(
        `WooCommerce order ${order.id} failed SKU/finish validation against the hub: ${detail}`,
      );
    }
    return resolution.lines;
  };

  // 1. saga-start: insert-once (the unique index decides a race), then read back.
  const start = await step.run("saga-start", async () => {
    const { row, inserted } = await deps.store.insertOnce({
      sagaType: WOO_SAGA_TYPE,
      correlationKey: orderKey,
      status: "IN_PROGRESS",
      paidAt: paidAtFor(order, deps.now()),
    });
    return { status: row.status, inserted };
  });

  if (start.status === "COMPLETED") {
    return {
      ok: true as const,
      duplicate: true as const,
      orderId: order.id,
      orderNo,
    };
  }
  if (
    start.status === "SAGA_FAILED_REQUIRES_MANUAL_INTERVENTION" ||
    start.status === "COMPENSATING" ||
    start.status === "COMPENSATED"
  ) {
    // Already a human case; the DLQ/earlier alert covers it. No re-alert, no action.
    return {
      ok: true as const,
      skipped: true as const,
      reason: `saga_${start.status}`,
      orderId: order.id,
      orderNo,
    };
  }

  // 2. Mode gates, read once and memoized so one run cannot straddle a flip.
  const modes = await step.run("resolve-modes", async () => deps.getModes());
  const mode = modes.orderMode;

  // 2b. TEST ORDER Path B manufacturing hard-gate (log + live). HMAC already verified at
  // ingress; SKU/floor resolve still runs. Katana SO/MO + QBO manufacturing are skipped
  // UNLESS the controlled canary full write-through opt-in is explicitly set AND 100%
  // of line items are FIN-TST-CANARY-01.
  const allowControlledCanaryWriteThrough =
    testOrderGate.isTestOrder &&
    testOrderGate.fullWriteThrough &&
    isControlledCanaryFullWriteThrough(order);

  // PR #14 canary: DO-NOT-BUILD / CANARY-TEST-DO-NOT-BUILD still runs Entry 1 + fee fanout
  // (+ sibling GHL upsert). Only Katana fabrication is gated (unless controlled write-through).
  const skipKatanaFabrication =
    testOrderGate.isTestOrder && !allowControlledCanaryWriteThrough;

  if (skipKatanaFabrication) {
    await step.run("resolve-specs-test-order-gate", async () => {
      try {
        return await resolveLines(false);
      } catch (error) {
        await markAudit(
          "failed",
          error instanceof Error
            ? error.message.slice(0, 500)
            : "spec validation failed",
        );
        throw error;
      }
    });
    await step.run("test-order-path-b-gate", async () => {
      console.log(
        JSON.stringify({
          tag: "woo-order-test-order-path-b-gated",
          orderId: order.id,
          orderNo,
          lineCount,
          mode,
          ledgerMode: modes.ledgerMode,
          badgeLabel: testOrderGate.badgeLabel,
          ledgerContinues: true,
          katanaFabrication: "skipped",
        }),
      );
      if (start.inserted || start.status === "PENDING") {
        await deps.store.setStatus(WOO_SAGA_TYPE, orderKey, "PENDING", {
          currentStep: "test_order_katana_fabrication_gated",
        });
      }
    });
  }

  if (!canMutateKatanaOrders(mode)) {
    // Validate against the hub even in a dry run, so the log shows exactly what a live run would
    // write. A rejection is loud (non-retriable -> DLQ) and does not touch the saga row.
    const dryLines = await step.run("resolve-specs-dry-run", async () => {
      try {
        return await resolveLines(false);
      } catch (error) {
        await markAudit(
          "failed",
          error instanceof Error
            ? error.message.slice(0, 500)
            : "spec validation failed",
        );
        throw error;
      }
    });
    await step.run("woo-dry-run", async () => {
      console.log(
        JSON.stringify({
          tag: "woo-order-dry-run",
          orderId: order.id,
          orderNo,
          lineCount,
          mode,
          lines: dryLines.map((l) => ({
            sku: l.spec.sku,
            quantity: l.spec.quantity,
            finishes: l.finishes.map((f) => `${f.slot}=${f.sku}:${f.mode}`),
          })),
        }),
      );
      // Never poison the saga: PENDING/dry_run_logged keeps the order processable after the
      // live flip. Do not clobber a row that is already further along.
      if (start.inserted || start.status === "PENDING") {
        await deps.store.setStatus(WOO_SAGA_TYPE, orderKey, "PENDING", {
          currentStep: "dry_run_logged",
        });
      }
      await markAudit(
        "processed",
        `ORDER_PIPELINE_MODE=${mode}: dry run, Katana SO/MTO skipped (${pipelineModeLabel(mode)}).`,
      );
    });
    return {
      ok: true as const,
      orderId: order.id,
      orderNo,
      pipelineMode: mode,
      ledgerMode: modes.ledgerMode,
      dryRun: true as const,
    };
  }

  // 2c. A reversal (cancel / full refund) that landed before Katana closes the claim: stop here.
  if (deps.claims) {
    const claims = deps.claims;
    const claim = await step.run("check-fulfill-claim", () =>
      claims.readFulfillClaim(orderKey),
    );
    if (
      claim &&
      (claim.status === "COMPENSATED" || claim.status === "COMPENSATING")
    ) {
      await step.run("skip-reversed-before-katana", () =>
        markAudit(
          "processed",
          `Order ${orderKey} was reversed before Katana; no SO/MO created.`,
        ),
      );
      return {
        ok: true as const,
        skipped: true as const,
        reason: "reversed_before_katana",
        orderId: order.id,
        orderNo,
      };
    }
  }

  // 2d. PR #13.1 Step-1 price floor: an anomalous pre-coupon unit price is held BEFORE any
  //     Katana or QBO write (DLQ PRICE_FLOOR_ANOMALY_HOLD + manual intervention).
  if (deps.priceFloor) {
    const priceFloor = deps.priceFloor;
    const floor = await step.run("price-floor-check", async () => {
      const references = await priceFloor.loadReferences(
        order.line_items.map((li) => li.sku),
      );
      return evaluatePriceFloor({ lines: order.line_items, references });
    });
    if (floor.hold) {
      await step.run("price-floor-anomaly-hold", async () => {
        await deps.claims?.recordLegDlq({
          wooOrderId: orderKey,
          code: PRICE_FLOOR_ANOMALY_HOLD,
          message:
            `Woo order ${orderKey} held before Katana: ${floor.message}`.slice(
              0,
              1000,
            ),
          detail: { violations: floor.violations },
        });
        await deps.store.setStatus(
          WOO_SAGA_TYPE,
          orderKey,
          "SAGA_FAILED_REQUIRES_MANUAL_INTERVENTION",
          {
            currentStep: "price_floor_anomaly_hold",
            lastError: floor.message.slice(0, 500),
          },
        );
        await markAudit("failed", floor.message.slice(0, 500));
      });
      throw new NonRetriableError(`Woo order ${orderKey}: ${floor.message}`);
    }
  }

  // 3a. Leg A (Look-Ahead 3.3): GAAP Customer Deposit FIRST and independent of Katana. TaxJar
  //     penny invariant is verified before the untouched ledger-leg export runs. ledger-leg writes
  //     its markers to `woo_order_deposit`; the path_b_woo marker is replayed after Katana so the
  //     status ledger keeps its terminal semantics. A failure is DLQ'd and Katana still runs.
  //     Memoized: a Katana 429 retry never re-invokes the ledger leg.
  const depositKey = wooOrderCorrelationKey(orderKey);
  const ledgerOutcome = await step
    .run("post-qbo-customer-deposit-independent", async () => {
      try {
        verifyWooTaxPassthrough(order);
      } catch (taxError) {
        if (taxError instanceof TaxPassthroughInvariantError) {
          throw new NonRetriableError(taxError.message, { cause: taxError });
        }
        throw taxError;
      }
      const captured: {
        replay: {
          status: SagaStatusValue;
          currentStep: string | null;
          lastError: string | null;
        } | null;
      } = { replay: null };
      const depositStore: Pick<SagaStore, "setStatus"> = {
        async setStatus(_sagaType, _correlationKey, status, extra = {}) {
          await deps.store.insertOnce({
            sagaType: WOO_ORDER_DEPOSIT_SAGA,
            correlationKey: depositKey,
            status,
          });
          await deps.store.setStatus(
            WOO_ORDER_DEPOSIT_SAGA,
            depositKey,
            status,
            extra,
          );
          captured.replay = {
            status,
            currentStep: extra.currentStep ?? null,
            lastError: extra.lastError ?? null,
          };
        },
      };
      const result = await runWooOrderLedgerLeg({
        order,
        orderNo,
        mode: modes.ledgerMode,
        store: depositStore,
        sagaClaim: {
          sagaType: WOO_ORDER_DEPOSIT_SAGA,
          correlationKey: depositKey,
        },
      });
      const fee = result.stripeFee;
      const stripeFeeFanout: WooStripeFeeFanout | null =
        fee?.status === "fanout_required"
          ? {
              wooOrderId: orderKey,
              docNumber: fee.docNumber,
              paymentId: fee.paymentId,
              txnDate: fee.txnDate,
            }
          : null;
      return {
        ok: true as const,
        marker: result.marker as string,
        replay: captured.replay,
        stripeFeeFanout,
      };
    })
    .catch(async (ledgerErr: unknown) => {
      const error =
        ledgerErr instanceof Error ? ledgerErr.message : String(ledgerErr);
      await step.run("record-ledger-leg-dlq", async () => {
        await deps.store.insertOnce({
          sagaType: WOO_ORDER_DEPOSIT_SAGA,
          correlationKey: depositKey,
        });
        await deps.store.fail(WOO_ORDER_DEPOSIT_SAGA, depositKey, ledgerErr);
        if (deps.claims) {
          await deps.claims.recordLegDlq({
            wooOrderId: orderKey,
            code: "QBO_DEPOSIT_LEG_FAILED",
            message:
              `Woo order ${orderKey} QBO deposit leg failed (Katana continues): ${error}`.slice(
                0,
                1000,
              ),
          });
        }
      });
      return { ok: false as const, marker: "ledger_deposit_dlq", error };
    });

  // 3b. Entry 2 (Stripe fee) fans out to `woo-stripe-fee`: never a 5-minute inline sleep here.
  if (ledgerOutcome.ok && ledgerOutcome.stripeFeeFanout) {
    const fanout = ledgerOutcome.stripeFeeFanout;
    if (step.sendEvent) {
      await step.sendEvent("fanout-stripe-fee", {
        id: `woo-stripe-fee:${fanout.wooOrderId}:${fanout.paymentId}`,
        name: WOO_STRIPE_FEE_SETTLE_EVENT,
        data: { ...fanout },
        meta: { sessions: { order_id: fanout.wooOrderId } },
      });
    } else {
      console.warn(
        JSON.stringify({
          tag: "woo-stripe-fee-fanout-unsent",
          reason: "no_send_event",
          ...fanout,
        }),
      );
    }
  }

  if (skipKatanaFabrication) {
    await step.run("finalize-test-order-ledger-only", async () => {
      if (ledgerOutcome.ok && ledgerOutcome.replay) {
        const { status, currentStep, lastError } = ledgerOutcome.replay;
        await deps.store.setStatus(WOO_SAGA_TYPE, orderKey, status, {
          ...(currentStep !== null ? { currentStep } : {}),
          ...(lastError !== null ? { lastError } : {}),
        });
      } else if (!ledgerOutcome.ok) {
        await deps.store.setStatus(WOO_SAGA_TYPE, orderKey, "IN_PROGRESS", {
          currentStep: "ledger_deposit_dlq",
          lastError: ledgerOutcome.error.slice(0, 500),
        });
      } else {
        await deps.store.setStatus(WOO_SAGA_TYPE, orderKey, "COMPLETED", {
          currentStep: "test_order_katana_fabrication_gated",
        });
      }
      await deps.claims?.setFulfillClaim(orderKey, "COMPLETED", {
        currentStep: "test_order_katana_fabrication_gated",
      });
      await markAudit(
        "processed",
        `TEST ORDER / DO-NOT-BUILD: Katana fabrication gated; ledger ${ledgerOutcome.ok ? ledgerOutcome.marker : "dlq"} (ORDER_PIPELINE_MODE=${mode}).`,
      );
    });
    if (!ledgerOutcome.ok) {
      throw new NonRetriableError(
        `Test-order ledger deposit queued in DLQ for Woo #${orderKey}: ${ledgerOutcome.error}`,
      );
    }
    return {
      ok: true as const,
      orderId: order.id,
      orderNo,
      pipelineMode: mode,
      ledgerMode: modes.ledgerMode,
      dryRun: false as const,
      testOrderGated: true as const,
      pathBManufacturing: "gated" as const,
      badgeLabel: testOrderGate.badgeLabel,
      ledgerMarker: ledgerOutcome.marker,
    };
  }

  // 3-4. LIVE: Katana SO then one MTO step per row. Errors here are terminal-failure handling.
  let salesOrder: SalesOrderResult | undefined;
  const moIds: number[] = [];
  let failedLeg: SagaFailedLeg = "sales_order";

  try {
    await step.run("saga-in-progress", () =>
      deps.store.setStatus(WOO_SAGA_TYPE, orderKey, "IN_PROGRESS"),
    );

    if (lineCount > WOO_MAX_LINE_ITEMS) {
      throw new NonRetriableError(
        `WooCommerce order ${order.id} has ${lineCount} lines (> ${WOO_MAX_LINE_ITEMS}); ` +
          "the MO duplicate check cannot page that far. Manual review required.",
      );
    }

    // Re-validate against the hub at run time (the DB may have moved since ingress) and require
    // the Katana variant ids the MO binding needs. Memoized: one run sees one answer.
    const lines = await step.run("resolve-specs", () => resolveLines(true));

    // Enforce the MO pagination cap AFTER storefront add-ons expand into physical Katana rows.
    if (lines.length > WOO_MAX_LINE_ITEMS) {
      throw new NonRetriableError(
        `WooCommerce order ${order.id} expanded to ${lines.length} Katana lines (> ${WOO_MAX_LINE_ITEMS}); ` +
          "the MO duplicate check cannot page that far. Manual review required.",
      );
    }

    salesOrder = await runKatanaStep<SalesOrderResult>(
      step,
      "ensure-katana-sales-order",
      () =>
        wooKatanaCall(() =>
          ensureSalesOrder(order, orderNo, lines, deps.katana),
        ),
    );
    const soResult = salesOrder;
    await step.run("saga-so-created", () =>
      deps.store.setStep(WOO_SAGA_TYPE, orderKey, "so_created"),
    );

    failedLeg = "manufacturing_orders";
    for (const { rowId, lineIndex } of soResult.rowLines) {
      const line = lines[lineIndex];
      // Resale (`third_party_sources`): create the Katana SO line, bypass MO + finish binding.
      if (line.skipMo) {
        continue;
      }
      const row = await runKatanaStep<MoRowResult>(
        step,
        `mto-row-${rowId}`,
        () =>
          wooKatanaCall(async () => {
            // NOT idempotent at Katana: check for an existing MO on this row BEFORE creating.
            const existingMoId = await deps.katana.findMoIdForRow(
              soResult.salesOrderId,
              rowId,
            );
            if (existingMoId)
              return { rowId, moId: existingMoId, reused: true };
            return {
              rowId,
              moId: await deps.katana.createMoForRow(rowId),
              reused: false,
            };
          }),
      );
      moIds.push(row.moId);

      // Swap the nested generic placeholder rows for the customer's finishes. Strict and
      // idempotent: an already-bound tree is a success, any Katana failure throws.
      const swaps = line.finishes.filter((f) => f.mode === "swap");
      if (swaps.length > 0) {
        await runKatanaStep(step, `bind-finishes-${rowId}`, () =>
          wooKatanaCall(async () => {
            const bound: Array<{
              slot: string;
              sku: string;
              patchedCount: number;
              alreadyBound: boolean;
            }> = [];
            for (const finish of swaps) {
              if (
                finish.variantId === null ||
                finish.genericVariantId === null
              ) {
                throw new NonRetriableError(
                  `Finish ${finish.slot}=${finish.sku} on row ${rowId} is missing a Katana variant id.`,
                );
              }
              const result = await deps.katana.bindPlaceholder({
                moId: row.moId,
                genericVariantId: finish.genericVariantId,
                specificVariantId: finish.variantId,
                label: `${finish.slot} ${finish.sku}`,
              });
              bound.push({ slot: finish.slot, sku: finish.sku, ...result });
            }
            return bound;
          }),
        );
      }
    }
    await step.run("saga-mo-created", () =>
      deps.store.setStep(WOO_SAGA_TYPE, orderKey, "mo_created"),
    );

    if (deps.syncMirrorKatanaLinks) {
      await step.run("sync-ecom-mirror-katana-links", async () => {
        try {
          await deps.syncMirrorKatanaLinks!({
            wooOrderId: orderKey,
            katanaSoId: soResult.salesOrderId,
            katanaMoIds: [...moIds],
            order,
          });
        } catch (mirrorErr) {
          console.error(
            JSON.stringify({
              tag: "woo-order-mirror-katana-link-failed",
              orderId: order.id,
              salesOrderId: soResult.salesOrderId,
              error:
                mirrorErr instanceof Error
                  ? mirrorErr.message
                  : String(mirrorErr),
            }),
          );
        }
      });
    }
  } catch (error) {
    await step.run("saga-mark-failed", async () => {
      // A paid saga: never a delete. Phase 10 builds no Katana delete executor at all.
      const plan = planCompensation({
        paid: true,
        failedLeg,
        createdSoId: salesOrder?.salesOrderId ?? null,
        createdMoIds: moIds,
      });
      assertNeverDeletePaid(true, plan);
      try {
        await deps.store.fail(WOO_SAGA_TYPE, orderKey, error, plan.status);
        await deps.claims?.setFulfillClaim(orderKey, plan.status, {
          currentStep: `failed_${failedLeg}`,
          lastError:
            error instanceof Error ? error.message.slice(0, 500) : "failed",
        });
        await markAudit(
          "failed",
          error instanceof Error ? error.message.slice(0, 500) : "failed",
        );
      } catch (markError) {
        // The original error is rethrown below; losing the marker must not be silent.
        console.error(
          JSON.stringify({
            tag: "woo-saga-mark-failed-failed",
            orderId: order.id,
            failedLeg,
            error:
              markError instanceof Error
                ? markError.message
                : String(markError),
          }),
        );
      }
      return { status: plan.status, actions: plan.actions.length };
    });
    throw error;
  }

  // 5. Katana done: replay the deposit leg's terminal marker onto path_b_woo, close the claim.
  await step.run("apply-ledger-marker", async () => {
    if (ledgerOutcome.ok && ledgerOutcome.replay) {
      const { status, currentStep, lastError } = ledgerOutcome.replay;
      await deps.store.setStatus(WOO_SAGA_TYPE, orderKey, status, {
        ...(currentStep !== null ? { currentStep } : {}),
        ...(lastError !== null ? { lastError } : {}),
      });
    } else if (!ledgerOutcome.ok) {
      await deps.store.setStatus(WOO_SAGA_TYPE, orderKey, "IN_PROGRESS", {
        currentStep: "ledger_deposit_dlq",
        lastError: ledgerOutcome.error.slice(0, 500),
      });
    }
    await deps.claims?.setFulfillClaim(orderKey, "COMPLETED", {
      currentStep: "katana_ready",
    });
  });

  await step.run("mark-audit-processed", () =>
    markAudit(
      "processed",
      `Katana SO ${salesOrder?.salesOrderId} + ${moIds.length} MO(s) ready; ledger ${ledgerOutcome.marker}.`,
    ),
  );

  if (!ledgerOutcome.ok) {
    throw new NonRetriableError(
      `Katana SO/MO succeeded for Woo order ${orderKey}; QBO Customer Deposit queued in DLQ: ${ledgerOutcome.error}`,
    );
  }

  const ledger = { marker: ledgerOutcome.marker };
  return {
    ok: true as const,
    orderId: order.id,
    orderNo,
    pipelineMode: mode,
    ledgerMode: modes.ledgerMode,
    dryRun: false as const,
    katanaSalesOrderId: salesOrder?.salesOrderId,
    manufacturingOrderIds: moIds,
    ledgerMarker: ledger.marker,
  };
}

export const processWooCommerceOrder = inngest.createFunction(
  {
    id: "process-woocommerce-order",
    name: "Process WooCommerce Order",
    triggers: [{ event: WOO_ORDER_EVENT }],
    // Layer 2 of 4 against duplicates (1: event id, 2: this, 3: saga_runs unique key,
    // 4: Katana order_no lookup).
    idempotency: IDEMPOTENCY_BY_EVENT_ID,
    priority: { run: "100" },
    // Per-order serialization AND the single-tenant Katana limit (Inngest allows 2 entries).
    concurrency: [
      { limit: 1, key: "event.data.id" },
      KATANA_TENANT_CONCURRENCY,
    ],
    retries: 3,
    // No onFailure alert: the global DLQ is the single alert authority (dlq-context.ts carries
    // the Woo-specific resolution link).
  },
  async ({ event, step }) =>
    runWooOrderSaga({ event, step: step as unknown as WooSagaStep }),
);

// ---------------------------------------------------------------------------
// Packet 2.2 reversal leg: cancel / full refund / partial `shop_order_refund`
// ---------------------------------------------------------------------------

export type WooReversalEventData = {
  id: number | string;
  kind: WooReversalKind;
  reversalKey: string;
  refundIds?: number[];
};

export type WooReversalDeps = {
  store: SagaStore;
  katana: WooReversalKatanaDeps;
  getOrderMode: () => OrderPipelineMode;
  fetchRefunds: (wooOrderId: string) => Promise<unknown[]>;
  fetchOrder: (wooOrderId: string) => Promise<Record<string, unknown> | null>;
  canPostQbo: () => boolean;
  closeFulfillClaim: (wooOrderId: string, reason: string) => Promise<void>;
  recordDlq: WooSagaClaimDeps["recordLegDlq"];
  alert: (input: { wooOrderId: string; message: string }) => Promise<void>;
  postRefundJournal?: (input: {
    body: Record<string, unknown>;
    docNumber: string;
    requestId: string;
  }) => Promise<{ journalEntryId: string; docNumber: string | null }>;
  findRefundByDocNumber?: WooLedgerQboDeps["findExistingByDocNumbers"];
  resolveCustomer?: (order: Record<string, unknown>) => Promise<string>;
};

export function defaultWooReversalDeps(): WooReversalDeps {
  return {
    store: sagaStore,
    katana: defaultWooReversalKatanaDeps,
    getOrderMode: () => getOrderPipelineMode(),
    fetchRefunds: (wooOrderId) => fetchWooOrderRefunds(wooOrderId),
    fetchOrder: (wooOrderId) => fetchWooOrder(wooOrderId),
    canPostQbo: () => canPostToQbo("woo"),
    closeFulfillClaim: (wooOrderId, reason) =>
      setWooFulfillClaimStatus(wooOrderId, "COMPENSATED", {
        currentStep: "reversed",
        lastError: reason,
      }),
    recordDlq: recordWooLegDlq,
    alert: async ({ wooOrderId, message }) => {
      const result = await sendOhCrapAlert({
        reason: "unknown",
        source: "woocommerce",
        externalId: wooOrderId,
        message,
        resolutionPath: `/admin/quarantine?source=woocommerce&externalId=${encodeURIComponent(wooOrderId)}`,
      });
      if (!result.ok) {
        console.error(
          JSON.stringify({
            tag: "woo-reversal-alert-undelivered",
            wooOrderId,
            error: result.error,
          }),
        );
      }
    },
    postRefundJournal: async ({ body, requestId }) =>
      defaultWooLedgerQboDeps.postJournalEntry(body, { requestId }),
    findRefundByDocNumber: (docs) =>
      defaultWooLedgerQboDeps.findExistingByDocNumbers!(docs),
    resolveCustomer: async (order) => {
      const billing = (order.billing ?? {}) as Record<string, unknown>;
      const email = normalizeCustomerEmail(String(billing.email ?? ""));
      if (!email) return "";
      const customer = await findOrCreateQboCustomer({
        displayName:
          `${String(billing.first_name ?? "").trim()} ${String(billing.last_name ?? "").trim()}`.trim() ||
          `Woo #${order.id}`,
        email,
        givenName: String(billing.first_name ?? "").trim() || undefined,
        familyName: String(billing.last_name ?? "").trim() || undefined,
      });
      return customer.id;
    },
  };
}

function parseReversalEvent(data: unknown): WooReversalEventData {
  const rec = (data && typeof data === "object" ? data : {}) as Record<
    string,
    unknown
  >;
  const id = String(rec.id ?? "").trim();
  const kind = rec.kind;
  const reversalKey =
    typeof rec.reversalKey === "string" ? rec.reversalKey.trim() : "";
  if (
    !/^\d+$/.test(id) ||
    !reversalKey ||
    (kind !== "cancel" && kind !== "full_refund" && kind !== "partial_refund")
  ) {
    throw new NonRetriableError(
      `${WOO_ORDER_REVERSAL_EVENT} requires numeric id, kind and reversalKey.`,
    );
  }
  const refundIds = Array.isArray(rec.refundIds)
    ? rec.refundIds.map(Number).filter(Number.isInteger)
    : [];
  return { id, kind, reversalKey, refundIds };
}

export async function runWooOrderReversal({
  event,
  step,
  deps = defaultWooReversalDeps(),
}: {
  event: { data: unknown };
  step: WooSagaStep;
  deps?: WooReversalDeps;
}) {
  const data = parseReversalEvent(event.data);
  const wooOrderId = String(data.id);
  const orderNo = katanaOrderNo("woo", wooOrderId);
  const key = data.reversalKey;

  const setReversal = async (
    status: SagaStatusValue,
    extra: { currentStep?: string; lastError?: string | null },
  ) => {
    await deps.store.insertOnce({
      sagaType: WOO_ORDER_REVERSAL_SAGA,
      correlationKey: key,
      status,
    });
    await deps.store.setStatus(WOO_ORDER_REVERSAL_SAGA, key, status, extra);
  };

  const mode = await step.run("resolve-mode", async () => deps.getOrderMode());
  if (!canMutateKatanaOrders(mode)) {
    await step.run("reversal-dry-run", async () => {
      console.log(
        JSON.stringify({
          tag: "woo-reversal-dry-run",
          wooOrderId,
          kind: data.kind,
          mode,
          reversalKey: key,
        }),
      );
      await setReversal("PENDING", { currentStep: "dry_run_logged" });
    });
    return {
      ok: true as const,
      dryRun: true as const,
      wooOrderId,
      kind: data.kind,
      pipelineMode: mode,
    };
  }

  // PR #14 — post WOO-RFD-<refundId> when live + post-cutover (never Account 118).
  if (
    (data.kind === "full_refund" || data.kind === "partial_refund") &&
    (await step.run("resolve-qbo-refund-gate", async () => deps.canPostQbo()))
  ) {
    const order = await step.run("fetch-woo-order-for-refund", () =>
      deps.fetchOrder(wooOrderId),
    );
    if (order) {
      const admission = evaluateWooOrderQboLedgerAdmission(order as never);
      if (admission.admitted) {
        const refunds = await step.run("fetch-woo-refunds-for-qbo", () =>
          deps.fetchRefunds(wooOrderId),
        );
        const wanted = new Set(
          (data.refundIds ?? []).map(String).filter((id) => /^\d+$/.test(id)),
        );
        const targets = (refunds as Array<Record<string, unknown>>).filter(
          (r) => {
            const id = String(r.id ?? "");
            return wanted.size === 0 || wanted.has(id);
          },
        );
        const customerId = await step.run(
          "resolve-qbo-customer-for-refund",
          async () => {
            if (deps.resolveCustomer) return deps.resolveCustomer(order);
            return "";
          },
        );
        for (const refund of targets) {
          const amounts = extractWooRefundAmounts(refund);
          if (!/^\d+$/.test(amounts.refundId) || !customerId) continue;
          await step.run(`post-woo-rfd-${amounts.refundId}`, async () => {
            const refundCreatedMs = (() => {
              const gmt =
                typeof refund.date_created_gmt === "string"
                  ? Date.parse(`${refund.date_created_gmt}Z`)
                  : NaN;
              if (Number.isFinite(gmt)) return gmt;
              const local =
                typeof refund.date_created === "string"
                  ? Date.parse(refund.date_created)
                  : NaN;
              return Number.isFinite(local) ? local : Date.now();
            })();
            const entry = buildWooRefundReversalEntry({
              wooOrderId,
              refundId: amounts.refundId,
              txnDate: accountingDate(refundCreatedMs),
              qboCustomerId: customerId,
              grossRefundRaw: amounts.grossRefundRaw,
              taxRefundRaw: amounts.taxRefundRaw,
            });
            const body: Record<string, unknown> = {
              ...entry,
              PrivateNote: appendCcLineagePrivateNote(entry.PrivateNote, {
                wooOrderId,
                paymentId: String(order.transaction_id ?? wooOrderId),
                source: "woocommerce",
                attr: wooAttributionFromMeta(
                  (order.meta_data as ReadonlyArray<{
                    key?: string;
                    value?: unknown;
                  }>) ?? null,
                ),
              }),
            };
            await postIdempotentQboJournalOrDeposit({
              docNumbers: [entry.DocNumber],
              requestId: qboRequestId(
                `woocommerce:rfd:${amounts.refundId}`,
                "woo_refund_je",
              ),
              body,
              lane: "woo",
              findByDocNumber: deps.findRefundByDocNumber,
              postJournal: deps.postRefundJournal
                ? async (payload, options) =>
                    deps.postRefundJournal!({
                      body: payload,
                      docNumber: entry.DocNumber,
                      requestId: options.requestId,
                    })
                : undefined,
              claimLock: noQboPostLock,
            });
          });
        }
      }
    }
  }

  const refundedLineItemIds =
    data.kind === "partial_refund"
      ? await step.run("fetch-refund-lines", async () =>
          refundedLineItemIdsFromRefunds(await deps.fetchRefunds(wooOrderId)),
        )
      : null;

  const snapshot = await runKatanaStep<KatanaProductionSnapshot>(
    step,
    "inspect-katana-production",
    () => wooKatanaCall(() => deps.katana.snapshot(orderNo, wooOrderId)),
  );
  const plan = planWooReversal({
    kind: data.kind,
    snapshot,
    refundedLineItemIds,
  });

  if (plan.action === "CONCESSION_ONLY") {
    await step.run("record-partial-concession", async () => {
      await deps.recordDlq({
        wooOrderId,
        code: plan.dlqCode,
        message: `Woo order ${wooOrderId}: partial refund (concession only); Katana untouched. QBO deposit adjustment pending.`,
        detail: { reversalKey: key, refundIds: data.refundIds ?? [] },
      });
      await setReversal("COMPLETED", {
        currentStep: "partial_refund_concession",
      });
    });
    return {
      ok: true as const,
      wooOrderId,
      kind: data.kind,
      action: plan.action,
    };
  }

  const prefix =
    plan.action === "SAFE_CANCEL" ? SAFE_CANCEL_PREFIX : STOP_WORK_PREFIX;
  await runKatanaStep(step, `stamp-${plan.action.toLowerCase()}`, () =>
    wooKatanaCall(async () => {
      const stamped: number[] = [];
      if (plan.patchSalesOrder && snapshot.salesOrderId !== null) {
        const next = prependStamp(prefix, snapshot.salesOrderAdditionalInfo);
        if (next !== snapshot.salesOrderAdditionalInfo) {
          await deps.katana.stampSalesOrder(snapshot.salesOrderId, next);
        }
      }
      for (const mo of snapshot.mos) {
        if (!plan.moIds.includes(mo.id)) continue;
        const next = prependStamp(prefix, mo.additionalInfo);
        if (next === mo.additionalInfo) continue;
        await deps.katana.stampManufacturingOrder(mo.id, next);
        stamped.push(mo.id);
      }
      return stamped;
    }),
  );

  if (plan.action === "SAFE_CANCEL") {
    await step.run("finalize-safe-cancel", async () => {
      if (plan.closeFulfillClaim)
        await deps.closeFulfillClaim(
          wooOrderId,
          "AUTO_CANCELLED_PRE_PRODUCTION",
        );
      await deps.recordDlq({
        wooOrderId,
        code: plan.dlqCode,
        message: `Woo order ${wooOrderId} ${data.kind}: production NOT_STARTED, auto-cancelled pre-production (SO/MOs stamped DO NOT START; remove in Katana by hand). QBO deposit reversal pending.`,
        detail: {
          reversalKey: key,
          salesOrderId: snapshot.salesOrderId,
          moIds: plan.moIds,
        },
      });
      await setReversal("COMPLETED", {
        currentStep: "auto_cancelled_pre_production",
      });
    });
    return {
      ok: true as const,
      wooOrderId,
      kind: data.kind,
      action: plan.action,
      moIds: plan.moIds,
    };
  }

  await step.run("finalize-stop-work-hold", async () => {
    const message = `${STOP_WORK_PREFIX}Woo order ${wooOrderId} ${data.kind} while production is ${plan.production}. Katana SO ${snapshot.salesOrderId} + ${plan.moIds.length} MO(s) stamped. Never auto-deleted; resolve by hand.`;
    await deps.recordDlq({
      wooOrderId,
      code: plan.dlqCode,
      message,
      detail: {
        reversalKey: key,
        salesOrderId: snapshot.salesOrderId,
        moIds: plan.moIds,
        production: plan.production,
      },
    });
    await setReversal("SAGA_FAILED_REQUIRES_MANUAL_INTERVENTION", {
      currentStep: "shop_floor_wip_hold",
      lastError: plan.dlqCode,
    });
    await deps.alert({ wooOrderId, message });
  });
  return {
    ok: true as const,
    wooOrderId,
    kind: data.kind,
    action: plan.action,
    moIds: plan.moIds,
  };
}

export const processWooOrderReversal = inngest.createFunction(
  {
    id: "process-woocommerce-order-reversal",
    name: "Process WooCommerce Order Reversal (cancel / refund)",
    triggers: [{ event: WOO_ORDER_REVERSAL_EVENT }],
    idempotency: IDEMPOTENCY_BY_EVENT_ID,
    priority: { run: "100" },
    concurrency: [
      { limit: 1, key: "event.data.id" },
      KATANA_TENANT_CONCURRENCY,
    ],
    retries: 3,
  },
  async ({ event, step }) =>
    runWooOrderReversal({ event, step: step as unknown as WooSagaStep }),
);

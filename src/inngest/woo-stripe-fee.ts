/**
 * PR #13.1 — `woo/order.settle-stripe-fee`: Entry 2 (Stripe processing fee) for a Woo order,
 * decoupled from the paid-order saga.
 *
 * `process-woocommerce-order` books Entry 1 (the deposit) and fans out here with
 * `step.sendEvent("fanout-stripe-fee")`. Stripe often has no balance transaction yet (3DS,
 * async capture), and a missing / rotated / 401 read key is an operator fix, so each of those
 * outcomes sleeps `STRIPE_FEE_PENDING_RETRY_DELAY` (2m) and re-reads, up to
 * `STRIPE_FEE_MAX_ATTEMPTS`. When it still cannot settle, `STRIPE_FEE_SETTLEMENT_PENDING` is
 * written to `dlq_events` and the run ends cleanly — Entry 1 is never failed or reversed.
 */
import { NonRetriableError } from "inngest";
import { inngest } from "@/inngest/client";
import { recordDlqEvent } from "@/inngest/dlq";
import { canPostToQbo } from "@/server/pipeline/ledger-mode";
import { IDEMPOTENCY_BY_EVENT_ID } from "@/server/sre/idempotency";
import {
  defaultWooLedgerQboDeps,
  runWooStripeFeeLeg,
  WOO_STRIPE_FEE_SETTLE_EVENT,
  type WooLedgerOrderInput,
  type WooLedgerQboDeps,
  type WooStripeFeeOutcome,
} from "@/server/woocommerce/ledger-leg";
import { STRIPE_FEE_PENDING_RETRY_DELAY } from "@/server/woocommerce/stripe-fee";
import { fetchWooOrder } from "@/server/woocommerce/woo-rest-client";

export const WOO_STRIPE_FEE_FUNCTION_ID = "woo-settle-stripe-fee" as const;
export const STRIPE_FEE_SETTLEMENT_PENDING = "STRIPE_FEE_SETTLEMENT_PENDING" as const;
/** 6 reads x 2m sleeps ~= 10 minutes of Stripe settlement / key-rotation grace. */
export const STRIPE_FEE_MAX_ATTEMPTS = 6;

/** Stripe-side conditions that resolve on their own (or by an operator) within minutes. */
const RETRYABLE_ERROR_CODES = new Set(["key_missing", "unauthorized", "test_key_in_live", "http_error"]);

export type WooStripeFeeEventData = {
  wooOrderId: string;
  docNumber: string;
  paymentId: string;
  txnDate: string;
};

export type WooStripeFeeStep = {
  run: <T>(id: string, fn: () => Promise<T>) => Promise<T>;
  sleep: (id: string, duration: string) => Promise<unknown>;
};

export type WooStripeFeeDeps = {
  fetchOrder: (wooOrderId: string) => Promise<Record<string, unknown> | null>;
  qboDeps: Pick<
    WooLedgerQboDeps,
    | "findExistingByDocNumber"
    | "findExistingByDocNumbers"
    | "postJournalEntry"
    | "retrieveStripeFee"
    | "retrieveStripeFeeForLookup"
    | "claimLock"
  >;
  canPost: () => boolean;
  recordPending: (input: { wooOrderId: string; message: string; detail: Record<string, unknown> }) => Promise<void>;
  env?: Record<string, string | undefined>;
};

export function defaultWooStripeFeeDeps(): WooStripeFeeDeps {
  return {
    fetchOrder: (wooOrderId) => fetchWooOrder(wooOrderId),
    qboDeps: defaultWooLedgerQboDeps,
    canPost: () => canPostToQbo("woo"),
    recordPending: async ({ wooOrderId, message, detail }) => {
      await recordDlqEvent({
        runId: `stripe-fee-pending:${wooOrderId}`,
        functionId: WOO_STRIPE_FEE_FUNCTION_ID,
        eventName: WOO_STRIPE_FEE_SETTLE_EVENT,
        errorName: STRIPE_FEE_SETTLEMENT_PENDING,
        errorMessage: message,
        originalEvent: { wooOrderId, ...detail },
      });
    },
  };
}

export function parseWooStripeFeeEvent(data: unknown): WooStripeFeeEventData {
  const rec = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const str = (key: string) => (typeof rec[key] === "string" ? (rec[key] as string).trim() : String(rec[key] ?? "").trim());
  const parsed = {
    wooOrderId: str("wooOrderId"),
    docNumber: str("docNumber"),
    paymentId: str("paymentId"),
    txnDate: str("txnDate"),
  };
  if (!/^\d+$/.test(parsed.wooOrderId) || !parsed.docNumber || !parsed.paymentId || !/^\d{4}-\d{2}-\d{2}$/.test(parsed.txnDate)) {
    throw new NonRetriableError(`${WOO_STRIPE_FEE_SETTLE_EVENT} requires wooOrderId, docNumber, paymentId and txnDate (YYYY-MM-DD).`);
  }
  return parsed;
}

/** Done = nothing left to book. Retry = sleep 2m and re-read. Anything else parks in the DLQ. */
export function classifyStripeFeeOutcome(outcome: WooStripeFeeOutcome): "done" | "retry" | "park" {
  switch (outcome.status) {
    case "posted":
    case "zero_fee":
    case "not_stripe":
      return "done";
    case "pending":
      return "retry";
    case "error":
      return outcome.code === undefined || RETRYABLE_ERROR_CODES.has(outcome.code) ? "retry" : "park";
    default:
      return "park";
  }
}

export async function runWooStripeFeeSettlement({
  event,
  step,
  deps = defaultWooStripeFeeDeps(),
}: {
  event: { data: unknown };
  step: WooStripeFeeStep;
  deps?: WooStripeFeeDeps;
}) {
  const data = parseWooStripeFeeEvent(event.data);
  const park = async (reason: string, detail: Record<string, unknown>) => {
    await step.run("record-stripe-fee-settlement-pending", () =>
      deps.recordPending({
        wooOrderId: data.wooOrderId,
        message: `Woo order ${data.wooOrderId} Stripe fee not booked (${reason}); Entry 1 ${data.docNumber} stands. Replay woo/order.settle-stripe-fee once resolved.`,
        detail: { ...data, reason, ...detail },
      }),
    );
    return { ok: false as const, parked: STRIPE_FEE_SETTLEMENT_PENDING, reason, wooOrderId: data.wooOrderId };
  };

  const canPost = await step.run("resolve-qbo-gate", async () => deps.canPost());
  if (!canPost) return park("qbo_not_live", {});

  const order = await step.run("fetch-woo-order", () => deps.fetchOrder(data.wooOrderId));
  if (!order) return park("woo_order_not_found", {});

  let last: WooStripeFeeOutcome = { status: "lookup_unavailable" };
  for (let attempt = 1; attempt <= STRIPE_FEE_MAX_ATTEMPTS; attempt += 1) {
    last = await step.run(`settle-stripe-fee-${attempt}`, () =>
      runWooStripeFeeLeg({
        order: order as WooLedgerOrderInput,
        docNumber: data.docNumber,
        paymentId: data.paymentId,
        txnDate: data.txnDate,
        qboDeps: deps.qboDeps,
        env: deps.env,
      }),
    );
    const verdict = classifyStripeFeeOutcome(last);
    if (verdict === "done") {
      return { ok: true as const, wooOrderId: data.wooOrderId, attempts: attempt, outcome: last };
    }
    if (verdict === "park") return park(last.status, { outcome: last, attempts: attempt });
    if (attempt < STRIPE_FEE_MAX_ATTEMPTS) {
      await step.sleep(`await-stripe-balance-transaction-${attempt}`, STRIPE_FEE_PENDING_RETRY_DELAY);
    }
  }
  return park(`${last.status}_after_${STRIPE_FEE_MAX_ATTEMPTS}_attempts`, { outcome: last });
}

export const settleWooStripeFee = inngest.createFunction(
  {
    id: WOO_STRIPE_FEE_FUNCTION_ID,
    name: "Settle Woo Stripe Fee (Entry 2)",
    triggers: [{ event: WOO_STRIPE_FEE_SETTLE_EVENT }],
    idempotency: IDEMPOTENCY_BY_EVENT_ID,
    concurrency: [{ limit: 1, key: "event.data.wooOrderId" }],
    throttle: { limit: 30, period: "1m" },
    retries: 3,
  },
  async ({ event, step }) =>
    runWooStripeFeeSettlement({ event, step: step as unknown as WooStripeFeeStep }),
);

/**
 * PR #13.1 / PR #14 — `woo/order.settle-stripe-fee`: Entry 2 (Stripe processing fee).
 *
 * Tier 1: `STRIPE_RESTRICTED_READ_KEY` / `STRIPE_SECRET_KEY` → balance_transaction.fee.
 * Tier 2 (PR #14 zero-key): poll Woo REST `_stripe_fee` / `_wcpay_transaction_fee` with
 * backoff 0s → 15s → 60s → 5m, then park `STRIPE_FEE_SETTLEMENT_PENDING`.
 */
import { NonRetriableError } from "inngest";
import { inngest } from "@/inngest/client";
import { recordDlqEvent } from "@/inngest/dlq";
import { canPostToQbo } from "@/server/pipeline/ledger-mode";
import { IDEMPOTENCY_BY_EVENT_ID } from "@/server/sre/idempotency";
import {
  defaultWooLedgerQboDeps,
  runWooStripeFeeLeg,
  WOO_POS_MERCHANT_ID,
  WOO_STRIPE_FEE_SETTLE_EVENT,
  type WooLedgerOrderInput,
  type WooLedgerQboDeps,
  type WooStripeFeeOutcome,
} from "@/server/woocommerce/ledger-leg";
import {
  extractVerifiedWooMetaStripeFeeCents,
  resolveStripeReadKey,
  StripeFeeLookupError,
  STRIPE_FEE_PENDING_RETRY_DELAY,
  wooMetaFeeBalanceTransactionId,
} from "@/server/woocommerce/stripe-fee";
import { fetchWooOrder } from "@/server/woocommerce/woo-rest-client";
import {
  buildStripeFeeEntry,
  stripeLedgerAccountsFromEnv,
  STRIPE_FEE_LEG,
  STRIPE_LEDGER_ACCOUNT_ENV,
} from "@/server/ledger/customer-deposit";
import { wooFeeDocNumberCandidates } from "@/server/ledger/ledger-doc-numbers";
import {
  noQboPostLock,
  postIdempotentQboJournalOrDeposit,
} from "@/server/ledger/post-idempotent-qbo";
import {
  appendCcLineagePrivateNote,
  wooAttributionFromMeta,
  wooCouponCodes,
} from "@/server/ledger/cc-lineage";
import { qboRequestId } from "@/server/sre/idempotency";

export const WOO_STRIPE_FEE_FUNCTION_ID = "woo-settle-stripe-fee" as const;
export const STRIPE_FEE_SETTLEMENT_PENDING =
  "STRIPE_FEE_SETTLEMENT_PENDING" as const;

/** Concern 1.1 exact Woo meta backoff schedule. */
export const WOO_META_FEE_BACKOFF = [
  { sleepId: null, duration: null },
  { sleepId: "wait-wc-stripe-wh-1", duration: "15s" },
  { sleepId: "wait-wc-stripe-wh-2", duration: "60s" },
  { sleepId: "wait-wc-stripe-wh-3", duration: "5m" },
] as const;

/** Legacy Stripe-key retry budget (kept when a key is present). */
export const STRIPE_FEE_MAX_ATTEMPTS = 6;
export { STRIPE_FEE_PENDING_RETRY_DELAY };

const RETRYABLE_ERROR_CODES = new Set([
  "key_missing",
  "unauthorized",
  "test_key_in_live",
  "http_error",
]);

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
  recordPending: (input: {
    wooOrderId: string;
    message: string;
    detail: Record<string, unknown>;
  }) => Promise<void>;
  env?: Record<string, string | undefined>;
  hasStripeReadKey?: (env?: Record<string, string | undefined>) => boolean;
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
    hasStripeReadKey: (env) => {
      try {
        resolveStripeReadKey(env ?? process.env);
        return true;
      } catch (error) {
        return error instanceof StripeFeeLookupError &&
          error.code === "key_missing"
          ? false
          : true;
      }
    },
  };
}

export function parseWooStripeFeeEvent(data: unknown): WooStripeFeeEventData {
  const rec = (data && typeof data === "object" ? data : {}) as Record<
    string,
    unknown
  >;
  const str = (key: string) =>
    typeof rec[key] === "string"
      ? (rec[key] as string).trim()
      : String(rec[key] ?? "").trim();
  const parsed = {
    wooOrderId: str("wooOrderId"),
    docNumber: str("docNumber"),
    paymentId: str("paymentId"),
    txnDate: str("txnDate"),
  };
  if (
    !/^\d+$/.test(parsed.wooOrderId) ||
    !parsed.docNumber ||
    !parsed.paymentId ||
    !/^\d{4}-\d{2}-\d{2}$/.test(parsed.txnDate)
  ) {
    throw new NonRetriableError(
      `${WOO_STRIPE_FEE_SETTLE_EVENT} requires wooOrderId, docNumber, paymentId and txnDate (YYYY-MM-DD).`,
    );
  }
  return parsed;
}

export function classifyStripeFeeOutcome(
  outcome: WooStripeFeeOutcome,
): "done" | "retry" | "park" {
  switch (outcome.status) {
    case "posted":
    case "zero_fee":
    case "not_stripe":
      return "done";
    case "pending":
      return "retry";
    case "error":
      return outcome.code === undefined ||
        RETRYABLE_ERROR_CODES.has(outcome.code)
        ? "retry"
        : "park";
    default:
      return "park";
  }
}

async function postVerifiedWooMetaFee(input: {
  order: WooLedgerOrderInput;
  docNumber: string;
  paymentId: string;
  txnDate: string;
  feeUsdCents: number;
  sourceMetaKey: string;
  qboDeps: WooStripeFeeDeps["qboDeps"];
  env?: Record<string, string | undefined>;
}): Promise<WooStripeFeeOutcome> {
  const env = input.env ?? process.env;
  const { accounts, missing } = stripeLedgerAccountsFromEnv(env);
  if (!accounts.stripeClearingAccountId || !accounts.merchantFeesAccountId) {
    return {
      status: "accounts_unconfigured",
      paymentIntentId: null,
      balanceTransactionId: wooMetaFeeBalanceTransactionId(
        input.order.id,
        input.sourceMetaKey,
      ),
      feeCents: input.feeUsdCents,
      missing: missing.filter(
        (name) =>
          name === STRIPE_LEDGER_ACCOUNT_ENV.stripeClearing ||
          name === STRIPE_LEDGER_ACCOUNT_ENV.merchantFees,
      ),
    };
  }
  const feeDocNumbers = wooFeeDocNumberCandidates(String(input.order.id));
  const balanceTransactionId = wooMetaFeeBalanceTransactionId(
    input.order.id,
    input.sourceMetaKey,
  );
  const entry = buildStripeFeeEntry({
    txnDate: input.txnDate,
    docNumber: feeDocNumbers[0],
    orderRef: input.docNumber,
    fee: { balanceTransactionId, feeCents: input.feeUsdCents },
    accounts: {
      stripeClearingAccountId: accounts.stripeClearingAccountId,
      merchantFeesAccountId: accounts.merchantFeesAccountId,
    },
  });
  if (!entry) {
    return { status: "zero_fee", paymentIntentId: null, balanceTransactionId };
  }
  const feeBody: Record<string, unknown> = {
    ...entry,
    PrivateNote: appendCcLineagePrivateNote(entry.PrivateNote, {
      wooOrderId: input.order.id,
      paymentId: input.paymentId,
      source: "woocommerce",
      coupons: wooCouponCodes(input.order.coupon_lines),
      attr: wooAttributionFromMeta(input.order.meta_data),
    }),
  };
  const posted = await postIdempotentQboJournalOrDeposit({
    docNumbers: feeDocNumbers,
    requestId: qboRequestId(
      `${WOO_POS_MERCHANT_ID}:${input.paymentId}`,
      STRIPE_FEE_LEG,
    ),
    body: feeBody,
    lane: "woo",
    findByDocNumber: input.qboDeps.findExistingByDocNumbers
      ? input.qboDeps.findExistingByDocNumbers
      : async (docs) => {
          for (const doc of docs) {
            const hit = await input.qboDeps.findExistingByDocNumber(doc);
            if (hit) return hit;
          }
          return null;
        },
    postJournal: input.qboDeps.postJournalEntry,
    claimLock: input.qboDeps.claimLock ?? noQboPostLock,
    env,
  });
  return {
    status: "posted",
    paymentIntentId: null,
    balanceTransactionId,
    feeCents: input.feeUsdCents,
    docNumber: posted.docNumber ?? feeDocNumbers[0],
    journalEntryId: posted.journalEntryId,
  };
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
  const env = deps.env ?? process.env;
  const park = async (reason: string, detail: Record<string, unknown>) => {
    await step.run("record-stripe-fee-settlement-pending", () =>
      deps.recordPending({
        wooOrderId: data.wooOrderId,
        message: `Woo order ${data.wooOrderId} Stripe fee not booked (${reason}); Entry 1 ${data.docNumber} stands. Replay woo/order.settle-stripe-fee once resolved.`,
        detail: { ...data, reason, ...detail },
      }),
    );
    return {
      ok: false as const,
      parked: STRIPE_FEE_SETTLEMENT_PENDING,
      reason,
      wooOrderId: data.wooOrderId,
    };
  };

  const canPost = await step.run("resolve-qbo-gate", async () =>
    deps.canPost(),
  );
  if (!canPost) return park("qbo_not_live", {});

  const hasKey = await step.run("resolve-stripe-key-presence", async () =>
    (deps.hasStripeReadKey ?? defaultWooStripeFeeDeps().hasStripeReadKey!)(env),
  );

  // Tier 1 — Stripe restricted read key present: existing balance_transaction path.
  if (hasKey) {
    const order = await step.run("fetch-woo-order", () =>
      deps.fetchOrder(data.wooOrderId),
    );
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
          env,
        }),
      );
      const verdict = classifyStripeFeeOutcome(last);
      if (verdict === "done") {
        return {
          ok: true as const,
          wooOrderId: data.wooOrderId,
          attempts: attempt,
          outcome: last,
          tier: "stripe_key" as const,
        };
      }
      if (verdict === "park")
        return park(last.status, { outcome: last, attempts: attempt });
      if (attempt < STRIPE_FEE_MAX_ATTEMPTS) {
        await step.sleep(
          `await-stripe-balance-transaction-${attempt}`,
          STRIPE_FEE_PENDING_RETRY_DELAY,
        );
      }
    }
    return park(`${last.status}_after_${STRIPE_FEE_MAX_ATTEMPTS}_attempts`, {
      outcome: last,
    });
  }

  // Tier 2 — Zero-key Woo REST meta polling (Concern 1.1 exact backoff).
  let lastMeta: ReturnType<typeof extractVerifiedWooMetaStripeFeeCents> = {
    kind: "NOT_YET_WRITTEN",
  };
  for (let i = 0; i < WOO_META_FEE_BACKOFF.length; i += 1) {
    const slot = WOO_META_FEE_BACKOFF[i]!;
    if (slot.sleepId && slot.duration) {
      await step.sleep(slot.sleepId, slot.duration);
    }
    const order = await step.run(`fetch-woo-order-meta-${i}`, () =>
      deps.fetchOrder(data.wooOrderId),
    );
    if (!order) return park("woo_order_not_found", { attempt: i });

    lastMeta = await step.run(`extract-woo-meta-fee-${i}`, async () =>
      extractVerifiedWooMetaStripeFeeCents(order as WooLedgerOrderInput),
    );

    if (lastMeta.kind === "CURRENCY_OR_MATH_MISMATCH") {
      return park("woo_meta_math_mismatch", { attempt: i, meta: lastMeta });
    }
    if (lastMeta.kind === "FOUND") {
      const outcome = await step.run(`post-woo-meta-fee-${i}`, () =>
        postVerifiedWooMetaFee({
          order: order as WooLedgerOrderInput,
          docNumber: data.docNumber,
          paymentId: data.paymentId,
          txnDate: data.txnDate,
          feeUsdCents: lastMeta.kind === "FOUND" ? lastMeta.feeUsdCents : 0,
          sourceMetaKey:
            lastMeta.kind === "FOUND" ? lastMeta.sourceMetaKey : "_stripe_fee",
          qboDeps: deps.qboDeps,
          env,
        }),
      );
      if (outcome.status === "posted" || outcome.status === "zero_fee") {
        return {
          ok: true as const,
          wooOrderId: data.wooOrderId,
          attempts: i + 1,
          outcome,
          tier: "woo_meta" as const,
        };
      }
      return park(outcome.status, { outcome, attempt: i, meta: lastMeta });
    }
  }

  return park("NOT_YET_WRITTEN_after_woo_meta_backoff", { meta: lastMeta });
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
    runWooStripeFeeSettlement({
      event,
      step: step as unknown as WooStripeFeeStep,
    }),
);

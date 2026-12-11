/**
 * Step 8 — WooCommerce -> QuickBooks Online Customer Deposit Ledger Leg.
 *
 * Modes (PR #13.1: `ORDER_PIPELINE_MODE` is the single master, fail-closed to `log`; the legacy
 * `WOO_LEDGER_MODE` / `QBO_LEDGER_MODE` lane flags are only reported while the master is not live
 * and can never open a QBO POST on their own):
 *  - Woo lane not `live`: structured `ledger-containment` dry run (`ledger_dry_run`).
 *  - Woo lane `live` but `canPostToQbo("woo")` false (order master not live): stages tax/line
 *    telemetry and marks the saga `COMPLETED` at `ledger_staged_for_qbo` (unless
 *    `WOO_QBO_INVOICE_STEP8_ENABLED=true`, which parks at `awaiting_ledger_step_8`).
 *  - `QBO_LEDGER_KILL_SWITCH=true` while the order master is live: parks the deposit in
 *    `dlq_events` (`QBO_LEDGER_KILL_SWITCH_PARKED`) and leaves the saga IN_PROGRESS — never a
 *    silent success.
 *  - Live:
 *      1. Path B admission: denylist + `WOO_LIVE_MIN_ORDER_ID` + `WOO_LIVE_CUTOVER_AT_ISO`
 *         (`QBO_LEDGER_CUTOVER_AT` alone never admits a Woo order; it is an extra block).
 *      2. $0 100%-coupon orders complete as `NOOP_ZERO_DOLLAR_PROMO` without a JournalEntry.
 *      3. Clearing: Stripe -> `QBO_STRIPE_CLEARING_ACCOUNT_ID` (fallback
 *         `QBO_GATEWAY_CLEARING_ACCOUNT_ID`); bacs / cheque / cod ->
 *         `QBO_UNDEPOSITED_FUNDS_ACCOUNT_ID` (no Stripe fee). Customer Deposits from env only.
 *      4. Finds or creates the QBO Customer by normalized billing email.
 *      5. Posts Entry 1 via `postIdempotentQboJournalOrDeposit` under `WOO-DEP-<id>` (adopts the
 *         legacy `WOO-<id>`), stamps CC-LINEAGE, and records the capital event in `pos_receipts`.
 *      6. Stripe orders return `stripeFee.status = "fanout_required"`; woo-order.ts sends
 *         `woo/order.settle-stripe-fee` and `woo-stripe-fee.ts` books Entry 2 asynchronously.
 *      7. Defense-in-depth: any QBO accounting/auth/config error queues cleanly into
 *         `ledger_triage` and NEVER fails or rolls back the Katana SO/MO saga.
 */
import { and, eq } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { ledger_triage, pos_receipts } from "@/server/db/schema";
import {
  findOrCreateQboCustomer,
  findQboJournalEntryByDocNumber,
  findQboJournalEntryByDocNumbers,
  postQboCustomerDepositJournalEntry,
  resolveQboDepositAccounts,
  type QboJournalEntryMatch,
} from "@/server/integrations/qbo/client";
import {
  STRIPE_FEE_LEG,
  STRIPE_LEDGER_ACCOUNT_ENV,
  accountingDate,
  buildCustomerDepositEntry,
  buildStripeFeeEntry,
  buildStripeSaleEntry,
  normalizeCustomerEmail,
  normalizeZip5,
  qboAmountToCents,
  stripCloverPaymentPrefix,
  stripeLedgerAccountsFromEnv,
  type LedgerTriageReason,
} from "@/server/ledger/customer-deposit";
import {
  wooDepositDocNumberCandidates,
  wooFeeDocNumberCandidates,
} from "@/server/ledger/ledger-doc-numbers";
import {
  noQboPostLock,
  postIdempotentQboJournalOrDeposit,
  withQboDocNumberAdvisoryLock,
  type QboPostClaimLock,
} from "@/server/ledger/post-idempotent-qbo";
import {
  appendCcLineagePrivateNote,
  wooAttributionFromMeta,
  wooCouponCodes,
} from "@/server/ledger/cc-lineage";
import {
  STRIPE_FEE_PENDING_RETRY_DELAY,
  StripeFeeLookupError,
  isWooStripeOrder,
  isWooWireLikePaymentMethod,
  resolveStripeFeeLookupFromOrder,
  retrieveStripeFeeCents,
  retrieveStripeFeeForLookup,
  type StripeFeeLookup,
  type StripeFeeLookupErrorCode,
  type StripeFeeLookupRef,
} from "@/server/woocommerce/stripe-fee";
import { moneyToCents } from "@/server/woocommerce/price-floor-hold";
import {
  canPostToQbo,
  getLedgerMode,
  isOrderPipelineLive,
  isQboLedgerKillSwitch,
  type LedgerPipelineMode,
} from "@/server/pipeline/ledger-mode";
import { qboRequestId } from "@/server/sre/idempotency";
import { sagaStore, type SagaStore } from "@/server/sre/saga-store";
import { WOO_SAGA_TYPE } from "@/server/woocommerce/ingress";
import {
  buildQboTaxPassthroughPayload,
  computeWooTaxCentsBalance,
  extractTaxJarTelemetry,
  type TaxJarOrderTelemetry,
} from "@/server/woocommerce/taxjar-passthrough";
import {
  isSolanaBeachExcluded,
  solanaBeachSkipped,
} from "@/server/ledger/solana-beach-exclusion";
import {
  PRE_CUTOVER_TRIAGE_REASON,
  evaluateWooOrderQboLedgerAdmission,
  isPreCutoverPayment,
  parseQboLedgerCutoverAt,
  preCutoverTriageDetail,
} from "@/server/ledger/qbo-ledger-cutover";

export const WOO_LEDGER_DRY_RUN_STEP = "ledger_dry_run";
export const WOO_LEDGER_AWAITING_STEP = "awaiting_ledger_step_8";
/** Terminal step when the Woo lane is live while QBO posting is closed (order master not live). */
export const WOO_LEDGER_STAGED_STEP = "ledger_staged_for_qbo";
/** Terminal step when Step 8 posted (or idempotently matched) the QBO deposit. */
export const WOO_LEDGER_POSTED_STEP = "ledger_posted_to_qbo";
/** Terminal step when Step 8 caught a QBO/config issue and queued `ledger_triage` without failing the Katana saga. */
export const WOO_LEDGER_TRIAGED_STEP = "ledger_triaged_for_qbo";
/** Terminal step when Solana Beach is hard-excluded from Arizona QBO (separate books). */
export const WOO_LEDGER_SOLANA_SKIPPED_STEP = "ledger_skipped_solana_beach";
/** Non-terminal step: `QBO_LEDGER_KILL_SWITCH=true` parked the deposit in `dlq_events`. */
export const WOO_LEDGER_KILL_SWITCH_PARKED_STEP = "ledger_parked_qbo_kill_switch";
/** Terminal step: authorized $0 100%-coupon order, nothing to book. */
export const WOO_LEDGER_NOOP_ZERO_DOLLAR_PROMO_STEP = "ledger_noop_zero_dollar_promo";
export const NOOP_ZERO_DOLLAR_PROMO = "NOOP_ZERO_DOLLAR_PROMO" as const;
export const QBO_LEDGER_KILL_SWITCH_PARKED = "QBO_LEDGER_KILL_SWITCH_PARKED" as const;
export const WOO_STRIPE_FEE_SETTLE_EVENT = "woo/order.settle-stripe-fee" as const;
export const WOO_UNDEPOSITED_FUNDS_ACCOUNT_ENV = "QBO_UNDEPOSITED_FUNDS_ACCOUNT_ID" as const;
export const WOO_POS_MERCHANT_ID = "woocommerce";

export type WooLedgerOrderInput = {
  id: number | string;
  currency?: string | null;
  total?: string | number | null;
  date_paid?: string | null;
  date_created_gmt?: string | null;
  transaction_id?: string | null;
  payment_method?: string | null;
  meta_data?: ReadonlyArray<{ key?: string; value?: unknown }> | null;
  coupon_lines?: ReadonlyArray<unknown> | null;
  billing?: {
    first_name?: string | null;
    last_name?: string | null;
    company?: string | null;
    email?: string | null;
    phone?: string | null;
    address_1?: string | null;
    address_2?: string | null;
    city?: string | null;
    state?: string | null;
    postcode?: string | null;
    country?: string | null;
  } | null;
  shipping?: {
    first_name?: string | null;
    last_name?: string | null;
  } | null;
  shipping_lines?: ReadonlyArray<{
    method_id?: string | null;
    method_title?: string | null;
    instance_id?: string | null;
    [key: string]: unknown;
  }> | null | unknown[];
  line_items?: ReadonlyArray<{
    id?: number | string | null;
    sku?: string | null;
    name?: string | null;
    quantity?: number | null;
    total?: string | number | null;
    total_tax?: string | number | null;
  }>;
} & Partial<Parameters<typeof extractTaxJarTelemetry>[0]>;

export type WooLedgerQboDeps = {
  resolveAccounts: typeof resolveQboDepositAccounts;
  findOrCreateCustomer: typeof findOrCreateQboCustomer;
  findExistingByDocNumber: typeof findQboJournalEntryByDocNumber;
  /** Layer 2 SOQL over every candidate in one query; falls back to `findExistingByDocNumber`. */
  findExistingByDocNumbers?: (docNumbers: readonly string[]) => Promise<QboJournalEntryMatch | null>;
  postJournalEntry: typeof postQboCustomerDepositJournalEntry;
  /** Layer 1 advisory lock; absent = no lock (unit fakes). */
  claimLock?: QboPostClaimLock;
  recordPostedReceipt: (input: {
    paymentId: string;
    orderNo: string;
    quoteRef: string;
    customerEmail: string;
    qboCustomerId: string;
    amountCents: number;
    paidAt: Date;
    txnDate: string;
    requestId: string;
    journalEntryId: string;
  }) => Promise<void>;
  recordTriageReceipt: (input: {
    paymentId: string;
    orderNo: string;
    quoteRef: string;
    customerEmail: string | null;
    qboCustomerId: string | null;
    amountCents: number | null;
    paidAt: Date;
    txnDate: string;
    requestId: string;
    reason: LedgerTriageReason;
    detail: string | null;
    snapshot: Record<string, unknown>;
  }) => Promise<void>;
  /** `QBO_LEDGER_KILL_SWITCH` parking into `dlq_events`. Absent = default `recordDlqEvent`. */
  parkKillSwitch?: (input: { wooOrderId: string; docNumber: string; amountCents: number | null }) => Promise<void>;
  /** PaymentIntent fee lookup. */
  retrieveStripeFee?: (paymentIntentId: string) => Promise<StripeFeeLookup>;
  /** Polymorphic (pi_ / ch_ / py_) fee lookup; preferred over `retrieveStripeFee` when present. */
  retrieveStripeFeeForLookup?: (ref: StripeFeeLookupRef) => Promise<StripeFeeLookup>;
};

export type WooStripeFeeOutcome =
  | { status: "not_stripe" }
  | { status: "lookup_unavailable" }
  | {
      status: "fanout_required";
      event: typeof WOO_STRIPE_FEE_SETTLE_EVENT;
      paymentIntentId: string | null;
      lookup: StripeFeeLookupRef;
      docNumber: string;
      paymentId: string;
      txnDate: string;
    }
  | {
      status: "pending";
      paymentIntentId: string | null;
      reason: string;
      retryAfter: typeof STRIPE_FEE_PENDING_RETRY_DELAY;
    }
  | {
      status: "accounts_unconfigured";
      paymentIntentId: string | null;
      balanceTransactionId: string;
      feeCents: number;
      missing: string[];
    }
  | { status: "zero_fee"; paymentIntentId: string | null; balanceTransactionId: string }
  | {
      status: "posted";
      paymentIntentId: string | null;
      balanceTransactionId: string;
      feeCents: number;
      docNumber: string;
      journalEntryId: string;
    }
  | { status: "error"; paymentIntentId: string | null; detail: string; code?: StripeFeeLookupErrorCode };

export type WooLedgerLegResult = {
  mode: LedgerPipelineMode;
  dryRun: boolean;
  /** The saga `current_step` that was written. */
  marker:
    | typeof WOO_LEDGER_DRY_RUN_STEP
    | typeof WOO_LEDGER_AWAITING_STEP
    | typeof WOO_LEDGER_STAGED_STEP
    | typeof WOO_LEDGER_POSTED_STEP
    | typeof WOO_LEDGER_TRIAGED_STEP
    | typeof WOO_LEDGER_SOLANA_SKIPPED_STEP
    | typeof WOO_LEDGER_KILL_SWITCH_PARKED_STEP
    | typeof WOO_LEDGER_NOOP_ZERO_DOLLAR_PROMO_STEP;
  qboJournalEntryId?: string | null;
  /** Entry 1 DocNumber actually matched/posted (new `WOO-DEP-` or adopted legacy `WOO-`). */
  qboDocNumber?: string | null;
  triageReason?: LedgerTriageReason | null;
  /** Woo Path B admission reason when the order was blocked from QBO. */
  admissionReason?: string | null;
  /** Staged QBO tax pass-through (proves TaxJar totals; never recalculated). */
  qboTaxPassthrough?: ReturnType<typeof buildQboTaxPassthroughPayload>;
  /** Present when Arizona QBO posting was cleanly bypassed for Solana Beach. */
  skipped?: "solana_beach_separate_books";
  noop?: typeof NOOP_ZERO_DOLLAR_PROMO;
  parked?: typeof QBO_LEDGER_KILL_SWITCH_PARKED;
  /** Entry 2 (Stripe processing fee): `fanout_required` on the default path. */
  stripeFee?: WooStripeFeeOutcome;
};

function sanitizeWooPaymentId(rawTxId: string | null | undefined, orderId: string): string {
  const stripped = stripCloverPaymentPrefix(String(rawTxId ?? "").trim());
  const cleaned = stripped.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 64);
  if (cleaned.length > 0 && !cleaned.startsWith("P:")) {
    return cleaned;
  }
  return `woo_${orderId.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 56)}`;
}

function parseOrderAmountCents(raw: string | number | null | undefined): number | null {
  if (raw == null || raw === "") return null;
  const cleaned = String(raw).replace(/[$,\s]/g, "").trim();
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num <= 0) return null;
  try {
    return qboAmountToCents(Number(num.toFixed(2)));
  } catch {
    return null;
  }
}

function resolvePaidEpochMs(datePaid: string | null | undefined): number {
  if (typeof datePaid === "string" && datePaid.trim()) {
    const ms = Date.parse(datePaid);
    if (Number.isFinite(ms)) return ms;
  }
  return Date.now();
}

function pickAccountId(env: Record<string, string | undefined>, name: string): string | null {
  const value = env[name]?.trim().replace(/^["']|["']$/g, "");
  return value && /^\d{1,20}$/.test(value) ? value : null;
}

function errorDetail(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 240) : String(error).slice(0, 240);
}

/** Layer 2 lookup from the deps: one IN query when available, else each candidate in order. */
function docNumberFinder(
  deps: Pick<WooLedgerQboDeps, "findExistingByDocNumber" | "findExistingByDocNumbers">,
): (docNumbers: readonly string[]) => Promise<QboJournalEntryMatch | null> {
  if (deps.findExistingByDocNumbers) return deps.findExistingByDocNumbers;
  return async (docNumbers) => {
    for (const doc of docNumbers) {
      const hit = await deps.findExistingByDocNumber(doc);
      if (hit?.id) return hit;
    }
    return null;
  };
}

export const defaultWooLedgerQboDeps: WooLedgerQboDeps = {
  resolveAccounts: () => resolveQboDepositAccounts(process.env),
  findOrCreateCustomer: findOrCreateQboCustomer,
  findExistingByDocNumber: findQboJournalEntryByDocNumber,
  findExistingByDocNumbers: findQboJournalEntryByDocNumbers,
  postJournalEntry: postQboCustomerDepositJournalEntry,
  claimLock: withQboDocNumberAdvisoryLock,
  retrieveStripeFee: (paymentIntentId) => retrieveStripeFeeCents(paymentIntentId),
  retrieveStripeFeeForLookup: (ref) => retrieveStripeFeeForLookup(ref),
  async parkKillSwitch(input) {
    const { recordDlqEvent } = await import("@/inngest/dlq");
    await recordDlqEvent({
      runId: `qbo-kill-switch:woo:${input.wooOrderId}`,
      functionId: "process-woocommerce-order",
      eventName: "woo.order.ledger-deposit",
      errorName: QBO_LEDGER_KILL_SWITCH_PARKED,
      errorMessage: `QBO_LEDGER_KILL_SWITCH=true: Woo order ${input.wooOrderId} deposit ${input.docNumber} parked (not posted). Replay after the switch is cleared.`,
      originalEvent: { wooOrderId: input.wooOrderId, docNumber: input.docNumber, amountCents: input.amountCents },
    });
  },
  async recordPostedReceipt(input) {
    const db = getDb();
    const now = new Date();
    await db
      .insert(pos_receipts)
      .values({
        merchant_id: WOO_POS_MERCHANT_ID,
        clover_payment_id: input.paymentId,
        clover_order_id: input.orderNo,
        quote_ref: input.quoteRef,
        customer_email: input.customerEmail,
        qbo_customer_id: input.qboCustomerId,
        status: "posted",
        amount_cents: input.amountCents,
        currency: "USD",
        paid_at: input.paidAt,
        txn_date: input.txnDate,
        qbo_doc_type: "JournalEntry",
        qbo_request_id: input.requestId,
        qbo_journal_entry_id: input.journalEntryId,
        posted_at: now,
        last_error: null,
        updated_at: now,
      })
      .onConflictDoUpdate({
        target: [pos_receipts.merchant_id, pos_receipts.clover_payment_id],
        set: {
          clover_order_id: input.orderNo,
          quote_ref: input.quoteRef,
          customer_email: input.customerEmail,
          qbo_customer_id: input.qboCustomerId,
          status: "posted",
          amount_cents: input.amountCents,
          paid_at: input.paidAt,
          txn_date: input.txnDate,
          qbo_journal_entry_id: input.journalEntryId,
          posted_at: now,
          last_error: null,
          updated_at: now,
        },
      });
  },
  async recordTriageReceipt(input) {
    const db = getDb();
    const now = new Date();
    const [receipt] = await db
      .insert(pos_receipts)
      .values({
        merchant_id: WOO_POS_MERCHANT_ID,
        clover_payment_id: input.paymentId,
        clover_order_id: input.orderNo,
        quote_ref: input.quoteRef,
        customer_email: input.customerEmail,
        qbo_customer_id: input.qboCustomerId,
        status: "triaged",
        amount_cents: input.amountCents && input.amountCents > 0 ? input.amountCents : null,
        currency: "USD",
        paid_at: input.paidAt,
        txn_date: input.txnDate,
        qbo_doc_type: "JournalEntry",
        qbo_request_id: input.requestId,
        last_error: input.detail ? `${input.reason}: ${input.detail.slice(0, 240)}` : input.reason,
        updated_at: now,
      })
      .onConflictDoUpdate({
        target: [pos_receipts.merchant_id, pos_receipts.clover_payment_id],
        set: {
          status: "triaged",
          last_error: input.detail ? `${input.reason}: ${input.detail.slice(0, 240)}` : input.reason,
          updated_at: now,
        },
      })
      .returning({ id: pos_receipts.id });

    const receiptId =
      receipt?.id ??
      (
        await db
          .select({ id: pos_receipts.id })
          .from(pos_receipts)
          .where(
            and(
              eq(pos_receipts.merchant_id, WOO_POS_MERCHANT_ID),
              eq(pos_receipts.clover_payment_id, input.paymentId),
            ),
          )
          .limit(1)
      )[0]?.id;

    if (receiptId) {
      await db
        .insert(ledger_triage)
        .values({
          pos_receipt_id: receiptId,
          merchant_id: WOO_POS_MERCHANT_ID,
          clover_payment_id: input.paymentId,
          clover_order_id: input.orderNo,
          quote_ref: input.quoteRef,
          reason: input.reason,
          detail: input.detail ? input.detail.slice(0, 400) : null,
          snapshot: input.snapshot,
          status: "open",
        })
        .onConflictDoNothing();
    }
  },
};

/**
 * Entry 2 of the Stripe two-step clearing: DR Merchant Processing Fees | CR Stripe Clearing,
 * using ONLY `balance_transaction.fee` (never `_stripe_fee` meta, never a rate formula).
 * Polymorphic: the order may reference a `pi_` PaymentIntent or a `ch_` / `py_` Charge.
 * Posted idempotently under `WOO-FEE-<id>` (adopting the legacy `WOO-<id>-FEE`). Called by the
 * async `woo-stripe-fee` function; never fails the deposit: every outcome is returned.
 */
export async function runWooStripeFeeLeg(input: {
  order: WooLedgerOrderInput;
  /** Entry 1 DocNumber (memo reference only; the fee DocNumber derives from `order.id`). */
  docNumber: string;
  paymentId: string;
  txnDate: string;
  qboDeps: Pick<
    WooLedgerQboDeps,
    | "findExistingByDocNumber"
    | "findExistingByDocNumbers"
    | "postJournalEntry"
    | "retrieveStripeFee"
    | "retrieveStripeFeeForLookup"
    | "claimLock"
  >;
  env?: Record<string, string | undefined>;
}): Promise<WooStripeFeeOutcome> {
  if (!isWooStripeOrder(input.order)) return { status: "not_stripe" };
  const lookupRef = resolveStripeFeeLookupFromOrder(input.order);
  if (!lookupRef) {
    return { status: "error", paymentIntentId: null, detail: "Stripe order has no pi_ / ch_ / py_ id." };
  }
  const refPaymentIntentId = lookupRef.kind === "payment_intent" ? lookupRef.id : null;
  const retrieve =
    input.qboDeps.retrieveStripeFeeForLookup ??
    (lookupRef.kind === "payment_intent" && input.qboDeps.retrieveStripeFee
      ? ((ref: StripeFeeLookupRef) => input.qboDeps.retrieveStripeFee!(ref.id))
      : null);
  if (!retrieve) return { status: "lookup_unavailable" };

  let paymentIntentId: string | null = refPaymentIntentId;
  try {
    const lookup = await retrieve(lookupRef);
    paymentIntentId = lookup.paymentIntentId ?? refPaymentIntentId;
    if (lookup.pending) {
      return {
        status: "pending",
        paymentIntentId,
        reason: lookup.reason,
        retryAfter: STRIPE_FEE_PENDING_RETRY_DELAY,
      };
    }
    const { accounts, missing } = stripeLedgerAccountsFromEnv(input.env ?? process.env);
    const missingForFee = missing.filter(
      (name) =>
        name === STRIPE_LEDGER_ACCOUNT_ENV.stripeClearing || name === STRIPE_LEDGER_ACCOUNT_ENV.merchantFees,
    );
    if (!accounts.stripeClearingAccountId || !accounts.merchantFeesAccountId) {
      return {
        status: "accounts_unconfigured",
        paymentIntentId,
        balanceTransactionId: lookup.balanceTransactionId,
        feeCents: lookup.feeCents,
        missing: missingForFee,
      };
    }
    const feeDocNumbers = wooFeeDocNumberCandidates(String(input.order.id));
    const entry = buildStripeFeeEntry({
      txnDate: input.txnDate,
      docNumber: feeDocNumbers[0],
      orderRef: input.docNumber,
      fee: { balanceTransactionId: lookup.balanceTransactionId, feeCents: lookup.feeCents },
      accounts: {
        stripeClearingAccountId: accounts.stripeClearingAccountId,
        merchantFeesAccountId: accounts.merchantFeesAccountId,
      },
    });
    if (!entry) {
      return { status: "zero_fee", paymentIntentId, balanceTransactionId: lookup.balanceTransactionId };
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
      requestId: qboRequestId(`${WOO_POS_MERCHANT_ID}:${input.paymentId}`, STRIPE_FEE_LEG),
      body: feeBody,
      lane: "woo",
      findByDocNumber: docNumberFinder(input.qboDeps),
      postJournal: input.qboDeps.postJournalEntry,
      claimLock: input.qboDeps.claimLock ?? noQboPostLock,
      env: input.env,
    });
    return {
      status: "posted",
      paymentIntentId,
      balanceTransactionId: lookup.balanceTransactionId,
      feeCents: lookup.feeCents,
      docNumber: posted.docNumber ?? feeDocNumbers[0],
      journalEntryId: posted.journalEntryId,
    };
  } catch (error) {
    return {
      status: "error",
      paymentIntentId,
      detail: errorDetail(error),
      ...(error instanceof StripeFeeLookupError ? { code: error.code } : {}),
    };
  }
}

export async function runWooLedgerLeg(input: {
  order: WooLedgerOrderInput;
  orderNo: string;
  mode?: LedgerPipelineMode;
  /** Test seam: `live` forces the QBO gate open (still subject to the kill switch). */
  qboMode?: LedgerPipelineMode;
  store?: Pick<SagaStore, "setStatus">;
  taxjarTelemetry?: TaxJarOrderTelemetry;
  qboDeps?: WooLedgerQboDeps;
  env?: Record<string, string | undefined>;
  /** Optional `saga_runs` claim for the Layer 1 short-circuit (woo-order passes the deposit saga). */
  sagaClaim?: { sagaType: string; correlationKey: string };
  /** Synchronous Entry 2 (scripts / tests). The saga default fans out instead. */
  inlineStripeFee?: boolean;
}): Promise<WooLedgerLegResult> {
  const env = input.env ?? process.env;
  // Woo lane follows the ORDER_PIPELINE_MODE master (legacy WOO_LEDGER_MODE when not live).
  const mode = input.mode ?? getLedgerMode("woo", env);
  const store = input.store ?? sagaStore;
  const orderId = String(input.order.id);
  const orderNo = (input.orderNo.trim() || `WOO-${orderId}`).slice(0, 21);

  const telemetry =
    input.taxjarTelemetry ?? extractTaxJarTelemetry(input.order);
  const qboTaxPassthrough = buildQboTaxPassthroughPayload(telemetry);

  // Arizona single-realm boundary: Solana Beach pickup / books never touch AZ QBO.
  const shippingLinesForExclusion = Array.isArray(input.order.shipping_lines)
    ? input.order.shipping_lines.map((line) => {
        const row = (line ?? {}) as {
          method_id?: string | null;
          method_title?: string | null;
          instance_id?: string | null;
        };
        return {
          method_id: row.method_id ?? null,
          method_title: row.method_title ?? null,
          instance_id: row.instance_id ?? null,
        };
      })
    : null;
  if (
    isSolanaBeachExcluded({
      shippingLines: shippingLinesForExclusion,
    })
  ) {
    const skip = solanaBeachSkipped();
    console.log(
      JSON.stringify({
        tag: "ledger-solana-beach-excluded",
        fn: "woo-order-saga",
        orderId,
        orderNo: input.orderNo,
        ...skip,
      }),
    );
    await store.setStatus(WOO_SAGA_TYPE, orderId, "COMPLETED", {
      currentStep: WOO_LEDGER_SOLANA_SKIPPED_STEP,
    });
    return {
      mode,
      dryRun: mode !== "live",
      marker: WOO_LEDGER_SOLANA_SKIPPED_STEP,
      qboTaxPassthrough,
      skipped: skip.reason,
    };
  }

  // Fail closed: anything that is not exactly "live" is a dry run.
  if (mode !== "live") {
    console.log(
      JSON.stringify({
        tag: "ledger-containment",
        fn: "woo-order-saga",
        mode,
        dryRun: true,
        orderId,
        orderNo: input.orderNo,
        taxjar: {
          cart_tax: telemetry.cart_tax,
          shipping_tax: telemetry.shipping_tax,
          total_tax: telemetry.total_tax,
          shipping_total: telemetry.shipping_total,
          balanceOk: qboTaxPassthrough.CcPatioTaxTelemetry.balance.ok,
        },
        qboGlobalTaxCalculation: qboTaxPassthrough.GlobalTaxCalculation,
        qboTotalTax: qboTaxPassthrough.TxnTaxDetail.TotalTax,
      }),
    );
    await store.setStatus(WOO_SAGA_TYPE, orderId, "IN_PROGRESS", {
      currentStep: WOO_LEDGER_DRY_RUN_STEP,
    });
    return { mode, dryRun: true, marker: WOO_LEDGER_DRY_RUN_STEP, qboTaxPassthrough };
  }

  // Authorized $0 order paid entirely by coupon: no money moved, nothing to book.
  const couponCodes = wooCouponCodes(input.order.coupon_lines);
  const rawTotalCents = moneyToCents(input.order.total ?? null);
  if (rawTotalCents !== null && rawTotalCents <= 0 && couponCodes.length > 0) {
    console.log(
      JSON.stringify({ tag: "ledger-noop-zero-dollar-promo", fn: "woo-order-saga", orderId, orderNo, coupons: couponCodes }),
    );
    await store.setStatus(WOO_SAGA_TYPE, orderId, "COMPLETED", {
      currentStep: WOO_LEDGER_NOOP_ZERO_DOLLAR_PROMO_STEP,
    });
    return {
      mode,
      dryRun: false,
      marker: WOO_LEDGER_NOOP_ZERO_DOLLAR_PROMO_STEP,
      noop: NOOP_ZERO_DOLLAR_PROMO,
      qboTaxPassthrough,
    };
  }

  const qboDeps = input.qboDeps ?? defaultWooLedgerQboDeps;
  const paymentId = sanitizeWooPaymentId(input.order.transaction_id, orderId);
  const quoteRef = `GHL-WOO-${orderId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 50)}`;
  const createdAtMs = resolvePaidEpochMs(input.order.date_paid);
  const paidAt = new Date(createdAtMs);
  const txnDate = accountingDate(createdAtMs);
  const requestId = qboRequestId(`${WOO_POS_MERCHANT_ID}:${paymentId}`, "customer_deposit_je");
  const normalizedEmail = normalizeCustomerEmail(input.order.billing?.email ?? null);
  const amountCents =
    parseOrderAmountCents(input.order.total) ??
    parseOrderAmountCents(telemetry.order_total);
  const currency = (input.order.currency ?? "USD").trim().toUpperCase() || "USD";
  const wireLike = isWooWireLikePaymentMethod(input.order.payment_method);

  const triageSnapshot: Record<string, unknown> = {
    source: "woocommerce",
    orderId,
    orderNo,
    paymentId,
    paymentMethod: input.order.payment_method ?? null,
    amountCents,
    currency,
    shippingTotal: telemetry.shipping_total,
    totalTax: telemetry.total_tax,
    lineCount: Array.isArray(input.order.line_items) ? input.order.line_items.length : 0,
  };

  const parkInTriage = async (
    reason: LedgerTriageReason,
    detail: string | null,
    qboCustomerId: string | null = null,
    extra: Partial<WooLedgerLegResult> = {},
  ): Promise<WooLedgerLegResult> => {
    try {
      await qboDeps.recordTriageReceipt({
        paymentId,
        orderNo,
        quoteRef,
        customerEmail: normalizedEmail,
        qboCustomerId,
        amountCents,
        paidAt,
        txnDate,
        requestId,
        reason,
        detail,
        snapshot: triageSnapshot,
      });
    } catch (persistErr) {
      console.error(
        JSON.stringify({
          tag: "woo-ledger-triage-persist-failed",
          orderId,
          orderNo,
          reason,
          error: persistErr instanceof Error ? persistErr.message : String(persistErr),
        }),
      );
    }
    await store.setStatus(WOO_SAGA_TYPE, orderId, "COMPLETED", {
      currentStep: WOO_LEDGER_TRIAGED_STEP,
    });
    return {
      mode,
      dryRun: false,
      marker: WOO_LEDGER_TRIAGED_STEP,
      triageReason: reason,
      qboTaxPassthrough,
      ...extra,
    };
  };

  // Would this run post? (order master live, or the explicit test seam.)
  const wouldPost = input.qboMode === "live" || (input.qboMode === undefined && isOrderPipelineLive(env));
  if (wouldPost) {
    // Path B admission BEFORE QBO_LEDGER_CUTOVER_AT: dual watermarks + denylist.
    const admission = evaluateWooOrderQboLedgerAdmission(input.order, env);
    if (!admission.admitted) {
      console.warn(
        JSON.stringify({ tag: "ledger-woo-not-admitted", fn: "woo-order-saga", orderId, reason: admission.reason }),
      );
      return await parkInTriage(PRE_CUTOVER_TRIAGE_REASON, `${admission.reason}: ${admission.detail}`, null, {
        admissionReason: admission.reason,
      });
    }

    if (isQboLedgerKillSwitch(env)) {
      const depositDoc = wooDepositDocNumberCandidates(orderId)[0];
      const park = qboDeps.parkKillSwitch ?? defaultWooLedgerQboDeps.parkKillSwitch!;
      await park({ wooOrderId: orderId, docNumber: depositDoc, amountCents });
      console.warn(
        JSON.stringify({ tag: "ledger-qbo-kill-switch-parked", fn: "woo-order-saga", orderId, docNumber: depositDoc }),
      );
      await store.setStatus(WOO_SAGA_TYPE, orderId, "IN_PROGRESS", {
        currentStep: WOO_LEDGER_KILL_SWITCH_PARKED_STEP,
        lastError: QBO_LEDGER_KILL_SWITCH_PARKED,
      });
      return {
        mode,
        dryRun: false,
        marker: WOO_LEDGER_KILL_SWITCH_PARKED_STEP,
        parked: QBO_LEDGER_KILL_SWITCH_PARKED,
        qboTaxPassthrough,
      };
    }
  }

  // QBO posting closed (order master not live): stage telemetry cleanly.
  const liveQboAllowed =
    input.qboMode === "live" ||
    (input.qboMode === undefined && (input.env ? canPostToQbo("woo", input.env) : canPostToQbo("woo")));
  if (!liveQboAllowed) {
    if (process.env.WOO_QBO_INVOICE_STEP8_ENABLED === "true") {
      await store.setStatus(WOO_SAGA_TYPE, orderId, "IN_PROGRESS", {
        currentStep: WOO_LEDGER_AWAITING_STEP,
      });
      return { mode, dryRun: false, marker: WOO_LEDGER_AWAITING_STEP };
    }

    console.warn(
      JSON.stringify({
        tag: "ledger-staged",
        fn: "woo-order-saga",
        mode,
        orderId,
        orderNo: input.orderNo,
        taxjar: {
          cart_tax: telemetry.cart_tax,
          shipping_tax: telemetry.shipping_tax,
          total_tax: telemetry.total_tax,
          shipping_total: telemetry.shipping_total,
          balanceOk: qboTaxPassthrough.CcPatioTaxTelemetry.balance.ok,
        },
        qboGlobalTaxCalculation: qboTaxPassthrough.GlobalTaxCalculation,
        qboTotalTax: qboTaxPassthrough.TxnTaxDetail.TotalTax,
        message:
          "Woo ledger lane live while QBO posting is closed (ORDER_PIPELINE_MODE not live); saga completed at ledger_staged_for_qbo.",
      }),
    );
    await store.setStatus(WOO_SAGA_TYPE, orderId, "COMPLETED", {
      currentStep: WOO_LEDGER_STAGED_STEP,
    });
    return { mode, dryRun: false, marker: WOO_LEDGER_STAGED_STEP, qboTaxPassthrough };
  }

  // ---- LIVE STEP 8 -----------------------------------------------------------------------
  try {
    if (currency !== "USD") {
      return await parkInTriage("unsupported_currency", `currency=${currency}`);
    }
    if (amountCents === null || amountCents <= 0) {
      return await parkInTriage("invalid_amount", "Order total must be positive cents (no coupon_lines for a $0 promo).");
    }
    if (!normalizedEmail) {
      return await parkInTriage("customer_email_missing", "Billing email missing on Woo order.");
    }

    const cutoverAt = parseQboLedgerCutoverAt(env);
    if (cutoverAt && isPreCutoverPayment(createdAtMs, env)) {
      return await parkInTriage(
        PRE_CUTOVER_TRIAGE_REASON,
        preCutoverTriageDetail({
          paymentEpochMs: createdAtMs,
          cutoverIso: cutoverAt.toISOString(),
        }),
      );
    }

    const accounts = await qboDeps.resolveAccounts(env);
    const clearingAccountId = wireLike
      ? pickAccountId(env, WOO_UNDEPOSITED_FUNDS_ACCOUNT_ENV)
      : (pickAccountId(env, STRIPE_LEDGER_ACCOUNT_ENV.stripeClearing) ?? accounts.clearingAccountId);
    if (wireLike && !clearingAccountId) {
      return await parkInTriage(
        "accounts_unconfigured",
        `${WOO_UNDEPOSITED_FUNDS_ACCOUNT_ENV} is required for payment_method=${input.order.payment_method}.`,
      );
    }
    if (
      !clearingAccountId ||
      !accounts.customerDepositsAccountId ||
      clearingAccountId === accounts.customerDepositsAccountId
    ) {
      return await parkInTriage(
        "accounts_unconfigured",
        "Could not resolve distinct QBO Clearing and Customer Deposits accounts.",
      );
    }

    let customerId: string | null = null;
    try {
      const billing = input.order.billing;
      const cust = await qboDeps.findOrCreateCustomer({
        email: normalizedEmail,
        displayName:
          [billing?.first_name, billing?.last_name]
            .filter(Boolean)
            .join(" ")
            .trim() ||
          billing?.company?.trim() ||
          normalizedEmail,
        givenName: billing?.first_name ?? null,
        familyName: billing?.last_name ?? null,
        phone: billing?.phone ?? null,
        billingAddress: billing
          ? {
              line1: billing.address_1 ?? null,
              line2: billing.address_2 ?? null,
              city: billing.city ?? null,
              state: billing.state ?? null,
              postalCode: billing.postcode ?? null,
              country: billing.country ?? null,
            }
          : null,
        zip5: normalizeZip5(billing?.postcode ?? null),
        sourceId: orderId,
      });
      customerId = cust.id;
    } catch (custErr) {
      return await parkInTriage(
        "customer_unresolved",
        custErr instanceof Error ? custErr.message.slice(0, 200) : "Customer lookup failed",
      );
    }

    const decision = buildCustomerDepositEntry({
      payment: {
        id: paymentId,
        merchantId: WOO_POS_MERCHANT_ID,
        amountCents,
        currency,
        result: "SUCCESS",
        refunded: false,
        createdAtMs,
      },
      cloverOrderId: orderNo,
      quote: { ref: quoteRef, approved: true },
      customer: { email: normalizedEmail, qboCustomerId: customerId },
      accounts: {
        clearingAccountId,
        customerDepositsAccountId: accounts.customerDepositsAccountId,
      },
    });

    if (decision.outcome === "triage") {
      return await parkInTriage(decision.reason, decision.detail, customerId);
    }
    if (decision.outcome === "ignore") {
      return await parkInTriage("invalid_amount", decision.reason, customerId);
    }

    const depositDocNumbers = wooDepositDocNumberCandidates(orderId);
    const taxBalance = computeWooTaxCentsBalance({
      total: input.order.total,
      total_tax: input.order.total_tax,
      shipping_total: input.order.shipping_total,
      cart_tax: input.order.cart_tax,
      shipping_tax: input.order.shipping_tax,
      line_items: input.order.line_items,
      fee_lines: input.order.fee_lines,
    });
    const salesTaxPayableAccountId = pickAccountId(
      env,
      STRIPE_LEDGER_ACCOUNT_ENV.salesTaxPayable,
    );
    // PR #17A: when total_tax > 0, WOO-DEP must split CR Customer Deposits (net)
    // + CR Sales Tax Payable 1150040003 (tax, no EntityRef). Zero-tax keeps the
    // legacy 2-line DR clearing / CR deposits body from buildCustomerDepositEntry.
    let depositBody: Record<string, unknown> = decision.body as Record<string, unknown>;
    if (taxBalance.totalTaxCents > 0) {
      if (!salesTaxPayableAccountId) {
        return await parkInTriage(
          "accounts_unconfigured",
          `${STRIPE_LEDGER_ACCOUNT_ENV.salesTaxPayable} is required when order.total_tax > 0.`,
          customerId,
        );
      }
      if (!taxBalance.ok) {
        return await parkInTriage(
          "invalid_amount",
          `TaxJar penny balance failed (delta=${taxBalance.deltaCents}c taxSubDelta=${taxBalance.taxSubDeltaCents}c).`,
          customerId,
        );
      }
      const netExTaxCents =
        taxBalance.lineNetCents +
        taxBalance.feeNetCents +
        taxBalance.shippingNetCents;
      const saleEntry = buildStripeSaleEntry({
        txnDate: decision.txnDate,
        docNumber: depositDocNumbers[0],
        orderRef: orderNo,
        qboCustomerId: customerId,
        grossCents: taxBalance.grossTotalCents,
        netExTaxCents,
        totalTaxCents: taxBalance.totalTaxCents,
        roundingAdjustmentCents: taxBalance.roundingAdjustmentCents,
        taxBalanceOk: true,
        accounts: {
          stripeClearingAccountId: clearingAccountId,
          customerDepositsAccountId: accounts.customerDepositsAccountId,
          salesTaxPayableAccountId,
        },
      });
      depositBody = saleEntry as unknown as Record<string, unknown>;
    }

    const lineSummary = Array.isArray(input.order.line_items)
      ? input.order.line_items
          .slice(0, 6)
          .map((li) => `${li.sku ?? "SKU"} x${li.quantity ?? 1}`)
          .join(", ")
      : "";
    const baseNote = [
      `WooCommerce Order ${orderNo}`,
      `Tx ${paymentId}`,
      wireLike ? `Paid via ${input.order.payment_method} (Undeposited Funds)` : null,
      `Shipping $${telemetry.shipping_total.toFixed(2)}`,
      `TaxJar Tax $${telemetry.total_tax.toFixed(2)}`,
      lineSummary ? `Items: ${lineSummary}` : null,
    ]
      .filter(Boolean)
      .join(" | ");
    const journalPayload: Record<string, unknown> = {
      ...depositBody,
      DocNumber: depositDocNumbers[0],
      PrivateNote: appendCcLineagePrivateNote(baseNote, {
        wooOrderId: orderId,
        paymentId,
        source: "woocommerce",
        coupons: couponCodes,
        attr: wooAttributionFromMeta(input.order.meta_data),
      }),
    };
    const posted = await postIdempotentQboJournalOrDeposit({
      docNumbers: depositDocNumbers,
      requestId: decision.requestId,
      body: journalPayload,
      lane: "woo",
      sagaType: input.sagaClaim?.sagaType,
      correlationKey: input.sagaClaim?.correlationKey,
      findByDocNumber: docNumberFinder(qboDeps),
      postJournal: qboDeps.postJournalEntry,
      claimLock: qboDeps.claimLock ?? noQboPostLock,
      env,
    });
    const journalEntryId = posted.journalEntryId;

    await qboDeps.recordPostedReceipt({
      paymentId: decision.paymentId,
      orderNo,
      quoteRef: decision.quoteRef,
      customerEmail: decision.customerEmail,
      qboCustomerId: customerId,
      amountCents: decision.amountCents,
      paidAt,
      txnDate: decision.txnDate,
      requestId: decision.requestId,
      journalEntryId,
    });

    let stripeFee: WooStripeFeeOutcome;
    if (wireLike || !isWooStripeOrder(input.order)) {
      stripeFee = { status: "not_stripe" };
    } else if (input.inlineStripeFee) {
      stripeFee = await runWooStripeFeeLeg({
        order: input.order,
        docNumber: depositDocNumbers[0],
        paymentId,
        txnDate: decision.txnDate,
        qboDeps,
        env,
      });
    } else {
      const lookup = resolveStripeFeeLookupFromOrder(input.order);
      stripeFee = lookup
        ? {
            status: "fanout_required",
            event: WOO_STRIPE_FEE_SETTLE_EVENT,
            paymentIntentId: lookup.kind === "payment_intent" ? lookup.id : null,
            lookup,
            docNumber: depositDocNumbers[0],
            paymentId,
            txnDate: decision.txnDate,
          }
        : { status: "error", paymentIntentId: null, detail: "Stripe order has no pi_ / ch_ / py_ id." };
    }
    if (stripeFee.status !== "not_stripe") {
      const ok = stripeFee.status === "posted" || stripeFee.status === "zero_fee" || stripeFee.status === "fanout_required";
      (ok ? console.log : console.warn)(
        JSON.stringify({ tag: "ledger-stripe-fee", fn: "woo-order-saga", orderId, orderNo, ...stripeFee }),
      );
    }

    await store.setStatus(WOO_SAGA_TYPE, orderId, "COMPLETED", {
      currentStep: WOO_LEDGER_POSTED_STEP,
    });
    return {
      mode,
      dryRun: false,
      marker: WOO_LEDGER_POSTED_STEP,
      qboJournalEntryId: journalEntryId,
      qboDocNumber: posted.docNumber ?? depositDocNumbers[0],
      qboTaxPassthrough,
      stripeFee,
    };
  } catch (error) {
    // Defense-in-depth: NEVER fail or roll back the Katana SO/MO saga when QBO errors!
    return await parkInTriage("qbo_rejected", errorDetail(error));
  }
}

export const runWooOrderLedgerLeg = runWooLedgerLeg;

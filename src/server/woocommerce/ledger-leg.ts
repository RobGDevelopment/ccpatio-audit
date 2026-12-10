/**
 * Step 8 — WooCommerce -> QuickBooks Online Customer Deposit Ledger Leg.
 *
 * Modes (`WOO_LEDGER_MODE` + master `QBO_LEDGER_MODE`, fail-closed to `log`):
 *  - `WOO_LEDGER_MODE !== "live"`: structured `ledger-containment` dry run (`ledger_dry_run`).
 *  - `WOO_LEDGER_MODE === "live"` and `QBO_LEDGER_MODE !== "live"`: stages tax/line telemetry
 *    and marks the saga `COMPLETED` at `ledger_staged_for_qbo` (unless `WOO_QBO_INVOICE_STEP8_ENABLED=true`
 *    without live QBO, which parks at `awaiting_ledger_step_8`).
 *  - `WOO_LEDGER_MODE === "live"` and `QBO_LEDGER_MODE === "live"`:
 *      1. Resolves Clearing + Unearned Customer Deposits from env only
 *         (`QBO_GATEWAY_CLEARING_ACCOUNT_ID` / `QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID`) — fail closed,
 *         no Chart of Accounts name discovery.
 *      2. Finds or creates the QBO Customer by normalized billing email.
 *      3. Posts an idempotent Customer Deposit JournalEntry keyed by `DocNumber = WOO-<order.id>`
 *         and records the capital event in `pos_receipts`.
 *      4. Defense-in-depth: any QBO accounting/auth/config error queues cleanly into `ledger_triage`
 *         and NEVER fails or rolls back the Katana SO/MO saga.
 *      5. Phase 0: payments before `QBO_LEDGER_CUTOVER_AT` park as `pre_cutover` and never POST.
 *      6. Stripe orders: after the deposit, books Entry 2 (processing fee) from the authoritative
 *         `balance_transaction.fee` when `QBO_MERCHANT_FEES_ACCOUNT_ID` is set (`runWooStripeFeeLeg`).
 */
import { and, eq } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { ledger_triage, pos_receipts } from "@/server/db/schema";
import {
  findOrCreateQboCustomer,
  findQboJournalEntryByDocNumber,
  postQboCustomerDepositJournalEntry,
  resolveQboDepositAccounts,
} from "@/server/integrations/qbo/client";
import {
  STRIPE_FEE_LEG,
  STRIPE_LEDGER_ACCOUNT_ENV,
  accountingDate,
  buildCustomerDepositEntry,
  buildStripeFeeEntry,
  normalizeCustomerEmail,
  normalizeZip5,
  qboAmountToCents,
  stripCloverPaymentPrefix,
  stripeLedgerAccountsFromEnv,
  stripeLedgerDocNumbers,
  type LedgerTriageReason,
} from "@/server/ledger/customer-deposit";
import {
  STRIPE_FEE_PENDING_RETRY_DELAY,
  isWooStripeOrder,
  resolveWooStripePaymentIntentId,
  retrieveStripeFeeCents,
  type StripeFeeLookup,
} from "@/server/woocommerce/stripe-fee";
import { canPostToQbo, getLedgerMode, type LedgerPipelineMode } from "@/server/pipeline/ledger-mode";
import { qboRequestId } from "@/server/sre/idempotency";
import { sagaStore, type SagaStore } from "@/server/sre/saga-store";
import { WOO_SAGA_TYPE } from "@/server/woocommerce/ingress";
import {
  buildQboTaxPassthroughPayload,
  extractTaxJarTelemetry,
  type TaxJarOrderTelemetry,
} from "@/server/woocommerce/taxjar-passthrough";
import {
  isSolanaBeachExcluded,
  solanaBeachSkipped,
} from "@/server/ledger/solana-beach-exclusion";
import {
  PRE_CUTOVER_TRIAGE_REASON,
  isPreCutoverPayment,
  parseQboLedgerCutoverAt,
  preCutoverTriageDetail,
} from "@/server/ledger/qbo-ledger-cutover";

export const WOO_LEDGER_DRY_RUN_STEP = "ledger_dry_run";
export const WOO_LEDGER_AWAITING_STEP = "awaiting_ledger_step_8";
/** Terminal step when WOO_LEDGER_MODE=live while master QBO_LEDGER_MODE=log. */
export const WOO_LEDGER_STAGED_STEP = "ledger_staged_for_qbo";
/** Terminal step when Step 8 posted (or idempotently matched) the QBO deposit. */
export const WOO_LEDGER_POSTED_STEP = "ledger_posted_to_qbo";
/** Terminal step when Step 8 caught a QBO/config issue and queued `ledger_triage` without failing the Katana saga. */
export const WOO_LEDGER_TRIAGED_STEP = "ledger_triaged_for_qbo";
/** Terminal step when Solana Beach is hard-excluded from Arizona QBO (separate books). */
export const WOO_LEDGER_SOLANA_SKIPPED_STEP = "ledger_skipped_solana_beach";
export const WOO_POS_MERCHANT_ID = "woocommerce";

export type WooLedgerOrderInput = {
  id: number | string;
  currency?: string | null;
  total?: string | number | null;
  date_paid?: string | null;
  transaction_id?: string | null;
  payment_method?: string | null;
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
  postJournalEntry: typeof postQboCustomerDepositJournalEntry;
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
  /** `balance_transaction.fee` lookup. Absent = the fee leg reports `lookup_unavailable`. */
  retrieveStripeFee?: (paymentIntentId: string) => Promise<StripeFeeLookup>;
};

export type WooStripeFeeOutcome =
  | { status: "not_stripe" }
  | { status: "lookup_unavailable" }
  | {
      status: "pending";
      paymentIntentId: string;
      reason: string;
      retryAfter: typeof STRIPE_FEE_PENDING_RETRY_DELAY;
    }
  | {
      status: "accounts_unconfigured";
      paymentIntentId: string;
      balanceTransactionId: string;
      feeCents: number;
      missing: string[];
    }
  | { status: "zero_fee"; paymentIntentId: string; balanceTransactionId: string }
  | {
      status: "posted";
      paymentIntentId: string;
      balanceTransactionId: string;
      feeCents: number;
      docNumber: string;
      journalEntryId: string;
    }
  | { status: "error"; paymentIntentId: string | null; detail: string };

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
    | typeof WOO_LEDGER_SOLANA_SKIPPED_STEP;
  qboJournalEntryId?: string | null;
  triageReason?: LedgerTriageReason | null;
  /** Staged QBO tax pass-through (proves TaxJar totals; never recalculated). */
  qboTaxPassthrough?: ReturnType<typeof buildQboTaxPassthroughPayload>;
  /** Present when Arizona QBO posting was cleanly bypassed for Solana Beach. */
  skipped?: "solana_beach_separate_books";
  /** Entry 2 (Stripe processing fee) outcome after a live deposit post. */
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

const defaultWooLedgerQboDeps: WooLedgerQboDeps = {
  resolveAccounts: () => resolveQboDepositAccounts(process.env),
  findOrCreateCustomer: findOrCreateQboCustomer,
  findExistingByDocNumber: findQboJournalEntryByDocNumber,
  postJournalEntry: postQboCustomerDepositJournalEntry,
  retrieveStripeFee: (paymentIntentId) => retrieveStripeFeeCents(paymentIntentId),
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
 * Runs after the deposit is booked and never fails it: every outcome is returned and logged.
 *
 * TODO(wave5-orchestrator): woo-order.ts discards `stripeFee`. When it is `pending`, add
 * `step.sleep("await-stripe-balance-transaction", STRIPE_FEE_PENDING_RETRY_DELAY)` followed by
 * `step.run("post-stripe-fee-entry", () => runWooStripeFeeLeg(...))` after the deposit step.
 */
export async function runWooStripeFeeLeg(input: {
  order: WooLedgerOrderInput;
  docNumber: string;
  paymentId: string;
  txnDate: string;
  qboDeps: Pick<WooLedgerQboDeps, "findExistingByDocNumber" | "postJournalEntry" | "retrieveStripeFee">;
  env?: Record<string, string | undefined>;
}): Promise<WooStripeFeeOutcome> {
  if (!isWooStripeOrder(input.order)) return { status: "not_stripe" };
  const paymentIntentId = resolveWooStripePaymentIntentId(input.order);
  if (!paymentIntentId) {
    return { status: "error", paymentIntentId: null, detail: "Stripe order has no pi_ PaymentIntent id." };
  }
  if (!input.qboDeps.retrieveStripeFee) return { status: "lookup_unavailable" };

  try {
    const lookup = await input.qboDeps.retrieveStripeFee(paymentIntentId);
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
    const feeDocNumber = stripeLedgerDocNumbers(input.docNumber).fee;
    const entry = buildStripeFeeEntry({
      txnDate: input.txnDate,
      docNumber: feeDocNumber,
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
    const existing = await input.qboDeps.findExistingByDocNumber(feeDocNumber);
    const journalEntryId = existing?.id
      ? existing.id
      : (
          await input.qboDeps.postJournalEntry(entry as unknown as Record<string, unknown>, {
            requestId: qboRequestId(`${WOO_POS_MERCHANT_ID}:${input.paymentId}`, STRIPE_FEE_LEG),
          })
        ).journalEntryId;
    return {
      status: "posted",
      paymentIntentId,
      balanceTransactionId: lookup.balanceTransactionId,
      feeCents: lookup.feeCents,
      docNumber: feeDocNumber,
      journalEntryId,
    };
  } catch (error) {
    return {
      status: "error",
      paymentIntentId,
      detail: error instanceof Error ? error.message.slice(0, 240) : String(error).slice(0, 240),
    };
  }
}

export async function runWooLedgerLeg(input: {
  order: WooLedgerOrderInput;
  orderNo: string;
  mode?: LedgerPipelineMode;
  qboMode?: LedgerPipelineMode;
  store?: Pick<SagaStore, "setStatus">;
  taxjarTelemetry?: TaxJarOrderTelemetry;
  qboDeps?: WooLedgerQboDeps;
}): Promise<WooLedgerLegResult> {
  // Woo lane reads WOO_LEDGER_MODE only (fail-closed to log; no LEDGER_PIPELINE_MODE fallback).
  const mode = input.mode ?? getLedgerMode("woo");
  const qboMode = input.qboMode ?? getLedgerMode("qbo");
  const store = input.store ?? sagaStore;
  const orderId = String(input.order.id);
  const docNumber = (input.orderNo.trim() || `WOO-${orderId}`).slice(0, 21);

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

  // Master QBO gate not live yet: stage telemetry cleanly (unless explicit legacy park flag is set).
  const liveQboAllowed =
    qboMode === "live" && (input.qboMode === "live" || canPostToQbo("woo"));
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
        qboMode,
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
          "WOO_LEDGER_MODE=live while QBO_LEDGER_MODE=log; saga completed at ledger_staged_for_qbo.",
      }),
    );
    await store.setStatus(WOO_SAGA_TYPE, orderId, "COMPLETED", {
      currentStep: WOO_LEDGER_STAGED_STEP,
    });
    return { mode, dryRun: false, marker: WOO_LEDGER_STAGED_STEP, qboTaxPassthrough };
  }

  // ---- LIVE STEP 8: WOO_LEDGER_MODE=live AND QBO_LEDGER_MODE=live -------------------------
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

  const triageSnapshot: Record<string, unknown> = {
    source: "woocommerce",
    orderId,
    orderNo: docNumber,
    paymentId,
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
  ): Promise<WooLedgerLegResult> => {
    try {
      await qboDeps.recordTriageReceipt({
        paymentId,
        orderNo: docNumber,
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
          orderNo: docNumber,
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
    };
  };

  try {
    if (currency !== "USD") {
      return await parkInTriage("unsupported_currency", `currency=${currency}`);
    }
    if (amountCents === null || amountCents <= 0) {
      return await parkInTriage("invalid_amount", "Order total must be positive cents.");
    }
    if (!normalizedEmail) {
      return await parkInTriage("customer_email_missing", "Billing email missing on Woo order.");
    }

    const cutoverAt = parseQboLedgerCutoverAt(process.env);
    if (cutoverAt && isPreCutoverPayment(createdAtMs, process.env)) {
      return await parkInTriage(
        PRE_CUTOVER_TRIAGE_REASON,
        preCutoverTriageDetail({
          paymentEpochMs: createdAtMs,
          cutoverIso: cutoverAt.toISOString(),
        }),
      );
    }

    const accounts = await qboDeps.resolveAccounts(process.env);
    if (
      !accounts.clearingAccountId ||
      !accounts.customerDepositsAccountId ||
      accounts.clearingAccountId === accounts.customerDepositsAccountId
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
      cloverOrderId: docNumber,
      quote: { ref: quoteRef, approved: true },
      customer: { email: normalizedEmail, qboCustomerId: customerId },
      accounts: {
        clearingAccountId: accounts.clearingAccountId,
        customerDepositsAccountId: accounts.customerDepositsAccountId,
      },
    });

    if (decision.outcome === "triage") {
      return await parkInTriage(decision.reason, decision.detail, customerId);
    }
    if (decision.outcome === "ignore") {
      return await parkInTriage("invalid_amount", decision.reason, customerId);
    }

    // Idempotency Layer 1: check QBO by DocNumber = WOO-<order.id> before POSTing.
    const existingJe = await qboDeps.findExistingByDocNumber(docNumber);
    let journalEntryId: string;
    if (existingJe?.id) {
      journalEntryId = existingJe.id;
    } else {
      const lineSummary = Array.isArray(input.order.line_items)
        ? input.order.line_items
            .slice(0, 6)
            .map((li) => `${li.sku ?? "SKU"} x${li.quantity ?? 1}`)
            .join(", ")
        : "";
      const journalPayload: Record<string, unknown> = {
        ...decision.body,
        DocNumber: docNumber,
        PrivateNote: [
          `WooCommerce Order ${docNumber}`,
          `Tx ${paymentId}`,
          `Shipping $${telemetry.shipping_total.toFixed(2)}`,
          `TaxJar Tax $${telemetry.total_tax.toFixed(2)}`,
          lineSummary ? `Items: ${lineSummary}` : null,
        ]
          .filter(Boolean)
          .join(" | ")
          .slice(0, 3900),
      };
      const posted = await qboDeps.postJournalEntry(journalPayload, {
        requestId: decision.requestId,
      });
      journalEntryId = posted.journalEntryId;
    }

    await qboDeps.recordPostedReceipt({
      paymentId: decision.paymentId,
      orderNo: docNumber,
      quoteRef: decision.quoteRef,
      customerEmail: decision.customerEmail,
      qboCustomerId: customerId,
      amountCents: decision.amountCents,
      paidAt,
      txnDate: decision.txnDate,
      requestId: decision.requestId,
      journalEntryId,
    });

    const stripeFee = await runWooStripeFeeLeg({
      order: input.order,
      docNumber,
      paymentId,
      txnDate: decision.txnDate,
      qboDeps,
    });
    if (stripeFee.status !== "not_stripe") {
      const log = stripeFee.status === "posted" || stripeFee.status === "zero_fee" ? console.log : console.warn;
      log(JSON.stringify({ tag: "ledger-stripe-fee", fn: "woo-order-saga", orderId, orderNo: docNumber, ...stripeFee }));
    }

    await store.setStatus(WOO_SAGA_TYPE, orderId, "COMPLETED", {
      currentStep: WOO_LEDGER_POSTED_STEP,
    });
    return {
      mode,
      dryRun: false,
      marker: WOO_LEDGER_POSTED_STEP,
      qboJournalEntryId: journalEntryId,
      qboTaxPassthrough,
      stripeFee,
    };
  } catch (error) {
    // Defense-in-depth: NEVER fail or roll back the Katana SO/MO saga when QBO errors!
    const detail = error instanceof Error ? error.message.slice(0, 240) : "QBO ledger error";
    return await parkInTriage("qbo_rejected", detail);
  }
}

export const runWooOrderLedgerLeg = runWooLedgerLeg;

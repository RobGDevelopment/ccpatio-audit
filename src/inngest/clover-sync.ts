import { and, eq, inArray, sql } from "drizzle-orm";
import { inngest } from "@/inngest/client";
import {
  CloverClientError,
  fetchCloverPaymentHydration,
  type CloverPaymentHydration,
} from "@/server/integrations/clover/client";
import {
  cloverApiHeaders,
  resolveCloverApiBase,
  resolveCloverBearerToken,
} from "@/server/integrations/clover/credentials";
import { findOrCreateQboCustomer } from "@/server/integrations/qbo/client";
import { getDb } from "@/server/db/client";
import { ledger_triage, pos_receipts } from "@/server/db/schema";
import { canPostToQbo } from "@/server/pipeline/ledger-mode";
import {
  accountingDate,
  buildCustomerDepositEntry,
  stripCloverPaymentPrefix,
  type LedgerTriageReason,
} from "@/server/ledger/customer-deposit";
import {
  buildCloverDepositJournalEntry,
  buildCloverReversalJournalEntry,
  resolveCloverLedgerAccounts,
  splitCloverAmounts,
} from "@/server/ledger/clover-clearing";
import { cloverPaymentDocNumber, cloverRefundDocNumber } from "@/server/ledger/ledger-doc-numbers";
import { postIdempotentQboJournalOrDeposit } from "@/server/ledger/post-idempotent-qbo";
import { appendCcLineagePrivateNote } from "@/server/ledger/cc-lineage";
import { qboRequestId } from "@/server/sre/idempotency";
import {
  CLOVER_MTO_UNLINKED_QUARANTINE,
  classifyCloverPaymentLeg,
  cloverMtoRequestId,
  cloverMtoUnlinkedIgnoreReason,
  cloverMtoUnlinkedTriageDetail,
  cloverMtoUnlinkedTriageReason,
  describeCloverMtoQuarantine,
  extractCloverCustomerEmail,
  extractCloverQuoteRef,
  type CloverMtoPaymentLeg,
  type CloverOrderLinkFields,
} from "@/server/ledger/clover-mto";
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

const WOO_GATEWAY_ORDER_RE =
  /\bwoo(?:commerce)?[-\s#:]*\d+|\bccpatio\.com\b|\bccpatiodev\d*\.primeview\.com\b/i;

function isWooCommerceCloverOrder(cloverOrder: Record<string, unknown>): boolean {
  const hay = [
    cloverOrder.note,
    cloverOrder.title,
    cloverOrder.externalReferenceId,
    (cloverOrder.orderType as { label?: unknown } | undefined)?.label,
  ]
    .filter((v) => typeof v === "string")
    .join(" ");
  if (WOO_GATEWAY_ORDER_RE.test(hay)) return true;
  const items =
    (
      cloverOrder.lineItems as
        | { elements?: Array<{ name?: unknown; note?: unknown }> }
        | undefined
    )?.elements ?? [];
  return items.some((it) =>
    WOO_GATEWAY_ORDER_RE.test(`${String(it?.name ?? "")} ${String(it?.note ?? "")}`),
  );
}

function paymentCreatedAtMs(payment: { createdTime?: number }): number {
  const raw = payment.createdTime;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    // Clover usually reports epoch ms; tolerate seconds.
    return raw < 1_000_000_000_000 ? raw * 1000 : raw;
  }
  return Date.now();
}

async function countPriorReceiptsForQuote(quoteRef: string, barePaymentId: string): Promise<number> {
  const db = getDb();
  const rows = await db
    .select({ id: pos_receipts.id })
    .from(pos_receipts)
    .where(
      and(
        eq(pos_receipts.quote_ref, quoteRef),
        inArray(pos_receipts.status, ["pending", "posted", "triaged"]),
        sql`${pos_receipts.clover_payment_id} <> ${barePaymentId}`,
      ),
    );
  return rows.length;
}

async function recordIgnoredReceipt(input: {
  merchantId: string;
  barePaymentId: string;
  cloverOrderId: string | null;
  quoteRef: string | null;
  customerEmail: string | null;
  amountCents: number | null;
  qboRequestId: string;
  reason: string;
}): Promise<{ id: string } | null> {
  const db = getDb();
  const inserted = await db
    .insert(pos_receipts)
    .values({
      merchant_id: input.merchantId,
      clover_payment_id: input.barePaymentId,
      clover_order_id: input.cloverOrderId,
      quote_ref: input.quoteRef,
      customer_email: input.customerEmail,
      status: "ignored",
      amount_cents: input.amountCents != null && input.amountCents > 0 ? input.amountCents : null,
      currency: "USD",
      qbo_doc_type: "JournalEntry",
      qbo_request_id: input.qboRequestId,
      last_error: input.reason,
    })
    .onConflictDoNothing()
    .returning({ id: pos_receipts.id });
  if (inserted[0]?.id) return inserted[0];
  const [existing] = await db
    .select({ id: pos_receipts.id })
    .from(pos_receipts)
    .where(
      and(
        eq(pos_receipts.merchant_id, input.merchantId),
        eq(pos_receipts.clover_payment_id, input.barePaymentId),
      ),
    )
    .limit(1);
  return existing ?? null;
}

async function recordPendingOrTriagedReceipt(input: {
  merchantId: string;
  barePaymentId: string;
  cloverOrderId: string | null;
  quoteRef: string | null;
  customerEmail: string | null;
  qboCustomerId: string | null;
  amountCents: number | null;
  txnDate: string | null;
  qboRequestId: string;
  status: "pending" | "triaged" | "ignored";
  lastError: string | null;
}) {
  const db = getDb();
  const now = new Date();
  await db
    .insert(pos_receipts)
    .values({
      merchant_id: input.merchantId,
      clover_payment_id: input.barePaymentId,
      clover_order_id: input.cloverOrderId,
      quote_ref: input.quoteRef,
      customer_email: input.customerEmail,
      qbo_customer_id: input.qboCustomerId,
      status: input.status,
      amount_cents: input.amountCents != null && input.amountCents > 0 ? input.amountCents : null,
      currency: "USD",
      txn_date: input.txnDate,
      qbo_doc_type: "JournalEntry",
      qbo_request_id: input.qboRequestId,
      last_error: input.lastError,
      updated_at: now,
    })
    .onConflictDoUpdate({
      target: [pos_receipts.merchant_id, pos_receipts.clover_payment_id],
      set: {
        clover_order_id: input.cloverOrderId,
        quote_ref: input.quoteRef,
        customer_email: input.customerEmail,
        qbo_customer_id: input.qboCustomerId,
        status: input.status,
        amount_cents: input.amountCents != null && input.amountCents > 0 ? input.amountCents : null,
        txn_date: input.txnDate,
        qbo_request_id: input.qboRequestId,
        last_error: input.lastError,
        updated_at: now,
      },
    });
}

async function parkTriage(input: {
  merchantId: string;
  barePaymentId: string;
  cloverOrderId: string | null;
  quoteRef: string | null;
  reason: LedgerTriageReason;
  detail: string | null;
  snapshot: Record<string, unknown>;
  /** When already resolved by the caller (avoids a second select after insert). */
  posReceiptId?: string | null;
}) {
  const db = getDb();
  let receiptId = input.posReceiptId ?? null;
  if (!receiptId) {
    const [receipt] = await db
      .select({ id: pos_receipts.id })
      .from(pos_receipts)
      .where(
        and(
          eq(pos_receipts.merchant_id, input.merchantId),
          eq(pos_receipts.clover_payment_id, input.barePaymentId),
        ),
      )
      .limit(1);
    receiptId = receipt?.id ?? null;
  }
  if (!receiptId) return;
  await db
    .insert(ledger_triage)
    .values({
      pos_receipt_id: receiptId,
      merchant_id: input.merchantId,
      clover_payment_id: input.barePaymentId,
      clover_order_id: input.cloverOrderId,
      quote_ref: input.quoteRef,
      reason: input.reason,
      detail: input.detail,
      snapshot: input.snapshot,
      status: "open",
    })
    .onConflictDoNothing();
}

/**
 * Handler body, exported so the ledger containment gate can be unit tested
 * without an Inngest runtime.
 *
 * ASC 606 / go-live B5: showroom MTO swipes post Customer Deposit JournalEntries
 * (deposit or final_balance legs). Never SalesReceipt. Fail-closed when
 * `canPostToQbo("clover")` is false.
 */
export async function runCloverPaymentSync({
  event,
  step,
}: {
  event: { data: unknown };
  step: { run: <T>(id: string, fn: () => Promise<T>) => Promise<T> };
}) {
  const { merchantId, paymentId } = event.data as { merchantId: string; paymentId: string };
  const barePaymentId = stripCloverPaymentPrefix(paymentId);
  const allowed = canPostToQbo("clover");
  const mode = allowed ? ("live" as const) : ("log" as const);

  const hydrated = await step.run("fetch-clover-payment", async () => {
    return await fetchCloverPaymentHydration(merchantId, barePaymentId);
  });

  const order = (hydrated.order ?? {}) as Record<string, unknown> & CloverOrderLinkFields;
  const cloverOrderId =
    typeof order.id === "string" && order.id.trim() ? order.id.trim() : null;
  const paymentAmount =
    typeof hydrated.payment.amount === "number" && Number.isSafeInteger(hydrated.payment.amount)
      ? hydrated.payment.amount
      : null;
  const paymentResult =
    typeof hydrated.payment.result === "string" ? hydrated.payment.result : "SUCCESS";

  // Arizona single-realm boundary: Solana Beach Clover terminal never posts to AZ QBO.
  if (isSolanaBeachExcluded({ cloverMerchantId: merchantId })) {
    const skip = solanaBeachSkipped();
    const requestId = cloverMtoRequestId(merchantId, barePaymentId, "deposit");
    await step.run("record-pos-receipt-solana-skip", async () => {
      await recordIgnoredReceipt({
        merchantId,
        barePaymentId,
        cloverOrderId,
        quoteRef: extractCloverQuoteRef(order),
        customerEmail: extractCloverCustomerEmail(order),
        amountCents: paymentAmount,
        qboRequestId: requestId,
        reason: skip.reason,
      });
    });
    return {
      success: true as const,
      dryRun: !allowed,
      mode,
      skipped: true as const,
      reason: skip.reason,
      docType: "JournalEntry" as const,
    };
  }

  if (isWooCommerceCloverOrder(order)) {
    const requestId = cloverMtoRequestId(merchantId, barePaymentId, "deposit");
    await step.run("record-pos-receipt-woo-skip", async () => {
      await recordIgnoredReceipt({
        merchantId,
        barePaymentId,
        cloverOrderId,
        quoteRef: null,
        customerEmail: null,
        amountCents: paymentAmount,
        qboRequestId: requestId,
        reason: "woocommerce_gateway_order",
      });
    });
    return {
      success: true as const,
      dryRun: !allowed,
      mode,
      skipped: true as const,
      reason: "woocommerce_gateway_order" as const,
      docType: "JournalEntry" as const,
    };
  }

  // Phase 0 ringfence: historical payments before QBO_LEDGER_CUTOVER_AT never POST.
  const paymentAtMs = paymentCreatedAtMs(hydrated.payment);
  const cutoverAt = parseQboLedgerCutoverAt(process.env);
  if (cutoverAt && isPreCutoverPayment(paymentAtMs, process.env)) {
    const requestId = cloverMtoRequestId(merchantId, barePaymentId, "deposit");
    const quoteRefEarly = extractCloverQuoteRef(order);
    const customerEmailEarly = extractCloverCustomerEmail(order);
    const detail = preCutoverTriageDetail({
      paymentEpochMs: paymentAtMs,
      cutoverIso: cutoverAt.toISOString(),
    });
    await step.run("record-pos-receipt-pre-cutover", async () => {
      await recordPendingOrTriagedReceipt({
        merchantId,
        barePaymentId,
        cloverOrderId,
        quoteRef: quoteRefEarly,
        customerEmail: customerEmailEarly,
        qboCustomerId: null,
        amountCents: paymentAmount,
        txnDate: null,
        qboRequestId: requestId,
        status: "triaged",
        lastError: PRE_CUTOVER_TRIAGE_REASON,
      });
      await parkTriage({
        merchantId,
        barePaymentId,
        cloverOrderId,
        quoteRef: quoteRefEarly,
        reason: PRE_CUTOVER_TRIAGE_REASON,
        detail,
        snapshot: {
          paymentAtMs,
          cutoverAt: cutoverAt.toISOString(),
          amountCents: paymentAmount,
        },
      });
    });
    return {
      success: true as const,
      dryRun: true as const,
      mode,
      skipped: true as const,
      reason: PRE_CUTOVER_TRIAGE_REASON,
      triage: true as const,
      triageReason: PRE_CUTOVER_TRIAGE_REASON,
      docType: "JournalEntry" as const,
    };
  }

  const quoteRef = extractCloverQuoteRef(order);
  const customerEmail = extractCloverCustomerEmail(order);

  if (!quoteRef) {
    const ignoreReason = cloverMtoUnlinkedIgnoreReason();
    const triageReason = cloverMtoUnlinkedTriageReason();
    const triageDetail = cloverMtoUnlinkedTriageDetail();
    const requestId = cloverMtoRequestId(merchantId, barePaymentId, "deposit");
    const quarantine = describeCloverMtoQuarantine({
      merchantId,
      paymentId: barePaymentId,
      cloverOrderId,
      reason: ignoreReason,
    });
    // Quarantine: pos_receipts.ignored + open ledger_triage so showroom/accounting
    // ops see unlinked swipes without digging through Inngest logs. Triage reason is
    // schema-CHECK `quote_ref_invalid` (no_quote_attached is ignore-only).
    await step.run("record-pos-receipt-unlinked", async () => {
      const receipt = await recordIgnoredReceipt({
        merchantId,
        barePaymentId,
        cloverOrderId,
        quoteRef: null,
        customerEmail,
        amountCents: paymentAmount,
        qboRequestId: requestId,
        reason: ignoreReason,
      });
      await parkTriage({
        merchantId,
        barePaymentId,
        cloverOrderId,
        quoteRef: null,
        reason: triageReason,
        detail: triageDetail,
        posReceiptId: receipt?.id ?? null,
        snapshot: {
          ignoreReason,
          quarantineCode: CLOVER_MTO_UNLINKED_QUARANTINE,
          amountCents: paymentAmount,
          customerEmail,
        },
      });
    });
    console.log(JSON.stringify({ tag: "clover-mto-quarantine", ...quarantine }));
    return {
      success: true as const,
      dryRun: true as const,
      mode,
      skipped: true as const,
      reason: ignoreReason,
      triage: true as const,
      triageReason,
      quarantine,
      docType: "JournalEntry" as const,
    };
  }

  const priorCount = await step.run("count-prior-quote-receipts", async () => {
    return await countPriorReceiptsForQuote(quoteRef, barePaymentId);
  });

  const paymentLeg: CloverMtoPaymentLeg = classifyCloverPaymentLeg({
    order,
    priorPostedOrPendingCountForQuote: priorCount,
  });
  const requestId = cloverMtoRequestId(merchantId, barePaymentId, paymentLeg);

  // PR #13.1: Clover has its own clearing account (never the Stripe one) on a live write.
  const cloverAccounts = resolveCloverLedgerAccounts(process.env, { live: allowed });
  const clearingAccountId = cloverAccounts.ok ? cloverAccounts.accounts.clearingAccountId : null;
  const customerDepositsAccountId = cloverAccounts.ok ? cloverAccounts.accounts.customerDepositsAccountId : null;

  let qboCustomerId: string | null = null;
  if (customerEmail) {
    qboCustomerId = await step.run("resolve-qbo-customer", async () => {
      if (!allowed) {
        // Dry-run: do not mint customers in QBO while ledger is log.
        return "0";
      }
      const cust = await findOrCreateQboCustomer({
        email: customerEmail,
        displayName: customerEmail,
        sourceId: cloverOrderId ?? barePaymentId,
      });
      return cust.id;
    });
    if (qboCustomerId === "0") qboCustomerId = null;
  }

  // In log mode, supply a synthetic numeric customer so the pure builder can
  // still produce the JournalEntry payload for containment proofs.
  const decisionCustomerId =
    qboCustomerId ?? (allowed ? null : customerEmail ? "999999" : null);

  const decision = buildCustomerDepositEntry({
    payment: {
      id: barePaymentId,
      merchantId,
      amountCents: paymentAmount ?? 0,
      currency: "USD",
      result: paymentResult,
      refunded: false,
      createdAtMs: paymentCreatedAtMs(hydrated.payment),
    },
    cloverOrderId,
    quote: { ref: quoteRef, approved: true },
    customer: { email: customerEmail, qboCustomerId: decisionCustomerId },
    accounts: {
      clearingAccountId,
      customerDepositsAccountId,
    },
  });

  if (decision.outcome === "ignore") {
    await step.run("record-pos-receipt-ignored-sale", async () => {
      await recordIgnoredReceipt({
        merchantId,
        barePaymentId,
        cloverOrderId,
        quoteRef,
        customerEmail,
        amountCents: paymentAmount,
        qboRequestId: requestId,
        reason: decision.reason,
      });
    });
    return {
      success: true as const,
      dryRun: true as const,
      mode,
      skipped: true as const,
      reason: decision.reason,
      paymentLeg,
      docType: "JournalEntry" as const,
    };
  }

  if (decision.outcome === "triage") {
    if (decision.reason === "accounts_unconfigured" && !cloverAccounts.ok) {
      decision.detail = cloverAccounts.detail;
    }
    await step.run("record-pos-receipt-triaged", async () => {
      await recordPendingOrTriagedReceipt({
        merchantId,
        barePaymentId,
        cloverOrderId,
        quoteRef,
        customerEmail,
        qboCustomerId,
        amountCents: paymentAmount,
        txnDate: null,
        qboRequestId: requestId,
        status: "triaged",
        lastError: decision.reason,
      });
      await parkTriage({
        merchantId,
        barePaymentId,
        cloverOrderId,
        quoteRef,
        reason: decision.reason,
        detail: decision.detail,
        snapshot: {
          paymentLeg,
          amountCents: paymentAmount,
          customerEmail,
        },
      });
    });
    return {
      success: true as const,
      dryRun: true as const,
      mode,
      skipped: true as const,
      reason: decision.reason,
      triage: true as const,
      paymentLeg,
      docType: "JournalEntry" as const,
    };
  }

  // outcome === "post": tip / tax split onto the Clover clearing (accounts resolved above).
  if (!cloverAccounts.ok) {
    throw new Error(`Clover ledger accounts unresolved after a post decision: ${cloverAccounts.detail}`);
  }
  const split = splitCloverAmounts({
    amountCents: decision.amountCents,
    tipCents: hydrated.payment.tipAmount ?? 0,
    taxCents: hydrated.payment.taxAmount ?? 0,
    taxMode: cloverAccounts.taxMode,
    accounts: cloverAccounts.accounts,
  });
  if (!split.ok) {
    await step.run("record-pos-receipt-triaged-split", async () => {
      await recordPendingOrTriagedReceipt({
        merchantId,
        barePaymentId,
        cloverOrderId,
        quoteRef,
        customerEmail,
        qboCustomerId,
        amountCents: paymentAmount,
        txnDate: null,
        qboRequestId: requestId,
        status: "triaged",
        lastError: split.reason,
      });
      await parkTriage({
        merchantId,
        barePaymentId,
        cloverOrderId,
        quoteRef,
        reason: split.reason,
        detail: split.detail,
        snapshot: {
          paymentLeg,
          amountCents: paymentAmount,
          tipCents: hydrated.payment.tipAmount ?? null,
          taxCents: hydrated.payment.taxAmount ?? null,
        },
      });
    });
    return {
      success: true as const,
      dryRun: true as const,
      mode,
      skipped: true as const,
      reason: split.reason,
      triage: true as const,
      paymentLeg,
      docType: "JournalEntry" as const,
    };
  }

  const docNumber = cloverPaymentDocNumber(barePaymentId);
  const journalBody = buildCloverDepositJournalEntry({
    txnDate: decision.txnDate,
    docNumber,
    privateNote: appendCcLineagePrivateNote(`${decision.body.PrivateNote} | Leg ${paymentLeg}`, {
      paymentId: barePaymentId,
      source: "clover",
      attr: `quote:${decision.quoteRef}`,
    }),
    description: `Customer deposit ${decision.quoteRef}`,
    qboCustomerId: decisionCustomerId,
    split,
    taxMode: cloverAccounts.taxMode,
    accounts: cloverAccounts.accounts,
  });
  const qboPayload = {
    docType: "JournalEntry" as const,
    paymentLeg,
    requestId,
    docNumber,
    endpoint: decision.endpoint,
    body: journalBody,
    amountCents: decision.amountCents,
    tipCents: split.tipCents,
    taxCents: split.taxCents,
    clearingCents: split.clearingCents,
    taxMode: cloverAccounts.taxMode,
    quoteRef: decision.quoteRef,
  };

  await step.run("record-pos-receipt-pending", async () => {
    await recordPendingOrTriagedReceipt({
      merchantId,
      barePaymentId,
      cloverOrderId,
      quoteRef: decision.quoteRef,
      customerEmail: decision.customerEmail,
      qboCustomerId: decisionCustomerId,
      amountCents: decision.amountCents,
      txnDate: decision.txnDate,
      qboRequestId: requestId,
      status: allowed ? "pending" : "ignored",
      lastError: allowed ? null : "ledger_containment_log_mode",
    });
  });

  if (!allowed) {
    console.log(
      JSON.stringify({
        tag: "ledger-containment",
        fn: "clover-payment-sync",
        mode,
        dryRun: true,
        paymentId,
        paymentLeg,
        docType: "JournalEntry",
        amountCents: decision.amountCents,
        quoteRef: decision.quoteRef,
      }),
    );
    return {
      success: true as const,
      dryRun: true as const,
      mode,
      paymentLeg,
      docType: "JournalEntry" as const,
      qboPayload,
    };
  }

  const posted = await step.run("push-customer-deposit-je", async () => {
    return await postIdempotentQboJournalOrDeposit({
      docNumbers: [docNumber],
      requestId,
      body: journalBody as unknown as Record<string, unknown>,
      lane: "clover",
    });
  });

  await step.run("record-pos-receipt-posted", async () => {
    const db = getDb();
    const now = new Date();
    await db
      .insert(pos_receipts)
      .values({
        merchant_id: merchantId,
        clover_payment_id: barePaymentId,
        clover_order_id: cloverOrderId,
        quote_ref: decision.quoteRef,
        customer_email: decision.customerEmail,
        qbo_customer_id: decisionCustomerId,
        status: "posted",
        amount_cents: decision.amountCents,
        currency: "USD",
        paid_at: new Date(paymentCreatedAtMs(hydrated.payment)),
        txn_date: decision.txnDate,
        qbo_doc_type: "JournalEntry",
        qbo_request_id: requestId,
        qbo_journal_entry_id: posted.journalEntryId,
        posted_at: now,
        last_error: null,
        updated_at: now,
      })
      .onConflictDoUpdate({
        target: [pos_receipts.merchant_id, pos_receipts.clover_payment_id],
        set: {
          status: "posted",
          qbo_journal_entry_id: posted.journalEntryId,
          posted_at: now,
          last_error: null,
          updated_at: now,
          amount_cents: decision.amountCents,
          quote_ref: decision.quoteRef,
          customer_email: decision.customerEmail,
          qbo_customer_id: decisionCustomerId,
          txn_date: decision.txnDate,
          qbo_request_id: requestId,
        },
      });
  });

  return {
    success: true as const,
    dryRun: false as const,
    mode,
    paymentLeg,
    docType: "JournalEntry" as const,
    qboResult: posted,
    qboPayload,
  };
}

export const syncCloverPayment = inngest.createFunction(
  {
    id: "clover-payment-sync",
    idempotency: "event.data.paymentId",
    triggers: [{ event: "clover/payment.created" }],
  },
  async ({ event, step }) => runCloverPaymentSync({ event, step: step as never }),
);

// ---------------------------------------------------------------------------
// PR #13.1 refunds (`R:` CREATE / UPDATE) and voids (`P:` UPDATE with result VOIDED)
// ---------------------------------------------------------------------------

export type CloverRefundRecord = {
  id: string;
  amount: number;
  taxAmount?: number;
  tipAmount?: number;
  createdTime?: number;
  payment?: { id?: string };
};

export type CloverReversalDeps = {
  fetchRefund: (merchantId: string, refundId: string) => Promise<CloverRefundRecord>;
  fetchPayment: (merchantId: string, paymentId: string) => Promise<CloverPaymentHydration>;
};

async function fetchCloverRefund(merchantId: string, refundId: string): Promise<CloverRefundRecord> {
  const token = resolveCloverBearerToken();
  if (!token) throw new CloverClientError("Missing CLOVER_MERCHANT_TOKEN / CLOVER_API_TOKEN", 0);
  const res = await fetch(
    `${resolveCloverApiBase()}/v3/merchants/${encodeURIComponent(merchantId)}/refunds/${encodeURIComponent(refundId)}?expand=payment`,
    { headers: cloverApiHeaders(token) },
  );
  if (!res.ok) {
    const snippet = (await res.text().catch(() => "")).trim().slice(0, 400) || null;
    throw new CloverClientError(
      `Clover Refund Fetch failed: HTTP ${res.status}${snippet ? ` — ${snippet}` : ""}`,
      res.status,
      snippet,
    );
  }
  return (await res.json()) as CloverRefundRecord;
}

export const defaultCloverReversalDeps: CloverReversalDeps = {
  fetchRefund: fetchCloverRefund,
  fetchPayment: fetchCloverPaymentHydration,
};

type OriginalReceipt = {
  status: string;
  quote_ref: string | null;
  qbo_customer_id: string | null;
  clover_order_id: string | null;
  customer_email: string | null;
};

async function readOriginalReceipt(merchantId: string, barePaymentId: string): Promise<OriginalReceipt | null> {
  const [row] = await getDb()
    .select({
      status: pos_receipts.status,
      quote_ref: pos_receipts.quote_ref,
      qbo_customer_id: pos_receipts.qbo_customer_id,
      clover_order_id: pos_receipts.clover_order_id,
      customer_email: pos_receipts.customer_email,
    })
    .from(pos_receipts)
    .where(and(eq(pos_receipts.merchant_id, merchantId), eq(pos_receipts.clover_payment_id, barePaymentId)))
    .limit(1);
  return row ?? null;
}

/**
 * Reverses a posted Clover capital event: DR Customer Deposits (+ Sales Tax / Tips Payable)
 * | CR Clover Clearing, under `CLV-RFD-<refundOrVoidId>`. Persists the reversal as its own
 * `pos_receipts` row (`RFD_<id>` / `VOID_<paymentId>`), no DDL.
 *  - original never posted (ignored / triaged / log mode): nothing to reverse -> ignored.
 *  - original missing or still pending: THROW so Inngest retries (ledger failures retry).
 */
async function reverseCloverCapitalEvent(input: {
  kind: "refund" | "void";
  merchantId: string;
  originalPaymentId: string;
  /** Clover refund id (refund) or the payment id (void). */
  sourceId: string;
  amountCents: number;
  tipCents: number;
  taxCents: number;
  createdAtMs: number;
  step: { run: <T>(id: string, fn: () => Promise<T>) => Promise<T> };
}) {
  const { kind, merchantId, originalPaymentId, step } = input;
  const allowed = canPostToQbo("clover");
  const mode = allowed ? ("live" as const) : ("log" as const);
  const reversalKey = `${kind === "refund" ? "RFD" : "VOID"}_${input.sourceId}`;
  const requestId = qboRequestId(`${merchantId}:${reversalKey}`, "clover_reversal_je");
  const docNumber = cloverRefundDocNumber(input.sourceId);

  if (isSolanaBeachExcluded({ cloverMerchantId: merchantId })) {
    return { success: true as const, dryRun: !allowed, mode, kind, skipped: true as const, reason: solanaBeachSkipped().reason };
  }

  const original = await step.run(`read-original-receipt-${kind}`, () => readOriginalReceipt(merchantId, originalPaymentId));
  if (!original || original.status === "pending") {
    throw new Error(
      `Clover ${kind} ${input.sourceId}: original payment ${originalPaymentId} is ${original ? "still pending" : "not recorded yet"}; retrying before reversing.`,
    );
  }
  if (original.status !== "posted" || !original.quote_ref || !original.qbo_customer_id) {
    await step.run(`record-${kind}-not-posted`, () =>
      recordIgnoredReceipt({
        merchantId,
        barePaymentId: reversalKey,
        cloverOrderId: original.clover_order_id,
        quoteRef: original.quote_ref,
        customerEmail: original.customer_email,
        amountCents: input.amountCents,
        qboRequestId: requestId,
        reason: `original_${original.status}`,
      }),
    );
    return { success: true as const, dryRun: true as const, mode, kind, skipped: true as const, reason: `original_${original.status}` };
  }

  const accounts = resolveCloverLedgerAccounts(process.env, { live: allowed });
  const split = accounts.ok
    ? splitCloverAmounts({
        amountCents: input.amountCents,
        tipCents: input.tipCents,
        taxCents: input.taxCents,
        taxMode: accounts.taxMode,
        accounts: accounts.accounts,
      })
    : ({ ok: false, reason: "accounts_unconfigured", detail: accounts.detail } as const);
  if (!accounts.ok || !split.ok) {
    const reason = split.ok ? "accounts_unconfigured" : split.reason;
    const detail = split.ok ? (accounts.ok ? null : accounts.detail) : split.detail;
    await step.run(`record-${kind}-triaged`, async () => {
      await recordPendingOrTriagedReceipt({
        merchantId,
        barePaymentId: reversalKey,
        cloverOrderId: original.clover_order_id,
        quoteRef: original.quote_ref,
        customerEmail: original.customer_email,
        qboCustomerId: original.qbo_customer_id,
        amountCents: input.amountCents,
        txnDate: null,
        qboRequestId: requestId,
        status: "triaged",
        lastError: reason,
      });
      await parkTriage({
        merchantId,
        barePaymentId: reversalKey,
        cloverOrderId: original.clover_order_id,
        quoteRef: original.quote_ref,
        reason,
        detail,
        snapshot: { kind, originalPaymentId, amountCents: input.amountCents, tipCents: input.tipCents, taxCents: input.taxCents },
      });
    });
    return { success: true as const, dryRun: true as const, mode, kind, skipped: true as const, triage: true as const, reason };
  }

  const txnDate = accountingDate(input.createdAtMs);
  const body = buildCloverReversalJournalEntry({
    txnDate,
    docNumber,
    privateNote: appendCcLineagePrivateNote(
      `Clover ${kind} | Quote ${original.quote_ref} | Clover payment ${originalPaymentId} | ${kind === "refund" ? `Refund ${input.sourceId}` : "Voided"} | Merchant ${merchantId}`,
      { paymentId: originalPaymentId, source: `clover_${kind}`, attr: `quote:${original.quote_ref}` },
    ),
    description: `Reverse customer deposit ${original.quote_ref}`,
    qboCustomerId: original.qbo_customer_id,
    split,
    taxMode: accounts.taxMode,
    accounts: accounts.accounts,
  });
  const qboPayload = { docType: "JournalEntry" as const, kind, requestId, docNumber, body, clearingCents: split.clearingCents };

  if (!allowed) {
    console.log(
      JSON.stringify({ tag: "ledger-containment", fn: `clover-${kind}-sync`, mode, dryRun: true, docNumber, originalPaymentId }),
    );
    return { success: true as const, dryRun: true as const, mode, kind, qboPayload };
  }

  const posted = await step.run(`push-clover-${kind}-je`, () =>
    postIdempotentQboJournalOrDeposit({
      docNumbers: [docNumber],
      requestId,
      body: body as unknown as Record<string, unknown>,
      lane: "clover",
    }),
  );

  await step.run(`record-${kind}-posted`, async () => {
    const now = new Date();
    await getDb()
      .insert(pos_receipts)
      .values({
        merchant_id: merchantId,
        clover_payment_id: reversalKey,
        clover_order_id: original.clover_order_id,
        quote_ref: original.quote_ref,
        customer_email: original.customer_email,
        qbo_customer_id: original.qbo_customer_id,
        status: "posted",
        amount_cents: split.clearingCents,
        currency: "USD",
        paid_at: new Date(input.createdAtMs),
        txn_date: txnDate,
        qbo_doc_type: "JournalEntry",
        qbo_request_id: requestId,
        qbo_journal_entry_id: posted.journalEntryId,
        posted_at: now,
        last_error: null,
        updated_at: now,
      })
      .onConflictDoUpdate({
        target: [pos_receipts.merchant_id, pos_receipts.clover_payment_id],
        set: { status: "posted", qbo_journal_entry_id: posted.journalEntryId, posted_at: now, last_error: null, updated_at: now },
      });
  });

  return { success: true as const, dryRun: false as const, mode, kind, qboResult: posted, qboPayload };
}

function cloverEpochMs(raw: number | undefined): number {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw < 1_000_000_000_000 ? raw * 1000 : raw;
  }
  return Date.now();
}

function intOrZero(raw: unknown): number {
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0 ? raw : 0;
}

/** `clover/refund.created`: reverse the refunded amount (+ tip / tax) under CLV-RFD-<refundId>. */
export async function runCloverRefundSync({
  event,
  step,
  deps = defaultCloverReversalDeps,
}: {
  event: { data: unknown };
  step: { run: <T>(id: string, fn: () => Promise<T>) => Promise<T> };
  deps?: CloverReversalDeps;
}) {
  const { merchantId, refundId } = event.data as { merchantId: string; refundId: string };
  const bareRefundId = String(refundId ?? "").replace(/^R:/, "").trim();
  const refund = await step.run("fetch-clover-refund", () => deps.fetchRefund(merchantId, bareRefundId));
  const originalPaymentId = stripCloverPaymentPrefix(String(refund.payment?.id ?? "").trim());
  if (!originalPaymentId) {
    throw new CloverClientError(`Clover refund ${bareRefundId} has no linked payment`, 404);
  }
  return reverseCloverCapitalEvent({
    kind: "refund",
    merchantId,
    originalPaymentId,
    sourceId: bareRefundId,
    amountCents: intOrZero(refund.amount),
    tipCents: intOrZero(refund.tipAmount),
    taxCents: intOrZero(refund.taxAmount),
    createdAtMs: cloverEpochMs(refund.createdTime),
    step,
  });
}

/** `clover/payment.updated`: only a `VOIDED` payment is reversed (CLV-RFD-<paymentId>). */
export async function runCloverPaymentVoidSync({
  event,
  step,
  deps = defaultCloverReversalDeps,
}: {
  event: { data: unknown };
  step: { run: <T>(id: string, fn: () => Promise<T>) => Promise<T> };
  deps?: CloverReversalDeps;
}) {
  const { merchantId, paymentId } = event.data as { merchantId: string; paymentId: string };
  const barePaymentId = stripCloverPaymentPrefix(String(paymentId ?? "").trim());
  const hydrated = await step.run("fetch-clover-payment-for-void", () => deps.fetchPayment(merchantId, barePaymentId));
  if (String(hydrated.payment.result ?? "").toUpperCase() !== "VOIDED") {
    return { success: true as const, skipped: true as const, reason: "not_voided" as const, kind: "void" as const };
  }
  return reverseCloverCapitalEvent({
    kind: "void",
    merchantId,
    originalPaymentId: barePaymentId,
    sourceId: barePaymentId,
    amountCents: intOrZero(hydrated.payment.amount),
    tipCents: intOrZero(hydrated.payment.tipAmount),
    taxCents: intOrZero(hydrated.payment.taxAmount),
    createdAtMs: Date.now(),
    step,
  });
}

export const syncCloverRefund = inngest.createFunction(
  {
    id: "clover-refund-sync",
    idempotency: "event.data.refundId",
    triggers: [{ event: "clover/refund.created" }],
    concurrency: [{ limit: 1, key: "event.data.merchantId" }],
    retries: 5,
  },
  async ({ event, step }) => runCloverRefundSync({ event, step: step as never }),
);

export const syncCloverPaymentVoid = inngest.createFunction(
  {
    id: "clover-payment-void-sync",
    triggers: [{ event: "clover/payment.updated" }],
    concurrency: [{ limit: 1, key: "event.data.merchantId" }],
    retries: 5,
  },
  async ({ event, step }) => runCloverPaymentVoidSync({ event, step: step as never }),
);

/**
 * PR #14 — WOO-RFD-<refundId> QBO reversal builder + negative Woo amount normalizer.
 * NEVER touches Account 118 (Merchant Fees). Tax line never carries EntityRef.
 */
import {
  buildStripeFullRefundEntry,
  stripeLedgerAccountsFromEnv,
  type LedgerJournalEntry,
} from "@/server/ledger/customer-deposit";
import { wooRefundDocNumber } from "@/server/ledger/ledger-doc-numbers";
import { moneyToCents } from "@/server/woocommerce/price-floor-hold";

/** Normalize Woo refund money strings that arrive negative (`"-27.00"` → `2700`). */
export function normalizeWooRefundCents(
  raw: string | number | null | undefined,
): number {
  const cents = moneyToCents(raw);
  if (cents === null) return 0;
  return Math.abs(cents);
}

export function assertPositiveRefundCents(
  cents: number,
  label: string,
): number {
  if (!Number.isSafeInteger(cents) || cents <= 0) {
    throw new Error(
      `${label} must be a positive safe integer number of cents (got ${cents}).`,
    );
  }
  return cents;
}

export type WooRefundLedgerInput = {
  wooOrderId: string | number;
  refundId: string | number;
  txnDate: string;
  qboCustomerId: string;
  /** Gross refund (merchandise + tax). Woo may send negative. */
  grossRefundRaw: string | number;
  /** Tax portion of the refund. Woo may send negative. */
  taxRefundRaw: string | number | null | undefined;
  orderRef?: string;
  env?: Record<string, string | undefined>;
};

/**
 * Build `WOO-RFD-<refundId>`:
 * DR Account 27 (Customer EntityRef) + DR Sales Tax Payable (NO EntityRef)
 * / CR Stripe Clearing. Account 118 is never referenced.
 */
export function buildWooRefundReversalEntry(
  input: WooRefundLedgerInput,
): LedgerJournalEntry {
  const grossRefundCents = assertPositiveRefundCents(
    normalizeWooRefundCents(input.grossRefundRaw),
    "grossRefundCents",
  );
  const taxRefundCents = normalizeWooRefundCents(input.taxRefundRaw);
  const { accounts, missing } = stripeLedgerAccountsFromEnv(
    input.env ?? process.env,
  );
  const need = [
    "stripeClearingAccountId",
    "customerDepositsAccountId",
    "salesTaxPayableAccountId",
  ] as const;
  for (const key of need) {
    if (!accounts[key]) {
      throw new Error(
        `Missing QBO account for Woo refund: ${missing.join(", ") || key}`,
      );
    }
  }
  const entry = buildStripeFullRefundEntry({
    txnDate: input.txnDate,
    docNumber: wooRefundDocNumber(input.refundId),
    orderRef: input.orderRef ?? `WOO-${input.wooOrderId}`,
    refundId: String(input.refundId),
    qboCustomerId: input.qboCustomerId,
    grossRefundCents,
    taxRefundCents,
    accounts: {
      stripeClearingAccountId: accounts.stripeClearingAccountId!,
      customerDepositsAccountId: accounts.customerDepositsAccountId!,
      salesTaxPayableAccountId: accounts.salesTaxPayableAccountId!,
    },
  });
  // Defense: never allow Merchant Fees (118) on a refund JE.
  for (const line of entry.Line) {
    const accountId = line.JournalEntryLineDetail?.AccountRef?.value;
    if (accountId === accounts.merchantFeesAccountId || accountId === "118") {
      throw new Error("WOO-RFD must never touch Account 118 (Merchant Fees).");
    }
  }
  return entry;
}

/** Pull absolute gross + tax cents from a Woo REST refund object. */
export function extractWooRefundAmounts(refund: Record<string, unknown>): {
  refundId: string;
  grossRefundRaw: string;
  taxRefundRaw: string;
} {
  const refundId = String(refund.id ?? "").trim();
  const amount =
    refund.amount ??
    refund.total ??
    (refund as { total?: unknown }).total ??
    "0";
  let taxRaw = "0";
  const lines = Array.isArray(refund.line_items) ? refund.line_items : [];
  let taxSum = 0;
  for (const line of lines) {
    if (!line || typeof line !== "object") continue;
    const rec = line as Record<string, unknown>;
    taxSum += normalizeWooRefundCents(
      (rec.total_tax as string | number | undefined) ??
        (rec.total_tax as string | undefined),
    );
  }
  if (taxSum > 0) taxRaw = (taxSum / 100).toFixed(2);
  else if (
    typeof refund.refunded_tax === "string" ||
    typeof refund.refunded_tax === "number"
  ) {
    taxRaw = String(refund.refunded_tax);
  }
  return {
    refundId,
    grossRefundRaw: String(amount),
    taxRefundRaw: taxRaw,
  };
}

/**
 * Pure helpers for Showroom Clover MTO → ASC 606 Customer Deposit / balance legs.
 * No I/O. Used by `src/inngest/clover-sync.ts` and unit tests.
 */
import {
  QUOTE_REF_PATTERN,
  type LedgerIgnoreReason,
  type LedgerTriageReason,
} from "@/server/ledger/customer-deposit";
import { qboRequestId } from "@/server/sre/idempotency";

/** Intuit requestid leg for the initial MTO deposit swipe. */
export const CLOVER_MTO_DEPOSIT_LEG = "customer_deposit_je" as const;
/** Intuit requestid leg for a subsequent final-balance swipe on the same quote. */
export const CLOVER_MTO_BALANCE_LEG = "customer_balance_je" as const;

export type CloverMtoPaymentLeg = "deposit" | "final_balance";

const QUOTE_REF_FIND_RE = /\b(GHL-[A-Za-z0-9_-]{1,59})\b/;
const DEPOSIT_HINT_RE = /\b(deposit|down[\s-]?payment|retainer)\b/i;
const BALANCE_HINT_RE = /\b(final[\s-]?balance|balance[\s-]?due|final[\s-]?payment|remainder|pay[\s-]?off)\b/i;

export type CloverOrderLinkFields = {
  note?: unknown;
  title?: unknown;
  externalReferenceId?: unknown;
  orderType?: { label?: unknown } | null;
  lineItems?: { elements?: Array<{ name?: unknown; note?: unknown }> } | null;
  customers?: {
    elements?: Array<{
      emailAddresses?: { elements?: Array<{ emailAddress?: unknown }> } | null;
      email?: unknown;
    }>;
  } | null;
};

function collectHaystack(order: CloverOrderLinkFields): string {
  const parts: string[] = [];
  for (const v of [order.note, order.title, order.externalReferenceId, order.orderType?.label]) {
    if (typeof v === "string" && v.trim()) parts.push(v);
  }
  const items = order.lineItems?.elements ?? [];
  for (const it of items) {
    if (typeof it?.name === "string" && it.name.trim()) parts.push(it.name);
    if (typeof it?.note === "string" && it.note.trim()) parts.push(it.note);
  }
  return parts.join("\n");
}

/**
 * Extract the Hub/GHL quote key stamped on the Clover order (SOP: note / external ref).
 * Returns a normalized `GHL-...` string or null when unlinked.
 */
export function extractCloverQuoteRef(order: CloverOrderLinkFields | null | undefined): string | null {
  if (!order) return null;
  const hay = collectHaystack(order);
  const match = hay.match(QUOTE_REF_FIND_RE);
  if (!match?.[1]) return null;
  const ref = match[1].trim();
  return QUOTE_REF_PATTERN.test(ref) ? ref : null;
}

/** First usable customer email on the Clover order (expand=customers), lower-cased. */
export function extractCloverCustomerEmail(
  order: CloverOrderLinkFields | null | undefined,
): string | null {
  if (!order) return null;
  const customers = order.customers?.elements ?? [];
  for (const c of customers) {
    if (typeof c?.email === "string" && c.email.trim()) {
      const email = c.email.trim().toLowerCase();
      if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return email;
    }
    const addrs = c?.emailAddresses?.elements ?? [];
    for (const a of addrs) {
      if (typeof a?.emailAddress === "string" && a.emailAddress.trim()) {
        const email = a.emailAddress.trim().toLowerCase();
        if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return email;
      }
    }
  }
  return null;
}

/**
 * Classify deposit vs final-balance leg.
 * Keyword hints win; otherwise the first capital event on a quote is deposit,
 * and any later successful receipt for the same quote is final_balance.
 */
export function classifyCloverPaymentLeg(input: {
  order: CloverOrderLinkFields | null | undefined;
  priorPostedOrPendingCountForQuote: number;
}): CloverMtoPaymentLeg {
  const hay = input.order ? collectHaystack(input.order) : "";
  if (BALANCE_HINT_RE.test(hay)) return "final_balance";
  if (DEPOSIT_HINT_RE.test(hay)) return "deposit";
  if (input.priorPostedOrPendingCountForQuote > 0) return "final_balance";
  return "deposit";
}

export function cloverMtoRequestId(
  merchantId: string,
  barePaymentId: string,
  leg: CloverMtoPaymentLeg,
): string {
  const legName = leg === "final_balance" ? CLOVER_MTO_BALANCE_LEG : CLOVER_MTO_DEPOSIT_LEG;
  return qboRequestId(`${merchantId}:${barePaymentId}`, legName);
}

export function cloverMtoUnlinkedIgnoreReason(): LedgerIgnoreReason {
  return "no_quote_attached";
}

/**
 * Schema-legal `ledger_triage.reason` for unlinked swipes.
 * `no_quote_attached` is an ignore reason on `pos_receipts.last_error` only — it is
 * NOT in migration 0056 `ledger_triage_reason_check`. Closest CHECK value is
 * `quote_ref_invalid` (no valid `GHL-…` key present).
 */
export function cloverMtoUnlinkedTriageReason(): LedgerTriageReason {
  return "quote_ref_invalid";
}

/** Static, secret-free detail parked on the open `ledger_triage` row. */
export function cloverMtoUnlinkedTriageDetail(): string {
  return "no_quote_attached: Clover payment has no Hub/GHL quote ref (GHL-…) — stamp quote on order note and replay";
}

/** Operator-facing quarantine code for unlinked showroom swipes. */
export const CLOVER_MTO_UNLINKED_QUARANTINE = "clover_mto_unlinked_no_quote" as const;

export function describeCloverMtoQuarantine(input: {
  merchantId: string;
  paymentId: string;
  cloverOrderId: string | null;
  reason: string;
}): {
  code: typeof CLOVER_MTO_UNLINKED_QUARANTINE;
  severity: "warn";
  message: string;
  merchantId: string;
  paymentId: string;
  cloverOrderId: string | null;
  reason: string;
  triageReason: LedgerTriageReason;
} {
  return {
    code: CLOVER_MTO_UNLINKED_QUARANTINE,
    severity: "warn",
    message:
      "Clover payment has no Hub/GHL quote ref (GHL-…) — quarantined; QBO untouched. Stamp the quote on the Clover order note and replay.",
    merchantId: input.merchantId,
    paymentId: input.paymentId,
    cloverOrderId: input.cloverOrderId,
    reason: input.reason,
    triageReason: cloverMtoUnlinkedTriageReason(),
  };
}

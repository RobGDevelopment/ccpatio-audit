/**
 * PR #13.1 Clover clearing / tip / tax (PURE: env is passed in, no I/O, no clock).
 *
 * Clover money lands in its OWN clearing account (`QBO_CLOVER_CLEARING_ACCOUNT_ID`), never the
 * Stripe one: the two processors settle on different days, so a shared account can never be
 * reconciled against either payout. A live write with the Clover clearing unset or equal to the
 * Stripe clearing is refused.
 *
 * Clover `payment.amount` includes tax and excludes tip. Entry shape:
 *   DR Clover Clearing      amount + tip
 *   CR Customer Deposits    amount              (defer_to_invoice, default: tax noted in memo)
 *                           amount - tax        (split_on_receipt)
 *   CR Sales Tax Payable    tax                 (split_on_receipt, tax > 0)
 *   CR Tips Payable         tip                 (tip > 0; requires QBO_TIPS_PAYABLE_ACCOUNT_ID)
 * A refund / void is the exact mirror (`buildCloverReversalJournalEntry`).
 */
import {
  LEDGER_ACCOUNT_ENV,
  STRIPE_CLEARING_FALLBACK_ENV,
  STRIPE_LEDGER_ACCOUNT_ENV,
  assertJournalEntryBalanced,
  toQboAmount,
  type JournalEntryLine,
  type LedgerJournalEntry,
} from "@/server/ledger/customer-deposit";
import { assertDocNumber } from "@/server/ledger/ledger-doc-numbers";

export const CLOVER_LEDGER_ACCOUNT_ENV = {
  cloverClearing: "QBO_CLOVER_CLEARING_ACCOUNT_ID",
  customerDeposits: LEDGER_ACCOUNT_ENV.customerDeposits,
  salesTaxPayable: STRIPE_LEDGER_ACCOUNT_ENV.salesTaxPayable,
  tipsPayable: "QBO_TIPS_PAYABLE_ACCOUNT_ID",
} as const;

export const CLOVER_DEPOSIT_TAX_MODE_ENV = "CLOVER_DEPOSIT_TAX_MODE" as const;
export const CLOVER_DEPOSIT_TAX_MODES = ["defer_to_invoice", "split_on_receipt"] as const;
export type CloverDepositTaxMode = (typeof CLOVER_DEPOSIT_TAX_MODES)[number];

const QBO_ID = /^\d{1,20}$/;

function pickId(env: Record<string, string | undefined>, name: string): string | null {
  const value = env[name]?.trim().replace(/^["']|["']$/g, "");
  return value && QBO_ID.test(value) ? value : null;
}

/** `CLOVER_DEPOSIT_TAX_MODE`, default `defer_to_invoice` (anything unrecognized also defers). */
export function readCloverDepositTaxMode(env: Record<string, string | undefined>): CloverDepositTaxMode {
  return env[CLOVER_DEPOSIT_TAX_MODE_ENV]?.trim().toLowerCase() === "split_on_receipt"
    ? "split_on_receipt"
    : "defer_to_invoice";
}

/** The Stripe clearing account id the Clover one must differ from. */
export function stripeClearingAccountIdFromEnv(env: Record<string, string | undefined>): string | null {
  return pickId(env, STRIPE_LEDGER_ACCOUNT_ENV.stripeClearing) ?? pickId(env, STRIPE_CLEARING_FALLBACK_ENV);
}

export type CloverLedgerAccounts = {
  clearingAccountId: string;
  customerDepositsAccountId: string;
  salesTaxPayableAccountId: string | null;
  tipsPayableAccountId: string | null;
};

export type CloverLedgerAccountsResolution =
  | { ok: true; accounts: CloverLedgerAccounts; taxMode: CloverDepositTaxMode; clearingSource: string }
  | { ok: false; detail: string; missing: string[] };

/**
 * Live writes require `QBO_CLOVER_CLEARING_ACCOUNT_ID`, distinct from the Stripe clearing and
 * from Customer Deposits. Log mode falls back to `QBO_GATEWAY_CLEARING_ACCOUNT_ID` so the
 * dry-run payload still renders (it is never posted).
 */
export function resolveCloverLedgerAccounts(
  env: Record<string, string | undefined>,
  opts: { live: boolean },
): CloverLedgerAccountsResolution {
  const cloverClearing = pickId(env, CLOVER_LEDGER_ACCOUNT_ENV.cloverClearing);
  const deposits = pickId(env, CLOVER_LEDGER_ACCOUNT_ENV.customerDeposits);
  const missing: string[] = [];
  let clearing = cloverClearing;
  let clearingSource: string = CLOVER_LEDGER_ACCOUNT_ENV.cloverClearing;
  if (!clearing && !opts.live) {
    clearing = pickId(env, LEDGER_ACCOUNT_ENV.clearing);
    clearingSource = LEDGER_ACCOUNT_ENV.clearing;
  }
  if (!clearing) missing.push(CLOVER_LEDGER_ACCOUNT_ENV.cloverClearing);
  if (!deposits) missing.push(CLOVER_LEDGER_ACCOUNT_ENV.customerDeposits);
  if (!clearing || !deposits) {
    return { ok: false, detail: `unset or invalid: ${missing.join(", ")}`, missing };
  }
  if (clearing === deposits) {
    return {
      ok: false,
      detail: `${clearingSource} and ${CLOVER_LEDGER_ACCOUNT_ENV.customerDeposits} must be different accounts`,
      missing: [],
    };
  }
  if (opts.live && clearing === stripeClearingAccountIdFromEnv(env)) {
    return {
      ok: false,
      detail: `${CLOVER_LEDGER_ACCOUNT_ENV.cloverClearing} must differ from the Stripe clearing account (${STRIPE_LEDGER_ACCOUNT_ENV.stripeClearing} / ${STRIPE_CLEARING_FALLBACK_ENV})`,
      missing: [],
    };
  }
  return {
    ok: true,
    accounts: {
      clearingAccountId: clearing,
      customerDepositsAccountId: deposits,
      salesTaxPayableAccountId: pickId(env, CLOVER_LEDGER_ACCOUNT_ENV.salesTaxPayable),
      tipsPayableAccountId: pickId(env, CLOVER_LEDGER_ACCOUNT_ENV.tipsPayable),
    },
    taxMode: readCloverDepositTaxMode(env),
    clearingSource,
  };
}

export type CloverSplitInput = {
  amountCents: number;
  tipCents?: number | null;
  taxCents?: number | null;
  taxMode: CloverDepositTaxMode;
  accounts: CloverLedgerAccounts;
};

export type CloverSplit =
  | {
      ok: true;
      clearingCents: number;
      depositsCents: number;
      salesTaxCents: number;
      tipCents: number;
      taxCents: number;
    }
  | { ok: false; reason: "accounts_unconfigured" | "invalid_amount"; detail: string };

function nonNegativeInt(raw: number | null | undefined): number | null {
  if (raw === null || raw === undefined) return 0;
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
}

/** Decides the cents on each line. Tip > 0 without a Tips Payable account fails closed. */
export function splitCloverAmounts(input: CloverSplitInput): CloverSplit {
  const amount = input.amountCents;
  if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount <= 0) {
    return { ok: false, reason: "invalid_amount", detail: "payment.amount must be positive integer cents" };
  }
  const tip = nonNegativeInt(input.tipCents);
  const tax = nonNegativeInt(input.taxCents);
  if (tip === null) return { ok: false, reason: "invalid_amount", detail: "tipAmount must be non-negative integer cents" };
  if (tax === null || tax >= amount) {
    return { ok: false, reason: "invalid_amount", detail: "taxAmount must be integer cents below payment.amount" };
  }
  if (tip > 0 && !input.accounts.tipsPayableAccountId) {
    return {
      ok: false,
      reason: "accounts_unconfigured",
      detail: `tipAmount ${tip}c requires ${CLOVER_LEDGER_ACCOUNT_ENV.tipsPayable}`,
    };
  }
  const split = input.taxMode === "split_on_receipt" && tax > 0;
  if (split && !input.accounts.salesTaxPayableAccountId) {
    return {
      ok: false,
      reason: "accounts_unconfigured",
      detail: `${CLOVER_DEPOSIT_TAX_MODE_ENV}=split_on_receipt requires ${CLOVER_LEDGER_ACCOUNT_ENV.salesTaxPayable}`,
    };
  }
  const ids = [
    input.accounts.clearingAccountId,
    input.accounts.customerDepositsAccountId,
    ...(tip > 0 ? [input.accounts.tipsPayableAccountId] : []),
    ...(split ? [input.accounts.salesTaxPayableAccountId] : []),
  ];
  if (new Set(ids).size !== ids.length) {
    return { ok: false, reason: "accounts_unconfigured", detail: "Clover clearing, deposits, tips and tax accounts must differ" };
  }
  return {
    ok: true,
    clearingCents: amount + tip,
    depositsCents: split ? amount - tax : amount,
    salesTaxCents: split ? tax : 0,
    tipCents: tip,
    taxCents: tax,
  };
}

function line(
  description: string,
  cents: number,
  postingType: "Debit" | "Credit",
  accountId: string,
  customerId?: string | null,
): JournalEntryLine {
  return {
    Description: description,
    Amount: toQboAmount(cents),
    DetailType: "JournalEntryLineDetail",
    JournalEntryLineDetail: {
      PostingType: postingType,
      AccountRef: { value: accountId },
      ...(customerId && QBO_ID.test(customerId)
        ? { Entity: { Type: "Customer" as const, EntityRef: { value: customerId } } }
        : {}),
    },
  };
}

export type CloverJournalInput = {
  txnDate: string;
  docNumber: string;
  privateNote: string;
  description: string;
  qboCustomerId: string | null;
  split: Extract<CloverSplit, { ok: true }>;
  taxMode: CloverDepositTaxMode;
  accounts: CloverLedgerAccounts;
};

function memoWithTax(input: CloverJournalInput): string {
  const { split } = input;
  const tax =
    split.taxCents > 0
      ? input.taxMode === "split_on_receipt"
        ? ` | Sales tax ${split.taxCents}c split on receipt`
        : ` | Clover taxAmount ${split.taxCents}c deferred to invoice`
      : "";
  const tip = split.tipCents > 0 ? ` | Tip ${split.tipCents}c to Tips Payable` : "";
  return `${input.privateNote}${tax}${tip}`;
}

/** Clover capital event JournalEntry (sale). Balanced and asserted against amount + tip. */
export function buildCloverDepositJournalEntry(input: CloverJournalInput): LedgerJournalEntry {
  const { split, accounts } = input;
  const lines: JournalEntryLine[] = [
    line(input.description, split.clearingCents, "Debit", accounts.clearingAccountId),
    line(input.description, split.depositsCents, "Credit", accounts.customerDepositsAccountId, input.qboCustomerId),
  ];
  if (split.salesTaxCents > 0 && accounts.salesTaxPayableAccountId) {
    lines.push(line(`Sales tax ${input.description}`, split.salesTaxCents, "Credit", accounts.salesTaxPayableAccountId));
  }
  if (split.tipCents > 0 && accounts.tipsPayableAccountId) {
    lines.push(line(`Tip ${input.description}`, split.tipCents, "Credit", accounts.tipsPayableAccountId));
  }
  const entry: LedgerJournalEntry = {
    TxnDate: input.txnDate,
    DocNumber: assertDocNumber(input.docNumber),
    PrivateNote: memoWithTax(input),
    Line: lines,
  };
  const { debitCents } = assertJournalEntryBalanced(entry);
  if (debitCents !== split.clearingCents) {
    throw new Error(`Clover JournalEntry total ${debitCents}c does not equal amount + tip ${split.clearingCents}c.`);
  }
  return entry;
}

/** Clover refund / void: the exact mirror of the sale entry (credits clearing). */
export function buildCloverReversalJournalEntry(input: CloverJournalInput): LedgerJournalEntry {
  const { split, accounts } = input;
  const lines: JournalEntryLine[] = [
    line(input.description, split.depositsCents, "Debit", accounts.customerDepositsAccountId, input.qboCustomerId),
  ];
  if (split.salesTaxCents > 0 && accounts.salesTaxPayableAccountId) {
    lines.push(line(`Sales tax ${input.description}`, split.salesTaxCents, "Debit", accounts.salesTaxPayableAccountId));
  }
  if (split.tipCents > 0 && accounts.tipsPayableAccountId) {
    lines.push(line(`Tip ${input.description}`, split.tipCents, "Debit", accounts.tipsPayableAccountId));
  }
  lines.push(line(input.description, split.clearingCents, "Credit", accounts.clearingAccountId));
  const entry: LedgerJournalEntry = {
    TxnDate: input.txnDate,
    DocNumber: assertDocNumber(input.docNumber),
    PrivateNote: memoWithTax(input),
    Line: lines,
  };
  const { debitCents } = assertJournalEntryBalanced(entry);
  if (debitCents !== split.clearingCents) {
    throw new Error(`Clover reversal total ${debitCents}c does not equal refund + tip ${split.clearingCents}c.`);
  }
  return entry;
}

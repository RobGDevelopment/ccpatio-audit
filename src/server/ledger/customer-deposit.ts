/**
 * Phase 14: the pure Clover payment -> QuickBooks Online ledger translator.
 *
 * PURE. No I/O, no database, no env reads, no clock, no import from the QBO client. Every
 * money amount here is an INTEGER NUMBER OF CENTS until the single, tested boundary
 * (`toQboAmount`) turns it into the two-decimal JSON number QuickBooks wants.
 *
 * GAAP rules (operator-ratified):
 *  - The showroom never touches QBO. QBO is written only on a CAPITAL EVENT: a Clover payment
 *    successfully attached to an APPROVED quote. Anything else is `ignore` (never reaches QBO)
 *    or `triage` (a person must act).
 *  - The document is always a JournalEntry: DEBIT the clearing account, CREDIT the
 *    "Customer Deposits" liability account (customer entity on the credit line).
 *  - The sync strictly records CASH RECEIVED. No tax line, no revenue recognition (Phase 15),
 *    no rounding plug: a single amount cannot be off by a cent against itself.
 *  - The GHL quote id (`GHL-<opportunityId>`) is injected into the JournalEntry notes. The
 *    Clover order id is stored in Postgres (pos_receipts.clover_order_id) and echoed in the note.
 *
 * The QBO customer is found-or-created by the GHL contact email BEFORE this runs; the resolved
 * QBO customer id is an input. That lookup is I/O and lives in the worker, not here.
 */
import { qboRequestId } from "@/server/sre/idempotency";
import {
  parseWooOrderIdFromDocNumber,
  wooDepositDocNumber,
  wooFeeDocNumber,
  wooRefundDocNumber,
} from "@/server/ledger/ledger-doc-numbers";

export const LEDGER_DOC_TYPE = "JournalEntry" as const;
/** QBO Accounting API entity path segment for a JournalEntry. */
export const LEDGER_JOURNAL_ENTRY_ENDPOINT = "journalentry" as const;
/** Books close on Phoenix time, so a 6pm register close never lands on tomorrow's date. */
export const LEDGER_ACCOUNTING_TIME_ZONE = "America/Phoenix" as const;
/** Leg name for the deterministic Intuit `requestid`. One capital event = one JournalEntry. */
export const LEDGER_DEPOSIT_LEG = "customer_deposit_je" as const;

/** Names of the two account settings. Only NAMES ever appear in `detail`; never values. */
export const LEDGER_ACCOUNT_ENV = {
  clearing: "QBO_GATEWAY_CLEARING_ACCOUNT_ID",
  customerDeposits: "QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID",
} as const;

export const QUOTE_REF_PATTERN = /^GHL-[A-Za-z0-9_-]{1,59}$/;
/** Clover ids are short alphanumerics. Anything else is a bug upstream, not data to sanitize. */
const CLOVER_ID_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
/** QuickBooks entity and account ids are numeric strings. */
const QBO_ID_PATTERN = /^\d{1,20}$/;

/**
 * Mirrors the CHECK on ledger_triage.reason (0056 + additive 0081 `pre_cutover`).
 * Keep in sync with `src/server/db/schema.ts` and migration 0081.
 */
export const LEDGER_TRIAGE_REASONS = [
  "quote_ref_invalid",
  "quote_not_approved",
  "invalid_amount",
  "unsupported_currency",
  "customer_email_missing",
  "customer_unresolved",
  "accounts_unconfigured",
  "qbo_rejected",
  "pre_cutover",
] as const;
export type LedgerTriageReason = (typeof LEDGER_TRIAGE_REASONS)[number];

/** Recorded on pos_receipts.last_error with status `ignored`. Never reaches QBO. */
export const LEDGER_IGNORE_REASONS = [
  "not_a_sale",
  "no_quote_attached",
] as const;
export type LedgerIgnoreReason = (typeof LEDGER_IGNORE_REASONS)[number];

// ---------------------------------------------------------------------------
// Integer cents <-> QBO amount
// ---------------------------------------------------------------------------

function assertCents(cents: number, label: string): void {
  if (typeof cents !== "number" || !Number.isSafeInteger(cents) || cents < 0) {
    throw new RangeError(
      `${label} must be a non-negative safe integer number of cents.`,
    );
  }
}

/**
 * Integer cents -> the QBO JSON amount (two decimals). Built from integer division and
 * remainder, never `cents / 100`, so no float ever carries a running total.
 *   toQboAmount(5)      -> 0.05
 *   toQboAmount(129900) -> 1299
 *   toQboAmount(2999)   -> 29.99
 */
export function toQboAmount(cents: number): number {
  assertCents(cents, "cents");
  // `cents - remainder` is an exact multiple of 100, so this division is exact: no rounding
  // can ever move a whole-dollar amount, even near Number.MAX_SAFE_INTEGER.
  const remainder = cents % 100;
  const dollars = (cents - remainder) / 100;
  const text = `${dollars}.${String(remainder).padStart(2, "0")}`;
  const amount = Number(text);
  // A JSON number holds two decimals exactly only below roughly 3.5e13 dollars. Beyond that
  // the nearest double is a DIFFERENT cent value. Refuse rather than silently book the wrong cent.
  if (amount.toFixed(2) !== text) {
    throw new RangeError(
      "cents is too large to represent exactly as a QBO amount.",
    );
  }
  return amount;
}

/** The inverse, used to re-verify a built payload. Refuses anything with more than two decimals. */
export function qboAmountToCents(amount: number): number {
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) {
    throw new RangeError("amount must be a finite, non-negative number.");
  }
  const fixed = amount.toFixed(2);
  if (Number(fixed) !== amount) {
    throw new RangeError("amount has more than two decimal places.");
  }
  const cents = Number(fixed.replace(".", ""));
  assertCents(cents, "amount");
  return cents;
}

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

/** Lower-cased, trimmed email or null. The find-or-create key for the QBO customer. */
export function normalizeCustomerEmail(
  raw: string | null | undefined,
): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  if (email.length === 0 || email.length > 254) return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

/** Clover webhook object ids look like `P:ABC123`. The REST path and our tables want `ABC123`. */
export function stripCloverPaymentPrefix(raw: string): string {
  return raw.startsWith("P:") ? raw.slice(2) : raw;
}

/** `YYYY-MM-DD` of an instant on the Phoenix calendar. */
export function accountingDate(epochMs: number): string {
  if (!Number.isFinite(epochMs))
    throw new RangeError("createdAtMs must be a finite epoch time.");
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: LEDGER_ACCOUNTING_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(epochMs));
  const pick = (type: string): string =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${pick("year")}-${pick("month")}-${pick("day")}`;
}

/** Reads the two account ids from an env-like record the CALLER passes. This module never reads process.env. */
export function ledgerAccountsFromEnv(
  env: Record<string, string | undefined>,
): {
  clearingAccountId: string | null;
  customerDepositsAccountId: string | null;
} {
  const get = (name: string): string | null => env[name]?.trim() || null;
  return {
    clearingAccountId: get(LEDGER_ACCOUNT_ENV.clearing),
    customerDepositsAccountId: get(LEDGER_ACCOUNT_ENV.customerDeposits),
  };
}

// ---------------------------------------------------------------------------
// The JournalEntry
// ---------------------------------------------------------------------------

export type JournalEntryLine = {
  Description: string;
  Amount: number;
  DetailType: "JournalEntryLineDetail";
  JournalEntryLineDetail: {
    PostingType: "Debit" | "Credit";
    AccountRef: { value: string };
    Entity?: { Type: "Customer"; EntityRef: { value: string } };
  };
};

export type CustomerDepositJournalEntry = {
  TxnDate: string;
  PrivateNote: string;
  /** Always [debit clearing, credit Customer Deposits]. */
  Line: [JournalEntryLine, JournalEntryLine];
};

/**
 * Re-derives the cents from the payload's own two-decimal amounts and proves debits equal
 * credits. Throws on any imbalance, so an unbalanced entry can never be returned or posted.
 */
export function assertJournalEntryBalanced(entry: {
  Line: readonly JournalEntryLine[];
}): {
  debitCents: number;
  creditCents: number;
} {
  let debitCents = 0;
  let creditCents = 0;
  for (const line of entry.Line) {
    const cents = qboAmountToCents(line.Amount);
    if (line.JournalEntryLineDetail.PostingType === "Debit")
      debitCents += cents;
    else creditCents += cents;
  }
  if (debitCents <= 0 || debitCents !== creditCents) {
    throw new Error(
      `JournalEntry is not balanced (debit ${debitCents} cents, credit ${creditCents} cents).`,
    );
  }
  return { debitCents, creditCents };
}

export type CapitalEventInput = {
  payment: {
    /** With or without the webhook `P:` prefix. */
    id: string;
    merchantId: string;
    /** Clover reports integer cents. Anything else is rejected as `invalid_amount`. */
    amountCents: number;
    currency: string;
    /** Clover payment `result`. Only `SUCCESS` is a sale. */
    result: string;
    refunded?: boolean;
    /** Clover payment timestamp (epoch ms). Decides the accounting date in Phoenix time. */
    createdAtMs: number;
  };
  /** Stored on pos_receipts.clover_order_id and echoed in the note. */
  cloverOrderId: string | null;
  /** The quote this payment was attached to. `null` means a showroom ticket. */
  quote: { ref: string | null; approved: boolean } | null;
  customer: {
    /** GHL contact email (the find-or-create key). */
    email: string | null;
    /** Result of the find-or-create. */
    qboCustomerId: string | null;
  };
  accounts: {
    clearingAccountId: string | null | undefined;
    customerDepositsAccountId: string | null | undefined;
  };
};

export type CapitalEventDecision =
  | {
      outcome: "post";
      docType: typeof LEDGER_DOC_TYPE;
      endpoint: typeof LEDGER_JOURNAL_ENTRY_ENDPOINT;
      /** Deterministic Intuit `requestid` (<= 50 chars). Reuse it on every retry. */
      requestId: string;
      /** Bare Clover payment id (no `P:`). */
      paymentId: string;
      quoteRef: string;
      customerEmail: string;
      txnDate: string;
      amountCents: number;
      debitCents: number;
      creditCents: number;
      body: CustomerDepositJournalEntry;
    }
  | { outcome: "ignore"; reason: LedgerIgnoreReason }
  | { outcome: "triage"; reason: LedgerTriageReason; detail: string | null };

function triage(
  reason: LedgerTriageReason,
  detail: string | null = null,
): CapitalEventDecision {
  return { outcome: "triage", reason, detail };
}

/**
 * Decides what a Clover payment means for the books and, for a capital event, builds the
 * balanced JournalEntry. Order of judgement (first match wins):
 *   1. not a successful sale / refund      -> ignore  not_a_sale
 *   2. no quote attached (showroom ticket) -> ignore  no_quote_attached   (QBO untouched)
 *   3. quote key malformed                 -> triage  quote_ref_invalid
 *   4. quote not approved                  -> triage  quote_not_approved
 *   5. amount not a positive integer       -> triage  invalid_amount
 *   6. currency is not USD                 -> triage  unsupported_currency
 *   7. no usable GHL contact email         -> triage  customer_email_missing
 *   8. QBO customer not resolved           -> triage  customer_unresolved
 *   9. account ids unset / not distinct    -> triage  accounts_unconfigured
 *  10. otherwise                           -> post    JournalEntry
 *
 * Malformed Clover ids or a non-finite timestamp THROW: they are upstream bugs, and inventing
 * a key would collapse distinct payments onto one idempotency key.
 */
export function buildCustomerDepositEntry(
  input: CapitalEventInput,
): CapitalEventDecision {
  const { payment, quote, customer, accounts } = input;

  // Identity first: a malformed id is a bug, not a business outcome.
  const paymentId = stripCloverPaymentPrefix(String(payment.id ?? "").trim());
  if (!CLOVER_ID_PATTERN.test(paymentId)) {
    throw new TypeError("Clover payment id is missing or malformed.");
  }
  const merchantId = String(payment.merchantId ?? "").trim();
  if (!CLOVER_ID_PATTERN.test(merchantId)) {
    throw new TypeError("Clover merchant id is missing or malformed.");
  }
  const cloverOrderId =
    input.cloverOrderId === null ? null : String(input.cloverOrderId).trim();
  if (cloverOrderId !== null && !CLOVER_ID_PATTERN.test(cloverOrderId)) {
    throw new TypeError("Clover order id is malformed.");
  }

  // 1. Only a successful, non-refunded payment is a sale.
  if (payment.result !== "SUCCESS" || payment.refunded === true) {
    return { outcome: "ignore", reason: "not_a_sale" };
  }

  // 2. The showroom never touches QBO.
  const quoteRef = quote?.ref?.trim() ?? "";
  if (!quote || quoteRef === "") {
    return { outcome: "ignore", reason: "no_quote_attached" };
  }

  // 3-4. The quote must be a real GHL key and approved.
  if (!QUOTE_REF_PATTERN.test(quoteRef)) return triage("quote_ref_invalid");
  if (quote.approved !== true) return triage("quote_not_approved");

  // 5-6. Cash received: a positive integer number of USD cents.
  const amountCents = payment.amountCents;
  if (
    typeof amountCents !== "number" ||
    !Number.isSafeInteger(amountCents) ||
    amountCents <= 0
  ) {
    return triage("invalid_amount");
  }
  if (
    String(payment.currency ?? "")
      .trim()
      .toUpperCase() !== "USD"
  ) {
    return triage("unsupported_currency");
  }

  // 7-8. The QBO customer comes from the GHL contact email.
  const email = normalizeCustomerEmail(customer.email);
  if (email === null) return triage("customer_email_missing");
  const qboCustomerId = customer.qboCustomerId?.trim() ?? "";
  if (!QBO_ID_PATTERN.test(qboCustomerId)) return triage("customer_unresolved");

  // 9. Both accounts must be set, numeric, and different (a self-balancing entry books nothing).
  const clearing = accounts.clearingAccountId?.trim() ?? "";
  const deposits = accounts.customerDepositsAccountId?.trim() ?? "";
  const unset: string[] = [];
  if (!QBO_ID_PATTERN.test(clearing)) unset.push(LEDGER_ACCOUNT_ENV.clearing);
  if (!QBO_ID_PATTERN.test(deposits))
    unset.push(LEDGER_ACCOUNT_ENV.customerDeposits);
  if (unset.length > 0)
    return triage(
      "accounts_unconfigured",
      `unset or invalid: ${unset.join(", ")}`,
    );
  if (clearing === deposits) {
    return triage(
      "accounts_unconfigured",
      `${LEDGER_ACCOUNT_ENV.clearing} and ${LEDGER_ACCOUNT_ENV.customerDeposits} must be different accounts`,
    );
  }

  // 10. Build the balanced JournalEntry.
  const txnDate = accountingDate(payment.createdAtMs);
  const amount = toQboAmount(amountCents);
  const description = `Customer deposit ${quoteRef}`;
  const body: CustomerDepositJournalEntry = {
    TxnDate: txnDate,
    PrivateNote:
      `Customer deposit | Quote ${quoteRef} | Clover payment ${paymentId} | ` +
      `Clover order ${cloverOrderId ?? "n/a"} | Merchant ${merchantId}`,
    Line: [
      {
        Description: description,
        Amount: amount,
        DetailType: "JournalEntryLineDetail",
        JournalEntryLineDetail: {
          PostingType: "Debit",
          AccountRef: { value: clearing },
        },
      },
      {
        Description: description,
        Amount: amount,
        DetailType: "JournalEntryLineDetail",
        JournalEntryLineDetail: {
          PostingType: "Credit",
          AccountRef: { value: deposits },
          Entity: { Type: "Customer", EntityRef: { value: qboCustomerId } },
        },
      },
    ],
  };

  // Independent proof from the payload itself: debits == credits == the Clover cents.
  const { debitCents, creditCents } = assertJournalEntryBalanced(body);
  if (debitCents !== amountCents) {
    throw new Error(
      "JournalEntry total does not equal the Clover payment amount.",
    );
  }

  return {
    outcome: "post",
    docType: LEDGER_DOC_TYPE,
    endpoint: LEDGER_JOURNAL_ENTRY_ENDPOINT,
    requestId: qboRequestId(`${merchantId}:${paymentId}`, LEDGER_DEPOSIT_LEG),
    paymentId,
    quoteRef,
    customerEmail: email,
    txnDate,
    amountCents,
    debitCents,
    creditCents,
    body,
  };
}

// ---------------------------------------------------------------------------
// Look-Ahead 4.1: QBO customer identity (Error 6240 / 610 / 4000 hardening)
//
// QBO enforces case-insensitive DisplayName uniqueness across Customers, Vendors AND
// Employees, hides inactive rows from a default query, forbids `:` (sub-customer
// separator), and parses `'` in a query literal as end-of-string. These helpers decide;
// the I/O lives in `findOrCreateQboCustomer`.
// ---------------------------------------------------------------------------

/** QBO allows 100 chars; 80 leaves room for a " (Client #...)" disambiguator. */
export const QBO_DISPLAY_NAME_BASE_MAX = 80;
export const QBO_DISPLAY_NAME_MAX = 100;

function stripControlChars(raw: string): string {
  let out = "";
  for (const ch of raw) {
    const code = ch.codePointAt(0) ?? 0;
    const isControl = code < 0x20 || (code >= 0x7f && code <= 0x9f);
    if (!isControl) out += ch;
    else if (/\s/.test(ch)) out += " ";
  }
  return out;
}

/** `:` -> `-`, control chars stripped, whitespace collapsed, trimmed to <= 80 chars. */
export function sanitizeQboDisplayName(raw: string | null | undefined): string {
  if (typeof raw !== "string") return "";
  return stripControlChars(raw.replace(/:/g, "-"))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, QBO_DISPLAY_NAME_BASE_MAX)
    .trim();
}

/** QBO query literal escaping: `\` -> `\\`, `'` -> `\'` (O'Connor never throws Error 4000). */
export function escapeQboSqlLiteral(raw: string): string {
  return raw.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

/** 10-digit US phone (a leading country `1` is dropped) or null. */
export function normalizeUsPhone10(
  raw: string | null | undefined,
): string | null {
  if (typeof raw !== "string") return null;
  let digits = raw.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) digits = digits.slice(1);
  return digits.length === 10 ? digits : null;
}

/** First 5 digits of a US ZIP / ZIP+4, or null. */
export function normalizeZip5(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const match = /^\s*(\d{5})(?:\s*-?\s*\d{4})?\s*$/.exec(raw);
  return match ? match[1] : null;
}

/** Leading house number of an address line (`"1234 E Camelback Rd"` -> `"1234"`), or null. */
export function extractStreetNumber(
  line1: string | null | undefined,
): string | null {
  if (typeof line1 !== "string") return null;
  const match = /^\s*(\d{1,8})(?:[A-Za-z]\b|\b)/.exec(line1);
  return match ? match[1] : null;
}

export type QboCustomerRow = {
  Id?: string;
  Active?: boolean;
  DisplayName?: string;
  PrimaryPhone?: { FreeFormNumber?: string } | null;
  BillAddr?: { Line1?: string; PostalCode?: string } | null;
};

export type QboCustomerIdentityHints = {
  phone10: string | null;
  zip5: string | null;
  streetNumber: string | null;
};

export function buildQboCustomerIdentityHints(input: {
  phone?: string | null;
  zip5?: string | null;
  streetNumber?: string | null;
  billingAddress?: { line1?: string | null; postalCode?: string | null } | null;
}): QboCustomerIdentityHints {
  return {
    phone10: normalizeUsPhone10(input.phone),
    zip5: normalizeZip5(input.zip5 ?? input.billingAddress?.postalCode ?? null),
    streetNumber:
      extractStreetNumber(input.streetNumber ?? null) ??
      extractStreetNumber(input.billingAddress?.line1 ?? null),
  };
}

function hasQboId(
  row: QboCustomerRow | null | undefined,
): row is QboCustomerRow & { Id: string } {
  return typeof row?.Id === "string" && QBO_ID_PATTERN.test(row.Id.trim());
}

/** Email match: reuse only an ACTIVE customer. Posting against an inactive one is Error 610. */
export function pickActiveQboEmailMatch(
  rows: readonly QboCustomerRow[] | null | undefined,
): (QboCustomerRow & { Id: string }) | null {
  for (const row of rows ?? []) {
    if (hasQboId(row) && row.Active === true) return row;
  }
  return null;
}

/**
 * DisplayName match is the same person only when ACTIVE and either the 10-digit phone or
 * the 5-digit ZIP + street number agree (links a Path A showroom client using a spouse's
 * email on Path B web). A bare name collision is a different person.
 */
export function isSameQboCustomer(
  row: QboCustomerRow,
  hints: QboCustomerIdentityHints,
): boolean {
  if (!hasQboId(row) || row.Active !== true) return false;
  const rowPhone = normalizeUsPhone10(row.PrimaryPhone?.FreeFormNumber ?? null);
  if (hints.phone10 && rowPhone && rowPhone === hints.phone10) return true;
  const rowZip = normalizeZip5(row.BillAddr?.PostalCode ?? null);
  const rowStreet = extractStreetNumber(row.BillAddr?.Line1 ?? null);
  return Boolean(
    hints.zip5 &&
    hints.streetNumber &&
    rowZip === hints.zip5 &&
    rowStreet === hints.streetNumber,
  );
}

export type QboDisplayNameDecision =
  | { action: "reuse"; id: string; displayName: string }
  | { action: "create"; reason: "no_rows" | "inactive" | "distinct_person" };

/** Decides what the `Active IN (true, false)` DisplayName lookup rows mean. */
export function decideQboDisplayNameMatch(
  rows: readonly QboCustomerRow[] | null | undefined,
  hints: QboCustomerIdentityHints,
  cleanName: string,
): QboDisplayNameDecision {
  const usable = (rows ?? []).filter(hasQboId);
  if (usable.length === 0) return { action: "create", reason: "no_rows" };
  const same = usable.find((row) => isSameQboCustomer(row, hints));
  if (same) {
    return {
      action: "reuse",
      id: same.Id.trim(),
      displayName: same.DisplayName?.trim() || cleanName,
    };
  }
  return {
    action: "create",
    reason: usable.every((row) => row.Active !== true)
      ? "inactive"
      : "distinct_person",
  };
}

/** Stable 6-char key for a disambiguator when no Woo/Clover source id is available. */
export function qboStableShortKey(seed: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36).toUpperCase().padStart(6, "0").slice(-6);
}

function sanitizeSourceId(
  raw: string | number | null | undefined,
): string | null {
  if (raw === null || raw === undefined) return null;
  const clean = String(raw).replace(/[^A-Za-z0-9_-]/g, "");
  return clean.length > 0 ? clean.slice(-16) : null;
}

function withSuffix(cleanName: string, suffix: string): string {
  const room = QBO_DISPLAY_NAME_MAX - suffix.length;
  return `${cleanName.slice(0, Math.max(0, room)).trim()}${suffix}`;
}

/**
 * Disambiguated DisplayNames, tried in order after a collision:
 *   1. `${cleanName} (${zip5 || "Web #" + sourceId})`
 *   2. `${cleanName} (Client #${sourceId})`
 *   3. `${cleanName} (Client #${fallbackKey})`
 * `fallbackKey` (e.g. `qboStableShortKey(email)`) also stands in when there is no source id.
 */
export function qboDisambiguatedDisplayNames(input: {
  cleanName: string;
  zip5?: string | null;
  sourceId?: string | number | null;
  fallbackKey: string;
}): string[] {
  const fallback = sanitizeSourceId(input.fallbackKey) ?? "0";
  const source = sanitizeSourceId(input.sourceId) ?? fallback;
  const zip5 = normalizeZip5(input.zip5 ?? null);
  const names = [
    withSuffix(input.cleanName, ` (${zip5 || `Web #${source}`})`),
    withSuffix(input.cleanName, ` (Client #${source})`),
    withSuffix(input.cleanName, ` (Client #${fallback})`),
  ];
  return [...new Set(names)];
}

export type QboCustomerFaultKind =
  "duplicate_name" | "inactive_reference" | "query_parse";

/** Classifies a QBO Fault message (6240 / 610 / 4000). Anything else is not ours to absorb. */
export function classifyQboCustomerFault(
  message: string | null | undefined,
): QboCustomerFaultKind | null {
  const text = typeof message === "string" ? message : "";
  if (/\b6240\b|Duplicate Name Exists/i.test(text)) return "duplicate_name";
  if (/\b610\b|Object Not Found|made inactive/i.test(text))
    return "inactive_reference";
  if (/\b4000\b|QueryParserError|Error parsing query/i.test(text))
    return "query_parse";
  return null;
}

export type QboDocNumberFaultKind = "duplicate_doc_number";

/**
 * QBO Error 6140 "Duplicate Document Number": a JournalEntry with this DocNumber already
 * exists (an earlier POST landed but its response was lost). Layer 3 re-queries and adopts it.
 */
export function classifyQboDocNumberFault(
  message: string | null | undefined,
): QboDocNumberFaultKind | null {
  const text = typeof message === "string" ? message : "";
  return /\b6140\b|Duplicate Document Number/i.test(text)
    ? "duplicate_doc_number"
    : null;
}

// ---------------------------------------------------------------------------
// Look-Ahead 4.2: Stripe two-step clearing + 24-hour sunk-fee refund
//
//   Entry 1 (sale):   DR Stripe Clearing gross | CR Customer Deposits (gross - tax) | CR Sales Tax Payable
//   Entry 2 (fee):    DR Merchant Processing Fees fee | CR Stripe Clearing fee
//   Entry 3 (refund): DR Customer Deposits + DR Sales Tax Payable | CR Stripe Clearing gross refund
// Stripe keeps the processing fee on a refund (`refund.balance_transaction.fee === 0`), so
// Entry 2 is NEVER reversed; only a non-zero refund fee is booked, as its exact delta.
// ---------------------------------------------------------------------------

export const STRIPE_LEDGER_ACCOUNT_ENV = {
  stripeClearing: "QBO_STRIPE_CLEARING_ACCOUNT_ID",
  customerDeposits: LEDGER_ACCOUNT_ENV.customerDeposits,
  salesTaxPayable: "QBO_SALES_TAX_PAYABLE_ACCOUNT_ID",
  merchantFees: "QBO_MERCHANT_FEES_ACCOUNT_ID",
} as const;
/** Pre-#13.1 shared clearing account, read only when `QBO_STRIPE_CLEARING_ACCOUNT_ID` is unset. */
export const STRIPE_CLEARING_FALLBACK_ENV = LEDGER_ACCOUNT_ENV.clearing;

export const STRIPE_FEE_LEG = "stripe_fee_je" as const;
export const STRIPE_REFUND_LEG = "stripe_refund_je" as const;
export const STRIPE_REFUND_FEE_DELTA_LEG =
  "stripe_refund_fee_delta_je" as const;

export type StripeLedgerAccounts = {
  stripeClearingAccountId: string;
  customerDepositsAccountId: string;
  salesTaxPayableAccountId: string;
  merchantFeesAccountId: string;
};

export class LedgerInvariantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LedgerInvariantError";
  }
}

/** Reads the Stripe ledger account ids from an env-like record the CALLER passes. */
export function stripeLedgerAccountsFromEnv(
  env: Record<string, string | undefined>,
): {
  accounts: Partial<StripeLedgerAccounts>;
  missing: string[];
} {
  const pick = (name: string): string | undefined => {
    const value = env[name]?.trim().replace(/^["']|["']$/g, "");
    return value && QBO_ID_PATTERN.test(value) ? value : undefined;
  };
  const accounts: Partial<StripeLedgerAccounts> = {
    stripeClearingAccountId:
      pick(STRIPE_LEDGER_ACCOUNT_ENV.stripeClearing) ??
      pick(STRIPE_CLEARING_FALLBACK_ENV),
    customerDepositsAccountId: pick(STRIPE_LEDGER_ACCOUNT_ENV.customerDeposits),
    salesTaxPayableAccountId: pick(STRIPE_LEDGER_ACCOUNT_ENV.salesTaxPayable),
    merchantFeesAccountId: pick(STRIPE_LEDGER_ACCOUNT_ENV.merchantFees),
  };
  const missing = (
    Object.keys(STRIPE_LEDGER_ACCOUNT_ENV) as Array<
      keyof typeof STRIPE_LEDGER_ACCOUNT_ENV
    >
  )
    .filter((key) => {
      const field = `${key}AccountId` as keyof StripeLedgerAccounts;
      return accounts[field] === undefined;
    })
    .map((key) => STRIPE_LEDGER_ACCOUNT_ENV[key]);
  return { accounts, missing };
}

/**
 * Thin wrapper over the PR #13.1 scheme: `WOO-30925` (or `WOO-DEP-30925`) ->
 * `WOO-DEP-30925` / `WOO-FEE-30925` / `WOO-RFD-30925` (full-order refund keyed by the order id;
 * per-refund entries use `wooRefundDocNumber(refundId)`). A non-Woo base keeps the legacy
 * suffix form, kept within QBO's 21-char DocNumber.
 */
export function stripeLedgerDocNumbers(baseDocNumber: string): {
  sale: string;
  fee: string;
  refund: string;
} {
  const base = baseDocNumber.trim();
  if (!base) throw new LedgerInvariantError("DocNumber base is required.");
  const wooOrderId = parseWooOrderIdFromDocNumber(base);
  if (wooOrderId) {
    return {
      sale: wooDepositDocNumber(wooOrderId),
      fee: wooFeeDocNumber(wooOrderId),
      refund: wooRefundDocNumber(wooOrderId),
    };
  }
  const fit = (suffix: string) =>
    `${base.slice(0, 21 - suffix.length)}${suffix}`;
  return { sale: base.slice(0, 21), fee: fit("-FEE"), refund: fit("-RF") };
}

export type LedgerJournalEntry = {
  TxnDate: string;
  DocNumber: string;
  PrivateNote: string;
  Line: JournalEntryLine[];
};

function assertPositiveCents(cents: number, label: string): void {
  if (typeof cents !== "number" || !Number.isSafeInteger(cents) || cents <= 0) {
    throw new LedgerInvariantError(
      `${label} must be a positive safe integer number of cents.`,
    );
  }
}

function assertAccountId(value: string, label: string): string {
  const id = String(value ?? "").trim();
  if (!QBO_ID_PATTERN.test(id))
    throw new LedgerInvariantError(
      `${label} must be a numeric QBO Account Id.`,
    );
  return id;
}

function assertEntryHeader(txnDate: string, docNumber: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(txnDate))
    throw new LedgerInvariantError("txnDate must be YYYY-MM-DD.");
  const doc = docNumber.trim();
  if (doc.length < 1 || doc.length > 21)
    throw new LedgerInvariantError("DocNumber must be 1..21 chars.");
}

/**
 * Horizon 2.2 / QBO AST Error 6000 guard:
 * Attach `Entity: Customer` ONLY on JournalEntry lines targeting Customer Deposits
 * (`QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID` / Account 27). Never attach Entity on Sales Taxes
 * Payable (`1150040003`), Merchant Fees, or Clearing — AST rejects Customer EntityRef
 * on tax-agency liability lines with Error 6000.
 */
export function shouldAttachCustomerEntityOnJeLine(
  accountId: string,
  customerDepositsAccountId: string | null | undefined,
): boolean {
  const account = String(accountId ?? "").trim();
  const deposits = String(customerDepositsAccountId ?? "").trim();
  return (
    QBO_ID_PATTERN.test(account) &&
    QBO_ID_PATTERN.test(deposits) &&
    account === deposits
  );
}

function jeLine(
  description: string,
  cents: number,
  postingType: "Debit" | "Credit",
  accountId: string,
  customerId?: string,
  customerDepositsAccountId?: string,
): JournalEntryLine {
  const attachEntity =
    Boolean(customerId) &&
    shouldAttachCustomerEntityOnJeLine(
      accountId,
      customerDepositsAccountId ?? accountId,
    );
  return {
    Description: description,
    Amount: toQboAmount(cents),
    DetailType: "JournalEntryLineDetail",
    JournalEntryLineDetail: {
      PostingType: postingType,
      AccountRef: { value: accountId },
      ...(attachEntity
        ? {
            Entity: {
              Type: "Customer" as const,
              EntityRef: { value: customerId! },
            },
          }
        : {}),
    },
  };
}

function finalizeEntry(
  entry: LedgerJournalEntry,
  expectedCents: number,
): LedgerJournalEntry {
  const { debitCents } = assertJournalEntryBalanced(entry);
  if (debitCents !== expectedCents) {
    throw new LedgerInvariantError(
      `JournalEntry total ${debitCents}c does not equal ${expectedCents}c.`,
    );
  }
  return entry;
}

export type StripeSaleEntryInput = {
  txnDate: string;
  docNumber: string;
  orderRef: string;
  qboCustomerId: string;
  /** Woo `order.total` in cents (what Stripe charged). */
  grossCents: number;
  /** Post-coupon `line_items[].total` + `fee_lines[].total` + `shipping_total`, in cents. */
  netExTaxCents: number;
  /** Woo `order.total_tax` in cents (already includes shipping and fee tax). */
  totalTaxCents: number;
  /** Woo per-line rounding residual (-2..+2), absorbed by Customer Deposits. */
  roundingAdjustmentCents?: number;
  /** TaxJar pass-through penny balance. `false` hard-blocks the deposit. */
  taxBalanceOk: boolean;
  accounts: Pick<
    StripeLedgerAccounts,
    | "stripeClearingAccountId"
    | "customerDepositsAccountId"
    | "salesTaxPayableAccountId"
  >;
};

/** Entry 1: DR Stripe Clearing gross | CR Customer Deposits | CR Sales Tax Payable. */
export function buildStripeSaleEntry(
  input: StripeSaleEntryInput,
): LedgerJournalEntry {
  if (input.taxBalanceOk !== true) {
    throw new LedgerInvariantError(
      `Order ${input.orderRef} failed the TaxJar penny balance; the Stripe sale entry is blocked.`,
    );
  }
  assertEntryHeader(input.txnDate, input.docNumber);
  assertPositiveCents(input.grossCents, "grossCents");
  assertCents(input.totalTaxCents, "totalTaxCents");
  const rounding = input.roundingAdjustmentCents ?? 0;
  if (!Number.isSafeInteger(rounding) || Math.abs(rounding) > 2) {
    throw new LedgerInvariantError(
      "roundingAdjustmentCents must be an integer within -2..+2.",
    );
  }
  if (!Number.isSafeInteger(input.netExTaxCents)) {
    throw new LedgerInvariantError("netExTaxCents must be a safe integer.");
  }
  const depositsCents = input.netExTaxCents + rounding;
  assertPositiveCents(depositsCents, "Customer Deposits credit");
  if (depositsCents + input.totalTaxCents !== input.grossCents) {
    throw new LedgerInvariantError(
      `Order ${input.orderRef}: deposits ${depositsCents}c + tax ${input.totalTaxCents}c != gross ${input.grossCents}c.`,
    );
  }
  const customerId = String(input.qboCustomerId ?? "").trim();
  if (!QBO_ID_PATTERN.test(customerId))
    throw new LedgerInvariantError("qboCustomerId must be numeric.");
  const clearing = assertAccountId(
    input.accounts.stripeClearingAccountId,
    "Stripe Clearing",
  );
  const deposits = assertAccountId(
    input.accounts.customerDepositsAccountId,
    "Customer Deposits",
  );
  const tax = assertAccountId(
    input.accounts.salesTaxPayableAccountId,
    "Sales Tax Payable",
  );
  if (new Set([clearing, deposits, tax]).size !== 3) {
    throw new LedgerInvariantError(
      "Stripe Clearing, Customer Deposits and Sales Tax Payable must differ.",
    );
  }

  const description = `Stripe sale ${input.orderRef}`;
  const lines: JournalEntryLine[] = [
    // Clearing: Entity omitted (Horizon 2.2).
    jeLine(description, input.grossCents, "Debit", clearing),
    // Account 27 Customer Deposits: Entity REQUIRED.
    jeLine(
      `Customer deposit ${input.orderRef}`,
      depositsCents,
      "Credit",
      deposits,
      customerId,
      deposits,
    ),
  ];
  if (input.totalTaxCents > 0) {
    // Sales Taxes Payable: Entity OMITTED — prevents QBO AST Error 6000.
    lines.push(
      jeLine(
        `Sales tax (TaxJar) ${input.orderRef}`,
        input.totalTaxCents,
        "Credit",
        tax,
      ),
    );
  }
  return finalizeEntry(
    {
      TxnDate: input.txnDate,
      DocNumber: input.docNumber.trim(),
      PrivateNote:
        `Stripe sale | ${input.orderRef} | gross ${input.grossCents}c | tax ${input.totalTaxCents}c` +
        (rounding !== 0 ? ` | rounding ${rounding}c` : ""),
      Line: lines,
    },
    input.grossCents,
  );
}

/**
 * The authoritative fee: integer cents from `balance_transaction.fee`, carried with its
 * `txn_...` id. A fee without a balance transaction (a formula, `_stripe_fee` meta) is refused.
 */
export type StripeBalanceTransactionFee = {
  balanceTransactionId: string;
  feeCents: number;
};

/** Entry 2: DR Merchant Processing Fees | CR Stripe Clearing. `null` when the fee is 0. */
export function buildStripeFeeEntry(input: {
  txnDate: string;
  docNumber: string;
  orderRef: string;
  fee: StripeBalanceTransactionFee;
  accounts: Pick<
    StripeLedgerAccounts,
    "stripeClearingAccountId" | "merchantFeesAccountId"
  >;
}): LedgerJournalEntry | null {
  const btId = String(input.fee?.balanceTransactionId ?? "");
  // Tier 1: Stripe balance_transaction (txn_...). Tier 2 (PR #14): verified Woo meta.
  if (
    !/^txn_[A-Za-z0-9]+$/.test(btId) &&
    !/^woo_meta:[A-Za-z0-9_:-]+$/.test(btId)
  ) {
    throw new LedgerInvariantError(
      "Stripe fee must come from a balance_transaction (txn_...) or verified Woo meta (woo_meta:...).",
    );
  }
  assertCents(input.fee.feeCents, "feeCents");
  if (input.fee.feeCents === 0) return null;
  assertEntryHeader(input.txnDate, input.docNumber);
  const clearing = assertAccountId(
    input.accounts.stripeClearingAccountId,
    "Stripe Clearing",
  );
  const fees = assertAccountId(
    input.accounts.merchantFeesAccountId,
    "Merchant Processing Fees",
  );
  if (clearing === fees)
    throw new LedgerInvariantError(
      "Stripe Clearing and Merchant Fees must differ.",
    );
  const description = `Stripe processing fee ${input.orderRef}`;
  return finalizeEntry(
    {
      TxnDate: input.txnDate,
      DocNumber: input.docNumber.trim(),
      PrivateNote: `Stripe fee | ${input.orderRef} | ${input.fee.balanceTransactionId} | ${input.fee.feeCents}c`,
      Line: [
        jeLine(description, input.fee.feeCents, "Debit", fees),
        jeLine(description, input.fee.feeCents, "Credit", clearing),
      ],
    },
    input.fee.feeCents,
  );
}

/** Entry 3: DR Customer Deposits + DR Sales Tax Payable | CR Stripe Clearing gross refund. */
export function buildStripeFullRefundEntry(input: {
  txnDate: string;
  docNumber: string;
  orderRef: string;
  refundId: string;
  qboCustomerId: string;
  grossRefundCents: number;
  taxRefundCents: number;
  accounts: Pick<
    StripeLedgerAccounts,
    | "stripeClearingAccountId"
    | "customerDepositsAccountId"
    | "salesTaxPayableAccountId"
  >;
}): LedgerJournalEntry {
  assertEntryHeader(input.txnDate, input.docNumber);
  assertPositiveCents(input.grossRefundCents, "grossRefundCents");
  assertCents(input.taxRefundCents, "taxRefundCents");
  const depositsCents = input.grossRefundCents - input.taxRefundCents;
  assertPositiveCents(depositsCents, "Customer Deposits debit");
  const customerId = String(input.qboCustomerId ?? "").trim();
  if (!QBO_ID_PATTERN.test(customerId))
    throw new LedgerInvariantError("qboCustomerId must be numeric.");
  const clearing = assertAccountId(
    input.accounts.stripeClearingAccountId,
    "Stripe Clearing",
  );
  const deposits = assertAccountId(
    input.accounts.customerDepositsAccountId,
    "Customer Deposits",
  );
  const tax = assertAccountId(
    input.accounts.salesTaxPayableAccountId,
    "Sales Tax Payable",
  );
  if (new Set([clearing, deposits, tax]).size !== 3) {
    throw new LedgerInvariantError(
      "Stripe Clearing, Customer Deposits and Sales Tax Payable must differ.",
    );
  }
  const lines: JournalEntryLine[] = [
    jeLine(
      `Refund customer deposit ${input.orderRef}`,
      depositsCents,
      "Debit",
      deposits,
      customerId,
      deposits,
    ),
  ];
  if (input.taxRefundCents > 0) {
    // Sales Taxes Payable: Entity OMITTED — prevents QBO AST Error 6000.
    lines.push(
      jeLine(
        `Refund sales tax ${input.orderRef}`,
        input.taxRefundCents,
        "Debit",
        tax,
      ),
    );
  }
  lines.push(
    jeLine(
      `Stripe refund ${input.orderRef}`,
      input.grossRefundCents,
      "Credit",
      clearing,
    ),
  );
  return finalizeEntry(
    {
      TxnDate: input.txnDate,
      DocNumber: input.docNumber.trim(),
      PrivateNote:
        `Stripe refund | ${input.orderRef} | ${String(input.refundId).slice(0, 64)} | ` +
        `gross ${input.grossRefundCents}c | tax ${input.taxRefundCents}c | processing fee not reversed`,
      Line: lines,
    },
    input.grossRefundCents,
  );
}

/**
 * Books ONLY a non-zero `refund.balance_transaction.fee` (signed, as Stripe reports it).
 * `0` (the normal 24h cancellation) returns `null`: Entry 2 stays, the fee is sunk.
 * Negative = Stripe credited fee back (DR Clearing | CR Fees); positive = extra charge.
 */
export function buildStripeRefundFeeDeltaEntry(input: {
  txnDate: string;
  docNumber: string;
  orderRef: string;
  refundBalanceTransactionFeeCents: number;
  accounts: Pick<
    StripeLedgerAccounts,
    "stripeClearingAccountId" | "merchantFeesAccountId"
  >;
}): LedgerJournalEntry | null {
  const fee = input.refundBalanceTransactionFeeCents;
  if (typeof fee !== "number" || !Number.isSafeInteger(fee)) {
    throw new LedgerInvariantError(
      "refundBalanceTransactionFeeCents must be a safe integer.",
    );
  }
  if (fee === 0) return null;
  assertEntryHeader(input.txnDate, input.docNumber);
  const clearing = assertAccountId(
    input.accounts.stripeClearingAccountId,
    "Stripe Clearing",
  );
  const fees = assertAccountId(
    input.accounts.merchantFeesAccountId,
    "Merchant Processing Fees",
  );
  const magnitude = Math.abs(fee);
  const description = `Stripe refund fee delta ${input.orderRef}`;
  const lines =
    fee < 0
      ? [
          jeLine(description, magnitude, "Debit", clearing),
          jeLine(description, magnitude, "Credit", fees),
        ]
      : [
          jeLine(description, magnitude, "Debit", fees),
          jeLine(description, magnitude, "Credit", clearing),
        ];
  return finalizeEntry(
    {
      TxnDate: input.txnDate,
      DocNumber: input.docNumber.trim(),
      PrivateNote: `Stripe refund fee delta | ${input.orderRef} | ${fee}c`,
      Line: lines,
    },
    magnitude,
  );
}

/** Signed (debit - credit) cents on one account across entries. `null` entries are skipped. */
export function netAccountCents(
  entries: ReadonlyArray<
    { Line: readonly JournalEntryLine[] } | null | undefined
  >,
  accountId: string,
): number {
  let net = 0;
  for (const entry of entries) {
    if (!entry) continue;
    for (const line of entry.Line) {
      if (line.JournalEntryLineDetail.AccountRef.value !== accountId) continue;
      const cents = qboAmountToCents(line.Amount);
      net +=
        line.JournalEntryLineDetail.PostingType === "Debit" ? cents : -cents;
    }
  }
  return net;
}

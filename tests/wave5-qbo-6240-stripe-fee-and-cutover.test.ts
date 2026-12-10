/**
 * Wave 5 Look-Ahead 4.1 + 4.2:
 *  - QBO Error 6240 / 610 / 4000 customer resolution (sanitize, escape, Active IN, disambiguate).
 *  - Stripe two-step clearing (Entry 1 sale + Entry 2 authoritative fee) and the 24-hour
 *    cancellation sunk fee (full refund leaves -$435.30 in Stripe Clearing).
 *  - QBO token heartbeat every 45 minutes.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { QboApiError, QboAuthError } from "@/server/integrations/qbo/token-refresh";
import { resolveQboCustomer, type QboCustomerDeps } from "@/server/integrations/qbo/client";
import {
  LedgerInvariantError,
  buildQboCustomerIdentityHints,
  buildStripeFeeEntry,
  buildStripeFullRefundEntry,
  buildStripeRefundFeeDeltaEntry,
  buildStripeSaleEntry,
  classifyQboCustomerFault,
  decideQboDisplayNameMatch,
  escapeQboSqlLiteral,
  netAccountCents,
  qboDisambiguatedDisplayNames,
  sanitizeQboDisplayName,
  stripeLedgerDocNumbers,
  type QboCustomerRow,
  type StripeLedgerAccounts,
} from "@/server/ledger/customer-deposit";
import { computeWooTaxCentsBalance } from "@/server/woocommerce/taxjar-passthrough";
import {
  extractStripeFeeFromPaymentIntent,
  resolveWooStripePaymentIntentId,
  retrieveStripeFeeCents,
  type StripePaymentIntentsClient,
} from "@/server/woocommerce/stripe-fee";
import {
  WOO_LEDGER_POSTED_STEP,
  runWooLedgerLeg,
  runWooStripeFeeLeg,
  type WooLedgerQboDeps,
} from "@/server/woocommerce/ledger-leg";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

const qboFault = (code: string, detail: string) =>
  new QboApiError(
    `QBO Fetch Failed: 400 Bad Request - {"Fault":{"Error":[{"Message":"${detail}","code":"${code}"}],"type":"ValidationFault"}}`,
    400,
  );

type Harness = {
  deps: QboCustomerDeps;
  queries: string[];
  creates: Array<Record<string, unknown>>;
};

function harness(opts: {
  byEmail?: QboCustomerRow[] | Error;
  byName?: QboCustomerRow[] | Error;
  /** One entry per create attempt: an Error to throw, or the created Id. */
  createResults: Array<Error | string>;
}): Harness {
  const queries: string[] = [];
  const creates: Array<Record<string, unknown>> = [];
  let attempt = 0;
  return {
    queries,
    creates,
    deps: {
      async query(soql) {
        queries.push(soql);
        // Email lookup filters on PrimaryEmailAddr; DisplayName lookup must not be
        // confused with SELECT lists that also project PrimaryEmailAddr.
        const result = /PrimaryEmailAddr\s*=/.test(soql)
          ? opts.byEmail
          : opts.byName;
        if (result instanceof Error) throw result;
        return result ?? [];
      },
      async create(body) {
        creates.push(body);
        const next = opts.createResults[attempt++];
        if (next === undefined) throw new Error("unexpected create");
        if (next instanceof Error) throw next;
        return { Id: next, DisplayName: String(body.DisplayName) };
      },
    },
  };
}

const ACCOUNTS: StripeLedgerAccounts = {
  stripeClearingAccountId: "41",
  customerDepositsAccountId: "88",
  salesTaxPayableAccountId: "92",
  merchantFeesAccountId: "605",
};

// ---------------------------------------------------------------------------
// 4.1 — QBO Error 6240
// ---------------------------------------------------------------------------

describe("Look-Ahead 4.1: QBO DisplayName sanitize + SOQL escaping", () => {
  it("escapes O'Connor / D'Angelo and backslashes for QBO query literals", () => {
    expect(escapeQboSqlLiteral("Sean O'Connor")).toBe("Sean O\\'Connor");
    expect(escapeQboSqlLiteral("D'Angelo \\ Sons")).toBe("D\\'Angelo \\\\ Sons");
  });

  it("sanitizes ':' to '-', strips control chars, collapses whitespace, caps at 80", () => {
    expect(sanitizeQboDisplayName("  Acme:Patio\u0007  Design\r\n\tGroup ")).toBe("Acme-Patio Design Group");
    expect(sanitizeQboDisplayName("x".repeat(120))).toHaveLength(80);
    expect(sanitizeQboDisplayName(null)).toBe("");
  });

  it("queries Active IN (true, false) with the escaped O'Connor literal and selects identity fields", async () => {
    const h = harness({ byEmail: [], byName: [], createResults: ["700"] });
    const out = await resolveQboCustomer(
      { email: "Sean.OConnor@Example.com", displayName: "Sean O'Connor", sourceId: 30925 },
      h.deps,
    );
    expect(out).toMatchObject({ id: "700", displayName: "Sean O'Connor", matchedBy: "created", disambiguated: false });
    expect(h.queries).toHaveLength(2);
    for (const q of h.queries) {
      expect(q).toContain(
        "SELECT Id, Active, DisplayName, PrimaryPhone, PrimaryEmailAddr FROM Customer",
      );
      expect(q).not.toContain("BillAddr");
      expect(q).toContain("Active IN (true, false)");
    }
    expect(h.queries[0]).toContain("PrimaryEmailAddr = 'sean.oconnor@example.com'");
    expect(h.queries[1]).toContain("DisplayName = 'Sean O\\'Connor'");
  });

  it("classifies 6240 / 610 / 4000 faults and nothing else", () => {
    expect(classifyQboCustomerFault(qboFault("6240", "Duplicate Name Exists Error").message)).toBe("duplicate_name");
    expect(classifyQboCustomerFault(qboFault("610", "Object Not Found").message)).toBe("inactive_reference");
    expect(classifyQboCustomerFault(qboFault("4000", "Error parsing query").message)).toBe("query_parse");
    expect(classifyQboCustomerFault("QBO Fetch Failed: 503 Service Unavailable - maintenance")).toBeNull();
  });
});

describe("Look-Ahead 4.1: inactive customer + Vendor 6240 disambiguation", () => {
  it("never reuses an INACTIVE email match and disambiguates an inactive namesake with ZIP", async () => {
    const inactive: QboCustomerRow = { Id: "55", Active: false, DisplayName: "Jane Doe" };
    const h = harness({ byEmail: [inactive], byName: [inactive], createResults: ["701"] });
    const out = await resolveQboCustomer(
      {
        email: "jane@example.com",
        displayName: "Jane Doe",
        billingAddress: { line1: "1234 E Camelback Rd", postalCode: "85018" },
        sourceId: "30925",
      },
      h.deps,
    );
    expect(out).toMatchObject({ id: "701", matchedBy: "created", disambiguated: true });
    expect(h.creates.map((b) => b.DisplayName)).toEqual(["Jane Doe (85018)"]);
    expect(decideQboDisplayNameMatch([inactive], buildQboCustomerIdentityHints({}), "Jane Doe")).toEqual({
      action: "create",
      reason: "inactive",
    });
  });

  it("0 Customer rows + Vendor/Employee 6240: clean name, then ZIP, then Client # fallback", async () => {
    const h = harness({
      byEmail: [],
      byName: [],
      createResults: [
        qboFault("6240", "Duplicate Name Exists Error"),
        qboFault("6240", "Duplicate Name Exists Error"),
        "702",
      ],
    });
    const out = await resolveQboCustomer(
      { email: "architect@example.com", displayName: "Studio: Rivera", zip5: "85040", sourceId: 30925 },
      h.deps,
    );
    expect(h.creates.map((b) => b.DisplayName)).toEqual([
      "Studio- Rivera",
      "Studio- Rivera (85040)",
      "Studio- Rivera (Client #30925)",
    ]);
    expect(out).toMatchObject({ id: "702", disambiguated: true });
  });

  it("falls back to 'Web #<woo id>' without a ZIP and absorbs 610 + 4000 faults", async () => {
    const h = harness({
      byEmail: [],
      byName: qboFault("4000", "Error parsing query"),
      createResults: [qboFault("6240", "Duplicate Name Exists Error"), qboFault("610", "Object Not Found"), "703"],
    });
    const out = await resolveQboCustomer({ email: "pat@example.com", displayName: "Pat Lee", sourceId: 30926 }, h.deps);
    expect(h.creates.map((b) => b.DisplayName)).toEqual([
      "Pat Lee",
      "Pat Lee (Web #30926)",
      "Pat Lee (Client #30926)",
    ]);
    expect(out.id).toBe("703");
  });

  it("keeps disambiguated names within QBO's 100-char DisplayName limit", () => {
    const names = qboDisambiguatedDisplayNames({
      cleanName: "N".repeat(80),
      sourceId: "CLOVERORDERID123456789",
      fallbackKey: "ABC123",
    });
    expect(names.length).toBeGreaterThanOrEqual(2);
    for (const name of names) expect(name.length).toBeLessThanOrEqual(100);
  });

  it("surfaces non-6240 failures (auth / 5xx) so the ledger leg triages and retries", async () => {
    const h = harness({ byEmail: [], byName: [], createResults: [new QboAuthError("reconnect")] });
    await expect(resolveQboCustomer({ email: "x@example.com", displayName: "X" }, h.deps)).rejects.toThrow(
      QboAuthError,
    );
  });
});

describe("Look-Ahead 4.1: Path A spouse-email reuse via phone / ZIP + street", () => {
  const showroomClient: QboCustomerRow = {
    Id: "321",
    Active: true,
    DisplayName: "Maria Gonzalez",
    PrimaryPhone: { FreeFormNumber: "(602) 555-0123" },
    BillAddr: { Line1: "1234 E Camelback Rd", PostalCode: "85018" },
  };

  it("reuses the active Path A customer when the 10-digit phone matches", async () => {
    const h = harness({ byEmail: [], byName: [showroomClient], createResults: [] });
    const out = await resolveQboCustomer(
      { email: "carlos.gonzalez@example.com", displayName: "Maria Gonzalez", phone: "+1 602-555-0123" },
      h.deps,
    );
    expect(out).toMatchObject({ id: "321", matchedBy: "display_name", disambiguated: false });
    expect(h.creates).toHaveLength(0);
  });

  it("reuses on 5-digit ZIP + street number when the phone is absent", async () => {
    const h = harness({ byEmail: [], byName: [showroomClient], createResults: [] });
    const out = await resolveQboCustomer(
      {
        email: "carlos.gonzalez@example.com",
        displayName: "Maria Gonzalez",
        billingAddress: { line1: "1234 East Camelback Road", postalCode: "85018-4410" },
      },
      h.deps,
    );
    expect(out.id).toBe("321");
  });

  it("a namesake with a different phone and address is a distinct person -> disambiguated create", async () => {
    const h = harness({ byEmail: [], byName: [showroomClient], createResults: ["704"] });
    const out = await resolveQboCustomer(
      {
        email: "maria.g@example.com",
        displayName: "Maria Gonzalez",
        phone: "480-555-9999",
        billingAddress: { line1: "77 W Main St", postalCode: "85201" },
        sourceId: 30927,
      },
      h.deps,
    );
    expect(out).toMatchObject({ id: "704", disambiguated: true });
    expect(h.creates[0]).toMatchObject({
      DisplayName: "Maria Gonzalez (85201)",
      PrimaryPhone: { FreeFormNumber: "4805559999" },
      BillAddr: { Line1: "77 W Main St", PostalCode: "85201" },
    });
  });

  it("an active email match wins outright", async () => {
    const h = harness({ byEmail: [{ Id: "9", Active: true, DisplayName: "Maria G" }], createResults: [] });
    const out = await resolveQboCustomer({ email: "maria@example.com", displayName: "Maria Gonzalez" }, h.deps);
    expect(out).toMatchObject({ id: "9", matchedBy: "email" });
    expect(h.queries).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 4.2 — Stripe two-step clearing
// ---------------------------------------------------------------------------

describe("Look-Ahead 3.4 / 4.2: coupon + taxed CA freight balances within 2 cents", () => {
  // 10% coupon spread across lines; CA Reg 1628 taxes the freight at 7.75%.
  const caOrder = {
    id: 30930,
    total: "2799.58",
    discount_total: "249.80",
    shipping_total: "350.00",
    cart_tax: "174.24",
    shipping_tax: "27.13",
    total_tax: "201.37",
    line_items: [{ total: "1799.10" }, { total: "449.10" }],
    fee_lines: [],
  };

  it("absorbs a 1-cent Woo rounding residual into Customer Deposits and balances Entry 1", () => {
    const balance = computeWooTaxCentsBalance(caOrder);
    expect(balance).toMatchObject({ ok: true, deltaCents: 1, roundingAdjustmentCents: 1, taxSubDeltaCents: 0 });

    const entry = buildStripeSaleEntry({
      txnDate: "2026-12-10",
      docNumber: "WOO-30930",
      orderRef: "WOO-30930",
      qboCustomerId: "321",
      grossCents: balance.grossTotalCents,
      netExTaxCents: balance.lineNetCents + balance.feeNetCents + balance.shippingNetCents,
      totalTaxCents: balance.totalTaxCents,
      roundingAdjustmentCents: balance.roundingAdjustmentCents,
      taxBalanceOk: balance.ok,
      accounts: ACCOUNTS,
    });
    expect(entry.Line.map((l) => [l.JournalEntryLineDetail.PostingType, l.JournalEntryLineDetail.AccountRef.value, l.Amount])).toEqual([
      ["Debit", "41", 2799.58],
      ["Credit", "88", 2598.21],
      ["Credit", "92", 201.37],
    ]);
  });

  it("hard-blocks Entry 1 when the drift exceeds 2 cents", () => {
    const balance = computeWooTaxCentsBalance({ ...caOrder, total: "2799.60" });
    expect(balance.ok).toBe(false);
    expect(() =>
      buildStripeSaleEntry({
        txnDate: "2026-12-10",
        docNumber: "WOO-30930",
        orderRef: "WOO-30930",
        qboCustomerId: "321",
        grossCents: balance.grossTotalCents,
        netExTaxCents: balance.lineNetCents + balance.shippingNetCents,
        totalTaxCents: balance.totalTaxCents,
        taxBalanceOk: balance.ok,
        accounts: ACCOUNTS,
      }),
    ).toThrow(LedgerInvariantError);
  });
});

const SALE_15K = {
  txnDate: "2026-12-10",
  docNumber: "WOO-31000",
  orderRef: "WOO-31000",
  qboCustomerId: "321",
  grossCents: 1_500_000,
  netExTaxCents: 1_390_000,
  totalTaxCents: 110_000,
  taxBalanceOk: true,
  accounts: ACCOUNTS,
};

const piWithFee = (fee: number) => ({
  id: "pi_3QxYz",
  metadata: { _stripe_fee: "0.00" },
  latest_charge: {
    id: "ch_3QxYz",
    balance_transaction: { id: "txn_3QxYz", fee, currency: "usd", amount: 1_500_000 },
  },
});

describe("Look-Ahead 4.2: Entry 1 + Entry 2 Stripe fee clearing", () => {
  it("reads the fee ONLY from latest_charge.balance_transaction via an expanded retrieve", async () => {
    const retrieve = vi.fn(async () => piWithFee(43_530));
    const client: StripePaymentIntentsClient = { paymentIntents: { retrieve } };
    const fee = await retrieveStripeFeeCents("pi_3QxYz", client);
    expect(retrieve).toHaveBeenCalledWith("pi_3QxYz", { expand: ["latest_charge.balance_transaction"] });
    expect(fee).toEqual({ pending: false, paymentIntentId: "pi_3QxYz", balanceTransactionId: "txn_3QxYz", feeCents: 43_530 });
  });

  it("reports pending (never zero) when the balance transaction is not there yet", () => {
    expect(extractStripeFeeFromPaymentIntent({ latest_charge: null }, "pi_1")).toMatchObject({
      pending: true,
      reason: "charge_missing",
    });
    expect(
      extractStripeFeeFromPaymentIntent({ latest_charge: { id: "ch_1", balance_transaction: "txn_1" } }, "pi_1"),
    ).toMatchObject({ pending: true, reason: "balance_transaction_missing" });
  });

  it("refuses a fee that did not come from a balance transaction", () => {
    expect(() =>
      buildStripeFeeEntry({
        txnDate: "2026-12-10",
        docNumber: "WOO-31000-FEE",
        orderRef: "WOO-31000",
        fee: { balanceTransactionId: "formula", feeCents: 43_530 },
        accounts: ACCOUNTS,
      }),
    ).toThrow(LedgerInvariantError);
  });

  it("nets Stripe Clearing to gross - fee = the Stripe payout", () => {
    const entry1 = buildStripeSaleEntry(SALE_15K);
    const entry2 = buildStripeFeeEntry({
      txnDate: "2026-12-10",
      docNumber: stripeLedgerDocNumbers("WOO-31000").fee,
      orderRef: "WOO-31000",
      fee: { balanceTransactionId: "txn_3QxYz", feeCents: 43_530 },
      accounts: ACCOUNTS,
    });
    expect(entry2?.DocNumber).toBe("WOO-FEE-31000");
    expect(stripeLedgerDocNumbers("WOO-31000")).toEqual({
      sale: "WOO-DEP-31000",
      fee: "WOO-FEE-31000",
      refund: "WOO-RFD-31000",
    });
    expect(stripeLedgerDocNumbers("WOO-DEP-31000")).toEqual(stripeLedgerDocNumbers("WOO-31000"));
    expect(entry2?.Line.map((l) => [l.JournalEntryLineDetail.PostingType, l.JournalEntryLineDetail.AccountRef.value, l.Amount])).toEqual([
      ["Debit", "605", 435.3],
      ["Credit", "41", 435.3],
    ]);
    expect(netAccountCents([entry1, entry2], ACCOUNTS.stripeClearingAccountId)).toBe(1_456_470);
    expect(netAccountCents([entry1], ACCOUNTS.customerDepositsAccountId)).toBe(-1_390_000);
    expect(netAccountCents([entry1], ACCOUNTS.salesTaxPayableAccountId)).toBe(-110_000);
  });
});

describe("Look-Ahead 4.2: 24-hour cancellation sunk fee", () => {
  const entry1 = buildStripeSaleEntry(SALE_15K);
  const entry2 = buildStripeFeeEntry({
    txnDate: "2026-12-10",
    docNumber: "WOO-31000-FEE",
    orderRef: "WOO-31000",
    fee: { balanceTransactionId: "txn_3QxYz", feeCents: 43_530 },
    accounts: ACCOUNTS,
  });
  const refund = buildStripeFullRefundEntry({
    txnDate: "2026-12-10",
    docNumber: stripeLedgerDocNumbers("WOO-31000").refund,
    orderRef: "WOO-31000",
    refundId: "re_3QxYz",
    qboCustomerId: "321",
    grossRefundCents: 1_500_000,
    taxRefundCents: 110_000,
    accounts: ACCOUNTS,
  });

  it("a $15,000 full refund with refund fee 0 leaves -$435.30 in Stripe Clearing", () => {
    const feeDelta = buildStripeRefundFeeDeltaEntry({
      txnDate: "2026-12-10",
      docNumber: "WOO-31000-RF",
      orderRef: "WOO-31000",
      refundBalanceTransactionFeeCents: 0,
      accounts: ACCOUNTS,
    });
    expect(feeDelta).toBeNull();
    expect(refund.Line.map((l) => [l.JournalEntryLineDetail.PostingType, l.JournalEntryLineDetail.AccountRef.value, l.Amount])).toEqual([
      ["Debit", "88", 13_900],
      ["Debit", "92", 1_100],
      ["Credit", "41", 15_000],
    ]);
    const all = [entry1, entry2, refund, feeDelta];
    expect(netAccountCents(all, ACCOUNTS.stripeClearingAccountId)).toBe(-43_530);
    expect(netAccountCents(all, ACCOUNTS.merchantFeesAccountId)).toBe(43_530);
    expect(netAccountCents(all, ACCOUNTS.customerDepositsAccountId)).toBe(0);
    expect(netAccountCents(all, ACCOUNTS.salesTaxPayableAccountId)).toBe(0);
  });

  it("books only the exact delta when Stripe does return a fee", () => {
    const feeDelta = buildStripeRefundFeeDeltaEntry({
      txnDate: "2026-12-10",
      docNumber: "WOO-31000-RF",
      orderRef: "WOO-31000",
      refundBalanceTransactionFeeCents: -43_530,
      accounts: ACCOUNTS,
    });
    expect(netAccountCents([entry1, entry2, refund, feeDelta], ACCOUNTS.stripeClearingAccountId)).toBe(0);
  });
});

describe("Look-Ahead 4.2: ledger-leg wiring", () => {
  const stripeOrder = {
    id: 31000,
    total: "15000.00",
    shipping_total: "0.00",
    total_tax: "1100.00",
    currency: "USD",
    date_paid: "2026-12-10T17:00:00Z",
    date_created_gmt: "2026-12-10T16:59:00",
    payment_method: "stripe",
    transaction_id: "ch_3QxYz",
    meta_data: [
      { key: "_stripe_intent_id", value: "pi_3QxYz" },
      { key: "_stripe_fee", value: "0.00" },
    ],
    billing: {
      first_name: "Maria",
      last_name: "Gonzalez",
      email: "carlos.gonzalez@example.com",
      phone: "602-555-0123",
      address_1: "1234 E Camelback Rd",
      city: "Phoenix",
      state: "AZ",
      postcode: "85018-4410",
      country: "US",
    },
    line_items: [{ id: 1, sku: "DKT-TABLE", quantity: 1, total: "13900.00" }],
  };
  const env = {
    QBO_GATEWAY_CLEARING_ACCOUNT_ID: "41",
    QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID: "88",
    QBO_MERCHANT_FEES_ACCOUNT_ID: "605",
  };

  it("prefers _stripe_intent_id meta over a ch_ transaction id", () => {
    expect(resolveWooStripePaymentIntentId(stripeOrder)).toBe("pi_3QxYz");
  });

  it("posts Entry 2 idempotently under DocNumber WOO-FEE-31000 (adopting legacy WOO-31000-FEE) from balance_transaction.fee", async () => {
    const posted: Array<Record<string, unknown>> = [];
    const lookedUp: string[] = [];
    const out = await runWooStripeFeeLeg({
      order: stripeOrder,
      docNumber: "WOO-31000",
      paymentId: "ch_3QxYz",
      txnDate: "2026-12-10",
      env,
      qboDeps: {
        retrieveStripeFee: async (id) => extractStripeFeeFromPaymentIntent(piWithFee(43_530), id),
        findExistingByDocNumber: async (doc) => {
          lookedUp.push(doc);
          return null;
        },
        postJournalEntry: async (payload) => {
          posted.push(payload);
          return { journalEntryId: "je-fee-1", docNumber: String(payload.DocNumber) };
        },
      },
    });
    expect(out).toMatchObject({ status: "posted", feeCents: 43_530, docNumber: "WOO-FEE-31000", journalEntryId: "je-fee-1" });
    expect(posted).toHaveLength(1);
    expect(posted[0]!.DocNumber).toBe("WOO-FEE-31000");
    // Layer 2 preflight checks the new DocNumber first, then the pre-#13.1 one.
    expect(lookedUp).toEqual(["WOO-FEE-31000", "WOO-31000-FEE"]);

    // Replay against a QBO that only has the LEGACY fee entry: adopt it, never re-post.
    const replay = await runWooStripeFeeLeg({
      order: stripeOrder,
      docNumber: "WOO-31000",
      paymentId: "ch_3QxYz",
      txnDate: "2026-12-10",
      env,
      qboDeps: {
        retrieveStripeFee: async (id) => extractStripeFeeFromPaymentIntent(piWithFee(43_530), id),
        findExistingByDocNumber: async (doc) =>
          doc === "WOO-31000-FEE" ? { id: "je-fee-1", docNumber: "WOO-31000-FEE" } : null,
        postJournalEntry: async () => {
          throw new Error("must not re-post");
        },
      },
    });
    expect(replay).toMatchObject({ status: "posted", journalEntryId: "je-fee-1", docNumber: "WOO-31000-FEE" });
  });

  it("returns pending with a 2-minute retry hook and fails closed without the fee account", async () => {
    const base = {
      order: stripeOrder,
      docNumber: "WOO-31000",
      paymentId: "ch_3QxYz",
      txnDate: "2026-12-10",
    };
    const noPost = {
      findExistingByDocNumber: async () => null,
      postJournalEntry: async () => {
        throw new Error("must not post");
      },
    };
    await expect(
      runWooStripeFeeLeg({
        ...base,
        env,
        qboDeps: {
          ...noPost,
          retrieveStripeFee: async (id) =>
            extractStripeFeeFromPaymentIntent({ latest_charge: { balance_transaction: null } }, id),
        },
      }),
    ).resolves.toMatchObject({ status: "pending", retryAfter: "2m" });

    await expect(
      runWooStripeFeeLeg({
        ...base,
        env: { QBO_GATEWAY_CLEARING_ACCOUNT_ID: "41" },
        qboDeps: {
          ...noPost,
          retrieveStripeFee: async (id) => extractStripeFeeFromPaymentIntent(piWithFee(43_530), id),
        },
      }),
    ).resolves.toMatchObject({ status: "accounts_unconfigured", missing: ["QBO_MERCHANT_FEES_ACCOUNT_ID"] });
  });

  const admittedEnv = {
    ...env,
    WOO_LIVE_MIN_ORDER_ID: "30885",
    WOO_LIVE_CUTOVER_AT_ISO: "2026-12-10T00:00:00.000Z",
  };
  const legDeps = (
    findOrCreateCustomer: WooLedgerQboDeps["findOrCreateCustomer"],
    posted: Array<Record<string, unknown>> = [],
  ): WooLedgerQboDeps => ({
    resolveAccounts: async () => ({
      clearingAccountId: "41",
      clearingAccountName: "env",
      customerDepositsAccountId: "88",
      customerDepositsAccountName: "env",
    }),
    findOrCreateCustomer,
    findExistingByDocNumber: async () => null,
    postJournalEntry: async (payload) => {
      posted.push(payload);
      return { journalEntryId: "je-1", docNumber: String(payload.DocNumber) };
    },
    recordPostedReceipt: async () => undefined,
    recordTriageReceipt: async () => undefined,
    retrieveStripeFee: async (id) =>
      extractStripeFeeFromPaymentIntent({ latest_charge: { balance_transaction: null } }, id),
  });

  it("runWooLedgerLeg passes phone / billing address / ZIP / Woo order id to customer resolution", async () => {
    const findOrCreateCustomer = vi.fn<WooLedgerQboDeps["findOrCreateCustomer"]>(async () => ({
      id: "321",
      displayName: "Maria Gonzalez",
    }));
    const posted: Array<Record<string, unknown>> = [];
    const result = await runWooLedgerLeg({
      order: stripeOrder,
      orderNo: "WOO-31000",
      mode: "live",
      qboMode: "live",
      env: admittedEnv,
      store: { setStatus: async () => undefined },
      qboDeps: legDeps(findOrCreateCustomer, posted),
    });
    expect(result.marker).toBe(WOO_LEDGER_POSTED_STEP);
    expect(result.qboDocNumber).toBe("WOO-DEP-31000");
    expect(posted).toHaveLength(1);
    expect(posted[0]!.DocNumber).toBe("WOO-DEP-31000");
    expect(String(posted[0]!.PrivateNote)).toContain(
      "[CC-LINEAGE|wooOrderId=31000|paymentId=ch_3QxYz|source=woocommerce|coupons=|attr=]",
    );
    // Default saga path never awaits Stripe: Entry 2 fans out to woo/order.settle-stripe-fee.
    expect(result.stripeFee).toMatchObject({
      status: "fanout_required",
      event: "woo/order.settle-stripe-fee",
      paymentIntentId: "pi_3QxYz",
      lookup: { kind: "payment_intent", id: "pi_3QxYz", source: "_stripe_intent_id" },
      docNumber: "WOO-DEP-31000",
      paymentId: "ch_3QxYz",
      txnDate: "2026-12-10",
    });

    const inline = await runWooLedgerLeg({
      order: stripeOrder,
      orderNo: "WOO-31000",
      mode: "live",
      qboMode: "live",
      env: admittedEnv,
      inlineStripeFee: true,
      store: { setStatus: async () => undefined },
      qboDeps: legDeps(findOrCreateCustomer),
    });
    expect(inline.stripeFee).toMatchObject({ status: "pending", paymentIntentId: "pi_3QxYz", retryAfter: "2m" });
    expect(findOrCreateCustomer).toHaveBeenCalledWith(
      expect.objectContaining({
        email: "carlos.gonzalez@example.com",
        displayName: "Maria Gonzalez",
        phone: "602-555-0123",
        billingAddress: expect.objectContaining({ line1: "1234 E Camelback Rd", postalCode: "85018-4410" }),
        zip5: "85018",
        sourceId: "31000",
      }),
    );
  });
});

describe("Look-Ahead 4.2: QBO token heartbeat", () => {
  it("qbo-token-keepalive runs every 45 minutes, concurrency 1, via proactivelyRefreshQboToken", () => {
    const fns = read("src/inngest/functions.ts");
    const block = fns.slice(fns.indexOf('id: "qbo-token-keepalive"'), fns.indexOf('id: "qbo-token-keepalive"') + 400);
    expect(block).toContain('cron: "*/45 * * * *"');
    expect(block).toContain("concurrency: { limit: 1 }");
    expect(block).toContain("runQboTokenKeepalive()");
    expect(fns).not.toMatch(/qbo-token-keepalive[\s\S]{0,200}0 \*\/6 \* \* \*/);
    const runner = fns.slice(fns.indexOf("export async function runQboTokenKeepalive"));
    expect(runner.slice(0, 800)).toContain("proactivelyRefreshQboToken");
  });
});

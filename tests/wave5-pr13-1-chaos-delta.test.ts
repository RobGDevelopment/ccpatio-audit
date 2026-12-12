/**
 * PR #13.1 chaos-delta: DocNumber scheme, ORDER_PIPELINE_MODE single master + kill switch,
 * Stripe ch_/py_/pi_ polymorphism, 3-layer idempotent poster (6140 adopt), Clover clearing /
 * tip / tax, CC-LINEAGE, price-floor hold, Woo ledger leg (wire, $0 promo, kill switch,
 * admission) and the async `woo/order.settle-stripe-fee` settlement loop.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/inngest/client", () => ({
  inngest: { createFunction: (_opts: unknown, handler: unknown) => ({ handler }), send: vi.fn() },
}));

import {
  assertDocNumber,
  cloverPaymentDocNumber,
  cloverRefundDocNumber,
  wooDepositDocNumber,
  wooDepositDocNumberCandidates,
  wooFeeDocNumber,
  wooFeeDocNumberCandidates,
  wooRefundDocNumber,
} from "@/server/ledger/ledger-doc-numbers";
import {
  buildEnvGuardrailsBadgeSnapshot,
  canPostToQbo,
  getLedgerMode,
  isOrderPipelineLive,
  isQboLedgerKillSwitch,
} from "@/server/pipeline/ledger-mode";
import {
  StripeFeeLookupError,
  createStripeRestClient,
  extractStripeFeeFromCharge,
  extractStripeFeeFromPaymentIntent,
  isWooStripeOrder,
  isWooWireLikePaymentMethod,
  resolveStripeFeeLookupFromOrder,
  resolveStripeReadKey,
  retrieveStripeFeeForLookup,
  type StripeRestClient,
} from "@/server/woocommerce/stripe-fee";
import {
  decodeQboJournalSagaRef,
  encodeQboJournalSagaRef,
  noQboPostLock,
  postIdempotentQboJournalOrDeposit,
  type QboPostClaimLock,
} from "@/server/ledger/post-idempotent-qbo";
import {
  buildQboJournalEntryDocNumbersQuery,
  pickQboJournalEntryByCandidates,
} from "@/server/integrations/qbo/client";
import { classifyQboCustomerFault, classifyQboDocNumberFault, netAccountCents, stripeLedgerAccountsFromEnv } from "@/server/ledger/customer-deposit";
import {
  buildCloverDepositJournalEntry,
  buildCloverReversalJournalEntry,
  readCloverDepositTaxMode,
  resolveCloverLedgerAccounts,
  splitCloverAmounts,
  type CloverLedgerAccounts,
} from "@/server/ledger/clover-clearing";
import { appendCcLineagePrivateNote, formatCcLineage } from "@/server/ledger/cc-lineage";
import { evaluatePriceFloor, isPriceFloorExemptSku, moneyToCents } from "@/server/woocommerce/price-floor-hold";
import {
  NOOP_ZERO_DOLLAR_PROMO,
  QBO_LEDGER_KILL_SWITCH_PARKED,
  WOO_LEDGER_KILL_SWITCH_PARKED_STEP,
  WOO_LEDGER_NOOP_ZERO_DOLLAR_PROMO_STEP,
  WOO_LEDGER_POSTED_STEP,
  WOO_LEDGER_STAGED_STEP,
  WOO_LEDGER_TRIAGED_STEP,
  runWooLedgerLeg,
  type WooLedgerQboDeps,
} from "@/server/woocommerce/ledger-leg";
import {
  STRIPE_FEE_MAX_ATTEMPTS,
  classifyStripeFeeOutcome,
  runWooStripeFeeSettlement,
  type WooStripeFeeDeps,
} from "@/inngest/woo-stripe-fee";
import { ccQuoteReference, HOLD_CUSTOMER_MESSAGES, withCcQuoteReference, type ZoneHoldDecision } from "@/server/shipping/zone-router";
import {
  CONCIERGE_HOLD_AUDIT_ACTION,
  buildWooCheckoutQuote,
  writeConciergeHoldAuditEntry,
  type CatalogDimRow,
  type ConciergeHoldAuditEntry,
  type QuoteCatalogDeps,
} from "@/server/shipping/woo-checkout-quote";
import {
  ASSISTED_BY_REP_TAG_PREFIX,
  OMNICHANNEL_SHOWROOM_ASSISTED_TAG,
  buildEcomAttributionNote,
  extractWooOrderAttribution,
  planOmnichannelShowroomAssist,
  wooOrderAtMs,
  type ShowroomOpportunitySnapshot,
} from "@/server/woocommerce/omnichannel-attribution";
import { upsertWooPaidOrderToGhl, type GhlHttp } from "@/server/ghl/ecom-order-upsert";
import type { WooOrderWebhook } from "@/server/woocommerce/ingress.schema";
import { DRIFT_SEVERITY, evaluateCommerceReadiness } from "@/server/woocommerce/storefront-drift-policy";
import {
  CCPATIO_HUB_SHIPPING_PHP,
  CCPATIO_HUB_SHIPPING_README,
  HUB_SHIPPING_PLUGIN_BUILD,
  HUB_SHIPPING_PLUGIN_VERSION,
  buildCcpatioHubShippingPhp,
  hubShippingPhpHasV186ZeroTrust,
  hubShippingPhpHasV187PriceFloorEditGuard,
} from "@/server/shipping/woo-shipping-plugin-zip";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

// ---------------------------------------------------------------------------
// A. DocNumbers
// ---------------------------------------------------------------------------

describe("A. DocNumber scheme (<= 21 chars)", () => {
  it("builds WOO-DEP / WOO-FEE / WOO-RFD and dual candidates (new first, legacy second)", () => {
    expect(wooDepositDocNumber(31000)).toBe("WOO-DEP-31000");
    expect(wooFeeDocNumber("31000")).toBe("WOO-FEE-31000");
    expect(wooRefundDocNumber(4455)).toBe("WOO-RFD-4455");
    expect(wooDepositDocNumberCandidates(31000)).toEqual(["WOO-DEP-31000", "WOO-31000"]);
    expect(wooFeeDocNumberCandidates(31000)).toEqual(["WOO-FEE-31000", "WOO-31000-FEE"]);
  });

  it("truncates Clover ids to 13 so CLV-PMT- / CLV-RFD- always fit, stripping P:/R:", () => {
    expect(cloverPaymentDocNumber("P:ABCDEFGHJKMNP")).toBe("CLV-PMT-ABCDEFGHJKMNP");
    expect(cloverPaymentDocNumber("ABCDEFGHJKMNPQRSTU")).toBe("CLV-PMT-ABCDEFGHJKMNP");
    expect(cloverRefundDocNumber("R:RF1234567890XYZ")).toHaveLength(21);
  });

  it("refuses empty, over-long or non-numeric Woo ids instead of colliding", () => {
    expect(() => assertDocNumber("")).toThrow();
    expect(() => assertDocNumber("X".repeat(22))).toThrow();
    expect(() => wooDepositDocNumber("12345678901234")).toThrow(/QBO max 21/);
    expect(() => wooDepositDocNumber("abc")).toThrow();
  });
});

// ---------------------------------------------------------------------------
// B. Mode unify
// ---------------------------------------------------------------------------

describe("B. ORDER_PIPELINE_MODE single master + QBO_LEDGER_KILL_SWITCH", () => {
  it("live master: every lane live and canPostToQbo true; legacy lane flags are irrelevant", () => {
    const env = { ORDER_PIPELINE_MODE: " LIVE ", WOO_LEDGER_MODE: "log", QBO_LEDGER_MODE: "log" };
    expect(isOrderPipelineLive(env)).toBe(true);
    for (const lane of ["woo", "qbo", "clover"] as const) {
      expect(getLedgerMode(lane, env)).toBe("live");
      expect(canPostToQbo(lane, env)).toBe(true);
    }
  });

  it("kill switch: qbo lane reads log and nothing can post", () => {
    const env = { ORDER_PIPELINE_MODE: "live", QBO_LEDGER_KILL_SWITCH: "TRUE" };
    expect(isQboLedgerKillSwitch(env)).toBe(true);
    expect(getLedgerMode("qbo", env)).toBe("log");
    expect(getLedgerMode("woo", env)).toBe("live");
    expect(canPostToQbo("woo", env)).toBe(false);
    expect(canPostToQbo("clover", env)).toBe(false);
  });

  it("master not live: legacy lane flags are still reported but never open a QBO POST", () => {
    const env = { WOO_LEDGER_MODE: "live", QBO_LEDGER_MODE: "live", CLOVER_LEDGER_MODE: "live" };
    expect(getLedgerMode("woo", env)).toBe("live");
    expect(canPostToQbo("woo", env)).toBe(false);
    expect(canPostToQbo("clover", { ...env, ORDER_PIPELINE_MODE: "approve" })).toBe(false);
  });

  it("badge snapshot carries orderPipelineMode + killSwitch", () => {
    expect(buildEnvGuardrailsBadgeSnapshot({ ORDER_PIPELINE_MODE: "approve" })).toMatchObject({
      orderPipelineMode: "approve",
      qboLedgerKillSwitch: false,
    });
    expect(buildEnvGuardrailsBadgeSnapshot({ ORDER_PIPELINE_MODE: "live", QBO_LEDGER_KILL_SWITCH: "true" })).toMatchObject({
      orderPipelineMode: "live",
      qboLedgerKillSwitch: true,
      qboLedgerMode: "log",
    });
  });
});

// ---------------------------------------------------------------------------
// D. Stripe polymorphism
// ---------------------------------------------------------------------------

const btx = (fee: number, currency = "usd") => ({ id: "txn_9", fee, currency });

describe("D. Stripe fee ch_ / py_ / pi_ polymorphism", () => {
  it("resolves _stripe_intent_id, then _stripe_charge_id, then transaction_id", () => {
    expect(resolveStripeFeeLookupFromOrder({ meta_data: [{ key: "_stripe_intent_id", value: "pi_1" }], transaction_id: "ch_9" })).toEqual({
      kind: "payment_intent",
      id: "pi_1",
      source: "_stripe_intent_id",
    });
    expect(resolveStripeFeeLookupFromOrder({ meta_data: [{ key: "_stripe_charge_id", value: "py_2" }] })).toEqual({
      kind: "charge",
      id: "py_2",
      source: "_stripe_charge_id",
    });
    expect(resolveStripeFeeLookupFromOrder({ transaction_id: "ch_3" })).toMatchObject({ kind: "charge", id: "ch_3" });
    expect(resolveStripeFeeLookupFromOrder({ transaction_id: "pi_4" })).toMatchObject({ kind: "payment_intent", id: "pi_4" });
    expect(resolveStripeFeeLookupFromOrder({ transaction_id: "12345" })).toBeNull();
  });

  it("wire-like methods are never Stripe", () => {
    for (const m of ["bacs", "cheque", "COD"]) expect(isWooWireLikePaymentMethod(m)).toBe(true);
    expect(isWooStripeOrder({ payment_method: "bacs", transaction_id: "ch_1" })).toBe(false);
    expect(isWooStripeOrder({ payment_method: "stripe_cc" })).toBe(true);
  });

  it("charges.retrieve expands balance_transaction; pi_ expands latest_charge.balance_transaction", async () => {
    const client: StripeRestClient = {
      charges: { retrieve: vi.fn(async () => ({ id: "ch_3", payment_intent: "pi_3", balance_transaction: btx(812) })) },
      paymentIntents: { retrieve: vi.fn(async () => ({ latest_charge: { balance_transaction: btx(45) } })) },
    };
    await expect(retrieveStripeFeeForLookup({ kind: "charge", id: "ch_3", source: "transaction_id" }, client)).resolves.toEqual({
      pending: false,
      paymentIntentId: "pi_3",
      chargeId: "ch_3",
      balanceTransactionId: "txn_9",
      feeCents: 812,
    });
    expect(client.charges.retrieve).toHaveBeenCalledWith("ch_3", { expand: ["balance_transaction"] });
    await retrieveStripeFeeForLookup({ kind: "payment_intent", id: "pi_7", source: "_stripe_intent_id" }, client);
    expect(client.paymentIntents.retrieve).toHaveBeenCalledWith("pi_7", { expand: ["latest_charge.balance_transaction"] });
  });

  it("asserts usd and reports a missing balance transaction as pending, never zero", () => {
    expect(() => extractStripeFeeFromCharge({ balance_transaction: btx(10, "cad") }, "ch_1")).toThrow(/expected usd/);
    expect(() => extractStripeFeeFromPaymentIntent({ latest_charge: { balance_transaction: { id: "txn_1", fee: 5 } } }, "pi_1")).toThrow(
      /expected usd/,
    );
    expect(extractStripeFeeFromCharge({ id: "py_1", balance_transaction: "txn_1" }, "py_1")).toMatchObject({
      pending: true,
      reason: "balance_transaction_missing",
    });
  });

  it("prefers STRIPE_RESTRICTED_READ_KEY and hard-rejects test keys while ORDER_PIPELINE_MODE=live", async () => {
    expect(resolveStripeReadKey({ STRIPE_RESTRICTED_READ_KEY: "rk_live_a", STRIPE_SECRET_KEY: "sk_live_b" })).toBe("rk_live_a");
    expect(resolveStripeReadKey({ STRIPE_SECRET_KEY: "sk_live_b" })).toBe("sk_live_b");
    expect(resolveStripeReadKey({ STRIPE_SECRET_KEY: "sk_test_b" })).toBe("sk_test_b");
    for (const key of ["sk_test_x", "rk_test_y"]) {
      expect(() => resolveStripeReadKey({ ORDER_PIPELINE_MODE: "live", STRIPE_RESTRICTED_READ_KEY: key })).toThrow(
        expect.objectContaining({ code: "test_key_in_live" }),
      );
    }
    expect(() => resolveStripeReadKey({})).toThrow(expect.objectContaining({ code: "key_missing" }));

    const fetchImpl = vi.fn(async () => new Response("nope", { status: 401 }));
    const client = createStripeRestClient({ STRIPE_RESTRICTED_READ_KEY: "rk_live_a" }, fetchImpl as unknown as typeof fetch);
    await expect(client.charges.retrieve("ch_1", { expand: ["balance_transaction"] })).rejects.toMatchObject({
      name: "StripeFeeLookupError",
      code: "unauthorized",
      status: 401,
    });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.stripe.com/v1/charges/ch_1?expand%5B%5D=balance_transaction");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer rk_live_a");
    expect(new StripeFeeLookupError("x").code).toBe("invalid_response");
  });
});

// ---------------------------------------------------------------------------
// E. 3-layer idempotent poster
// ---------------------------------------------------------------------------

const fault6140 = new Error(
  'QBO Fetch Failed: 400 - {"Fault":{"Error":[{"Message":"Duplicate Document Number Error","code":"6140"}]}}',
);

describe("E. postIdempotentQboJournalOrDeposit", () => {
  const body = { TxnDate: "2026-12-10", Line: [] };

  it("classifies 6140 separately from customer-name faults", () => {
    expect(classifyQboDocNumberFault(fault6140.message)).toBe("duplicate_doc_number");
    expect(classifyQboCustomerFault(fault6140.message)).toBeNull();
    expect(classifyQboDocNumberFault("6240 Duplicate Name Exists")).toBeNull();
  });

  it("Layer 2: adopts a legacy DocNumber found by the IN query, never posts", async () => {
    const postJournal = vi.fn();
    const out = await postIdempotentQboJournalOrDeposit({
      docNumbers: ["WOO-DEP-31000", "WOO-31000"],
      requestId: "rid",
      body,
      lane: "woo",
      findByDocNumber: async (docs) => {
        expect(docs).toEqual(["WOO-DEP-31000", "WOO-31000"]);
        return { id: "77", docNumber: "WOO-31000" };
      },
      postJournal,
      claimLock: noQboPostLock,
    });
    expect(out).toEqual({ journalEntryId: "77", docNumber: "WOO-31000", outcome: "adopted_existing" });
    expect(postJournal).not.toHaveBeenCalled();
  });

  it("Layer 3: a 6140 on POST re-queries and adopts the existing Id; other faults rethrow", async () => {
    let calls = 0;
    const find = async () => (calls++ === 0 ? null : { id: "88", docNumber: "WOO-DEP-31000" });
    const out = await postIdempotentQboJournalOrDeposit({
      docNumbers: ["WOO-DEP-31000"],
      requestId: "rid",
      body,
      lane: "woo",
      findByDocNumber: find,
      postJournal: async () => {
        throw fault6140;
      },
      claimLock: noQboPostLock,
    });
    expect(out).toMatchObject({ journalEntryId: "88", outcome: "adopted_after_6140" });

    await expect(
      postIdempotentQboJournalOrDeposit({
        docNumbers: ["WOO-DEP-31000"],
        requestId: "rid",
        body,
        lane: "woo",
        findByDocNumber: async () => null,
        postJournal: async () => {
          throw new Error("QBO 503");
        },
        claimLock: noQboPostLock,
      }),
    ).rejects.toThrow("QBO 503");
  });

  it("Layer 1: the lock key is the primary DocNumber and a COMPLETED saga claim short-circuits", async () => {
    const keys: string[] = [];
    const recorded: string[] = [];
    const lock: QboPostClaimLock = async (key, fn) => {
      keys.push(key);
      return fn({
        readCompletedJournalId: async (_t, _k, docs) => decodeQboJournalSagaRef(encodeQboJournalSagaRef("99", "WOO-31000"), docs),
        recordJournalId: async (_t, _k, id, doc) => {
          recorded.push(encodeQboJournalSagaRef(id, doc));
        },
      });
    };
    const find = vi.fn();
    const out = await postIdempotentQboJournalOrDeposit({
      docNumbers: ["WOO-DEP-31000", "WOO-31000"],
      requestId: "rid",
      body,
      lane: "woo",
      sagaType: "woo_order_deposit",
      correlationKey: "woo:31000",
      findByDocNumber: find,
      postJournal: vi.fn(),
      claimLock: lock,
    });
    expect(keys).toEqual(["qbo-doc:WOO-DEP-31000"]);
    expect(out).toMatchObject({ journalEntryId: "99", outcome: "adopted_saga_claim" });
    expect(find).not.toHaveBeenCalled();
    expect(decodeQboJournalSagaRef("qbo_je:99:WOO-FEE-31000", ["WOO-DEP-31000"])).toBeNull();
    expect(recorded).toEqual([]);
  });

  it("refuses a body DocNumber that differs from the primary candidate", async () => {
    await expect(
      postIdempotentQboJournalOrDeposit({
        docNumbers: ["WOO-DEP-1"],
        requestId: "rid",
        body: { DocNumber: "WOO-1" },
        lane: "woo",
        findByDocNumber: async () => null,
        postJournal: vi.fn(),
        claimLock: noQboPostLock,
      }),
    ).rejects.toThrow(/does not match/);
  });

  it("the default POST path is gated by canPostToQbo(lane)", async () => {
    await expect(
      postIdempotentQboJournalOrDeposit({
        docNumbers: ["CLV-PMT-ABC"],
        requestId: "rid",
        body,
        lane: "clover",
        findByDocNumber: async () => null,
        claimLock: noQboPostLock,
        env: { ORDER_PIPELINE_MODE: "live", QBO_LEDGER_KILL_SWITCH: "true" },
      }),
    ).rejects.toThrow(/not live/);
  });

  it("SOQL: one IN query, candidates escaped, earliest candidate wins", () => {
    expect(buildQboJournalEntryDocNumbersQuery(["WOO-DEP-1", "WOO-1", "O'X"])).toBe(
      "SELECT Id, DocNumber FROM JournalEntry WHERE DocNumber IN ('WOO-DEP-1', 'WOO-1', 'O\\'X') MAXRESULTS 15",
    );
    expect(
      pickQboJournalEntryByCandidates(
        [
          { Id: "5", DocNumber: "WOO-1" },
          { Id: "6", DocNumber: "WOO-DEP-1" },
        ],
        ["WOO-DEP-1", "WOO-1"],
      ),
    ).toEqual({ id: "6", docNumber: "WOO-DEP-1" });
  });
});

// ---------------------------------------------------------------------------
// F. Clearing / tip / tax / lineage
// ---------------------------------------------------------------------------

describe("F. Stripe vs Clover clearing, tip + tax", () => {
  it("Stripe clearing prefers QBO_STRIPE_CLEARING_ACCOUNT_ID, falls back to the gateway account", () => {
    expect(stripeLedgerAccountsFromEnv({ QBO_STRIPE_CLEARING_ACCOUNT_ID: "43", QBO_GATEWAY_CLEARING_ACCOUNT_ID: "41" }).accounts.stripeClearingAccountId).toBe("43");
    expect(stripeLedgerAccountsFromEnv({ QBO_GATEWAY_CLEARING_ACCOUNT_ID: "41" }).accounts.stripeClearingAccountId).toBe("41");
    expect(stripeLedgerAccountsFromEnv({}).missing).toContain("QBO_STRIPE_CLEARING_ACCOUNT_ID");
  });

  it("live Clover requires its own clearing, distinct from Stripe's", () => {
    const base = { QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID: "88", QBO_GATEWAY_CLEARING_ACCOUNT_ID: "41" };
    expect(resolveCloverLedgerAccounts(base, { live: true })).toMatchObject({ ok: false, missing: ["QBO_CLOVER_CLEARING_ACCOUNT_ID"] });
    expect(resolveCloverLedgerAccounts({ ...base, QBO_CLOVER_CLEARING_ACCOUNT_ID: "41" }, { live: true })).toMatchObject({
      ok: false,
      detail: expect.stringContaining("must differ from the Stripe clearing"),
    });
    expect(resolveCloverLedgerAccounts({ ...base, QBO_CLOVER_CLEARING_ACCOUNT_ID: "44" }, { live: true })).toMatchObject({
      ok: true,
      accounts: { clearingAccountId: "44" },
      taxMode: "defer_to_invoice",
    });
    // Log mode previews on the gateway clearing (never posted).
    expect(resolveCloverLedgerAccounts(base, { live: false })).toMatchObject({ ok: true, clearingSource: "QBO_GATEWAY_CLEARING_ACCOUNT_ID" });
    expect(readCloverDepositTaxMode({ CLOVER_DEPOSIT_TAX_MODE: "split_on_receipt" })).toBe("split_on_receipt");
    expect(readCloverDepositTaxMode({ CLOVER_DEPOSIT_TAX_MODE: "bogus" })).toBe("defer_to_invoice");
  });

  const accounts: CloverLedgerAccounts = {
    clearingAccountId: "44",
    customerDepositsAccountId: "88",
    salesTaxPayableAccountId: "92",
    tipsPayableAccountId: "95",
  };

  it("defer_to_invoice: 100% of amount to deposits, tip to Tips Payable, tax only in the memo", () => {
    const split = splitCloverAmounts({ amountCents: 108_250, tipCents: 2_000, taxCents: 8_250, taxMode: "defer_to_invoice", accounts });
    if (!split.ok) throw new Error(split.detail);
    const je = buildCloverDepositJournalEntry({
      txnDate: "2026-12-10",
      docNumber: "CLV-PMT-ABC",
      privateNote: "Customer deposit",
      description: "Customer deposit GHL-1",
      qboCustomerId: "321",
      split,
      taxMode: "defer_to_invoice",
      accounts,
    });
    expect(je.Line.map((l) => [l.JournalEntryLineDetail.PostingType, l.JournalEntryLineDetail.AccountRef.value, l.Amount])).toEqual([
      ["Debit", "44", 1102.5],
      ["Credit", "88", 1082.5],
      ["Credit", "95", 20],
    ]);
    expect(je.PrivateNote).toContain("taxAmount 8250c deferred to invoice");
  });

  it("split_on_receipt books tax to Sales Tax Payable; a reversal nets every account to zero", () => {
    const split = splitCloverAmounts({ amountCents: 108_250, tipCents: 2_000, taxCents: 8_250, taxMode: "split_on_receipt", accounts });
    if (!split.ok) throw new Error(split.detail);
    const input = {
      txnDate: "2026-12-10",
      docNumber: "CLV-PMT-ABC",
      privateNote: "n",
      description: "d",
      qboCustomerId: "321",
      split,
      taxMode: "split_on_receipt" as const,
      accounts,
    };
    const sale = buildCloverDepositJournalEntry(input);
    const reversal = buildCloverReversalJournalEntry({ ...input, docNumber: "CLV-RFD-ABC" });
    expect(netAccountCents([sale], "92")).toBe(-8_250);
    expect(netAccountCents([sale], "88")).toBe(-100_000);
    for (const id of ["44", "88", "92", "95"]) expect(netAccountCents([sale, reversal], id)).toBe(0);
  });

  it("tip > 0 without QBO_TIPS_PAYABLE_ACCOUNT_ID fails closed", () => {
    expect(
      splitCloverAmounts({ amountCents: 1000, tipCents: 100, taxMode: "defer_to_invoice", accounts: { ...accounts, tipsPayableAccountId: null } }),
    ).toMatchObject({ ok: false, reason: "accounts_unconfigured", detail: expect.stringContaining("QBO_TIPS_PAYABLE_ACCOUNT_ID") });
  });

  it("CC-LINEAGE stamp is delimiter-safe and replaces, never stacks", () => {
    expect(formatCcLineage({ wooOrderId: 31000, paymentId: "pi_1", source: "woocommerce", coupons: ["SPRING|10", "VIP"], attr: "utm:google" })).toBe(
      "[CC-LINEAGE|wooOrderId=31000|paymentId=pi_1|source=woocommerce|coupons=SPRING 10,VIP|attr=utm:google]",
    );
    const once = appendCcLineagePrivateNote("Woo order", { source: "woocommerce", wooOrderId: 1 });
    const twice = appendCcLineagePrivateNote(once, { source: "woocommerce", wooOrderId: 1 });
    expect(twice).toBe(once);
    expect(appendCcLineagePrivateNote("x".repeat(5000), { source: "clover" }).length).toBeLessThanOrEqual(3900);
  });
});

// ---------------------------------------------------------------------------
// H. Price floor
// ---------------------------------------------------------------------------

describe("H. price-floor Step-1 hold", () => {
  const refs = new Map([["DKT-TABLE", { regularMsrpCents: 200_000, approvedSalePriceCents: 160_000 }]]);

  it("holds < $25 pre-coupon unit and < 45% of min(MSRP, sale); coupons (total) never trip it", () => {
    expect(evaluatePriceFloor({ lines: [{ sku: "DKT-TABLE", quantity: 2, subtotal: "3200.00", total: "100.00" }], references: refs })).toEqual({
      hold: false,
      checkedLines: 1,
    });
    const low = evaluatePriceFloor({ lines: [{ sku: "DKT-TABLE", quantity: 1, subtotal: "719.99" }], references: refs });
    expect(low).toMatchObject({ hold: true, code: "PRICE_FLOOR_ANOMALY_HOLD", violations: [{ rule: "percent_of_reference", floorCents: 72_000 }] });
    const cheap = evaluatePriceFloor({ lines: [{ sku: "NEW-SKU", quantity: 1, subtotal: "24.99" }], references: refs });
    expect(cheap).toMatchObject({ hold: true, violations: [{ rule: "absolute_min", preCouponUnitCents: 2499 }] });
  });

  it("exempts ADD-* accessories and the canary whitelist", () => {
    expect(isPriceFloorExemptSku("ADD-PRO-COV")).toBe(true);
    expect(isPriceFloorExemptSku("CANARY-TEST-DO-NOT-BUILD")).toBe(true);
    expect(isPriceFloorExemptSku("FIN-TST-CANARY-01")).toBe(true);
    expect(evaluatePriceFloor({ lines: [{ sku: "ADD-PRO-COV", quantity: 1, subtotal: "5.00" }], references: refs })).toEqual({
      hold: false,
      checkedLines: 0,
    });
    expect(moneyToCents("1,299.5")).toBe(129_950);
  });

  it("a Clover P: UPDATE that is not VOIDED never reverses anything", async () => {
    const { runCloverPaymentVoidSync } = await import("@/inngest/clover-sync");
    const fetchRefund = vi.fn();
    const out = await runCloverPaymentVoidSync({
      event: { data: { merchantId: "M1", paymentId: "P:PAY1" } },
      step: { run: async <T,>(_id: string, fn: () => Promise<T>) => fn() },
      deps: {
        fetchRefund,
        fetchPayment: async () => ({ paymentId: "PAY1", payment: { id: "PAY1", amount: 5000, result: "SUCCESS" }, order: {} }),
      },
    });
    expect(out).toEqual({ success: true, skipped: true, reason: "not_voided", kind: "void" });
    expect(fetchRefund).not.toHaveBeenCalled();
  });

  it("woo-order holds before Katana and fans out the fee via step.sendEvent (no inline sleep)", () => {
    const code = stripComments(read("src/inngest/woo-order.ts"));
    expect(code).toContain('step.sendEvent("fanout-stripe-fee"');
    expect(code).toContain("WOO_STRIPE_FEE_SETTLE_EVENT");
    expect(code).not.toMatch(/step\.sleep\(/);
    const holdAt = code.indexOf('"price-floor-anomaly-hold"');
    expect(holdAt).toBeGreaterThan(0);
    expect(holdAt).toBeLessThan(code.indexOf('"post-qbo-customer-deposit-independent"'));
    expect(holdAt).toBeLessThan(code.indexOf('"ensure-katana-sales-order"'));
    const fns = read("src/inngest/functions.ts");
    const registry = fns.slice(fns.indexOf("export const inngestFunctions"));
    for (const fn of ["settleWooStripeFee", "syncCloverRefund", "syncCloverPaymentVoid"]) expect(registry).toContain(fn);
  });
});

// ---------------------------------------------------------------------------
// G. Woo ledger leg
// ---------------------------------------------------------------------------

const LIVE_ENV = {
  ORDER_PIPELINE_MODE: "live",
  WOO_LIVE_CUTOVER_AT_ISO: "2026-12-10T00:00:00.000Z",
  QBO_GATEWAY_CLEARING_ACCOUNT_ID: "41",
  QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID: "88",
  QBO_UNDEPOSITED_FUNDS_ACCOUNT_ID: "12",
};

function baseOrder(overrides: Record<string, unknown> = {}) {
  return {
    id: 31010,
    total: "1500.00",
    total_tax: "0.00",
    shipping_total: "0.00",
    currency: "USD",
    date_paid: "2026-12-10T17:00:00Z",
    date_created_gmt: "2026-12-10T16:59:00",
    payment_method: "stripe",
    transaction_id: "ch_abc",
    billing: { first_name: "A", last_name: "B", email: "a@example.com" },
    line_items: [{ id: 1, sku: "DKT-TABLE", quantity: 1, total: "1500.00" }],
    ...overrides,
  };
}

function deps(over: Partial<WooLedgerQboDeps> = {}) {
  const posted: Array<Record<string, unknown>> = [];
  const triaged: Array<{ reason: string; detail: string | null }> = [];
  const parked: unknown[] = [];
  const d: WooLedgerQboDeps = {
    resolveAccounts: async () => ({
      clearingAccountId: "41",
      clearingAccountName: "env",
      customerDepositsAccountId: "88",
      customerDepositsAccountName: "env",
    }),
    findOrCreateCustomer: async () => ({ id: "321", displayName: "A B" }),
    findExistingByDocNumber: async () => null,
    postJournalEntry: async (payload) => {
      posted.push(payload);
      return { journalEntryId: "je-1", docNumber: String(payload.DocNumber) };
    },
    recordPostedReceipt: async () => undefined,
    recordTriageReceipt: async (t) => {
      triaged.push({ reason: t.reason, detail: t.detail });
    },
    parkKillSwitch: async (input) => {
      parked.push(input);
    },
    ...over,
  };
  return { d, posted, triaged, parked };
}

const store = () => {
  const steps: Array<[string, string | undefined]> = [];
  return { steps, store: { setStatus: async (_t: string, _id: string, status: string, extra?: { currentStep?: string }) => {
    steps.push([status, extra?.currentStep]);
  } } };
};

describe("G. Woo ledger leg under the ORDER master", () => {
  it("bacs debits Undeposited Funds and skips the Stripe fee", async () => {
    const { d, posted } = deps();
    const s = store();
    const out = await runWooLedgerLeg({
      order: baseOrder({ payment_method: "bacs", transaction_id: "" }),
      orderNo: "WOO-31010",
      env: LIVE_ENV,
      store: s.store as never,
      qboDeps: d,
    });
    expect(out.marker).toBe(WOO_LEDGER_POSTED_STEP);
    expect(out.stripeFee).toEqual({ status: "not_stripe" });
    const lines = (posted[0]!.Line as Array<{ JournalEntryLineDetail: { PostingType: string; AccountRef: { value: string } } }>).map(
      (l) => [l.JournalEntryLineDetail.PostingType, l.JournalEntryLineDetail.AccountRef.value],
    );
    expect(lines).toEqual([
      ["Debit", "12"],
      ["Credit", "88"],
    ]);
    expect(String(posted[0]!.PrivateNote)).toContain("Undeposited Funds");
  });

  it("$0 with coupon_lines completes as NOOP_ZERO_DOLLAR_PROMO; $0 without coupons is invalid_amount", async () => {
    const a = deps();
    const promo = await runWooLedgerLeg({
      order: baseOrder({ total: "0.00", coupon_lines: [{ code: "FREE100" }] }),
      orderNo: "WOO-31010",
      env: LIVE_ENV,
      store: store().store as never,
      qboDeps: a.d,
    });
    expect(promo).toMatchObject({ marker: WOO_LEDGER_NOOP_ZERO_DOLLAR_PROMO_STEP, noop: NOOP_ZERO_DOLLAR_PROMO });
    expect(a.posted).toHaveLength(0);

    const b = deps();
    const zero = await runWooLedgerLeg({ order: baseOrder({ total: "0.00" }), orderNo: "WOO-31010", env: LIVE_ENV, store: store().store as never, qboDeps: b.d });
    expect(zero).toMatchObject({ marker: WOO_LEDGER_TRIAGED_STEP, triageReason: "invalid_amount" });
  });

  it("kill switch parks into dlq_events (IN_PROGRESS), never a silent success or a POST", async () => {
    const { d, posted, parked } = deps();
    const s = store();
    const out = await runWooLedgerLeg({
      order: baseOrder(),
      orderNo: "WOO-31010",
      env: { ...LIVE_ENV, QBO_LEDGER_KILL_SWITCH: "true" },
      store: s.store as never,
      qboDeps: d,
    });
    expect(out).toMatchObject({ marker: WOO_LEDGER_KILL_SWITCH_PARKED_STEP, parked: QBO_LEDGER_KILL_SWITCH_PARKED, dryRun: false });
    expect(parked).toEqual([{ wooOrderId: "31010", docNumber: "WOO-DEP-31010", amountCents: 150_000 }]);
    expect(posted).toHaveLength(0);
    expect(s.steps).toEqual([["IN_PROGRESS", WOO_LEDGER_KILL_SWITCH_PARKED_STEP]]);
  });

  it("Path B admission runs before QBO_LEDGER_CUTOVER_AT: #30736 is triaged even with the cutover set", async () => {
    const { d, posted, triaged } = deps();
    const out = await runWooLedgerLeg({
      order: baseOrder({ id: 30736 }),
      orderNo: "WOO-30736",
      env: { ...LIVE_ENV, QBO_LEDGER_CUTOVER_AT: "2026-01-01T00:00:00.000Z" },
      store: store().store as never,
      qboDeps: d,
    });
    expect(out).toMatchObject({ marker: WOO_LEDGER_TRIAGED_STEP, triageReason: "pre_cutover", admissionReason: "woo_order_on_prelaunch_denylist" });
    expect(triaged[0]!.detail).toContain("woo_order_on_prelaunch_denylist");
    expect(posted).toHaveLength(0);
  });

  it("order master not live: staged, no admission triage, no POST", async () => {
    const { d, posted, triaged } = deps();
    const out = await runWooLedgerLeg({
      order: baseOrder(),
      orderNo: "WOO-31010",
      mode: "live",
      env: { ...LIVE_ENV, ORDER_PIPELINE_MODE: "log" },
      store: store().store as never,
      qboDeps: d,
    });
    expect(out.marker).toBe(WOO_LEDGER_STAGED_STEP);
    expect(posted).toHaveLength(0);
    expect(triaged).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// H. async woo/order.settle-stripe-fee
// ---------------------------------------------------------------------------

describe("H. woo-stripe-fee settlement loop", () => {
  const event = { data: { wooOrderId: "31010", docNumber: "WOO-DEP-31010", paymentId: "ch_abc", txnDate: "2026-12-10" } };
  const order = baseOrder({ meta_data: [{ key: "_stripe_charge_id", value: "ch_abc" }] });
  const step = () => {
    const sleeps: Array<[string, string]> = [];
    return {
      sleeps,
      step: {
        run: async <T,>(_id: string, fn: () => Promise<T>) => fn(),
        sleep: async (id: string, duration: string) => {
          sleeps.push([id, duration]);
        },
      },
    };
  };
  const feeEnv = { QBO_GATEWAY_CLEARING_ACCOUNT_ID: "41", QBO_MERCHANT_FEES_ACCOUNT_ID: "605" };

  function feeDeps(lookups: Array<() => unknown>, extra: Partial<WooStripeFeeDeps> = {}) {
    const pending: Array<{ message: string; detail: Record<string, unknown> }> = [];
    const posted: Array<Record<string, unknown>> = [];
    let i = 0;
    const d: WooStripeFeeDeps = {
      fetchOrder: async () => order,
      canPost: () => true,
      env: feeEnv,
      recordPending: async (input) => {
        pending.push(input);
      },
      qboDeps: {
        findExistingByDocNumber: async () => null,
        postJournalEntry: async (payload) => {
          posted.push(payload);
          return { journalEntryId: "je-fee", docNumber: String(payload.DocNumber) };
        },
        retrieveStripeFeeForLookup: async (ref) => {
          const next = lookups[Math.min(i++, lookups.length - 1)]!;
          const value = next();
          return extractStripeFeeFromCharge(value, ref.id);
        },
      },
      ...extra,
    };
    return { d, pending, posted };
  }

  it("pending -> sleep 2m -> posts WOO-FEE-<id> on the charge's balance transaction", async () => {
    const s = step();
    const f = feeDeps([() => ({ id: "ch_abc", balance_transaction: null }), () => ({ id: "ch_abc", balance_transaction: btx(4_380) })]);
    const out = await runWooStripeFeeSettlement({ event, step: s.step, deps: f.d });
    expect(out).toMatchObject({ ok: true, attempts: 2, outcome: { status: "posted", feeCents: 4_380, docNumber: "WOO-FEE-31010" } });
    expect(s.sleeps).toEqual([["await-stripe-balance-transaction-1", "2m"]]);
    expect(f.pending).toHaveLength(0);
  });

  it("missing / 401 keys retry with sleeps, then park STRIPE_FEE_SETTLEMENT_PENDING without throwing", async () => {
    const s = step();
    const f = feeDeps([
      () => {
        throw new StripeFeeLookupError("Stripe 401", "unauthorized", 401);
      },
    ]);
    const out = await runWooStripeFeeSettlement({ event, step: s.step, deps: f.d });
    expect(out).toMatchObject({ ok: false, parked: "STRIPE_FEE_SETTLEMENT_PENDING" });
    expect(s.sleeps).toHaveLength(STRIPE_FEE_MAX_ATTEMPTS - 1);
    expect(s.sleeps.every(([, d]) => d === "2m")).toBe(true);
    expect(f.pending).toHaveLength(1);
    expect(f.pending[0]!.message).toContain("Entry 1 WOO-DEP-31010 stands");
    expect(f.posted).toHaveLength(0);
  });

  it("accounts_unconfigured parks immediately; QBO gate closed parks without reading Stripe", async () => {
    const s = step();
    const f = feeDeps([() => ({ id: "ch_abc", balance_transaction: btx(10) })], { env: { QBO_GATEWAY_CLEARING_ACCOUNT_ID: "41" } });
    await expect(runWooStripeFeeSettlement({ event, step: s.step, deps: f.d })).resolves.toMatchObject({ reason: "accounts_unconfigured" });
    expect(s.sleeps).toHaveLength(0);

    const closed = feeDeps([() => ({})], { canPost: () => false });
    await expect(runWooStripeFeeSettlement({ event, step: step().step, deps: closed.d })).resolves.toMatchObject({ reason: "qbo_not_live" });
    expect(classifyStripeFeeOutcome({ status: "error", paymentIntentId: null, detail: "x", code: "currency_mismatch" })).toBe("park");
    expect(classifyStripeFeeOutcome({ status: "error", paymentIntentId: null, detail: "QBO 503" })).toBe("retry");
  });

  it("the WOO-FEE entry PrivateNote carries the CC-LINEAGE stamp (coupons + attribution)", async () => {
    const stamped = baseOrder({
      meta_data: [
        { key: "_stripe_charge_id", value: "ch_abc" },
        { key: "_wc_order_attribution_source_type", value: "utm" },
        { key: "_wc_order_attribution_utm_source", value: "google" },
      ],
      coupon_lines: [{ code: "SPRING10" }],
    });
    const f = feeDeps([() => ({ id: "ch_abc", balance_transaction: btx(4_380) })], { fetchOrder: async () => stamped });
    const out = await runWooStripeFeeSettlement({ event, step: step().step, deps: f.d });
    expect(out).toMatchObject({ ok: true, outcome: { status: "posted", docNumber: "WOO-FEE-31010" } });
    expect(String(f.posted[0]!.PrivateNote)).toMatch(/^Stripe fee \| WOO-DEP-31010 \| txn_9 \| 4380c \| \[CC-LINEAGE\|/);
    expect(String(f.posted[0]!.PrivateNote)).toContain(
      "[CC-LINEAGE|wooOrderId=31010|paymentId=ch_abc|source=woocommerce|coupons=SPRING10|attr=utm:google]",
    );
  });
});

// ---------------------------------------------------------------------------
// I. Day-1 attribution: #CC-xxxx concierge reference (Zone-4 hold + portal_audit_log)
// ---------------------------------------------------------------------------

const CHAIR: CatalogDimRow = {
  globalSku: "FIN-OCN-DIN-CHA-19X23",
  lengthIn: 19,
  widthIn: 23,
  heightIn: 33,
  weightLb: 55.93,
  shipMode: "ltl",
  ltlClass: "250",
};

function quoteDeps(extra: Partial<QuoteCatalogDeps> = {}): QuoteCatalogDeps {
  return {
    resolveAliases: async (skus) => new Map(skus.map((s) => [s, s])),
    loadDims: async () => new Map([[CHAIR.globalSku, CHAIR]]),
    forceFallback: true,
    l2Cache: null,
    ...extra,
  };
}

describe("I. #CC-xxxx concierge reference", () => {
  it("derives #CC- + the last 4 hex of the quote uuid, upper-cased", () => {
    expect(ccQuoteReference("ccp-ship-123e4567-e89b-12d3-a456-426614174abc")).toBe("#CC-4ABC");
    expect(ccQuoteReference("ccp-ship-00000000-0000-0000-0000-00000000f00d")).toBe("#CC-F00D");
    expect(ccQuoteReference("")).toBe("#CC-0000");
  });

  it("stamps the Zone-4 copy once (idempotent) and keeps the concierge phone", () => {
    const hold: ZoneHoldDecision = {
      zone: "ZONE_4_HOLD",
      step: 0,
      holdCode: "CONCIERGE_UNSERVICEABLE_ZIP",
      holdReason: "non_contiguous_us",
      customerMessage: HOLD_CUSTOMER_MESSAGES.non_contiguous_us,
      state: "HI",
    };
    const once = withCcQuoteReference(hold, "ccp-ship-123e4567-e89b-12d3-a456-426614174abc");
    expect(once.ccReference).toBe("#CC-4ABC");
    expect(once.customerMessage).toBe(`${HOLD_CUSTOMER_MESSAGES.non_contiguous_us} Reference #CC-4ABC.`);
    expect(withCcQuoteReference(once, "ccp-ship-123e4567-e89b-12d3-a456-426614174abc").customerMessage).toBe(once.customerMessage);
    expect(once.customerMessage).toContain("(480) 949-4500");
  });

  it("a Zone-4 hold quote emits the code in customerMessage + freightConciergeNotice and records one audit entry", async () => {
    const audits: ConciergeHoldAuditEntry[] = [];
    const q = await buildWooCheckoutQuote(
      { destination: { country: "US", postcode: "96813" }, items: [{ sku: CHAIR.globalSku, quantity: 2 }] },
      quoteDeps({ recordConciergeHold: async (e) => void audits.push(e) }),
    );
    expect(q.rates).toEqual([]);
    expect(q.ccReference).toBe(ccQuoteReference(q.quoteId));
    expect(q.ccReference).toMatch(/^#CC-[0-9A-F]{4}$/);
    expect(q.customerMessage).toMatch(new RegExp(`Reference ${q.ccReference}\\.$`));
    expect(q.freightConciergeNotice).toBe(q.customerMessage);
    expect(audits).toEqual([
      expect.objectContaining({
        ccReference: q.ccReference,
        quoteId: q.quoteId,
        holdCode: "CONCIERGE_UNSERVICEABLE_ZIP",
        holdReason: "non_contiguous_us",
        destination: expect.objectContaining({ country: "US", postcode: "96813" }),
        items: [{ sku: CHAIR.globalSku, quantity: 2 }],
      }),
    ]);
  });

  it("an audit write failure is logged and never turns the hold into a rate; priced quotes record nothing", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = await buildWooCheckoutQuote(
      { destination: { country: "US", postcode: "96813" }, items: [{ sku: CHAIR.globalSku, quantity: 1 }] },
      quoteDeps({
        recordConciergeHold: async () => {
          throw new Error("portal_audit_log insert failed");
        },
      }),
    );
    expect(failing).toMatchObject({ rates: [], holdCode: "CONCIERGE_UNSERVICEABLE_ZIP" });
    expect(failing.customerMessage).toContain(failing.ccReference!);
    expect(errSpy.mock.calls.map((c) => String(c[0])).join("\n")).toContain("shipping-concierge-hold-audit-failed");
    errSpy.mockRestore();

    const record = vi.fn();
    const priced = await buildWooCheckoutQuote(
      { destination: { country: "US", postcode: "90703" }, items: [{ sku: CHAIR.globalSku, quantity: 1 }] },
      quoteDeps({ recordConciergeHold: record }),
    );
    expect(priced.rates.length).toBeGreaterThan(0);
    expect(priced.ccReference).toBeUndefined();
    expect(record).not.toHaveBeenCalled();
  });

  it("writeConciergeHoldAuditEntry writes a System, non-undoable portal_audit_log row keyed by quote id", async () => {
    const writePortalAuditEntry = vi.fn(async () => ({ id: "audit-1" }));
    vi.doMock("@/server/ecommerce/portal-audit-log", () => ({ writePortalAuditEntry }));
    try {
      await writeConciergeHoldAuditEntry({
        ccReference: "#CC-4ABC",
        quoteId: "ccp-ship-123e4567-e89b-12d3-a456-426614174abc",
        holdCode: "CONCIERGE_OVERSIZED_120",
        holdReason: "oversized_120",
        step: 4,
        destination: { country: "US", state: "AZ", postcode: "85004" },
        preCouponSubtotalUsd: 12_500,
        items: [{ sku: "FIN-OCN-DIN-TAB-120X56", quantity: 1 }],
        fallbackReason: null,
      });
    } finally {
      vi.doUnmock("@/server/ecommerce/portal-audit-log");
    }
    expect(writePortalAuditEntry).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: { email: null, label: "System" },
        actionType: CONCIERGE_HOLD_AUDIT_ACTION,
        entityType: "shipping_quote",
        entityId: "ccp-ship-123e4567-e89b-12d3-a456-426614174abc",
        summary: expect.stringContaining("#CC-4ABC"),
        afterState: expect.objectContaining({ ccReference: "#CC-4ABC", holdReason: "oversized_120" }),
        undoable: false,
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// J. Day-1 attribution: _wc_order_attribution_* + coupons + 90d omnichannel_showroom_assisted
// ---------------------------------------------------------------------------

const ORDER_AT = Date.parse("2026-12-10T17:00:00Z");
const daysBefore = (d: number) => new Date(ORDER_AT - d * 86_400_000).toISOString();
const opp = (over: Partial<ShowroomOpportunitySnapshot> = {}): ShowroomOpportunitySnapshot => ({
  id: "show-1",
  pipelineId: "pipe-showroom",
  assignedTo: "rep-mia",
  createdAt: daysBefore(40),
  updatedAt: daysBefore(12),
  ...over,
});

describe("J. Woo attribution + 90-day omnichannel showroom-assist tagger (read-only)", () => {
  it("extracts every _wc_order_attribution_* key, the source summary and coupon codes", () => {
    const a = extractWooOrderAttribution({
      meta_data: [
        { key: "_wc_order_attribution_source_type", value: "utm" },
        { key: "_wc_order_attribution_utm_source", value: "google" },
        { key: "_wc_order_attribution_utm_campaign", value: "spring-sale" },
        { key: "_wc_order_attribution_session_pages", value: 7 },
        { key: "_wc_order_attribution_referrer", value: "   " },
        { key: "_stripe_charge_id", value: "ch_1" },
      ],
      coupon_lines: [{ code: "SPRING10" }, { code: " VIP " }, { id: 3 }],
    });
    expect(a).toEqual({
      summary: "utm:google",
      fields: { source_type: "utm", utm_source: "google", utm_campaign: "spring-sale", session_pages: "7" },
      coupons: ["SPRING10", "VIP"],
    });
    expect(extractWooOrderAttribution({})).toEqual({ summary: null, fields: {}, coupons: [] });
  });

  it("order instant prefers *_gmt (UTC, no suffix) over site-local fields", () => {
    expect(wooOrderAtMs({ date_paid_gmt: "2026-12-10T17:00:00", date_paid: "2026-12-10T10:00:00" })).toBe(ORDER_AT);
    expect(wooOrderAtMs({ date_created_gmt: "2026-12-10T17:00:00Z" })).toBe(ORDER_AT);
    expect(wooOrderAtMs({})).toBeNull();
  });

  it("tags omnichannel_showroom_assisted + assisted_by_rep:<id> inside 90 days; never the E-Com pipeline", () => {
    const hit = planOmnichannelShowroomAssist({ opportunities: [opp()], ecomPipelineId: "pipe-ecom", orderAtMs: ORDER_AT });
    expect(hit).toMatchObject({
      assisted: true,
      showroomOpportunityId: "show-1",
      repId: "rep-mia",
      daysBeforeOrder: 12,
      tags: [OMNICHANNEL_SHOWROOM_ASSISTED_TAG, `${ASSISTED_BY_REP_TAG_PREFIX}rep-mia`],
    });
    expect(
      planOmnichannelShowroomAssist({ opportunities: [opp({ updatedAt: daysBefore(91), createdAt: daysBefore(120) })], ecomPipelineId: "pipe-ecom", orderAtMs: ORDER_AT }),
    ).toEqual({ assisted: false, reason: "outside_window", tags: [] });
    expect(
      planOmnichannelShowroomAssist({ opportunities: [opp({ pipelineId: "pipe-ecom" })], ecomPipelineId: "pipe-ecom", orderAtMs: ORDER_AT }),
    ).toEqual({ assisted: false, reason: "no_showroom_opportunity", tags: [] });
    // Created after the web order: the showroom did not assist this sale.
    expect(
      planOmnichannelShowroomAssist({ opportunities: [opp({ createdAt: daysBefore(-2), updatedAt: daysBefore(-2) })], ecomPipelineId: "pipe-ecom", orderAtMs: ORDER_AT }).assisted,
    ).toBe(false);
    expect(planOmnichannelShowroomAssist({ opportunities: [opp()], ecomPipelineId: "pipe-ecom", orderAtMs: null })).toMatchObject({
      reason: "order_time_unknown",
    });
  });

  it("the most recent qualifying touch names the rep; an unassigned opp tags assisted only", () => {
    const out = planOmnichannelShowroomAssist({
      opportunities: [opp({ id: "old", assignedTo: "rep-a", updatedAt: daysBefore(60) }), opp({ id: "new", assignedTo: "rep-b", updatedAt: daysBefore(3) })],
      ecomPipelineId: "pipe-ecom",
      orderAtMs: ORDER_AT,
    });
    expect(out).toMatchObject({ showroomOpportunityId: "new", repId: "rep-b" });
    expect(planOmnichannelShowroomAssist({ opportunities: [opp({ assignedTo: null })], ecomPipelineId: "pipe-ecom", orderAtMs: ORDER_AT }).tags).toEqual([
      OMNICHANNEL_SHOWROOM_ASSISTED_TAG,
    ]);
  });

  it("attribution note is null when there is nothing to stamp", () => {
    const none = extractWooOrderAttribution({});
    expect(buildEcomAttributionNote({ wooOrderId: 1, attribution: none, assist: { assisted: false, reason: "outside_window", tags: [] } })).toBeNull();
    const note = buildEcomAttributionNote({
      wooOrderId: 31010,
      attribution: { summary: "utm:google", fields: { utm_campaign: "spring" }, coupons: ["SPRING10"] },
      assist: planOmnichannelShowroomAssist({ opportunities: [opp()], ecomPipelineId: "pipe-ecom", orderAtMs: ORDER_AT }),
    });
    expect(note).toBe(
      "E-Commerce Attribution (WOO-#31010): Source: utm:google | Campaign: spring | Coupons: SPRING10 | " +
        "omnichannel_showroom_assisted by assisted_by_rep:rep-mia (showroom opportunity show-1, last touch 12d before order; read-only)",
    );
  });

  it("live GHL upsert: tags + note + opp custom fields on the E-Com side, mirror keeps attribution, showroom opp never written", async () => {
    const posts: Array<[string, unknown]> = [];
    const puts: Array<[string, unknown]> = [];
    const contact = {
      id: "contact-1",
      email: "buyer@example.com",
      phone: "+14805551212",
      assignedTo: "rep-mia",
      source: "Showroom Walk-in",
      tags: ["Showroom"],
      firstName: "Alex",
      lastName: "Rivera",
      name: "Alex Rivera",
    };
    const showroomRow = {
      id: "show-1",
      name: "Showroom Quote",
      status: "lost",
      pipelineId: "pipe-showroom",
      assignedTo: "rep-mia",
      createdAt: daysBefore(40),
      updatedAt: daysBefore(12),
    };
    const http: GhlHttp = {
      get: async (p: string) => ({
        ok: true as const,
        locationId: "loc-1",
        body: p.startsWith("/contacts/")
          ? { contacts: [contact] }
          : { opportunities: p.includes("status=open") ? [] : [showroomRow] },
      }),
      post: async (p: string, body: unknown) => {
        posts.push([p, body]);
        return { ok: true as const, locationId: "loc-1", body: p === "/opportunities/" ? { opportunity: { id: "ecom-new" } } : {} };
      },
      put: async (p: string, body: unknown) => {
        puts.push([p, body]);
        return { ok: true as const, locationId: "loc-1", body: {} };
      },
    };
    const mirrorValues: Array<Record<string, unknown>> = [];
    const db = {
      insert: () => ({
        values: (v: Record<string, unknown>) => {
          mirrorValues.push(v);
          return { onConflictDoUpdate: () => ({ returning: async () => [{ id: "mirror-1" }] }) };
        },
      }),
    };
    vi.stubEnv("GHL_PRIVATE_INTEGRATION_TOKEN", "tok");
    vi.stubEnv("GHL_LOCATION_ID", "loc-1");
    const order = {
      id: 31010,
      status: "processing",
      total: "1500.00",
      date_paid_gmt: "2026-12-10T17:00:00",
      billing: { first_name: "Alex", last_name: "Rivera", email: "buyer@example.com", phone: "480-555-1212" },
      meta_data: [
        { key: "_wc_order_attribution_source_type", value: "utm" },
        { key: "_wc_order_attribution_utm_source", value: "google" },
      ],
      coupon_lines: [{ code: "SPRING10" }],
      line_items: [{ name: "Table", product_id: 1, quantity: 1, sku: "DKT-TABLE", meta_data: [] }],
    } as unknown as WooOrderWebhook;
    try {
      const out = await upsertWooPaidOrderToGhl(order, {
        db: db as never,
        http,
        getMode: () => "live",
        countPriorOrdersForContact: async () => 0,
        env: {
          GHL_ECOM_PIPELINE_ID: "pipe-ecom",
          GHL_ECOM_STAGE_ID_ORDER_PAID: "stage-paid",
          GHL_ECOM_CF_ATTRIBUTION: "cf-attr",
          GHL_ECOM_CF_COUPON_CODES: "cf-coupons",
          GHL_ECOM_CF_ASSISTED_BY_REP: "cf-rep",
        },
      });
      expect(out.payload.omnichannelAssist).toMatchObject({ assisted: true, repId: "rep-mia", showroomOpportunityId: "show-1" });
      expect(out.payload.tagsToAppend).toEqual(expect.arrayContaining([OMNICHANNEL_SHOWROOM_ASSISTED_TAG, "assisted_by_rep:rep-mia"]));
    } finally {
      vi.unstubAllEnvs();
    }
    // Read-only toward the showroom opportunity: no PUT at all, no POST under /opportunities/show-1.
    expect(puts).toEqual([]);
    expect(posts.some(([p]) => p.includes("show-1"))).toBe(false);
    const tagPost = posts.find(([p]) => p.endsWith("/tags"));
    expect(tagPost![0]).toBe("/contacts/contact-1/tags");
    expect((tagPost![1] as { tags: string[] }).tags).toEqual(expect.arrayContaining(["omnichannel_showroom_assisted", "assisted_by_rep:rep-mia"]));
    const note = posts.find(([p, b]) => p.endsWith("/notes") && String((b as { body: string }).body).startsWith("E-Commerce Attribution"));
    expect(String((note![1] as { body: string }).body)).toContain("Coupons: SPRING10");
    const ecomOpp = posts.find(([p]) => p === "/opportunities/")![1] as { pipelineId: string; customFields: Array<{ id: string; field_value: string }> };
    expect(ecomOpp.pipelineId).toBe("pipe-ecom");
    expect(ecomOpp.customFields).toEqual(
      expect.arrayContaining([
        { id: "cf-attr", field_value: "utm:google" },
        { id: "cf-coupons", field_value: "SPRING10" },
        { id: "cf-rep", field_value: "rep-mia" },
      ]),
    );
    const crm = mirrorValues[0]!.crm_context as Record<string, unknown>;
    expect(crm.attribution).toEqual({ summary: "utm:google", fields: { source_type: "utm", utm_source: "google" }, coupons: ["SPRING10"] });
    expect(crm.omnichannelAssist).toMatchObject({ assisted: true, repId: "rep-mia" });
  });

  it("the tagger module is pure (no GHL / DB / env / network)", () => {
    const src = stripComments(read("src/server/woocommerce/omnichannel-attribution.ts"));
    expect(src).not.toMatch(/ghlPut|ghlPost|ghlGet|fetch\(|getDb|process\.env/);
    expect(stripComments(read("src/server/ghl/ecom-order-upsert.ts"))).toContain("planOmnichannelShowroomAssist");
  });
});

// ---------------------------------------------------------------------------
// K. P0 < $25 storefront drift + plugin v1.8.10 'edit' price-floor guard
// ---------------------------------------------------------------------------

describe("K. P0 < $25 drift + plugin v1.8.10 price_floor_edit_guard", () => {
  it("purchasable < $25 / blank #626 rows are P0 below_price_floor (zero_price P1 is retired)", () => {
    expect(DRIFT_SEVERITY.below_price_floor).toBe("P0");
    expect(Object.keys(DRIFT_SEVERITY)).not.toContain("zero_price");
    const r = evaluateCommerceReadiness({
      products: [
        { id: 1, sku: "FIN-OK", type: "simple", price: "1299.00", meta_data: [{ key: "_ccpatio_commerce_mode", value: "ecommerce" }] },
        { id: 2, sku: "FIN-CHEAP", type: "simple", price: "9.99", meta_data: [{ key: "_ccpatio_commerce_mode", value: "ecommerce" }] },
        { id: 3, sku: "FIN-VAR", type: "variable", price: "", meta_data: [{ key: "_ccpatio_commerce_mode", value: "ecommerce" }] },
      ],
      variationsByParent: { "3": [{ id: 31, price: "" }, { id: 32, price: "899" }] },
      config: { expectedListings: 3, coverAllowlist: [] },
    });
    expect(r.findings.map((f) => [f.code, f.severity, f.subject])).toEqual([
      ["below_price_floor", "P0", "#2 FIN-CHEAP"],
      ["below_price_floor", "P0", "#3 FIN-VAR"],
    ]);
  });

  it("ships v1.8.11 / zero-trust-sync-cart-pillow-mob3d-pr31 at every hard-coded version site", () => {
    expect(HUB_SHIPPING_PLUGIN_VERSION).toBe("1.8.11");
    expect(HUB_SHIPPING_PLUGIN_BUILD).toBe("zero-trust-sync-cart-pillow-mob3d-pr31");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(" * Version: 1.8.11\n");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain(" * CC Patio Build: zero-trust-sync-cart-pillow-mob3d-pr31\n");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("define( 'CCPATIO_HUB_SHIPPING_VERSION', '1.8.11' );");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain("define( 'CCPATIO_HUB_SHIPPING_BUILD', 'zero-trust-sync-cart-pillow-mob3d-pr31' );");
    expect(CCPATIO_HUB_SHIPPING_PHP).toContain('content="1.8.11-zero-trust"');
    expect(CCPATIO_HUB_SHIPPING_PHP).not.toContain('content="1.8.6-zero-trust"');
    expect(CCPATIO_HUB_SHIPPING_README).toContain("Stable tag: 1.8.11");
    expect(CCPATIO_HUB_SHIPPING_README).toContain(
      "v1.8.9 (mia-visual-hub-single-addon-ssot)",
    );
    expect(CCPATIO_HUB_SHIPPING_README).toContain("v1.8.8 (zero-trust-sync-cart-pf25)");
    expect(CCPATIO_HUB_SHIPPING_README).toContain('content="1.8.11-zero-trust"');
    for (const ui of [
      "src/components/shipping/ShippingTaxjarConsole.tsx",
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
      "src/app/partner/primeview-handoff/PartnerHandoffClient.tsx",
    ]) {
      expect(read(ui)).not.toContain("v1.8.6");
    }
  });

  it("the baked plugin carries the v1.8.6 contract + the $25 'edit'-context purchasable floor", () => {
    const baked = buildCcpatioHubShippingPhp({ hubUrl: "https://hub.ccpatio.com", sharedSecret: "s" });
    expect(hubShippingPhpHasV186ZeroTrust(baked)).toBe(true);
    expect(hubShippingPhpHasV187PriceFloorEditGuard(baked)).toBe(true);
    // Both purchasable filters still route through the fail-closed commerce guard (no new filters).
    expect(baked.match(/add_filter\( 'woocommerce_(variation_)?is_purchasable'/g)).toHaveLength(2);
    // A mutant that drops the floor from the gate is rejected.
    const mutant = baked.replace("if ( $purchasable && ccpatio_hub_is_below_price_floor( $product ) ) {", "if ( false ) {");
    expect(mutant).not.toBe(baked);
    expect(hubShippingPhpHasV187PriceFloorEditGuard(mutant)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// L. CC-LINEAGE on the Woo deposit leg
// ---------------------------------------------------------------------------

describe("L. CC-LINEAGE on the Woo deposit PrivateNote", () => {
  it("WOO-DEP entry is stamped with order, payment, coupons and attribution", async () => {
    const { d, posted } = deps();
    const out = await runWooLedgerLeg({
      order: baseOrder({
        coupon_lines: [{ code: "SPRING10" }],
        meta_data: [
          { key: "_wc_order_attribution_source_type", value: "utm" },
          { key: "_wc_order_attribution_utm_source", value: "google" },
        ],
      }),
      orderNo: "WOO-31010",
      env: LIVE_ENV,
      store: store().store as never,
      qboDeps: d,
    });
    expect(out.marker).toBe(WOO_LEDGER_POSTED_STEP);
    expect(posted[0]!.DocNumber).toBe("WOO-DEP-31010");
    expect(String(posted[0]!.PrivateNote)).toMatch(
      /\| \[CC-LINEAGE\|wooOrderId=31010\|paymentId=ch_abc\|source=woocommerce\|coupons=SPRING10\|attr=utm:google\]$/,
    );
  });
});

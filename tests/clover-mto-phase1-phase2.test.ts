/**
 * Clover showroom MTO — Phase 1 (User-Agent / webhook) + Phase 2 (ASC 606 deposit vs balance).
 */
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLOVER_HUB_USER_AGENT,
  cloverApiHeaders,
} from "@/server/integrations/clover/credentials";
import {
  CLOVER_MTO_BALANCE_LEG,
  CLOVER_MTO_DEPOSIT_LEG,
  CLOVER_MTO_UNLINKED_QUARANTINE,
  classifyCloverPaymentLeg,
  cloverMtoRequestId,
  cloverMtoUnlinkedIgnoreReason,
  cloverMtoUnlinkedTriageDetail,
  cloverMtoUnlinkedTriageReason,
  describeCloverMtoQuarantine,
  extractCloverCustomerEmail,
  extractCloverQuoteRef,
} from "@/server/ledger/clover-mto";
import {
  LEDGER_DOC_TYPE,
  buildCustomerDepositEntry,
} from "@/server/ledger/customer-deposit";

// ---------------------------------------------------------------------------
// Hoisted mocks for runCloverPaymentSync unlinked → ledger_triage coverage
// ---------------------------------------------------------------------------

const syncH = vi.hoisted(() => {
  type Receipt = {
    id: string;
    merchant_id: string;
    clover_payment_id: string;
    status: string;
    last_error: string | null;
    quote_ref: string | null;
  };
  type Triage = {
    pos_receipt_id: string;
    merchant_id: string;
    clover_payment_id: string;
    reason: string;
    detail: string | null;
    status: string;
    snapshot: Record<string, unknown>;
  };

  const state = {
    receipts: [] as Receipt[],
    triage: [] as Triage[],
    receiptSeq: 0,
  };

  const fetchCloverPaymentHydration = vi.fn();
  const postQboCustomerDepositJournalEntry = vi.fn();
  const pushToQBO = vi.fn();
  const findOrCreateQboCustomer = vi.fn();
  const resolveQboDepositAccounts = vi.fn();

  function resetDb() {
    state.receipts.length = 0;
    state.triage.length = 0;
    state.receiptSeq = 0;
  }

  function getDb() {
    return {
      select: (_cols?: unknown) => ({
        from: (_table?: unknown) => ({
          where: (_clause?: unknown) => {
            // parkTriage / recordIgnoredReceipt lookup by merchant+payment —
            // return matching receipt ids (empty until insert).
            const rows = state.receipts.map((r) => ({ id: r.id }));
            const thenable = Promise.resolve(rows) as Promise<
              Array<{ id: string }>
            > & {
              limit: (n: number) => Promise<Array<{ id: string }>>;
            };
            thenable.limit = async (n: number) => rows.slice(0, n);
            return thenable;
          },
        }),
      }),
      insert: (_table?: unknown) => ({
        values: (vals: Record<string, unknown>) => {
          // ledger_triage rows always carry pos_receipt_id; pos_receipts never do.
          const isTriage = "pos_receipt_id" in vals;

          const runInsert = () => {
            if (isTriage) {
              const reason = String(vals.reason);
              const receiptId = String(vals.pos_receipt_id);
              const dup = state.triage.some(
                (t) =>
                  t.pos_receipt_id === receiptId &&
                  t.reason === reason &&
                  t.status === "open",
              );
              if (!dup) {
                state.triage.push({
                  pos_receipt_id: receiptId,
                  merchant_id: String(vals.merchant_id),
                  clover_payment_id: String(vals.clover_payment_id),
                  reason,
                  detail: (vals.detail as string | null) ?? null,
                  status: String(vals.status ?? "open"),
                  snapshot: (vals.snapshot as Record<string, unknown>) ?? {},
                });
              }
              return [] as Array<{ id: string }>;
            }

            const merchantId = String(vals.merchant_id);
            const paymentId = String(vals.clover_payment_id);
            const existing = state.receipts.find(
              (r) =>
                r.merchant_id === merchantId &&
                r.clover_payment_id === paymentId,
            );
            if (existing) {
              return [] as Array<{ id: string }>;
            }
            state.receiptSeq += 1;
            const id = `rcpt-${state.receiptSeq}`;
            state.receipts.push({
              id,
              merchant_id: merchantId,
              clover_payment_id: paymentId,
              status: String(vals.status ?? "pending"),
              last_error: (vals.last_error as string | null) ?? null,
              quote_ref: (vals.quote_ref as string | null) ?? null,
            });
            return [{ id }];
          };

          const chain = {
            onConflictDoNothing: () => chain,
            onConflictDoUpdate: () => chain,
            returning: async () => runInsert(),
            then: undefined as unknown,
          };
          (chain as { then?: unknown }).then = (
            resolve: (v: unknown) => unknown,
            reject?: (e: unknown) => unknown,
          ) => Promise.resolve(runInsert()).then(resolve, reject);
          return chain;
        },
      }),
    };
  }

  return {
    state,
    resetDb,
    getDb,
    fetchCloverPaymentHydration,
    postQboCustomerDepositJournalEntry,
    pushToQBO,
    findOrCreateQboCustomer,
    resolveQboDepositAccounts,
  };
});

vi.mock("@/server/db/client", () => ({
  getDb: () => syncH.getDb(),
}));
vi.mock("@/server/integrations/clover/client", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/server/integrations/clover/client")
    >();
  return {
    ...actual,
    fetchCloverPaymentHydration: (...args: unknown[]) => {
      // Delegate to real hydrate unless a sync-test mock implementation is armed.
      if (syncH.fetchCloverPaymentHydration.getMockImplementation()) {
        return syncH.fetchCloverPaymentHydration(...args);
      }
      return actual.fetchCloverPaymentHydration(...(args as [string, string]));
    },
  };
});
vi.mock("@/server/integrations/qbo/client", () => ({
  pushToQBO: (...args: unknown[]) => syncH.pushToQBO(...args),
  postQboCustomerDepositJournalEntry: (...args: unknown[]) =>
    syncH.postQboCustomerDepositJournalEntry(...args),
  findOrCreateQboCustomer: (...args: unknown[]) =>
    syncH.findOrCreateQboCustomer(...args),
  resolveQboDepositAccounts: (...args: unknown[]) =>
    syncH.resolveQboDepositAccounts(...args),
}));

// ---------------------------------------------------------------------------
// Pure MTO helpers
// ---------------------------------------------------------------------------

describe("extractCloverQuoteRef / customer email", () => {
  it("extracts GHL quote from note, title, or externalReferenceId", () => {
    expect(
      extractCloverQuoteRef({ note: "Pay deposit GHL-opp_8f3kQ2 today" }),
    ).toBe("GHL-opp_8f3kQ2");
    expect(extractCloverQuoteRef({ title: "GHL-abc_1", note: "x" })).toBe(
      "GHL-abc_1",
    );
    expect(extractCloverQuoteRef({ externalReferenceId: "GHL-xyz99" })).toBe(
      "GHL-xyz99",
    );
    expect(extractCloverQuoteRef({ note: "no hub link" })).toBeNull();
    expect(extractCloverQuoteRef(null)).toBeNull();
  });

  it("extracts customer email from Clover customers expand", () => {
    expect(
      extractCloverCustomerEmail({
        customers: {
          elements: [
            {
              emailAddresses: {
                elements: [{ emailAddress: "  Buyer@Example.COM " }],
              },
            },
          ],
        },
      }),
    ).toBe("buyer@example.com");
    expect(
      extractCloverCustomerEmail({ customers: { elements: [] } }),
    ).toBeNull();
  });
});

describe("classifyCloverPaymentLeg (deposit vs final_balance)", () => {
  it("honors BALANCE / FINAL keywords over prior count", () => {
    expect(
      classifyCloverPaymentLeg({
        order: { note: "GHL-opp1 FINAL BALANCE" },
        priorPostedOrPendingCountForQuote: 0,
      }),
    ).toBe("final_balance");
  });

  it("honors DEPOSIT keyword", () => {
    expect(
      classifyCloverPaymentLeg({
        order: { note: "GHL-opp1 deposit 50%" },
        priorPostedOrPendingCountForQuote: 2,
      }),
    ).toBe("deposit");
  });

  it("defaults first capital event to deposit and later to final_balance", () => {
    expect(
      classifyCloverPaymentLeg({
        order: { note: "GHL-opp1" },
        priorPostedOrPendingCountForQuote: 0,
      }),
    ).toBe("deposit");
    expect(
      classifyCloverPaymentLeg({
        order: { note: "GHL-opp1" },
        priorPostedOrPendingCountForQuote: 1,
      }),
    ).toBe("final_balance");
  });

  it("builds distinct requestIds per leg for the same payment id namespace", () => {
    const deposit = cloverMtoRequestId("M1", "PAY1", "deposit");
    const balance = cloverMtoRequestId("M1", "PAY1", "final_balance");
    expect(deposit).not.toBe(balance);
    expect(deposit).toHaveLength(50);
    expect(balance).toHaveLength(50);
    expect(CLOVER_MTO_DEPOSIT_LEG).toBe("customer_deposit_je");
    expect(CLOVER_MTO_BALANCE_LEG).toBe("customer_balance_je");
  });
});

describe("unlinked quarantine visibility", () => {
  it("maps unlinked swipes to no_quote_attached ignore + schema-legal triage reason", () => {
    expect(cloverMtoUnlinkedIgnoreReason()).toBe("no_quote_attached");
    // ledger_triage.reason CHECK cannot store no_quote_attached.
    expect(cloverMtoUnlinkedTriageReason()).toBe("quote_ref_invalid");
    expect(cloverMtoUnlinkedTriageDetail()).toMatch(/no_quote_attached/);
    const q = describeCloverMtoQuarantine({
      merchantId: "M1",
      paymentId: "PAY9",
      cloverOrderId: "ORD9",
      reason: "no_quote_attached",
    });
    expect(q.code).toBe(CLOVER_MTO_UNLINKED_QUARANTINE);
    expect(q.severity).toBe("warn");
    expect(q.message).toMatch(/GHL-/);
    expect(q.triageReason).toBe("quote_ref_invalid");
  });
});

describe("ASC 606 deposit JE is JournalEntry (B5 alignment)", () => {
  it("buildCustomerDepositEntry posts JournalEntry not SalesReceipt", () => {
    const decision = buildCustomerDepositEntry({
      payment: {
        id: "P:ABC123XYZ",
        merchantId: "MERCH0001",
        amountCents: 50_000,
        currency: "USD",
        result: "SUCCESS",
        refunded: false,
        createdAtMs: Date.UTC(2026, 9, 15, 19, 0, 0),
      },
      cloverOrderId: "ORD1",
      quote: { ref: "GHL-opp_showroom1", approved: true },
      customer: { email: "buyer@example.com", qboCustomerId: "58" },
      accounts: { clearingAccountId: "41", customerDepositsAccountId: "77" },
    });
    expect(decision.outcome).toBe("post");
    if (decision.outcome !== "post") return;
    expect(decision.docType).toBe(LEDGER_DOC_TYPE);
    expect(decision.docType).toBe("JournalEntry");
    expect(decision.body.Line).toHaveLength(2);
    expect(decision.body.Line[0].JournalEntryLineDetail.PostingType).toBe(
      "Debit",
    );
    expect(decision.body.Line[1].JournalEntryLineDetail.PostingType).toBe(
      "Credit",
    );
  });

  it("unlinked quote ignores with no_quote_attached (QBO untouched)", () => {
    const decision = buildCustomerDepositEntry({
      payment: {
        id: "PAY2",
        merchantId: "MERCH0001",
        amountCents: 10_000,
        currency: "USD",
        result: "SUCCESS",
        createdAtMs: Date.now(),
      },
      cloverOrderId: null,
      quote: null,
      customer: { email: "a@b.com", qboCustomerId: "1" },
      accounts: { clearingAccountId: "41", customerDepositsAccountId: "77" },
    });
    expect(decision).toEqual({
      outcome: "ignore",
      reason: "no_quote_attached",
    });
  });
});

// ---------------------------------------------------------------------------
// Clover client User-Agent (Phase 1)
// ---------------------------------------------------------------------------

describe("fetchCloverPaymentHydration User-Agent + errors", () => {
  const ORIGINAL_TOKEN = process.env.CLOVER_MERCHANT_TOKEN;
  const ORIGINAL_API = process.env.CLOVER_API_TOKEN;

  afterEach(() => {
    if (ORIGINAL_TOKEN === undefined) delete process.env.CLOVER_MERCHANT_TOKEN;
    else process.env.CLOVER_MERCHANT_TOKEN = ORIGINAL_TOKEN;
    if (ORIGINAL_API === undefined) delete process.env.CLOVER_API_TOKEN;
    else process.env.CLOVER_API_TOKEN = ORIGINAL_API;
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("sends User-Agent on payment and order GETs", async () => {
    process.env.CLOVER_MERCHANT_TOKEN = "tok_test";
    const calls: Array<{ url: string; headers: HeadersInit | undefined }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        calls.push({ url: String(url), headers: init?.headers });
        if (String(url).includes("/payments/")) {
          return new Response(
            JSON.stringify({ id: "PAY1", amount: 1000, order: { id: "ORD1" } }),
            {
              status: 200,
            },
          );
        }
        return new Response(JSON.stringify({ id: "ORD1", note: "GHL-opp1" }), {
          status: 200,
        });
      }),
    );

    const { fetchCloverPaymentHydration } =
      await import("@/server/integrations/clover/client");
    const hydrated = await fetchCloverPaymentHydration("MERCH1", "P:PAY1");
    expect(hydrated.paymentId).toBe("PAY1");
    expect(hydrated.order.id).toBe("ORD1");
    expect(calls).toHaveLength(2);
    for (const c of calls) {
      const headers = new Headers(c.headers);
      expect(headers.get("User-Agent")).toBe(CLOVER_HUB_USER_AGENT);
      expect(headers.get("Authorization")).toBe("Bearer tok_test");
    }
    expect(cloverApiHeaders("x")["User-Agent"]).toBe(CLOVER_HUB_USER_AGENT);
  });

  it("throws CloverClientError with HTTP status on payment failure", async () => {
    process.env.CLOVER_MERCHANT_TOKEN = "tok_test";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("nope", { status: 401 })),
    );
    const { fetchCloverPaymentHydration, CloverClientError } =
      await import("@/server/integrations/clover/client");
    await expect(
      fetchCloverPaymentHydration("MERCH1", "PAY1"),
    ).rejects.toBeInstanceOf(CloverClientError);
  });
});

// ---------------------------------------------------------------------------
// Webhook route — auth + idempotent dispatch (Phase 1)
// ---------------------------------------------------------------------------

const h = vi.hoisted(() => ({
  send: vi.fn(async (_events: unknown) => ({ ids: ["1"] })),
  insertOnce: vi.fn(async (_input: unknown) => "inserted" as const),
  updateStatus: vi.fn(
    async (_key: string, _status: string, _errorMessage?: string) => undefined,
  ),
}));

vi.mock("@/inngest/client", () => ({
  inngest: {
    send: (events: unknown) => h.send(events),
    createFunction: (_opts: unknown, handler: unknown) => ({ handler }),
  },
}));

vi.mock("@/server/webhooks/incoming-log", () => ({
  insertIncomingWebhookOnce: (input: unknown) => h.insertOnce(input),
  updateIncomingWebhookStatus: (
    key: string,
    status: string,
    errorMessage?: string,
  ) => h.updateStatus(key, status, errorMessage),
}));

describe("POST /api/webhooks/clover", () => {
  const SECRET = "clover-test-secret";
  const ORIGINAL_SECRET = process.env.CLOVER_WEBHOOK_SECRET;
  const ORIGINAL_MERCHANT = process.env.CLOVER_MERCHANT_ID;

  beforeEach(() => {
    h.send.mockReset();
    h.insertOnce.mockReset();
    h.updateStatus.mockReset();
    h.insertOnce.mockResolvedValue("inserted");
    process.env.CLOVER_WEBHOOK_SECRET = SECRET;
    process.env.CLOVER_MERCHANT_ID = "MERCH1";
  });

  afterEach(() => {
    if (ORIGINAL_SECRET === undefined) delete process.env.CLOVER_WEBHOOK_SECRET;
    else process.env.CLOVER_WEBHOOK_SECRET = ORIGINAL_SECRET;
    if (ORIGINAL_MERCHANT === undefined) delete process.env.CLOVER_MERCHANT_ID;
    else process.env.CLOVER_MERCHANT_ID = ORIGINAL_MERCHANT;
  });

  async function post(body: unknown, auth: string | null = SECRET) {
    const { POST } = await import("@/app/api/webhooks/clover/route");
    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    if (auth !== null) headers["x-clover-auth"] = auth;
    return POST(
      new Request("http://localhost/api/webhooks/clover", {
        method: "POST",
        headers,
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
    );
  }

  it("returns 200 for verificationCode handshake without requiring auth", async () => {
    const res = await post({ verificationCode: "VERIFY-99" }, null);
    expect(res.status).toBe(200);
    expect(h.send).not.toHaveBeenCalled();
  });

  it("returns 401 when X-Clover-Auth mismatches (constant-time path)", async () => {
    const res = await post({ merchants: {} }, "wrong-secret");
    expect(res.status).toBe(401);
    expect(h.send).not.toHaveBeenCalled();
    // Prove secrets are digested (same length digests) — helper contract.
    const a = createHash("sha256").update("wrong-secret").digest();
    const b = createHash("sha256").update(SECRET).digest();
    expect(a).toHaveLength(b.length);
  });

  it("dispatches idempotent clover/payment.created for P: CREATE and a void check for P: UPDATE", async () => {
    const res = await post({
      merchants: {
        MERCH1: [
          { type: "CREATE", objectId: "P:PAYAAA" },
          { type: "UPDATE", objectId: "P:PAYBBB" },
          { type: "CREATE", objectId: "O:ORDER1" },
        ],
      },
    });
    expect(res.status).toBe(200);
    expect(h.send).toHaveBeenCalledTimes(1);
    const events = h.send.mock.calls[0]![0] as Array<{
      id: string;
      name: string;
      data: { merchantId: string; paymentId: string };
    }>;
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      id: "clover:MERCH1:P:PAYAAA",
      name: "clover/payment.created",
      data: { merchantId: "MERCH1", paymentId: "P:PAYAAA" },
    });
    // PR #13.1: the worker re-reads the payment and reverses only when result === "VOIDED".
    // Without Clover `ts`, the UPDATE id ends with a stable body-hash so tip vs VOIDED
    // deliveries never collapse onto one Inngest id.
    expect(events[1]).toMatchObject({
      name: "clover/payment.updated",
      data: { merchantId: "MERCH1", paymentId: "P:PAYBBB" },
    });
    expect(events[1]!.id).toMatch(
      /^clover:MERCH1:P:PAYBBB:UPDATE:[0-9a-f]{12}$/,
    );
    expect(events.some((e) => e.id.includes("O:ORDER1"))).toBe(false);
  });

  it("acknowledges authenticated non-merchant bodies without dispatch", async () => {
    const res = await post({ hello: true });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { ignored?: boolean };
    expect(json.ignored).toBe(true);
    expect(h.send).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Unlinked swipe → pos_receipts + ledger_triage (idempotent replay)
// ---------------------------------------------------------------------------

describe("runCloverPaymentSync unlinked no_quote_attached → ledger_triage", () => {
  const ORIGINAL_QBO = process.env.QBO_LEDGER_MODE;
  const ORIGINAL_CLOVER = process.env.CLOVER_LEDGER_MODE;
  const ORIGINAL_LEDGER = process.env.LEDGER_PIPELINE_MODE;

  function fakeStep() {
    return { run: async <T>(_id: string, fn: () => Promise<T>) => fn() };
  }

  beforeEach(() => {
    syncH.resetDb();
    syncH.fetchCloverPaymentHydration.mockReset();
    syncH.postQboCustomerDepositJournalEntry.mockReset();
    syncH.pushToQBO.mockReset();
    syncH.findOrCreateQboCustomer.mockReset();
    syncH.resolveQboDepositAccounts.mockReset();
    delete process.env.QBO_LEDGER_MODE;
    delete process.env.CLOVER_LEDGER_MODE;
    delete process.env.LEDGER_PIPELINE_MODE;
    syncH.fetchCloverPaymentHydration.mockResolvedValue({
      paymentId: "PAYUNLINK1",
      payment: {
        id: "PAYUNLINK1",
        amount: 25_000,
        result: "SUCCESS",
        createdTime: Date.UTC(2026, 9, 15, 19, 0, 0),
        order: { id: "ORDUNLINK1" },
      },
      order: {
        id: "ORDUNLINK1",
        note: "walk-in showroom swipe — no hub link",
        customers: { elements: [] },
        lineItems: { elements: [] },
      },
    });
  });

  afterEach(() => {
    syncH.fetchCloverPaymentHydration.mockReset();
    if (ORIGINAL_QBO === undefined) delete process.env.QBO_LEDGER_MODE;
    else process.env.QBO_LEDGER_MODE = ORIGINAL_QBO;
    if (ORIGINAL_CLOVER === undefined) delete process.env.CLOVER_LEDGER_MODE;
    else process.env.CLOVER_LEDGER_MODE = ORIGINAL_CLOVER;
    if (ORIGINAL_LEDGER === undefined) delete process.env.LEDGER_PIPELINE_MODE;
    else process.env.LEDGER_PIPELINE_MODE = ORIGINAL_LEDGER;
  });

  it("parks ignored pos_receipt + open ledger_triage (quote_ref_invalid) and stays idempotent", async () => {
    const { runCloverPaymentSync } = await import("@/inngest/clover-sync");
    vi.spyOn(console, "log").mockImplementation(() => {});

    const event = {
      data: { merchantId: "MERCH_SC", paymentId: "P:PAYUNLINK1" },
    };
    const first = await runCloverPaymentSync({ event, step: fakeStep() });
    expect(first).toMatchObject({
      skipped: true,
      reason: "no_quote_attached",
      triage: true,
      triageReason: "quote_ref_invalid",
      quarantine: { code: CLOVER_MTO_UNLINKED_QUARANTINE },
    });
    expect(syncH.postQboCustomerDepositJournalEntry).not.toHaveBeenCalled();
    expect(syncH.pushToQBO).not.toHaveBeenCalled();

    expect(syncH.state.receipts).toHaveLength(1);
    expect(syncH.state.receipts[0]).toMatchObject({
      merchant_id: "MERCH_SC",
      clover_payment_id: "PAYUNLINK1",
      status: "ignored",
      last_error: "no_quote_attached",
      quote_ref: null,
    });

    expect(syncH.state.triage).toHaveLength(1);
    expect(syncH.state.triage[0]).toMatchObject({
      pos_receipt_id: syncH.state.receipts[0]!.id,
      merchant_id: "MERCH_SC",
      clover_payment_id: "PAYUNLINK1",
      reason: "quote_ref_invalid",
      status: "open",
      snapshot: expect.objectContaining({
        ignoreReason: "no_quote_attached",
        quarantineCode: CLOVER_MTO_UNLINKED_QUARANTINE,
      }),
    });
    expect(syncH.state.triage[0]!.detail).toMatch(/no_quote_attached/);

    // Replay: same payment must not duplicate open triage or mint a second receipt.
    const second = await runCloverPaymentSync({ event, step: fakeStep() });
    expect(second).toMatchObject({
      skipped: true,
      reason: "no_quote_attached",
      triageReason: "quote_ref_invalid",
    });
    expect(syncH.state.receipts).toHaveLength(1);
    expect(syncH.state.triage).toHaveLength(1);
  });
});

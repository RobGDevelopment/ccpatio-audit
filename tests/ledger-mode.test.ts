import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pushToQBO = vi.fn();
const postQboCustomerDepositJournalEntry = vi.fn();
const findOrCreateQboCustomer = vi.fn();
const resolveQboDepositAccounts = vi.fn();
const fetchCloverPaymentHydration = vi.fn();

vi.mock("@/server/integrations/qbo/client", () => ({
  pushToQBO: (...args: unknown[]) => pushToQBO(...args),
  postQboCustomerDepositJournalEntry: (...args: unknown[]) =>
    postQboCustomerDepositJournalEntry(...args),
  findOrCreateQboCustomer: (...args: unknown[]) => findOrCreateQboCustomer(...args),
  resolveQboDepositAccounts: (...args: unknown[]) => resolveQboDepositAccounts(...args),
  // PR #13.1 three-layer poster: Layer 2 finds no prior DocNumber, Layer 3 has no 6140 to adopt.
  findQboJournalEntryByDocNumbers: async () => null,
  recoverQboDuplicateDocNumber: async () => null,
}));
vi.mock("@/server/integrations/clover/client", () => ({
  fetchCloverPaymentHydration: (...args: unknown[]) => fetchCloverPaymentHydration(...args),
  fetchCloverOrder: async (...args: unknown[]) =>
    (await fetchCloverPaymentHydration(...args)).order,
}));
vi.mock("@/server/db/client", () => ({
  getDb: () => ({
    select: () => ({
      from: () => ({
        where: () => {
          const rows: unknown[] = [];
          const thenable = Promise.resolve(rows) as Promise<unknown[]> & {
            limit: (n: number) => Promise<unknown[]>;
          };
          thenable.limit = async () => rows;
          return thenable;
        },
      }),
    }),
    insert: () => ({
      values: () => {
        const chain = {
          onConflictDoNothing: () => chain,
          onConflictDoUpdate: () => chain,
          returning: async () => [] as Array<{ id: string }>,
          then: undefined as unknown,
        };
        // Allow `await insert().values().onConflictDoNothing()` without returning().
        (chain as { then?: unknown }).then = (
          resolve: (v: unknown) => unknown,
          reject?: (e: unknown) => unknown,
        ) => Promise.resolve(undefined).then(resolve, reject);
        return chain;
      },
    }),
    // Layer 1 advisory lock: `pg_advisory_xact_lock` runs on a transaction.
    transaction: async <T,>(fn: (tx: { execute: () => Promise<void> }) => Promise<T>) =>
      fn({ execute: async () => undefined }),
  }),
}));
vi.mock("@/inngest/client", () => ({
  inngest: { createFunction: (_opts: unknown, handler: unknown) => ({ handler }) },
}));

import {
  canMutateLedger,
  canPostToQbo,
  getLedgerMode,
  getLedgerPipelineMode,
} from "@/server/pipeline/ledger-mode";
import { runCloverPaymentSync } from "@/inngest/clover-sync";
import { canMutateKatanaOrders, getOrderPipelineMode } from "@/server/pipeline/mode";
import { coreEnvSchema } from "@/env";

const ORIGINAL = process.env.LEDGER_PIPELINE_MODE;
const ORIGINAL_ORDER = process.env.ORDER_PIPELINE_MODE;

function fakeStep() {
  return { run: async <T,>(_id: string, fn: () => Promise<T>) => fn() };
}

const event = { data: { merchantId: "M1", paymentId: "P:123" } };

function mtoHydration(overrides?: {
  note?: string;
  email?: string;
  amount?: number;
}) {
  return {
    paymentId: "123",
    payment: {
      id: "123",
      amount: overrides?.amount ?? 50_000,
      result: "SUCCESS",
      createdTime: Date.UTC(2026, 9, 15, 19, 0, 0),
      order: { id: "ORD1" },
    },
    order: {
      id: "ORD1",
      note: overrides?.note ?? "GHL-opp_showroom1 DEPOSIT",
      customers: {
        elements: [
          {
            emailAddresses: {
              elements: [{ emailAddress: overrides?.email ?? "buyer@example.com" }],
            },
          },
        ],
      },
      lineItems: { elements: [{ id: "ITEM1", name: "Cushion", price: 25000, unitQty: 2 }] },
    },
  };
}

beforeEach(() => {
  pushToQBO.mockReset();
  postQboCustomerDepositJournalEntry.mockReset();
  findOrCreateQboCustomer.mockReset();
  resolveQboDepositAccounts.mockReset();
  fetchCloverPaymentHydration.mockReset();
  fetchCloverPaymentHydration.mockResolvedValue(mtoHydration());
  postQboCustomerDepositJournalEntry.mockResolvedValue({
    journalEntryId: "88",
    docNumber: null,
  });
  findOrCreateQboCustomer.mockResolvedValue({ id: "58", displayName: "buyer@example.com" });
  resolveQboDepositAccounts.mockResolvedValue({
    clearingAccountId: "41",
    customerDepositsAccountId: "77",
    clearingAccountName: "env",
    customerDepositsAccountName: "env",
  });
  process.env.QBO_GATEWAY_CLEARING_ACCOUNT_ID = "41";
  process.env.QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID = "77";
});

afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.LEDGER_PIPELINE_MODE;
  else process.env.LEDGER_PIPELINE_MODE = ORIGINAL;
  if (ORIGINAL_ORDER === undefined) delete process.env.ORDER_PIPELINE_MODE;
  else process.env.ORDER_PIPELINE_MODE = ORIGINAL_ORDER;
  vi.restoreAllMocks();
});

describe("getOrderPipelineMode (fail closed; Woo/GHL order gate)", () => {
  it("defaults to log when unset", () => {
    delete process.env.ORDER_PIPELINE_MODE;
    expect(getOrderPipelineMode()).toBe("log");
    expect(canMutateKatanaOrders()).toBe(false);
  });

  it.each([
    ["live", "live"],
    ["LIVE", "live"],
    [" LIVE ", "live"],
    [" live ", "live"],
    ["Live", "live"],
    ["\tLIVE\n", "live"],
    ["approve", "approve"],
    [" Approve ", "approve"],
    ["log", "log"],
    ["", "log"],
    ["   ", "log"],
    ["garbage", "log"],
    ["liv", "log"],
    ["live!", "log"],
    ["true", "log"],
    ["1", "log"],
    ["live live", "log"],
  ])("resolves %j -> %s and only live may mutate Katana", (raw, expected) => {
    process.env.ORDER_PIPELINE_MODE = raw;
    expect(getOrderPipelineMode()).toBe(expected);
    expect(canMutateKatanaOrders()).toBe(expected === "live");
  });
});

describe("getLedgerPipelineMode (fail closed)", () => {
  it("defaults to log when unset", () => {
    delete process.env.LEDGER_PIPELINE_MODE;
    expect(getLedgerPipelineMode()).toBe("log");
  });

  it.each([
    ["live", "live"],
    ["LIVE", "live"],
    [" live ", "live"],
    ["Live", "live"],
    ["\tLIVE\n", "live"],
    ["log", "log"],
    ["LOG", "log"],
    ["", "log"],
    ["   ", "log"],
    ["garbage", "log"],
    ["approve", "log"],
    ["liv", "log"],
    ["live!", "log"],
    ["true", "log"],
    ["1", "log"],
    ["lve", "log"],
    ["live live", "log"],
  ])("resolves %j -> %s", (raw, expected) => {
    process.env.LEDGER_PIPELINE_MODE = raw;
    expect(getLedgerPipelineMode()).toBe(expected);
    expect(canMutateLedger()).toBe(expected === "live");
  });
});

describe("env schema", () => {
  it("defaults LEDGER_PIPELINE_MODE to log", () => {
    const parsed = coreEnvSchema.parse({ POSTGRES_URL: "postgres://x" });
    expect(parsed.LEDGER_PIPELINE_MODE).toBe("log");
  });
});

describe("clover-sync containment (ASC 606 JournalEntry — no SalesReceipt)", () => {
  const ORIGINAL_QBO = process.env.QBO_LEDGER_MODE;
  const ORIGINAL_CLOVER = process.env.CLOVER_LEDGER_MODE;
  const ORIGINAL_ORDER = process.env.ORDER_PIPELINE_MODE;
  const ORIGINAL_KILL = process.env.QBO_LEDGER_KILL_SWITCH;

  function isolateLegacyLedgerEnv() {
    // Lane flags / the order master from .env.local must not shadow these cases.
    delete process.env.QBO_LEDGER_MODE;
    delete process.env.CLOVER_LEDGER_MODE;
    delete process.env.ORDER_PIPELINE_MODE;
    delete process.env.QBO_LEDGER_KILL_SWITCH;
  }

  afterEach(() => {
    for (const [name, value] of [
      ["QBO_LEDGER_MODE", ORIGINAL_QBO],
      ["CLOVER_LEDGER_MODE", ORIGINAL_CLOVER],
      ["ORDER_PIPELINE_MODE", ORIGINAL_ORDER],
      ["QBO_LEDGER_KILL_SWITCH", ORIGINAL_KILL],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it("log mode (unset) never posts QBO and returns a JournalEntry dry-run", async () => {
    isolateLegacyLedgerEnv();
    delete process.env.LEDGER_PIPELINE_MODE;
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const result = await runCloverPaymentSync({ event, step: fakeStep() });

    expect(pushToQBO).toHaveBeenCalledTimes(0);
    expect(postQboCustomerDepositJournalEntry).toHaveBeenCalledTimes(0);
    expect(result).toMatchObject({
      success: true,
      dryRun: true,
      mode: "log",
      docType: "JournalEntry",
      paymentLeg: "deposit",
    });
    expect(result).toHaveProperty("qboPayload");
    const payload = (result as { qboPayload: { docType: string; body: { Line: unknown[] } } })
      .qboPayload;
    expect(payload.docType).toBe("JournalEntry");
    expect(payload.body.Line).toHaveLength(2);
    const logged = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).toContain("P:123");
    expect(logged).toContain("ledger-containment");
    expect(logged).toContain("JournalEntry");
  });

  it.each(["log", "garbage", "", "approve", "liv"])(
    "mode %j never posts Customer Deposit JE",
    async (raw) => {
      isolateLegacyLedgerEnv();
      process.env.LEDGER_PIPELINE_MODE = raw;
      vi.spyOn(console, "log").mockImplementation(() => {});
      const result = await runCloverPaymentSync({ event, step: fakeStep() });
      expect(pushToQBO).toHaveBeenCalledTimes(0);
      expect(postQboCustomerDepositJournalEntry).toHaveBeenCalledTimes(0);
      expect(result).toMatchObject({ dryRun: true, mode: "log", docType: "JournalEntry" });
    },
  );

  it("legacy LEDGER_PIPELINE_MODE=live alone never posts: ORDER_PIPELINE_MODE is the master (PR #13.1)", async () => {
    isolateLegacyLedgerEnv();
    process.env.LEDGER_PIPELINE_MODE = "live";
    vi.spyOn(console, "log").mockImplementation(() => {});
    const result = await runCloverPaymentSync({ event, step: fakeStep() });
    expect(postQboCustomerDepositJournalEntry).toHaveBeenCalledTimes(0);
    expect(result).toMatchObject({ dryRun: true, docType: "JournalEntry" });
  });

  it.each(["live", " LIVE ", "Live"])(
    "ORDER_PIPELINE_MODE %j posts Customer Deposit JournalEntry exactly once (never SalesReceipt)",
    async (raw) => {
      isolateLegacyLedgerEnv();
      process.env.ORDER_PIPELINE_MODE = raw;
      process.env.LEDGER_PIPELINE_MODE = raw;
      // Live Clover posts need their own clearing, distinct from the Stripe/gateway one (41).
      vi.stubEnv("QBO_CLOVER_CLEARING_ACCOUNT_ID", "44");
      const result = await runCloverPaymentSync({ event, step: fakeStep() });
      expect(pushToQBO).toHaveBeenCalledTimes(0);
      expect(postQboCustomerDepositJournalEntry).toHaveBeenCalledTimes(1);
      expect(postQboCustomerDepositJournalEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          Line: expect.any(Array),
          PrivateNote: expect.stringContaining("Customer deposit"),
        }),
        expect.objectContaining({ requestId: expect.any(String) }),
      );
      expect(result).toMatchObject({
        success: true,
        dryRun: false,
        mode: "live",
        docType: "JournalEntry",
        paymentLeg: "deposit",
      });
    },
  );

  it("quarantines unlinked showroom swipes (no GHL quote) without QBO post", async () => {
    isolateLegacyLedgerEnv();
    delete process.env.LEDGER_PIPELINE_MODE;
    fetchCloverPaymentHydration.mockResolvedValue(mtoHydration({ note: "walk-in no hub link" }));
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const result = await runCloverPaymentSync({ event, step: fakeStep() });
    expect(postQboCustomerDepositJournalEntry).toHaveBeenCalledTimes(0);
    expect(result).toMatchObject({
      skipped: true,
      reason: "no_quote_attached",
      triage: true,
      triageReason: "quote_ref_invalid",
      quarantine: { code: "clover_mto_unlinked_no_quote" },
    });
    expect(logSpy.mock.calls.map((c) => String(c[0])).join("\n")).toContain("clover-mto-quarantine");
  });

  it("classifies FINAL BALANCE linked swipe as final_balance leg in log mode", async () => {
    isolateLegacyLedgerEnv();
    delete process.env.LEDGER_PIPELINE_MODE;
    fetchCloverPaymentHydration.mockResolvedValue(
      mtoHydration({ note: "GHL-opp_showroom1 FINAL BALANCE" }),
    );
    vi.spyOn(console, "log").mockImplementation(() => {});
    const result = await runCloverPaymentSync({ event, step: fakeStep() });
    expect(postQboCustomerDepositJournalEntry).toHaveBeenCalledTimes(0);
    expect(result).toMatchObject({
      dryRun: true,
      paymentLeg: "final_balance",
      docType: "JournalEntry",
    });
  });
});

describe("pushToQBO defense in depth", () => {
  it("refuses to POST in log mode even when called directly", async () => {
    vi.doUnmock("@/server/integrations/qbo/client");
    vi.resetModules();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    delete process.env.LEDGER_PIPELINE_MODE;
    const real = await vi.importActual<typeof import("@/server/integrations/qbo/client")>(
      "@/server/integrations/qbo/client",
    );
    await expect(real.pushToQBO({ Line: [] })).rejects.toThrow(/fail-closed ledger containment/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("refuses to POST in live mode when QBO_GATEWAY_CLEARING_ACCOUNT_ID is unset or non-numeric (QA-R6-05)", async () => {
    const prevClearing = process.env.QBO_GATEWAY_CLEARING_ACCOUNT_ID;
    const prevQbo = process.env.QBO_LEDGER_MODE;
    const prevClover = process.env.CLOVER_LEDGER_MODE;
    const prevOrder = process.env.ORDER_PIPELINE_MODE;
    const prevKill = process.env.QBO_LEDGER_KILL_SWITCH;
    try {
      vi.doUnmock("@/server/integrations/qbo/client");
      vi.resetModules();
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      process.env.ORDER_PIPELINE_MODE = "live";
      delete process.env.QBO_LEDGER_KILL_SWITCH;
      process.env.QBO_LEDGER_MODE = "live";
      process.env.CLOVER_LEDGER_MODE = "live";
      delete process.env.QBO_GATEWAY_CLEARING_ACCOUNT_ID;
      const real = await vi.importActual<typeof import("@/server/integrations/qbo/client")>(
        "@/server/integrations/qbo/client",
      );
      await expect(real.pushToQBO({ Line: [] })).rejects.toThrow(real.QboConfigError);
      process.env.QBO_GATEWAY_CLEARING_ACCOUNT_ID = "abc";
      await expect(real.pushToQBO({ Line: [] })).rejects.toThrow(real.QboConfigError);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      if (prevClearing === undefined) delete process.env.QBO_GATEWAY_CLEARING_ACCOUNT_ID;
      else process.env.QBO_GATEWAY_CLEARING_ACCOUNT_ID = prevClearing;
      if (prevQbo === undefined) delete process.env.QBO_LEDGER_MODE;
      else process.env.QBO_LEDGER_MODE = prevQbo;
      if (prevClover === undefined) delete process.env.CLOVER_LEDGER_MODE;
      else process.env.CLOVER_LEDGER_MODE = prevClover;
      if (prevOrder === undefined) delete process.env.ORDER_PIPELINE_MODE;
      else process.env.ORDER_PIPELINE_MODE = prevOrder;
      if (prevKill === undefined) delete process.env.QBO_LEDGER_KILL_SWITCH;
      else process.env.QBO_LEDGER_KILL_SWITCH = prevKill;
    }
  });
});

describe("per-lane ledger modes (QA-I-03)", () => {
  it("WOO_LEDGER_MODE never falls back to legacy LEDGER_PIPELINE_MODE=live", () => {
    expect(
      getLedgerMode("woo", {
        LEDGER_PIPELINE_MODE: "live",
      }),
    ).toBe("log");
    expect(
      getLedgerMode("woo", {
        LEDGER_PIPELINE_MODE: "live",
        WOO_LEDGER_MODE: "  LIVE  ",
      }),
    ).toBe("live");
  });

  it("QBO_LEDGER_MODE and CLOVER_LEDGER_MODE fall back to LEDGER_PIPELINE_MODE when unset or blank", () => {
    expect(getLedgerMode("qbo", { LEDGER_PIPELINE_MODE: "live" })).toBe("live");
    expect(getLedgerMode("qbo", { QBO_LEDGER_MODE: "   ", LEDGER_PIPELINE_MODE: "live" })).toBe(
      "live",
    );
    expect(getLedgerMode("clover", { LEDGER_PIPELINE_MODE: "live" })).toBe("live");
  });

  it("ORDER_PIPELINE_MODE is the single POST master; QBO_LEDGER_KILL_SWITCH is the kill switch (PR #13.1)", () => {
    // Lane flags alone (the pre-#13.1 dual gate) never open a QBO POST.
    expect(canPostToQbo("clover", { CLOVER_LEDGER_MODE: "live", QBO_LEDGER_MODE: "live" })).toBe(false);
    expect(canPostToQbo("qbo", { QBO_LEDGER_MODE: "live" })).toBe(false);
    expect(
      canPostToQbo("clover", { ORDER_PIPELINE_MODE: "approve", CLOVER_LEDGER_MODE: "live", QBO_LEDGER_MODE: "live" }),
    ).toBe(false);
    // The live master opens every lane; legacy lane flags are irrelevant.
    expect(canPostToQbo("clover", { ORDER_PIPELINE_MODE: "live", CLOVER_LEDGER_MODE: "log", QBO_LEDGER_MODE: "log" })).toBe(true);
    expect(canPostToQbo("qbo", { ORDER_PIPELINE_MODE: "live" })).toBe(true);
    // The kill switch closes every lane even under the live master.
    for (const lane of ["qbo", "clover", "woo"] as const) {
      expect(canPostToQbo(lane, { ORDER_PIPELINE_MODE: "live", QBO_LEDGER_KILL_SWITCH: "true" })).toBe(false);
    }
  });

  it.each(["garbage", "1", "true", "approve", "liv", "live!"])(
    "garbage lane value %j fails closed to log even when legacy is live",
    (raw) => {
      expect(
        getLedgerMode("qbo", {
          QBO_LEDGER_MODE: raw,
          LEDGER_PIPELINE_MODE: "live",
        }),
      ).toBe("log");
      expect(
        getLedgerMode("clover", {
          CLOVER_LEDGER_MODE: raw,
          LEDGER_PIPELINE_MODE: "live",
        }),
      ).toBe("log");
      expect(
        getLedgerMode("woo", {
          WOO_LEDGER_MODE: raw,
          LEDGER_PIPELINE_MODE: "live",
        }),
      ).toBe("log");
    },
  );
});

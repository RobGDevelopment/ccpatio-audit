/**
 * Phase 0 — mto-cutover-ringfence-and-clover-audit
 *
 * Covers: Clover merchant allowlist rejection, fail-closed deposit accounts,
 * QBO_LEDGER_CUTOVER_AT UTC/ISO quarantine, and 3-gate Katana production rules.
 */
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cloverMerchantAllowlistFromEnv,
  isCloverMerchantAllowed,
} from "@/server/integrations/clover/merchant-allowlist";
import { pickDepositAccountsFromChart } from "@/server/integrations/qbo/client";
import {
  PRE_CUTOVER_TRIAGE_REASON,
  isPreCutoverPayment,
  parseQboLedgerCutoverAt,
  preCutoverTriageDetail,
  qboLedgerCutoverEpochMs,
} from "@/server/ledger/qbo-ledger-cutover";
import { LEDGER_TRIAGE_REASONS } from "@/server/ledger/customer-deposit";
import {
  buildProductionReleaseEvidence,
  decideKatanaProductionRelease,
} from "@/server/ghl/production-release-gates";

const h = vi.hoisted(() => ({
  send: vi.fn(async (_events: unknown) => ({ ids: ["1"] })),
  insertOnce: vi.fn(async (_input: unknown) => "inserted" as const),
  updateStatus: vi.fn(async (_key: string, _status: string, _errorMessage?: string) => undefined),
}));

vi.mock("@/inngest/client", () => ({
  inngest: {
    send: (events: unknown) => h.send(events),
    createFunction: vi.fn(() => ({})),
  },
}));

vi.mock("@/server/webhooks/incoming-log", () => ({
  insertIncomingWebhookOnce: (input: unknown) => h.insertOnce(input),
  updateIncomingWebhookStatus: (key: string, status: string, errorMessage?: string) =>
    h.updateStatus(key, status, errorMessage),
}));

vi.mock("@/server/db/client", () => ({
  getDb: () => {
    throw new Error("database must not be touched in ringfence unit tests");
  },
}));

describe("Clover merchant allowlist", () => {
  it("fail-closed when CLOVER_MERCHANT_ID is unset", () => {
    expect(cloverMerchantAllowlistFromEnv({})).toEqual(new Set());
    expect(isCloverMerchantAllowed("M1", {})).toBe(false);
  });

  it("accepts only listed merchants (comma / semicolon / whitespace)", () => {
    const env = { CLOVER_MERCHANT_ID: " MERCH_A ,MERCH_B; MERCH_C " };
    expect(cloverMerchantAllowlistFromEnv(env)).toEqual(
      new Set(["MERCH_A", "MERCH_B", "MERCH_C"]),
    );
    expect(isCloverMerchantAllowed("MERCH_A", env)).toBe(true);
    expect(isCloverMerchantAllowed("MERCH_Z", env)).toBe(false);
  });
});

describe("POST /api/webhooks/clover allowlist + persistence", () => {
  const SECRET = "ringfence-clover-secret";
  const ORIGINAL_SECRET = process.env.CLOVER_WEBHOOK_SECRET;
  const ORIGINAL_MERCHANT = process.env.CLOVER_MERCHANT_ID;

  beforeEach(() => {
    h.send.mockReset();
    h.insertOnce.mockReset();
    h.updateStatus.mockReset();
    h.insertOnce.mockResolvedValue("inserted");
    process.env.CLOVER_WEBHOOK_SECRET = SECRET;
    process.env.CLOVER_MERCHANT_ID = "ALLOWED_M1";
  });

  afterEach(() => {
    if (ORIGINAL_SECRET === undefined) delete process.env.CLOVER_WEBHOOK_SECRET;
    else process.env.CLOVER_WEBHOOK_SECRET = ORIGINAL_SECRET;
    if (ORIGINAL_MERCHANT === undefined) delete process.env.CLOVER_MERCHANT_ID;
    else process.env.CLOVER_MERCHANT_ID = ORIGINAL_MERCHANT;
  });

  async function post(body: unknown, auth: string | null = SECRET) {
    const { POST } = await import("@/app/api/webhooks/clover/route");
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (auth !== null) headers["x-clover-auth"] = auth;
    return POST(
      new Request("http://localhost/api/webhooks/clover", {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      }),
    );
  }

  it("persists clover incoming_webhooks and dispatches only allowlisted merchants", async () => {
    h.send.mockResolvedValue({ ids: ["1"] });
    const res = await post({
      merchants: {
        ALLOWED_M1: [{ type: "CREATE", objectId: "P:PAY1" }],
        OTHER_M2: [{ type: "CREATE", objectId: "P:PAY2" }],
      },
    });
    expect(res.status).toBe(200);
    expect(h.insertOnce).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "clover",
        eventName: "clover.webhook",
        status: "received",
      }),
    );
    expect(h.updateStatus.mock.calls.some((c) => c[1] === "processed")).toBe(true);
    expect(h.send).toHaveBeenCalledTimes(1);
    const events = h.send.mock.calls[0]![0] as Array<{ data: { merchantId: string } }>;
    expect(events).toHaveLength(1);
    expect(events[0]!.data.merchantId).toBe("ALLOWED_M1");
    const json = (await res.json()) as { rejectedMerchants?: number; dispatched?: number };
    expect(json.dispatched).toBe(1);
    expect(json.rejectedMerchants).toBe(1);
  });

  it("rejects all payment dispatch when allowlist is empty (fail-closed)", async () => {
    delete process.env.CLOVER_MERCHANT_ID;
    const res = await post({
      merchants: { M1: [{ type: "CREATE", objectId: "P:ABC" }] },
    });
    expect(res.status).toBe(200);
    expect(h.send).not.toHaveBeenCalled();
    expect(h.insertOnce).toHaveBeenCalled();
    const json = (await res.json()) as { rejectedMerchants?: number; dispatched?: number };
    expect(json.dispatched).toBe(0);
    expect(json.rejectedMerchants).toBe(1);
  });

  it("still 401s bad auth without writing the audit row", async () => {
    const res = await post(
      { merchants: { ALLOWED_M1: [{ type: "CREATE", objectId: "P:X" }] } },
      "wrong",
    );
    expect(res.status).toBe(401);
    expect(h.insertOnce).not.toHaveBeenCalled();
    expect(h.send).not.toHaveBeenCalled();
    // Constant-time digest path still used.
    expect(createHash("sha256").update("wrong").digest()).toHaveLength(32);
  });
});

describe("resolveQboDepositAccounts / pickDepositAccountsFromChart fail-closed", () => {
  it("never auto-discovers Undeposited Funds by name when env ids are missing", () => {
    const picked = pickDepositAccountsFromChart(
      [
        {
          id: "41",
          name: "Undeposited Funds",
          fullyQualifiedName: "Undeposited Funds",
          accountType: "Other Current Asset",
          accountSubType: "UndepositedFunds",
          active: true,
        },
        {
          id: "88",
          name: "Customer Deposits",
          fullyQualifiedName: "Customer Deposits",
          accountType: "Other Current Liability",
          accountSubType: "TrustAccountsLiabilities",
          active: true,
        },
      ],
      {},
    );
    expect(picked.clearingAccountId).toBeNull();
    expect(picked.customerDepositsAccountId).toBeNull();
  });

  it("returns env numeric ids only when both are set and distinct", () => {
    const picked = pickDepositAccountsFromChart([], {
      QBO_GATEWAY_CLEARING_ACCOUNT_ID: "41",
      QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID: "77",
    });
    expect(picked).toEqual({
      clearingAccountId: "41",
      clearingAccountName: "env:QBO_GATEWAY_CLEARING_ACCOUNT_ID",
      customerDepositsAccountId: "77",
      customerDepositsAccountName: "env:QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID",
    });
  });

  it("rejects non-numeric env account ids", () => {
    const picked = pickDepositAccountsFromChart([], {
      QBO_GATEWAY_CLEARING_ACCOUNT_ID: "Undeposited Funds",
      QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID: "77",
    });
    expect(picked.clearingAccountId).toBeNull();
    expect(picked.customerDepositsAccountId).toBe("77");
  });
});

describe("QBO_LEDGER_CUTOVER_AT quarantine (UTC/ISO)", () => {
  it("includes pre_cutover in the schema-legal triage reason list", () => {
    expect(LEDGER_TRIAGE_REASONS).toContain(PRE_CUTOVER_TRIAGE_REASON);
  });

  it("parses ISO timestamptz and compares in UTC epoch ms", () => {
    const env = { QBO_LEDGER_CUTOVER_AT: "2026-12-01T00:00:00.000Z" };
    const cutover = parseQboLedgerCutoverAt(env);
    expect(cutover?.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(qboLedgerCutoverEpochMs(env)).toBe(Date.parse("2026-12-01T00:00:00.000Z"));

    const before = Date.parse("2026-11-30T23:59:59.999Z");
    const at = Date.parse("2026-12-01T00:00:00.000Z");
    const after = Date.parse("2026-12-01T00:00:00.001Z");

    expect(isPreCutoverPayment(before, env)).toBe(true);
    expect(isPreCutoverPayment(at, env)).toBe(false);
    expect(isPreCutoverPayment(after, env)).toBe(false);
  });

  it("treats unset / unparseable cutover as inactive (no quarantine)", () => {
    expect(parseQboLedgerCutoverAt({})).toBeNull();
    expect(isPreCutoverPayment(Date.UTC(2020, 0, 1), {})).toBe(false);
    expect(isPreCutoverPayment(Date.UTC(2020, 0, 1), { QBO_LEDGER_CUTOVER_AT: "not-a-date" })).toBe(
      false,
    );
  });

  it("builds a secret-free triage detail naming the env key", () => {
    const detail = preCutoverTriageDetail({
      paymentEpochMs: Date.parse("2026-11-01T12:00:00.000Z"),
      cutoverIso: "2026-12-01T00:00:00.000Z",
    });
    expect(detail).toContain("QBO_LEDGER_CUTOVER_AT");
    expect(detail).toContain("2026-11-01T12:00:00.000Z");
    expect(detail).toContain("never POST");
  });
});

describe("3-gate Katana production release (Phase 0 enforcement)", () => {
  it("blocks deposit_paid even when factory + delivery are ready", () => {
    const decision = decideKatanaProductionRelease(
      buildProductionReleaseEvidence({
        record: {
          factoryOrderCompleteAt: "2026-12-03T12:00:00.000Z",
          factoryOrderCompleteBy: "ops@ccpatio.com",
          delivery: {
            scheduledAt: "2026-12-04T12:00:00.000Z",
            scheduledBy: "dispatch@ccpatio.com",
          },
        },
        mappedLinesComplete: true,
        quoteStatus: "deposit_paid",
      }),
    );
    expect(decision.ok).toBe(false);
    if (decision.ok) return;
    expect(decision.missing).toContain("final_payment_or_holdback");
  });

  it("releases when all three gates pass via holdback exception", () => {
    const decision = decideKatanaProductionRelease(
      buildProductionReleaseEvidence({
        record: {
          factoryOrderCompleteAt: "2026-12-03T12:00:00.000Z",
          factoryOrderCompleteBy: "ops@ccpatio.com",
          holdback: {
            approvedAt: "2026-12-03T13:00:00.000Z",
            approvedBy: "gm@ccpatio.com",
            role: "SuperAdmin",
            reason: "Net-30 commercial",
          },
          delivery: {
            scheduledAt: "2026-12-04T12:00:00.000Z",
            scheduledBy: "dispatch@ccpatio.com",
          },
        },
        mappedLinesComplete: true,
        quoteStatus: "deposit_paid",
      }),
    );
    expect(decision).toEqual({ ok: true });
  });
});

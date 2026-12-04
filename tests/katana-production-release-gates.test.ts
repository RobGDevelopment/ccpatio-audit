import { describe, expect, it } from "vitest";
import {
  buildProductionReleaseEvidence,
  decideKatanaProductionRelease,
  mappedLinesAreComplete,
  mergeProductionReleaseRecord,
  readProductionReleaseRecord,
} from "@/server/ghl/production-release-gates";

describe("mappedLinesAreComplete", () => {
  it("requires FIN + FAB + positive qty", () => {
    expect(mappedLinesAreComplete([])).toBe(false);
    expect(mappedLinesAreComplete(null)).toBe(false);
    expect(
      mappedLinesAreComplete([
        { finSku: "FIN-CHAIR", fabricSku: "FAB-CAS-WHI", quantity: 1 },
      ]),
    ).toBe(true);
    expect(
      mappedLinesAreComplete([
        { finSku: "FIN-CHAIR", fabricSku: "RAW-FOAM", quantity: 1 },
      ]),
    ).toBe(false);
  });
});

describe("decideKatanaProductionRelease (3-gate)", () => {
  it("fails closed when any gate is missing", () => {
    const none = decideKatanaProductionRelease({
      factoryOrderComplete: false,
      finalPaymentReceived: false,
      holdbackApproved: false,
      deliveryScheduled: false,
      quoteStatus: "deposit_paid",
    });
    expect(none.ok).toBe(false);
    if (none.ok) return;
    expect(none.missing).toEqual([
      "factory_order_complete",
      "final_payment_or_holdback",
      "delivery_scheduled",
    ]);
    expect(none.message).toMatch(/deposit_paid alone never releases production/);
  });

  it("never treats deposit_paid as final payment", () => {
    const evidence = buildProductionReleaseEvidence({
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
    });
    expect(evidence.finalPaymentReceived).toBe(false);
    const decision = decideKatanaProductionRelease(evidence);
    expect(decision.ok).toBe(false);
    if (decision.ok) return;
    expect(decision.missing).toContain("final_payment_or_holdback");
  });

  it("passes when paid-in-full + factory complete + delivery scheduled", () => {
    const evidence = buildProductionReleaseEvidence({
      record: {
        factoryOrderCompleteAt: "2026-12-03T12:00:00.000Z",
        factoryOrderCompleteBy: "ops@ccpatio.com",
        delivery: {
          scheduledAt: "2026-12-04T12:00:00.000Z",
          scheduledBy: "dispatch@ccpatio.com",
          stopRef: "DEL-1",
        },
      },
      mappedLinesComplete: true,
      quoteStatus: "paid",
    });
    expect(decideKatanaProductionRelease(evidence)).toEqual({ ok: true });
  });

  it("passes Gate 2 via holdback without final payment", () => {
    const evidence = buildProductionReleaseEvidence({
      record: {
        factoryOrderCompleteAt: "2026-12-03T12:00:00.000Z",
        factoryOrderCompleteBy: "ops@ccpatio.com",
        holdback: {
          approvedAt: "2026-12-03T13:00:00.000Z",
          approvedBy: "gm@ccpatio.com",
          role: "SuperAdmin",
          reason: "Net-30 commercial account",
        },
        delivery: {
          scheduledAt: "2026-12-04T12:00:00.000Z",
          scheduledBy: "dispatch@ccpatio.com",
        },
      },
      mappedLinesComplete: true,
      quoteStatus: "deposit_paid",
    });
    expect(evidence.holdbackApproved).toBe(true);
    expect(evidence.finalPaymentReceived).toBe(false);
    expect(decideKatanaProductionRelease(evidence)).toEqual({ ok: true });
  });

  it("requires explicit factoryOrderCompleteAt even with mapped lines", () => {
    const evidence = buildProductionReleaseEvidence({
      record: {
        delivery: {
          scheduledAt: "2026-12-04T12:00:00.000Z",
          scheduledBy: "dispatch@ccpatio.com",
        },
      },
      mappedLinesComplete: true,
      quoteStatus: "paid",
    });
    expect(evidence.factoryOrderComplete).toBe(false);
    const decision = decideKatanaProductionRelease(evidence);
    expect(decision.ok).toBe(false);
  });
});

describe("production release raw_payload merge", () => {
  it("preserves GHL fields while stamping Hub gates", () => {
    const merged = mergeProductionReleaseRecord(
      { opportunity: { id: "opp-1" }, stage: "Produce Factory Order" },
      {
        factoryOrderCompleteAt: "2026-12-03T12:00:00.000Z",
        factoryOrderCompleteBy: "ops@ccpatio.com",
      },
    );
    expect(merged.opportunity).toEqual({ id: "opp-1" });
    const record = readProductionReleaseRecord(merged);
    expect(record.factoryOrderCompleteAt).toBe("2026-12-03T12:00:00.000Z");
    expect(record.factoryOrderCompleteBy).toBe("ops@ccpatio.com");
  });
});

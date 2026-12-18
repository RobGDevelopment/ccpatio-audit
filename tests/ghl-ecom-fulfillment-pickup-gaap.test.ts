/**
 * Packet ghl-ecom-6 — ASC 606 pickup/ship recognition + Factory Delivery flip.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  buildRecognitionDecision,
  carrierModeForRecognition,
  planCarrierModeFlip,
  planMarkPickedUp,
  planShipRecognition,
  recognitionDocNumber,
  markEcommerceOrderPickedUp,
  flipEcommerceCarrierMode,
  recognizeEcommerceShipment,
} from "@/server/ecommerce/ecom-fulfillment-actions";
import { pickupRecognitionGate } from "@/server/ecommerce/ecom-order-stage";
import { cockpitFulfillmentActions } from "@/server/ecommerce/live-orders-cockpit";
import type { EcommerceOrderMirrorRow } from "@/server/db/schema";
import { qboAmountToCents } from "@/server/ledger/customer-deposit";

function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}

const ACCOUNTS = {
  undepositedFunds: "100",
  unearnedRevenue: "200",
  salesTaxPayable: "210",
  inventoryRawMaterials: "300",
  finishedGoodsInventory: "310",
  productSales: "400",
  shippingIncomeCarrier: "410",
  factoryDeliveryTeamIncome: "321",
  cogsMaterials: "500",
  cogsOutboundLtl: "510",
  cogsFactoryDelivery: "520",
  merchantProcessingFees: "600",
};

const GAAP_CONFIG = {
  realmId: "realm-1",
  accounts: ACCOUNTS,
  classes: { factoryDelivery: "826665" },
  seededAt: "2026-11-30T00:00:00Z",
};

function baseMirror(
  overrides: Partial<EcommerceOrderMirrorRow> = {},
): EcommerceOrderMirrorRow {
  return {
    id: "mirror-1",
    woo_order_id: "9006",
    correlation_key: "path_b:9006",
    ghl_contact_id: "contact-1",
    ghl_opportunity_id: "opp-ecom-1",
    ecommerce_stage: "qc_ready",
    promised_by: null,
    fulfillment_mode: "SCOTTSDALE_PICKUP",
    tracking_or_bol: null,
    katana_so_id: null,
    katana_mo_ids: null,
    mo_progress: null,
    line_snapshot: null,
    crm_context: null,
    ghl_stage_pushed: null,
    ghl_stage_pushed_at: null,
    needs_attention_at: null,
    created_at: new Date("2026-11-01T00:00:00Z"),
    updated_at: new Date("2026-11-01T00:00:00Z"),
    ...overrides,
  };
}

const ACTOR = {
  confirmed: true,
  ghlUserId: "user-mia",
  ghlUserEmail: "mia@ccpatio.com",
};

const AMOUNTS = {
  productRevenueCents: 100_000,
  shippingRevenueCents: 39_500,
  manufacturingCostCents: 48_910,
  qboCustomerId: "58",
};

describe("pickupRecognitionGate Solana exclusion", () => {
  it("skips Arizona QBO for Solana Beach pickup", () => {
    expect(pickupRecognitionGate("SOLANA_BEACH_PICKUP")).toEqual({
      recognize: false,
      mode: "SOLANA_BEACH_PICKUP",
      skipped: "solana_beach_separate_books",
      code: "SOLANA_BEACH_EXCLUDED",
    });
  });

  it("allows Scottsdale recognition", () => {
    expect(pickupRecognitionGate("SCOTTSDALE_PICKUP")).toEqual({
      recognize: true,
      mode: "SCOTTSDALE_PICKUP",
    });
  });
});

describe("planMarkPickedUp", () => {
  it("plans Scottsdale JE path to delivered", () => {
    const plan = planMarkPickedUp({
      fulfillmentMode: "SCOTTSDALE_PICKUP",
      ecommerceStage: "qc_ready",
      actor: ACTOR,
    });
    expect(plan).toEqual({
      action: "recognize_and_deliver",
      mode: "SCOTTSDALE_PICKUP",
      targetStage: "delivered",
      carrierModeForBuilder: "FEDEX_LTL",
    });
  });

  it("plans Solana skip path", () => {
    const plan = planMarkPickedUp({
      fulfillmentMode: "SOLANA_BEACH_PICKUP",
      ecommerceStage: "qc_ready",
      actor: ACTOR,
    });
    expect(plan.action).toBe("deliver_skip_qbo");
    if (plan.action !== "deliver_skip_qbo") return;
    expect(plan.skipped).toBe("solana_beach_separate_books");
    expect(plan.code).toBe("SOLANA_BEACH_EXCLUDED");
  });

  it("plans Phoenix Factory Will Call JE path to delivered", () => {
    const plan = planMarkPickedUp({
      fulfillmentMode: "FACTORY_WILL_CALL_PHOENIX",
      ecommerceStage: "qc_ready",
      actor: ACTOR,
    });
    expect(plan).toEqual({
      action: "recognize_and_deliver",
      mode: "FACTORY_WILL_CALL_PHOENIX",
      targetStage: "delivered",
      carrierModeForBuilder: "FEDEX_LTL",
    });
  });

  it("requires confirm + embed actor", () => {
    expect(
      planMarkPickedUp({
        fulfillmentMode: "SCOTTSDALE_PICKUP",
        ecommerceStage: "qc_ready",
        actor: { confirmed: false, ghlUserId: "x" },
      }).action,
    ).toBe("reject");
    expect(
      planMarkPickedUp({
        fulfillmentMode: "SCOTTSDALE_PICKUP",
        ecommerceStage: "qc_ready",
        actor: { confirmed: true },
      }).action,
    ).toBe("reject");
  });
});

describe("Factory Delivery Team flip → Acct 321 / Class 826665", () => {
  it("preserves shipping cents and stamps expected QBO wiring", () => {
    const plan = planCarrierModeFlip({
      fulfillmentMode: "FEDEX_LTL",
      ecommerceStage: "qc_ready",
      nextMode: "FACTORY_DELIVERY_TEAM",
      shippingAmountCents: 39_500,
    });
    expect(plan).toEqual({
      ok: true,
      fromMode: "FEDEX_LTL",
      toMode: "FACTORY_DELIVERY_TEAM",
      shippingAmountCents: 39_500,
      expectedIncomeAcctNum: "321",
      expectedClassId: "826665",
    });
  });

  it("blocks flip after dispatch", () => {
    const plan = planCarrierModeFlip({
      fulfillmentMode: "FEDEX_LTL",
      ecommerceStage: "dispatched",
      nextMode: "FACTORY_DELIVERY_TEAM",
      shippingAmountCents: 1000,
    });
    expect(plan).toEqual({ ok: false, reason: "already_dispatched_or_later" });
  });

  it("routes recognition credits to factoryDeliveryTeamIncome + ClassRef 826665", () => {
    const decision = buildRecognitionDecision({
      wooOrderId: "9006",
      sagaKey: "path_b:9006",
      txnDate: "2026-11-30",
      note: "Factory Delivery",
      amounts: AMOUNTS,
      carrierMode: "FACTORY_DELIVERY_TEAM",
      accounts: ACCOUNTS,
      factoryDeliveryClassId: "826665",
    });
    expect(decision.outcome).toBe("post");
    if (decision.outcome !== "post") return;
    const shipCredit = decision.body.Line.find(
      (l) =>
        l.JournalEntryLineDetail.PostingType === "Credit" &&
        l.JournalEntryLineDetail.AccountRef.value === "321",
    );
    expect(shipCredit).toBeTruthy();
    expect(qboAmountToCents(shipCredit!.Amount)).toBe(39_500);
    expect(
      (
        shipCredit!.JournalEntryLineDetail as {
          ClassRef?: { value: string };
        }
      ).ClassRef?.value,
    ).toBe("826665");
  });
});

describe("ship recognition planner", () => {
  it("plans FedEx dispatch recognition", () => {
    const plan = planShipRecognition({
      fulfillmentMode: "FEDEX_LTL",
      ecommerceStage: "qc_ready",
      targetStage: "dispatched",
      actor: ACTOR,
      amounts: AMOUNTS,
    });
    expect(plan.action).toBe("recognize");
    if (plan.action !== "recognize") return;
    expect(plan.carrierModeForBuilder).toBe("FEDEX_LTL");
    expect(plan.factoryDeliveryClassRequired).toBe(false);
  });

  it("maps pickup carrier mode for builder to FEDEX_LTL", () => {
    expect(carrierModeForRecognition("SCOTTSDALE_PICKUP")).toBe("FEDEX_LTL");
    expect(carrierModeForRecognition("FACTORY_DELIVERY_TEAM")).toBe(
      "FACTORY_DELIVERY_TEAM",
    );
  });
});

describe("orchestration with injectable deps", () => {
  it("Scottsdale pickup dry-runs recognition and advances stage", async () => {
    const mirror = baseMirror();
    let current = mirror;
    const syncSpy = vi
      .spyOn(
        await import("@/server/ecommerce/ecom-stage-sync"),
        "syncEcommerceOrderStage",
      )
      .mockResolvedValue({
        ok: true,
        mode: "log",
        dryRun: true,
        wooOrderId: "9006",
        mirrorId: mirror.id,
        stagePlan: {
          action: "advance",
          fromStage: "qc_ready",
          toStage: "delivered",
          fromRank: 4,
          toRank: 6,
        },
        hubStage: "delivered",
        ghlPush: { skipped: "log_mode" },
        sla: { breached: false, reason: "already_delivered" },
        needsAttentionTagged: false,
        moProgress: null,
      });

    const result = await markEcommerceOrderPickedUp({
      wooOrderId: "9006",
      actor: ACTOR,
      amounts: { ...AMOUNTS, shippingRevenueCents: 0 },
      deps: {
        db: {
          select: () => ({
            from: () => ({
              where: () => ({
                limit: async () => [current],
              }),
            }),
          }),
          update: () => ({
            set: (patch: Partial<EcommerceOrderMirrorRow>) => ({
              where: async () => {
                current = { ...current, ...patch };
              },
            }),
          }),
        } as never,
        loadGaapConfig: async () => GAAP_CONFIG,
        verifyOriginDeposit: async () => ({
          verified: true,
          originDepositRef: "pos_receipt:mock:je:JE-1",
          depositCents: 100_000,
        }),
        now: () => new Date("2027-01-02T18:00:00Z"),
        env: {
          QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID: ACCOUNTS.unearnedRevenue,
          DEPOSIT_RELIEF_MODE: "log",
        },
        canPost: () => false,
        getWooMode: () => "log",
        getQboMode: () => "log",
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.action).toBe("recognize_and_deliver");
    expect(result.qbo.outcome).toBe("held");
    if (result.qbo.outcome === "held") {
      expect(result.qbo.reason).toBe("log_mode");
      expect(result.qbo.message).toBe("ledger held: log_mode");
      expect(result.qbo.docNumber).toBe("DEP-REL-9006-1");
      expect(
        result.qbo.decision?.body.Line.some(
          (l) => l.JournalEntryLineDetail.AccountRef.value === ACCOUNTS.productSales,
        ),
      ).toBe(true);
    }
    expect(syncSpy).toHaveBeenCalledWith(
      expect.objectContaining({ wooOrderId: "9006", targetStage: "delivered" }),
      expect.anything(),
    );
    syncSpy.mockRestore();
  });

  it("Solana pickup never loads GAAP / posts QBO", async () => {
    const mirror = baseMirror({
      fulfillment_mode: "SOLANA_BEACH_PICKUP",
      ecommerce_stage: "qc_ready",
    });
    let current = mirror;
    const loadGaap = vi.fn(async () => GAAP_CONFIG);
    const postJe = vi.fn();

    // Mock syncEcommerceOrderStage by providing stageSync that sync uses — still hits real sync.
    // Drive via pure plan + assert orchestration path with manual stub of sync through monkeypatch.
    const { syncEcommerceOrderStage } = await import(
      "@/server/ecommerce/ecom-stage-sync"
    );
    const syncSpy = vi
      .spyOn(
        await import("@/server/ecommerce/ecom-stage-sync"),
        "syncEcommerceOrderStage",
      )
      .mockResolvedValue({
        ok: true,
        mode: "log",
        dryRun: true,
        wooOrderId: "9006",
        mirrorId: mirror.id,
        stagePlan: {
          action: "advance",
          fromStage: "qc_ready",
          toStage: "delivered",
          fromRank: 4,
          toRank: 6,
        },
        hubStage: "delivered",
        ghlPush: { skipped: "log_mode" },
        sla: { breached: false, reason: "already_delivered" },
        needsAttentionTagged: false,
        moProgress: null,
      });

    const result = await markEcommerceOrderPickedUp({
      wooOrderId: "9006",
      actor: ACTOR,
      amounts: AMOUNTS,
      deps: {
        db: {
          select: () => ({
            from: () => ({
              where: () => ({
                limit: async () => [current],
              }),
            }),
          }),
          update: () => ({
            set: (patch: Partial<EcommerceOrderMirrorRow>) => ({
              where: async () => {
                current = { ...current, ...patch };
              },
            }),
          }),
        } as never,
        loadGaapConfig: loadGaap,
        postJournalEntry: postJe,
        canPost: () => true,
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.qbo).toEqual({
      outcome: "skipped_solana",
      skipped: "solana_beach_separate_books",
      code: "SOLANA_BEACH_EXCLUDED",
    });
    expect(loadGaap).not.toHaveBeenCalled();
    expect(postJe).not.toHaveBeenCalled();
    expect(syncSpy).toHaveBeenCalled();
    syncSpy.mockRestore();
    void syncEcommerceOrderStage;
  });

  it("carrier flip persists FACTORY_DELIVERY_TEAM with preserved cents", async () => {
    const mirror = baseMirror({
      fulfillment_mode: "FEDEX_LTL",
      ecommerce_stage: "qc_ready",
    });
    let current = mirror;
    const result = await flipEcommerceCarrierMode({
      wooOrderId: "9006",
      nextMode: "FACTORY_DELIVERY_TEAM",
      shippingAmountCents: 39_500,
      actor: ACTOR,
      deps: {
        db: {
          select: () => ({
            from: () => ({
              where: () => ({
                limit: async () => [current],
              }),
            }),
          }),
          update: () => ({
            set: (patch: Partial<EcommerceOrderMirrorRow>) => ({
              where: async () => {
                current = { ...current, ...patch };
              },
            }),
          }),
        } as never,
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.toMode).toBe("FACTORY_DELIVERY_TEAM");
    expect(result.plan.shippingAmountCents).toBe(39_500);
    expect(result.plan.expectedIncomeAcctNum).toBe("321");
    expect(result.plan.expectedClassId).toBe("826665");
    expect(current.fulfillment_mode).toBe("FACTORY_DELIVERY_TEAM");
  });

  it("Factory Delivery ship recognition uses Class 826665 in dry-run decision", async () => {
    const mirror = baseMirror({
      fulfillment_mode: "FACTORY_DELIVERY_TEAM",
      ecommerce_stage: "qc_ready",
    });
    let current = mirror;
    const syncSpy = vi
      .spyOn(
        await import("@/server/ecommerce/ecom-stage-sync"),
        "syncEcommerceOrderStage",
      )
      .mockResolvedValue({
        ok: true,
        mode: "log",
        dryRun: true,
        wooOrderId: "9006",
        mirrorId: mirror.id,
        stagePlan: {
          action: "advance",
          fromStage: "qc_ready",
          toStage: "dispatched",
          fromRank: 4,
          toRank: 5,
        },
        hubStage: "dispatched",
        ghlPush: { skipped: "log_mode" },
        sla: { breached: false, reason: "within_window" },
        needsAttentionTagged: false,
        moProgress: null,
      });

    const result = await recognizeEcommerceShipment({
      wooOrderId: "9006",
      targetStage: "dispatched",
      actor: ACTOR,
      amounts: AMOUNTS,
      deps: {
        db: {
          select: () => ({
            from: () => ({
              where: () => ({
                limit: async () => [current],
              }),
            }),
          }),
          update: () => ({
            set: (patch: Partial<EcommerceOrderMirrorRow>) => ({
              where: async () => {
                current = { ...current, ...patch };
              },
            }),
          }),
        } as never,
        loadGaapConfig: async () => GAAP_CONFIG,
        verifyOriginDeposit: async () => ({
          verified: true,
          originDepositRef: "pos_receipt:mock:je:JE-2",
          depositCents: 139_500,
        }),
        now: () => new Date("2027-01-02T18:00:00Z"),
        env: {
          QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID: ACCOUNTS.unearnedRevenue,
          DEPOSIT_RELIEF_MODE: "log",
        },
        canPost: () => false,
        getWooMode: () => "log",
        getQboMode: () => "log",
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.qbo.outcome).toBe("held");
    if (result.qbo.outcome !== "held" || !result.qbo.decision) return;
    const shipCredit = result.qbo.decision.body.Line.find(
      (l) =>
        l.JournalEntryLineDetail.PostingType === "Credit" &&
        l.JournalEntryLineDetail.AccountRef.value === "321",
    );
    expect(
      (
        shipCredit!.JournalEntryLineDetail as {
          ClassRef?: { value: string };
        }
      ).ClassRef?.value,
    ).toBe("826665");
    expect(recognitionDocNumber("9006")).toBe("ASC606-WOO-9006");
    syncSpy.mockRestore();
  });
});

describe("cockpit action flags + source guards", () => {
  it("exposes Mark Picked Up for pickup modes only", () => {
    expect(
      cockpitFulfillmentActions({
        fulfillmentMode: "SCOTTSDALE_PICKUP",
        ecommerceStage: "qc_ready",
      }).canMarkPickedUp,
    ).toBe(true);
    expect(
      cockpitFulfillmentActions({
        fulfillmentMode: "FACTORY_WILL_CALL_PHOENIX",
        ecommerceStage: "qc_ready",
      }).canMarkPickedUp,
    ).toBe(true);
    expect(
      cockpitFulfillmentActions({
        fulfillmentMode: "FEDEX_LTL",
        ecommerceStage: "qc_ready",
      }).canMarkPickedUp,
    ).toBe(false);
  });

  it("wires confirm + actor audit in cockpit / API", () => {
    const cockpit = read("src/app/embed/orders/LiveOrdersCockpit.tsx");
    const api = read("src/app/api/embed/orders/fulfillment/route.ts");
    const actions = read("src/server/ecommerce/ecom-fulfillment-actions.ts");
    expect(cockpit).toContain("window.confirm");
    expect(cockpit).toContain("mark-picked-up-btn");
    expect(cockpit).toContain("flip-carrier-mode-btn");
    expect(cockpit).toContain("ghlUserId");
    expect(cockpit).toContain("ledger held:");
    expect(api).toContain("mark_picked_up");
    expect(api).toContain("flip_carrier_mode");
    expect(api).toContain("recognize_shipment");
    expect(actions).toContain("solana_beach_separate_books");
    expect(actions).toContain("never undo");
    expect(actions).not.toContain("order_intake");
  });
});

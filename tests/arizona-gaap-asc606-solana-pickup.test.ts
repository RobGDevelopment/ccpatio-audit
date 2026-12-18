/**
 * Arizona GAAP / ASC 606 / Solana Beach pickup / Factory Delivery Team routing.
 */
import { describe, expect, it } from "vitest";
import {
  RATE_ID_FEDEX_LTL,
  RATE_ID_PICKUP_SCOTTSDALE,
  RATE_ID_PICKUP_SOLANA,
  RATE_ID_WILLCALL_FACTORY_PHOENIX,
  buildPickupRates,
  buildWooCheckoutQuote,
  type CatalogDimRow,
} from "@/server/shipping/woo-checkout-quote";
import {
  SOLANA_BEACH_EXCLUDED,
  SOLANA_BEACH_SKIP_REASON,
  isSolanaBeachExcluded,
  solanaBeachSkipped,
} from "@/server/ledger/solana-beach-exclusion";
import {
  ARIZONA_GAAP_ACCOUNTS,
  matchAccountSpec,
} from "@/server/ledger/arizona-gaap-accounts";
import { resolveArizonaGaapAccountsFromChart } from "@/server/ledger/arizona-gaap-seed";
import {
  buildArizonaOrderCaptureEntry,
  buildKatanaMoFinishedGoodsEntry,
  buildPreShipmentRefundEntry,
  buildShipmentRecognitionEntry,
  routeRefundRecognition,
} from "@/server/ledger/asc606-handlers";
import {
  applyFulfillmentCarrierModeOverride,
  defaultFulfillmentCarrierMode,
  dollarsToShippingCents,
} from "@/types/freight";
import { WOO_LEDGER_SOLANA_SKIPPED_STEP } from "@/server/woocommerce/ledger-leg";
import { qboAmountToCents } from "@/server/ledger/customer-deposit";

function dim(
  sku: string,
  lengthIn: number,
  widthIn: number,
  heightIn: number,
  weightLb: number,
): CatalogDimRow {
  return {
    globalSku: sku,
    lengthIn,
    widthIn,
    heightIn,
    weightLb,
    shipMode: "ltl",
    ltlClass: "175",
  };
}

const ACCOUNTS = {
  undepositedFunds: "100",
  unearnedRevenue: "200",
  salesTaxPayable: "210",
  inventoryRawMaterials: "300",
  finishedGoodsInventory: "310",
  productSales: "400",
  shippingIncomeCarrier: "410",
  factoryDeliveryTeamIncome: "420",
  cogsMaterials: "500",
  cogsOutboundLtl: "510",
  cogsFactoryDelivery: "520",
  merchantProcessingFees: "600",
};

describe("allowSolanaBeachPickup shipping quote gating", () => {
  it("offers Phoenix Factory Will Call only (showrooms retired v1.6.0)", () => {
    const rates = buildPickupRates();
    expect(rates.map((r) => r.id)).toEqual([RATE_ID_WILLCALL_FACTORY_PHOENIX]);
    expect(rates.find((r) => r.id === RATE_ID_PICKUP_SCOTTSDALE)).toBeUndefined();
    expect(rates.find((r) => r.id === RATE_ID_PICKUP_SOLANA)).toBeUndefined();
  });

  it("ignores allowSolanaBeachPickup=true — Solana stays retired from checkout", () => {
    const rates = buildPickupRates({ allowSolanaBeachPickup: true });
    expect(rates.map((r) => r.id)).toEqual([RATE_ID_WILLCALL_FACTORY_PHOENIX]);
    expect(rates.find((r) => r.id === RATE_ID_PICKUP_SOLANA)).toBeUndefined();
  });

  it("buildWooCheckoutQuote never returns showroom pickups (ASC606 IDs remain for history)", async () => {
    const dimMap = new Map<string, CatalogDimRow>([
      ["FIN-SOFA-84", dim("FIN-SOFA-84", 84, 36, 32, 140)],
    ]);
    const depsBase = {
      resolveAliases: async (skus: string[]) => {
        const m = new Map<string, string>();
        for (const s of skus) m.set(s, s);
        return m;
      },
      loadDims: async () => dimMap,
      forceFallback: true as const,
      originZip: "85043",
    };

    const off = await buildWooCheckoutQuote(
      {
        destination: { postcode: "10001", state: "NY", city: "New York", residential: true },
        items: [{ sku: "FIN-SOFA-84", quantity: 1 }],
      },
      { ...depsBase, allowSolanaBeachPickup: false },
    );
    expect(off.rates.map((r) => r.id)).toEqual([
      RATE_ID_FEDEX_LTL,
      RATE_ID_WILLCALL_FACTORY_PHOENIX,
    ]);

    const on = await buildWooCheckoutQuote(
      {
        destination: { postcode: "10001", state: "NY", city: "New York", residential: true },
        items: [{ sku: "FIN-SOFA-84", quantity: 1 }],
      },
      { ...depsBase, allowSolanaBeachPickup: true },
    );
    expect(on.rates.map((r) => r.id)).toEqual([
      RATE_ID_FEDEX_LTL,
      RATE_ID_WILLCALL_FACTORY_PHOENIX,
    ]);
    // Historical rate IDs still exported for ASC606 detection below.
    expect(RATE_ID_PICKUP_SOLANA).toBe("ccpatio_pickup_solana");
    expect(RATE_ID_PICKUP_SCOTTSDALE).toBe("ccpatio_pickup_scottsdale");
  });
});

describe("SOLANA_BEACH_EXCLUDED Arizona QBO boundary", () => {
  it("detects ccpatio_pickup_solana shipping lines", () => {
    expect(
      isSolanaBeachExcluded({
        shippingLines: [{ method_id: "flat_rate:ccpatio_pickup_solana" }],
      }),
    ).toBe(true);
    expect(
      isSolanaBeachExcluded({
        shippingLines: [{ method_id: "flat_rate:ccpatio_pickup_scottsdale" }],
      }),
    ).toBe(false);
  });

  it("returns clean skip payload without DLQ semantics", () => {
    const skip = solanaBeachSkipped();
    expect(skip).toEqual({
      skipped: true,
      reason: SOLANA_BEACH_SKIP_REASON,
      code: SOLANA_BEACH_EXCLUDED,
    });
    expect(WOO_LEDGER_SOLANA_SKIPPED_STEP).toBe("ledger_skipped_solana_beach");
  });

  it("honors Solana Clover merchant / GHL location env allowlists", () => {
    expect(
      isSolanaBeachExcluded(
        { cloverMerchantId: "SOLANA_M1" },
        { SOLANA_BEACH_CLOVER_MERCHANT_IDS: "SOLANA_M1,OTHER" },
      ),
    ).toBe(true);
    expect(
      isSolanaBeachExcluded(
        { ghlLocationId: "loc_solana" },
        { SOLANA_BEACH_GHL_LOCATION_IDS: "loc_solana" },
      ),
    ).toBe(true);
  });
});

describe("fulfillmentCarrierMode post-quote override", () => {
  it("defaults LTL → FEDEX_LTL and fleet → FACTORY_DELIVERY_TEAM", () => {
    expect(defaultFulfillmentCarrierMode("PRIORITY1_LTL")).toBe("FEDEX_LTL");
    expect(defaultFulfillmentCarrierMode("INTERNAL_FLEET_CURBSIDE")).toBe(
      "FACTORY_DELIVERY_TEAM",
    );
  });

  it("preserves shippingAmountCents when switching to Factory Delivery Team", () => {
    const quoted = dollarsToShippingCents(395.5);
    const routed = applyFulfillmentCarrierModeOverride({
      current: {
        fulfillmentCarrierMode: "FEDEX_LTL",
        shippingAmountCents: quoted,
      },
      nextMode: "FACTORY_DELIVERY_TEAM",
    });
    expect(routed.fulfillmentCarrierMode).toBe("FACTORY_DELIVERY_TEAM");
    expect(routed.shippingAmountCents).toBe(quoted);
  });

  it("supports optional dispatch shipping adjustment", () => {
    const routed = applyFulfillmentCarrierModeOverride({
      current: {
        fulfillmentCarrierMode: "FEDEX_LTL",
        shippingAmountCents: 40_000,
      },
      nextMode: "FACTORY_DELIVERY_TEAM",
      dispatchShippingAdjustmentCents: 35_000,
    });
    expect(routed.shippingAmountCents).toBe(35_000);
    expect(routed.dispatchShippingAdjustmentCents).toBe(35_000);
  });
});

describe("Arizona GAAP CoA catalog matching", () => {
  it("matches canonical + alias names from a live-like chart", () => {
    const chart = [
      { id: "1", name: "Undeposited Funds", fullyQualifiedName: "Undeposited Funds" },
      {
        id: "2",
        name: "Unearned Revenue / Customer Deposits",
        fullyQualifiedName: "Unearned Revenue / Customer Deposits",
      },
      { id: "3", name: "Sales Tax Payable", fullyQualifiedName: null },
      { id: "4", name: "Finished Goods Inventory", fullyQualifiedName: null },
      {
        id: "5",
        name: "Inventory Asset — Raw Materials",
        fullyQualifiedName: null,
      },
      {
        id: "6",
        name: "Product Sales — Outdoor Furniture",
        fullyQualifiedName: null,
      },
      {
        id: "7",
        name: "Shipping & Delivery Income — Carrier",
        fullyQualifiedName: null,
      },
      {
        id: "8",
        name: "Factory Delivery Team Income",
        fullyQualifiedName: null,
      },
      {
        id: "9",
        name: "COGS — Materials & Manufacturing",
        fullyQualifiedName: null,
      },
      {
        id: "10",
        name: "COGS — Outbound LTL Freight",
        fullyQualifiedName: null,
      },
      {
        id: "11",
        name: "COGS — Factory Delivery Team",
        fullyQualifiedName: null,
      },
      { id: "12", name: "Merchant Processing Fees", fullyQualifiedName: null },
    ];
    expect(ARIZONA_GAAP_ACCOUNTS).toHaveLength(12);
    const resolved = resolveArizonaGaapAccountsFromChart(chart);
    expect(resolved.missing).toEqual([]);
    expect(resolved.accounts.undepositedFunds).toBe("1");
    expect(resolved.accounts.factoryDeliveryTeamIncome).toBe("8");
    expect(
      matchAccountSpec(chart, ARIZONA_GAAP_ACCOUNTS.find((a) => a.key === "unearnedRevenue")!)
        ?.id,
    ).toBe("2");
  });
});

describe("ASC 606 integer-cent handlers", () => {
  it("order capture credits Unearned + Sales Tax Payable (zero P&L)", () => {
    const decision = buildArizonaOrderCaptureEntry({
      sagaKey: "woo:1001",
      txnDate: "2026-11-30",
      note: "Woo deposit WOO-1001",
      unearnedCents: 100_000,
      salesTaxCents: 8_600,
      accounts: ACCOUNTS,
      qboCustomerId: "58",
    });
    expect(decision.outcome).toBe("post");
    if (decision.outcome !== "post") return;
    expect(decision.debitCents).toBe(108_600);
    expect(decision.creditCents).toBe(108_600);
    const credits = decision.body.Line.filter(
      (l) => l.JournalEntryLineDetail.PostingType === "Credit",
    );
    expect(credits).toHaveLength(2);
    expect(credits.map((c) => c.JournalEntryLineDetail.AccountRef.value).sort()).toEqual([
      "200",
      "210",
    ]);
    // No product-sales income at deposit
    expect(
      decision.body.Line.some(
        (l) => l.JournalEntryLineDetail.AccountRef.value === ACCOUNTS.productSales,
      ),
    ).toBe(false);
  });

  it("Katana MO completion moves raw materials → finished goods", () => {
    const decision = buildKatanaMoFinishedGoodsEntry({
      sagaKey: "mo:88412",
      txnDate: "2026-11-30",
      note: "MO #88412 complete",
      manufacturingCostCents: 48_910,
      accounts: ACCOUNTS,
    });
    expect(decision.outcome).toBe("post");
    if (decision.outcome !== "post") return;
    expect(decision.debitCents).toBe(48_910);
    const debit = decision.body.Line.find(
      (l) => l.JournalEntryLineDetail.PostingType === "Debit",
    )!;
    const credit = decision.body.Line.find(
      (l) => l.JournalEntryLineDetail.PostingType === "Credit",
    )!;
    expect(debit.JournalEntryLineDetail.AccountRef.value).toBe(
      ACCOUNTS.finishedGoodsInventory,
    );
    expect(credit.JournalEntryLineDetail.AccountRef.value).toBe(
      ACCOUNTS.inventoryRawMaterials,
    );
  });

  it("shipment recognition routes shipping revenue by fulfillmentCarrierMode + COGS", () => {
    const fedex = buildShipmentRecognitionEntry({
      sagaKey: "so:WOO-1",
      txnDate: "2026-12-01",
      note: "Delivered via FedEx LTL",
      productRevenueCents: 100_000,
      shippingRevenueCents: 39_500,
      manufacturingCostCents: 48_910,
      fulfillmentCarrierMode: "FEDEX_LTL",
      accounts: ACCOUNTS,
      qboCustomerId: "58",
    });
    expect(fedex.outcome).toBe("post");
    if (fedex.outcome !== "post") return;
    expect(
      fedex.body.Line.some(
        (l) =>
          l.JournalEntryLineDetail.PostingType === "Credit" &&
          l.JournalEntryLineDetail.AccountRef.value === ACCOUNTS.shippingIncomeCarrier,
      ),
    ).toBe(true);
    expect(
      fedex.body.Line.some(
        (l) => l.JournalEntryLineDetail.AccountRef.value === ACCOUNTS.factoryDeliveryTeamIncome,
      ),
    ).toBe(false);
    expect(fedex.debitCents).toBe(100_000 + 39_500 + 48_910);

    const factory = buildShipmentRecognitionEntry({
      sagaKey: "so:WOO-2",
      txnDate: "2026-12-01",
      note: "Factory Delivery Team",
      productRevenueCents: 100_000,
      shippingRevenueCents: 39_500,
      manufacturingCostCents: 48_910,
      fulfillmentCarrierMode: "FACTORY_DELIVERY_TEAM",
      accounts: ACCOUNTS,
      qboCustomerId: "58",
      factoryDeliveryClassId: "99",
    });
    expect(factory.outcome).toBe("post");
    if (factory.outcome !== "post") return;
    const shipCredit = factory.body.Line.find(
      (l) =>
        l.JournalEntryLineDetail.PostingType === "Credit" &&
        l.JournalEntryLineDetail.AccountRef.value === ACCOUNTS.factoryDeliveryTeamIncome,
    )!;
    expect(qboAmountToCents(shipCredit.Amount)).toBe(39_500);
    expect(
      (
        shipCredit.JournalEntryLineDetail as {
          ClassRef?: { value: string };
        }
      ).ClassRef?.value,
    ).toBe("99");
    expect(
      factory.body.Line.some(
        (l) =>
          l.JournalEntryLineDetail.PostingType === "Debit" &&
          l.JournalEntryLineDetail.AccountRef.value === ACCOUNTS.cogsMaterials,
      ),
    ).toBe(true);
  });

  it("PR-04: buildShipmentRecognitionEntry enforces exact Customer Deposits account assertion", () => {
    // Matching expectedCustomerDepositAccountId succeeds and stamps DocNumber
    const ok = buildShipmentRecognitionEntry({
      sagaKey: "so:WOO-27",
      txnDate: "2026-12-18",
      docNumber: "DEP-REL-30925-1",
      note: "Delivered",
      productRevenueCents: 100_000,
      shippingRevenueCents: 0,
      manufacturingCostCents: 0,
      fulfillmentCarrierMode: "FEDEX_LTL",
      accounts: { ...ACCOUNTS, unearnedRevenue: "27" },
      expectedCustomerDepositAccountId: "27",
      qboCustomerId: "58",
    });
    expect(ok.outcome).toBe("post");
    if (ok.outcome === "post") {
      expect(ok.body.DocNumber).toBe("DEP-REL-30925-1");
      expect(ok.body.Line[0]?.JournalEntryLineDetail.AccountRef.value).toBe("27");
    }

    // Mismatched Deferred Revenue (318) or Unearned Revenue (1150040019) throws wrong_relief_account
    expect(() =>
      buildShipmentRecognitionEntry({
        sagaKey: "so:WOO-318",
        txnDate: "2026-12-18",
        note: "Delivered",
        productRevenueCents: 100_000,
        shippingRevenueCents: 0,
        manufacturingCostCents: 0,
        fulfillmentCarrierMode: "FEDEX_LTL",
        accounts: { ...ACCOUNTS, unearnedRevenue: "318" },
        expectedCustomerDepositAccountId: "27",
        qboCustomerId: "58",
      }),
    ).toThrow(/wrong_relief_account/);
  });

  it("routes pre-shipment refund vs post-delivery credit memo", () => {
    expect(routeRefundRecognition({ delivered: false })).toBe("pre_shipment_unearned");
    expect(routeRefundRecognition({ delivered: true })).toBe("post_delivery_credit_memo");

    const refund = buildPreShipmentRefundEntry({
      sagaKey: "woo:cancel-1",
      txnDate: "2026-12-02",
      note: "Pre-shipment cancel",
      unearnedCents: 100_000,
      salesTaxCents: 8_600,
      accounts: ACCOUNTS,
      qboCustomerId: "58",
    });
    expect(refund.outcome).toBe("post");
    if (refund.outcome !== "post") return;
    expect(refund.debitCents).toBe(108_600);
  });
});

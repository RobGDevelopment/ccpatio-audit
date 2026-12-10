import { describe, expect, it } from "vitest";
import {
  buildStripeFeeEntry,
  buildStripeSaleEntry,
  shouldAttachCustomerEntityOnJeLine,
} from "@/server/ledger/customer-deposit";
import { mergeIncomingAddonsPreservingDisabledHubOnly } from "@/server/ecommerce/storefront-addons";
import {
  resolveFinishValueToSku,
  stripWapfGradeMarker,
} from "@/server/woocommerce/finish-keys";

const ACCOUNTS = {
  stripeClearingAccountId: "41",
  customerDepositsAccountId: "27",
  salesTaxPayableAccountId: "1150040003",
  merchantFeesAccountId: "118",
};

describe("Horizon 2.2 — QBO AST Error 6000 Entity guard", () => {
  it("attaches Customer Entity only on Account 27 (Customer Deposits)", () => {
    expect(shouldAttachCustomerEntityOnJeLine("27", "27")).toBe(true);
    expect(shouldAttachCustomerEntityOnJeLine("1150040003", "27")).toBe(false);
    expect(shouldAttachCustomerEntityOnJeLine("118", "27")).toBe(false);
    expect(shouldAttachCustomerEntityOnJeLine("41", "27")).toBe(false);
    expect(shouldAttachCustomerEntityOnJeLine("27", "")).toBe(false);
  });

  it("buildStripeSaleEntry puts Entity on deposits only — never tax or clearing", () => {
    const entry = buildStripeSaleEntry({
      txnDate: "2026-12-10",
      docNumber: "WOO-DEP-31001",
      orderRef: "WOO-31001",
      qboCustomerId: "999",
      grossCents: 10800,
      netExTaxCents: 10000,
      totalTaxCents: 800,
      taxBalanceOk: true,
      accounts: ACCOUNTS,
    });
    const clearing = entry.Line[0]!.JournalEntryLineDetail;
    const deposits = entry.Line[1]!.JournalEntryLineDetail;
    const tax = entry.Line[2]!.JournalEntryLineDetail;
    expect(clearing.AccountRef.value).toBe("41");
    expect(clearing.Entity).toBeUndefined();
    expect(deposits.AccountRef.value).toBe("27");
    expect(deposits.Entity).toEqual({
      Type: "Customer",
      EntityRef: { value: "999" },
    });
    expect(tax.AccountRef.value).toBe("1150040003");
    expect(tax.Entity).toBeUndefined();
  });

  it("buildStripeFeeEntry never attaches Entity on Merchant Fees or Clearing", () => {
    const fee = buildStripeFeeEntry({
      txnDate: "2026-12-10",
      docNumber: "WOO-FEE-31001",
      orderRef: "WOO-31001",
      fee: { balanceTransactionId: "txn_abc123", feeCents: 320 },
      accounts: {
        stripeClearingAccountId: ACCOUNTS.stripeClearingAccountId,
        merchantFeesAccountId: ACCOUNTS.merchantFeesAccountId,
      },
    });
    expect(fee).not.toBeNull();
    for (const line of fee!.Line) {
      expect(line.JournalEntryLineDetail.Entity).toBeUndefined();
    }
  });
});

describe("Horizon 1.2 — preserve disabled Hub-staged ADD-PRO-COV on Woo merge", () => {
  it("keeps enabled:false Hub covers whose SKU is absent from Woo incoming", () => {
    const hub = [
      { addonSku: "ADD-PIL-221", enabled: true, priceOverride: 45 },
      {
        addonSku: "ADD-PRO-COV",
        enabled: false,
        priceOverride: 250,
        options: ["Gray", "Tan"],
        requiredChoiceLabel: "Cover Color",
      },
    ];
    const woo = [{ addonSku: "ADD-PIL-221", enabled: true, priceOverride: 45 }];
    const merged = mergeIncomingAddonsPreservingDisabledHubOnly(hub, woo);
    expect(merged.map((a) => a.addonSku)).toEqual(["ADD-PIL-221", "ADD-PRO-COV"]);
    const cover = merged.find((a) => a.addonSku === "ADD-PRO-COV")!;
    expect(cover.enabled).toBe(false);
    expect(cover.options).toEqual(["Gray", "Tan"]);
  });

  it("does not duplicate when Woo already carries the cover SKU", () => {
    const hub = [
      {
        addonSku: "ADD-PRO-COV",
        enabled: false,
        priceOverride: 250,
        options: ["Gray", "Tan"],
      },
    ];
    const woo = [
      {
        addonSku: "ADD-PRO-COV",
        enabled: true,
        priceOverride: 250,
        options: ["Gray", "Tan"],
      },
    ];
    const merged = mergeIncomingAddonsPreservingDisabledHubOnly(hub, woo);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.enabled).toBe(true);
  });
});

describe("Precise Fawn finish-key aliases", () => {
  it.each([
    ["Precise Fawn", "FAB-PRE-FAW"],
    ["Precise Fawn (A)", "FAB-PRE-FAW"],
    ["Precise Fawn (B)", "FAB-PRE-FAW"],
    ["Precise Fawn (C)", "FAB-PRE-FAW"],
    ["Precise Fawn (D)", "FAB-PRE-FAW"],
    ["Precise Fawn (E)", "FAB-PRE-FAW"],
    ["Precise Fawn (F)", "FAB-PRE-FAW"],
    ["Precise Fawn (P)", "FAB-PRE-FAW"],
    ["Sunbrella Precise Fawn", "FAB-PRE-FAW"],
    ["Sunbrella Precise Fawn (C)", "FAB-PRE-FAW"],
    ["FAB-PRE-FAW", "FAB-PRE-FAW"],
  ])("resolves %j → %s", (raw, sku) => {
    expect(stripWapfGradeMarker("Precise Fawn (C)")).toBe("Precise Fawn");
    expect(resolveFinishValueToSku(raw, "fabric")).toBe(sku);
  });
});

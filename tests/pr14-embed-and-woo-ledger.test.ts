import { describe, expect, it } from "vitest";
import {
  getEmbedSessionSigningSecret,
  getEmbedSessionVerifySecrets,
  mintEmbedSessionToken,
  verifyEmbedSessionToken,
} from "@/lib/embed-auth";
import { canonicalizeDektonSlabSku, dektonSkuAliases } from "@/lib/dekton-sku";
import {
  extractVerifiedWooMetaStripeFeeCents,
  wooMetaFeeBalanceTransactionId,
} from "@/server/woocommerce/stripe-fee";
import {
  buildWooRefundReversalEntry,
  normalizeWooRefundCents,
} from "@/server/woocommerce/woo-refund-ledger";
import { TEST_ORDER_MARKER_PATTERNS } from "@/server/woocommerce/test-order-markers";
import { PRICE_FLOOR_WHITELIST_SKUS } from "@/server/woocommerce/price-floor-hold";
import {
  FY2026_VENDOR_COGS_ACCOUNT_MAP,
  resolveKatanaPoBillExpenseAccountId,
} from "@/server/katana/po-receipt-ledger";

describe("PR #14 embed HKDF signing/verification parity", () => {
  it("proxy signing secret verifies with getEmbedSessionVerifySecrets (layout/dekton-hold)", async () => {
    const env = {
      GHL_EMBED_SECRET: "ghl-url-key-for-iframe",
      PIM_SESSION_SECRET: "dedicated-pim-session-secret",
    };
    const signing = getEmbedSessionSigningSecret(env);
    const verify = getEmbedSessionVerifySecrets(env);
    expect(signing).toBe(env.PIM_SESSION_SECRET);
    expect(verify).toContain(env.PIM_SESSION_SECRET);

    const token = await mintEmbedSessionToken(signing, 1_700_000_000);
    const claims = await verifyEmbedSessionToken(token, verify, 1_700_000_100);
    expect(claims).not.toBeNull();
    expect(claims!.iat).toBe(1_700_000_000);

    // Reuse: verifying the same token again still succeeds (no remint required).
    const again = await verifyEmbedSessionToken(token, verify, 1_700_000_200);
    expect(again?.iat).toBe(claims!.iat);
  });

  it("canonicalizes DKT-* / STN-DKT-* for hold write + availability read", () => {
    expect(canonicalizeDektonSlabSku("dkt-aura")).toBe("STN-DKT-AURA");
    expect(canonicalizeDektonSlabSku("STN-DKT-NILIUM")).toBe("STN-DKT-NILIUM");
    expect(dektonSkuAliases("DKT-AURA")).toEqual(["STN-DKT-AURA", "DKT-AURA"]);
  });
});

describe("PR #14 extractVerifiedWooMetaStripeFeeCents", () => {
  it('"0.00" -> NOT_YET_WRITTEN', () => {
    expect(
      extractVerifiedWooMetaStripeFeeCents({
        total: "27.00",
        currency: "USD",
        meta_data: [{ key: "_stripe_fee", value: "0.00" }],
      }),
    ).toEqual({ kind: "NOT_YET_WRITTEN" });
  });

  it('valid "1.08" -> 108c with net cross-check', () => {
    expect(
      extractVerifiedWooMetaStripeFeeCents({
        total: "27.00",
        currency: "USD",
        meta_data: [
          { key: "_stripe_fee", value: "1.08" },
          { key: "_stripe_net", value: "25.92" },
          { key: "_stripe_currency", value: "usd" },
        ],
      }),
    ).toEqual({
      kind: "FOUND",
      feeUsdCents: 108,
      netUsdCents: 2592,
      sourceMetaKey: "_stripe_fee",
    });
  });

  it("math mismatch guard", () => {
    const result = extractVerifiedWooMetaStripeFeeCents({
      total: "27.00",
      meta_data: [
        { key: "_stripe_fee", value: "1.08" },
        { key: "_stripe_net", value: "20.00" },
      ],
    });
    expect(result.kind).toBe("CURRENCY_OR_MATH_MISMATCH");
  });

  it("builds woo_meta balance txn id for Tier-2 posting", () => {
    expect(wooMetaFeeBalanceTransactionId(30999, "_stripe_fee")).toBe(
      "woo_meta:_stripe_fee:30999",
    );
  });
});

describe("PR #14 WOO-RFD- negative Woo string normalization", () => {
  it('"-27.00" -> +2700c; tax line has no EntityRef; Account 118 untouched', () => {
    expect(normalizeWooRefundCents("-27.00")).toBe(2700);
    expect(normalizeWooRefundCents("-2.00")).toBe(200);

    const entry = buildWooRefundReversalEntry({
      wooOrderId: 30999,
      refundId: 555,
      txnDate: "2026-12-10",
      qboCustomerId: "321",
      grossRefundRaw: "-27.00",
      taxRefundRaw: "-2.00",
      env: {
        QBO_STRIPE_CLEARING_ACCOUNT_ID: "236",
        QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID: "27",
        QBO_SALES_TAX_PAYABLE_ACCOUNT_ID: "1150040003",
        QBO_MERCHANT_FEES_ACCOUNT_ID: "118",
      },
    });

    expect(entry.DocNumber).toBe("WOO-RFD-555");
    const accounts = entry.Line.map(
      (l) => l.JournalEntryLineDetail.AccountRef.value,
    );
    expect(accounts).toContain("27");
    expect(accounts).toContain("1150040003");
    expect(accounts).toContain("236");
    expect(accounts).not.toContain("118");

    const taxLine = entry.Line.find(
      (l) => l.JournalEntryLineDetail.AccountRef.value === "1150040003",
    );
    expect(taxLine?.JournalEntryLineDetail.Entity).toBeUndefined();

    const depositLine = entry.Line.find(
      (l) => l.JournalEntryLineDetail.AccountRef.value === "27",
    );
    expect(depositLine?.JournalEntryLineDetail.Entity?.EntityRef?.value).toBe(
      "321",
    );
  });
});

describe("PR #14 DO-NOT-BUILD hyphen matching + FY2026 COGS map", () => {
  it("matches DO-NOT-BUILD hyphen and space forms", () => {
    const pattern = TEST_ORDER_MARKER_PATTERNS.find(
      (m) => m.id === "do_not_build",
    )!.pattern;
    expect("CANARY-TEST-DO-NOT-BUILD".match(pattern)?.[0]).toMatch(
      /DO-NOT-BUILD/i,
    );
    expect("please DO NOT BUILD this".match(pattern)?.[0]).toMatch(
      /DO NOT BUILD/i,
    );
    expect("DO_NOT_BUILD".match(pattern)?.[0]).toMatch(/DO_NOT_BUILD/i);
  });

  it("whitelists both canary SKUs in PRICE_FLOOR_ANOMALY_HOLD", () => {
    expect(PRICE_FLOOR_WHITELIST_SKUS.has("CANARY-TEST-DO-NOT-BUILD")).toBe(
      true,
    );
    expect(PRICE_FLOOR_WHITELIST_SKUS.has("FIN-TST-CANARY-01")).toBe(true);
  });

  it("FY2026_VENDOR_COGS_ACCOUNT_MAP + mode default", () => {
    expect(FY2026_VENDOR_COGS_ACCOUNT_MAP).toEqual({
      "200": "222",
      "1192": "214",
      "2645": "216",
      "2323": "216",
      "949": "218",
    });
    expect(resolveKatanaPoBillExpenseAccountId("200", {})).toBe("222");
    expect(
      resolveKatanaPoBillExpenseAccountId("9999", {
        QBO_DEFAULT_MATERIALS_COGS_ACCOUNT_ID: "218",
      }),
    ).toBe("218");
    expect(
      resolveKatanaPoBillExpenseAccountId("200", {
        KATANA_PO_BILL_ACCOUNTING_MODE: "perpetual_raw_materials_319",
        QBO_RAW_MATERIALS_ASSET_ACCOUNT_ID: "319",
      }),
    ).toBe("319");
  });
});

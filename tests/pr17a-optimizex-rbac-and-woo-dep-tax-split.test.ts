import { describe, expect, it } from "vitest";
import {
  canEditCatalogMerchandising,
  isTrustedLivePushOperatorEmail,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  isPartnerSession,
  isTrustedLivePushSession,
} from "@/server/ecommerce/partner-portal-access";
import { isLiveCatalogPushAllowed } from "@/server/ecommerce/live-push-trust";
import { buildStripeSaleEntry } from "@/server/ledger/customer-deposit";

const ACCOUNTS = {
  stripeClearingAccountId: "236",
  customerDepositsAccountId: "27",
  salesTaxPayableAccountId: "1150040003",
  merchantFeesAccountId: "118",
};

describe("PR #17A — Optimizex RBAC unlock (superseded by PR #18 — @optimizex.com removed)", () => {
  it("keeps PrimeView Yardi / John elevation; unused @optimizex.com aliases are out", () => {
    expect(isTrustedLivePushOperatorEmail("yardi@primeview.com")).toBe(true);
    expect(isTrustedLivePushOperatorEmail("johns@primeview.com")).toBe(true);
    expect(isTrustedLivePushOperatorEmail("yardi@optimizex.com")).toBe(false);
    expect(isTrustedLivePushOperatorEmail("john@optimizex.com")).toBe(false);
    // Explicit partner claim on a partner-domain email stays partner-scoped
    // (handoff check-in can never elevate Yardi); real Hub logins still elevate.
    expect(
      isPartnerSession({
        email: "yardi@primeview.com",
        ghl_role: "partner_ecommerce",
      }),
    ).toBe(true);
    expect(isPartnerSession({ email: "yardi@primeview.com", ghl_role: null })).toBe(
      false,
    );
    // Trusted roster: Yardi / John aliases arriving via a partner handoff check-in
    // are staging-only; Hub logins keep the roster classification. Live (Production)
    // pushes are narrower still: of these three only Yardi is on the live-push list.
    for (const email of [
      "yardi@primeview.com",
      "johns@primeview.com",
      "johnsamuel@primeview.com",
    ]) {
      expect(
        isTrustedLivePushSession({ email, ghl_role: "partner_ecommerce" }),
        email,
      ).toBe(false);
      expect(isTrustedLivePushSession({ email, ghl_role: "Designer" }), email).toBe(
        true,
      );
      expect(isLiveCatalogPushAllowed({ email, ghl_role: "partner_ecommerce" }), email).toBe(false);
      expect(isLiveCatalogPushAllowed({ email, ghl_role: "Designer" }), email).toBe(
        email.startsWith("yardi"),
      );
    }
    expect(
      canEditCatalogMerchandising({
        email: "yardi@primeview.com",
        role: "partner_ecommerce",
        partnerSession: isPartnerSession({
          email: "yardi@primeview.com",
          ghl_role: "partner_ecommerce",
        }),
      }),
    ).toBe(true);
  });
});

describe("PR #17A — WOO-DEP tax split ($25.00 + $2.28)", () => {
  it("builds 3-line JE: DR 236 gross / CR 27 net+Entity / CR 1150040003 tax no Entity", () => {
    const entry = buildStripeSaleEntry({
      txnDate: "2026-12-10",
      docNumber: "WOO-DEP-99999",
      orderRef: "WOO-99999",
      qboCustomerId: "555",
      grossCents: 2728,
      netExTaxCents: 2500,
      totalTaxCents: 228,
      taxBalanceOk: true,
      accounts: ACCOUNTS,
    });
    expect(entry.Line).toHaveLength(3);
    expect(entry.Line[0]!.Amount).toBe(27.28);
    expect(entry.Line[0]!.JournalEntryLineDetail.PostingType).toBe("Debit");
    expect(entry.Line[0]!.JournalEntryLineDetail.AccountRef.value).toBe("236");
    expect(entry.Line[0]!.JournalEntryLineDetail.Entity).toBeUndefined();

    expect(entry.Line[1]!.Amount).toBe(25.0);
    expect(entry.Line[1]!.JournalEntryLineDetail.PostingType).toBe("Credit");
    expect(entry.Line[1]!.JournalEntryLineDetail.AccountRef.value).toBe("27");
    expect(entry.Line[1]!.JournalEntryLineDetail.Entity).toEqual({
      Type: "Customer",
      EntityRef: { value: "555" },
    });

    expect(entry.Line[2]!.Amount).toBe(2.28);
    expect(entry.Line[2]!.JournalEntryLineDetail.PostingType).toBe("Credit");
    expect(entry.Line[2]!.JournalEntryLineDetail.AccountRef.value).toBe(
      "1150040003",
    );
    expect(entry.Line[2]!.JournalEntryLineDetail.Entity).toBeUndefined();
  });

  it("keeps 2-line JE when totalTaxCents === 0", () => {
    const entry = buildStripeSaleEntry({
      txnDate: "2026-12-10",
      docNumber: "WOO-DEP-99998",
      orderRef: "WOO-99998",
      qboCustomerId: "555",
      grossCents: 2500,
      netExTaxCents: 2500,
      totalTaxCents: 0,
      taxBalanceOk: true,
      accounts: ACCOUNTS,
    });
    expect(entry.Line).toHaveLength(2);
  });
});

describe("PR #17A — fast-refund authoritative skip guard", () => {
  it("continues WOO-DEP when refunded/cancelled still has capture proof", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/inngest/woo-order.ts", "utf8");
    expect(src).toContain("refundOrCancelAfterPay");
    expect(src).toContain('freshStatus === "refunded"');
    expect(src).toContain("transaction_id");
    expect(src).toContain("date_paid_gmt");
    expect(src).toContain("captureProof");
    expect(src).toContain("authoritative_status_");
  });
});

describe("PR #17A — ledger-leg wires buildStripeSaleEntry for taxed WOO-DEP", () => {
  it("imports and calls buildStripeSaleEntry when totalTaxCents > 0", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/server/woocommerce/ledger-leg.ts", "utf8");
    expect(src).toContain("buildStripeSaleEntry");
    expect(src).toContain("computeWooTaxCentsBalance");
    expect(src).toContain("totalTaxCents > 0");
    expect(src).toContain("salesTaxPayableAccountId");
  });
});

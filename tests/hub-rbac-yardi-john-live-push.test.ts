import { describe, expect, it } from "vitest";
import {
  canAccessFullMasterCatalog,
  canEditCatalogMerchandising,
  ECOMMERCE_PORTAL_SUPERADMIN_EMAILS,
  ECOMMERCE_TRUSTED_LIVE_PUSH_EMAILS,
  isTrustedLivePushOperatorEmail,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import { isPartnerSession } from "@/server/ecommerce/partner-portal-access";
import { classifyWooTargetEnvironment } from "@/server/pipeline/ledger-mode";

/** Mirrors pushSkuToWoo partner staging-only gate (pure, unit-testable). */
function canPushToLiveProduction(session: {
  email?: string | null;
  ghl_role?: string | null;
}): boolean {
  if (!isPartnerSession(session)) return true;
  return isTrustedLivePushOperatorEmail(session.email);
}

describe("Yardi + John RBAC: merchandising edit + live www push", () => {
  it("keeps Yardi on SuperAdmin emails and John on trusted live-push list", () => {
    expect(ECOMMERCE_PORTAL_SUPERADMIN_EMAILS).toContain("yardi@primeview.com");
    expect(ECOMMERCE_PORTAL_SUPERADMIN_EMAILS).toContain("yardifox@gmail.com");
    expect(ECOMMERCE_PORTAL_SUPERADMIN_EMAILS).not.toContain("johns@primeview.com");

    for (const email of [
      "yardi@primeview.com",
      "yardifox@gmail.com",
      "john@ccpatio.com",
      "johns@primeview.com",
      "johnsamuel@primeview.com",
    ] as const) {
      expect(ECOMMERCE_TRUSTED_LIVE_PUSH_EMAILS).toContain(email);
      expect(isTrustedLivePushOperatorEmail(email)).toBe(true);
    }
  });

  it("grants canEditCatalogMerchandising for yardi@ / john@ / johns@", () => {
    expect(canEditCatalogMerchandising({ email: "yardi@primeview.com" })).toBe(true);
    expect(canAccessFullMasterCatalog({ email: "yardi@primeview.com" })).toBe(true);

    expect(canEditCatalogMerchandising({ email: "john@ccpatio.com" })).toBe(true);
    expect(canEditCatalogMerchandising({ email: "johns@primeview.com" })).toBe(true);
    expect(canEditCatalogMerchandising({ email: "johnsamuel@primeview.com" })).toBe(true);
  });

  it("allows Yardi (non-partner) and John (trusted partner) to push live www", () => {
    expect(isPartnerSession({ email: "yardi@primeview.com", ghl_role: null })).toBe(
      false,
    );
    expect(isPartnerSession({ email: "yardifox@gmail.com", ghl_role: null })).toBe(
      false,
    );
    // John remains a partner for route ringfences…
    expect(
      isPartnerSession({ email: "johns@primeview.com", ghl_role: "partner_ecommerce" }),
    ).toBe(true);
    // …but trusted live-push still opens Production.
    expect(classifyWooTargetEnvironment("https://www.ccpatio.com")).toBe("Production");
    expect(canPushToLiveProduction({ email: "yardi@primeview.com" })).toBe(true);
    expect(canPushToLiveProduction({ email: "john@ccpatio.com" })).toBe(true);
    expect(
      canPushToLiveProduction({
        email: "johns@primeview.com",
        ghl_role: "partner_ecommerce",
      }),
    ).toBe(true);
    expect(canPushToLiveProduction({ email: "agency@example.com" })).toBe(false);
  });

  it("ORs full-catalog access into canEditCatalogMerchandising", () => {
    expect(
      canEditCatalogMerchandising({
        email: "stranger@example.com",
        role: "SuperAdmin",
      }),
    ).toBe(true);
    expect(
      canEditCatalogMerchandising({
        email: "stranger@example.com",
        role: null,
      }),
    ).toBe(false);
  });
});

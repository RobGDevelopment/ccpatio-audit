import { describe, expect, it } from "vitest";
import {
  canAccessFullMasterCatalog,
  canEditCatalogMerchandising,
  ECOMMERCE_PORTAL_SUPERADMIN_EMAILS,
  ECOMMERCE_TRUSTED_LIVE_PUSH_EMAILS,
  isTrustedLivePushOperatorEmail,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import { isPartnerSession } from "@/server/ecommerce/partner-portal-access";
import {
  defaultLiveCatalogPushAllowlist,
  isLiveCatalogPushAllowed,
} from "@/server/ecommerce/live-push-trust";
import { classifyWooTargetEnvironment } from "@/server/pipeline/ledger-mode";

/** The live (Production) push rule every Woo write entry point applies. */
function canPushToLiveProduction(session: {
  email?: string | null;
  ghl_role?: string | null;
}): boolean {
  return isLiveCatalogPushAllowed(session);
}

/** John's aliases: on the trusted roster, off the live-push allowlist (roster constants only). */
const JOHN_ALIASES = ECOMMERCE_TRUSTED_LIVE_PUSH_EMAILS.filter(
  (e) => !defaultLiveCatalogPushAllowlist().includes(e),
);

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

  it("allows Yardi (non-partner) to push live www; John (trusted partner) stays Staging-only", () => {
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
    // …and the trusted roster no longer opens Production: only Rob, Mia and Yardi push live.
    expect(classifyWooTargetEnvironment("https://www.ccpatio.com")).toBe("Production");
    expect(canPushToLiveProduction({ email: "yardi@primeview.com" })).toBe(true);
    for (const email of ECOMMERCE_PORTAL_SUPERADMIN_EMAILS) {
      expect(canPushToLiveProduction({ email }), "superadmin roster").toBe(true);
    }
    expect(JOHN_ALIASES).toHaveLength(3);
    for (const email of JOHN_ALIASES) {
      expect(canPushToLiveProduction({ email }), "john alias").toBe(false);
      expect(canPushToLiveProduction({ email, ghl_role: "Designer" }), "john alias").toBe(false);
    }
    expect(
      canPushToLiveProduction({
        email: "johns@primeview.com",
        ghl_role: "partner_ecommerce",
      }),
    ).toBe(false);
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

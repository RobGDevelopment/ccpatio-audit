import { describe, expect, it } from "vitest";
import {
  evaluateBackofficeAccess,
  isBackofficeAllowedEmail,
  isBackofficePath,
  shouldShowBackofficeLaunchpadLink,
} from "@/server/backoffice/access";
import { BACKOFFICE_ALLOWED_EMAIL } from "@/server/backoffice/types";
import { resolveLaunchpadAccess } from "@/lib/launchpad-rbac";

describe("backoffice RBAC + AAL2 gate", () => {
  it("allowlists only rjg.cal@gmail.com (case-insensitive exact)", () => {
    expect(isBackofficeAllowedEmail("rjg.cal@gmail.com")).toBe(true);
    expect(isBackofficeAllowedEmail("RJG.CAL@GMAIL.COM")).toBe(true);
    expect(isBackofficeAllowedEmail(" rjg.cal@gmail.com ")).toBe(true);
    expect(isBackofficeAllowedEmail("rob@ccpatio.com")).toBe(false);
    expect(isBackofficeAllowedEmail("robert@ccpatio.com")).toBe(false);
    expect(isBackofficeAllowedEmail("godmode@ccpatio.com")).toBe(false);
    expect(isBackofficeAllowedEmail("rjg.cal@gmail.com.evil")).toBe(false);
    expect(isBackofficeAllowedEmail(null)).toBe(false);
    expect(BACKOFFICE_ALLOWED_EMAIL).toBe("rjg.cal@gmail.com");
  });

  it("denies other super-admins even when launchpad grants are full", () => {
    const otherSa = resolveLaunchpadAccess({
      email: "rob@ccpatio.com",
    });
    expect(otherSa.isSuperAdmin).toBe(true);
    expect(isBackofficeAllowedEmail("rob@ccpatio.com")).toBe(false);

    const roleSa = evaluateBackofficeAccess({
      email: "qa.mc.run@ccpatio.com",
      aal: "aal2",
      hasTotpFactor: true,
      requireAal2: true,
    });
    expect(roleSa.allowed).toBe(false);
    if (!roleSa.allowed) expect(roleSa.reason).toBe("email_denied");
  });

  it("page shell allows rjg at AAL1 with needsMfa; APIs require AAL2", () => {
    const page = evaluateBackofficeAccess({
      email: "rjg.cal@gmail.com",
      aal: "aal1",
      hasTotpFactor: true,
      requireAal2: false,
    });
    expect(page.allowed).toBe(true);
    if (page.allowed) {
      expect(page.needsMfa).toBe(true);
      expect(page.hasTotpFactor).toBe(true);
    }

    const apiBlocked = evaluateBackofficeAccess({
      email: "rjg.cal@gmail.com",
      aal: "aal1",
      hasTotpFactor: true,
      requireAal2: true,
    });
    expect(apiBlocked.allowed).toBe(false);
    if (!apiBlocked.allowed) expect(apiBlocked.reason).toBe("aal_required");

    const apiOk = evaluateBackofficeAccess({
      email: "rjg.cal@gmail.com",
      aal: "aal2",
      hasTotpFactor: true,
      requireAal2: true,
    });
    expect(apiOk.allowed).toBe(true);
    if (apiOk.allowed) expect(apiOk.needsMfa).toBe(false);
  });

  it("blocks unauthenticated callers", () => {
    const d = evaluateBackofficeAccess({
      email: null,
      aal: null,
      hasTotpFactor: false,
      requireAal2: true,
    });
    expect(d.allowed).toBe(false);
    if (!d.allowed) expect(d.reason).toBe("unauthenticated");
  });

  it("launchpad backoffice link is exclusive to rjg.cal@gmail.com", () => {
    expect(shouldShowBackofficeLaunchpadLink("rjg.cal@gmail.com")).toBe(true);
    expect(shouldShowBackofficeLaunchpadLink("rob@ccpatio.com")).toBe(false);
    expect(shouldShowBackofficeLaunchpadLink("mia@ccpatio.com")).toBe(false);
    expect(shouldShowBackofficeLaunchpadLink("godmode@ccpatio.com")).toBe(false);
  });

  it("recognizes /backoffice and /api/backoffice paths", () => {
    expect(isBackofficePath("/backoffice")).toBe(true);
    expect(isBackofficePath("/backoffice/")).toBe(true);
    expect(isBackofficePath("/api/backoffice/proforma")).toBe(true);
    expect(isBackofficePath("/api/backoffice/export")).toBe(true);
    expect(isBackofficePath("/mission-control")).toBe(false);
    expect(isBackofficePath("/admin")).toBe(false);
  });
});

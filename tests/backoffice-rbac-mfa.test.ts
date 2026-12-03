import { describe, expect, it, vi } from "vitest";
import {
  evaluateBackofficeAccess,
  isBackofficeAllowedEmail,
  isBackofficePath,
  shouldShowBackofficeLaunchpadLink,
} from "@/server/backoffice/access";
import { BACKOFFICE_ALLOWED_EMAIL } from "@/server/backoffice/types";
import {
  BACKOFFICE_TOTP_FRIENDLY_NAME,
  clearUnverifiedTotpFactorsBeforeEnroll,
  selectUnverifiedTotpFactorsToUnenroll,
} from "@/server/backoffice/mfa";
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

  it("clears unverified TOTP factors (friendlyName collision) before re-enrollment", async () => {
    const staleId = "factor-unverified-ccpatio";
    const otherUnverifiedId = "factor-unverified-other";
    const verifiedId = "factor-verified";

    const all = [
      {
        id: staleId,
        status: "unverified",
        factor_type: "totp",
        friendly_name: BACKOFFICE_TOTP_FRIENDLY_NAME,
      },
      {
        id: otherUnverifiedId,
        status: "unverified",
        factor_type: "totp",
        friendly_name: "Scratch device",
      },
      {
        id: verifiedId,
        status: "verified",
        factor_type: "totp",
        friendly_name: "Phone",
      },
      {
        id: "phone-unverified",
        status: "unverified",
        factor_type: "phone",
        friendly_name: null,
      },
    ];

    // `.totp` hides unverified rows — selection must use `data.all`.
    const selected = selectUnverifiedTotpFactorsToUnenroll(all);
    expect(selected.map((f) => f.id)).toEqual([staleId, otherUnverifiedId]);
    expect(selected[0]?.friendly_name).toBe(BACKOFFICE_TOTP_FRIENDLY_NAME);

    const unenroll = vi.fn(async ({ factorId }: { factorId: string }) => {
      expect(["factor-unverified-ccpatio", "factor-unverified-other"]).toContain(
        factorId,
      );
      return { error: null };
    });
    const listFactors = vi.fn(async () => ({
      data: {
        all,
        // Mimic Supabase: verified-only on `.totp`
        totp: all.filter((f) => f.factor_type === "totp" && f.status === "verified"),
      },
      error: null,
    }));

    const cleanup = await clearUnverifiedTotpFactorsBeforeEnroll({
      listFactors,
      unenroll,
    });

    expect(cleanup.ok).toBe(true);
    expect(cleanup.unenrolledIds).toEqual([staleId, otherUnverifiedId]);
    expect(listFactors).toHaveBeenCalledOnce();
    expect(unenroll).toHaveBeenCalledTimes(2);
    expect(unenroll).toHaveBeenNthCalledWith(1, { factorId: staleId });
    expect(unenroll).toHaveBeenNthCalledWith(2, {
      factorId: otherUnverifiedId,
    });
  });
});

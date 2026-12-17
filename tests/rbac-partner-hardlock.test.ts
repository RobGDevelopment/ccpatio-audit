import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  E2E_GODMODE_LOCAL_SECRET,
  getE2eGodModeSecret,
  signE2eGodModeCookie,
  verifyE2eGodModeCookie,
} from "@/lib/e2e-god-mode";
import {
  getEmbedSessionSigningSecret,
  mintEmbedSessionToken,
  verifyEmbedSessionToken,
} from "@/lib/embed-auth";
import {
  isAuthorizedPortalOperatorSession,
  isPartnerPrincipalForInternalRoutes,
  isPartnerRestrictedInternalPath,
} from "@/lib/internal-route-guard";
import {
  assertSafeRemoteImageUrl,
  isBlockedIpAddress,
} from "@/server/assets/ssrf-guard";
import { canAccessFullMasterCatalog } from "@/server/ecommerce/ecommerce-32-finish-roster";
import { PARTNER_LIVE_PUSH_DENIED_MESSAGE } from "@/lib/partner-live-push-message";
import { partnerWooWriteBlockReason } from "@/server/pipeline/ledger-mode";
import {
  isPartnerHandoffDomainEmail,
  isPartnerSession,
  isReservedInternalEmailForPartnerHandoff,
  isTrustedLivePushSession,
  setPartnerPortalPolicyOverrideForTest,
  signPartnerCheckInCookie,
  verifyPartnerCheckInCookie,
} from "@/server/ecommerce/partner-portal-access";

afterEach(() => {
  setPartnerPortalPolicyOverrideForTest(null);
  vi.unstubAllEnvs();
});

describe("PR #13 partner identity hard lock (P0-9)", () => {
  it("allowlisted SuperAdmin emails elevate; John's Trusted Live Push stays partner-scoped (PR #18)", () => {
    // Partner-domain SuperAdmin-roster emails with an explicit partner claim
    // (self-asserted handoff check-in) must NOT elevate.
    expect(
      isPartnerSession({
        email: "yardi@primeview.com",
        ghl_role: "partner_ecommerce",
      }),
    ).toBe(true);
    expect(
      isPartnerSession({
        email: "mia@ccpatio.com",
        ghl_role: "partner_ecommerce",
      }),
    ).toBe(false);
    // John keeps partner route ringfences; live www is gated via Trusted Live Push.
    expect(
      isPartnerSession({
        email: "johns@primeview.com",
        ghl_role: "partner_ecommerce",
      }),
    ).toBe(true);
    // Unused @optimizex.com aliases are no longer elevated (PR #18 cleanup).
    expect(
      isPartnerSession({
        email: "yardi@optimizex.com",
        ghl_role: "partner_ecommerce",
      }),
    ).toBe(true);
    expect(
      isPartnerSession({
        email: "john@optimizex.com",
        ghl_role: "partner_ecommerce",
      }),
    ).toBe(true);
    // Unknown emails with an explicit partner role claim stay partner-scoped.
    expect(
      isPartnerSession({
        email: "contractor@example.com",
        ghl_role: "partner_ecommerce",
      }),
    ).toBe(true);
    expect(
      canAccessFullMasterCatalog({
        email: "yardi@primeview.com",
        role: "partner_ecommerce",
      }),
    ).toBe(false);
  });

  it("preserves legitimate non-partner SuperAdmin email elevation (PR #3)", () => {
    expect(
      isPartnerSession({ email: "yardi@primeview.com", ghl_role: null }),
    ).toBe(false);
    expect(
      canAccessFullMasterCatalog({ email: "yardi@primeview.com", role: null }),
    ).toBe(true);
    expect(
      isAuthorizedPortalOperatorSession({
        email: "yardi@primeview.com",
        name: "Yardi",
        ghl_role: "SuperAdmin",
      }),
    ).toBe(true);
  });

  it("lets @primeview.com partners check in but refuses internal / SuperAdmin emails", () => {
    vi.stubEnv("PARTNER_CHECKIN_SECRET", "unit-checkin-secret");
    // Partner-domain staff can always check in (incl. SuperAdmin-roster Yardi).
    expect(isPartnerHandoffDomainEmail("yardi@primeview.com")).toBe(true);
    expect(isPartnerHandoffDomainEmail("yardi@primeview.com.evil.io")).toBe(false);
    expect(isReservedInternalEmailForPartnerHandoff("yardi@primeview.com")).toBe(
      false,
    );
    expect(isReservedInternalEmailForPartnerHandoff("johns@primeview.com")).toBe(
      false,
    );
    expect(
      signPartnerCheckInCookie({ email: "Yardi@PrimeView.com", name: "Yardi" }),
    ).toMatch(/^v1\./);
    // Internal / SuperAdmin principals stay reserved.
    for (const email of [
      "mia@ccpatio.com",
      "anyone@ccpatio.com",
      "ghl-embed@ccpatio.com",
      "rjg.cal@gmail.com",
      "yardifox@gmail.com",
      "kian@ccpatio.com",
    ]) {
      expect(isReservedInternalEmailForPartnerHandoff(email), email).toBe(true);
    }
    expect(() =>
      signPartnerCheckInCookie({
        email: "mia@ccpatio.com",
        name: "Forged Mia",
      }),
    ).toThrow(/reserved|superadmin/i);

    const claims = {
      email: "mia@ccpatio.com",
      name: "Forged",
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
    };
    const body = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
    const sig = createHmac("sha256", "unit-checkin-secret")
      .update(`v1.${body}`)
      .digest("hex");
    expect(verifyPartnerCheckInCookie(`v1.${body}.${sig}`)).toBeNull();
  });

  it("handoff-minted Yardi identity is partner-scoped and staging-only (no escalation)", () => {
    const handoffYardi = {
      email: "yardi@primeview.com",
      ghl_role: "partner_ecommerce",
    };
    expect(isPartnerSession(handoffYardi)).toBe(true);
    expect(
      canAccessFullMasterCatalog({ email: handoffYardi.email, role: "partner_ecommerce" }),
    ).toBe(false);
    expect(
      isAuthorizedPortalOperatorSession({ ...handoffYardi, name: "Yardi" }),
    ).toBe(false);
    expect(isTrustedLivePushSession(handoffYardi)).toBe(false);
    // Real Hub logins keep SuperAdmin / trusted live push.
    expect(isTrustedLivePushSession({ email: "yardi@primeview.com", ghl_role: "Designer" })).toBe(true);
    expect(isPartnerSession({ email: "yardi@primeview.com", ghl_role: "Designer" })).toBe(false);
    // Mia's GHL partner_ecommerce embed stays elevated + trusted.
    expect(isTrustedLivePushSession({ email: "mia@ccpatio.com", ghl_role: "partner_ecommerce" })).toBe(true);
    // Uniform rule: NO self-asserted @primeview.com handoff check-in pushes live.
    for (const email of [
      "yardi@primeview.com",
      "johns@primeview.com",
      "johnsamuel@primeview.com",
    ]) {
      expect(
        isTrustedLivePushSession({ email, ghl_role: "partner_ecommerce" }),
        email,
      ).toBe(false);
    }
    // Real Hub logins (DB role, no partner claim) keep live push.
    expect(isTrustedLivePushSession({ email: "johns@primeview.com", ghl_role: "Designer" })).toBe(true);
    expect(isTrustedLivePushSession({ email: "johns@primeview.com", ghl_role: null })).toBe(true);
    // Non-trusted partners never get live push.
    expect(isTrustedLivePushSession({ email: "agency@primeview.com", ghl_role: null })).toBe(false);
  });

  it("partner live-push denial tells the user to sign in with their Hub account", () => {
    expect(PARTNER_LIVE_PUSH_DENIED_MESSAGE).toBe(
      "Live production pushes require signing in with your Hub account; partner check-in sessions are limited to Staging (ccpatiodev2).",
    );
    expect(
      partnerWooWriteBlockReason({
        activeHost: "www.ccpatio.com",
        requireVerifiedStaging: false,
      }),
    ).toBe(PARTNER_LIVE_PUSH_DENIED_MESSAGE);
  });

  it("denies forged partner tokens on fulfillment / Factory BOM / audit paths", () => {
    for (const pathname of [
      "/api/embed/orders/fulfillment",
      "/api/embed/orders/status-message",
      "/embed/factory-bom",
      "/api/ecommerce/audit-log",
      "/admin/settings",
    ]) {
      expect(isPartnerRestrictedInternalPath(pathname), pathname).toBe(true);
    }
    // Internal fulfillment/Factory BOM routes keep the partner_ecommerce hard lock
    // (forged handoff tokens stay partner-scoped there even for allowlisted emails).
    expect(
      isPartnerPrincipalForInternalRoutes({
        email: "yardi@primeview.com",
        ghl_role: "partner_ecommerce",
      }),
    ).toBe(true);
    expect(
      isPartnerPrincipalForInternalRoutes({
        email: "contractor@example.com",
        ghl_role: "partner_ecommerce",
      }),
    ).toBe(true);
  });
});

describe("PR #13 partner kill-switch + session secrets (P1-16 / P1-14)", () => {
  it("domain-separates embed session HMAC from the raw URL embed key", async () => {
    vi.stubEnv("GHL_EMBED_SECRET", "url-embed-key-leakable");
    vi.stubEnv("PIM_SESSION_SECRET", "dedicated-pim-session-secret");
    const signing = getEmbedSessionSigningSecret();
    expect(signing).toBe("dedicated-pim-session-secret");
    expect(signing).not.toBe("url-embed-key-leakable");

    const token = await mintEmbedSessionToken(signing, undefined, {
      email: "agency@primeview.com",
      name: "Agency",
      role: "partner_ecommerce",
    });
    // Raw URL key alone must NOT verify the session token.
    expect(await verifyEmbedSessionToken(token, "url-embed-key-leakable")).toBeNull();
    expect(await verifyEmbedSessionToken(token, signing)).not.toBeNull();
  });
});

describe("PR #13 SSRF hard lock (P1-18)", () => {
  it("blocks private / metadata IP ranges", () => {
    for (const ip of [
      "127.0.0.1",
      "10.0.0.5",
      "172.16.1.1",
      "192.168.1.10",
      "169.254.169.254",
      "::1",
      "fe80::1",
      "fc00::1",
    ]) {
      expect(isBlockedIpAddress(ip), ip).toBe(true);
    }
    expect(isBlockedIpAddress("8.8.8.8")).toBe(false);
  });

  it("rejects metadata/private hosts and non-allowlisted URLs with 400/403", async () => {
    const meta = await assertSafeRemoteImageUrl(
      "https://169.254.169.254/latest/meta-data/",
    );
    expect(meta.ok).toBe(false);
    if (!meta.ok) expect([400, 403]).toContain(meta.status);

    const loopback = await assertSafeRemoteImageUrl("https://127.0.0.1/admin");
    expect(loopback.ok).toBe(false);
    if (!loopback.ok) expect([400, 403]).toContain(loopback.status);

    const http = await assertSafeRemoteImageUrl("http://www.ccpatio.com/x.jpg");
    expect(http.ok).toBe(false);
    if (!http.ok) expect(http.status).toBe(400);

    const evil = await assertSafeRemoteImageUrl("https://evil.example/x.jpg");
    expect(evil.ok).toBe(false);
    if (!evil.ok) expect(evil.status).toBe(403);
  });

  it("fetch-remote-image route uses assertSafeRemoteImageUrl + redirect:manual", () => {
    const src = readFileSync(
      path.join(
        process.cwd(),
        "src/app/api/assets/fetch-remote-image/route.ts",
      ),
      "utf8",
    );
    expect(src).toContain("assertSafeRemoteImageUrl");
    expect(src).toMatch(/redirect:\s*["']manual["']/);
    expect(src).not.toMatch(/redirect:\s*["']follow["']/);
  });
});

describe("PR #13 E2E god-mode fail-closed (P1-19)", () => {
  it("returns empty secret on Vercel even for the hardcoded default", async () => {
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("E2E_GODMODE_SECRET", E2E_GODMODE_LOCAL_SECRET);
    expect(getE2eGodModeSecret()).toBe("");

    const forged = await signE2eGodModeCookie(
      "rjg.cal@ccpatio.com",
      E2E_GODMODE_LOCAL_SECRET,
    );
    expect(
      await verifyE2eGodModeCookie(forged, getE2eGodModeSecret()),
    ).toBeNull();
  });

  it("never falls back to the hardcoded default in NODE_ENV=production", () => {
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("E2E_GODMODE_SECRET", "");
    expect(getE2eGodModeSecret()).toBe("");
  });

  it("allows explicit secret for local Playwright production server", () => {
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("E2E_GODMODE_SECRET", "playwright-explicit-secret");
    expect(getE2eGodModeSecret()).toBe("playwright-explicit-secret");
  });
});

describe("PR #13 fulfillment / factory-bom source gates", () => {
  it("fulfillment + status-message bind actor from session and require internal auth", () => {
    const fulfillment = readFileSync(
      path.join(process.cwd(), "src/app/api/embed/orders/fulfillment/route.ts"),
      "utf8",
    );
    const status = readFileSync(
      path.join(
        process.cwd(),
        "src/app/api/embed/orders/status-message/route.ts",
      ),
      "utf8",
    );
    expect(fulfillment).toContain("authorizeEmbedRequest");
    expect(fulfillment).toContain("authorizeInternalEmbedOperatorRequest");
    expect(fulfillment).toContain("auth.session.email");
    expect(status).toContain("authorizeInternalEmbedOperatorRequest");
    expect(status).toContain("auth.session.email");
  });

  it("factory-bom APIs enforce isAuthorizedPortalOperatorSession after getPimSession", () => {
    for (const rel of [
      "src/app/embed/factory-bom/api/opportunities/route.ts",
      "src/app/embed/factory-bom/api/finishes/route.ts",
      "src/app/embed/factory-bom/api/sku-check/route.ts",
    ]) {
      const src = readFileSync(path.join(process.cwd(), rel), "utf8");
      expect(src).toContain("getPimSession()");
      expect(src).toContain("isAuthorizedPortalOperatorSession");
      expect(src).toContain("FORBIDDEN_PARTNER");
    }
  });
});

import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it } from "vitest";
import { GET as getBuildVersion } from "@/app/api/build-version/route";
import { BANNED_TERMS_PATTERNS } from "@/lib/intake/copy";
import {
  isPartnerRestrictedInternalPath,
  isPublicUnauthenticatedApiPath,
  shouldHideInternalLedgerPillsForEmbedTopBar,
} from "@/lib/internal-route-guard";
import { proxy } from "@/proxy";

describe("1. Canonical host redirect (*.vercel.app -> https://hub.ccpatio.com)", () => {
  it("308-redirects *.vercel.app GET and HEAD requests for / and /embed/admin/master-catalog preserving path + query", async () => {
    const rootReq = new NextRequest("https://ccpatio-audit-abc123.vercel.app/", {
      method: "GET",
      headers: {
        "x-forwarded-host": "ccpatio-audit-abc123.vercel.app",
      },
    });
    const rootRes = await proxy(rootReq);
    expect(rootRes.status).toBe(308);
    expect(rootRes.headers.get("location")).toBe("https://hub.ccpatio.com/");

    const embedReq = new NextRequest(
      "https://ccpatio-audit-abc123.vercel.app/embed/admin/master-catalog?tab=products&sku=FIN-BRV-ARM-SOF-72X34",
      {
        method: "GET",
        headers: {
          host: "ccpatio-audit-abc123.vercel.app",
        },
      },
    );
    const embedRes = await proxy(embedReq);
    expect(embedRes.status).toBe(308);
    expect(embedRes.headers.get("location")).toBe(
      "https://hub.ccpatio.com/embed/admin/master-catalog?tab=products&sku=FIN-BRV-ARM-SOF-72X34",
    );

    const headReq = new NextRequest(
      "https://ccpatio-audit-preview.vercel.app/partner/primeview-handoff?token=xyz",
      {
        method: "HEAD",
        headers: {
          "x-forwarded-host": "ccpatio-audit-preview.vercel.app",
        },
      },
    );
    const headRes = await proxy(headReq);
    expect(headRes.status).toBe(308);
    expect(headRes.headers.get("location")).toBe(
      "https://hub.ccpatio.com/partner/primeview-handoff?token=xyz",
    );
  });

  it("never redirects machine endpoints on *.vercel.app or localhost / hub.ccpatio.com requests", async () => {
    const machineUrls = [
      "https://ccpatio-audit-abc123.vercel.app/api/inngest",
      "https://ccpatio-audit-abc123.vercel.app/api/webhooks/woocommerce",
      "https://ccpatio-audit-abc123.vercel.app/api/health",
      "https://ccpatio-audit-abc123.vercel.app/api/build-version",
      "https://ccpatio-audit-abc123.vercel.app/_next/static/chunk.js",
    ];

    for (const url of machineUrls) {
      const req = new NextRequest(url, {
        method: "GET",
        headers: { "x-forwarded-host": "ccpatio-audit-abc123.vercel.app" },
      });
      const res = await proxy(req);
      expect(res.status, `unexpected redirect for ${url}`).not.toBe(308);
      expect(res.headers.get("location")).toBeNull();
    }

    const postWebhookReq = new NextRequest(
      "https://ccpatio-audit-abc123.vercel.app/api/webhooks/woocommerce",
      {
        method: "POST",
        headers: { "x-forwarded-host": "ccpatio-audit-abc123.vercel.app" },
      },
    );
    const postWebhookRes = await proxy(postWebhookReq);
    expect(postWebhookRes.status).not.toBe(308);

    const localHosts = [
      { url: "http://localhost:3000/", host: "localhost:3000" },
      { url: "http://127.0.0.1:3000/", host: "127.0.0.1:3000" },
      { url: "http://[::1]:3000/", host: "[::1]:3000" },
      { url: "https://hub.ccpatio.com/", host: "hub.ccpatio.com" },
      {
        url: "https://hub.ccpatio.com/embed/admin/master-catalog",
        host: "hub.ccpatio.com",
      },
    ];

    for (const { url, host } of localHosts) {
      const req = new NextRequest(url, {
        method: "GET",
        headers: { "x-forwarded-host": host },
      });
      const res = await proxy(req);
      expect(res.status, `host ${host} must not 308 redirect`).not.toBe(308);
    }
  });
});

describe("2. Public no-store /api/build-version + BuildVersionGuard", () => {
  const prevSha = process.env.VERCEL_GIT_COMMIT_SHA;
  const prevDep = process.env.VERCEL_DEPLOYMENT_ID;

  afterEach(() => {
    if (prevSha === undefined) delete process.env.VERCEL_GIT_COMMIT_SHA;
    else process.env.VERCEL_GIT_COMMIT_SHA = prevSha;
    if (prevDep === undefined) delete process.env.VERCEL_DEPLOYMENT_ID;
    else process.env.VERCEL_DEPLOYMENT_ID = prevDep;
  });

  it("returns 200 with no-store header without requiring admin auth", async () => {
    process.env.VERCEL_GIT_COMMIT_SHA = "abc1234567890";
    delete process.env.VERCEL_DEPLOYMENT_ID;

    const proxyReq = new NextRequest("https://hub.ccpatio.com/api/build-version", {
      method: "GET",
      headers: { host: "hub.ccpatio.com" },
    });
    const proxyRes = await proxy(proxyReq);
    expect(proxyRes.status).toBe(200);
    expect(proxyRes.headers.get("location")).toBeNull();
    expect(isPublicUnauthenticatedApiPath("/api/build-version")).toBe(true);
    expect(isPartnerRestrictedInternalPath("/api/build-version")).toBe(false);

    const res = await getBuildVersion();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toEqual({ buildId: "abc1234567890" });

    delete process.env.VERCEL_GIT_COMMIT_SHA;
    const localRes = await getBuildVersion();
    expect(localRes.status).toBe(200);
    expect(await localRes.json()).toEqual({ buildId: "local-dev" });
  });

  it("mounts BuildVersionGuard in EcommerceCertificationPortal with plain-English copy and zero banned jargon", () => {
    const guardPath = path.resolve(
      process.cwd(),
      "src/components/BuildVersionGuard.tsx",
    );
    const guardSrc = fs.readFileSync(guardPath, "utf8");
    expect(guardSrc).toContain("/api/build-version");
    expect(guardSrc).toContain('cache: "no-store"');
    expect(guardSrc).toContain("visibilitychange");
    expect(guardSrc).toContain("90_000");
    expect(guardSrc).toContain("local-dev");
    expect(guardSrc).toContain('[role="dialog"]');
    expect(guardSrc).toContain("window.location.reload()");

    const bannerText =
      "A new Hub update is live. Finish saving your current item, then click Reload Now so your screen stays current.";
    expect(guardSrc).toContain(bannerText);
    for (const pattern of BANNED_TERMS_PATTERNS) {
      expect(pattern.test(bannerText), `banned jargon matched: ${pattern}`).toBe(
        false,
      );
    }

    const portalPath = path.resolve(
      process.cwd(),
      "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    );
    const portalSrc = fs.readFileSync(portalPath, "utf8");
    expect(portalSrc).toContain('import BuildVersionGuard from "@/components/BuildVersionGuard"');
    expect(portalSrc).toContain("<BuildVersionGuard />");
  });
});

describe("3. Top terminal bar Sign Out & partner_ecommerce pill scoping", () => {
  it("hides internal ledger/mutation pills for partner_ecommerce while preserving all pills for staff/SuperAdmin/GHL embed", () => {
    expect(
      shouldHideInternalLedgerPillsForEmbedTopBar({
        supabaseEmail: "johnsamuel@primeview.com",
        supabaseRole: "partner_ecommerce",
      }),
    ).toBe(true);

    expect(
      shouldHideInternalLedgerPillsForEmbedTopBar({
        supabaseEmail: "johns@primeview.com",
        supabaseRole: null,
      }),
    ).toBe(true);

    expect(
      shouldHideInternalLedgerPillsForEmbedTopBar({
        supabaseEmail: "yardifox@gmail.com",
        supabaseRole: null,
      }),
    ).toBe(true);

    expect(
      shouldHideInternalLedgerPillsForEmbedTopBar({
        supabaseEmail: null,
        supabaseRole: null,
        embedClaims: {
          email: "johns@primeview.com",
          role: "partner_ecommerce",
        },
      }),
    ).toBe(true);

    // SuperAdmin & @ccpatio.com staff keep all top-bar guardrail pills
    expect(
      shouldHideInternalLedgerPillsForEmbedTopBar({
        supabaseEmail: "rjg.cal@gmail.com",
        supabaseRole: "SuperAdmin",
      }),
    ).toBe(false);

    expect(
      shouldHideInternalLedgerPillsForEmbedTopBar({
        supabaseEmail: "mia@ccpatio.com",
        supabaseRole: null,
      }),
    ).toBe(false);

    // Anonymous ?key= GHL embed session keeps all pills intact
    expect(
      shouldHideInternalLedgerPillsForEmbedTopBar({
        supabaseEmail: null,
        supabaseRole: null,
        embedClaims: { role: "ghl_embed" },
      }),
    ).toBe(false);

    expect(
      shouldHideInternalLedgerPillsForEmbedTopBar({
        supabaseEmail: null,
        supabaseRole: null,
        embedClaims: null,
      }),
    ).toBe(false);
  });

  it("wires Supabase email + Sign Out button into src/app/embed/layout.tsx without altering the 7-pill stack health strip", () => {
    const layoutSrc = fs.readFileSync(
      path.resolve(process.cwd(), "src/app/embed/layout.tsx"),
      "utf8",
    );
    expect(layoutSrc).toContain("shouldHideInternalLedgerPillsForEmbedTopBar");
    expect(layoutSrc).toContain("EmbedTopBarSignOutButton");
    expect(layoutSrc).toContain('data-testid="embed-topbar-user-email"');
    expect(layoutSrc).toContain("{!hideInternalLedgerPills ? (");
    expect(layoutSrc).toContain("Downstream mutations ·");
    expect(layoutSrc).toContain("Woo ledger · {snap.wooLedgerMode}");
    expect(layoutSrc).toContain("QBO ledger · {snap.qboLedgerMode}");
    expect(layoutSrc).toContain("Clover ledger · {snap.cloverLedgerMode}");

    const signOutBtnSrc = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "src/components/embed/EmbedTopBarSignOutButton.tsx",
      ),
      "utf8",
    );
    expect(signOutBtnSrc).toContain('data-testid="embed-topbar-sign-out"');
    expect(signOutBtnSrc).toContain("Sign Out");
    for (const pattern of BANNED_TERMS_PATTERNS) {
      expect(pattern.test("Sign Out")).toBe(false);
    }

    // Verify 7 stack layers remain untouched in executive-stack-health.ts
    const stackSrc = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "src/server/ecommerce/executive-stack-health.ts",
      ),
      "utf8",
    );
    for (const id of [
      "supabase",
      "katana",
      "qbo",
      "woocommerce",
      "ghl",
      "fedex",
      "inngest_dlq",
    ]) {
      expect(stackSrc).toContain(`"${id}"`);
    }
  });
});

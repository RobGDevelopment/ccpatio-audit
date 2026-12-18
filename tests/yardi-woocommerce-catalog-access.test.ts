/**
 * HOTFIX-YARDI-ACCESS — Yardi (PrimeView) gets scoped WooCommerce & catalog
 * data access from a normal Hub login, while Hub internals stay locked out.
 *
 * Both `yardi+pv@primeview.com` and `yardi@primeview.com` (case-insensitive,
 * "+" preserved even when a query string decodes it to a space).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  evaluateLaunchpadRouteAccess,
  canPublishKatanaRecipe,
  canSelfRegisterHubEmail,
  isStorefrontPartnerEmail,
  listActiveModulesForAccess,
  resolveLaunchpadAccess,
} from "@/lib/launchpad-rbac";
import {
  isAuthorizedPortalOperatorSession,
  isPartnerPrincipalForInternalRoutes,
  isPartnerRestrictedInternalPath,
} from "@/lib/internal-route-guard";
import { sanitizeEmbedEmailParam } from "@/lib/embed-auth";
import {
  canAccessEcommercePortal,
  canEditCatalogMerchandising,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  isPartnerSession,
  isTrustedLivePushSession,
} from "@/server/ecommerce/partner-portal-access";
import {
  isOwnerSuperAdminSession,
  readBackofficeNotificationsAndDlq,
} from "@/server/alerts/dlq-readonly";
import { isBackofficeAllowedEmail } from "@/server/backoffice/access";

const { getPimSessionMock, readDlqSnapshotMock, getDbMock, headersMock, supabaseUserMock } =
  vi.hoisted(() => ({
    getPimSessionMock: vi.fn(),
    readDlqSnapshotMock: vi.fn(async () => ({ open: 3, unalerted: 1 })),
    getDbMock: vi.fn(),
    headersMock: vi.fn(async () => new Headers()),
    supabaseUserMock: vi.fn(),
  }));

vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: headersMock,
  cookies: vi.fn(async () => ({ get: () => undefined, getAll: () => [], set: vi.fn() })),
}));
vi.mock("@/utils/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: { getUser: async () => ({ data: { user: supabaseUserMock() } }) },
    from: () => ({
      select: () => ({ eq: () => ({ single: async () => ({ data: null, error: null }) }) }),
    }),
  })),
}));
vi.mock("@/lib/pim-audit", async () => {
  const actual = await vi.importActual<typeof import("@/lib/pim-audit")>("@/lib/pim-audit");
  return { ...actual, getPimSession: getPimSessionMock };
});
vi.mock("@/server/mission-control/health-probes", async () => {
  const actual = await vi.importActual<typeof import("@/server/mission-control/health-probes")>(
    "@/server/mission-control/health-probes",
  );
  return {
    ...actual,
    readDlqSnapshot: readDlqSnapshotMock,
    pingGhl: vi.fn(async () => ({ configured: true, ok: true, authFailed: false, status: 200 })),
  };
});
vi.mock("@/server/ops/keepalive", () => ({
  getSystemHealthSnapshot: vi.fn(async () => ({ heldOrderRows: [] })),
}));
vi.mock("@/server/sre/katana-throttle", async () => {
  const actual = await vi.importActual<typeof import("@/server/sre/katana-throttle")>(
    "@/server/sre/katana-throttle",
  );
  return {
    ...actual,
    getKatanaBucketHealth: vi.fn(async () => ({ tokensAvailable: 60, cooldownMs: 0, throttled: false })),
  };
});
vi.mock("@/server/stock/showroom-snapshot", async () => {
  const actual = await vi.importActual<typeof import("@/server/stock/showroom-snapshot")>(
    "@/server/stock/showroom-snapshot",
  );
  return { ...actual, expireStaleShowroomSyncLock: vi.fn(async () => undefined) };
});
vi.mock("@/server/integrations/qbo/live-token-probe", async () => {
  const actual = await vi.importActual<typeof import("@/server/integrations/qbo/live-token-probe")>(
    "@/server/integrations/qbo/live-token-probe",
  );
  return {
    ...actual,
    probeLiveQboToken: vi.fn(async () => ({ status: "Healthy" as const, detail: "Connected (mock)" })),
  };
});
vi.mock("@/server/woocommerce/woo-catalog-sync", async () => {
  const actual = await vi.importActual<typeof import("@/server/woocommerce/woo-catalog-sync")>(
    "@/server/woocommerce/woo-catalog-sync",
  );
  return {
    ...actual,
    testWooConnection: vi.fn(async () => ({ ok: true as const, host: "ccpatiodev2.primeview.com" })),
  };
});
vi.mock("@/server/ecommerce/fedex-ltl-quote-probe", async () => {
  const actual = await vi.importActual<typeof import("@/server/ecommerce/fedex-ltl-quote-probe")>(
    "@/server/ecommerce/fedex-ltl-quote-probe",
  );
  return {
    ...actual,
    probeFedExLtlLiveQuote: vi.fn(async () => ({
      kind: "live" as const,
      fedexConfigured: true,
      detail: "FedEx LTL mock",
      rateSource: "fedex_api",
      fallbackReason: null,
    })),
  };
});
vi.mock("@/server/db/client", () => ({ getDb: getDbMock }));

const YARDI_EMAILS = ["yardi+pv@primeview.com", "yardi@primeview.com"] as const;

function makeMockStackDb() {
  const chain = {
    from: () => chain,
    leftJoin: () => chain,
    where: () => chain,
    limit: async () => [],
    then: (resolve: (val: unknown[]) => unknown) => Promise.resolve([]).then(resolve),
  };
  return { select: () => chain };
}

afterEach(() => {
  vi.clearAllMocks();
  delete process.env.GHL_EMBED_SECRET;
});

describe("HOTFIX-YARDI-ACCESS: Yardi CAN use WooCommerce & catalog data", () => {
  it.each(YARDI_EMAILS)("%s passes the Master Catalog / E-Commerce gate (any case)", (email) => {
    for (const variant of [email, email.toUpperCase(), `  ${email}  `]) {
      expect(isStorefrontPartnerEmail(variant)).toBe(true);
      expect(canAccessEcommercePortal({ email: variant, role: null })).toBe(true);
      expect(canEditCatalogMerchandising({ email: variant })).toBe(true);
      expect(canSelfRegisterHubEmail(variant)).toBe(true);
    }
  });

  it("restores a '+' that a query string decoded into a space", () => {
    expect(sanitizeEmbedEmailParam("yardi pv@primeview.com")).toBe("yardi+pv@primeview.com");
    expect(sanitizeEmbedEmailParam("Yardi+PV@PrimeView.com")).toBe("yardi+pv@primeview.com");
    expect(sanitizeEmbedEmailParam("yardi@primeview.com")).toBe("yardi@primeview.com");
    expect(sanitizeEmbedEmailParam("{{user.email}}")).toBeNull();
    expect(
      canAccessEcommercePortal({ email: sanitizeEmbedEmailParam("yardi pv@primeview.com"), role: null }),
    ).toBe(true);
  });

  it.each(YARDI_EMAILS)("%s gets only the WOOHUB + GHLHUB (catalog) launchpad tiles", (email) => {
    const access = resolveLaunchpadAccess({ email, role: null });
    expect(access.approved).toBe(true);
    expect(access.isSuperAdmin).toBe(false);
    expect(access.isStorefrontPartner).toBe(true);
    expect(listActiveModulesForAccess(access)).toEqual(["woohub", "ghlhub"]);
  });

  it.each(YARDI_EMAILS)("%s keeps live Woo push from a real Hub login, never via a partner handoff claim", (email) => {
    expect(isTrustedLivePushSession({ email, ghl_role: null })).toBe(true);
    expect(isTrustedLivePushSession({ email, ghl_role: "partner_ecommerce" })).toBe(false);
  });

  it.each(YARDI_EMAILS)(
    "%s Hub login enters /embed/admin/master-catalog without the EXECUTIVE AUTH GATE",
    async (email) => {
      process.env.GHL_EMBED_SECRET = "test-embed-secret-0123456789abcdef";
      getPimSessionMock.mockResolvedValue({ email, name: "Yardi", ghl_role: null });
      supabaseUserMock.mockReturnValue({ id: "u-yardi", email });
      const { resolveMasterCatalogEmbedAuth } = await import(
        "@/server/ecommerce/master-catalog-embed-auth"
      );
      // Normal Hub login (no ?email=) and a GHL-style link whose "+" decoded to a space.
      for (const params of [{}, { email: email.replace("+", " ") }]) {
        const auth = await resolveMasterCatalogEmbedAuth(params);
        expect(auth.ok, JSON.stringify(auth)).toBe(true);
        if (auth.ok) {
          expect(auth.canAccess).toBe(true);
          expect(auth.canFullCatalog).toBe(false);
        }
      }
    },
  );
});

describe("HOTFIX-YARDI-ACCESS: Hub internals stay BLOCKED for Yardi", () => {
  const denied = [
    "/backoffice",
    "/backoffice/notifications",
    "/api/backoffice/refunds",
    "/mission-control",
    "/admin/keys",
    "/api/auth/qbo",
    "/embed/orders",
    "/embed/order-desk",
    "/embed/dispatch",
    "/embed/factory-bom",
    "/api/webhooks/clover",
    "/api/ecommerce/audit-log",
  ];

  it.each(YARDI_EMAILS)("%s is denied every backoffice / ledger / sales-portal route", (email) => {
    for (const pathname of denied) {
      const decision = evaluateLaunchpadRouteAccess({ pathname, email, role: null });
      expect(decision.allowed, `${email} ${pathname}`).toBe(false);
    }
    // Internal Showroom / Order Desk / Live Orders / backoffice are partner-ringfenced in the proxy.
    expect(isPartnerPrincipalForInternalRoutes({ email, ghl_role: null })).toBe(true);
    for (const pathname of ["/showroom", "/embed/orders", "/embed/order-desk", "/backoffice/notifications"]) {
      expect(isPartnerRestrictedInternalPath(pathname)).toBe(true);
    }
    expect(isAuthorizedPortalOperatorSession({ email, name: "Yardi", ghl_role: null })).toBe(false);
    expect(isBackofficeAllowedEmail(email)).toBe(false);
    expect(canPublishKatanaRecipe({ email, ghl_role: null })).toBe(false);
  });

  it.each(YARDI_EMAILS)("%s is denied /backoffice/notifications (dlq-readonly) even with a SuperAdmin role row", async (email) => {
    for (const role of [null, "user", "SuperAdmin", "partner_ecommerce"]) {
      expect(isOwnerSuperAdminSession({ email, role }, { NODE_ENV: "production" })).toBe(false);
      const res = await readBackofficeNotificationsAndDlq(
        { email, role },
        { env: { NODE_ENV: "production" }, db: getDbMock() },
      );
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.status).toBe(403);
    }
  });

  it.each(YARDI_EMAILS)("%s receives zero inngest_dlq / openDlqCount from getExecutiveStackHealthAction", async (email) => {
    const { getExecutiveStackHealthAction } = await import("@/app/embed/admin/master-catalog/actions");
    for (const ghl_role of [null, "partner_ecommerce"]) {
      readDlqSnapshotMock.mockClear();
      getDbMock.mockReturnValue(makeMockStackDb());
      getPimSessionMock.mockResolvedValueOnce({ email, name: "Yardi", ghl_role });
      const res = await getExecutiveStackHealthAction();
      expect(res.ok).toBe(true);
      expect(readDlqSnapshotMock).not.toHaveBeenCalled();
      if (res.ok) {
        expect(res.health.layers.some((layer) => layer.id === "inngest_dlq")).toBe(false);
        expect("openDlqCount" in res.health).toBe(false);
        expect(JSON.stringify(res.health)).not.toMatch(/inngest_dlq|openDlqCount|DLQ/);
      }
    }
  });

  it("does not widen anyone else: johns@ stays partner-only, owner stays SuperAdmin, unknown PrimeView stays out", () => {
    expect(listActiveModulesForAccess(resolveLaunchpadAccess({ email: "johns@primeview.com" }))).toEqual([
      "ghlhub",
    ]);
    expect(resolveLaunchpadAccess({ email: "rjg.cal@gmail.com" }).isSuperAdmin).toBe(true);
    expect(isPartnerPrincipalForInternalRoutes({ email: "mia@ccpatio.com", ghl_role: null })).toBe(false);
    expect(resolveLaunchpadAccess({ email: "yardi2@primeview.com" }).approved).toBe(false);
    expect(canAccessEcommercePortal({ email: "yardi2@primeview.com", role: null })).toBe(false);
    // Existing pinned behaviour for yardi@ inside catalog actions is preserved.
    expect(isPartnerSession({ email: "yardi@primeview.com", ghl_role: null })).toBe(false);
    expect(isPartnerSession({ email: "yardi+pv@primeview.com", ghl_role: null })).toBe(true);
  });
});

/**
 * HOTFIX-YARDI-WOOHUB — drives the real proxy (routing layer), Supabase mocked.
 *
 * Yardi's WOOHUB launchpad tile (/admin/sync-shipping) must open from a Hub
 * login, even with the partner embed cookie the Master Catalog sets, while every
 * other partner-restricted internal route stays blocked.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMBED_TOKEN_HEADER, mintEmbedSessionToken } from "@/lib/embed-auth";
import { isPartnerWoohubToolAccess } from "@/lib/internal-route-guard";

const { supabaseState } = vi.hoisted(() => ({
  supabaseState: {
    user: null as { id: string; email: string } | null,
    role: null as string | null,
  },
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: vi.fn(() => ({
    auth: { getUser: async () => ({ data: { user: supabaseState.user } }) },
    from: () => ({
      select: () => ({
        eq: () => ({
          single: async () =>
            supabaseState.role
              ? { data: { role: supabaseState.role }, error: null }
              : { data: null, error: { message: "no row" } },
        }),
      }),
    }),
  })),
}));

vi.mock("@/lib/supabase-env", async () => {
  const actual = await vi.importActual<typeof import("@/lib/supabase-env")>("@/lib/supabase-env");
  return {
    ...actual,
    getSupabaseUrl: () => "https://supabase.test",
    getSupabasePublishableKey: () => "sb_publishable_test",
  };
});

const { proxy } = await import("@/proxy");

const YARDI_EMAILS = ["yardi@primeview.com", "yardi+pv@primeview.com"] as const;
const SIGNING_SECRET = "test-pim-session-secret-0123456789abcdef";

function signIn(email: string | null, role: string | null = null) {
  supabaseState.user = email ? { id: `u-${email}`, email } : null;
  supabaseState.role = role;
}

async function hit(pathname: string, opts: { partnerCookieFor?: string } = {}) {
  const headers = new Headers({ accept: "text/html" });
  if (opts.partnerCookieFor) {
    const token = await mintEmbedSessionToken(SIGNING_SECRET, undefined, {
      email: opts.partnerCookieFor,
      role: "partner_ecommerce",
    });
    headers.set("cookie", `${EMBED_TOKEN_HEADER}=${token}`);
  }
  return proxy(new NextRequest(`https://hub.ccpatio.com${pathname}`, { headers }));
}

function passedThrough(res: Response): boolean {
  return res.status === 200 && res.headers.get("x-middleware-next") === "1";
}

beforeEach(() => {
  vi.stubEnv("PIM_SESSION_SECRET", SIGNING_SECRET);
});

afterEach(() => {
  vi.unstubAllEnvs();
  signIn(null);
});

describe("HOTFIX-YARDI-WOOHUB: proxy lets Yardi open the WOOHUB tile", () => {
  it.each(YARDI_EMAILS)("%s Hub login opens /admin/sync-shipping", async (email) => {
    signIn(email);
    expect(passedThrough(await hit("/admin/sync-shipping"))).toBe(true);
  });

  it.each(YARDI_EMAILS)(
    "%s still opens /admin/sync-shipping while carrying the Master Catalog partner embed cookie",
    async (email) => {
      signIn(email);
      expect(passedThrough(await hit("/admin/sync-shipping", { partnerCookieFor: email }))).toBe(true);
    },
  );

  it.each(YARDI_EMAILS)("%s partner embed cookie alone (no Hub login) is sent to sign in", async (email) => {
    signIn(null);
    const res = await hit("/admin/sync-shipping", { partnerCookieFor: email });
    expect(passedThrough(res)).toBe(false);
    expect(res.status).toBeGreaterThanOrEqual(300);
    expect(res.status).toBeLessThan(400);
    expect(new URL(res.headers.get("location") ?? "").pathname).toBe("/");
  });
});

describe("HOTFIX-YARDI-WOOHUB: every other internal route stays blocked", () => {
  const blocked = [
    "/admin/dictionary",
    "/admin/keys",
    "/admin/order-triage",
    "/admin/factory-bom",
    "/admin/audit",
    "/showroom",
    "/backoffice/notifications",
    "/mission-control",
  ];

  it.each(YARDI_EMAILS)("%s Hub login is refused on non-WOOHUB internal routes", async (email) => {
    signIn(email);
    for (const pathname of blocked) {
      const res = await hit(pathname);
      expect(passedThrough(res), `${email} ${pathname}`).toBe(false);
    }
    const res = await hit("/admin/dictionary");
    expect(res.status).toBe(403);
  });

  it("partners without a WOOHUB grant (johns@) stay ringfenced off /admin/sync-shipping", async () => {
    signIn("johns@primeview.com");
    const res = await hit("/admin/sync-shipping");
    expect(passedThrough(res)).toBe(false);
  });

  it("owner SuperAdmin is unaffected", async () => {
    signIn("rjg.cal@gmail.com", "SuperAdmin");
    expect(passedThrough(await hit("/admin/sync-shipping"))).toBe(true);
  });

  it("the exemption helper is path- and grant-scoped", () => {
    for (const email of YARDI_EMAILS) {
      expect(isPartnerWoohubToolAccess("/admin/sync-shipping", email)).toBe(true);
      expect(isPartnerWoohubToolAccess("/Admin/Sync-Shipping/", email.toUpperCase())).toBe(true);
      expect(isPartnerWoohubToolAccess("/admin/sync-shipping-evil", email)).toBe(false);
      expect(isPartnerWoohubToolAccess("/admin/dictionary", email)).toBe(false);
      expect(isPartnerWoohubToolAccess("/showroom", email)).toBe(false);
    }
    expect(isPartnerWoohubToolAccess("/admin/sync-shipping", "johns@primeview.com")).toBe(false);
    expect(isPartnerWoohubToolAccess("/admin/sync-shipping", "stranger@example.com")).toBe(false);
    expect(isPartnerWoohubToolAccess("/admin/sync-shipping", null)).toBe(false);
  });
});

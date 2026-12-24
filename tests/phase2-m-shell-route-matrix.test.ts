/**
 * Phase 2 `/m` phone shell: route matrix, proxy Layer 1, R2 carve-out, Layer 2 roster check,
 * open-redirect fuzzing, syncError wiring, jargon scan, manifest/icons.
 * docs/plans/FINAL_VERIFIED_BUILD_PLAN.md §2.6–§2.7.
 *
 * No literal staff emails: identities come from the tracked constants. The one non-approver
 * partner uses the reserved `.invalid` TLD.
 */
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { proxy } from "@/proxy";
import {
  isPartnerPrincipalForInternalRoutes,
  isPartnerRestrictedInternalPath,
  safeMobileNextTarget,
} from "@/lib/internal-route-guard";
import { BANNED_STAFF_UI_JARGON, findBannedUiJargon, M_COPY, MOBILE_THEME_COOKIE } from "@/lib/m/m-copy";
import { ECOMMERCE_CATALOG_APPROVER_EMAILS } from "@/server/ecommerce/ecommerce-32-finish-roster";
import { HUB_STAFF_BOOTSTRAP_EXEC_ADMINS, STAFF_TOKEN_HEADER } from "@/server/staff/roles";
import {
  mintStaffSessionCookie,
  STAFF_SESSION_COOKIE,
  STAFF_SESSION_MAX_AGE_SEC,
} from "@/server/staff/session-cookie";
import { STANDALONE_STAFF_SESSION_COOKIE } from "@/server/staff/staff-auth";
import { requireMobileStaff } from "@/server/staff/m-route-auth";
import type { HubFeatureKey } from "@/server/staff/staff-access";
import { resolveHubSyncBadge, HUB_SYNC_FRESH_MS } from "@/server/stock/hub-sync-freshness";
import manifest from "@/app/manifest";
import { GET as iconGet } from "@/app/(phone)/m/icon/[size]/route";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const HUB = "https://hub.ccpatio.com";

/* ------------------------------------------------------------------ principals */

const internalEmail = HUB_STAFF_BOOTSTRAP_EXEC_ADMINS.map((a) => a.email).find((e) => e.endsWith("@ccpatio.com"));
const partnerApproverEmails = ECOMMERCE_CATALOG_APPROVER_EMAILS.filter((e) =>
  isPartnerPrincipalForInternalRoutes({ email: e }),
);
const OUTSIDE_PARTNER_EMAIL = "outside-partner@example.invalid";

type Principal = { staffId: string; email: string; displayName: string; role: "exec_admin" | "showroom_cs" };
const INTERNAL: Principal = { staffId: "staff-internal", email: internalEmail ?? "", displayName: "Internal", role: "exec_admin" };
const APPROVER_A: Principal = { staffId: "staff-pa", email: partnerApproverEmails[0] ?? "", displayName: "Approver A", role: "showroom_cs" };
const APPROVER_B: Principal = { staffId: "staff-pb", email: partnerApproverEmails[1] ?? "", displayName: "Approver B", role: "showroom_cs" };
const OUTSIDE: Principal = { staffId: "staff-out", email: OUTSIDE_PARTNER_EMAIL, displayName: "Outside", role: "showroom_cs" };

beforeAll(() => {
  // QA-only, generated in-test. Never a real secret.
  vi.stubEnv("PIM_SESSION_SECRET", "phase2-m-shell-test-secret-0123456789abcdef0123456789");
  vi.stubEnv("GHL_EMBED_SECRET", "phase2-m-shell-embed-key-fedcba9876543210");
  vi.stubEnv("MOBILE_APP_SHELL_ENABLED", "1");
});
afterAll(() => {
  vi.unstubAllEnvs();
});

function req(pathname: string, init: { token?: string; cookie?: string; header?: string; host?: string } = {}) {
  const headers = new Headers();
  if (init.token) headers.set("cookie", `${STANDALONE_STAFF_SESSION_COOKIE}=${init.token}`);
  if (init.cookie) headers.set("cookie", init.cookie);
  if (init.header) headers.set(STAFF_TOKEN_HEADER, init.header);
  if (init.host) headers.set("host", init.host);
  return new NextRequest(`${init.host ? `https://${init.host}` : HUB}${pathname}`, { headers });
}

const passes = (res: Response) => res.status === 200 && res.headers.get("x-middleware-next") === "1";

/* ------------------------------------------------------------------ route matrix */

/** "staff": CC Patio staff only; every external partner gets 403 (Stage 4 leadership decision). */
type MobileAccess = "public" | "staff";
type MobileRouteEntry = { access: MobileAccess; feature: HubFeatureKey | null };
/** Every `/m` page and `/api/m` handler must be classified here (unclassified → CI fails). */
const M_ROUTE_MATRIX: Record<string, MobileRouteEntry> = {
  "/m": { access: "staff", feature: null },
  "/m/login": { access: "public", feature: null },
  "/m/icon/[size]": { access: "public", feature: null },
  "/m/products": { access: "staff", feature: "products" },
  "/m/products/[sku]": { access: "staff", feature: "products" },
  "/m/capture": { access: "staff", feature: "capture" },
  "/m/apps": { access: "staff", feature: null },
  "/m/apps/team": { access: "staff", feature: null },
  "/api/m/photos/sign": { access: "staff", feature: "capture" },
  "/api/m/photos/commit": { access: "staff", feature: "capture" },
  "/m/docs": { access: "staff", feature: "docs" },
  "/m/review": { access: "staff", feature: "review" },
  "/api/m/docs/customer": { access: "staff", feature: "docs" },
  "/api/m/docs/private/[docId]/[filename]": { access: "staff", feature: "docs" },
  "/api/m/review/decide": { access: "staff", feature: "review" },
  "/m/delivery": { access: "staff", feature: "orders_delivery" },
  "/m/delivery/[wooOrderId]": { access: "staff", feature: "orders_delivery" },
  "/m/open": { access: "staff", feature: "orders_delivery" },
  "/api/m/delivery/[wooOrderId]": { access: "staff", feature: "orders_delivery" },
  "/api/m/diagnostics/feeds": { access: "staff", feature: "feeds_sentinel" },
};

function listRouteFiles(dir: string, base: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listRouteFiles(full, base));
    else if (/^(page|route)\.tsx?$/.test(entry.name)) out.push(path.relative(base, full));
  }
  return out;
}

function toUrlPath(rel: string, prefix: string): string {
  const segs = rel
    .split(path.sep)
    .slice(0, -1)
    .filter((s) => !/^\(.*\)$/.test(s));
  return `${prefix}${segs.length ? `/${segs.join("/")}` : ""}`.replace(/\/+$/, "") || "/";
}

describe("route matrix: every /m page and /api/m handler is classified", () => {
  const phoneDir = path.join(ROOT, "src/app/(phone)");
  const apiDir = path.join(ROOT, "src/app/api/m");
  const routes = [
    ...listRouteFiles(phoneDir, phoneDir).map((r) => toUrlPath(r, "")),
    ...listRouteFiles(apiDir, apiDir).map((r) => toUrlPath(r, "/api/m")),
  ];

  it("finds the Phase 2, Phase 2.6, Phase 3, Phase 4, Phase 5 and Phase 6 routes", () => {
    expect(routes.sort()).toEqual([
      "/api/m/delivery/[wooOrderId]",
      "/api/m/diagnostics/feeds",
      "/api/m/docs/customer",
      "/api/m/docs/private/[docId]/[filename]",
      "/api/m/photos/commit",
      "/api/m/photos/sign",
      "/api/m/review/decide",
      "/m",
      "/m/apps",
      "/m/apps/team",
      "/m/capture",
      "/m/delivery",
      "/m/delivery/[wooOrderId]",
      "/m/docs",
      "/m/icon/[size]",
      "/m/login",
      "/m/open",
      "/m/products",
      "/m/products/[sku]",
      "/m/review",
    ]);
  });

  it.each(routes)("%s is classified (public routes are only login and icons)", (route) => {
    const entry = M_ROUTE_MATRIX[route];
    expect(entry, `unclassified /m route: ${route}`).toBeDefined();
    if (entry.access === "public") {
      expect(route === "/m/login" || route.startsWith("/m/icon/")).toBe(true);
      expect(entry.feature).toBeNull();
    }
    if (entry.access === "staff") expect(isPartnerRestrictedInternalPath(route)).toBe(true);
  });
});

/* ------------------------------------------------------------------ guard units */

describe("internal-route-guard additions", () => {
  it("has exactly two PrimeView partner approvers and one internal exec in the constants", () => {
    expect(partnerApproverEmails).toHaveLength(2);
    expect(internalEmail).toBeTruthy();
    expect(isPartnerPrincipalForInternalRoutes({ email: INTERNAL.email })).toBe(false);
    expect(isPartnerPrincipalForInternalRoutes({ email: OUTSIDE.email })).toBe(true);
  });

  it("partner-restricts /m and /api/m by exact segment only", () => {
    for (const p of ["/m", "/m/", "/m/products", "/api/m", "/api/m/x", "/M/Apps"]) {
      expect(isPartnerRestrictedInternalPath(p)).toBe(true);
    }
    for (const p of ["/manifest.webmanifest", "/media", "/mobile", "/api/mobile", "/api/media"]) {
      expect(isPartnerRestrictedInternalPath(p)).toBe(false);
    }
    expect(isPartnerRestrictedInternalPath("/mission-control")).toBe(true);
    expect(isPartnerRestrictedInternalPath("/admin/sync-shipping")).toBe(true);
  });

});

describe("safeMobileNextTarget (open-redirect fuzzing)", () => {
  it.each([
    "//evil.com",
    "/\\evil.com",
    "\\\\evil.com",
    "https://evil.com",
    "http://evil.com/m",
    "/m//evil.com",
    "/m/%2F%2Fevil.com",
    "/%2F%2Fevil.com",
    "/m/%5Cevil.com",
    "javascript:alert(1)",
    "/admin",
    "/m/../admin",
    "/mx",
    "/m/login",
    "/m/login?next=/m",
    "/m/login/x",
    "",
    "   ",
    "%E0%A4%A",
  ])("%j → /m", (raw) => {
    expect(safeMobileNextTarget(raw)).toBe("/m");
  });

  it("keeps in-scope targets with their query", () => {
    expect(safeMobileNextTarget("/m/products")).toBe("/m/products");
    expect(safeMobileNextTarget("/m/products?q=sofa")).toBe("/m/products?q=sofa");
    expect(safeMobileNextTarget("/m")).toBe("/m");
    expect(safeMobileNextTarget(null)).toBe("/m");
  });
});

/* ------------------------------------------------------------------ proxy Layer 1 */

describe("proxy: kill switch", () => {
  afterEach(() => vi.stubEnv("MOBILE_APP_SHELL_ENABLED", "1"));

  it("unset → /m 404 and /api/m 503 (before any auth)", async () => {
    vi.stubEnv("MOBILE_APP_SHELL_ENABLED", "");
    expect((await proxy(req("/m"))).status).toBe(404);
    expect((await proxy(req("/m/login"))).status).toBe(404);
    const api = await proxy(req("/api/m/x"));
    expect(api.status).toBe(503);
    expect(await api.json()).toMatchObject({ ok: false, error: "mobile_disabled" });
  });
});

describe("proxy: unauthenticated", () => {
  it("HTML → 307 to /m/login with a safe next; API → 401 JSON", async () => {
    const res = await proxy(req("/m/products"));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(`${HUB}/m/login?next=%2Fm%2Fproducts`);
    const api = await proxy(req("/api/m/products"));
    expect(api.status).toBe(401);
    expect(await api.json()).toMatchObject({ ok: false, error: "unauthenticated" });
    expect(api.headers.get("cache-control")).toBe("no-store");
  });

  it("never sends next to the Supabase desktop login", async () => {
    const res = await proxy(req("/m/apps?x=1"));
    const loc = new URL(res.headers.get("location") ?? "");
    expect(loc.pathname).toBe("/m/login");
    expect(loc.searchParams.get("next")).toBe("/m/apps?x=1");
  });

  it("/m/login and /m/icon/* pass without a session", async () => {
    expect(passes(await proxy(req("/m/login")))).toBe(true);
    expect(passes(await proxy(req("/m/login?next=%2F%2Fevil.com")))).toBe(true);
    expect(passes(await proxy(req("/m/icon/192")))).toBe(true);
  });

  it("tampered, expired and wrong-prefix tokens are refused", async () => {
    const good = await mintStaffSessionCookie(INTERNAL);
    const tampered = `${good.slice(0, -4)}beef`;
    const expired = await mintStaffSessionCookie(INTERNAL, Math.floor(Date.now() / 1000) - STAFF_SESSION_MAX_AGE_SEC - 60);
    const wrongPrefix = good.replace(/^[^.]+/, "ccpatio-embed-sess");
    for (const token of [tampered, expired, wrongPrefix, "", "x.y.z"]) {
      expect((await proxy(req("/m", { token }))).status).toBe(307);
      expect((await proxy(req("/api/m/products", { header: token || "junk" }))).status).toBe(401);
    }
  });

  it("the manifest stays a public asset", async () => {
    expect(passes(await proxy(req("/manifest.webmanifest")))).toBe(true);
  });
});

describe("proxy: internal staff", () => {
  it("reaches every /m page via cookie, header or the CHIPS cookie", async () => {
    const token = await mintStaffSessionCookie(INTERNAL);
    for (const p of ["/m", "/m/products", "/m/apps", "/api/m/status"]) {
      expect(passes(await proxy(req(p, { token })))).toBe(true);
      expect(passes(await proxy(req(p, { header: token })))).toBe(true);
      expect(passes(await proxy(req(p, { cookie: `${STAFF_SESSION_COOKIE}=${token}` })))).toBe(true);
    }
  });

  it("an invalid header never blocks a valid cookie", async () => {
    const token = await mintStaffSessionCookie(INTERNAL);
    const res = await proxy(req("/m/apps", { header: "ccpatio-staff-sess.bad.bad", token }));
    expect(passes(res)).toBe(true);
  });

  it("sets noindex and frame-ancestors 'none' on /m HTML", async () => {
    const res = await proxy(req("/m", { token: await mintStaffSessionCookie(INTERNAL) }));
    expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(res.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });
});

describe("proxy: every external partner gets a clean 403", () => {
  it.each([
    ["PrimeView approver A", APPROVER_A],
    ["PrimeView approver B", APPROVER_B],
    ["outside partner", OUTSIDE],
  ])("%s: terminal 403 page on every /m page and 403 JSON on /api/m (no redirect, no loop)", async (_l, who) => {
    const token = await mintStaffSessionCookie(who);
    for (const p of ["/m", "/m/products", "/m/apps", "/m?blocked=1"]) {
      const res = await proxy(req(p, { token }));
      expect(res.status).toBe(403);
      expect(res.headers.get("location")).toBeNull();
      const html = await res.text();
      expect(html).toContain(M_COPY.partnerBlockedTitle);
      expect(html).toContain("Partner Portal");
      expect(html).not.toContain(who.email);
      expect(findBannedUiJargon(html.replace(/<[^>]+>/g, " "))).toEqual([]);
    }
    for (const p of ["/api/m/products", "/api/m/status"]) {
      const api = await proxy(req(p, { token }));
      expect(api.status).toBe(403);
      expect(await api.json()).toMatchObject({ ok: false, error: "partner_isolated" });
    }
  });
});

describe("proxy: unchanged behaviour outside /m", () => {
  it(".vercel.app → 308 to the hub still runs first", async () => {
    const res = await proxy(req("/m/products", { host: "ccpatio-hub.vercel.app" }));
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe(`${HUB}/m/products`);
  });

  it("GHL frame-ancestors is preserved for /embed/*", async () => {
    const res = await proxy(req("/embed/admin/master-catalog"));
    expect(res.headers.get("content-security-policy") ?? "").toContain("https://app.gohighlevel.com");
  });

  it("desktop / and /api/health stay public", async () => {
    expect(passes(await proxy(req("/")))).toBe(true);
    expect(passes(await proxy(req("/api/health")))).toBe(true);
  });
});

/* ------------------------------------------------------------------ proxy static rules */

describe("proxy static rules", () => {
  const proxySrc = read("src/proxy.ts");

  it("the proxy cookie literal equals STANDALONE_STAFF_SESSION_COOKIE", () => {
    const m = proxySrc.match(/const MOBILE_STANDALONE_SESSION_COOKIE = "([^"]+)"/);
    expect(m?.[1]).toBe(STANDALONE_STAFF_SESSION_COOKIE);
  });

  it("the proxy never imports the DB or staff-auth", () => {
    expect(proxySrc).not.toMatch(/from "@\/server\/staff\/staff-auth"/);
    expect(proxySrc).not.toMatch(/from "@\/server\/db\//);
    expect(proxySrc).not.toMatch(/from "@\/server\/staff\/m-route-auth"/);
  });

  it("the proxy file exports only proxy and config", () => {
    const exports = [...proxySrc.matchAll(/^export\s+(?:async\s+)?(?:function|const|let|class)\s+(\w+)/gm)].map((m) => m[1]);
    expect(exports.sort()).toEqual(["config", "proxy"]);
  });
});

/* ------------------------------------------------------------------ Layer 2 */

describe("requireMobileStaff (Layer 2 roster re-check)", () => {
  const verified = (p: Principal) => ({ ...p, iat: 0, exp: Number.MAX_SAFE_INTEGER });

  it("no signed token → 401 unauthenticated", async () => {
    const res = await requireMobileStaff(
      "/m",
      {},
      { readTokens: async () => ["junk"], resolveVerified: async () => null, hasPartnerSession: async () => false },
    );
    expect(res).toEqual({ ok: false, status: 401, reason: "unauthenticated" });
  });

  it("signed token but inactive roster row → 401 staff_revoked", async () => {
    const token = await mintStaffSessionCookie(INTERNAL);
    const res = await requireMobileStaff("/m", {}, { readTokens: async () => [token], resolveVerified: async () => null });
    expect(res).toEqual({ ok: false, status: 401, reason: "staff_revoked" });
  });

  it("every external partner → 403 partner_isolated, decided before the roster lookup", async () => {
    for (const who of [APPROVER_A, APPROVER_B, OUTSIDE]) {
      const token = await mintStaffSessionCookie(who);
      const resolveVerified = vi.fn(async () => null);
      for (const p of ["/m", "/m/products", "/m/apps"]) {
        expect(await requireMobileStaff(p, {}, { readTokens: async () => [token], resolveVerified })).toEqual({
          ok: false,
          status: 403,
          reason: "partner_isolated",
        });
      }
      expect(resolveVerified).not.toHaveBeenCalled();
    }
  });

  it("internal staff → ok everywhere", async () => {
    const token = await mintStaffSessionCookie(INTERNAL);
    const res = await requireMobileStaff("/m/apps", {}, { readTokens: async () => [token], resolveVerified: async () => verified(INTERNAL) });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.staff.email).toBe(INTERNAL.email);
  });

  it("every /m page and /api/m handler calls requireMobileStaff except /m/login", () => {
    for (const rel of [
      "src/app/(phone)/m/page.tsx",
      "src/app/(phone)/m/products/page.tsx",
      "src/app/(phone)/m/products/[sku]/page.tsx",
      "src/app/(phone)/m/capture/page.tsx",
      "src/app/(phone)/m/apps/page.tsx",
      "src/app/(phone)/m/apps/team/page.tsx",
      "src/app/api/m/photos/sign/route.ts",
      "src/app/api/m/photos/commit/route.ts",
      "src/app/(phone)/m/docs/page.tsx",
      "src/app/(phone)/m/review/page.tsx",
      "src/app/api/m/docs/customer/route.ts",
      "src/app/api/m/docs/private/[docId]/[filename]/route.ts",
      "src/app/api/m/review/decide/route.ts",
      "src/app/(phone)/m/delivery/page.tsx",
      "src/app/(phone)/m/delivery/[wooOrderId]/page.tsx",
      "src/app/(phone)/m/open/page.tsx",
      "src/app/api/m/delivery/[wooOrderId]/route.ts",
      "src/app/api/m/diagnostics/feeds/route.ts",
    ]) {
      expect(read(rel), rel).toMatch(/await requireMobileStaff\("\/(?:api\/)?m[^"]*"(?:,\s*\{[^}]*\})?\)/);
    }
    expect(read("src/app/(phone)/m/products/page.tsx")).toMatch(
      /await requireMobileStaff\("\/m\/products",\s*\{\s*requiredFeature:\s*"products"\s*\}\)/,
    );
    expect(read("src/app/(phone)/m/products/[sku]/page.tsx")).toMatch(
      /await requireMobileStaff\("\/m\/products\/\[sku\]",\s*\{\s*requiredFeature:\s*"products"\s*\}\)/,
    );
    expect(read("src/app/(phone)/m/capture/page.tsx")).toMatch(
      /await requireMobileStaff\("\/m\/capture",\s*\{\s*requiredFeature:\s*"capture"\s*\}\)/,
    );
    // Target-based gating: `target: "proof"` requires `orders_delivery`, other targets require `capture`.
    const signSrc = read("src/app/api/m/photos/sign/route.ts");
    expect(signSrc).toMatch(/peekIsProofTarget\(rawText,\s*oversized\)\s*\?\s*"orders_delivery"\s*:\s*"capture"/);
    expect(signSrc).toMatch(/await requireMobileStaff\("\/api\/m\/photos\/sign",\s*\{\s*requiredFeature\s*\}\)/);
    expect(read("src/app/api/m/photos/commit/route.ts")).toMatch(
      /await requireMobileStaff\("\/api\/m\/photos\/commit",\s*\{\s*requiredFeature:\s*"capture"\s*\}\)/,
    );
    for (const [rel, route, feature] of [
      ["src/app/(phone)/m/docs/page.tsx", "\\/m\\/docs", "docs"],
      ["src/app/(phone)/m/review/page.tsx", "\\/m\\/review", "review"],
      ["src/app/api/m/docs/customer/route.ts", "\\/api\\/m\\/docs\\/customer", "docs"],
      ["src/app/api/m/docs/private/[docId]/[filename]/route.ts", "\\/api\\/m\\/docs\\/private\\/\\[docId\\]\\/\\[filename\\]", "docs"],
      ["src/app/api/m/review/decide/route.ts", "\\/api\\/m\\/review\\/decide", "review"],
      ["src/app/(phone)/m/delivery/page.tsx", "\\/m\\/delivery", "orders_delivery"],
      ["src/app/(phone)/m/delivery/[wooOrderId]/page.tsx", "\\/m\\/delivery\\/\\[wooOrderId\\]", "orders_delivery"],
      ["src/app/(phone)/m/open/page.tsx", "\\/m\\/open", "orders_delivery"],
      ["src/app/api/m/delivery/[wooOrderId]/route.ts", "\\/api\\/m\\/delivery\\/\\[wooOrderId\\]", "orders_delivery"],
      ["src/app/api/m/diagnostics/feeds/route.ts", "\\/api\\/m\\/diagnostics\\/feeds", "feeds_sentinel"],
    ] as const) {
      expect(read(rel), rel).toMatch(
        new RegExp(`await requireMobileStaff\\("${route}",\\s*\\{\\s*requiredFeature:\\s*"${feature}"\\s*\\}\\)`),
      );
    }
    expect(read("src/app/(phone)/m/layout.tsx")).not.toMatch(/requireMobileStaff\(|m-route-auth/);
  });
});

/* ------------------------------------------------------------------ syncError + copy */

describe("syncError closure (AC-2.4)", () => {
  it("a fresh snapshot with a sync error is red", () => {
    const now = Date.now();
    const fresh = new Date(now - 60_000);
    expect(resolveHubSyncBadge(fresh, now).tone).toBe("green");
    expect(resolveHubSyncBadge(fresh, now, { syncError: "Inventory Sync failed" }).tone).toBe("red");
    expect(resolveHubSyncBadge(new Date(now - HUB_SYNC_FRESH_MS + 1000), now, { syncError: "  " }).tone).toBe("green");
  });

  it("Home and Apps pass katana_sync_meta.last_error as syncError with a LIMIT 1 read", () => {
    for (const rel of ["src/app/(phone)/m/page.tsx", "src/app/(phone)/m/apps/page.tsx"]) {
      const src = read(rel);
      expect(src).toMatch(/resolveHubSyncBadge\([^)]*\{\s*syncError: row\?\.lastError/);
      expect(src).toMatch(/\.from\(katana_sync_meta\)[\s\S]{0,120}\.limit\(1\)/);
      expect(src).toMatch(/findBannedUiJargon\(clean\)/);
    }
  });
});

describe("plain-English copy (no vendor jargon on staff screens)", () => {
  it("findBannedUiJargon catches each banned word, including SHA 256", () => {
    for (const term of BANNED_STAFF_UI_JARGON) expect(findBannedUiJargon(`x ${term} y`)).toContain(term);
    expect(findBannedUiJargon("hash SHA 256")).toContain("SHA-256");
    expect(findBannedUiJargon("Website Sync: Practice Mode")).toEqual([]);
  });

  it("every M_COPY string is jargon-free", () => {
    for (const value of Object.values(M_COPY)) expect(findBannedUiJargon(value)).toEqual([]);
  });

  it("JSX text in /m sources is jargon-free and nothing uses browser storage", () => {
    const files = [
      "src/app/(phone)/m/layout.tsx",
      "src/app/(phone)/m/page.tsx",
      "src/app/(phone)/m/login/page.tsx",
      "src/app/(phone)/m/products/page.tsx",
      "src/app/(phone)/m/apps/page.tsx",
      "src/components/m/AssetSheet.tsx",
    ];
    for (const rel of files) {
      const src = read(rel);
      const jsxText = [...src.matchAll(/>([^<>{}]+)</g)].map((m) => m[1]).join(" ");
      expect(findBannedUiJargon(jsxText), rel).toEqual([]);
      expect(src, rel).not.toMatch(/localStorage|sessionStorage/);
    }
  });

  it("client /m code never imports the guard (it would ship staff email lists)", () => {
    for (const rel of ["src/app/(phone)/m/login/page.tsx", "src/components/m/AssetSheet.tsx"]) {
      const src = read(rel);
      expect(src.startsWith('"use client"')).toBe(true);
      expect(src).not.toMatch(/internal-route-guard|ecommerce-32-finish-roster|@\/server\//);
    }
  });
});

/* ------------------------------------------------------------------ login / products / sheet */

describe("login page contract", () => {
  const src = read("src/app/(phone)/m/login/page.tsx");
  it("uses one OTP input with iOS autofill attributes", () => {
    expect(src).toContain('autoComplete="one-time-code"');
    expect(src).toContain('inputMode="numeric"');
    expect(src).toContain("maxLength={6}");
    expect(src).toContain("onPaste=");
  });
  it("maps 404 to the paused notice and 429/503 to plain states", () => {
    expect(src).toMatch(/status === 404\) return \{ tone: "warn", text: M_COPY\.otpPausedNotice \}/);
    expect(src).toMatch(/status === 429/);
    expect(src).toMatch(/status === 503/);
    expect(src).toMatch(/\/api\/auth\/otp\/\$\{action\}/);
    expect(src).toMatch(/safeMobileNextTarget\(/);
  });
});

describe("products page contract", () => {
  const src = read("src/app/(phone)/m/products/page.tsx");
  it("is bounded (LIMIT 30), net-dims only, and selects no cost columns", () => {
    expect(src).toMatch(/const MOBILE_PRODUCTS_PAGE_LIMIT = 30;/);
    expect(src).toMatch(/\.limit\(MOBILE_PRODUCTS_PAGE_LIMIT\)/);
    expect(src).toMatch(/resolveRosterNetDims\(/);
    expect(src).toMatch(/isNull\(ecommerce_listings\.archived_at\)/);
    expect(src).not.toMatch(/wholesale_cost|\.cost\b|base_cost|vendor_sku/);
  });
  it("opens photos in the in-DOM AssetSheet", () => {
    expect(src).toContain("AssetThumbButton");
    expect(read("src/components/m/AssetSheet.tsx")).toMatch(/showModal\(\)/);
    expect(read("src/components/m/AssetSheet.tsx")).not.toMatch(/location\.(href|assign)|window\.open/);
  });
});

/* ------------------------------------------------------------------ manifest / theme */

describe("manifest and icons (AC-2.7)", () => {
  it("is scoped to /m and standalone", () => {
    const m = manifest();
    expect(m.start_url).toBe("/m");
    expect(m.scope).toBe("/m");
    expect(m.display).toBe("standalone");
    expect(m.icons?.map((i) => i.src)).toEqual(["/m/icon/192", "/m/icon/512", "/m/icon/512"]);
  });
  it("serves 192 and 512 PNG icons at the fixed manifest paths, 404 otherwise", async () => {
    for (const size of ["192", "512"]) {
      const res = await iconGet(new Request(`${HUB}/m/icon/${size}`), { params: Promise.resolve({ size }) });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/png");
    }
    const bad = await iconGet(new Request(`${HUB}/m/icon/64`), { params: Promise.resolve({ size: "64" }) });
    expect(bad.status).toBe(404);
  });
});

describe("theme (ADR-2.3)", () => {
  it("is SSR'd from the cookie and scoped to data attributes", () => {
    expect(MOBILE_THEME_COOKIE).toBe("ccpatio_m_theme");
    expect(read("src/app/(phone)/m/layout.tsx")).toMatch(/data-m-theme=\{theme\}/);
    const css = read("src/app/(phone)/m/m-theme.css");
    expect(css).toContain('[data-m-theme="dark"]');
    expect(css).toContain('[data-m-theme="daylight"]');
    expect(read("src/app/(phone)/m/apps/page.tsx")).toMatch(/path: "\/m"/);
  });

  it("daylight text and accent meet 7:1 on the daylight canvas", () => {
    const lum = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) =>
        c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
      );
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a: string, b: string) => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    expect(ratio("#111315", "#faf7f2")).toBeGreaterThanOrEqual(7);
    expect(ratio("#2c3137", "#faf7f2")).toBeGreaterThanOrEqual(7);
    expect(ratio("#ffffff", "#7c2d12")).toBeGreaterThanOrEqual(7);
    expect(ratio("#f5f7fa", "#0c0e12")).toBeGreaterThanOrEqual(7);
    expect(ratio("#c0c7d4", "#0c0e12")).toBeGreaterThanOrEqual(7);
    expect(ratio("#0c0e12", "#e5a93c")).toBeGreaterThanOrEqual(7);
  });
});

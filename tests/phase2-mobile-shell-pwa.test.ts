/**
 * Phase 2 Stage 4 QC regressions (docs/aar/PHASE_2_BUILDER_AAR.md §6).
 *
 * Leadership decision: external partners (PrimeView agency accounts included) are never on the
 * staff roster and never use `/m`. Every partner session gets one deterministic 403 on `/m` and
 * `/api/m/*` (no sign-in bounce, no `/m?blocked=1` loop), while the desktop Partner Portal keeps
 * working. Identities come from tracked constants; the outside partner uses `.invalid`.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/* ---------------------------------------------------------------- fake DB + GHL (no I/O) */

type Write = { op: "insert" | "update"; values: Record<string, unknown> };
const dbWrites: Write[] = [];
vi.mock("@/server/db/client", () => {
  const chain = (result: unknown) => {
    const c: Record<string, unknown> = {};
    for (const k of ["from", "where", "orderBy", "leftJoin", "innerJoin"]) c[k] = () => c;
    c.limit = async () => result;
    c.then = (res: (v: unknown) => unknown) => Promise.resolve(result).then(res);
    return c;
  };
  return {
    getDb: () => ({
      select: () => chain([]),
      insert: () => ({
        values: async (values: Record<string, unknown>) => {
          dbWrites.push({ op: "insert", values });
        },
      }),
      update: () => ({
        set: (values: Record<string, unknown>) => ({
          where: async () => {
            dbWrites.push({ op: "update", values });
          },
        }),
      }),
    }),
  };
});

const ghlUsers: Array<Record<string, string>> = [];
vi.mock("@/server/ghl/private-api", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/server/ghl/private-api")>();
  return {
    ...real,
    readGhlConfig: () => ({ token: "pit-test-only", locationId: "loc-test-only" }),
    ghlGet: async () => ({ ok: true, status: 200, body: { users: ghlUsers } }),
    ghlPost: async () => {
      throw new Error("no outbound POST in tests");
    },
  };
});

import { proxy } from "@/proxy";
import { mintEmbedSessionToken, EMBED_TOKEN_HEADER } from "@/lib/embed-auth";
import * as guard from "@/lib/internal-route-guard";
import { findBannedUiJargon, M_COPY, safeMobileNextTarget } from "@/lib/m/m-copy";
import { ECOMMERCE_CATALOG_APPROVER_EMAILS } from "@/server/ecommerce/ecommerce-32-finish-roster";
import { HUB_STAFF_BOOTSTRAP_CATALOG_APPROVERS, HUB_STAFF_BOOTSTRAP_EXEC_ADMINS } from "@/server/staff/roles";
import { mintStaffSessionCookie, STAFF_SESSION_MAX_AGE_SEC } from "@/server/staff/session-cookie";
import { STANDALONE_STAFF_SESSION_COOKIE } from "@/server/staff/staff-auth";
import { requireMobileStaff } from "@/server/staff/m-route-auth";
import {
  ensureBootstrapCatalogApprovers,
  isExternalPartnerStaffEmail,
  syncGhlUsersIntoHubStaff,
} from "@/server/staff/ghl-staff-sync";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const HUB = "https://hub.ccpatio.com";

const internalEmail = HUB_STAFF_BOOTSTRAP_EXEC_ADMINS.map((a) => a.email).find((e) => e.endsWith("@ccpatio.com"))!;
const partnerApprovers = ECOMMERCE_CATALOG_APPROVER_EMAILS.filter((e) => guard.isPartnerPrincipalForInternalRoutes({ email: e }));
const OUTSIDE = "outside-partner@example.invalid";
const staff = (email: string, staffId = "s-1") => ({ staffId, email, displayName: "QA", role: "showroom_cs" as const });

beforeAll(() => {
  vi.stubEnv("PIM_SESSION_SECRET", "phase2-stage4-test-secret-0123456789abcdef0123456789");
  vi.stubEnv("GHL_EMBED_SECRET", "phase2-stage4-embed-key-fedcba9876543210");
  vi.stubEnv("MOBILE_APP_SHELL_ENABLED", "1");
});
afterAll(() => vi.unstubAllEnvs());
beforeEach(() => {
  dbWrites.length = 0;
  ghlUsers.length = 0;
});

function req(pathname: string, headers: Record<string, string> = {}) {
  return new NextRequest(`${HUB}${pathname}`, { headers: new Headers(headers) });
}
const passes = (res: Response) => res.status === 200 && res.headers.get("x-middleware-next") === "1";
const embedFor = (email: string, role?: "ghl_embed" | "partner_ecommerce") =>
  mintEmbedSessionToken(undefined, undefined, { email, name: "QA", role });

async function expectPartner403(res: Response, api: boolean) {
  expect(res.status).toBe(403);
  expect(res.headers.get("location")).toBeNull();
  if (api) {
    expect(await res.json()).toMatchObject({ ok: false, error: "partner_isolated" });
  } else {
    const html = await res.text();
    expect(html).toContain(M_COPY.partnerBlockedTitle);
    expect(html).toContain("Partner Portal");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  }
}

/* ---------------------------------------------------------------- QC-1: partner isolation */

describe("QC-1 Layer 1: every partner session is a clean 403 on /m (no /m/login bounce)", () => {
  it("there are exactly two external PrimeView approvers in the constants", () => {
    expect(partnerApprovers).toHaveLength(2);
  });

  it.each([...partnerApprovers.map((e, i) => [`approver ${i + 1}`, e]), ["outside partner", OUTSIDE]])(
    "%s with a GHL partner embed session and NO staff token → 403, never 307 /m/login",
    async (_l, email) => {
      for (const role of [undefined, "partner_ecommerce"] as const) {
        const token = await embedFor(email, role);
        for (const p of ["/m", "/m/products", "/m/apps"]) await expectPartner403(await proxy(req(p, { [EMBED_TOKEN_HEADER]: token })), false);
        await expectPartner403(await proxy(req("/m", { cookie: `${EMBED_TOKEN_HEADER}=${token}` })), false);
        await expectPartner403(await proxy(req("/api/m/products", { [EMBED_TOKEN_HEADER]: token })), true);
      }
    },
  );

  it("a forged partner_ecommerce claim on an internal email is still a partner (403)", async () => {
    const token = await embedFor(internalEmail, "partner_ecommerce");
    await expectPartner403(await proxy(req("/m", { [EMBED_TOKEN_HEADER]: token })), false);
  });

  it("an internal (non-partner) embed session without a staff token still goes to /m/login", async () => {
    const token = await embedFor(internalEmail, "ghl_embed");
    const res = await proxy(req("/m/products", { [EMBED_TOKEN_HEADER]: token }));
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(`${HUB}/m/login?next=%2Fm%2Fproducts`);
  });

  it("tampered or expired partner embed tokens are ignored (plain unauthenticated flow)", async () => {
    const good = await embedFor(partnerApprovers[0]!);
    const tampered = `${good.slice(0, -4)}beef`;
    const expired = await mintEmbedSessionToken(undefined, Math.floor(Date.now() / 1000) - 7 * 24 * 3600, {
      email: partnerApprovers[0]!,
    });
    for (const t of [tampered, expired]) {
      expect((await proxy(req("/m", { [EMBED_TOKEN_HEADER]: t }))).status).toBe(307);
      expect((await proxy(req("/api/m/x", { [EMBED_TOKEN_HEADER]: t }))).status).toBe(401);
    }
  });

  it("a partner staff token wins over nothing else: 403 even with a valid internal embed token", async () => {
    const partnerStaff = await mintStaffSessionCookie(staff(partnerApprovers[1]!));
    const internalEmbed = await embedFor(internalEmail, "ghl_embed");
    const res = await proxy(
      req("/m", { cookie: `${STANDALONE_STAFF_SESSION_COOKIE}=${partnerStaff}`, [EMBED_TOKEN_HEADER]: internalEmbed }),
    );
    await expectPartner403(res, false);
  });

  it("/m/login stays public for everyone (the 403 page links to it for shared devices)", async () => {
    const token = await embedFor(partnerApprovers[0]!);
    expect(passes(await proxy(req("/m/login", { [EMBED_TOKEN_HEADER]: token })))).toBe(true);
  });

  it("internal staff are unaffected", async () => {
    const token = await mintStaffSessionCookie(staff(internalEmail));
    for (const p of ["/m", "/m/products", "/m/apps", "/api/m/x"]) {
      expect(passes(await proxy(req(p, { cookie: `${STANDALONE_STAFF_SESSION_COOKIE}=${token}` })))).toBe(true);
    }
  });
});

describe("QC-1 desktop Partner Portal routes keep working for the same partner sessions", () => {
  it("/embed/admin/master-catalog and /partner/primeview-handoff pass the proxy with a partner embed session", async () => {
    const token = await embedFor(partnerApprovers[0]!, "partner_ecommerce");
    const catalog = await proxy(req("/embed/admin/master-catalog", { [EMBED_TOKEN_HEADER]: token }));
    expect(passes(catalog)).toBe(true);
    expect(catalog.headers.get("content-security-policy") ?? "").toContain("https://app.gohighlevel.com");
    expect(passes(await proxy(req("/partner/primeview-handoff", { [EMBED_TOKEN_HEADER]: token })))).toBe(true);
  });

  it("partner ring-fences elsewhere are unchanged (/embed/orders, /showroom → 403)", async () => {
    const token = await embedFor(partnerApprovers[0]!, "partner_ecommerce");
    expect((await proxy(req("/embed/orders", { [EMBED_TOKEN_HEADER]: token }))).status).toBe(403);
    expect((await proxy(req("/showroom", { [EMBED_TOKEN_HEADER]: token }))).status).toBe(403);
  });
});

describe("QC-1 Layer 2 agrees with Layer 1", () => {
  it("a partner staff token → 403 before any roster lookup (no staff_revoked → /m/login bounce)", async () => {
    for (const email of [...partnerApprovers, OUTSIDE]) {
      const token = await mintStaffSessionCookie(staff(email));
      const resolveVerified = vi.fn(async () => null);
      const res = await requireMobileStaff("/m/products", {}, { readTokens: async () => [token], resolveVerified });
      expect(res).toEqual({ ok: false, status: 403, reason: "partner_isolated" });
      expect(resolveVerified).not.toHaveBeenCalled();
    }
  });

  it("no staff token + a verified partner session → 403, not 401", async () => {
    const res = await requireMobileStaff("/m", {}, { readTokens: async () => [], hasPartnerSession: async () => true });
    expect(res).toEqual({ ok: false, status: 403, reason: "partner_isolated" });
    const anon = await requireMobileStaff("/m", {}, { readTokens: async () => [], hasPartnerSession: async () => false });
    expect(anon).toEqual({ ok: false, status: 401, reason: "unauthenticated" });
  });

  it("a roster-resolved partner identity is still 403 (defence in depth)", async () => {
    const token = await mintStaffSessionCookie(staff(internalEmail));
    const res = await requireMobileStaff(
      "/m",
      {},
      { readTokens: async () => [token], resolveVerified: async () => ({ ...staff(OUTSIDE), iat: 0, exp: 9e15 }) },
    );
    expect(res).toEqual({ ok: false, status: 403, reason: "partner_isolated" });
  });

  it("forged / expired / inactive staff tokens are rejected", async () => {
    const good = await mintStaffSessionCookie(staff(internalEmail));
    const forged = `${good.slice(0, -4)}beef`;
    const expired = await mintStaffSessionCookie(staff(internalEmail), Math.floor(Date.now() / 1000) - STAFF_SESSION_MAX_AGE_SEC - 60);
    for (const t of [forged, expired]) {
      expect(await requireMobileStaff("/m", {}, { readTokens: async () => [t], hasPartnerSession: async () => false })).toEqual({
        ok: false,
        status: 401,
        reason: "unauthenticated",
      });
    }
    expect(await requireMobileStaff("/m", {}, { readTokens: async () => [good], resolveVerified: async () => null })).toEqual({
      ok: false,
      status: 401,
      reason: "staff_revoked",
    });
  });

  it("pages render the restricted message on 403 instead of redirecting (no ?blocked=1 loop)", () => {
    for (const rel of ["src/app/(phone)/m/page.tsx", "src/app/(phone)/m/products/page.tsx", "src/app/(phone)/m/apps/page.tsx"]) {
      const src = read(rel);
      expect(src, rel).not.toMatch(/blocked=1/);
      expect(src, rel).toMatch(/data-m-partner-restricted="true"/);
      expect(src, rel).toMatch(/M_COPY\.partnerBlockedBody/);
    }
    expect(read("src/proxy.ts")).not.toMatch(/blocked=1|isCatalogApproverEmail/);
  });

  it("the R2 approver carve-out is gone from the guard", () => {
    expect("isMobileApproverCatalogAccess" in guard).toBe(false);
    expect("MOBILE_APPROVER_CATALOG_PREFIXES" in guard).toBe(false);
  });

  it("the restricted copy points partners to the desktop Partner Portal in plain English", () => {
    expect(M_COPY.partnerBlockedBody).toMatch(/Partner Portal/);
    expect(M_COPY.partnerBlockedBody).toMatch(/computer/);
    expect(findBannedUiJargon(M_COPY.partnerBlockedBody)).toEqual([]);
  });
});

/* ---------------------------------------------------------------- QC-2: no partner roster seeding */

describe("QC-2 external partners are never written to hub_staff_members", () => {
  it("isExternalPartnerStaffEmail: PrimeView + outside are partners, CC Patio staff and exec bootstrap are not", () => {
    for (const e of [...partnerApprovers, OUTSIDE]) expect(isExternalPartnerStaffEmail(e)).toBe(true);
    for (const e of HUB_STAFF_BOOTSTRAP_EXEC_ADMINS.map((s) => s.email)) expect(isExternalPartnerStaffEmail(e)).toBe(false);
  });

  it("ensureBootstrapCatalogApprovers seeds only internal approvers", async () => {
    const inserted = await ensureBootstrapCatalogApprovers();
    const internal = HUB_STAFF_BOOTSTRAP_CATALOG_APPROVERS.filter((s) => !isExternalPartnerStaffEmail(s.email));
    expect(inserted).toBe(internal.length);
    const written = dbWrites.map((w) => String(w.values.email));
    for (const e of partnerApprovers) expect(written).not.toContain(e);
    expect(written.every((e) => !isExternalPartnerStaffEmail(e))).toBe(true);
  });

  it("syncGhlUsersIntoHubStaff skips partner HighLevel users (no insert, no re-activate)", async () => {
    ghlUsers.push(
      { id: "u-1", email: internalEmail, firstName: "Staff" },
      { id: "u-2", email: partnerApprovers[0]!, firstName: "Partner" },
      { id: "u-3", email: OUTSIDE, firstName: "Outside" },
    );
    const result = await syncGhlUsersIntoHubStaff();
    expect(result.ok).toBe(true);
    const written = dbWrites.map((w) => String(w.values.email ?? ""));
    expect(written).toContain(internalEmail);
    expect(written).not.toContain(partnerApprovers[0]);
    expect(written).not.toContain(OUTSIDE);
  });
});

/* ---------------------------------------------------------------- QC-3: redirects, headers, data */

describe("QC-3 redirect + header hardening", () => {
  it.each(["//evil.com", "/\\evil.com", "/m//evil.com", "/m/%2F%2Fevil.com", "https://evil.com", "data:text/html,x", "/admin", "/m/login", "/m/login/"])(
    "safeMobileNextTarget(%j) → /m",
    (raw) => expect(safeMobileNextTarget(raw)).toBe("/m"),
  );

  it("an unauthenticated next= carrying an open-redirect payload is neutralised by the proxy", async () => {
    const res = await proxy(req("/m//evil.com"));
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location")!).searchParams.get("next")).toBe("/m");
  });

  it("kill switch off → 404 on /m pages (login and icons included) and 503 on /api/m", async () => {
    vi.stubEnv("MOBILE_APP_SHELL_ENABLED", "0");
    try {
      for (const p of ["/m", "/m/login", "/m/icon/192", "/m/products"]) expect((await proxy(req(p))).status).toBe(404);
      expect((await proxy(req("/api/m/products"))).status).toBe(503);
    } finally {
      vi.stubEnv("MOBILE_APP_SHELL_ENABLED", "1");
    }
  });
});

describe("QC-3 data safety + copy on /m pages", () => {
  const products = read("src/app/(phone)/m/products/page.tsx");
  const selectBlock = products.slice(products.indexOf(".select({"), products.indexOf(".from(ecommerce_listings)"));

  it("Products selects no cost, margin, supplier, vendor or wholesale column", () => {
    expect(selectBlock.length).toBeGreaterThan(100);
    expect(selectBlock).not.toMatch(/cost|margin|supplier|vendor|wholesale|landed|markup/i);
  });

  it("Products search is trimmed, capped and LIKE-escaped (\\, %, _)", () => {
    expect(products).toMatch(/\.trim\(\)\.slice\(0, SEARCH_MAX_CHARS\)/);
    expect(products).toContain("raw.replace(/[\\\\%_]/g");
  });

  it("Products shows net dimensions from the Phase 0d helper, never crate sizes directly", () => {
    expect(products).toMatch(/resolveRosterNetDims\(/);
    expect(products).toMatch(/dims: formatNetDims\(net\)/);
  });

  it("banned vendor names never appear in rendered /m copy", () => {
    for (const word of ["Supabase", "Inngest", "DLQ", "Katana", "QBO", "Drizzle", "Postgres"]) {
      for (const value of Object.values(M_COPY)) expect(value.toLowerCase()).not.toContain(word.toLowerCase());
    }
  });
});

/* ---------------------------------------------------------------- QC-4: git hygiene */

describe("QC-4 git hygiene", () => {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" });

  it("output/qa and output/pdf are ignored", () => {
    const out = git("check-ignore", "output/qa/x.log", "output/pdf/x.pdf");
    expect(out.trim().split(/\r?\n/)).toHaveLength(2);
  });

  it("Phase 2 touches no migration, schema.ts or package.json", () => {
    const changed = git("diff", "--name-only", "696dabf..caff827", "--", "drizzle", "src/server/db", "package.json", "package-lock.json");
    expect(changed.trim()).toBe("");
  });
});

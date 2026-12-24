/**
 * Packet F8 / F8B — iPhone flight readiness & mobile shell.
 *
 *  P0-7 / P1-22  Cookieless staff identity: /api/auth/staff/verify-otp returns the
 *                signed staff token, the client keeps it (localStorage, expiry
 *                checked) and sends `x-ccpatio-staff-token` on same-origin calls,
 *                so Kian approves from iPhone Safari / LeadConnector with every
 *                cookie blocked. The token must be valid, unexpired and match an
 *                ACTIVE roster row, and only upgrades APPROVALS.
 *  Dropout       Network errors, offline timeouts and 5xx never clear a token;
 *                only an explicit 401/403 does.
 *  P1-22         Absolute 12h cap on the silent embed refresh chain.
 *  Sign-out      Clears localStorage + every CHIPS cookie with `Partitioned`.
 *  Proxy         Dotted non-static paths no longer skip the auth gates.
 *  Mobile        <768px shell classes (header wrap, popover clamp, 16px OTP inputs,
 *                single-column launchpad). md:/lg: untouched.
 *
 * Runs entirely offline against a recording fake DB with real HMAC tokens.
 */
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type FakeOp = {
  kind: "select" | "update" | "insert" | "delete" | "execute";
  table: string | null;
  set?: Record<string, unknown>;
  values?: Record<string, unknown>;
  returning?: boolean;
  inTx: boolean;
};

const fake = vi.hoisted(() => {
  const state = {
    ops: [] as FakeOp[],
    selects: new Map<string, unknown[][]>(),
    inTx: false,
  };
  const tableName = (t: unknown): string | null => {
    if (!t || typeof t !== "object") return null;
    const name = (t as Record<symbol, unknown>)[Symbol.for("drizzle:Name")];
    return typeof name === "string" ? name : null;
  };
  const resolve = (op: FakeOp): unknown => {
    state.ops.push(op);
    if (op.kind === "select") {
      const q = state.selects.get(op.table ?? "") ?? [];
      return q.length > 0 ? q.shift() : [];
    }
    if (op.returning) return [{ id: "row-1" }];
    return [];
  };
  const chain = (op: FakeOp) => {
    const c: Record<string, unknown> = {};
    for (const m of ["leftJoin", "innerJoin", "where", "limit", "orderBy", "groupBy", "for", "onConflictDoNothing"]) {
      c[m] = () => c;
    }
    c.from = (t: unknown) => {
      op.table = tableName(t);
      return c;
    };
    c.set = (v: Record<string, unknown>) => {
      op.set = v;
      return c;
    };
    c.values = (v: Record<string, unknown>) => {
      op.values = v;
      return c;
    };
    c.returning = () => {
      op.returning = true;
      return c;
    };
    c.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) =>
      Promise.resolve().then(() => resolve(op)).then(ok, bad);
    return c;
  };
  const db: Record<string, unknown> = {
    select: () => chain({ kind: "select", table: null, inTx: state.inTx }),
    update: (t: unknown) => chain({ kind: "update", table: tableName(t), inTx: state.inTx }),
    insert: (t: unknown) => chain({ kind: "insert", table: tableName(t), inTx: state.inTx }),
    delete: (t: unknown) => chain({ kind: "delete", table: tableName(t), inTx: state.inTx }),
    execute: async () => [],
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      state.inTx = true;
      try {
        return await fn(db);
      } finally {
        state.inTx = false;
      }
    },
  };
  return { state, db };
});

/** Request context seen by next/headers inside Server Actions. */
const req = vi.hoisted(() => ({
  headers: new Map<string, string>(),
  cookies: new Map<string, string>(),
  cookieSets: [] as Array<{ name: string; value: string; opts: Record<string, unknown> }>,
  redirects: [] as string[],
}));

const sessionState = vi.hoisted(() => ({
  current: null as { email: string; name?: string | null; ghl_role?: string | null } | null,
}));

vi.mock("next/headers", () => ({
  headers: async () => ({
    get: (name: string) => req.headers.get(name.toLowerCase()) ?? null,
  }),
  cookies: async () => ({
    get: (name: string) => (req.cookies.has(name) ? { name, value: req.cookies.get(name)! } : undefined),
    set: (name: string, value: string, opts: Record<string, unknown>) => {
      req.cookieSets.push({ name, value, opts });
    },
    delete: (name: string) => {
      req.cookieSets.push({ name, value: "", opts: { deleted: true } });
    },
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    req.redirects.push(to);
  },
}));
vi.mock("@/server/db/client", () => ({ getDb: () => fake.db, closeDb: async () => undefined }));
vi.mock("@/utils/supabase/server", () => ({
  createClient: async () => ({ auth: { signOut: async () => ({ error: null }) } }),
}));
vi.mock("@/lib/pim-audit", async () => {
  const actual = await vi.importActual<typeof import("@/lib/pim-audit")>("@/lib/pim-audit");
  return {
    ...actual,
    getPimSession: vi.fn(async () => sessionState.current),
    logPimAudit: vi.fn(async () => undefined),
  };
});

import { toggleMiaApproval } from "@/app/embed/admin/master-catalog/actions";
import { setMiaParentApprovalAction } from "@/app/embed/admin/master-catalog/ecommerce/actions";
import { POST as refreshTokenPost } from "@/app/api/embed/refresh-token/route";
import { POST as verifyOtpPost } from "@/app/api/auth/staff/verify-otp/route";
import { signOutEmbedSessionAction } from "@/app/embed/sign-out-action";
import {
  EMBED_REFRESH_CHAIN_MAX_SEC,
  EMBED_TOKEN_HEADER,
  embedRefreshChainExpired,
  getEmbedSessionSigningSecret,
  mintEmbedSessionToken,
  verifyEmbedSessionToken,
} from "@/lib/embed-auth";
import { NAMED_APPROVER_REQUIRED_ERROR } from "@/server/ecommerce/ecommerce-32-finish-roster";
import { hashStaffOtpCode } from "@/server/staff/otp";
import { STAFF_TOKEN_HEADER } from "@/server/staff/roles";
import {
  mintStaffSessionCookie,
  STAFF_SESSION_COOKIE,
  STAFF_SESSION_MAX_AGE_SEC,
  verifyStaffSessionCookie,
} from "@/server/staff/session-cookie";
import {
  resolveStaffSessionFromRequest,
  upgradeToVerifiedCatalogApprover,
} from "@/server/staff/staff-auth";

const ROOT = path.resolve(__dirname, "..");
const src = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const ANON_EMBED = { email: "ghl-embed@ccpatio.com", name: "GHL Embed", ghl_role: "ghl_embed" };
const KIAN = { staffId: "staff-kian", email: "kian@ccpatio.com", displayName: "Kian", role: "exec_admin" as const };
const PAULA = { staffId: "staff-paula", email: "paula@ccpatio.com", displayName: "Paula", role: "showroom_cs" as const };

function queueSelect(table: string, rows: unknown[]) {
  const q = fake.state.selects.get(table) ?? [];
  q.push(rows);
  fake.state.selects.set(table, q);
}
const opsOn = (kind: FakeOp["kind"], table: string) =>
  fake.state.ops.filter((o) => o.kind === kind && o.table === table);

beforeAll(() => {
  // QA-only, generated in-test. Never a real secret.
  vi.stubEnv("PIM_SESSION_SECRET", "f8-test-session-secret-0123456789abcdef0123456789");
  vi.stubEnv("GHL_EMBED_SECRET", "f8-test-embed-key-fedcba9876543210");
});
afterAll(() => {
  vi.unstubAllEnvs();
});
beforeEach(() => {
  fake.state.ops = [];
  fake.state.selects = new Map();
  fake.state.inTx = false;
  req.headers = new Map();
  req.cookies = new Map();
  req.cookieSets = [];
  req.redirects = [];
  sessionState.current = null;
});

describe("cookieless iPhone: Kian approves with the x-ccpatio-staff-token header", () => {
  function queueApprovalRows() {
    queueSelect("sku_mappings", [{ attributes: { mia_phase1_approved: false }, version: 4 }]);
    queueSelect("ecommerce_listings", [{ status: "pending", reviewedBy: null, reviewedAt: null }]);
  }

  it("anonymous ?key= iframe + verified Kian header token (no cookies) → approved as Kian", async () => {
    sessionState.current = ANON_EMBED;
    req.headers.set(STAFF_TOKEN_HEADER, await mintStaffSessionCookie(KIAN));
    queueSelect("hub_staff_members", [{ email: "kian@ccpatio.com", isActive: true }]);
    queueApprovalRows();

    const res = await toggleMiaApproval("FIN-IRW-SOF-84X36", true);
    expect(res.ok).toBe(true);
    expect(req.cookies.size).toBe(0);
    const listingWrite = opsOn("update", "ecommerce_listings")[0];
    expect(listingWrite?.inTx).toBe(true);
    expect(listingWrite?.set).toMatchObject({
      mia_approval_status: "approved",
      mia_reviewed_by: "kian@ccpatio.com",
    });
    expect(opsOn("update", "sku_mappings")[0]?.set).toMatchObject({ updated_by: "kian@ccpatio.com" });
  });

  it("works for the parent approval panel too (setMiaParentApprovalAction)", async () => {
    sessionState.current = ANON_EMBED;
    req.headers.set(STAFF_TOKEN_HEADER, await mintStaffSessionCookie(KIAN));
    queueSelect("hub_staff_members", [{ email: "kian@ccpatio.com", isActive: true }]);
    const res = await setMiaParentApprovalAction({ parentSku: "FIN-A", status: "approved" });
    expect(res).not.toEqual({ ok: false, error: NAMED_APPROVER_REQUIRED_ERROR });
  });

  it("an expired iframe embed token (no session) still lets verified Kian approve", async () => {
    sessionState.current = null;
    req.headers.set(STAFF_TOKEN_HEADER, await mintStaffSessionCookie(KIAN));
    queueSelect("hub_staff_members", [{ email: "kian@ccpatio.com", isActive: true }]);
    queueApprovalRows();
    expect((await toggleMiaApproval("FIN-IRW-SOF-84X36", true)).ok).toBe(true);
  });

  it.each([
    ["no staff token", async (): Promise<string | null> => null, [] as unknown[]],
    ["deactivated roster row", async () => mintStaffSessionCookie(KIAN), [{ email: "kian@ccpatio.com", isActive: false }]],
    ["roster email mismatch", async () => mintStaffSessionCookie(KIAN), [{ email: "someone@ccpatio.com", isActive: true }]],
    [
      "expired token (31 days old)",
      async () => mintStaffSessionCookie(KIAN, Math.floor(Date.now() / 1000) - STAFF_SESSION_MAX_AGE_SEC - 86400),
      [{ email: "kian@ccpatio.com", isActive: true }],
    ],
    [
      "tampered signature",
      async () => `${(await mintStaffSessionCookie(KIAN)).slice(0, -4)}beef`,
      [{ email: "kian@ccpatio.com", isActive: true }],
    ],
    ["verified but NOT an approver (Paula)", async () => mintStaffSessionCookie(PAULA), [{ email: "paula@ccpatio.com", isActive: true }]],
  ] as const)("anonymous ?key= with %s → 403 and no writes", async (_label, token, roster) => {
    sessionState.current = ANON_EMBED;
    const t = await token();
    if (t) req.headers.set(STAFF_TOKEN_HEADER, t);
    queueSelect("hub_staff_members", [...roster]);
    const res = await toggleMiaApproval("FIN-IRW-SOF-84X36", true);
    expect(res).toEqual({ ok: false, error: NAMED_APPROVER_REQUIRED_ERROR });
    expect(fake.state.ops.filter((o) => o.kind !== "select")).toHaveLength(0);
  });

  it("the upgrade is approval-only and never replaces a session that can already approve", async () => {
    const mia = { email: "mia@ccpatio.com", name: "Mia", ghl_role: "SuperAdmin" };
    req.headers.set(STAFF_TOKEN_HEADER, await mintStaffSessionCookie(KIAN));
    const out = await upgradeToVerifiedCatalogApprover(mia, (s) => s.email === "mia@ccpatio.com");
    expect(out).toBe(mia);
    expect(fake.state.ops).toHaveLength(0); // no roster lookup needed
  });

  it("the CHIPS cookie path still works where cookies are allowed (desktop)", async () => {
    sessionState.current = ANON_EMBED;
    req.cookies.set(STAFF_SESSION_COOKIE, await mintStaffSessionCookie(KIAN));
    queueSelect("hub_staff_members", [{ email: "kian@ccpatio.com", isActive: true }]);
    queueApprovalRows();
    expect((await toggleMiaApproval("FIN-IRW-SOF-84X36", true)).ok).toBe(true);
  });

  it("API routes read the header first and fall back to a valid cookie", async () => {
    const token = await mintStaffSessionCookie(KIAN);
    queueSelect("hub_staff_members", [{ email: KIAN.email, isActive: true }]);
    queueSelect("hub_staff_members", [{ email: KIAN.email, isActive: true }]);
    const viaHeader = await resolveStaffSessionFromRequest(
      new Request("https://hub.ccpatio.com/api/auth/staff/session", {
        headers: { [STAFF_TOKEN_HEADER]: token },
      }),
    );
    expect(viaHeader?.email).toBe("kian@ccpatio.com");
    const badHeaderGoodCookie = await resolveStaffSessionFromRequest(
      new Request("https://hub.ccpatio.com/api/auth/staff/session", {
        headers: {
          [STAFF_TOKEN_HEADER]: "garbage",
          cookie: `${STAFF_SESSION_COOKIE}=${encodeURIComponent(token)}`,
        },
      }),
    );
    expect(badHeaderGoodCookie?.email).toBe("kian@ccpatio.com");
  });

  it("verify-otp returns the signed staff token alongside the Partitioned cookie", async () => {
    queueSelect("hub_staff_members", [
      { id: KIAN.staffId, email: KIAN.email, display_name: "Kian", role: "exec_admin", is_active: true },
    ]);
    queueSelect("hub_staff_otp_challenges", [
      {
        id: "chal-1",
        staff_id: KIAN.staffId,
        code_sha256: hashStaffOtpCode("482913"),
        expires_at: new Date(Date.now() + 5 * 60_000),
        attempts: 0,
        consumed_at: null,
      },
    ]);
    const res = await verifyOtpPost(
      new Request("https://hub.ccpatio.com/api/auth/staff/verify-otp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-ccpatio-embed-key": "f8-test-embed-key-fedcba9876543210",
        },
        body: JSON.stringify({ email: KIAN.email, code: "482913", challengeId: "chal-1" }),
      }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as {
      staffToken?: string;
      staffTokenHeader?: string;
      staffTokenExpiresAt?: number;
    };
    expect(body.staffTokenHeader).toBe(STAFF_TOKEN_HEADER);
    const claims = await verifyStaffSessionCookie(body.staffToken);
    expect(claims?.email).toBe("kian@ccpatio.com");
    expect(body.staffTokenExpiresAt).toBe(claims?.exp);
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${STAFF_SESSION_COOKIE}=`);
    expect(setCookie).toMatch(/Partitioned/);
    expect(setCookie).toMatch(/SameSite=None/);
    expect(setCookie).toMatch(/Secure/);
  });
});

describe("client token store, dropout guard and Server Action header", () => {
  type Provider = typeof import("@/components/embed/EmbedSessionProvider");

  async function withBrowser<T>(fn: (p: Provider, store: Map<string, string>, seen: Request[]) => Promise<T>) {
    const store = new Map<string, string>();
    const seen: Request[] = [];
    const localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
    const baseFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(new Request(new URL(String(input instanceof Request ? input.url : input), "https://hub.ccpatio.com"), init));
      return new Response("{}", { status: 200 });
    };
    const win = {
      localStorage,
      location: { href: "https://hub.ccpatio.com/embed/admin/master-catalog", origin: "https://hub.ccpatio.com" },
      fetch: baseFetch,
    };
    vi.stubGlobal("window", win);
    vi.resetModules();
    try {
      const p = await import("@/components/embed/EmbedSessionProvider");
      return await fn(p, store, seen);
    } finally {
      vi.unstubAllGlobals();
    }
  }

  it("network errors, offline timeouts and 5xx keep the token; only 401/403 clear it", async () => {
    await withBrowser(async (p) => {
      for (const transient of [null, 0, 408, 429, 500, 502, 503, 504]) {
        expect(p.classifyAuthResponse(transient)).toBe("keep");
      }
      expect(p.classifyAuthResponse(401)).toBe("clear");
      expect(p.classifyAuthResponse(403)).toBe("clear");
    });
  });

  it("the staff token persists with an expiry check and is dropped once expired", async () => {
    await withBrowser(async (p, store) => {
      const now = Math.floor(Date.now() / 1000);
      p.saveStaffToken("tok-valid", now + 3600);
      expect(p.readStaffToken(now)).toBe("tok-valid");
      p.saveStaffToken("tok-old", now - 1);
      expect(p.readStaffToken(now)).toBeNull();
      expect(store.has(p.STAFF_TOKEN_STORAGE_KEY)).toBe(false);
      store.set(p.STAFF_TOKEN_STORAGE_KEY, "{not json");
      expect(p.readStaffToken(now)).toBeNull();
    });
  });

  it("every same-origin fetch (incl. Server Action POSTs) carries the staff token; cross-origin never does", async () => {
    await withBrowser(async (p, _store, seen) => {
      p.saveStaffToken("tok-kian", Math.floor(Date.now() / 1000) + 3600);
      // Module import already installed the wrapper (before any child effect).
      await window.fetch("/embed/admin/master-catalog", {
        method: "POST",
        headers: { "Next-Action": "abc123", Accept: "text/x-component" },
      });
      expect(seen[0]?.headers.get(STAFF_TOKEN_HEADER)).toBe("tok-kian");
      expect(seen[0]?.headers.get("Next-Action")).toBe("abc123");

      await window.fetch("https://ccpatiodev2.primeview.com/wp-json/wc/v3/products");
      expect(seen[1]?.headers.get(STAFF_TOKEN_HEADER)).toBeNull();

      p.installStaffTokenFetch(); // idempotent: no double wrapping
      await window.fetch("/api/auth/staff/session");
      expect(seen[2]?.headers.get(STAFF_TOKEN_HEADER)).toBe("tok-kian");
    });
  });

  it("sign-out clears the stored staff token", async () => {
    await withBrowser(async (p, store) => {
      p.saveStaffToken("tok-kian", Math.floor(Date.now() / 1000) + 3600);
      p.clearClientSessionStorage();
      expect(store.has(p.STAFF_TOKEN_STORAGE_KEY)).toBe(false);
    });
  });

  it("StaffIdentityPill keeps the signed-in state on a network drop and stores the token on verify", () => {
    const pill = src("src/app/embed/admin/master-catalog/ecommerce/StaffIdentityPill.tsx");
    expect(pill).toMatch(/classifyAuthResponse\(status\) === "clear"/);
    expect(pill).toMatch(/saveStaffToken\(data\.staffToken, data\.staffTokenExpiresAt\)/);
    expect(pill).toMatch(/\[STAFF_TOKEN_HEADER\]: storedToken/);
    expect(pill).toMatch(/clearStaffToken\(\);\s*setStaff\(null\);\s*setMembers\(\[\]\);/);
    const provider = src("src/components/embed/EmbedSessionProvider.tsx");
    expect(provider).toMatch(/refresh_chain_expired/);
    expect(provider).toMatch(/addEventListener\("online"/);
  });
});

describe("P1-22 absolute refresh-chain cap", () => {
  const nowSec = () => Math.floor(Date.now() / 1000);
  async function refreshWith(token: string) {
    return refreshTokenPost(
      new Request("https://hub.ccpatio.com/api/embed/refresh-token", {
        method: "POST",
        headers: { [EMBED_TOKEN_HEADER]: token },
      }),
    );
  }

  it("a handshake token refreshes and the successor carries the chain origin", async () => {
    const iat = nowSec() - 60;
    const res = await refreshWith(await mintEmbedSessionToken(getEmbedSessionSigningSecret(), iat));
    expect(res.status).toBe(200);
    const { token } = (await res.json()) as { token: string };
    const claims = await verifyEmbedSessionToken(token);
    expect(claims?.oat).toBe(iat);
  });

  it("a chain inside 12h keeps refreshing with the ORIGINAL origin (no reset)", async () => {
    const origin = nowSec() - 6 * 3600;
    const res = await refreshWith(
      await mintEmbedSessionToken(getEmbedSessionSigningSecret(), nowSec() - 30, { originIat: origin }),
    );
    expect(res.status).toBe(200);
    const claims = await verifyEmbedSessionToken(((await res.json()) as { token: string }).token);
    expect(claims?.oat).toBe(origin);
  });

  it("past the cap the refresh is refused with refresh_chain_expired (token itself still valid)", async () => {
    const live = await mintEmbedSessionToken(getEmbedSessionSigningSecret(), nowSec() - 30, {
      originIat: nowSec() - EMBED_REFRESH_CHAIN_MAX_SEC - 60,
    });
    const res = await refreshWith(live);
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: string }).error).toBe("refresh_chain_expired");
    expect(await verifyEmbedSessionToken(live)).not.toBeNull();
  });

  it("pure helper: cap is 12h and an origin later than iat is ignored", () => {
    expect(EMBED_REFRESH_CHAIN_MAX_SEC).toBe(12 * 3600);
    const n = 1_800_000_000;
    expect(embedRefreshChainExpired({ iat: n - 10, oat: n - 13 * 3600 }, n)).toBe(true);
    expect(embedRefreshChainExpired({ iat: n - 10, oat: n - 3600 }, n)).toBe(false);
    expect(embedRefreshChainExpired({ iat: n - 10, oat: n + 999 }, n)).toBe(false);
  });
});

describe("sign-out session hygiene", () => {
  it("expires the embed, mirror and staff CHIPS cookies WITH Partitioned, and the partner check-in", async () => {
    await signOutEmbedSessionAction();
    const byName = new Map(req.cookieSets.map((c) => [c.name, c.opts]));
    for (const name of ["ccpatio-embed-auth", EMBED_TOKEN_HEADER, STAFF_SESSION_COOKIE]) {
      expect(byName.get(name)).toMatchObject({ maxAge: 0, partitioned: true, secure: true, sameSite: "none", path: "/" });
    }
    expect(byName.get("ccpatio-partner-checkin")).toMatchObject({ maxAge: 0, path: "/" });
    // A plain delete() would leave the partitioned copy alive in the GHL iframe.
    expect(req.cookieSets.some((c) => c.opts.deleted)).toBe(false);
    expect(req.redirects).toEqual(["/"]);
  });

  it("the top-bar Sign Out clears client storage before the server action", () => {
    const btn = src("src/components/embed/EmbedTopBarSignOutButton.tsx");
    expect(btn.indexOf("clearClientSessionStorage()")).toBeGreaterThan(-1);
    expect(btn.indexOf("clearClientSessionStorage()")).toBeLessThan(btn.indexOf("await signOutEmbedSessionAction()"));
  });
});

describe("proxy: dotted non-static paths no longer skip the gates", () => {
  const proxy = src("src/proxy.ts");
  it("drops the blanket includes('.') exemption", () => {
    expect(proxy).not.toMatch(/pathname\.includes\("\."\)/);
    expect(proxy).toMatch(/STATIC_ASSET_EXTENSION\.test\(pathname\)/);
    expect(proxy).toMatch(/!isProtectedPath\(pathname\) && !isPartnerRestrictedInternalPath\(pathname\)/);
  });
  it("public 3D assets keep their extensions in the allowlist", () => {
    for (const ext of ["hdr", "ktx2", "png", "json", "wasm", "js"]) {
      expect(proxy).toMatch(new RegExp(`\\b${ext}\\b`));
    }
  });
});

describe("F8B mobile shell (<768px only)", () => {
  const portal = src("src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx");
  const pill = src("src/app/embed/admin/master-catalog/ecommerce/StaffIdentityPill.tsx");
  const launchpad = src("src/components/ExecutiveLaunchpad.tsx");

  it("catalog header wraps so Staff Sign-In / Stack Health / Activity never overlap the title", () => {
    expect(portal).toMatch(/data-testid="portal-header"/);
    expect(portal).toMatch(/max-md:h-auto max-md:flex-wrap/);
    expect(portal).toMatch(/whitespace-nowrap max-md:whitespace-normal/);
    // Desktop header classes are untouched.
    expect(portal).toMatch(/sticky top-0 z-30 flex h-12 items-center justify-between gap-3/);
  });
  it("Stack Health popover is clamped to the viewport with wrapping pills", () => {
    expect(portal).toMatch(/max-md:max-w-\[calc\(100vw-1\.5rem\)\]/);
    expect(portal).toMatch(/max-md:\[&_\.flex\]:flex-wrap/);
    expect(portal).toMatch(/w-\[420px\]/); // desktop width kept
  });
  it("phones can close the fixed Stack Health panel (it covers its own summary)", () => {
    expect(portal).toMatch(/data-testid="stack-health-popover-close"/);
    expect(portal).toMatch(/closest\("details"\)/);
    expect(portal).toMatch(/hidden w-full items-center justify-center[^"]*max-md:inline-flex/);
  });
  it("filter toolbar and cards get 44px targets and no forced width", () => {
    expect(portal).toMatch(/relative w-64 max-md:w-full/);
    expect(portal).toMatch(/max-md:\[&_button\]:min-h-11/);
  });
  it("family-card header blocks stack full-width on phones (no squeezed title column)", () => {
    expect(portal).toMatch(/max-md:\[&_section>header>\*\]:basis-full max-md:\[&_section>header>\*\]:w-full/);
  });
  it("phones can dismiss the Staff Sign-In sheet without a code (no Escape key on iOS)", () => {
    expect(pill).toMatch(/data-testid="staff-identity-modal-close"/);
    expect(pill).toMatch(/onClick=\{\(\) => setOpen\(false\)\}/);
  });
  it("Staff Sign-In / OTP inputs are 16px with numeric one-time-code", () => {
    expect(pill).toMatch(/inputMode="numeric"/);
    expect(pill).toMatch(/autoComplete="one-time-code"/);
    expect((pill.match(/max-md:text-base/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });
  it("Executive Launchpad stacks single-column below 768px", () => {
    expect(launchpad).toMatch(/grid grid-cols-1 gap-4 md:grid-cols-2/);
    expect(launchpad).not.toMatch(/sm:grid-cols-2/);
  });
});

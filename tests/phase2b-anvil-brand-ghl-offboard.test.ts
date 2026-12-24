/**
 * Phase 2.5: Anvil internal platform brand boundary & automated GoHighLevel offboarding.
 * docs/plans/FINAL_VERIFIED_BUILD_PLAN.md §2b.6–§2b.7.
 *
 * Offline only: recording fake DB + mocked GHL client (ghlPost throws if called).
 * Zero literal staff emails: identities derive from tracked constants or `.invalid`.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type FakeOp = {
  kind: "select" | "update" | "insert" | "delete" | "execute";
  table: string | null;
  set?: Record<string, unknown>;
  values?: Record<string, unknown>;
  returning?: boolean;
  inTx?: boolean;
};

const fake = vi.hoisted(() => {
  const state = {
    ops: [] as FakeOp[],
    selects: new Map<string, unknown[][]>(),
    throwOnSelect: false,
    updateReturning: undefined as unknown[] | undefined,
    inTx: false,
    transactions: 0,
    throwOnInsertInto: null as string | null,
  };
  const tableName = (t: unknown): string | null => {
    if (!t || typeof t !== "object") return null;
    const name = (t as Record<symbol, unknown>)[Symbol.for("drizzle:Name")];
    return typeof name === "string" ? name : null;
  };
  const resolve = (op: FakeOp): unknown => {
    op.inTx = state.inTx;
    state.ops.push(op);
    if (op.kind === "insert" && state.throwOnInsertInto && op.table === state.throwOnInsertInto) {
      throw new Error("simulated insert failure");
    }
    if (op.kind === "select") {
      if (state.throwOnSelect) throw new Error("simulated db failure");
      const q = state.selects.get(op.table ?? "") ?? [];
      return q.length > 0 ? q.shift() : [];
    }
    if (op.kind === "update" && op.returning) {
      return state.updateReturning ?? [{ id: "updated-row" }];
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
    select: () => chain({ kind: "select", table: null }),
    update: (t: unknown) => chain({ kind: "update", table: tableName(t) }),
    insert: (t: unknown) => chain({ kind: "insert", table: tableName(t) }),
    delete: (t: unknown) => chain({ kind: "delete", table: tableName(t) }),
    execute: async () => [],
  };
  db.transaction = async (fn: (tx: unknown) => Promise<unknown>) => {
    state.transactions += 1;
    state.inTx = true;
    try {
      return await fn(db);
    } finally {
      state.inTx = false;
    }
  };
  return { state, db };
});

const ghlMock = vi.hoisted(() => ({
  getBody: { users: [] as Array<Record<string, unknown>>, meta: undefined as Record<string, unknown> | undefined },
  getOk: true,
  getError: "GoHighLevel returned 503.",
  getCalls: 0,
}));

vi.mock("@/server/db/client", () => ({ getDb: () => fake.db, closeDb: async () => undefined }));
vi.mock("@/server/ghl/private-api", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/server/ghl/private-api")>();
  return {
    ...real,
    readGhlConfig: () => ({ token: "pit-test-only", locationId: "loc-test-only" }),
    ghlGet: async () => {
      ghlMock.getCalls += 1;
      if (!ghlMock.getOk) return { ok: false, error: ghlMock.getError };
      const body: Record<string, unknown> = { users: ghlMock.getBody.users };
      if (ghlMock.getBody.meta) body.meta = ghlMock.getBody.meta;
      return { ok: true, body, locationId: "loc-test-only" };
    },
    ghlPost: async () => {
      throw new Error("no outbound POST in Phase 2.5 tests");
    },
  };
});

import manifest from "@/app/manifest";
import { GET as iconGet } from "@/app/(phone)/m/icon/[size]/route";
import {
  ANVIL_APP_DESCRIPTION,
  ANVIL_APP_NAME,
  ANVIL_ATTRIBUTION,
  ANVIL_ICON_MARK,
  ANVIL_SHORT_NAME,
  ANVIL_WORKSPACE_BADGE,
  CUSTOMER_BANNED_BRAND_TERMS,
  findInternalBrandLeak,
} from "@/lib/brand/anvil-config";
import { isPartnerPrincipalForInternalRoutes } from "@/lib/internal-route-guard";
import { findBannedUiJargon, M_COPY } from "@/lib/m/m-copy";
import { ECOMMERCE_PORTAL_SUPERADMIN_EMAILS } from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  isInternalOffboardSuperAdmin,
  OFFBOARD_MAX_REMOVAL_RATIO,
  OFFBOARD_ROSTER_CAP,
  offboardProtectedEmails,
  offboardSyncMode,
  planGhlOffboard,
  type OffboardGhlSnapshot,
  type OffboardRosterRow,
} from "@/server/staff/ghl-offboard-policy";
import {
  fetchGhlLocationUsers,
  refreshTeamAccess,
  syncGhlUsersIntoHubStaff,
  type FetchGhlLocationUsersResult,
} from "@/server/staff/ghl-staff-sync";
import { HUB_STAFF_BOOTSTRAP_EXEC_ADMINS, STAFF_TOKEN_HEADER } from "@/server/staff/roles";
import { mintStaffSessionCookie, STAFF_SESSION_COOKIE } from "@/server/staff/session-cookie";
import {
  resolveStaffSessionFromRequest,
  STANDALONE_STAFF_SESSION_COOKIE,
} from "@/server/staff/staff-auth";
import { resetStaffAccessSchemaStateCacheForTests } from "@/server/staff/staff-access";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const HUB = "https://hub.ccpatio.com";

const internalExecEmail =
  HUB_STAFF_BOOTSTRAP_EXEC_ADMINS.map((a) => a.email).find((e) => e.endsWith("@ccpatio.com"))!;
const partnerSuperAdminEmail =
  ECOMMERCE_PORTAL_SUPERADMIN_EMAILS.find((e) => isPartnerPrincipalForInternalRoutes({ email: e }))!;
const synthetic = (name: string) => `${name}@ccpatio.com`;
const OUTSIDE_PARTNER = "outside-partner@example.invalid";

function queueSelect(table: string, rows: unknown[]) {
  const q = fake.state.selects.get(table) ?? [];
  q.push(rows);
  fake.state.selects.set(table, q);
}
const writeOps = () => fake.state.ops.filter((o) => o.kind !== "select");
const opsOn = (kind: FakeOp["kind"], table: string) =>
  fake.state.ops.filter((o) => o.kind === kind && o.table === table);

function makeLinkedRoster(count: number): OffboardRosterRow[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
    email: synthetic(`crew${i + 1}`),
    displayName: `Crew ${i + 1}`,
    ghlUserId: `ghl-${i + 1}`,
    isActive: true,
  }));
}

function makeGhlOk(users: Array<{ id: string; email: string }>, meta: OffboardGhlSnapshot["meta"] = null): OffboardGhlSnapshot {
  return { ok: true, users, rawCount: users.length, meta };
}

beforeAll(() => {
  vi.stubEnv("PIM_SESSION_SECRET", "phase2b-test-session-secret-0123456789abcdef0123456789");
  vi.stubEnv("GHL_EMBED_SECRET", "phase2b-test-embed-key-fedcba9876543210");
});
afterAll(() => vi.unstubAllEnvs());
beforeEach(() => {
  resetStaffAccessSchemaStateCacheForTests();
  fake.state.ops = [];
  fake.state.selects = new Map();
  fake.state.throwOnSelect = false;
  fake.state.updateReturning = undefined;
  fake.state.inTx = false;
  fake.state.transactions = 0;
  fake.state.throwOnInsertInto = null;
  ghlMock.getBody = { users: [], meta: undefined };
  ghlMock.getOk = true;
  ghlMock.getCalls = 0;
});

/* ---------------------------------------------------------------- offboarding policy */

describe("offboarding policy: flags, protected set, SuperAdmin check", () => {
  it("offboardSyncMode defaults to log and only accepts exact 'live'", () => {
    expect(offboardSyncMode({})).toBe("log");
    expect(offboardSyncMode({ GHL_STAFF_OFFBOARD_SYNC_MODE: "" })).toBe("log");
    expect(offboardSyncMode({ GHL_STAFF_OFFBOARD_SYNC_MODE: "LIVE" })).toBe("log");
    expect(offboardSyncMode({ GHL_STAFF_OFFBOARD_SYNC_MODE: "true" })).toBe("log");
    expect(offboardSyncMode({ GHL_STAFF_OFFBOARD_SYNC_MODE: " live " })).toBe("live");
    expect(OFFBOARD_MAX_REMOVAL_RATIO).toBe(0.4);
    expect(OFFBOARD_ROSTER_CAP).toBe(500);
  });

  it("offboardProtectedEmails is the lower-cased union of bootstrap execs and SuperAdmins", () => {
    const protectedSet = offboardProtectedEmails();
    for (const s of HUB_STAFF_BOOTSTRAP_EXEC_ADMINS) {
      expect(protectedSet.has(s.email.trim().toLowerCase())).toBe(true);
    }
    for (const e of ECOMMERCE_PORTAL_SUPERADMIN_EMAILS) {
      expect(protectedSet.has(e.trim().toLowerCase())).toBe(true);
    }
  });

  it("isInternalOffboardSuperAdmin excludes partner emails even on the SuperAdmin list", () => {
    expect(isInternalOffboardSuperAdmin(internalExecEmail)).toBe(true);
    expect(isInternalOffboardSuperAdmin(partnerSuperAdminEmail)).toBe(false);
    expect(isInternalOffboardSuperAdmin(synthetic("showroom"))).toBe(false);
    expect(isInternalOffboardSuperAdmin(OUTSIDE_PARTNER)).toBe(false);
  });
});

describe("planGhlOffboard circuit breakers and rules", () => {
  const baseRoster = () => makeLinkedRoster(5);
  const fullGhl = () =>
    makeGhlOk(baseRoster().map((r) => ({ id: r.ghlUserId!, email: r.email })));

  it("aborts with ghl_fetch_failed when fetch is not ok", () => {
    const plan = planGhlOffboard({
      ghl: { ok: false, users: [], rawCount: 0, meta: null },
      roster: baseRoster(),
      protectedEmails: new Set(),
      confirmLargeRemoval: true,
      actorIsSuperAdmin: true,
    });
    expect(plan).toEqual({ status: "abort", reason: "ghl_fetch_failed", activeGhlLinked: 5, candidateCount: 0 });
  });

  it("aborts with ghl_empty when GHL returns no users", () => {
    const plan = planGhlOffboard({
      ghl: makeGhlOk([]),
      roster: baseRoster(),
      protectedEmails: new Set(),
      confirmLargeRemoval: true,
      actorIsSuperAdmin: true,
    });
    expect(plan.status === "abort" && plan.reason).toBe("ghl_empty");
  });

  it("aborts with ghl_too_few_internal when fewer than 2 distinct @ccpatio.com emails appear", () => {
    const ghl = makeGhlOk([
      { id: "g-1", email: synthetic("one") },
      { id: "g-2", email: synthetic("one") },
      { id: "g-3", email: "vendor@example.invalid" },
    ]);
    const plan = planGhlOffboard({
      ghl,
      roster: baseRoster(),
      protectedEmails: new Set(),
      confirmLargeRemoval: true,
      actorIsSuperAdmin: true,
    });
    expect(plan.status === "abort" && plan.reason).toBe("ghl_too_few_internal");
  });

  it.each([
    ["meta.nextPage", { nextPage: 2 }],
    ["meta.nextPageUrl", { nextPageUrl: "https://services.leadconnectorhq.com/users/?page=2" }],
    ["meta.nextPageToken", { nextPageToken: "abc" }],
    ["meta.total > rawCount", { total: 6 }],
  ] as const)("aborts with ghl_paginated on %s", (_label, meta) => {
    const plan = planGhlOffboard({
      ghl: makeGhlOk(fullGhl().users, meta),
      roster: baseRoster(),
      protectedEmails: new Set(),
      confirmLargeRemoval: true,
      actorIsSuperAdmin: true,
    });
    expect(plan.status === "abort" && plan.reason).toBe("ghl_paginated");
  });

  it("allows non-paginated meta (null/false/empty/total===rawCount)", () => {
    const plan = planGhlOffboard({
      ghl: makeGhlOk(fullGhl().users, { nextPage: null, nextPageUrl: "", nextPageStartAfter: false, total: 5 }),
      roster: baseRoster(),
      protectedEmails: new Set(),
      confirmLargeRemoval: false,
      actorIsSuperAdmin: false,
    });
    expect(plan).toEqual({ status: "ready", candidates: [], activeGhlLinked: 5, ratio: 0 });
  });

  it("aborts with roster_too_large when roster exceeds OFFBOARD_ROSTER_CAP (501 rows)", () => {
    const plan = planGhlOffboard({
      ghl: fullGhl(),
      roster: makeLinkedRoster(OFFBOARD_ROSTER_CAP + 1),
      protectedEmails: new Set(),
      confirmLargeRemoval: true,
      actorIsSuperAdmin: true,
    });
    expect(plan.status === "abort" && plan.reason).toBe("roster_too_large");
  });

  it("allows exact 0.40 ratio (2 of 5 missing) without confirmation", () => {
    const roster = baseRoster();
    const ghl = makeGhlOk(roster.slice(0, 3).map((r) => ({ id: r.ghlUserId!, email: r.email })));
    const plan = planGhlOffboard({
      ghl,
      roster,
      protectedEmails: new Set(),
      confirmLargeRemoval: false,
      actorIsSuperAdmin: false,
    });
    expect(plan.status).toBe("ready");
    if (plan.status === "ready") {
      expect(plan.candidates.map((c) => c.displayName)).toEqual(["Crew 4", "Crew 5"]);
      expect(plan.ratio).toBe(0.4);
    }
  });

  it("enforces removal_ratio_exceeded (> 0.40): non-SuperAdmin blocked even with confirm; SuperAdmin confirm allowed", () => {
    const roster = baseRoster();
    const ghl = makeGhlOk(roster.slice(0, 2).map((r) => ({ id: r.ghlUserId!, email: r.email })));

    const unconfirmed = planGhlOffboard({
      ghl,
      roster,
      protectedEmails: new Set(),
      confirmLargeRemoval: false,
      actorIsSuperAdmin: true,
    });
    expect(unconfirmed).toEqual({
      status: "abort",
      reason: "removal_ratio_exceeded",
      activeGhlLinked: 5,
      candidateCount: 3,
    });

    const nonSuperAdminConfirm = planGhlOffboard({
      ghl,
      roster,
      protectedEmails: new Set(),
      confirmLargeRemoval: true,
      actorIsSuperAdmin: false,
    });
    expect(nonSuperAdminConfirm.status === "abort" && nonSuperAdminConfirm.reason).toBe("removal_ratio_exceeded");

    const superAdminConfirm = planGhlOffboard({
      ghl,
      roster,
      protectedEmails: new Set(),
      confirmLargeRemoval: true,
      actorIsSuperAdmin: true,
    });
    expect(superAdminConfirm.status).toBe("ready");
    if (superAdminConfirm.status === "ready") {
      expect(superAdminConfirm.candidates).toHaveLength(3);
    }
  });

  it("excludes protected emails, ghlUserId=NULL manual rows, inactive rows, and matches by either ID or email", () => {
    const protectedSet = offboardProtectedEmails();
    const roster: OffboardRosterRow[] = [
      { id: "p-1", email: internalExecEmail.toUpperCase(), displayName: "Protected", ghlUserId: "ghl-prot", isActive: true },
      { id: "m-1", email: synthetic("manual"), displayName: "Manual Crew", ghlUserId: null, isActive: true },
      { id: "i-1", email: synthetic("inactive"), displayName: "Already Off", ghlUserId: "ghl-off", isActive: false },
      { id: "by-id", email: synthetic("renamed"), displayName: "Same ID", ghlUserId: "ghl-keep-id", isActive: true },
      { id: "by-email", email: synthetic("keepmail"), displayName: "Same Email", ghlUserId: "ghl-old-id", isActive: true },
      { id: "gone-1", email: synthetic("gone"), displayName: "Departed", ghlUserId: "ghl-gone", isActive: true },
    ];
    const ghl = makeGhlOk([
      { id: "ghl-keep-id", email: synthetic("different") },
      { id: "ghl-new-id", email: synthetic("KEEPMAIL") },
      { id: "ghl-other", email: synthetic("other") },
    ]);
    const plan = planGhlOffboard({
      ghl,
      roster,
      protectedEmails: protectedSet,
      confirmLargeRemoval: false,
      actorIsSuperAdmin: false,
    });
    expect(plan.status).toBe("ready");
    if (plan.status === "ready") {
      expect(plan.candidates).toEqual([{ id: "gone-1", displayName: "Departed" }]);
    }
  });
});

/* ---------------------------------------------------------------- sync & orchestrator */

describe("syncGhlUsersIntoHubStaff offboard modes and op counts", () => {
  const actor: { staffId: string; email: string; displayName: string; role: "exec_admin" } = {
    staffId: "actor-exec",
    email: internalExecEmail,
    displayName: "Exec Actor",
    role: "exec_admin",
  };
  const nonSuperActor = {
    staffId: "actor-non-super",
    email: synthetic("ops-exec"),
    displayName: "Ops Exec",
    role: "exec_admin" as const,
  };

  it("fetchGhlLocationUsers preserves users and returns pagination meta", async () => {
    ghlMock.getBody = {
      users: [
        { id: "u-1", email: synthetic("a"), firstName: "A" },
        { id: "u-2", email: "", firstName: "Missing Email" },
      ],
      meta: { nextPage: 2, total: 10 },
    };
    const res = await fetchGhlLocationUsers();
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.users).toHaveLength(1);
      expect(res.meta).toMatchObject({ rawCount: 2, nextPage: 2, total: 10 });
    }
  });

  it("log mode (default): 0 DB writes total, returns display name only and wouldImport/wouldUpdate", async () => {
    const roster = makeLinkedRoster(5);
    const present = roster.slice(0, 4);
    queueSelect("hub_staff_members", roster);
    const fetchUsers = async (): Promise<FetchGhlLocationUsersResult> => ({
      ok: true,
      users: [
        ...present.map((r) => ({ id: r.ghlUserId!, email: r.email, name: r.displayName, phone: null, role: "showroom_cs" as const, ghlRole: "user" })),
        { id: "ghl-new", email: synthetic("newhire"), name: "New Hire", phone: null, role: "showroom_cs", ghlRole: "user" },
      ],
      meta: { rawCount: 5, nextPage: null, nextPageUrl: null, total: 5 },
    });

    const out = await syncGhlUsersIntoHubStaff(
      { offboard: { mode: "log", actor } },
      { db: fake.db as never, fetchUsers, schemaState: "pending_migration" },
    );
    expect(writeOps()).toHaveLength(0);
    expect(out.offboard?.mode).toBe("log");
    if (out.offboard?.mode === "log") {
      expect(out.offboard.writes).toBe(0);
      expect(out.offboard.wouldImport).toBe(1);
      expect(out.offboard.wouldUpdate).toBe(4);
      expect(out.offboard.plan.status).toBe("ready");
      if (out.offboard.plan.status === "ready") {
        expect(out.offboard.plan.candidates).toEqual([{ id: roster[4]!.id, displayName: "Crew 5" }]);
      }
    }
  });

  it("live mode: 0 DB writes on every abort reason", async () => {
    const roster = makeLinkedRoster(5);
    const cases: Array<{ r: OffboardRosterRow[]; f: () => Promise<FetchGhlLocationUsersResult>; confirm?: boolean; a?: typeof actor }> = [
      { r: roster, f: async () => ({ ok: false, error: "503" }) },
      { r: roster, f: async () => ({ ok: true, users: [], meta: { rawCount: 0 } }) },
      { r: roster, f: async () => ({ ok: true, users: [{ id: "1", email: synthetic("solo"), name: "Solo", phone: null, role: "showroom_cs", ghlRole: "user" }], meta: { rawCount: 1 } }) },
      { r: roster, f: async () => ({ ok: true, users: roster.map((x) => ({ id: x.ghlUserId!, email: x.email, name: x.displayName, phone: null, role: "showroom_cs", ghlRole: "user" })), meta: { rawCount: 5, nextPage: 2 } }) },
      { r: makeLinkedRoster(OFFBOARD_ROSTER_CAP + 1), f: async () => ({ ok: true, users: roster.map((x) => ({ id: x.ghlUserId!, email: x.email, name: x.displayName, phone: null, role: "showroom_cs", ghlRole: "user" })), meta: { rawCount: 5 } }) },
      { r: roster, f: async () => ({ ok: true, users: roster.slice(0, 2).map((x) => ({ id: x.ghlUserId!, email: x.email, name: x.displayName, phone: null, role: "showroom_cs", ghlRole: "user" })), meta: { rawCount: 2 } }), confirm: true, a: nonSuperActor },
    ];
    const expectedReasons = [
      "ghl_fetch_failed",
      "ghl_empty",
      "ghl_too_few_internal",
      "ghl_paginated",
      "roster_too_large",
      "removal_ratio_exceeded",
    ];
    const seen: string[] = [];
    for (const c of cases) {
      fake.state.ops = [];
      fake.state.selects = new Map();
      queueSelect("hub_staff_members", c.r);
      const out = await syncGhlUsersIntoHubStaff(
        { offboard: { mode: "live", actor: c.a ?? actor, confirmLargeRemoval: c.confirm } },
        { db: fake.db as never, fetchUsers: c.f, schemaState: "pending_migration" },
      );
      expect(out.offboard?.plan.status).toBe("abort");
      if (out.offboard?.plan.status === "abort") seen.push(out.offboard.plan.reason);
      expect(writeOps()).toHaveLength(0);
    }
    // Stage 4: each case must trip its own breaker, not an earlier one.
    expect(seen).toEqual(expectedReasons);
    expect(fake.state.transactions).toBe(0);
  });

  it("live mode: 1 bounded UPDATE hub_staff_members + 1 liz_audit_events insert with exact SHA-256", async () => {
    const roster = makeLinkedRoster(5);
    const present = roster.slice(0, 4);
    const departed = roster[4]!;
    queueSelect("hub_staff_members", roster);
    fake.state.updateReturning = [{ id: departed.id }];
    const fetchUsers = async (): Promise<FetchGhlLocationUsersResult> => ({
      ok: true,
      users: present.map((r) => ({ id: r.ghlUserId!, email: r.email, name: r.displayName, phone: null, role: "showroom_cs", ghlRole: "user" })),
      meta: { rawCount: 4, total: 4 },
    });

    const out = await syncGhlUsersIntoHubStaff(
      { offboard: { mode: "live", actor } },
      { db: fake.db as never, fetchUsers, schemaState: "pending_migration" },
    );
    expect(out.ok).toBe(true);
    expect(out.offboard?.mode).toBe("live");
    if (out.offboard?.mode === "live") {
      expect(out.offboard.removed).toBe(1);
      expect(out.offboard.auditRowWritten).toBe(true);
    }
    const deactivations = opsOn("update", "hub_staff_members").filter((o) => o.set?.is_active === false);
    expect(deactivations).toHaveLength(1);
    const audits = opsOn("insert", "liz_audit_events");
    expect(audits).toHaveLength(1);
    const expectedDigest = createHash("sha256").update(departed.id, "utf8").digest("hex");
    expect(audits[0]?.values).toMatchObject({
      actor_email: actor.email.toLowerCase(),
      actor_label: actor.displayName,
      staff_role: "exec_admin",
      tool_name: "team_access_refresh",
      args_digest: expectedDigest,
      confirmation_token: null,
      result_status: "offboarded:1",
    });
    expect(expectedDigest).toMatch(/^[0-9a-f]{64}$/);
    // Stage 4: every write (bootstrap seed, import, deactivation, audit) runs in ONE transaction.
    expect(fake.state.transactions).toBe(1);
    expect(writeOps().length).toBeGreaterThan(0);
    expect(writeOps().every((o) => o.inTx)).toBe(true);
  });

  it("live mode: SuperAdmin confirmLargeRemoval writes confirmation_token and sorted SHA-256", async () => {
    const roster = makeLinkedRoster(5);
    const departed = roster.slice(2);
    const sortedIds = departed.map((r) => r.id).sort();
    queueSelect("hub_staff_members", roster);
    fake.state.updateReturning = departed.map((r) => ({ id: r.id }));
    const fetchUsers = async (): Promise<FetchGhlLocationUsersResult> => ({
      ok: true,
      users: roster.slice(0, 2).map((r) => ({ id: r.ghlUserId!, email: r.email, name: r.displayName, phone: null, role: "showroom_cs", ghlRole: "user" })),
      meta: { rawCount: 2, total: 2 },
    });

    const out = await syncGhlUsersIntoHubStaff(
      { offboard: { mode: "live", actor, confirmLargeRemoval: true } },
      { db: fake.db as never, fetchUsers, schemaState: "pending_migration" },
    );
    expect(out.offboard?.plan.status).toBe("ready");
    const audits = opsOn("insert", "liz_audit_events");
    expect(audits).toHaveLength(1);
    expect(audits[0]?.values).toMatchObject({
      confirmation_token: "confirm_large_removal",
      result_status: "offboarded:3",
      args_digest: createHash("sha256").update(sortedIds.join("\n"), "utf8").digest("hex"),
    });
  });

  const asGhlUsers = (rows: OffboardRosterRow[]) =>
    rows.map((r) => ({ id: r.ghlUserId!, email: r.email, name: r.displayName, phone: null, role: "showroom_cs" as const, ghlRole: "user" }));

  it("Stage 4: live mode, ready with 0 candidates: no deactivation UPDATE, no audit row, removed 0", async () => {
    const roster = makeLinkedRoster(5);
    queueSelect("hub_staff_members", roster);
    const out = await syncGhlUsersIntoHubStaff(
      { offboard: { mode: "live", actor } },
      {
        db: fake.db as never,
        fetchUsers: async () => ({ ok: true, users: asGhlUsers(roster), meta: { rawCount: 5, total: 5 } }),
        schemaState: "pending_migration",
      },
    );
    expect(out.ok).toBe(true);
    expect(out.offboard?.plan.status).toBe("ready");
    if (out.offboard?.mode === "live" && out.offboard.plan.status === "ready") {
      expect(out.offboard.plan.candidates).toEqual([]);
      expect(out.offboard.removed).toBe(0);
      expect(out.offboard.auditRowWritten).toBe(false);
    }
    expect(opsOn("update", "hub_staff_members").filter((o) => o.set?.is_active === false)).toHaveLength(0);
    expect(opsOn("insert", "liz_audit_events")).toHaveLength(0);
  });

  it("Stage 4: live removed count comes from the UPDATE's returned rows, never the planned count", async () => {
    const roster = makeLinkedRoster(5);
    queueSelect("hub_staff_members", roster);
    fake.state.updateReturning = []; // e.g. the row was already deactivated by someone else
    const out = await syncGhlUsersIntoHubStaff(
      { offboard: { mode: "live", actor } },
      {
        db: fake.db as never,
        fetchUsers: async () => ({ ok: true, users: asGhlUsers(roster.slice(0, 4)), meta: { rawCount: 4 } }),
        schemaState: "pending_migration",
      },
    );
    if (out.offboard?.mode === "live") expect(out.offboard.removed).toBe(0);
    expect(opsOn("insert", "liz_audit_events")[0]?.values).toMatchObject({ result_status: "offboarded:0" });
  });

  it("Stage 4: a failed audit insert rejects the whole live run inside the transaction (rolled back)", async () => {
    const roster = makeLinkedRoster(5);
    queueSelect("hub_staff_members", roster);
    fake.state.throwOnInsertInto = "liz_audit_events";
    await expect(
      syncGhlUsersIntoHubStaff(
        { offboard: { mode: "live", actor } },
        {
          db: fake.db as never,
          fetchUsers: async () => ({ ok: true, users: asGhlUsers(roster.slice(0, 4)), meta: { rawCount: 4 } }),
          schemaState: "pending_migration",
        },
      ),
    ).rejects.toThrow(/simulated insert failure/);
    expect(fake.state.transactions).toBe(1);
    expect(writeOps().every((o) => o.inTx)).toBe(true);
  });

  it("Stage 4: refreshTeamAccess for an active exec_admin defaults to a practice run with 0 writes", async () => {
    const roster = makeLinkedRoster(5);
    queueSelect("hub_staff_members", [
      { id: "s-exec", email: synthetic("ops-exec"), displayName: "Ops Exec", role: "exec_admin", isActive: true },
    ]);
    queueSelect("hub_staff_members", roster);
    const fetchUsers = vi.fn(async (): Promise<FetchGhlLocationUsersResult> => ({
      ok: true,
      users: asGhlUsers(roster.slice(0, 4)),
      meta: { rawCount: 4 },
    }));
    const out = await refreshTeamAccess(
      { staffId: "s-exec", confirmLargeRemoval: false },
      { db: fake.db as never, fetchUsers, env: {}, schemaState: "pending_migration" },
    );
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.result.offboard?.mode).toBe("log");
      const plan = out.result.offboard?.plan;
      expect(plan?.status === "ready" ? plan.candidates.map((c) => c.displayName) : null).toEqual(["Crew 5"]);
    }
    expect(fetchUsers).toHaveBeenCalledTimes(1);
    expect(writeOps()).toHaveLength(0);
    expect(fake.state.transactions).toBe(0);
  });

  it("Stage 4: refreshTeamAccess ignores confirmLargeRemoval from a non-SuperAdmin exec in live mode", async () => {
    const roster = makeLinkedRoster(5);
    queueSelect("hub_staff_members", [
      { id: "s-exec", email: synthetic("ops-exec"), displayName: "Ops Exec", role: "exec_admin", isActive: true },
    ]);
    queueSelect("hub_staff_members", roster);
    const out = await refreshTeamAccess(
      { staffId: "s-exec", confirmLargeRemoval: true },
      {
        db: fake.db as never,
        fetchUsers: async () => ({ ok: true, users: asGhlUsers(roster.slice(0, 2)), meta: { rawCount: 2 } }),
        env: { GHL_STAFF_OFFBOARD_SYNC_MODE: "live" },
        schemaState: "pending_migration",
      },
    );
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.result.offboard?.mode).toBe("live");
      expect(out.result.offboard?.plan).toMatchObject({ status: "abort", reason: "removal_ratio_exceeded" });
    }
    expect(writeOps()).toHaveLength(0);
  });

  it("desktop no-option syncGhlUsersIntoHubStaff stays import-only and skips partners", async () => {
    ghlMock.getBody = {
      users: [
        { id: "u-int", email: synthetic("keep"), firstName: "Keep" },
        { id: "u-part", email: OUTSIDE_PARTNER, firstName: "Partner" },
      ],
      meta: undefined,
    };
    const out = await syncGhlUsersIntoHubStaff(undefined, { schemaState: "pending_migration" });
    expect(out.ok).toBe(true);
    expect("offboard" in out).toBe(false);
    expect(opsOn("update", "hub_staff_members").filter((o) => o.set?.is_active === false)).toHaveLength(0);
    expect(opsOn("insert", "liz_audit_events")).toHaveLength(0);
    const written = writeOps().map((o) => String(o.values?.email ?? ""));
    expect(written).not.toContain(OUTSIDE_PARTNER);
  });

  it("refreshTeamAccess refuses inactive or non-exec_admin DB rows without fetching GHL", async () => {
    const fetchUsers = vi.fn(async (): Promise<FetchGhlLocationUsersResult> => ({
      ok: true,
      users: [],
      meta: { rawCount: 0 },
    }));

    queueSelect("hub_staff_members", []);
    expect(
      await refreshTeamAccess({ staffId: "s-inactive", confirmLargeRemoval: false }, { db: fake.db as never, fetchUsers }),
    ).toEqual({ ok: false, reason: "unauthenticated" });

    queueSelect("hub_staff_members", [
      { id: "s-cs", email: synthetic("cs"), displayName: "CS", role: "showroom_cs", isActive: true },
    ]);
    expect(
      await refreshTeamAccess({ staffId: "s-cs", confirmLargeRemoval: false }, { db: fake.db as never, fetchUsers }),
    ).toEqual({ ok: false, reason: "not_exec_admin" });

    expect(fetchUsers).not.toHaveBeenCalled();
    expect(writeOps()).toHaveLength(0);
    expect(read("src/server/staff/ghl-staff-sync.ts")).not.toMatch(/refreshTeamAccess[\s\S]*probeGhlStaffAuthScopes/);
  });
});

/* ---------------------------------------------------------------- desktop immediate revocation */

describe("resolveStaffSessionFromRequest immediate revocation (ADR-2b.4)", () => {
  const staff = {
    staffId: "staff-rev-1",
    email: internalExecEmail,
    displayName: "Exec",
    role: "exec_admin" as const,
  };

  it("rejects inactive row, changed email, and DB error on header, ccpatio_m_session, and CHIPS cookie", async () => {
    const token = await mintStaffSessionCookie(staff);
    const requests = () => [
      new Request(`${HUB}/api/sentinel/issues`, { headers: { [STAFF_TOKEN_HEADER]: token } }),
      new Request(`${HUB}/api/sentinel/issues`, { headers: { cookie: `${STANDALONE_STAFF_SESSION_COOKIE}=${encodeURIComponent(token)}` } }),
      new Request(`${HUB}/api/sentinel/issues`, { headers: { cookie: `${STAFF_SESSION_COOKIE}=${encodeURIComponent(token)}` } }),
    ];

    for (const r of requests()) {
      queueSelect("hub_staff_members", [{ email: staff.email, isActive: false }]);
      expect(await resolveStaffSessionFromRequest(r)).toBeNull();
    }
    for (const r of requests()) {
      queueSelect("hub_staff_members", [{ email: synthetic("different"), isActive: true }]);
      expect(await resolveStaffSessionFromRequest(r)).toBeNull();
    }
    fake.state.throwOnSelect = true;
    for (const r of requests()) {
      expect(await resolveStaffSessionFromRequest(r)).toBeNull();
    }
  });

  it("a revoked header falls back to a valid active cookie", async () => {
    const revokedToken = await mintStaffSessionCookie({ ...staff, staffId: "revoked-id" });
    const activeToken = await mintStaffSessionCookie({ ...staff, staffId: "active-id" });
    queueSelect("hub_staff_members", [{ email: staff.email, isActive: false }]);
    queueSelect("hub_staff_members", [{ email: staff.email, isActive: true }]);
    const claims = await resolveStaffSessionFromRequest(
      new Request(`${HUB}/api/sentinel/issues`, {
        headers: {
          [STAFF_TOKEN_HEADER]: revokedToken,
          cookie: `${STANDALONE_STAFF_SESSION_COOKIE}=${encodeURIComponent(activeToken)}`,
        },
      }),
    );
    expect(claims?.staffId).toBe("active-id");
  });

  it("all 9 desktop caller files still import and call resolveStaffSessionFromRequest", () => {
    const callers = [
      "src/app/api/auth/staff/members/route.ts",
      "src/app/api/auth/staff/session/route.ts",
      "src/app/api/auth/staff/sync-ghl-users/route.ts",
      "src/app/api/sentinel/accept/route.ts",
      "src/app/api/sentinel/comments/route.ts",
      "src/app/api/sentinel/issues/route.ts",
      "src/app/api/sentinel/scan/route.ts",
      "src/app/api/sentinel/undo-accept/route.ts",
      "src/server/studio/studio-staff-auth.ts",
    ];
    for (const rel of callers) {
      const code = read(rel);
      expect(code, rel).toContain("resolveStaffSessionFromRequest");
    }
  });
});

/* ---------------------------------------------------------------- brand boundary */

describe("Anvil internal brand boundary (ADR-2b.1)", () => {
  const ALLOWED_IMPORTERS = [
    "scripts/qa/generate-phase-qc-pdf.ts",
    "src/app/(phone)/m/apps/page.tsx",
    "src/app/(phone)/m/icon/[size]/route.tsx",
    "src/app/(phone)/m/layout.tsx",
    "src/app/(phone)/m/login/page.tsx",
    "src/app/manifest.ts",
  ].sort();

  function walkCode(dir: string): string[] {
    if (!fs.existsSync(dir)) return [];
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".next") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walkCode(full));
      else if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name)) out.push(full);
    }
    return out;
  }

  it("anvil-config.ts is pure (zero imports) and exports all constants", () => {
    const src = read("src/lib/brand/anvil-config.ts");
    expect(src).not.toMatch(/^\s*import\s/m);
    expect(ANVIL_APP_NAME).toBe("Anvil — CC Patio");
    expect(ANVIL_SHORT_NAME).toBe("Anvil");
    expect(ANVIL_WORKSPACE_BADGE).toBe("Workspace: CC Patio");
    expect(ANVIL_ATTRIBUTION).toBe("Anvil · By GB Industries, LLC · Licensed Workspace: CC Patio");
    expect(ANVIL_ICON_MARK).toBe("A");
    expect(ANVIL_APP_DESCRIPTION.length).toBeGreaterThan(10);
    expect(CUSTOMER_BANNED_BRAND_TERMS).toEqual(["Anvil", "GB Industries"]);
  });

  it("static import graph: only the 6 allow-listed files import anvil-config", () => {
    const files = [...walkCode(path.join(ROOT, "src")), ...walkCode(path.join(ROOT, "scripts"))];
    const importers = files
      .filter((f) => /brand\/anvil-config/.test(fs.readFileSync(f, "utf8")))
      .map((f) => path.relative(ROOT, f).replace(/\\/g, "/"))
      .sort();
    expect(importers).toEqual(ALLOWED_IMPORTERS);
  });

  it("findInternalBrandLeak catches Anvil and GB Industries case-insensitively", () => {
    expect(findInternalBrandLeak("Powered by anvil")).toEqual(["Anvil"]);
    expect(findInternalBrandLeak("GB   Industries LLC")).toEqual(["GB Industries"]);
    expect(findInternalBrandLeak("CC Patio outdoor furniture")).toEqual([]);
    expect(findInternalBrandLeak("anvilite stone")).toEqual([]);
  });

  it("customer-facing modules and Partner-Restricted HTML contain zero internal brand leaks", () => {
    const customerFiles = [
      "src/server/pim/tear-sheet.ts",
      "src/server/ghl/ecom-status-message.ts",
      "src/server/shipping/woo-shipping-plugin-zip.ts",
      ...walkCode(path.join(ROOT, "src/app/docs")).map((f) => path.relative(ROOT, f).replace(/\\/g, "/")),
      ...walkCode(path.join(ROOT, "src/app/api/feeds")).map((f) => path.relative(ROOT, f).replace(/\\/g, "/")),
    ];
    for (const rel of customerFiles) {
      const text = read(rel);
      expect(findInternalBrandLeak(text), rel).toEqual([]);
      expect(text, rel).not.toMatch(/brand\/anvil-config/);
    }
    const proxySrc = read("src/proxy.ts");
    const blockedMatch = proxySrc.match(/const MOBILE_PARTNER_BLOCKED_HTML = `([\s\S]*?)`;/);
    expect(blockedMatch?.[1]).toBeTruthy();
    expect(findInternalBrandLeak(blockedMatch![1]!)).toEqual([]);
    expect(M_COPY.partnerBlockedTitle).toContain("CC Patio");
    expect(findInternalBrandLeak(M_COPY.partnerBlockedTitle)).toEqual([]);
    expect(findInternalBrandLeak(M_COPY.partnerBlockedBody)).toEqual([]);
  });

  it("manifest and icon route use the Anvil brand constants", async () => {
    const m = manifest();
    expect(m.name).toBe(ANVIL_APP_NAME);
    expect(m.short_name).toBe(ANVIL_SHORT_NAME);
    expect(m.description).toBe(ANVIL_APP_DESCRIPTION);
    expect(read("src/app/(phone)/m/icon/[size]/route.tsx")).toContain("ANVIL_ICON_MARK");
    for (const size of ["192", "512"]) {
      const res = await iconGet(new Request(`${HUB}/m/icon/${size}`), { params: Promise.resolve({ size }) });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/png");
    }
  });

  it("apps/page.tsx guards both setThemeAction and refreshTeamAccessAction and gates the card on exec_admin", () => {
    const apps = read("src/app/(phone)/m/apps/page.tsx");
    expect(apps).toMatch(/async function setThemeAction[\s\S]{0,220}await requireMobileStaff\("\/m\/apps"\)/);
    expect(apps).toMatch(/async function refreshTeamAccessAction[\s\S]{0,260}await requireMobileStaff\("\/m\/apps"\)/);
    expect(apps).toMatch(/auth\.staff\.role === "exec_admin"[\s\S]{0,120}<TeamAccessRefresh/);
  });

  it("every M_COPY string and TeamAccessRefresh JSX text is jargon-free", () => {
    for (const [k, v] of Object.entries(M_COPY)) {
      expect(findBannedUiJargon(v), k).toEqual([]);
    }
    const card = read("src/components/m/TeamAccessRefresh.tsx");
    const jsxText = [...card.matchAll(/>([^<>{}]+)</g)].map((m) => m[1]).join(" ");
    expect(findBannedUiJargon(jsxText)).toEqual([]);
    expect(card).not.toMatch(/localStorage|sessionStorage|anvil-config|internal-route-guard|@\/server\//);
  });
});

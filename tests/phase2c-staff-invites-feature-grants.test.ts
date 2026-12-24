/**
 * Phase 2.6: two-path staff access, SuperAdmin @ccpatio.com feature-checkbox invites,
 * pre-0096 `42703` survival across all 5 auth flows, Layer 2 tool gates, sticky vs re-hire
 * sync rules, updateStaffRole guard, static scans, and 0096 SQL/journal verification.
 *
 * Offline only: recording fake DB + mocked GHL. Zero literal staff/partner emails:
 * identities derive from tracked constants, synthetic `@ccpatio.com`, or `.invalid`.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type FakeOp = {
  kind: "select" | "update" | "insert" | "delete" | "execute";
  table: string | null;
  columns?: string[];
  set?: Record<string, unknown>;
  values?: Record<string, unknown>;
  returning?: boolean;
  returningColumns?: string[];
  rawSql?: string;
  inTx?: boolean;
  limit?: number;
};

const fake = vi.hoisted(() => {
  const state = {
    ops: [] as FakeOp[],
    selects: new Map<string, unknown[][]>(),
    throwOnProbe: null as Error | null,
    throwOnInsertInto: null as string | null,
    throwOnSelectError: null as Error | null,
    updateReturning: undefined as unknown[] | undefined,
    insertReturning: undefined as unknown[] | undefined,
    inTx: false,
    transactions: 0,
  };
  const tableName = (t: unknown): string | null => {
    if (!t || typeof t !== "object") return null;
    const name = (t as Record<symbol, unknown>)[Symbol.for("drizzle:Name")];
    return typeof name === "string" ? name : null;
  };
  const extractColNames = (obj: unknown): string[] | undefined => {
    if (!obj || typeof obj !== "object") return undefined;
    const out: string[] = [];
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (v && typeof v === "object" && "name" in v && typeof (v as { name?: unknown }).name === "string") {
        out.push((v as { name: string }).name);
      } else {
        out.push(k);
      }
    }
    return out;
  };
  const sqlToText = (q: unknown): string => {
    if (!q || typeof q !== "object") return String(q ?? "");
    const chunks = (q as { queryChunks?: unknown[] }).queryChunks;
    if (!Array.isArray(chunks)) return "";
    return chunks
      .map((c) => {
        if (c && typeof c === "object" && "value" in c) {
          const val = (c as { value: unknown }).value;
          return Array.isArray(val) ? val.join("") : String(val);
        }
        return "?";
      })
      .join("");
  };
  const isProbeOp = (op: FakeOp): boolean =>
    op.kind === "select" &&
    op.table === "hub_staff_members" &&
    op.limit === 0 &&
    Boolean(op.columns?.includes("feature_grants"));

  const resolve = (op: FakeOp): unknown => {
    op.inTx = state.inTx;
    state.ops.push(op);
    if (isProbeOp(op) && state.throwOnProbe) {
      throw state.throwOnProbe;
    }
    if (op.kind === "insert" && state.throwOnInsertInto && op.table === state.throwOnInsertInto) {
      throw new Error("simulated insert failure");
    }
    if (op.kind === "select") {
      if (isProbeOp(op)) return [];
      if (state.throwOnSelectError) throw state.throwOnSelectError;
      const q = state.selects.get(op.table ?? "") ?? [];
      return q.length > 0 ? q.shift() : [];
    }
    if (op.kind === "update" && op.returning) {
      return state.updateReturning ?? [{ id: "updated-id" }];
    }
    if (op.kind === "insert" && op.returning) {
      return state.insertReturning ?? [{ id: "inserted-id" }];
    }
    return [];
  };
  const chain = (op: FakeOp) => {
    const c: Record<string, unknown> = {};
    for (const m of ["leftJoin", "innerJoin", "where", "orderBy", "groupBy", "for", "onConflictDoNothing"]) {
      c[m] = () => c;
    }
    c.limit = (n?: number) => {
      op.limit = n;
      return c;
    };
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
    c.returning = (cols?: unknown) => {
      op.returning = true;
      op.returningColumns = extractColNames(cols);
      return c;
    };
    c.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) =>
      Promise.resolve().then(() => resolve(op)).then(ok, bad);
    return c;
  };
  const db: Record<string, unknown> = {
    select: (cols?: unknown) => chain({ kind: "select", table: null, columns: extractColNames(cols) }),
    update: (t: unknown) => chain({ kind: "update", table: tableName(t) }),
    insert: (t: unknown) => chain({ kind: "insert", table: tableName(t) }),
    delete: (t: unknown) => chain({ kind: "delete", table: tableName(t) }),
    execute: async (q: unknown) => {
      const op: FakeOp = { kind: "execute", table: null, rawSql: sqlToText(q), inTx: state.inTx };
      state.ops.push(op);
      return [{ id: "raw-id" }];
    },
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

vi.mock("@/server/db/client", () => ({ getDb: () => fake.db, closeDb: async () => undefined }));
vi.mock("@/server/ghl/private-api", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/server/ghl/private-api")>();
  return {
    ...real,
    readGhlConfig: () => ({ token: "pit-test-only", locationId: "loc-test-only" }),
    ghlGet: async () => ({
      ok: true,
      body: { contacts: [{ id: "c-1", email: "" }], users: [] },
      locationId: "loc-test-only",
    }),
    ghlPost: async (endpoint: string) => {
      if (endpoint === "/contacts/") return { ok: true, body: { contact: { id: "c-1" } } };
      if (endpoint === "/conversations/messages") return { ok: true, body: { id: "m-1" } };
      throw new Error(`unexpected ghlPost: ${endpoint}`);
    },
  };
});

import { isPartnerPrincipalForInternalRoutes } from "@/lib/internal-route-guard";
import { findBannedUiJargon, M_COPY } from "@/lib/m/m-copy";
import { ECOMMERCE_PORTAL_SUPERADMIN_EMAILS } from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  refreshTeamAccess,
  syncGhlUsersIntoHubStaff,
  type FetchGhlLocationUsersResult,
} from "@/server/staff/ghl-staff-sync";
import { mobileAuthErrorResponse, requireMobileStaff } from "@/server/staff/m-route-auth";
import { hashStaffOtpCode } from "@/server/staff/otp";
import { HUB_STAFF_BOOTSTRAP_EXEC_ADMINS, type HubStaffRole } from "@/server/staff/roles";
import { mintStaffSessionCookie } from "@/server/staff/session-cookie";
import {
  deniedMobileTabs,
  featureGateMode,
  HUB_FEATURE_KEYS,
  inviteCcpatioStaff,
  isUndefinedColumnError,
  listStaffAccessRoster,
  loadStaffAccess,
  maskEmail,
  normalizeFeatureGrants,
  resetStaffAccessSchemaStateCacheForTests,
  resolveEffectiveAccess,
  ROLE_DEFAULT_FEATURES,
  setStaffActive,
  staffAccessSchemaState,
  updateStaffFeatureGrants,
  validateCcpatioInviteEmail,
  type HubFeatureKey,
  type StaffAccessRow,
} from "@/server/staff/staff-access";
import {
  isUndefinedColumnError as reExportedUndefinedCol,
  listActiveStaffMembers,
  requestStaffOtp,
  requestStandaloneStaffOtp,
  standaloneOtpDigest,
  resolveStandaloneOtpKeys,
  updateStaffRole,
  verifyAdminPasskeyLogin,
  verifyStaffOtp,
  verifyStandaloneStaffOtp,
} from "@/server/staff/staff-auth";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const NEW_0096_COLS = [
  "feature_grants",
  "provisioned_source",
  "invited_by_staff_id",
  "deactivated_reason",
  "deactivated_at",
] as const;

const superAdminEmail = HUB_STAFF_BOOTSTRAP_EXEC_ADMINS.map((a) => a.email).find((e) =>
  e.endsWith("@ccpatio.com"),
)!;
const partnerSuperAdminEmail = ECOMMERCE_PORTAL_SUPERADMIN_EMAILS.find((e) =>
  isPartnerPrincipalForInternalRoutes({ email: e }),
)!;
const synthetic = (local: string) => `${local}@ccpatio.com`;
const OUTSIDE_PARTNER = "partner@example.invalid";

const SUPER_ACTOR_DB = {
  id: "actor-super",
  email: superAdminEmail,
  display_name: "Super Actor",
  role: "exec_admin" as HubStaffRole,
  is_active: true,
};

const CORE_ROW = (overrides: Partial<Record<string, unknown>> = {}) => ({
  id: "staff-1",
  email: synthetic("member"),
  display_name: "Member One",
  phone: null,
  ghl_user_id: "ghl-1",
  role: "showroom_cs" as HubStaffRole,
  is_active: true,
  created_at: new Date("2026-01-01T00:00:00Z"),
  updated_at: new Date("2026-01-01T00:00:00Z"),
  ...overrides,
});

const EMAIL_LEAK_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const missing42703 = () => Object.assign(new Error("column does not exist"), { code: "42703" });

function queueSelect(table: string, rows: unknown[]) {
  const q = fake.state.selects.get(table) ?? [];
  q.push(rows);
  fake.state.selects.set(table, q);
}

const writeOps = () => fake.state.ops.filter((o) => o.kind !== "select");
const opsOn = (kind: FakeOp["kind"], table: string | null) =>
  fake.state.ops.filter((o) => o.kind === kind && o.table === table);

const nonProbeOps = () =>
  fake.state.ops.filter(
    (o) =>
      !(
        o.kind === "select" &&
        o.table === "hub_staff_members" &&
        o.limit === 0 &&
        o.columns?.includes("feature_grants")
      ),
  );

function expectNoNew0096ColumnsInNonProbeOps() {
  for (const op of nonProbeOps()) {
    for (const col of NEW_0096_COLS) {
      expect(op.columns ?? [], `select col ${col} leaked`).not.toContain(col);
      expect(op.returningColumns ?? [], `returning col ${col} leaked`).not.toContain(col);
      if (op.set) expect(Object.keys(op.set), `update set ${col} leaked`).not.toContain(col);
      if (op.values) expect(Object.keys(op.values), `insert val ${col} leaked`).not.toContain(col);
      if (op.rawSql) expect(op.rawSql, `raw sql ${col} leaked`).not.toContain(col);
    }
  }
}

beforeAll(() => {
  vi.stubEnv("PIM_SESSION_SECRET", "phase2c-test-session-secret-0123456789abcdef0123456789");
  vi.stubEnv("GHL_EMBED_SECRET", "phase2c-test-embed-key-fedcba9876543210");
  vi.stubEnv("STAFF_ADMIN_PASSKEY_SECRET", "phase2c-test-admin-passkey-0123456789");
  vi.stubEnv("ENABLE_STANDALONE_EMAIL_OTP", "1");
});
afterAll(() => vi.unstubAllEnvs());
beforeEach(() => {
  resetStaffAccessSchemaStateCacheForTests();
  fake.state.ops = [];
  fake.state.selects = new Map();
  fake.state.throwOnProbe = null;
  fake.state.throwOnInsertInto = null;
  fake.state.throwOnSelectError = null;
  fake.state.updateReturning = undefined;
  fake.state.insertReturning = undefined;
  fake.state.inTx = false;
  fake.state.transactions = 0;
});

/* ---------------------------------------------------------------- pure helpers & AC-2c.1 */

describe("pure helpers: flags, maskEmail, normalization, deniedMobileTabs", () => {
  it("re-exports isUndefinedColumnError from staff-auth (single copy)", () => {
    expect(reExportedUndefinedCol).toBe(isUndefinedColumnError);
    expect(isUndefinedColumnError(missing42703())).toBe(true);
    expect(isUndefinedColumnError(new Error("wrap", { cause: missing42703() }))).toBe(true);
    expect(isUndefinedColumnError(new Error("other"))).toBe(false);
  });

  it("featureGateMode defaults to log and only accepts exact 'enforce'", () => {
    expect(featureGateMode({})).toBe("log");
    expect(featureGateMode({ HUB_FEATURE_GATE_MODE: "" })).toBe("log");
    expect(featureGateMode({ HUB_FEATURE_GATE_MODE: "ENFORCE" })).toBe("log");
    expect(featureGateMode({ HUB_FEATURE_GATE_MODE: "live" })).toBe("log");
    expect(featureGateMode({ HUB_FEATURE_GATE_MODE: " enforce " })).toBe("enforce");
  });

  it("maskEmail uses asterisks only and never triggers standard email-leak regexes", () => {
    const masked = maskEmail(synthetic("jordan"));
    expect(masked).toBe("j***@ccpatio.com");
    expect(EMAIL_LEAK_RE.test(masked)).toBe(false);
    expect(maskEmail("no-domain")).toBe("***");
  });

  it("normalizeFeatureGrants filters unknown keys, deduplicates, and sorts", () => {
    expect(normalizeFeatureGrants(null)).toBeNull();
    expect(normalizeFeatureGrants(undefined)).toBeNull();
    expect(normalizeFeatureGrants(["docs", "unknown", "capture", "docs"])).toEqual(["capture", "docs"]);
    expect(normalizeFeatureGrants([])).toEqual([]);
  });

  it("deniedMobileTabs maps missing feature keys to tab names", () => {
    expect(deniedMobileTabs(HUB_FEATURE_KEYS)).toEqual([]);
    expect(deniedMobileTabs(["docs", "review"])).toEqual(["products", "capture", "orders"]);
    expect(deniedMobileTabs(["products"])).toEqual(["capture", "orders"]);
    expect(deniedMobileTabs(["capture", "orders_delivery"])).toEqual(["products"]);
  });
});

describe("AC-2c.1: resolveEffectiveAccess matrix (rows × log/enforce × ready/pending_migration)", () => {
  const allSorted = [...HUB_FEATURE_KEYS].sort();
  const protectedEmails = new Set([superAdminEmail.toLowerCase()]);

  const baseRow = (overrides: Partial<StaffAccessRow>): StaffAccessRow => ({
    id: "r-1",
    email: synthetic("crew"),
    role: "cad_studio",
    isActive: true,
    ghlUserId: null,
    featureGrants: null,
    provisionedSource: "legacy",
    invitedByStaffId: null,
    ...overrides,
  });

  it("protected row gets all 6 tools in every mode and schema state", () => {
    const row = baseRow({ email: superAdminEmail, role: "exec_admin" });
    for (const mode of ["log", "enforce"] as const) {
      for (const schema of ["ready", "pending_migration"] as const) {
        const out = resolveEffectiveAccess(row, { mode, schema, protectedEmails, isSuperAdmin: true });
        expect(out).toEqual({
          features: allSorted,
          wouldDeny: [],
          accessPath: "protected",
          isSuperAdmin: true,
          schema,
        });
      }
    }
  });

  it("Path 1 (GHL) with null grants uses role defaults in enforce and logs wouldDeny in log", () => {
    const row = baseRow({ ghlUserId: "ghl-cad", role: "cad_studio", featureGrants: null });
    const cadDefaults = [...ROLE_DEFAULT_FEATURES.cad_studio].sort();
    const expectedWouldDeny = allSorted.filter((f) => !cadDefaults.includes(f));

    expect(
      resolveEffectiveAccess(row, { mode: "enforce", schema: "ready", protectedEmails, isSuperAdmin: false }),
    ).toEqual({
      features: cadDefaults,
      wouldDeny: [],
      accessPath: "ghl",
      isSuperAdmin: false,
      schema: "ready",
    });

    expect(
      resolveEffectiveAccess(row, { mode: "log", schema: "ready", protectedEmails, isSuperAdmin: false }),
    ).toEqual({
      features: allSorted,
      wouldDeny: expectedWouldDeny,
      accessPath: "ghl",
      isSuperAdmin: false,
      schema: "ready",
    });

    // Pre-0096 behaves as log even if flag says enforce.
    expect(
      resolveEffectiveAccess(row, { mode: "enforce", schema: "pending_migration", protectedEmails, isSuperAdmin: false }),
    ).toEqual({
      features: allSorted,
      wouldDeny: expectedWouldDeny,
      accessPath: "ghl",
      isSuperAdmin: false,
      schema: "pending_migration",
    });
  });

  it("Path 1 (GHL) with custom grants uses those grants in enforce when ready", () => {
    const row = baseRow({ ghlUserId: "ghl-1", role: "showroom_cs", featureGrants: ["products", "docs"] });
    const enforced = resolveEffectiveAccess(row, {
      mode: "enforce",
      schema: "ready",
      protectedEmails,
      isSuperAdmin: false,
    });
    expect(enforced.features).toEqual(["docs", "products"]);
    expect(enforced.wouldDeny).toEqual([]);

    const logged = resolveEffectiveAccess(row, {
      mode: "log",
      schema: "ready",
      protectedEmails,
      isSuperAdmin: false,
    });
    expect(logged.features).toEqual(allSorted);
    expect(logged.wouldDeny).toEqual(["capture", "feeds_sentinel", "orders_delivery", "review"]);
  });

  it("Path 2 (superadmin_invite) is ALWAYS exact in both log and enforce modes", () => {
    const row = baseRow({
      ghlUserId: null,
      provisionedSource: "superadmin_invite",
      invitedByStaffId: "actor-super",
      featureGrants: ["review", "capture"],
    });
    for (const mode of ["log", "enforce"] as const) {
      const out = resolveEffectiveAccess(row, { mode, schema: "ready", protectedEmails, isSuperAdmin: false });
      expect(out).toEqual({
        features: ["capture", "review"],
        wouldDeny: [],
        accessPath: "superadmin_invite",
        isSuperAdmin: false,
        schema: "ready",
      });
    }
  });

  it("legacy unlinked row gets none in enforce and all 6 (wouldDeny all 6) in log / pre-0096", () => {
    const row = baseRow({ ghlUserId: null, provisionedSource: "legacy", featureGrants: null });
    expect(
      resolveEffectiveAccess(row, { mode: "enforce", schema: "ready", protectedEmails, isSuperAdmin: false }),
    ).toEqual({
      features: [],
      wouldDeny: [],
      accessPath: "unprovisioned",
      isSuperAdmin: false,
      schema: "ready",
    });
    for (const schema of ["ready", "pending_migration"] as const) {
      const out = resolveEffectiveAccess(row, {
        mode: schema === "ready" ? "log" : "enforce",
        schema,
        protectedEmails,
        isSuperAdmin: false,
      });
      expect(out.features).toEqual(allSorted);
      expect(out.wouldDeny).toEqual(allSorted);
      expect(out.accessPath).toBe("unprovisioned");
    }
  });
});

/* ---------------------------------------------------------------- AC-2c.2, AC-2c.3, AC-2c.4 */

describe("AC-2c.2: validateCcpatioInviteEmail and zero-write refusals", () => {
  it("refuses personal, other domain, partner, subdomain, display-name, and reserved emails", () => {
    expect(validateCcpatioInviteEmail("person@gmail.com")).toEqual({ ok: false, reason: "not_ccpatio" });
    expect(validateCcpatioInviteEmail("person@othercompany.com")).toEqual({ ok: false, reason: "not_ccpatio" });
    expect(validateCcpatioInviteEmail(partnerSuperAdminEmail)).toEqual({ ok: false, reason: "not_ccpatio" });
    expect(validateCcpatioInviteEmail("person@sub.ccpatio.com")).toEqual({ ok: false, reason: "not_ccpatio" });
    expect(validateCcpatioInviteEmail("Name <person@ccpatio.com>")).toEqual({ ok: false, reason: "bad_email" });
    expect(validateCcpatioInviteEmail("ghl-embed@ccpatio.com")).toEqual({ ok: false, reason: "reserved" });
    expect(validateCcpatioInviteEmail("  NewHire@CCPatio.com  ")).toEqual({ ok: true, email: synthetic("newhire") });
  });

  it("inviteCcpatioStaff refuses empty features, non-SuperAdmin, pending_migration, already in GHL, and inactive invite with 0 writes", async () => {
    // pending_migration
    expect(
      await inviteCcpatioStaff(
        { actorStaffId: SUPER_ACTOR_DB.id, email: synthetic("a"), displayName: "A", features: ["docs"] },
        { db: fake.db as never, schemaState: async () => "pending_migration" },
      ),
    ).toEqual({ ok: false, status: "pending_migration" });

    // non-SuperAdmin
    queueSelect("hub_staff_members", [{ ...SUPER_ACTOR_DB, email: synthetic("ops-exec") }]);
    expect(
      await inviteCcpatioStaff(
        { actorStaffId: "ops-exec", email: synthetic("a"), displayName: "A", features: ["docs"] },
        { db: fake.db as never, schemaState: async () => "ready" },
      ),
    ).toEqual({ ok: false, status: "not_superadmin" });

    // empty features (Safeguard C)
    queueSelect("hub_staff_members", [SUPER_ACTOR_DB]);
    expect(
      await inviteCcpatioStaff(
        { actorStaffId: SUPER_ACTOR_DB.id, email: synthetic("a"), displayName: "A", features: [] },
        { db: fake.db as never, schemaState: async () => "ready" },
      ),
    ).toEqual({ ok: false, status: "no_features" });

    // already in HighLevel
    queueSelect("hub_staff_members", [SUPER_ACTOR_DB]);
    queueSelect("hub_staff_members", [
      { id: "ghl-row", email: synthetic("in-ghl"), ghl_user_id: "u-9", is_active: true, provisioned_source: "ghl_sync" },
    ]);
    expect(
      await inviteCcpatioStaff(
        { actorStaffId: SUPER_ACTOR_DB.id, email: synthetic("in-ghl"), displayName: "In GHL", features: ["products"] },
        { db: fake.db as never, schemaState: async () => "ready" },
      ),
    ).toEqual({ ok: false, status: "already_in_highlevel" });

    // inactive invited row
    queueSelect("hub_staff_members", [SUPER_ACTOR_DB]);
    queueSelect("hub_staff_members", [
      { id: "inv-off", email: synthetic("inv-off"), ghl_user_id: null, is_active: false, provisioned_source: "superadmin_invite" },
    ]);
    expect(
      await inviteCcpatioStaff(
        { actorStaffId: SUPER_ACTOR_DB.id, email: synthetic("inv-off"), displayName: "Inv Off", features: ["products"] },
        { db: fake.db as never, schemaState: async () => "ready" },
      ),
    ).toEqual({ ok: false, status: "already_invited_inactive" });

    // partner email
    queueSelect("hub_staff_members", [SUPER_ACTOR_DB]);
    expect(
      await inviteCcpatioStaff(
        { actorStaffId: SUPER_ACTOR_DB.id, email: OUTSIDE_PARTNER, displayName: "Out", features: ["products"] },
        { db: fake.db as never, schemaState: async () => "ready" },
      ),
    ).toEqual({ ok: false, status: "not_ccpatio" });

    // bad display name
    queueSelect("hub_staff_members", [SUPER_ACTOR_DB]);
    expect(
      await inviteCcpatioStaff(
        { actorStaffId: SUPER_ACTOR_DB.id, email: synthetic("new"), displayName: "   ", features: ["products"] },
        { db: fake.db as never, schemaState: async () => "ready" },
      ),
    ).toEqual({ ok: false, status: "bad_name" });

    expect(writeOps()).toHaveLength(0);
    expect(fake.state.transactions).toBe(0);
  });
});

describe("AC-2c.3 & AC-2c.4: transactional invite, edit, deactivate, reactivate + audit rollback", () => {
  const fixedNow = new Date("2026-12-24T12:00:00Z");

  it("inviteCcpatioStaff inserts 1 row + 1 staff_invite audit row in 1 transaction with exact SHA-256", async () => {
    queueSelect("hub_staff_members", [SUPER_ACTOR_DB]);
    queueSelect("hub_staff_members", []);
    fake.state.insertReturning = [{ id: "new-staff-1" }];

    const out = await inviteCcpatioStaff(
      {
        actorStaffId: SUPER_ACTOR_DB.id,
        email: synthetic("newhire"),
        displayName: "New Hire",
        features: ["docs", "capture", "docs"],
      },
      { db: fake.db as never, schemaState: async () => "ready", now: () => fixedNow },
    );
    expect(out).toEqual({ ok: true, status: "invited" });
    expect(fake.state.transactions).toBe(1);
    const inserts = opsOn("insert", "hub_staff_members");
    expect(inserts).toHaveLength(1);
    expect(inserts[0]?.inTx).toBe(true);
    expect(inserts[0]?.values).toMatchObject({
      email: synthetic("newhire"),
      display_name: "New Hire",
      ghl_user_id: null,
      role: "showroom_cs",
      is_active: true,
      provisioned_source: "superadmin_invite",
      invited_by_staff_id: SUPER_ACTOR_DB.id,
      feature_grants: ["capture", "docs"],
    });
    const audits = opsOn("insert", "liz_audit_events");
    expect(audits).toHaveLength(1);
    expect(audits[0]?.inTx).toBe(true);
    const expectedDigest = createHash("sha256")
      .update("new-staff-1\ncapture,docs\ntrue\n", "utf8")
      .digest("hex");
    expect(audits[0]?.values).toMatchObject({
      actor_email: superAdminEmail.toLowerCase(),
      staff_role: "exec_admin",
      tool_name: "staff_invite",
      args_digest: expectedDigest,
      confirmation_token: null,
      result_status: "invited",
    });
  });

  it("inviteCcpatioStaff converts an existing legacy unlinked row in place", async () => {
    queueSelect("hub_staff_members", [SUPER_ACTOR_DB]);
    queueSelect("hub_staff_members", [
      { id: "legacy-1", email: synthetic("legacy"), ghl_user_id: null, is_active: true, provisioned_source: "legacy" },
    ]);
    const out = await inviteCcpatioStaff(
      {
        actorStaffId: SUPER_ACTOR_DB.id,
        email: synthetic("legacy"),
        displayName: "Legacy Converted",
        features: ["products"],
      },
      { db: fake.db as never, schemaState: async () => "ready", now: () => fixedNow },
    );
    expect(out).toEqual({ ok: true, status: "invited" });
    expect(fake.state.transactions).toBe(1);
    expect(opsOn("update", "hub_staff_members")).toHaveLength(1);
    expect(opsOn("update", "hub_staff_members")[0]?.set).toMatchObject({
      provisioned_source: "superadmin_invite",
      invited_by_staff_id: SUPER_ACTOR_DB.id,
      feature_grants: ["products"],
      is_active: true,
      deactivated_reason: null,
      deactivated_at: null,
    });
    expect(opsOn("insert", "liz_audit_events")).toHaveLength(1);
  });

  it("failed audit insert rolls back inviteCcpatioStaff inside the transaction", async () => {
    queueSelect("hub_staff_members", [SUPER_ACTOR_DB]);
    queueSelect("hub_staff_members", []);
    fake.state.throwOnInsertInto = "liz_audit_events";
    await expect(
      inviteCcpatioStaff(
        { actorStaffId: SUPER_ACTOR_DB.id, email: synthetic("rollback"), displayName: "RB", features: ["docs"] },
        { db: fake.db as never, schemaState: async () => "ready" },
      ),
    ).rejects.toThrow(/simulated insert failure/);
    expect(fake.state.transactions).toBe(1);
    expect(writeOps().every((o) => o.inTx)).toBe(true);
  });

  it("updateStaffFeatureGrants refuses [] (Safeguard C), null on invited row, protected, and self; allows null on GHL row", async () => {
    // self
    queueSelect("hub_staff_members", [SUPER_ACTOR_DB]);
    expect(
      await updateStaffFeatureGrants(
        { actorStaffId: SUPER_ACTOR_DB.id, targetStaffId: SUPER_ACTOR_DB.id, features: ["docs"] },
        { db: fake.db as never, schemaState: async () => "ready" },
      ),
    ).toEqual({ ok: false, status: "self_target" });

    // protected
    queueSelect("hub_staff_members", [SUPER_ACTOR_DB]);
    queueSelect("hub_staff_members", [
      { id: "prot-2", email: superAdminEmail, ghl_user_id: "g-1", is_active: true, provisioned_source: "bootstrap" },
    ]);
    expect(
      await updateStaffFeatureGrants(
        { actorStaffId: SUPER_ACTOR_DB.id, targetStaffId: "prot-2", features: ["docs"] },
        { db: fake.db as never, schemaState: async () => "ready" },
      ),
    ).toEqual({ ok: false, status: "protected_target" });

    // [] refused
    queueSelect("hub_staff_members", [SUPER_ACTOR_DB]);
    queueSelect("hub_staff_members", [
      { id: "ghl-2", email: synthetic("ghl2"), ghl_user_id: "g-2", is_active: true, provisioned_source: "ghl_sync" },
    ]);
    expect(
      await updateStaffFeatureGrants(
        { actorStaffId: SUPER_ACTOR_DB.id, targetStaffId: "ghl-2", features: [] },
        { db: fake.db as never, schemaState: async () => "ready" },
      ),
    ).toEqual({ ok: false, status: "no_features" });

    // null refused on invited row
    queueSelect("hub_staff_members", [SUPER_ACTOR_DB]);
    queueSelect("hub_staff_members", [
      { id: "inv-1", email: synthetic("inv1"), ghl_user_id: null, is_active: true, provisioned_source: "superadmin_invite" },
    ]);
    expect(
      await updateStaffFeatureGrants(
        { actorStaffId: SUPER_ACTOR_DB.id, targetStaffId: "inv-1", features: null },
        { db: fake.db as never, schemaState: async () => "ready" },
      ),
    ).toEqual({ ok: false, status: "no_features" });

    expect(writeOps()).toHaveLength(0);

    // null allowed on Path 1 GHL row
    queueSelect("hub_staff_members", [SUPER_ACTOR_DB]);
    queueSelect("hub_staff_members", [
      { id: "ghl-2", email: synthetic("ghl2"), ghl_user_id: "g-2", is_active: true, provisioned_source: "ghl_sync" },
    ]);
    const reset = await updateStaffFeatureGrants(
      { actorStaffId: SUPER_ACTOR_DB.id, targetStaffId: "ghl-2", features: null },
      { db: fake.db as never, schemaState: async () => "ready", now: () => fixedNow },
    );
    expect(reset).toEqual({ ok: true, status: "features_updated" });
    expect(opsOn("update", "hub_staff_members")[0]?.set).toMatchObject({ feature_grants: null });
    expect(opsOn("insert", "liz_audit_events")[0]?.values).toMatchObject({
      tool_name: "staff_features_update",
      result_status: "features:0",
    });
  });

  it("setStaffActive deactivates with superadmin_disabled and reactivates clearing reason/timestamp", async () => {
    // deactivate
    queueSelect("hub_staff_members", [SUPER_ACTOR_DB]);
    queueSelect("hub_staff_members", [
      { id: "t-1", email: synthetic("t1"), feature_grants: ["products"], is_active: true },
    ]);
    const off = await setStaffActive(
      { actorStaffId: SUPER_ACTOR_DB.id, targetStaffId: "t-1", active: false },
      { db: fake.db as never, schemaState: async () => "ready", now: () => fixedNow },
    );
    expect(off).toEqual({ ok: true, status: "deactivated" });
    expect(opsOn("update", "hub_staff_members")[0]?.set).toMatchObject({
      is_active: false,
      deactivated_reason: "superadmin_disabled",
      deactivated_at: fixedNow,
    });
    expect(opsOn("insert", "liz_audit_events")[0]?.values).toMatchObject({
      tool_name: "staff_deactivate",
      result_status: "deactivated",
    });

    // reactivate
    fake.state.ops = [];
    queueSelect("hub_staff_members", [SUPER_ACTOR_DB]);
    queueSelect("hub_staff_members", [
      { id: "t-1", email: synthetic("t1"), feature_grants: ["products"], is_active: false },
    ]);
    const on = await setStaffActive(
      { actorStaffId: SUPER_ACTOR_DB.id, targetStaffId: "t-1", active: true },
      { db: fake.db as never, schemaState: async () => "ready", now: () => fixedNow },
    );
    expect(on).toEqual({ ok: true, status: "reactivated" });
    expect(opsOn("update", "hub_staff_members")[0]?.set).toMatchObject({
      is_active: true,
      deactivated_reason: null,
      deactivated_at: null,
    });
    expect(opsOn("insert", "liz_audit_events")[0]?.values).toMatchObject({
      tool_name: "staff_reactivate",
      result_status: "reactivated",
    });
  });
});

/* ---------------------------------------------------------------- AC-2c.5 & AC-2c.6 */

describe("AC-2c.5: requireMobileStaff tool gates and mobileAuthErrorResponse", () => {
  const internalClaims = {
    staffId: "s-1",
    email: synthetic("cad"),
    displayName: "CAD",
    role: "cad_studio" as HubStaffRole,
    iat: 0,
    exp: Number.MAX_SAFE_INTEGER,
  };

  it("denies missing requiredFeature with 403 feature_not_granted and exact API JSON", async () => {
    const token = await mintStaffSessionCookie(internalClaims);
    const res = await requireMobileStaff(
      "/m/delivery",
      { requiredFeature: "orders_delivery" },
      {
        readTokens: async () => [token],
        resolveVerified: async () => internalClaims,
        loadAccess: async () => ({
          status: "ok",
          access: {
            features: ["capture", "docs", "feeds_sentinel", "products", "review"],
            wouldDeny: [],
            accessPath: "ghl",
            isSuperAdmin: false,
            schema: "ready",
          },
        }),
      },
    );
    expect(res).toEqual({
      ok: false,
      status: 403,
      reason: "feature_not_granted",
      feature: "orders_delivery",
    });
    if (!res.ok) {
      const http = mobileAuthErrorResponse(res);
      expect(http.status).toBe(403);
      expect(http.headers.get("cache-control")).toBe("no-store");
      expect(await http.json()).toEqual({
        ok: false,
        error: "feature_not_granted",
        feature: "orders_delivery",
        message: M_COPY.featureNotGrantedBody,
      });
    }
  });

  it("unavailable loadAccess returns 503 on gated routes and fail-closed ok on always-on routes", async () => {
    const token = await mintStaffSessionCookie(internalClaims);
    const gated = await requireMobileStaff(
      "/m/products",
      { requiredFeature: "products" },
      {
        readTokens: async () => [token],
        resolveVerified: async () => internalClaims,
        loadAccess: async () => ({ status: "unavailable" }),
      },
    );
    expect(gated).toEqual({ ok: false, status: 503, reason: "access_unavailable" });
    if (!gated.ok) {
      const http = mobileAuthErrorResponse(gated);
      expect(http.status).toBe(503);
      expect(await http.json()).toEqual({
        ok: false,
        error: "access_unavailable",
        message: M_COPY.accessUnavailableBody,
      });
    }

    const alwaysOn = await requireMobileStaff(
      "/m",
      {},
      {
        readTokens: async () => [token],
        resolveVerified: async () => internalClaims,
        loadAccess: async () => ({ status: "unavailable" }),
      },
    );
    expect(alwaysOn.ok).toBe(true);
    if (alwaysOn.ok) {
      expect(alwaysOn.staff.features).toEqual([]);
      expect(alwaysOn.staff.accessPath).toBe("unprovisioned");
      expect(alwaysOn.staff.isSuperAdmin).toBe(false);
    }
  });
});

/* ---------------------------------------------------------------- AC-2c.7: pre-0096 42703 */

describe("AC-2c.7: pre-0096 42703 fallback across all 5 auth flows, sync, and roster", () => {
  beforeEach(() => {
    fake.state.throwOnProbe = missing42703();
  });

  it("probe caches pending_migration for 60s and never leaks 0096 column names in any auth flow", async () => {
    expect(await staffAccessSchemaState(fake.db as never, { nowMs: 1000 })).toBe("pending_migration");
    expect(await staffAccessSchemaState(fake.db as never, { nowMs: 30_000 })).toBe("pending_migration");

    // 1. requestStandaloneStaffOtp
    queueSelect("hub_staff_members", [CORE_ROW({ email: synthetic("otp") })]);
    queueSelect("hub_staff_otp_challenges", [{ n: 0 }]);
    const reqStandalone = await requestStandaloneStaffOtp(
      { email: synthetic("otp"), ip: "127.0.0.1" },
      {
        db: fake.db as never,
        takeIpToken: async () => true,
        resend: async () => ({ ok: true }),
      },
    );
    expect(reqStandalone.outcome).toBe("sent");

    // 2. verifyStandaloneStaffOtp
    const keys = resolveStandaloneOtpKeys()!;
    queueSelect("hub_staff_members", [CORE_ROW({ email: synthetic("otp") })]);
    queueSelect("hub_staff_otp_challenges", [
      {
        id: "ch-1",
        code_sha256: standaloneOtpDigest(keys, synthetic("otp"), "123456"),
        expires_at: new Date(Date.now() + 60_000),
        attempts: 0,
      },
    ]);
    fake.state.updateReturning = [{ id: "ch-1" }];
    const verStandalone = await verifyStandaloneStaffOtp(
      { email: synthetic("otp"), code: "123456", ip: "127.0.0.1" },
      { db: fake.db as never, takeIpToken: async () => true },
    );
    expect(verStandalone.ok).toBe(true);

    // 3. requestStaffOtp (legacy GHL embed)
    queueSelect("hub_staff_members", [CORE_ROW({ email: superAdminEmail })]);
    queueSelect("hub_staff_members", [CORE_ROW({ email: synthetic("other-exec") })]);
    queueSelect("hub_staff_members", [CORE_ROW({ email: synthetic("kian") })]);
    queueSelect("hub_staff_members", [CORE_ROW({ email: synthetic("otp") })]);
    const reqLegacy = await requestStaffOtp({ email: synthetic("otp") });
    expect(reqLegacy.ok).toBe(true);

    // 4. verifyStaffOtp (legacy GHL embed)
    queueSelect("hub_staff_members", [CORE_ROW({ email: synthetic("otp") })]);
    queueSelect("hub_staff_otp_challenges", [
      {
        id: "ch-2",
        code_sha256: hashStaffOtpCode("654321"),
        expires_at: new Date(Date.now() + 60_000),
        attempts: 0,
      },
    ]);
    const verLegacy = await verifyStaffOtp({ email: synthetic("otp"), code: "654321" });
    expect(verLegacy.ok).toBe(true);

    // 5. verifyAdminPasskeyLogin
    queueSelect("hub_staff_members", [CORE_ROW({ email: superAdminEmail })]);
    queueSelect("hub_staff_members", [CORE_ROW({ email: synthetic("other-exec") })]);
    queueSelect("hub_staff_members", [CORE_ROW({ email: superAdminEmail, role: "exec_admin" })]);
    const verPasskey = await verifyAdminPasskeyLogin({
      email: superAdminEmail,
      passkey: "phase2c-test-admin-passkey-0123456789",
    });
    expect(verPasskey.ok).toBe(true);

    // Desktop members helpers + Layer 2 loadStaffAccess + roster list
    queueSelect("hub_staff_members", [CORE_ROW({ email: superAdminEmail })]);
    queueSelect("hub_staff_members", [CORE_ROW({ email: synthetic("other-exec") })]);
    queueSelect("hub_staff_members", [CORE_ROW({ email: synthetic("member") })]);
    expect(await listActiveStaffMembers()).toHaveLength(1);

    queueSelect("hub_staff_members", [CORE_ROW({ id: "staff-1" })]);
    const access = await loadStaffAccess("staff-1", { db: fake.db as never, env: { HUB_FEATURE_GATE_MODE: "enforce" } });
    expect(access.status).toBe("ok");
    if (access.status === "ok") expect(access.access.schema).toBe("pending_migration");

    queueSelect("hub_staff_members", [CORE_ROW({ id: "staff-1", email: synthetic("member") })]);
    const roster = await listStaffAccessRoster({ db: fake.db as never });
    expect(roster.status).toBe("ok");
    expect(roster.schema).toBe("pending_migration");
    if (roster.status === "ok") {
      expect(EMAIL_LEAK_RE.test(roster.items[0]!.maskedEmail)).toBe(false);
    }

    expectNoNew0096ColumnsInNonProbeOps();
  });
});

/* ---------------------------------------------------------------- AC-2c.8: sticky vs re-hire */

describe("AC-2c.8: sticky superadmin_disabled vs ghl_offboarded re-hire & offboard reasons", () => {
  const actor = {
    staffId: SUPER_ACTOR_DB.id,
    email: superAdminEmail,
    displayName: "Super Actor",
    role: "exec_admin" as HubStaffRole,
  };

  it("keeps superadmin_disabled inactive, re-activates ghl_offboarded and null-reason, and sets reason on live offboard", async () => {
    const fetchUsers = async (): Promise<FetchGhlLocationUsersResult> => ({
      ok: true,
      users: [
        { id: "ghl-sticky-new", email: synthetic("sticky"), name: "Sticky Renamed", phone: "555-0100", role: "showroom_cs", ghlRole: "user" },
        { id: "ghl-rehire", email: synthetic("rehire"), name: "Rehire", phone: null, role: "showroom_cs", ghlRole: "user" },
        { id: "ghl-legacy", email: synthetic("legacyoff"), name: "Legacy Off", phone: null, role: "showroom_cs", ghlRole: "user" },
        { id: "ghl-invited", email: synthetic("invlater"), name: "Invited Later", phone: null, role: "showroom_cs", ghlRole: "user" },
      ],
      meta: { rawCount: 4, total: 4 },
    });

    // Queue order: ensureBootstrapExecAdmins (2 seeds) + runStaffImportLoop (4 users)
    queueSelect("hub_staff_members", [{ id: "b-1", role: "exec_admin" }]);
    queueSelect("hub_staff_members", [{ id: "b-2", role: "exec_admin" }]);
    queueSelect("hub_staff_members", [
      CORE_ROW({ id: "u-sticky", email: synthetic("sticky"), is_active: false, deactivated_reason: "superadmin_disabled", feature_grants: ["docs"], provisioned_source: "ghl_sync" }),
    ]);
    queueSelect("hub_staff_members", [
      CORE_ROW({ id: "u-rehire", email: synthetic("rehire"), is_active: false, deactivated_reason: "ghl_offboarded", feature_grants: null, provisioned_source: "ghl_sync" }),
    ]);
    queueSelect("hub_staff_members", [
      CORE_ROW({ id: "u-legacy", email: synthetic("legacyoff"), is_active: false, deactivated_reason: null, feature_grants: null, provisioned_source: "legacy" }),
    ]);
    queueSelect("hub_staff_members", [
      CORE_ROW({ id: "u-inv", email: synthetic("invlater"), ghl_user_id: null, is_active: true, deactivated_reason: null, feature_grants: ["capture"], provisioned_source: "superadmin_invite" }),
    ]);

    const res = await syncGhlUsersIntoHubStaff(undefined, {
      db: fake.db as never,
      fetchUsers,
      schemaState: "ready",
    });
    expect(res).toEqual({ ok: true, imported: 0, updated: 4 });

    const updates = opsOn("update", "hub_staff_members");
    // 0, 1 are bootstrap execs; 2=sticky, 3=rehire, 4=legacy, 5=invited linked
    expect(updates[2]?.set).toMatchObject({ ghl_user_id: "ghl-sticky-new", display_name: "Sticky Renamed", phone: "555-0100" });
    expect("is_active" in (updates[2]?.set ?? {})).toBe(false);
    expect("deactivated_reason" in (updates[2]?.set ?? {})).toBe(false);
    expect(updates[3]?.set).toMatchObject({ is_active: true, deactivated_reason: null, deactivated_at: null });
    expect(updates[4]?.set).toMatchObject({ is_active: true, deactivated_reason: null, deactivated_at: null });
    // Linking an invited row keeps feature_grants & provisioned_source untouched.
    expect(updates[5]?.set).toMatchObject({ ghl_user_id: "ghl-invited", is_active: true });
    expect("feature_grants" in (updates[5]?.set ?? {})).toBe(false);
    expect("provisioned_source" in (updates[5]?.set ?? {})).toBe(false);

    // Live offboard with ready schema sets deactivated_reason = 'ghl_offboarded'
    fake.state.ops = [];
    fake.state.selects = new Map();
    const roster = [
      { id: "r-1", email: synthetic("stay1"), displayName: "Stay 1", ghlUserId: "g-1", isActive: true },
      { id: "r-2", email: synthetic("stay2"), displayName: "Stay 2", ghlUserId: "g-2", isActive: true },
      { id: "r-3", email: synthetic("stay3"), displayName: "Stay 3", ghlUserId: "g-3", isActive: true },
      { id: "r-4", email: synthetic("stay4"), displayName: "Stay 4", ghlUserId: "g-4", isActive: true },
      { id: "r-gone", email: synthetic("gone"), displayName: "Gone", ghlUserId: "g-gone", isActive: true },
      { id: "r-inv", email: synthetic("invited"), displayName: "Invited", ghlUserId: null, isActive: true },
    ];
    queueSelect("hub_staff_members", roster);
    fake.state.updateReturning = [{ id: "r-gone" }];
    const offOut = await syncGhlUsersIntoHubStaff(
      { offboard: { mode: "live", actor } },
      {
        db: fake.db as never,
        schemaState: "ready",
        fetchUsers: async () => ({
          ok: true,
          users: roster.slice(0, 4).map((r) => ({ id: r.ghlUserId!, email: r.email, name: r.displayName, phone: null, role: "showroom_cs", ghlRole: "user" })),
          meta: { rawCount: 4, total: 4 },
        }),
      },
    );
    expect(offOut.ok).toBe(true);
    const deactivation = opsOn("update", "hub_staff_members").find((o) => o.set?.is_active === false);
    expect(deactivation?.set?.deactivated_reason).toBe("ghl_offboarded");
    expect(deactivation?.set?.deactivated_at).toBeInstanceOf(Date);

    // Ensure refreshTeamAccess forwards schemaState cleanly.
    fake.state.ops = [];
    fake.state.selects = new Map();
    queueSelect("hub_staff_members", [{ ...SUPER_ACTOR_DB, displayName: SUPER_ACTOR_DB.display_name, isActive: true }]);
    queueSelect("hub_staff_members", roster);
    const logRefresh = await refreshTeamAccess(
      { staffId: SUPER_ACTOR_DB.id, confirmLargeRemoval: false },
      {
        db: fake.db as never,
        schemaState: "ready",
        env: {},
        fetchUsers: async () => ({
          ok: true,
          users: roster.slice(0, 4).map((r) => ({ id: r.ghlUserId!, email: r.email, name: r.displayName, phone: null, role: "showroom_cs", ghlRole: "user" })),
          meta: { rawCount: 4, total: 4 },
        }),
      },
    );
    expect(logRefresh.ok).toBe(true);
    expect(writeOps()).toHaveLength(0);
  });
});

/* ---------------------------------------------------------------- AC-2c.9: updateStaffRole guard */

describe("AC-2c.9: desktop members route untouched & updateStaffRole refuses invited rows", () => {
  const actorClaims = {
    staffId: SUPER_ACTOR_DB.id,
    email: superAdminEmail,
    displayName: "Super Actor",
    role: "exec_admin" as HubStaffRole,
    iat: 0,
    exp: Number.MAX_SAFE_INTEGER,
  };

  it("refuses role edits on unlinked superadmin_invite rows and allows HighLevel-linked rows", async () => {
    queueSelect("hub_staff_members", [
      { id: "inv-1", ghlUserId: null, provisionedSource: "superadmin_invite" },
    ]);
    const refused = await updateStaffRole({ staffId: "inv-1", role: "exec_admin", actor: actorClaims });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error).toMatch(/People & Tools/);
    expect(writeOps()).toHaveLength(0);

    queueSelect("hub_staff_members", [
      { id: "ghl-1", ghlUserId: "u-1", provisionedSource: "ghl_sync" },
    ]);
    fake.state.updateReturning = [CORE_ROW({ id: "ghl-1", role: "cad_studio" })];
    const allowed = await updateStaffRole({ staffId: "ghl-1", role: "cad_studio", actor: actorClaims });
    expect(allowed.ok).toBe(true);
  });

  it("src/app/api/auth/staff/members/route.ts has zero diff vs 6f547f4", () => {
    const diff = execFileSync("git", ["diff", "6f547f4", "--", "src/app/api/auth/staff/members/route.ts"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    expect(diff.trim()).toBe("");
  });
});

/* ---------------------------------------------------------------- static scans & AC-2c.10/11 */

describe("static scans, AC-2c.10 polish, and AC-2c.11 migration 0096 shape", () => {
  it("no bare .select() or .returning() on hub_staff_members under src/server/staff/", () => {
    const dir = path.join(ROOT, "src/server/staff");
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
      const src = read(`src/server/staff/${file}`);
      expect(src, file).not.toMatch(/\.select\(\s*\)\s*\.from\(\s*hub_staff_members\s*\)/);
      expect(src, file).not.toMatch(/update\(\s*hub_staff_members\s*\)[\s\S]{0,220}\.returning\(\s*\)/);
    }
  });

  it("staff-access.ts is a true leaf module (imports none of staff-auth, ghl-staff-sync, m-route-auth)", () => {
    const src = read("src/server/staff/staff-access.ts");
    expect(src).not.toMatch(/from\s+"@\/server\/staff\/(?:staff-auth|ghl-staff-sync|m-route-auth)"/);
  });

  it("forbidden() is never called inside a try block under src/app/(phone)/m/", () => {
    const files = [
      "src/app/(phone)/m/products/page.tsx",
      "src/app/(phone)/m/apps/team/page.tsx",
    ];
    for (const rel of files) {
      const src = read(rel);
      expect(src, rel).toContain("forbidden()");
      // Ensure no try { ... forbidden() ... } block wraps the call.
      expect(src, rel).not.toMatch(/try\s*\{[^}]*forbidden\s*\(/);
    }
  });

  it("next.config.ts enables experimental.authInterrupts", () => {
    const cfg = read("next.config.ts");
    expect(cfg).toMatch(/experimental:\s*\{[\s\S]*authInterrupts:\s*true/);
  });

  it("Home drops duplicate badge and anvil-config import; tabbar is never fixed", () => {
    const home = read("src/app/(phone)/m/page.tsx");
    expect(home).not.toContain("ANVIL_WORKSPACE_BADGE");
    expect(home).not.toContain("brand/anvil-config");
    const css = read("src/app/(phone)/m/m-theme.css");
    expect(css).toContain('[data-m-theme]:has([data-m-deny-tab="products"]) .m-tab[data-tab="products"]');
    expect(css).toContain('[data-m-theme]:has([data-m-deny-tab="capture"]) .m-tab[data-tab="capture"]');
    expect(css).toContain('[data-m-theme]:has([data-m-deny-tab="orders"]) .m-tab[data-tab="orders"]');
    expect(css).toMatch(/\.m-tabbar\s*\{[^}]*flex:\s*0\s+0\s+auto/);
    expect(css).not.toMatch(/\.m-tabbar\s*\{[^}]*position:\s*fixed/);
  });

  it("migration 0096 matches §4.3 rules and journal has idx 98 / when 1798210800000", () => {
    const sql = read("src/server/db/migrations/0096_staff_invites_and_feature_grants.sql");
    const sqlBody = sql
      .split(/\r?\n/)
      .filter((line) => !line.trimStart().startsWith("--"))
      .join("\n");
    expect(sqlBody).not.toMatch(/\bDROP\b|\bTRUNCATE\b|\bGRANT\b|ALTER\s+COLUMN\s+.*\s+TYPE\b/i);
    expect(sql).toContain('ALTER TABLE "hub_staff_members" ENABLE ROW LEVEL SECURITY;');
    expect(sql).toContain('REVOKE ALL ON TABLE "hub_staff_members" FROM PUBLIC;');
    expect(sql).toContain('REVOKE ALL ON TABLE "hub_staff_members" FROM anon, authenticated;');
    for (const col of NEW_0096_COLS) expect(sql).toContain(`ADD COLUMN IF NOT EXISTS "${col}"`);
    for (const chk of [
      "hub_staff_members_feature_grants_chk",
      "hub_staff_members_provisioned_source_chk",
      "hub_staff_members_deactivated_reason_chk",
      "hub_staff_members_invite_shape_chk",
    ]) {
      expect(sql).toContain(chk);
    }

    const journal = JSON.parse(read("src/server/db/migrations/meta/_journal.json")) as {
      entries: Array<{ idx: number; when: number; tag: string; version: string; breakpoints: boolean }>;
    };
    // Pinned by tag (findIndex), so later 0097+ entries never break this phase invariant.
    const at = journal.entries.findIndex((e) => e.tag === "0096_staff_invites_and_feature_grants");
    expect(at).toBeGreaterThan(0);
    const entry = journal.entries[at]!;
    expect(journal.entries[at - 1]!.tag).toBe("0095_security_grants_and_staff_otp");
    expect(entry).toEqual({
      idx: 98,
      version: "7",
      when: 1798210800000,
      tag: "0096_staff_invites_and_feature_grants",
      breakpoints: true,
    });
  });

  it("findBannedUiJargon returns [] across M_COPY and JSX text of forbidden.tsx and team/page.tsx", () => {
    for (const [k, v] of Object.entries(M_COPY)) {
      expect(findBannedUiJargon(v), k).toEqual([]);
    }
    for (const rel of ["src/app/(phone)/m/forbidden.tsx", "src/app/(phone)/m/apps/team/page.tsx"]) {
      const src = read(rel);
      const jsxText = [...src.matchAll(/>([^<>{}]+)</g)].map((m) => m[1]).join(" ");
      expect(findBannedUiJargon(jsxText), rel).toEqual([]);
      expect(src, rel).not.toMatch(/localStorage|sessionStorage|brand\/anvil-config/);
    }
  });
});

/* ---------------------------------------------------------------- Stage 4 QC repairs */

describe("Stage 4 QC repairs (R1–R8)", () => {
  it("R1: next.config.ts is pure LF with no BOM and keeps authInterrupts", () => {
    const raw = fs.readFileSync(path.join(ROOT, "next.config.ts"));
    expect(raw[0]).not.toBe(0xef);
    const text = raw.toString("utf8");
    expect(text).not.toContain("\r");
    expect(text).toMatch(/experimental:\s*\{\s*authInterrupts:\s*true,\s*\}/);
  });

  it("R3/R4/R6: team page checks partner_isolated before forbidden(), handles outages in-page, and re-verifies the actor in all 3 actions", () => {
    const src = read("src/app/(phone)/m/apps/team/page.tsx");
    const partnerAt = src.indexOf('auth.reason === "partner_isolated"');
    const forbiddenAt = src.indexOf("if (!actor) forbidden();");
    expect(partnerAt).toBeGreaterThan(0);
    expect(forbiddenAt).toBeGreaterThan(partnerAt);
    expect(src.match(/forbidden\(\);/g)).toHaveLength(1);
    expect(src).toContain('data-m-access-unavailable="true"');
    expect(src).toMatch(/try\s*\{\s*actor = await verifySuperAdminStaffId\(auth\.staff\.staffId\);\s*\}\s*catch\s*\{\s*return <AccessUnavailableCard \/>;/);
    expect(src).toMatch(/try\s*\{\s*roster = await listStaffAccessRoster\(\);\s*\}\s*catch/);
    const bodies = src.split('"use server";').slice(1).map((b) => b.slice(0, b.indexOf("\n}\n")));
    expect(bodies).toHaveLength(3);
    for (const body of bodies) {
      expect(body).toContain('requireMobileStaff("/m/apps/team")');
      expect(body).toContain("actorIsVerifiedSuperAdmin(auth.staff.staffId)");
      expect(body).not.toContain("forbidden(");
    }
    expect(src).toMatch(/async function actorIsVerifiedSuperAdmin[\s\S]*?verifySuperAdminStaffId\(staffId\)/);
  });

  it("R5: products page checks partner_isolated before access_unavailable and forbidden()", () => {
    const src = read("src/app/(phone)/m/products/page.tsx");
    const partnerAt = src.indexOf('auth.reason === "partner_isolated"');
    const unavailableAt = src.indexOf('auth.reason === "access_unavailable"');
    const forbiddenAt = src.indexOf("forbidden();");
    expect(partnerAt).toBeGreaterThan(0);
    expect(unavailableAt).toBeGreaterThan(partnerAt);
    expect(forbiddenAt).toBeGreaterThan(unavailableAt);
  });

  it("R7: updateStaffFeatureGrants refuses partner, reserved-embed and unlinked non-ccpatio targets with 0 writes", async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ id: "p-1", email: OUTSIDE_PARTNER, ghl_user_id: "g-p", is_active: true, provisioned_source: "ghl_sync" }, "partner"],
      [{ id: "e-1", email: synthetic("ghl-embed"), ghl_user_id: null, is_active: true, provisioned_source: "legacy" }, "reserved"],
      [{ id: "n-1", email: "staff@example.invalid", ghl_user_id: null, is_active: true, provisioned_source: "legacy" }, "partner"],
    ];
    for (const [row, status] of cases) {
      queueSelect("hub_staff_members", [SUPER_ACTOR_DB]);
      queueSelect("hub_staff_members", [row]);
      expect(
        await updateStaffFeatureGrants(
          { actorStaffId: SUPER_ACTOR_DB.id, targetStaffId: String(row.id), features: ["docs"] },
          { db: fake.db as never, schemaState: async () => "ready" },
        ),
      ).toEqual({ ok: false, status });
    }
    expect(writeOps()).toHaveLength(0);
    expect(fake.state.transactions).toBe(0);
  });

  it("R7: setStaffActive refuses partner and reserved-embed targets, and refuses re-activating an unlinked non-ccpatio row, with 0 writes", async () => {
    const cases: Array<[Record<string, unknown>, boolean, string]> = [
      [{ id: "p-1", email: OUTSIDE_PARTNER, ghl_user_id: "g-p", feature_grants: null, is_active: false }, true, "partner"],
      [{ id: "p-1", email: OUTSIDE_PARTNER, ghl_user_id: "g-p", feature_grants: null, is_active: true }, false, "partner"],
      [{ id: "e-1", email: synthetic("ghl-embed"), ghl_user_id: null, feature_grants: null, is_active: true }, false, "reserved"],
    ];
    for (const [row, active, status] of cases) {
      queueSelect("hub_staff_members", [SUPER_ACTOR_DB]);
      queueSelect("hub_staff_members", [row]);
      expect(
        await setStaffActive(
          { actorStaffId: SUPER_ACTOR_DB.id, targetStaffId: String(row.id), active },
          { db: fake.db as never, schemaState: async () => "ready" },
        ),
      ).toEqual({ ok: false, status });
    }
    expect(writeOps()).toHaveLength(0);
    expect(fake.state.transactions).toBe(0);
  });

  it("R8: QC manifest covers single badge, non-SuperAdmin Apps, 6 unticked boxes, masked emails and /m/apps/team partner probe", () => {
    const manifest = JSON.parse(read("scripts/qa/phase-2c-qc-manifest.json")) as {
      screens: Array<Record<string, unknown> & { id: string }>;
      partnerDeniedPaths: string[];
      bugsCaughtAndRepaired: unknown[];
    };
    const byId = new Map(manifest.screens.map((s) => [s.id, s]));
    expect([...byId.keys()]).toEqual(["home", "apps-superadmin", "apps-non-superadmin", "team-paused"]);
    expect(byId.get("home")?.expectTextCount).toEqual({ "Workspace: CC Patio": 1 });
    expect(byId.get("apps-superadmin")).toMatchObject({ scrollToBottom: true, clearsTabBarPx: 16 });
    expect(byId.get("apps-non-superadmin")).toMatchObject({ asNonSuperAdmin: true, expectNoText: ["People & Tools"] });
    expect(byId.get("team-paused")?.expectSelectorCount).toEqual(
      expect.arrayContaining([
        { selector: 'section.m-card input[name="features"]', exact: 6 },
        { selector: "[data-m-masked-email]", min: 1 },
      ]),
    );
    expect(manifest.partnerDeniedPaths).toEqual(["/m", "/m/products", "/m/apps", "/m/apps/team", "/api/m/products"]);
    expect(manifest.bugsCaughtAndRepaired.length).toBeGreaterThanOrEqual(7);
    expect(JSON.stringify(manifest)).not.toMatch(EMAIL_LEAK_RE);
  });
});

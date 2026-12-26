/**
 * Live (Production) catalog pushes are limited to Rob, Mia and Yardi.
 *
 * Covers the single rule in `live-push-trust.ts`, the optional `LIVE_CATALOG_PUSH_ALLOWLIST`
 * override, and every Production write entry point: the woo-sync, woo-provision, lead-times and
 * W3D swatch routes, the master-catalog push actions, the lead-time action, the quarantine
 * approval with website sync, and the `pushParentToWoo` backstop. Every denied persona can still
 * push to a verified Staging host.
 *
 * No network and no database: identity, Woo credentials and the DB client are mocked, and every
 * `fetch` is recorded and refused. Emails come from the roster constants or `.invalid` fixtures.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  actor: null as null | Record<string, unknown>,
  session: null as null | { email: string; name: string; ghl_role: string | null },
  staff: null as null | { email: string; name: string; ghl_role: null },
  supabaseRole: null as string | null,
  dbCalls: 0,
  dbOps: [] as string[],
  fetchCalls: [] as string[],
  stagingPushCalls: [] as Array<Record<string, unknown>>,
  syncApprovedCalls: [] as unknown[],
  provisionCalls: [] as Array<Record<string, unknown>>,
  w3dPushCalls: [] as Array<Record<string, unknown>>,
  realActions: false,
  /** The Hub's saved Woo connection (null: none saved, env WOOCOMMERCE_URL is used). */
  savedWoo: null as null | { baseUrl: string; consumerKey: string; consumerSecret: string },
}));

// Mirrors the real upgrade contract: `base` unless a verified Staff Sign-In identity passes.
vi.mock("@/server/staff/staff-auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/staff/staff-auth")>()),
  upgradeToVerifiedCatalogApprover: vi.fn(
    async (
      base: { email: string; name: string; ghl_role?: string | null } | null,
      predicate: (s: { email: string; name: string; ghl_role?: string | null }) => boolean,
    ) => {
      if (base && predicate(base)) return base;
      if (!h.staff) return base;
      return predicate(h.staff) ? h.staff : base;
    },
  ),
}));

vi.mock("next/cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/cache")>()),
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));

vi.mock("@/lib/pim-audit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/pim-audit")>()),
  getPimSession: vi.fn(async () => h.session),
}));

vi.mock("@/server/ecommerce/portal-route-auth", () => ({
  authorizeEcommerceOperatorRequest: vi.fn(async () => h.actor ?? { ok: false }),
}));

vi.mock("@/server/woocommerce/woo-credentials-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/woocommerce/woo-credentials-store")>()),
  hydrateWooConnectionFromDb: vi.fn(async () => undefined),
  getCachedWooCredentialsOverride: vi.fn(() => h.savedWoo),
}));

vi.mock("@/server/db/client", () => {
  // Every query resolves to no rows; every call is counted so a denial can prove zero DB work
  // (no failed-sync writeback, no channel_sync row, no dead-letter row).
  const chain = (): unknown =>
    new Proxy(function chainLink() {}, {
      get(_target, prop) {
        if (prop === "then") return (resolve: (rows: unknown[]) => void) => resolve([]);
        return () => chain();
      },
      apply: () => chain(),
    });
  const db = new Proxy(
    {},
    {
      get(_target, prop) {
        h.dbOps.push(String(prop));
        return () => chain();
      },
    },
  );
  return {
    getDb: () => {
      h.dbCalls += 1;
      return db;
    },
    closeDb: async () => undefined,
  };
});

vi.mock("@/utils/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: h.supabaseRole ? { id: "qa-user" } : null } }) },
    from: () => ({
      select: () => ({ eq: () => ({ single: async () => ({ data: { role: h.supabaseRole } }) }) }),
    }),
  }),
}));

vi.mock("@/server/ecommerce/woo-store-provisioner", () => ({
  runWooStoreProvision: vi.fn(async (input: Record<string, unknown>) => {
    h.provisionCalls.push(input);
    return { ok: true, mode: input.mode, steps: [] };
  }),
}));

vi.mock("@/server/shipping/w3d-swatch-hub-push", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/shipping/w3d-swatch-hub-push")>()),
  pushW3dSwatchesToWordPress: vi.fn(async (input: Record<string, unknown>) => {
    h.w3dPushCalls.push(input);
    return {
      mode: "execute",
      endpoint: "qa",
      posted: false,
      rowCount: 0,
      tombstoneCount: 0,
      purgeProductIds: [],
      request: { rawBody: "{}" },
      httpStatus: null,
      response: null,
      error: null,
    };
  }),
}));

vi.mock("@/server/shipping/w3d-swatch-sync", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/shipping/w3d-swatch-sync")>()),
  resolveW3dSwatchSyncSecret: vi.fn(async () => "qa-shared-secret"),
}));

// Routes see recording stubs; action tests switch `realActions` on to run the real code.
vi.mock("@/app/embed/admin/master-catalog/actions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/app/embed/admin/master-catalog/actions")>();
  return {
    ...actual,
    runPortalStagingPush: vi.fn(async (input: Parameters<typeof actual.runPortalStagingPush>[0]) => {
      h.stagingPushCalls.push(input as Record<string, unknown>);
      if (h.realActions) return actual.runPortalStagingPush(input);
      return { ok: true, simulated: false, failures: [] };
    }),
    syncApprovedToWoo: vi.fn(async (skus: string[], embedToken?: string | null) => {
      h.syncApprovedCalls.push(skus);
      if (h.realActions) return actual.syncApprovedToWoo(skus, embedToken);
      return { ok: true, results: [] };
    }),
  };
});

import { GHL_EMBED_PRINCIPAL_EMAIL } from "@/lib/pim-audit";
import { PARTNER_LIVE_PUSH_DENIED_MESSAGE } from "@/lib/partner-live-push-message";
import {
  canAccessEcommercePortal,
  canApproveCatalogProducts,
  canEditCatalogMerchandising,
  ECOMMERCE_CATALOG_APPROVER_EMAILS,
  ECOMMERCE_PORTAL_OPERATOR_EMAILS,
  ECOMMERCE_PORTAL_SUPERADMIN_EMAILS,
  ECOMMERCE_TRUSTED_LIVE_PUSH_EMAILS,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import { canEditCatalogPrices } from "@/server/ecommerce/admin-price-guard";
import { isPartnerSession } from "@/server/ecommerce/partner-portal-access";
import {
  defaultLiveCatalogPushAllowlist,
  isLiveCatalogPushAllowed,
  LIVE_CATALOG_PUSH_ALLOWLIST_ENV,
  LIVE_PUSH_ALLOWLIST_DENIED_MESSAGE,
  LIVE_PUSH_CUSTOM_LIST_DENIED_MESSAGE,
  LIVE_PUSH_STAFF_SIGN_IN_MESSAGE,
  liveCatalogApprovalSyncDeniedMessage,
  liveCatalogPushBlockReason,
  liveCatalogPushDeniedMessage,
  parseLiveCatalogPushAllowlist,
  resolveLiveCatalogPushAccess,
  resolveLiveCatalogPushAllowlist,
} from "@/server/ecommerce/live-push-trust";
import { PartnerProductionWriteError, pushParentToWoo } from "@/server/woocommerce/woo-catalog-sync";
import { POST as wooSyncPost } from "@/app/api/ecommerce/woo-sync/route";
import { POST as wooProvisionPost } from "@/app/api/ecommerce/woo-provision/route";
import { POST as leadTimesPost } from "@/app/api/ecommerce/lead-times/route";
import { POST as w3dSyncPost } from "@/app/api/admin/w3d-swatches/sync/route";
import {
  pushSkuToWoo,
  runPortalStagingPush,
  syncApprovedToWoo,
} from "@/app/embed/admin/master-catalog/actions";
import { syncLeadTimesToWooAction } from "@/app/embed/admin/master-catalog/lead-time-actions";
import { approveIntake, type EnrichmentInput } from "@/app/admin/quarantine/actions";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

// ── Personas: roster constants only (labels in test titles, never addresses) ───────────────
const DEFAULT_LIST = defaultLiveCatalogPushAllowlist();
const MIA = ECOMMERCE_PORTAL_SUPERADMIN_EMAILS.find((e) => e.startsWith("mia@"))!;
const YARDI = ECOMMERCE_PORTAL_SUPERADMIN_EMAILS.filter((e) => e.startsWith("yardi"));
const ROB = ECOMMERCE_PORTAL_SUPERADMIN_EMAILS.find((e) => e !== MIA && !e.startsWith("yardi"))!;
const YARDI_PLUS = ECOMMERCE_TRUSTED_LIVE_PUSH_EMAILS.find((e) => e.startsWith("yardi+"))!;
const JOHN = ECOMMERCE_TRUSTED_LIVE_PUSH_EMAILS.filter((e) => e.startsWith("john"));
const KIAN = ECOMMERCE_PORTAL_OPERATOR_EMAILS.find((e) => e.startsWith("kian"))!;
const ALEJANDRA = ECOMMERCE_PORTAL_OPERATOR_EMAILS.find((e) => e.startsWith("alej"))!;
const PAULA = ECOMMERCE_PORTAL_OPERATOR_EMAILS.find((e) => e.startsWith("paul"))!;
const SUPERADMIN_ROLE_STAFF = "qa-superadmin@ccpatio.invalid";
const PARTNER_FIXTURE = "qa-partner@primeview.invalid";
const OVERRIDE_OPERATOR = "qa-override@ccpatio.invalid";

type Session = { email: string; name: string; ghl_role: string | null };
const hub = (email: string, ghl_role: string | null = null): Session => ({ email, name: "QA", ghl_role });
const EMBED: Session = hub(GHL_EMBED_PRINCIPAL_EMAIL, "ghl_embed");

const ALLOWED: Array<[string, Session]> = [
  ["Rob (Hub login)", hub(ROB)],
  ["Mia (Hub login)", hub(MIA)],
  ...YARDI.map((e, i): [string, Session] => [`Yardi mailbox #${i + 1} (Hub login)`, hub(e)]),
  ["Yardi plus alias (Hub login)", hub(YARDI_PLUS)],
];

const DENIED: Array<[string, Session, { partner?: boolean; message: string }]> = [
  ["Kian", hub(KIAN), { message: LIVE_PUSH_ALLOWLIST_DENIED_MESSAGE }],
  ["Alejandra", hub(ALEJANDRA), { message: LIVE_PUSH_ALLOWLIST_DENIED_MESSAGE }],
  ["Paula", hub(PAULA), { message: LIVE_PUSH_ALLOWLIST_DENIED_MESSAGE }],
  ...JOHN.map((e, i): [string, Session, { message: string }] => [
    `John alias #${i + 1}`,
    hub(e),
    { message: LIVE_PUSH_ALLOWLIST_DENIED_MESSAGE },
  ]),
  ["a SuperAdmin-role staff member off the list", hub(SUPERADMIN_ROLE_STAFF, "SuperAdmin"), { message: LIVE_PUSH_ALLOWLIST_DENIED_MESSAGE }],
  ["the anonymous GHL embed", EMBED, { message: LIVE_PUSH_STAFF_SIGN_IN_MESSAGE }],
  [
    "a partner handoff link",
    hub(PARTNER_FIXTURE, "partner_ecommerce"),
    { partner: true, message: PARTNER_LIVE_PUSH_DENIED_MESSAGE },
  ],
  [
    "a partner handoff link carrying Yardi's address",
    hub(YARDI[0]!, "partner_ecommerce"),
    { partner: true, message: PARTNER_LIVE_PUSH_DENIED_MESSAGE },
  ],
];

// ── Environment ─────────────────────────────────────────────────────────────────────────
const PROD_WOO = "https://www.ccpatio.com";
const STAGING_WOO = "https://ccpatiodev2.primeview.com";
const ENV_KEYS = [
  "CATALOG_PUBLISH_MODE",
  "WOO_CATALOG_PUBLISH_MODE",
  "QA_EGRESS_BLOCK",
  "WOOCOMMERCE_URL",
  "WOOCOMMERCE_CONSUMER_KEY",
  "WOOCOMMERCE_CONSUMER_SECRET",
  "W3D_SWATCH_SYNC_MODE",
  LIVE_CATALOG_PUSH_ALLOWLIST_ENV,
] as const;
const savedEnv: Record<string, string | undefined> = {};

function useWooHost(url: string) {
  process.env.WOOCOMMERCE_URL = url;
  process.env.WOOCOMMERCE_CONSUMER_KEY = "ck_qa_placeholder";
  process.env.WOOCOMMERCE_CONSUMER_SECRET = "cs_qa_placeholder";
}
function goLive() {
  process.env.CATALOG_PUBLISH_MODE = "live";
  process.env.WOO_CATALOG_PUBLISH_MODE = "live";
  delete process.env.QA_EGRESS_BLOCK;
}
function practice() {
  process.env.CATALOG_PUBLISH_MODE = "log";
  process.env.WOO_CATALOG_PUBLISH_MODE = "log";
}
function signIn(session: Session, opts: { partner?: boolean; embedSession?: boolean; actorEmail?: string } = {}) {
  h.session = session;
  h.actor = {
    ok: true,
    email: opts.actorEmail ?? session.email,
    name: session.name,
    isPartner: opts.partner === true,
    role: session.ghl_role,
    embedSession: opts.embedSession === true,
    embedToken: "qa-embed-token",
  };
}
function jsonPost(url: string, body: unknown): Request {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
const SYNC_URL = "https://hub.ccpatio.invalid/api/ecommerce/woo-sync";
const PROVISION_URL = "https://hub.ccpatio.invalid/api/ecommerce/woo-provision";
const LEAD_TIMES_URL = "https://hub.ccpatio.invalid/api/ecommerce/lead-times";
const W3D_URL = "https://hub.ccpatio.invalid/api/admin/w3d-swatches/sync";
const LIVE_SKU_BODY = { confirmLiveCatalogPush: true, sku: "FIN-QA-SKU" };

/** True when the call did no Woo I/O and touched no table (so no failed-sync / channel_sync / DLQ row). */
function expectNoSideEffects() {
  expect(h.fetchCalls).toEqual([]);
  expect(h.dbCalls).toBe(0);
  expect(h.dbOps).toEqual([]);
}

beforeEach(() => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
  delete process.env[LIVE_CATALOG_PUSH_ALLOWLIST_ENV];
  delete process.env.W3D_SWATCH_SYNC_MODE;
  practice();
  useWooHost(PROD_WOO);
  h.actor = null;
  h.session = null;
  h.staff = null;
  h.supabaseRole = null;
  h.dbCalls = 0;
  h.dbOps = [];
  h.fetchCalls = [];
  h.stagingPushCalls = [];
  h.syncApprovedCalls = [];
  h.provisionCalls = [];
  h.w3dPushCalls = [];
  h.realActions = false;
  h.savedWoo = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      h.fetchCalls.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      throw new Error("network disabled in this suite");
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

// ── 1. The rule ─────────────────────────────────────────────────────────────────────────
describe("the live-push rule", () => {
  it("default list is exactly Rob, Mia and Yardi (four mailboxes plus the existing plus alias)", () => {
    expect(DEFAULT_LIST).toHaveLength(5);
    expect([...DEFAULT_LIST].sort()).toEqual([ROB, MIA, ...YARDI, YARDI_PLUS].sort());
    for (const email of [...JOHN, KIAN, ALEJANDRA, PAULA]) {
      expect(DEFAULT_LIST.includes(email), "non-listed roster entry").toBe(false);
    }
  });

  it.each(ALLOWED)("%s may push to Production", (_label, session) => {
    expect(isLiveCatalogPushAllowed(session)).toBe(true);
  });

  it.each(DENIED)("%s may not push to Production", (_label, session, expected) => {
    expect(isLiveCatalogPushAllowed(session)).toBe(false);
    expect(liveCatalogPushDeniedMessage(session, { partner: expected.partner })).toBe(expected.message);
  });

  it("emails are matched case- and whitespace-insensitively; a partner claim never passes", () => {
    expect(isLiveCatalogPushAllowed({ email: `  ${MIA.toUpperCase()} ` })).toBe(true);
    for (const email of DEFAULT_LIST) {
      expect(isLiveCatalogPushAllowed({ email, ghl_role: "partner_ecommerce" }), "partner claim").toBe(false);
    }
    expect(isLiveCatalogPushAllowed(null)).toBe(false);
    expect(isLiveCatalogPushAllowed({ email: "" })).toBe(false);
  });

  it("inside the GHL embed only a verified Staff Sign-In for the list opens Production", async () => {
    expect(await resolveLiveCatalogPushAccess(EMBED)).toEqual({ allowed: false, via: null });
    h.staff = { email: KIAN, name: "QA", ghl_role: null };
    // Still denied; the flag only words the refusal for a named person off the list.
    expect(await resolveLiveCatalogPushAccess(EMBED)).toEqual({ allowed: false, via: null, namedStaffSignIn: true });
    expect(liveCatalogPushDeniedMessage(EMBED, { access: await resolveLiveCatalogPushAccess(EMBED) })).toBe(
      LIVE_PUSH_ALLOWLIST_DENIED_MESSAGE,
    );
    for (const email of [ROB, MIA, YARDI[0]!]) {
      h.staff = { email, name: "QA", ghl_role: null };
      expect(await resolveLiveCatalogPushAccess(EMBED)).toEqual({ allowed: true, via: "staff_sign_in" });
    }
    expect(await resolveLiveCatalogPushAccess(hub(ROB))).toEqual({ allowed: true, via: "session" });
  });

  it("a Staff Sign-In lookup error fails closed", async () => {
    const staffAuth = await import("@/server/staff/staff-auth");
    vi.mocked(staffAuth.upgradeToVerifiedCatalogApprover).mockRejectedValueOnce(new Error("roster offline"));
    expect(await resolveLiveCatalogPushAccess(EMBED)).toEqual({ allowed: false, via: null });
  });

  it("Hub editing, approval, price and portal rules keep their current answers", () => {
    for (const email of [KIAN, ...JOHN.filter((e) => e.endsWith("@primeview.com"))]) {
      if (!(ECOMMERCE_CATALOG_APPROVER_EMAILS as readonly string[]).includes(email)) continue;
      expect(canApproveCatalogProducts({ email, role: null }), "approver").toBe(true);
    }
    for (const email of [KIAN, ALEJANDRA, PAULA, ...JOHN]) {
      expect(canEditCatalogMerchandising({ email, role: null }), "merchandising").toBe(true);
    }
    for (const email of [KIAN, ALEJANDRA, PAULA]) {
      expect(canAccessEcommercePortal({ email, role: null }), "portal").toBe(true);
    }
    // Prices stay admin-only and are not part of the live-push rule.
    expect(canEditCatalogPrices({ email: ROB, role: null })).toBe(true);
    expect(canEditCatalogPrices({ email: KIAN, role: null })).toBe(false);
    expect(read("src/server/ecommerce/live-push-trust.ts")).not.toMatch(/import[^;]*(canEditCatalogPrices|admin-price-guard)/);
  });
});

// ── 2. The override ─────────────────────────────────────────────────────────────────────
describe(`${LIVE_CATALOG_PUSH_ALLOWLIST_ENV} override`, () => {
  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["whitespace only", "   \t "],
    ["commas only", ",,,"],
    ["commas and spaces", " , , "],
    ["no at-sign", "rob, mia, yardi"],
    ["a bare at-sign", "@"],
    ["a wildcard", "*"],
    ["an address with spaces inside", "qa override@ccpatio.invalid"],
  ])("%s falls back to the default list and never widens access", (_label, raw) => {
    expect(parseLiveCatalogPushAllowlist(raw)).toBeNull();
    const env = { [LIVE_CATALOG_PUSH_ALLOWLIST_ENV]: raw };
    expect([...resolveLiveCatalogPushAllowlist(env)].sort()).toEqual([...DEFAULT_LIST].sort());
    expect(isLiveCatalogPushAllowed(hub(ROB), env)).toBe(true);
    expect(isLiveCatalogPushAllowed(hub(KIAN), env)).toBe(false);
    expect(isLiveCatalogPushAllowed(hub("anyone@ccpatio.invalid"), env)).toBe(false);
    expect(liveCatalogPushDeniedMessage(hub(KIAN), {}, env)).toBe(LIVE_PUSH_ALLOWLIST_DENIED_MESSAGE);
  });

  it("a well-formed value replaces the default; entries are trimmed, lowercased and blanks dropped", () => {
    const env = { [LIVE_CATALOG_PUSH_ALLOWLIST_ENV]: ` ${OVERRIDE_OPERATOR.toUpperCase()} , , not-an-address ,` };
    expect(parseLiveCatalogPushAllowlist(env[LIVE_CATALOG_PUSH_ALLOWLIST_ENV])).toEqual([OVERRIDE_OPERATOR]);
    expect(isLiveCatalogPushAllowed(hub(OVERRIDE_OPERATOR), env)).toBe(true);
    expect(isLiveCatalogPushAllowed(hub(ROB), env)).toBe(false);
    expect(liveCatalogPushDeniedMessage(hub(ROB), {}, env)).toBe(LIVE_PUSH_CUSTOM_LIST_DENIED_MESSAGE);
    expect(liveCatalogApprovalSyncDeniedMessage(env)).toContain("the approved live-push list");
    expect(liveCatalogApprovalSyncDeniedMessage({})).toContain("Rob, Mia and Yardi");
  });

  it("listing the anonymous embed principal or a partner claim still never opens Production", () => {
    const env = { [LIVE_CATALOG_PUSH_ALLOWLIST_ENV]: `${GHL_EMBED_PRINCIPAL_EMAIL},${PARTNER_FIXTURE}` };
    expect(isLiveCatalogPushAllowed(EMBED, env)).toBe(false);
    expect(isLiveCatalogPushAllowed(hub(PARTNER_FIXTURE, "partner_ecommerce"), env)).toBe(false);
    expect(isLiveCatalogPushAllowed(hub(PARTNER_FIXTURE), env)).toBe(true);
  });

  it("the override value is never logged", () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    const env = { [LIVE_CATALOG_PUSH_ALLOWLIST_ENV]: OVERRIDE_OPERATOR };
    resolveLiveCatalogPushAllowlist(env);
    isLiveCatalogPushAllowed(hub(KIAN), env);
    liveCatalogPushDeniedMessage(hub(KIAN), {}, env);
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
      spy.mockRestore();
    }
    expect(read("src/server/ecommerce/live-push-trust.ts")).not.toMatch(/console\./);
  });

  it("the woo-sync route honours the override from the environment", async () => {
    process.env[LIVE_CATALOG_PUSH_ALLOWLIST_ENV] = KIAN;
    goLive();
    signIn(hub(KIAN));
    expect((await wooSyncPost(jsonPost(SYNC_URL, LIVE_SKU_BODY))).status).toBe(200);
    signIn(hub(ROB));
    const denied = await wooSyncPost(jsonPost(SYNC_URL, LIVE_SKU_BODY));
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ message: LIVE_PUSH_CUSTOM_LIST_DENIED_MESSAGE });
    expect(h.stagingPushCalls).toHaveLength(1);
  });
});

// ── 3. Routes ───────────────────────────────────────────────────────────────────────────
describe("POST /api/ecommerce/woo-sync", () => {
  it.each(ALLOWED)("%s: 423 in Practice, then pushes to Production", async (_label, session) => {
    signIn(session);
    expect((await wooSyncPost(jsonPost(SYNC_URL, LIVE_SKU_BODY))).status).toBe(423);
    expect(h.stagingPushCalls).toHaveLength(0);
    goLive();
    expect((await wooSyncPost(jsonPost(SYNC_URL, LIVE_SKU_BODY))).status).toBe(200);
    expect((await wooSyncPost(jsonPost(SYNC_URL, { skus: ["FIN-QA-SKU"] }))).status).toBe(200);
    expect(h.stagingPushCalls).toHaveLength(1);
    expect(h.syncApprovedCalls).toHaveLength(1);
  });

  it.each(DENIED)("%s: 423 in Practice, 403 on Production with zero side effects, Staging still pushes", async (_label, session, expected) => {
    signIn(session, { partner: expected.partner, embedSession: session === EMBED });
    expect((await wooSyncPost(jsonPost(SYNC_URL, LIVE_SKU_BODY))).status).toBe(423);
    goLive();
    for (const body of [LIVE_SKU_BODY, { skus: ["FIN-QA-SKU"] }]) {
      const res = await wooSyncPost(jsonPost(SYNC_URL, body));
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({
        ok: false,
        error: expected.partner || isPartnerSession(session) ? "partner_live_push_denied" : "live_push_not_allowed",
        message: expected.message,
      });
    }
    expect(h.stagingPushCalls).toHaveLength(0);
    expect(h.syncApprovedCalls).toHaveLength(0);
    expectNoSideEffects();
    useWooHost(STAGING_WOO);
    expect((await wooSyncPost(jsonPost(SYNC_URL, LIVE_SKU_BODY))).status).toBe(200);
    expect(h.stagingPushCalls).toHaveLength(1);
  });

  it("an unknown store host is refused for callers off the list (fail closed)", async () => {
    useWooHost("https://qa-unknown-store.invalid");
    goLive();
    signIn(hub(KIAN));
    expect((await wooSyncPost(jsonPost(SYNC_URL, LIVE_SKU_BODY))).status).toBe(403);
    expect(h.stagingPushCalls).toHaveLength(0);
  });

  it("GHL embed: Rob and Mia with a verified Staff Sign-In push live; ?key= alone or an ?email= hint does not", async () => {
    goLive();
    for (const email of [ROB, MIA]) {
      h.staff = null;
      // `?key=` only: the iframe session is the anonymous principal.
      signIn(EMBED, { embedSession: true });
      const keyOnly = await wooSyncPost(jsonPost(SYNC_URL, LIVE_SKU_BODY));
      expect(keyOnly.status).toBe(403);
      expect(await keyOnly.json()).toMatchObject({ message: LIVE_PUSH_STAFF_SIGN_IN_MESSAGE });
      // `?email=` hint: the route actor carries the hinted address, the signed session does not.
      signIn(EMBED, { embedSession: true, actorEmail: email });
      expect((await wooSyncPost(jsonPost(SYNC_URL, LIVE_SKU_BODY))).status).toBe(403);
      expect(h.stagingPushCalls).toHaveLength(0);
      // Verified Staff Sign-In names the person.
      h.staff = { email, name: "QA Staff Sign-In", ghl_role: null };
      expect((await wooSyncPost(jsonPost(SYNC_URL, LIVE_SKU_BODY))).status).toBe(200);
      expect(h.stagingPushCalls).toHaveLength(1);
      h.stagingPushCalls = [];
    }
  });

  it("GHL embed with a verified Staff Sign-In for Kian: 403 with the allowlist message, not the Staff Sign-In request", async () => {
    goLive();
    signIn(EMBED, { embedSession: true });
    h.staff = { email: KIAN, name: "QA Staff Sign-In", ghl_role: null };
    const res = await wooSyncPost(jsonPost(SYNC_URL, LIVE_SKU_BODY));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ ok: false, error: "live_push_not_allowed", message: LIVE_PUSH_ALLOWLIST_DENIED_MESSAGE });
    expect(h.stagingPushCalls).toHaveLength(0);
    expectNoSideEffects();
  });

  it("a partner handoff link carrying Rob's address stays Staging-only", async () => {
    goLive();
    signIn(hub(ROB, "partner_ecommerce"), { partner: true });
    const res = await wooSyncPost(jsonPost(SYNC_URL, LIVE_SKU_BODY));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "partner_live_push_denied", message: PARTNER_LIVE_PUSH_DENIED_MESSAGE });
  });
});

describe("POST /api/ecommerce/woo-provision (apply)", () => {
  const apply = { mode: "apply", confirmLiveStoreProvision: true };

  it.each(ALLOWED)("%s may apply to Production", async (_label, session) => {
    signIn(session);
    expect((await wooProvisionPost(jsonPost(PROVISION_URL, apply))).status).toBe(200);
    expect(h.provisionCalls).toHaveLength(1);
  });

  it.each(DENIED)("%s gets 403 on Production with zero side effects; audit and Staging still work", async (_label, session, expected) => {
    signIn(session, { partner: expected.partner, embedSession: session === EMBED });
    const res = await wooProvisionPost(jsonPost(PROVISION_URL, apply));
    expect(res.status).toBe(403);
    const body = (await res.json()) as { ok: boolean; error: string; message: string };
    expect(body.ok).toBe(false);
    expect(body.error).toBe(expected.partner || isPartnerSession(session) ? "partner_staging_only" : "live_push_not_allowed");
    expect(body.message).toBe(expected.message);
    expect(h.provisionCalls).toHaveLength(0);
    expectNoSideEffects();
    expect((await wooProvisionPost(jsonPost(PROVISION_URL, { mode: "audit" }))).status).toBe(200);
    useWooHost(STAGING_WOO);
    expect((await wooProvisionPost(jsonPost(PROVISION_URL, apply))).status).toBe(200);
    expect(h.provisionCalls.map((c) => c.mode)).toEqual(["audit", "apply"]);
  });
});

describe("POST /api/ecommerce/lead-times (sync)", () => {
  const sync = { action: "sync", skus: ["FIN-QA-SKU"] };

  it("Kian (an approver off the list): 423 in Practice, 403 on Production with zero side effects, Staging reaches the push", async () => {
    signIn(hub(KIAN));
    expect((await leadTimesPost(jsonPost(LEAD_TIMES_URL, sync))).status).toBe(423);
    goLive();
    const res = await leadTimesPost(jsonPost(LEAD_TIMES_URL, sync));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ ok: false, error: LIVE_PUSH_ALLOWLIST_DENIED_MESSAGE });
    expectNoSideEffects();
    useWooHost(STAGING_WOO);
    const staging = await leadTimesPost(jsonPost(LEAD_TIMES_URL, sync));
    expect(staging.status).toBe(200);
    expect(h.dbCalls).toBeGreaterThan(0);
  });

  it("John's PrimeView approver alias is refused on Production", async () => {
    const john = JOHN.find((e) => (ECOMMERCE_CATALOG_APPROVER_EMAILS as readonly string[]).includes(e))!;
    goLive();
    signIn(hub(john));
    const res = await leadTimesPost(jsonPost(LEAD_TIMES_URL, sync));
    expect(res.status).toBe(403);
    expectNoSideEffects();
  });

  it.each(ALLOWED.slice(0, 3))("%s gets past the live-push gate on Production", async (_label, session) => {
    goLive();
    signIn(session);
    const res = await leadTimesPost(jsonPost(LEAD_TIMES_URL, sync));
    expect(res.status).toBe(200);
    expect(h.dbCalls).toBeGreaterThan(0);
  });
});

describe("POST /api/admin/w3d-swatches/sync (execute)", () => {
  const execute = { mode: "execute", seed: true };

  beforeEach(() => {
    process.env.W3D_SWATCH_SYNC_MODE = "live";
  });

  it("a SuperAdmin-role staff member off the list: 403 on Production, executes against Staging", async () => {
    h.supabaseRole = "SuperAdmin";
    signIn(hub(SUPERADMIN_ROLE_STAFF, "SuperAdmin"));
    const res = await w3dSyncPost(jsonPost(W3D_URL, execute));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "live_push_not_allowed", message: LIVE_PUSH_ALLOWLIST_DENIED_MESSAGE });
    expect(h.w3dPushCalls).toHaveLength(0);
    expectNoSideEffects();
    // A local dry-run never reaches WordPress and stays open.
    expect((await w3dSyncPost(jsonPost(W3D_URL, { mode: "dry-run", seed: true }))).status).toBe(200);
    useWooHost(STAGING_WOO);
    expect((await w3dSyncPost(jsonPost(W3D_URL, execute))).status).toBe(200);
    expect(h.w3dPushCalls.map((c) => c.dryRun)).toEqual([true, false]);
  });

  it("Rob executes against Production", async () => {
    signIn(hub(ROB));
    expect((await w3dSyncPost(jsonPost(W3D_URL, execute))).status).toBe(200);
    expect(h.w3dPushCalls).toHaveLength(1);
  });

  it("the 409 mode gate still answers first", async () => {
    process.env.W3D_SWATCH_SYNC_MODE = "off";
    signIn(hub(SUPERADMIN_ROLE_STAFF, "SuperAdmin"));
    h.supabaseRole = "SuperAdmin";
    expect((await w3dSyncPost(jsonPost(W3D_URL, execute))).status).toBe(409);
  });
});

// ── 4. Actions ──────────────────────────────────────────────────────────────────────────
describe("master-catalog push actions", () => {
  beforeEach(() => {
    h.realActions = true;
  });

  it.each(DENIED)("pushSkuToWoo · %s: Practice first, then { ok: false } on Production with no writeback; Staging proceeds", async (_label, session, expected) => {
    h.session = session;
    expect(await pushSkuToWoo("FIN-QA-SKU", "qa-embed-token")).toMatchObject({ ok: false, practice: true });
    goLive();
    const denied = await pushSkuToWoo("FIN-QA-SKU", "qa-embed-token");
    expect(denied).toEqual({ ok: false, error: expected.message });
    expectNoSideEffects();
    useWooHost(STAGING_WOO);
    const staging = await pushSkuToWoo("FIN-QA-SKU", "qa-embed-token").catch((e: unknown) => ({ ok: false, error: String(e) }));
    expect(staging).not.toEqual(denied);
    expect(h.dbCalls).toBeGreaterThan(0);
  });

  it.each(ALLOWED)("pushSkuToWoo · %s gets past the gate on Production", async (_label, session) => {
    h.session = session;
    goLive();
    const r = await pushSkuToWoo("FIN-QA-SKU", "qa-embed-token").catch((e: unknown) => ({ ok: false, error: String(e) }));
    expect("error" in r ? r.error : null).not.toBe(LIVE_PUSH_ALLOWLIST_DENIED_MESSAGE);
    expect(h.dbCalls).toBeGreaterThan(0);
  });

  it("pushSkuToWoo · the anonymous embed with a verified Staff Sign-In for Mia gets past the gate", async () => {
    h.session = EMBED;
    h.staff = { email: MIA, name: "QA", ghl_role: null };
    goLive();
    await pushSkuToWoo("FIN-QA-SKU", "qa-embed-token").catch(() => undefined);
    expect(h.dbCalls).toBeGreaterThan(0);
  });

  it("pushSkuToWoo · the GHL embed with Kian's verified Staff Sign-In gets the allowlist message", async () => {
    h.session = EMBED;
    h.staff = { email: KIAN, name: "QA", ghl_role: null };
    goLive();
    expect(await pushSkuToWoo("FIN-QA-SKU", "qa-embed-token")).toEqual({ ok: false, error: LIVE_PUSH_ALLOWLIST_DENIED_MESSAGE });
    expectNoSideEffects();
  });

  it.each(DENIED)("syncApprovedToWoo · %s is refused once, before any Woo I/O", async (_label, session, expected) => {
    h.session = session;
    goLive();
    expect(await syncApprovedToWoo(["FIN-QA-1", "FIN-QA-2"], "qa-embed-token")).toEqual({
      ok: false,
      error: expected.message,
    });
    expectNoSideEffects();
  });

  it("syncApprovedToWoo · Yardi gets past the gate on Production", async () => {
    h.session = hub(YARDI[0]!);
    goLive();
    const r = await syncApprovedToWoo(["FIN-QA-1"], "qa-embed-token");
    expect(r.ok).toBe(true);
    expect(h.fetchCalls.length + h.dbCalls).toBeGreaterThan(0);
  });

  it.each(DENIED)("runPortalStagingPush (live) · %s is refused on Production with zero side effects", async (_label, session, expected) => {
    h.session = session;
    goLive();
    const r = await runPortalStagingPush({
      kind: "certified_catalog",
      mode: "sku",
      sku: "FIN-QA-SKU",
      confirmLiveCatalogPush: true,
      authorizedByApiRoute: true,
      partnerSession: expected.partner === true,
      embedToken: "qa-embed-token",
    });
    expect(r.ok).toBe(false);
    expect("error" in r ? r.error : "").toBe(expected.message);
    expectNoSideEffects();
  });

  it("runPortalStagingPush · Kian on Staging gets past the gate; Practice keeps his run simulated", async () => {
    h.session = hub(KIAN);
    const practiceRun = await runPortalStagingPush({
      kind: "certified_catalog",
      mode: "sku",
      sku: "FIN-QA-SKU",
      confirmLiveCatalogPush: true,
      authorizedByApiRoute: true,
      embedToken: "qa-embed-token",
    }).catch((e: unknown) => ({ ok: false as const, error: String(e) }));
    expect("error" in practiceRun ? practiceRun.error : null).not.toBe(LIVE_PUSH_ALLOWLIST_DENIED_MESSAGE);
    goLive();
    useWooHost(STAGING_WOO);
    const staging = await runPortalStagingPush({
      kind: "certified_catalog",
      mode: "sku",
      sku: "FIN-QA-SKU",
      confirmLiveCatalogPush: true,
      authorizedByApiRoute: true,
      embedToken: "qa-embed-token",
    }).catch((e: unknown) => ({ ok: false as const, error: String(e) }));
    expect("error" in staging ? staging.error : null).not.toBe(LIVE_PUSH_ALLOWLIST_DENIED_MESSAGE);
  });

  it("the W3D finish-save background push uses the same rule at all five save sites", () => {
    const src = read("src/app/embed/admin/master-catalog/actions.ts");
    // The only direct call left is inside the gated helper.
    expect(src.match(/await syncW3dSwatchesAfterFinishChange\(row\)/g)).toHaveLength(1);
    expect(src.match(/await syncW3dSwatchesAfterFinishChangeFor\(session, row\)/g)).toHaveLength(5);
    const helper = src.slice(src.indexOf("async function syncW3dSwatchesAfterFinishChangeFor("));
    expect(helper.slice(0, 900)).toContain("liveCatalogPushBlockReason(session, {");
  });
});

describe("lead-time and quarantine actions", () => {
  it("syncLeadTimesToWooAction · Kian is refused on Production with zero side effects; Practice answers first", async () => {
    h.session = hub(KIAN);
    expect(await syncLeadTimesToWooAction({ skus: ["FIN-QA-SKU"] }, "qa-embed-token")).toMatchObject({ status: 423 });
    goLive();
    expect(await syncLeadTimesToWooAction({ skus: ["FIN-QA-SKU"] }, "qa-embed-token")).toEqual({
      status: 403,
      ok: false,
      error: LIVE_PUSH_ALLOWLIST_DENIED_MESSAGE,
    });
    expectNoSideEffects();
  });

  it("syncLeadTimesToWooAction · Mia gets past the gate on Production", async () => {
    h.session = hub(MIA);
    goLive();
    const r = await syncLeadTimesToWooAction({ skus: ["FIN-QA-SKU"] }, "qa-embed-token");
    expect(r.status).toBe(200);
  });

  const enrichment = (syncToWoo: boolean): EnrichmentInput =>
    ({
      expectedVersion: 1,
      canonicalSku: "FIN-QA-SKU",
      msrp: "100",
      cost: "50",
      slug: "",
      seoTitle: "",
      seoDescription: "",
      syncToWoo,
      syncToClover: false,
    }) as unknown as EnrichmentInput;

  it("approveIntake with Sync to WooCommerce · Paula is refused before any DB work; without it the approval proceeds", async () => {
    h.session = hub(PAULA);
    const refused = await approveIntake("qa-export", enrichment(true));
    expect(refused).toEqual({ ok: false, error: liveCatalogApprovalSyncDeniedMessage(), code: "forbidden" });
    expect(refused.ok ? "" : refused.error).toContain("This product was not approved.");
    expectNoSideEffects();
    const hubOnly = await approveIntake("qa-export", enrichment(false)).catch(() => ({ ok: false, code: "thrown" }));
    expect("code" in hubOnly ? hubOnly.code : null).not.toBe("forbidden");
    expect(h.dbCalls).toBeGreaterThan(0);
  });

  const saved = (baseUrl: string) => ({ baseUrl, consumerKey: "ck_qa_saved", consumerSecret: "cs_qa_saved" });

  it.each([
    ["saved connection Staging, env (publish lane) Production", STAGING_WOO, PROD_WOO],
    ["saved connection Production, env (publish lane) Staging", PROD_WOO, STAGING_WOO],
    ["saved connection Staging, env (publish lane) unset", STAGING_WOO, ""],
  ])("approveIntake with Sync to WooCommerce · Paula is refused when %s", async (_label, savedHost, envHost) => {
    h.session = hub(PAULA);
    h.savedWoo = saved(savedHost);
    process.env.WOOCOMMERCE_URL = envHost;
    expect(await approveIntake("qa-export", enrichment(true))).toEqual({
      ok: false,
      error: liveCatalogApprovalSyncDeniedMessage(),
      code: "forbidden",
    });
    expectNoSideEffects();
  });

  it("approveIntake with Sync to WooCommerce · Paula passes the gate only when both hosts are verified Staging", async () => {
    h.session = hub(PAULA);
    h.savedWoo = saved(STAGING_WOO);
    useWooHost(STAGING_WOO);
    const r = await approveIntake("qa-export", enrichment(true)).catch(() => ({ ok: false, code: "thrown" }));
    expect("code" in r ? r.code : null).not.toBe("forbidden");
    expect(h.dbCalls).toBeGreaterThan(0);
  });

  it("approveIntake with Sync to WooCommerce · Rob is not refused; Paula is not refused on Staging", async () => {
    h.session = hub(ROB);
    const rob = await approveIntake("qa-export", enrichment(true)).catch(() => ({ ok: false, code: "thrown" }));
    expect("code" in rob ? rob.code : null).not.toBe("forbidden");
    h.session = hub(PAULA);
    useWooHost(STAGING_WOO);
    const staging = await approveIntake("qa-export", enrichment(true)).catch(() => ({ ok: false, code: "thrown" }));
    expect("code" in staging ? staging.code : null).not.toBe("forbidden");
  });
});

// ── 5. The write-path backstop ──────────────────────────────────────────────────────────
describe("pushParentToWoo backstop", () => {
  const parent = { sku: "FIN-QA-PARENT", name: "QA Parent", children: [] } as unknown as Parameters<
    typeof pushParentToWoo
  >[0];

  it("refuses a Staging-only actor on Production (and an unknown host) before any Woo I/O", async () => {
    goLive();
    await expect(pushParentToWoo(parent, { dryRun: false, actor: { partner: true } })).rejects.toBeInstanceOf(
      PartnerProductionWriteError,
    );
    useWooHost("https://qa-unknown-store.invalid");
    await expect(pushParentToWoo(parent, { dryRun: false, actor: { partner: true } })).rejects.toBeInstanceOf(
      PartnerProductionWriteError,
    );
    expectNoSideEffects();
  });

  it("lets the same actor through on Staging", async () => {
    goLive();
    useWooHost(STAGING_WOO);
    const outcome = await pushParentToWoo(parent, { dryRun: false, actor: { partner: true } }).catch((e: unknown) => e);
    expect(outcome).not.toBeInstanceOf(PartnerProductionWriteError);
  });

  it("the block reason helper returns null on Staging and the refusal on Production", async () => {
    expect(await liveCatalogPushBlockReason(hub(KIAN), { targetHost: STAGING_WOO })).toBeNull();
    expect(await liveCatalogPushBlockReason(hub(KIAN), { targetHost: PROD_WOO })).toBe(LIVE_PUSH_ALLOWLIST_DENIED_MESSAGE);
    expect(await liveCatalogPushBlockReason(hub(KIAN), { targetHost: null })).toBe(LIVE_PUSH_ALLOWLIST_DENIED_MESSAGE);
    expect(await liveCatalogPushBlockReason(hub(ROB), { targetHost: PROD_WOO })).toBeNull();
  });
});

// ── 6. The approved-product publish lane (runs last: it resets the module registry) ─────────
describe("publishToWooCommerce with the approver from the product.approved event", () => {
  async function runPublish(options?: { approver?: { email: string | null } }) {
    vi.resetModules();
    const upsertWoo = vi.fn().mockResolvedValue({ externalId: "woo-1" });
    const upsertChannelSync = vi.fn().mockResolvedValue(undefined);
    vi.doMock("@/lib/woocommerce-catalog", async (importOriginal) => ({
      ...(await importOriginal<typeof import("@/lib/woocommerce-catalog")>()),
      upsertWooCommerceProduct: upsertWoo,
    }));
    vi.doMock("@/mappers/woocommerce", () => ({
      mapFinishedGoodToWooCommerce: () => ({ skip: false, payload: { sku: "FIN-QA-MDM", name: "QA" } }),
    }));
    vi.doMock("@/server/mdm/channel-sync", () => ({
      channelSyncIsCurrent: () => false,
      getChannelSyncRow: async () => null,
      hashChannelPayload: () => "a".repeat(64),
      upsertChannelSync,
    }));
    const { publishToWooCommerce } = await import("@/server/mdm/publish-channels");
    const graph = { rootSku: "fin-qa-mdm", commerce: {} } as unknown as Parameters<typeof publishToWooCommerce>[0];
    const result = await publishToWooCommerce(graph, options);
    vi.doUnmock("@/lib/woocommerce-catalog");
    vi.doUnmock("@/mappers/woocommerce");
    vi.doUnmock("@/server/mdm/channel-sync");
    return { result, upsertWoo, upsertChannelSync };
  }

  it("an approver off the list with env on Production: skipped, zero Woo writes, zero channel_sync rows", async () => {
    goLive();
    const { result, upsertWoo, upsertChannelSync } = await runPublish({ approver: { email: KIAN } });
    expect(result).toEqual({ skipped: true, externalId: null });
    expect(upsertWoo).not.toHaveBeenCalled();
    expect(upsertChannelSync).not.toHaveBeenCalled();
  });

  it("a saved Staging connection does not open the lane while env is Production", async () => {
    goLive();
    h.savedWoo = { baseUrl: STAGING_WOO, consumerKey: "ck_qa_saved", consumerSecret: "cs_qa_saved" };
    const { upsertWoo } = await runPublish({ approver: { email: PAULA } });
    expect(upsertWoo).not.toHaveBeenCalled();
  });

  it("an event without an approver is treated as off the list", async () => {
    goLive();
    const { upsertWoo } = await runPublish({ approver: { email: null } });
    expect(upsertWoo).not.toHaveBeenCalled();
  });

  it("an approver off the list publishes when env is a verified Staging host", async () => {
    goLive();
    useWooHost(STAGING_WOO);
    const { upsertWoo, upsertChannelSync } = await runPublish({ approver: { email: KIAN } });
    expect(upsertWoo).toHaveBeenCalledTimes(1);
    expect(upsertChannelSync).toHaveBeenCalledWith(expect.objectContaining({ status: "success" }));
  });

  it.each([
    ["Rob", () => ROB],
    ["Mia", () => MIA],
    ["Yardi", () => YARDI[0]!],
  ])("%s publishes to Production", async (_label, email) => {
    goLive();
    const { upsertWoo } = await runPublish({ approver: { email: email() } });
    expect(upsertWoo).toHaveBeenCalledTimes(1);
  });

  it("Practice still answers first for everyone", async () => {
    const { upsertWoo, upsertChannelSync } = await runPublish({ approver: { email: ROB } });
    expect(upsertWoo).not.toHaveBeenCalled();
    expect(upsertChannelSync).not.toHaveBeenCalled();
  });

  it("the Inngest function forwards the approver recorded at approval", () => {
    expect(read("src/inngest/functions.ts")).toContain(
      'email: typeof event.data.approvedBy === "string" ? event.data.approvedBy : null,',
    );
    const quarantine = read("src/app/admin/quarantine/actions.ts");
    expect(quarantine).toContain("approvedBy: approverSession?.email ?? operator.email,");
    expect(quarantine).toContain("targetHosts: [resolveWooCatalogPublishBaseUrl(), await resolveActiveWooHost()],");
  });
});

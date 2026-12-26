/**
 * Phase 0 P0.2 — Approval Studio + Liz Vision staff auth, forged-body rejection,
 * and the queue's honest 500. Real HMAC embed tokens (PIM_SESSION_SECRET) are minted
 * so the GHL iframe paths run end-to-end through the auth helper.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { embedAuthCookieValue, mintEmbedSessionToken } from "@/lib/embed-auth";
import { STAND_IN_3D_ENTRIES } from "@/server/sentinel/standIns";

const SECRET = "p02-test-pim-session-secret-0123456789abcdef";

const h = vi.hoisted(() => ({
  staff: null as null | {
    staffId: string;
    email: string;
    displayName: string;
    role: string;
    iat: number;
    exp: number;
  },
  pim: null as null | { email: string; name: string; ghl_role?: string | null },
  rows: [] as Array<Record<string, unknown>>,
  selectError: null as Error | null,
  updates: [] as Array<{ set: Record<string, unknown> }>,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- plan P0.2.6 harness shape
  audits: [] as Array<Record<string, any>>,
  vision: vi.fn(),
}));

vi.mock("@/server/staff/staff-auth", () => ({
  resolveStaffSessionFromRequest: vi.fn(async () => h.staff),
}));

vi.mock("@/lib/pim-audit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pim-audit")>();
  return { ...actual, getPimSession: vi.fn(async () => h.pim) };
});

vi.mock("@/server/db/client", () => ({
  getDb: () => ({
    select: () => {
      const q: Record<string, unknown> = {};
      q.from = () => q;
      q.where = () => q;
      q.orderBy = () => q;
      q.limit = async () => {
        if (h.selectError) throw h.selectError;
        return h.rows;
      };
      return q;
    },
    update: () => ({
      set: (set: Record<string, unknown>) => ({
        where: async () => {
          h.updates.push({ set });
          return [];
        },
      }),
    }),
  }),
}));

vi.mock("@/server/ecommerce/portal-audit-log", () => ({
  writePortalAuditEntry: vi.fn(async (entry: Record<string, unknown>) => {
    h.audits.push(entry);
    return { id: "audit-1" };
  }),
}));

vi.mock("@/server/liz/vision3dQaGate", () => ({
  gateCReadyBadge: () => ({
    ready: false,
    badge: "Gate C Vision: Ready once the vision model key is added",
  }),
  runVision3dQaGate: (input: unknown) => h.vision(input),
}));

import { authorizeStudioStaffRequest } from "@/server/studio/studio-staff-auth";
import {
  deriveServerStageInputs,
  gateCStatusFromReport,
  isStandInFamilySku,
  readGateADims,
  stageApproveCandidate,
} from "@/server/cad/approvalStudio";
import { POST as stagePOST } from "@/app/api/studio/approval/stage/route";
import { GET as queueGET } from "@/app/api/studio/approval/queue/route";
import { GET as visionGET, POST as visionPOST } from "@/app/api/liz/vision-3d/route";

const BASE = "https://hub.ccpatio.com";
const SB = "https://nnvxmrwazvxuojgvzxrz.supabase.co";
const GOOD_GATE_A = {
  ok: true,
  errors: [],
  checks: { targetLwh: [72, 38, 33], measuredLwh: [72.4, 38, 33], minY: 0, dimToleranceIn: 1.5 },
};

function req(
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: unknown } = {},
): Request {
  return new Request(`${BASE}${path}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

function mint(identity?: { email?: string; name?: string; role?: "ghl_embed" | "partner_ecommerce" }) {
  return mintEmbedSessionToken(SECRET, Math.floor(Date.now() / 1000), identity);
}

async function syntheticCookieHeaders(): Promise<Record<string, string>> {
  return { cookie: `ccpatio-embed-auth=${await embedAuthCookieValue(SECRET)}` };
}

async function namedTokenHeaders(email = "mia@ccpatio.com", name = "Mia"): Promise<Record<string, string>> {
  return { "x-ccpatio-embed-token": await mint({ email, name }) };
}

async function partnerTokenHeaders(): Promise<Record<string, string>> {
  return {
    "x-ccpatio-embed-token": await mint({
      email: "johns@primeview.com",
      name: "John",
      role: "partner_ecommerce",
    }),
  };
}

function listingRow(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "lst-ocn",
    glb: `${SB}/storage/v1/object/public/cad-models/v2/FIN-OCN-SOF-72X38.glb`,
    status: "candidate_ready",
    gateA: GOOD_GATE_A,
    productUrl: "https://www.ccpatio.com/product/ocean-sofa/",
    ...over,
  };
}

beforeEach(() => {
  process.env.PIM_SESSION_SECRET = SECRET;
  delete process.env.GHL_EMBED_SECRET;
  process.env.NEXT_PUBLIC_SUPABASE_URL = SB;
  h.staff = null;
  h.pim = null;
  h.rows = [];
  h.selectError = null;
  h.updates = [];
  h.audits = [];
  h.vision.mockReset();
  h.vision.mockResolvedValue({ ok: true, status: "ready_no_key" });
});

describe("authorizeStudioStaffRequest", () => {
  it("401 with no credentials", async () => {
    const res = await authorizeStudioStaffRequest(req("/api/studio/approval/queue"), {
      requireNamedIdentity: false,
    });
    expect(res).toEqual({ ok: false, status: 401, error: "unauthenticated" });
  });

  it("401 for a token signed with the wrong secret", async () => {
    const forged = await mintEmbedSessionToken("not-the-secret-0000000000000000", undefined, {
      email: "mia@ccpatio.com",
    });
    const res = await authorizeStudioStaffRequest(
      req("/x", { headers: { "x-ccpatio-embed-token": forged } }),
      { requireNamedIdentity: false },
    );
    expect(res).toMatchObject({ ok: false, status: 401 });
  });

  it("GHL embed cookie (synthetic principal) may read but not write", async () => {
    const headers = await syntheticCookieHeaders();
    const read = await authorizeStudioStaffRequest(req("/x", { headers }), {
      requireNamedIdentity: false,
    });
    expect(read).toMatchObject({
      ok: true,
      actor: { email: "ghl-embed@ccpatio.com", named: false, source: "embed_cookie" },
    });
    const write = await authorizeStudioStaffRequest(req("/x", { headers }), {
      requireNamedIdentity: true,
    });
    expect(write).toEqual({ ok: false, status: 403, error: "named_identity_required" });
  });

  it("an unnamed embed token is the synthetic principal: write 403", async () => {
    const write = await authorizeStudioStaffRequest(
      req("/x", { headers: { "x-ccpatio-embed-token": await mint() } }),
      { requireNamedIdentity: true },
    );
    expect(write).toEqual({ ok: false, status: 403, error: "named_identity_required" });
  });

  it("named GHL embed token (header) may write", async () => {
    const res = await authorizeStudioStaffRequest(req("/x", { headers: await namedTokenHeaders() }), {
      requireNamedIdentity: true,
    });
    expect(res).toMatchObject({
      ok: true,
      actor: { email: "mia@ccpatio.com", named: true, source: "embed_token" },
    });
  });

  it("named GHL embed token via the mirrored cookie may write", async () => {
    const token = await mint({ email: "paula@ccpatio.com", name: "Paula" });
    const res = await authorizeStudioStaffRequest(
      req("/x", { headers: { cookie: `x-ccpatio-embed-token=${encodeURIComponent(token)}` } }),
      { requireNamedIdentity: true },
    );
    expect(res).toMatchObject({ ok: true, actor: { email: "paula@ccpatio.com", named: true } });
  });

  it("partner tokens are 403 even for reads", async () => {
    const res = await authorizeStudioStaffRequest(req("/x", { headers: await partnerTokenHeaders() }), {
      requireNamedIdentity: false,
    });
    expect(res).toEqual({ ok: false, status: 403, error: "partner_forbidden" });
  });

  it("Supabase SuperAdmin session may write", async () => {
    h.pim = { email: "rob@ccpatio.com", name: "Rob", ghl_role: "SuperAdmin" };
    const res = await authorizeStudioStaffRequest(req("/x"), { requireNamedIdentity: true });
    expect(res).toMatchObject({ ok: true, actor: { email: "rob@ccpatio.com", source: "pim_session" } });
  });

  it("a Supabase session for a non-staff email is 403", async () => {
    h.pim = { email: "stranger@gmail.com", name: "Stranger", ghl_role: null };
    const res = await authorizeStudioStaffRequest(req("/x"), { requireNamedIdentity: false });
    expect(res).toMatchObject({ ok: false, status: 403 });
  });

  it("a synthetic getPimSession() result never shadows a named token on the request", async () => {
    h.pim = { email: "ghl-embed@ccpatio.com", name: "GHL Embed", ghl_role: "ghl_embed" };
    const viaHeader = await authorizeStudioStaffRequest(req("/x", { headers: await namedTokenHeaders() }), {
      requireNamedIdentity: true,
    });
    expect(viaHeader).toMatchObject({
      ok: true,
      actor: { email: "mia@ccpatio.com", named: true, source: "embed_token" },
    });
    const token = await mint({ email: "mia@ccpatio.com", name: "Mia" });
    const viaQuery = await authorizeStudioStaffRequest(
      req(`/x?embedToken=${encodeURIComponent(token)}`),
      { requireNamedIdentity: true },
    );
    expect(viaQuery).toMatchObject({ ok: true, actor: { email: "mia@ccpatio.com", named: true } });
  });

  it("a synthetic getPimSession() result plus a partner token is 403", async () => {
    h.pim = { email: "ghl-embed@ccpatio.com", name: "GHL Embed", ghl_role: "ghl_embed" };
    const res = await authorizeStudioStaffRequest(req("/x", { headers: await partnerTokenHeaders() }), {
      requireNamedIdentity: false,
    });
    expect(res).toEqual({ ok: false, status: 403, error: "partner_forbidden" });
  });

  it("a synthetic getPimSession() result with no token stays synthetic (read ok, write 403)", async () => {
    h.pim = { email: "ghl-embed@ccpatio.com", name: "GHL Embed", ghl_role: "ghl_embed" };
    expect(await authorizeStudioStaffRequest(req("/x"), { requireNamedIdentity: false })).toMatchObject({
      ok: true,
      actor: { email: "ghl-embed@ccpatio.com", named: false, source: "pim_session" },
    });
    expect(await authorizeStudioStaffRequest(req("/x"), { requireNamedIdentity: true })).toEqual({
      ok: false,
      status: 403,
      error: "named_identity_required",
    });
  });

  it("Staff OTP session wins and is named", async () => {
    h.staff = {
      staffId: "st-1",
      email: "Kian@ccpatio.com",
      displayName: "Kian",
      role: "cad_studio",
      iat: 1,
      exp: 9_999_999_999,
    };
    const res = await authorizeStudioStaffRequest(req("/x"), { requireNamedIdentity: true });
    expect(res).toMatchObject({
      ok: true,
      actor: { email: "kian@ccpatio.com", label: "Kian", source: "staff_otp", named: true },
    });
  });
});

describe("deriveServerStageInputs", () => {
  it("passes only a complete ok:true Gate A report", () => {
    const good = deriveServerStageInputs({
      sku: "FIN-OCN-SOF-72X38",
      candidateGlbUrl: "https://x/a.glb",
      gateAReport: GOOD_GATE_A,
      productUrl: null,
    });
    expect(good).toMatchObject({
      hasCandidate: true,
      isStandIn: false,
      gateAOk: true,
      catalogLwh: [72, 38, 33],
      measuredLwh: [72.4, 38, 33],
      productUrl: "https://www.ccpatio.com/?sku=FIN-OCN-SOF-72X38",
    });
    for (const report of [null, {}, { ok: true }, { ok: true, checks: { targetLwh: [1, 2, 3] } }, { ...GOOD_GATE_A, ok: false }]) {
      expect(
        deriveServerStageInputs({ sku: "FIN-X", candidateGlbUrl: "g", gateAReport: report, productUrl: null }).gateAOk,
      ).toBe(false);
    }
  });

  it("accepts the Python qa-assert-glb.py snake_case report shape", () => {
    const pyReport = {
      ok: true,
      errors: [],
      checks: { target_lwh: [42, 28, 17], measured_lwh: [42.3, 28, 17.1], min_y: 0, dim_tolerance_in: 1.5 },
      contractVersion: "2.1.1",
    };
    expect(readGateADims(pyReport)).toEqual({ targetLwh: [42, 28, 17], measuredLwh: [42.3, 28, 17.1] });
    const inputs = deriveServerStageInputs({
      sku: "FIN-BRV-COF-TAB-28X42",
      candidateGlbUrl: "https://x/b.glb",
      gateAReport: pyReport,
      productUrl: "https://www.ccpatio.com/product/bravada-coffee-table/",
    });
    expect(inputs.gateAOk).toBe(true);
    expect(stageApproveCandidate(inputs)).toMatchObject({ ok: true, status: "approved_staged" });
  });

  it("batch-script merged keys (poster_bytes, target_lwh at top level) do not change the result", () => {
    const merged = { ...GOOD_GATE_A, poster_bytes: 80_000, poster_ok: true, target_lwh: [72, 38, 33], woo_writes: 0 };
    expect(
      deriveServerStageInputs({ sku: "FIN-OCN-SOF-72X38", candidateGlbUrl: "g", gateAReport: merged, productUrl: null })
        .gateAOk,
    ).toBe(true);
    // A failure report with no checks (no_cad_source) fails closed.
    expect(readGateADims({ ok: false, errors: ["no_cad_source"], sku: "FIN-X" })).toEqual({
      targetLwh: null,
      measuredLwh: null,
    });
  });

  it("gateCStatusFromReport maps stored Gate C reports", () => {
    expect(gateCStatusFromReport({})).toBe("ready_no_key");
    expect(gateCStatusFromReport(null)).toBe("ready_no_key");
    expect(gateCStatusFromReport({ ok: true, ready: false, deferred: true })).toBe("ready_no_key");
    expect(gateCStatusFromReport({ ok: false, ready: true, error: "x" })).toBe("not_run");
    expect(gateCStatusFromReport({ ok: true, ready: true, result: { verdict: "PASS_READY_FOR_REVIEW" } })).toBe("pass");
    expect(gateCStatusFromReport({ ok: true, ready: true, result: { verdict: "WARN_NEEDS_HUMAN_CHECK" } })).toBe("warn");
    expect(gateCStatusFromReport({ ok: true, ready: true, result: { verdict: "BLOCK_DEFECT_DETECTED" } })).toBe("block");
  });

  it("blocks stand-in families by SKU, regardless of what a client claims", () => {
    const familySku = STAND_IN_3D_ENTRIES[0]!.familySku;
    expect(isStandInFamilySku(familySku.toLowerCase())).toBe(true);
    const result = stageApproveCandidate(
      deriveServerStageInputs({ sku: familySku, candidateGlbUrl: "g", gateAReport: GOOD_GATE_A, productUrl: null }),
    );
    expect(result).toMatchObject({ ok: false, blocked: true, reason: "stand_in_mesh_blocked" });
  });
});

describe("POST /api/studio/approval/stage", () => {
  const approveBody = { sku: "fin-ocn-sof-72x38", action: "approve_staged" };

  it("401 unauthenticated, no DB write", async () => {
    h.rows = [listingRow()];
    const res = await stagePOST(req("/api/studio/approval/stage", { method: "POST", body: approveBody }));
    expect(res.status).toBe(401);
    expect(h.updates).toHaveLength(0);
  });

  it("403 for the synthetic GHL embed principal (named identity required)", async () => {
    h.rows = [listingRow()];
    const res = await stagePOST(
      req("/api/studio/approval/stage", { method: "POST", headers: await syntheticCookieHeaders(), body: approveBody }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ ok: false, error: "named_identity_required", wooWrites: 0 });
    expect(h.updates).toHaveLength(0);
  });

  it("403 for partners", async () => {
    h.rows = [listingRow()];
    const res = await stagePOST(
      req("/api/studio/approval/stage", { method: "POST", headers: await partnerTokenHeaders(), body: approveBody }),
    );
    expect(res.status).toBe(403);
    expect(h.updates).toHaveLength(0);
  });

  it("named GHL embed staff approve: actor comes from the session", async () => {
    h.rows = [listingRow()];
    const res = await stagePOST(
      req("/api/studio/approval/stage", {
        method: "POST",
        headers: await namedTokenHeaders(),
        body: { ...approveBody, actorEmail: "ceo@evil.example" },
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, status: "approved_staged", wooWrites: 0 });
    expect(h.updates).toEqual([{ set: { v2_candidate_status: "approved_staged" } }]);
    expect(h.audits[0]?.actor).toEqual({ email: "mia@ccpatio.com", label: "Mia" });
  });

  it("forged body gate inputs cannot override a failing Hub Gate A report", async () => {
    h.pim = { email: "rob@ccpatio.com", name: "Rob", ghl_role: "SuperAdmin" };
    h.rows = [
      listingRow({
        gateA: { ok: false, errors: ["bbox_L"], checks: { targetLwh: [72, 38, 33], measuredLwh: [100, 38, 33] } },
      }),
    ];
    const res = await stagePOST(
      req("/api/studio/approval/stage", {
        method: "POST",
        body: {
          ...approveBody,
          gateAOk: true,
          isStandIn: false,
          catalogLwh: [72, 38, 33],
          measuredLwh: [72, 38, 33],
          productUrl: "https://evil.example/",
          actorEmail: "ceo@evil.example",
        },
      }),
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ ok: false, blocked: true, wooWrites: 0 });
    expect(h.updates).toHaveLength(0);
    expect(h.audits).toHaveLength(0);
  });

  it("a gate-less row cannot be approved (empty report fails closed)", async () => {
    h.pim = { email: "rob@ccpatio.com", name: "Rob", ghl_role: "SuperAdmin" };
    h.rows = [listingRow({ gateA: null })];
    const res = await stagePOST(
      req("/api/studio/approval/stage", { method: "POST", body: { ...approveBody, gateAOk: true } }),
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: "gate_a_failed" });
    expect(h.updates).toHaveLength(0);
  });

  it("409 candidate_not_ready for a flagged row", async () => {
    h.pim = { email: "rob@ccpatio.com", name: "Rob", ghl_role: "SuperAdmin" };
    h.rows = [listingRow({ status: "flagged_cad_fix" })];
    const res = await stagePOST(req("/api/studio/approval/stage", { method: "POST", body: approveBody }));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ reason: "candidate_not_ready" });
  });

  it("flag: forged actorEmail ignored, note capped at 500 chars", async () => {
    h.pim = { email: "paula@ccpatio.com", name: "Paula", ghl_role: null };
    h.rows = [listingRow()];
    const res = await stagePOST(
      req("/api/studio/approval/stage", {
        method: "POST",
        body: { sku: "FIN-OCN-SOF-72X38", action: "flag_cad_fix", note: "x".repeat(900), actorEmail: "rob@ccpatio.com" },
      }),
    );
    expect(res.status).toBe(200);
    expect(h.updates).toEqual([{ set: { v2_candidate_status: "flagged_cad_fix" } }]);
    expect(h.audits[0]?.actor.email).toBe("paula@ccpatio.com");
    expect((h.audits[0]?.afterState.note as string).length).toBe(500);
  });

  it("400 for an unknown action", async () => {
    h.pim = { email: "rob@ccpatio.com", name: "Rob", ghl_role: "SuperAdmin" };
    const res = await stagePOST(
      req("/api/studio/approval/stage", { method: "POST", body: { sku: "FIN-X", action: "approve_live" } }),
    );
    expect(res.status).toBe(400);
    expect(h.updates).toHaveLength(0);
  });
});

describe("GET /api/studio/approval/queue", () => {
  it("401 unauthenticated", async () => {
    const res = await queueGET(req("/api/studio/approval/queue"));
    expect(res.status).toBe(401);
  });

  it("GHL embed principal can read: stand-in seeds, zero canary rows, unknown gate stays null", async () => {
    h.rows = [
      {
        sku: "fin-new-tab",
        productName: "New Table",
        status: "candidate_ready",
        glb: "https://x/new.glb",
        ao: null,
        poster: null,
        contact: null,
        gateA: null,
        gateB: null,
        gateC: null,
        modelGlb: null,
        productUrl: "https://www.ccpatio.com/product/new-table/",
      },
    ];
    const res = await queueGET(req("/api/studio/approval/queue", { headers: await syntheticCookieHeaders() }));
    expect(res.status).toBe(200);
    const json = (await res.json()) as { ok: boolean; candidates: Array<Record<string, unknown>> };
    expect(json.ok).toBe(true);
    const skus = json.candidates.map((c) => c.sku);
    expect(skus).not.toContain("FIN-TJM-TAB");
    expect(skus).not.toContain("FIN-BRV-COF-TAB-28X42");
    expect(skus).toContain(STAND_IN_3D_ENTRIES[0]!.familySku);
    expect(json.candidates.find((c) => c.sku === "FIN-NEW-TAB")?.gateAOk).toBeNull();
  });

  it("real rows carry Gate A dims, delta and Gate C status from the stored reports", async () => {
    h.rows = [
      {
        sku: "FIN-OCN-SOF-72X38",
        productName: "Ocean Sofa",
        status: "candidate_ready",
        glb: "https://x/ocn.glb",
        ao: null,
        poster: null,
        contact: null,
        gateA: GOOD_GATE_A,
        gateB: { ok: true },
        gateC: { ok: true, ready: true, result: { verdict: "BLOCK_DEFECT_DETECTED" } },
        modelGlb: null,
        productUrl: "https://www.ccpatio.com/product/ocean-sofa/",
      },
      {
        sku: "FIN-BRV-COF-TAB-28X42",
        productName: "Bravada Coffee Table",
        status: "candidate_ready",
        glb: "https://x/brv.glb",
        ao: null,
        poster: null,
        contact: null,
        gateA: { ok: true, errors: [], checks: { target_lwh: [42, 28, 17], measured_lwh: [42, 28, 17] } },
        gateB: {},
        gateC: {},
        modelGlb: null,
        productUrl: null,
      },
    ];
    const res = await queueGET(req("/api/studio/approval/queue", { headers: await namedTokenHeaders() }));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- plan P0.2.6 queue assertion shape
    const json = (await res.json()) as { candidates: Array<Record<string, any>> };
    const ocn = json.candidates.find((c) => c.sku === "FIN-OCN-SOF-72X38")!;
    expect(ocn.catalogLwh).toEqual([72, 38, 33]);
    expect(ocn.measuredLwh).toEqual([72.4, 38, 33]);
    expect(ocn.deltaIn[0]).toBeCloseTo(0.4, 6);
    expect(ocn.gateAOk).toBe(true);
    expect(ocn.gateCStatus).toBe("block");
    const brv = json.candidates.find((c) => c.sku === "FIN-BRV-COF-TAB-28X42")!;
    expect(brv.catalogLwh).toEqual([42, 28, 17]);
    expect(brv.deltaIn).toEqual([0, 0, 0]);
    expect(brv.gateCStatus).toBe("ready_no_key");
  });

  it("DB failure is a real 500 with no candidates", async () => {
    h.selectError = new Error("connection refused");
    const res = await queueGET(req("/api/studio/approval/queue", { headers: await namedTokenHeaders() }));
    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json).toEqual({ ok: false, error: "approval_queue_unavailable", wooWrites: 0 });
  });

  it("403 for partners", async () => {
    const res = await queueGET(req("/api/studio/approval/queue", { headers: await partnerTokenHeaders() }));
    expect(res.status).toBe(403);
  });
});

describe("/api/liz/vision-3d", () => {
  const sheet = `${SB}/storage/v1/object/public/cad-models/v2/FIN-OCN-SOF-72X38/contact.webp`;

  it("GET 401 unauthenticated, 200 for the GHL embed principal", async () => {
    expect((await visionGET(req("/api/liz/vision-3d"))).status).toBe(401);
    expect((await visionGET(req("/api/liz/vision-3d", { headers: await syntheticCookieHeaders() }))).status).toBe(200);
  });

  it("POST 401 unauthenticated and never calls the model", async () => {
    const res = await visionPOST(req("/api/liz/vision-3d", { method: "POST", body: { contactSheetUrl: sheet } }));
    expect(res.status).toBe(401);
    expect(h.vision).not.toHaveBeenCalled();
  });

  it("POST 403 for partners", async () => {
    const res = await visionPOST(
      req("/api/liz/vision-3d", { method: "POST", headers: await partnerTokenHeaders(), body: { contactSheetUrl: sheet } }),
    );
    expect(res.status).toBe(403);
    expect(h.vision).not.toHaveBeenCalled();
  });

  it.each([
    "http://169.254.169.254/latest/meta-data/",
    "https://evil.example/sheet.webp",
    `${SB}/auth/v1/admin/users`,
    "https://www.ccpatio.com:8443/x.webp",
    "file:///etc/passwd",
  ])("POST rejects disallowed contactSheetUrl %s", async (url) => {
    const res = await visionPOST(
      req("/api/liz/vision-3d", { method: "POST", headers: await syntheticCookieHeaders(), body: { contactSheetUrl: url } }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "contactSheetUrl_not_allowed" });
    expect(h.vision).not.toHaveBeenCalled();
  });

  it("POST rejects a foreign legacyObjThumbUrl and bad dimensions", async () => {
    const headers = await syntheticCookieHeaders();
    const a = await visionPOST(
      req("/api/liz/vision-3d", { method: "POST", headers, body: { contactSheetUrl: sheet, legacyObjThumbUrl: "https://evil.example/t.png" } }),
    );
    expect(a.status).toBe(400);
    const b = await visionPOST(
      req("/api/liz/vision-3d", { method: "POST", headers, body: { contactSheetUrl: sheet, dimensionsIn: [72, "38", 33] } }),
    );
    expect(b.status).toBe(400);
    expect(h.vision).not.toHaveBeenCalled();
  });

  it("POST runs the gate for an allowed Hub storage URL", async () => {
    const res = await visionPOST(
      req("/api/liz/vision-3d", {
        method: "POST",
        headers: await namedTokenHeaders(),
        body: { contactSheetUrl: sheet, familyName: "Ocean Sofa", dimensionsIn: [72, 38, 33] },
      }),
    );
    expect(res.status).toBe(200);
    expect(h.vision).toHaveBeenCalledWith({
      contactSheetUrl: sheet,
      familyName: "Ocean Sofa",
      expectedPieceType: "Furniture",
      dimensionsIn: [72, 38, 33],
      legacyObjThumbUrl: null,
    });
  });
});

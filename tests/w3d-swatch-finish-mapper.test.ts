/**
 * Hub finish -> W3D swatch mapper, the opt-in sync hook, and the
 * /api/admin/w3d-swatches/sync auth + cutover gates. No network or DB.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  pim: null as null | { email: string; name: string },
  access: { approved: false, isSuperAdmin: false, modules: [] as string[], email: "" },
  finishRows: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/pim-audit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pim-audit")>();
  return { ...actual, getPimSession: vi.fn(async () => h.pim) };
});

vi.mock("@/lib/launchpad-rbac", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/launchpad-rbac")>();
  return {
    ...actual,
    resolveLaunchpadAccess: vi.fn(() => h.access),
    canAccessLaunchpadModule: vi.fn((a: { approved: boolean; modules: string[] }, m: string) =>
      a.approved && a.modules.includes(m),
    ),
  };
});

vi.mock("@/utils/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: { getUser: async () => ({ data: { user: null } }) },
  })),
}));

vi.mock("@/server/assets/finish-assets", () => ({
  listFinishAssets: vi.fn(async () => h.finishRows),
}));

import {
  mapHubFinishesToW3dPush,
  mapHubFinishToW3dSwatch,
  normalizeW3dFinishKey,
  resolveW3dRegistryRow,
  toW3dTitleCase,
  w3dLiveLabelFor,
  type W3dHubFinishInput,
} from "@/server/shipping/w3d-swatch-finish-mapper";
import { normalizeW3dSwatchPush } from "@/server/shipping/w3d-swatch-hub-push";
import {
  resolveW3dSwatchSyncMode,
  syncW3dSwatches,
  syncW3dSwatchesAfterFinishChange,
  W3D_SWATCH_SYNC_ACTION_TIMEOUT_MS,
  W3D_SWATCH_SYNC_TIMEOUT_MS,
} from "@/server/shipping/w3d-swatch-sync";
import { W3D_SUPABASE_TEXTURE_HOST, W3D_SWATCH_REGISTRY } from "@/server/shipping/w3d-swatch-registry-v1821";
import { POST } from "@/app/api/admin/w3d-swatches/sync/route";

const SUPA = `https://${W3D_SUPABASE_TEXTURE_HOST}/storage/v1/object/public/product-images/finishes`;
const NEW_FABRIC: W3dHubFinishInput = {
  sku: "FAB-CAN-TEA",
  display_name: "canvas teal",
  finish_category: "fabric",
  material_family: "sunbrella_cloth",
  texture_2k_url: `${SUPA}/FAB-CAN-TEA/texture-2048-deadbeef.jpg`,
  pattern_repeat_w_in: "9.500",
  uploaded_by: null,
};

describe("label resolution: lowercase Hub keys -> byte-exact live labels", () => {
  it("covers exactly the 32 live labels", () => {
    expect(W3D_SWATCH_REGISTRY).toHaveLength(32);
  });

  it.each(W3D_SWATCH_REGISTRY.map((r) => [r.label, r.sku] as const))(
    "%s resolves from lowercase, slug, snake and SKU forms",
    (label, sku) => {
      const lower = label.toLowerCase();
      for (const key of [lower, lower.replace(/ /g, "-"), lower.replace(/ /g, "_"), ` ${lower.toUpperCase()} `, sku.toLowerCase(), sku]) {
        expect(w3dLiveLabelFor(key), key).toBe(label);
      }
    },
  );

  it("maps roster aliases and divergent display names by SKU (Entzo -> live Edora)", () => {
    expect(resolveW3dRegistryRow("DKT-ENTZO")?.label).toBe("Edora");
    const out = mapHubFinishToW3dSwatch({ sku: "DKT-EDORA", display_name: "Entzo", finish_category: "dekton" });
    expect("row" in out && out.row.label).toBe("Edora");
  });

  it("returns null for unregistered keys and normalizes separators", () => {
    expect(w3dLiveLabelFor("canvas teal")).toBeNull();
    expect(normalizeW3dFinishKey("  Canvas__Navy-- ")).toBe("canvas navy");
    expect(toW3dTitleCase("canvas  teal")).toBe("Canvas Teal");
  });
});

describe("row mapping", () => {
  it("registry source pushes all 32 registry rows verbatim and validates", () => {
    const rows = W3D_SWATCH_REGISTRY.map((r) => ({ sku: r.sku.toLowerCase(), display_name: r.label.toLowerCase() }));
    const { swatches, skipped } = mapHubFinishesToW3dPush(rows, { source: "registry" });
    expect(skipped).toEqual([]);
    expect(swatches).toHaveLength(32);
    expect(normalizeW3dSwatchPush(swatches)).toHaveLength(32);
    for (const reg of W3D_SWATCH_REGISTRY) {
      expect(swatches.find((s) => s.label === reg.label)).toEqual({
        label: reg.label,
        url: reg.url,
        scale: reg.scale,
        group: reg.group,
        sku: reg.sku,
      });
    }
  });

  it("preserves Dekton scale: null even with Hub calibration and source hub", () => {
    for (const source of ["registry", "hub"] as const) {
      const out = mapHubFinishToW3dSwatch(
        { sku: "DKT-AURA", finish_category: "dekton", pattern_repeat_w_in: "24.000", repeat_inches_x: "24" },
        { source },
      );
      expect("row" in out && out.row).toMatchObject({ label: "Aura", scale: null });
      expect(JSON.stringify("row" in out && out.row)).toContain('"scale":null');
    }
  });

  it("hub source applies calibrated repeat and allowlisted 2K texture to a known fabric", () => {
    const url = `${SUPA}/FAB-CAN-NAV/texture-2048-cafef00d.jpg`;
    const hub = mapHubFinishToW3dSwatch(
      { sku: "FAB-CAN-NAV", finish_category: "fabric", texture_2k_url: url, pattern_repeat_w_in: "7.250" },
      { source: "hub" },
    );
    expect("row" in hub && hub.row).toMatchObject({ label: "Canvas Navy", url, scale: 7.25 });
    const reg = mapHubFinishToW3dSwatch(
      { sku: "FAB-CAN-NAV", finish_category: "fabric", texture_2k_url: url, pattern_repeat_w_in: "7.250" },
      { source: "registry" },
    );
    expect("row" in reg && reg.row).toMatchObject({ scale: 12 });
    expect("row" in reg && "url" in reg.row && reg.row.url).not.toBe(url);
  });

  it("hub source ignores non-allowlisted textures and out-of-range repeats", () => {
    const out = mapHubFinishToW3dSwatch(
      { sku: "FAB-CAN-NAV", texture_2k_url: "https://evil.example/x.jpg", pattern_repeat_w_in: "54000" },
      { source: "hub" },
    );
    const reg = W3D_SWATCH_REGISTRY.find((r) => r.sku === "FAB-CAN-NAV")!;
    expect("row" in out && out.row).toMatchObject({ url: reg.url, scale: reg.scale });
  });

  it("maps a new 33rd fabric with Title Case label, calibrated scale and its SKU", () => {
    const { swatches, skipped } = mapHubFinishesToW3dPush([NEW_FABRIC], { purgeProductIds: [30749] });
    expect(skipped).toEqual([]);
    expect(swatches).toEqual([
      { label: "Canvas Teal", url: NEW_FABRIC.texture_2k_url, scale: 9.5, group: "sunbrella", sku: "FAB-CAN-TEA" },
    ]);
    expect(normalizeW3dSwatchPush([...W3D_SWATCH_REGISTRY, ...swatches])).toHaveLength(33);
  });

  it("new finishes default group scale (Dekton null) and need an allowlisted texture", () => {
    const dkt = mapHubFinishToW3dSwatch({
      sku: "DKT-KELYA",
      display_name: "Kelya",
      finish_category: "dekton",
      texture_2k_url: "https://www.ccpatio.com/wp-content/uploads/kelya-2048.jpg",
    });
    expect("row" in dkt && dkt.row).toMatchObject({ label: "Kelya", scale: null, group: "dekton" });
    const noTex = mapHubFinishToW3dSwatch({ ...NEW_FABRIC, texture_2k_url: null });
    expect(noTex).toEqual({ skip: "no usable 2K texture url (texture url missing)" });
    const httpTex = mapHubFinishToW3dSwatch({ ...NEW_FABRIC, texture_2k_url: NEW_FABRIC.texture_2k_url!.replace("https", "http") });
    expect("skip" in httpTex).toBe(true);
  });

  it("keeps verified seed url/scale for uncalibrated or poisoned seed rows and flags calibrationFallback", () => {
    const reg = W3D_SWATCH_REGISTRY.find((r) => r.sku === "FAB-KIN-SIL")!;
    const cases: Array<[W3dHubFinishInput, { url: boolean; scale: boolean }]> = [
      [{ sku: "FAB-KIN-SIL", texture_2k_url: null, pattern_repeat_w_in: null }, { url: true, scale: true }],
      [
        { sku: "FAB-KIN-SIL", texture_2k_url: `${SUPA}/FAB-KIN-SIL/metallic_single_map.jpg`, pattern_repeat_w_in: "8" },
        { url: true, scale: false },
      ],
      [
        { sku: "FAB-KIN-SIL", texture_2k_url: `${SUPA}/FAB-KIN-SIL/tex_1024_lowcontrast.jpg`, pattern_repeat_w_in: "NaN" },
        { url: true, scale: true },
      ],
      [
        { sku: "FAB-KIN-SIL", texture_2k_url: `${SUPA}/FAB-KIN-SIL/texture-2048-aa.jpg`, pattern_repeat_w_in: "0.1" },
        { url: false, scale: true },
      ],
    ];
    for (const [input, flags] of cases) {
      const { swatches, calibrationFallbacks } = mapHubFinishesToW3dPush([input], { source: "hub" });
      const row = swatches[0] as { url: string; scale: number | null };
      if (flags.url) expect(row.url).toBe(reg.url);
      if (flags.scale) expect(row.scale).toBe(reg.scale);
      expect(calibrationFallbacks).toHaveLength(1);
      expect(calibrationFallbacks[0]).toMatchObject({
        sku: "FAB-KIN-SIL",
        label: "Kindle Silk",
        calibrationFallback: true,
        ...flags,
      });
    }
  });

  it("does not flag Dekton null scale or a fully calibrated seed row", () => {
    const { calibrationFallbacks } = mapHubFinishesToW3dPush(
      [
        { sku: "DKT-AURA", texture_2k_url: "https://www.ccpatio.com/wp-content/uploads/aura-2048.jpg" },
        { sku: "FAB-CAN-NAV", texture_2k_url: `${SUPA}/FAB-CAN-NAV/texture-2048-bb.jpg`, pattern_repeat_w_in: "12" },
      ],
      { source: "hub" },
    );
    expect(calibrationFallbacks).toEqual([]);
  });

  it("rejects poisoned textures for new finishes", () => {
    const out = mapHubFinishToW3dSwatch({ ...NEW_FABRIC, texture_2k_url: `${SUPA}/x/metallic_single_map.png` });
    expect(out).toEqual({ skip: "no usable 2K texture url (texture url matches low-res/poison pattern)" });
  });

  it("disabled finishes become bare tombstones", () => {
    const { swatches } = mapHubFinishesToW3dPush([
      { sku: "FAB-CRU-ASH", uploaded_by: "ecommerce:disabled", pattern_repeat_w_in: "0" },
      { ...NEW_FABRIC, uploaded_by: "ECOMMERCE:DISABLED" },
    ]);
    expect(swatches).toEqual([
      { label: "Crush Ash", removed: true },
      { label: "Canvas Teal", removed: true },
    ]);
  });

  it("skips non-W3D categories and invalid labels", () => {
    const { swatches, skipped } = mapHubFinishesToW3dPush([
      { sku: "TJ-OAK", display_name: "Oak", finish_category: "tenjam" },
      { ...NEW_FABRIC, sku: "FAB-BAD-ONE", display_name: "bad <label>" },
    ]);
    expect(swatches).toEqual([]);
    expect(skipped.map((s) => s.sku)).toEqual(["TJ-OAK", "FAB-BAD-ONE"]);
  });
});

describe("sync hook (opt-in)", () => {
  it("defaults to off and only accepts log/live", () => {
    expect(resolveW3dSwatchSyncMode({})).toBe("off");
    expect(resolveW3dSwatchSyncMode({ W3D_SWATCH_SYNC_MODE: "LIVE" })).toBe("live");
    expect(resolveW3dSwatchSyncMode({ W3D_SWATCH_SYNC_MODE: "yes" })).toBe("off");
  });

  it("off is a no-op; log signs locally; live disables dryRun", async () => {
    const push = vi.fn(async (o: { dryRun?: boolean }) => ({ error: null, dryRun: o.dryRun }) as never);
    const resolveSecret = async () => "s";
    expect(await syncW3dSwatches([NEW_FABRIC], { env: {}, push, resolveSecret })).toEqual({ status: "off" });
    expect(push).not.toHaveBeenCalled();

    await syncW3dSwatches([NEW_FABRIC], { env: { W3D_SWATCH_SYNC_MODE: "log" }, push, resolveSecret });
    expect(push.mock.calls[0]![0]).toMatchObject({ dryRun: true, baseUrl: "https://www.ccpatio.com" });

    await syncW3dSwatches([NEW_FABRIC], { env: { W3D_SWATCH_SYNC_MODE: "live" }, push, resolveSecret });
    expect(push.mock.calls[1]![0]).toMatchObject({ dryRun: false });
  });

  it("action hook schedules via after() and returns without awaiting the push", async () => {
    const prev = process.env.W3D_SWATCH_SYNC_MODE;
    process.env.W3D_SWATCH_SYNC_MODE = "log";
    try {
      const scheduled: Array<() => Promise<unknown>> = [];
      await syncW3dSwatchesAfterFinishChange(NEW_FABRIC, (task) => scheduled.push(task));
      expect(scheduled).toHaveLength(1);
      process.env.W3D_SWATCH_SYNC_MODE = "off";
      await syncW3dSwatchesAfterFinishChange(NEW_FABRIC, (task) => scheduled.push(task));
      expect(scheduled).toHaveLength(1);
    } finally {
      if (prev === undefined) delete process.env.W3D_SWATCH_SYNC_MODE;
      else process.env.W3D_SWATCH_SYNC_MODE = prev;
    }
    expect(W3D_SWATCH_SYNC_ACTION_TIMEOUT_MS).toBe(4000);
    expect(W3D_SWATCH_SYNC_TIMEOUT_MS).toBe(15000);
  });

  it("passes the timeout through to the push", async () => {
    const push = vi.fn(async (_o: { timeoutMs?: number }) => ({ error: null }) as never);
    await syncW3dSwatches([NEW_FABRIC], { mode: "log", push, resolveSecret: async () => "s", timeoutMs: 4000 });
    expect(push.mock.calls[0]![0]).toMatchObject({ timeoutMs: 4000 });
  });

  it("never throws and reports a missing secret", async () => {
    const out = await syncW3dSwatches([NEW_FABRIC], { mode: "live", resolveSecret: async () => "" });
    expect(out).toMatchObject({ status: "error" });
  });
});

describe("POST /api/admin/w3d-swatches/sync", () => {
  const fetchSpy = vi.fn();
  const req = (body: unknown) =>
    new Request("https://hub.ccpatio.com/api/admin/w3d-swatches/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  beforeEach(() => {
    h.pim = null;
    h.access = { approved: false, isSuperAdmin: false, modules: [], email: "" };
    h.finishRows = [];
    vi.stubGlobal("fetch", fetchSpy);
    delete process.env.W3D_SWATCH_SYNC_MODE;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    fetchSpy.mockReset();
  });

  it("401 without a PIM session", async () => {
    const res = await POST(req({ seed: true }));
    expect(res.status).toBe(401);
  });

  it("403 when the operator lacks the woohub grant", async () => {
    h.pim = { email: "ops@ccpatio.com", name: "Ops" };
    h.access = { approved: true, isSuperAdmin: false, modules: ["ecommerce"], email: "ops@ccpatio.com" };
    const res = await POST(req({ seed: true }));
    expect(res.status).toBe(403);
  });

  it("409 for execute / remote-dry-run before cutover (mode not live)", async () => {
    h.pim = { email: "ops@ccpatio.com", name: "Ops" };
    h.access = { approved: true, isSuperAdmin: false, modules: ["woohub"], email: "ops@ccpatio.com" };
    for (const mode of ["execute", "remote-dry-run"]) {
      const res = await POST(req({ seed: true, mode }));
      expect(res.status).toBe(409);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("authorized dry run maps Hub SKUs locally with no network call", async () => {
    h.pim = { email: "ops@ccpatio.com", name: "Ops" };
    h.access = { approved: true, isSuperAdmin: false, modules: ["woohub"], email: "ops@ccpatio.com" };
    h.finishRows = [
      { sku: "FAB-CAN-NAV", display_name: "Canvas Navy", finish_category: "fabric", uploaded_by: null },
      NEW_FABRIC,
    ];
    const res = await POST(req({ skus: ["canvas-navy", "fab-can-tea", "nope"], purgeProductIds: [30749] }));
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.mode).toBe("local-dry-run");
    expect(json.posted).toBe(false);
    expect(json.labels).toEqual(["Canvas Navy", "Canvas Teal"]);
    expect(json.purgeProductIds).toEqual([30749]);
    expect(json.skipped).toEqual([{ sku: "nope", reason: "unknown Hub finish" }]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("400 on validation failure", async () => {
    h.pim = { email: "ops@ccpatio.com", name: "Ops" };
    h.access = { approved: true, isSuperAdmin: false, modules: ["woohub"], email: "ops@ccpatio.com" };
    const res = await POST(req({ tombstoneLabels: ["lower case"] }));
    expect(res.status).toBe(400);
  });
});

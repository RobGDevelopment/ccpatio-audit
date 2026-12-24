/**
 * Phase 0a — Website Push Lock + tracked :3105 egress preload.
 * docs/PHONE_FIRST_APP_BUILD_PLAN.md §2 Trap 3 (F5) and §5.
 *
 * No real network: global fetch is stubbed, Woo credentials are fake `.invalid` hosts, and
 * the preload test blocks before any socket opens.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/server/woocommerce/woo-credentials-store", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    hydrateWooConnectionFromDb: vi.fn(async () => undefined),
    getCachedWooCredentialsOverride: () => null,
  };
});

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const MODE_KEYS = [
  "CATALOG_PUBLISH_MODE",
  "WOO_CATALOG_PUBLISH_MODE",
  "QA_EGRESS_BLOCK",
  "WOOCOMMERCE_URL",
  "WOOCOMMERCE_CONSUMER_KEY",
  "WOOCOMMERCE_CONSUMER_SECRET",
  "DOWNSTREAM_MUTATIONS",
  "WOO_LEDGER_MODE",
] as const;
let saved: Record<string, string | undefined> = {};

function setPractice() {
  process.env.CATALOG_PUBLISH_MODE = "log";
  process.env.WOO_CATALOG_PUBLISH_MODE = "log";
  delete process.env.QA_EGRESS_BLOCK;
}
function setLive() {
  process.env.CATALOG_PUBLISH_MODE = "live";
  process.env.WOO_CATALOG_PUBLISH_MODE = "live";
  delete process.env.QA_EGRESS_BLOCK;
}

type Call = { method: string; url: string };
function stubFetch(route: (url: string, method: string) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = String(init?.method ?? "GET").toUpperCase();
    calls.push({ method, url });
    return route(url, method);
  });
  vi.stubGlobal("fetch", mock);
  return { calls, mock };
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const nonGet = (calls: Call[]) => calls.filter((c) => c.method !== "GET");

beforeEach(() => {
  saved = Object.fromEntries(MODE_KEYS.map((k) => [k, process.env[k]]));
  process.env.WOOCOMMERCE_URL = "https://woo.phase0a.invalid";
  process.env.WOOCOMMERCE_CONSUMER_KEY = "ck_phase0a_test";
  process.env.WOOCOMMERCE_CONSUMER_SECRET = "cs_phase0a_test";
});
afterEach(() => {
  for (const k of MODE_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("assertCatalogWriteAllowed()", () => {
  it("is live only when both catalog switches are live and QA egress is not blocked", async () => {
    const { assertCatalogWriteAllowed } = await import("@/server/catalog/publish-guard");
    expect(assertCatalogWriteAllowed({})).toMatchObject({ allowed: false, mode: "practice" });
    expect(
      assertCatalogWriteAllowed({ CATALOG_PUBLISH_MODE: "live", WOO_CATALOG_PUBLISH_MODE: "log" }),
    ).toMatchObject({ allowed: false, reasons: ["WOO_CATALOG_PUBLISH_MODE_NOT_LIVE"] });
    expect(
      assertCatalogWriteAllowed({ CATALOG_PUBLISH_MODE: "log", WOO_CATALOG_PUBLISH_MODE: "live" }),
    ).toMatchObject({ allowed: false, reasons: ["CATALOG_PUBLISH_MODE_NOT_LIVE"] });
    expect(
      assertCatalogWriteAllowed({ CATALOG_PUBLISH_MODE: "garbage", WOO_CATALOG_PUBLISH_MODE: "LIVE" }),
    ).toMatchObject({ allowed: false });
    expect(
      assertCatalogWriteAllowed({
        CATALOG_PUBLISH_MODE: "live",
        WOO_CATALOG_PUBLISH_MODE: "live",
        QA_EGRESS_BLOCK: "1",
      }),
    ).toMatchObject({ allowed: false, reasons: ["QA_EGRESS_BLOCK"] });
    expect(
      assertCatalogWriteAllowed({ CATALOG_PUBLISH_MODE: " Live ", WOO_CATALOG_PUBLISH_MODE: "live" }),
    ).toEqual({ allowed: true, mode: "live", reasons: [] });
  });

  it("ignores the order-ledger switches entirely", async () => {
    const { assertCatalogWriteAllowed } = await import("@/server/catalog/publish-guard");
    expect(
      assertCatalogWriteAllowed({ DOWNSTREAM_MUTATIONS: "true", WOO_LEDGER_MODE: "live" }).allowed,
    ).toBe(false);
    const guardSrc = read("src/server/catalog/publish-guard.ts");
    expect(guardSrc).not.toMatch(/from ["']@\/server\/pipeline\/ledger-mode["']/);
    expect(guardSrc).not.toMatch(/env\.(WOO_LEDGER_MODE|DOWNSTREAM_MUTATIONS)/);
  });

  it("guardWooCatalogHttpWrite blocks only mutating /products* calls in Practice", async () => {
    const { guardWooCatalogHttpWrite } = await import("@/server/catalog/publish-guard");
    const practice = {};
    for (const [p, m] of [
      ["/products/12", "PUT"],
      ["/products", "POST"],
      ["/products/12/variations/batch", "POST"],
      ["/products/31351?force=true", "DELETE"],
    ] as const) {
      expect(() => guardWooCatalogHttpWrite(p, m, practice)).toThrow(/Practice mode/);
    }
    expect(() => guardWooCatalogHttpWrite("/products/12", "GET", practice)).not.toThrow();
    expect(() => guardWooCatalogHttpWrite("/products?sku=FIN-X", undefined, practice)).not.toThrow();
    expect(() => guardWooCatalogHttpWrite("/shipping/zones/1", "PUT", practice)).not.toThrow();
    expect(() =>
      guardWooCatalogHttpWrite("/products/12", "PUT", {
        CATALOG_PUBLISH_MODE: "live",
        WOO_CATALOG_PUBLISH_MODE: "live",
      }),
    ).not.toThrow();
  });
});

describe("HTTP chokepoint B — upsertWooCommerceProduct (MDM)", () => {
  it("Practice: reads allowed, zero PUT/POST leave the process", async () => {
    setPractice();
    const { calls } = stubFetch(() => json([{ id: 7, sku: "FIN-A", type: "simple" }]));
    const { upsertWooCommerceProduct } = await import("@/lib/woocommerce-catalog");
    await expect(
      upsertWooCommerceProduct({ name: "A", type: "simple", sku: "FIN-A", regular_price: "900" } as never),
    ).rejects.toMatchObject({ name: "CatalogPracticeModeError" });
    expect(calls.length).toBe(1);
    expect(nonGet(calls)).toEqual([]);
  });

  it("Live: refuses to flatten an existing Variable parent into a Simple product", async () => {
    setLive();
    const { calls } = stubFetch(() => json([{ id: 9, sku: "FIN-V", type: "variable" }]));
    const { upsertWooCommerceProduct } = await import("@/lib/woocommerce-catalog");
    await expect(
      upsertWooCommerceProduct({ name: "V", type: "simple", sku: "FIN-V", regular_price: "900" } as never),
    ).rejects.toMatchObject({ status: 409 });
    expect(nonGet(calls)).toEqual([]);
  });

  it("Live: a Simple product still updates by PUT", async () => {
    setLive();
    const { calls } = stubFetch((url, method) =>
      method === "GET" ? json([{ id: 5, sku: "FIN-S", type: "simple" }]) : json({ id: 5 }),
    );
    const { upsertWooCommerceProduct } = await import("@/lib/woocommerce-catalog");
    await expect(
      upsertWooCommerceProduct({ name: "S", type: "simple", sku: "FIN-S", regular_price: "900" } as never),
    ).resolves.toEqual({ externalId: "5" });
    expect(nonGet(calls).map((c) => c.method)).toEqual(["PUT"]);
  });
});

describe("HTTP chokepoint A — wooV3Fetch", () => {
  it("Practice: catalog writes throw before any fetch; store settings are out of scope", async () => {
    setPractice();
    const { calls } = stubFetch(() => json({ ok: true }));
    const { wooV3Fetch } = await import("@/server/woocommerce/woo-catalog-sync");
    for (const [p, m] of [
      ["/products/30439", "PUT"],
      ["/products/30439/variations/batch", "POST"],
      ["/products/31351?force=true", "DELETE"],
    ] as const) {
      await expect(wooV3Fetch(p, { method: m, body: {} })).rejects.toMatchObject({
        name: "CatalogPracticeModeError",
      });
    }
    expect(calls).toEqual([]);
    await expect(wooV3Fetch("/settings/general/x", { method: "PUT", body: {} })).resolves.toBeTruthy();
    await expect(wooV3Fetch("/products/30439")).resolves.toBeTruthy();
    expect(nonGet(calls).map((c) => new URL(c.url).pathname)).toEqual([
      "/wp-json/wc/v3/settings/general/x",
    ]);
  });
});

function gateRow(sku: string) {
  return {
    globalSku: sku,
    launchPhase: "phase_1",
    isActive: true,
    miaApprovalStatus: "approved",
    netLengthIn: 84,
    netWidthIn: 36,
    netDepthIn: 36,
    netHeightIn: 30,
    retailPrice: 4200,
    heroImageUrl: "https://cdn.phase0a.invalid/hero.jpg",
    variationLabel: sku,
  };
}
function familyParent() {
  return {
    sku: "FIN-P0A-SOF-84X36",
    name: "Phase 0a Sofa",
    status: "publish",
    productType: "variable" as const,
    wooProductId: "4242",
    heroImageUrl: "https://cdn.phase0a.invalid/hero.jpg",
    galleryImageUrls: [],
    globalAttributeIds: {},
    publishGateRows: [gateRow("FIN-P0A-SOF-84X36-LS"), gateRow("FIN-P0A-SOF-84X36-RS")],
    variations: [
      { sku: "FIN-P0A-SOF-84X36-LS", regularPrice: 4200, weightLb: 120, lengthIn: 84, widthIn: 36, heightIn: 30, facing: "LS", makeOrResale: "Make" },
      { sku: "FIN-P0A-SOF-84X36-RS", regularPrice: 4200, weightLb: 120, lengthIn: 84, widthIn: 36, heightIn: 30, facing: "RS", makeOrResale: "Make" },
    ],
  };
}
const UNITS = { weightUnit: "lb", dimensionUnit: "in" } as const;

describe("pushParentToWoo — Practice dry-run + gallery fail-closed", () => {
  it("Practice: a live push becomes a dry-run with zero Woo requests", async () => {
    setPractice();
    const { calls } = stubFetch(() => json({}));
    const { pushParentToWoo } = await import("@/server/woocommerce/woo-catalog-sync");
    const res = await pushParentToWoo(familyParent() as never, { dryRun: false, units: UNITS });
    expect(res.dryRun).toBe(true);
    expect(res.practice).toBe(true);
    expect(calls).toEqual([]);
  });

  it("Live: a failed live-gallery read aborts the family and sends no PUT", async () => {
    setLive();
    const { calls } = stubFetch((url) => {
      if (url.includes("_fields=id,images,meta_data")) {
        throw new TypeError("The operation was aborted due to timeout");
      }
      if (url.includes("_fields=id,status")) return json({ id: 4242, status: "publish" });
      return json([]);
    });
    const { pushParentToWoo } = await import("@/server/woocommerce/woo-catalog-sync");
    await expect(
      pushParentToWoo(familyParent() as never, { dryRun: false, units: UNITS }),
    ).rejects.toMatchObject({ name: "WooGalleryReadError" });
    expect(nonGet(calls)).toEqual([]);
  });

  it("Live: a 200 response without images[] also aborts (never treated as an empty gallery)", async () => {
    setLive();
    const { calls } = stubFetch((url) => {
      if (url.includes("_fields=id,images,meta_data")) return json({ id: 4242, meta_data: [] });
      if (url.includes("_fields=id,status")) return json({ id: 4242, status: "publish" });
      return json([]);
    });
    const { pushParentToWoo } = await import("@/server/woocommerce/woo-catalog-sync");
    await expect(
      pushParentToWoo(familyParent() as never, { dryRun: false, units: UNITS }),
    ).rejects.toMatchObject({ name: "WooGalleryReadError" });
    expect(nonGet(calls)).toEqual([]);
  });

  it("preserveWpImages:true keeps images out of the payload even with Hub media", async () => {
    const { buildSurgicalWooPayload } = await import("@/server/woocommerce/woo-catalog-sync");
    const parent = { ...familyParent(), galleryImageUrls: ["https://cdn.phase0a.invalid/g1.jpg"] };
    const withImages = buildSurgicalWooPayload(parent as never, UNITS);
    expect(withImages.product.images).toBeTruthy();
    const preserved = buildSurgicalWooPayload({ ...parent, preserveExistingImages: true } as never, UNITS);
    expect(preserved.product.images).toBeUndefined();
    const src = read("src/server/woocommerce/woo-catalog-sync.ts");
    expect(src).toMatch(/if \(options\?\.preserveWpImages === true\) \{\s*parent\.preserveExistingImages = true;/);
  });
});

describe("MDM publish-approved-product — no channel_sync success hash in Practice", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  async function runPublish() {
    const upsertWoo = vi.fn().mockResolvedValue({ externalId: "woo-1" });
    const upsertChannelSync = vi.fn().mockResolvedValue(undefined);
    vi.doMock("@/lib/woocommerce-catalog", () => ({
      upsertWooCommerceProduct: upsertWoo,
      WooCommerceApiError: class extends Error {},
    }));
    vi.doMock("@/mappers/woocommerce", () => ({
      mapFinishedGoodToWooCommerce: () => ({ skip: false, payload: { sku: "FIN-MDM", name: "M" } }),
    }));
    vi.doMock("@/server/mdm/channel-sync", () => ({
      channelSyncIsCurrent: () => false,
      getChannelSyncRow: async () => null,
      hashChannelPayload: () => "a".repeat(64),
      upsertChannelSync,
    }));
    const { publishToWooCommerce } = await import("@/server/mdm/publish-channels");
    const result = await publishToWooCommerce({ rootSku: "fin-mdm", commerce: {} as never } as never);
    vi.doUnmock("@/lib/woocommerce-catalog");
    vi.doUnmock("@/mappers/woocommerce");
    vi.doUnmock("@/server/mdm/channel-sync");
    return { result, upsertWoo, upsertChannelSync };
  }

  it("Practice: 0 Woo writes and 0 channel_sync rows", async () => {
    setPractice();
    const { result, upsertWoo, upsertChannelSync } = await runPublish();
    expect(result).toMatchObject({ skipped: true });
    expect(upsertWoo).not.toHaveBeenCalled();
    expect(upsertChannelSync).not.toHaveBeenCalled();
  });

  it("QA_EGRESS_BLOCK=1 overrides live switches", async () => {
    setLive();
    process.env.QA_EGRESS_BLOCK = "1";
    const { upsertWoo, upsertChannelSync } = await runPublish();
    expect(upsertWoo).not.toHaveBeenCalled();
    expect(upsertChannelSync).not.toHaveBeenCalled();
  });

  it("Live: upserts and records success with the payload hash", async () => {
    setLive();
    const { upsertWoo, upsertChannelSync } = await runPublish();
    expect(upsertWoo).toHaveBeenCalledTimes(1);
    expect(upsertChannelSync).toHaveBeenCalledWith(
      expect.objectContaining({ status: "success", payloadHash: "a".repeat(64) }),
    );
  });
});

describe("catalog Live/Practice pill is decoupled from getLedgerMode('woo')", () => {
  it("order ledger live does not make the catalog live", async () => {
    const { stagingPushGuardrailMessage } = await import("@/server/ecommerce/portal-readiness");
    process.env.DOWNSTREAM_MUTATIONS = "true";
    process.env.WOO_LEDGER_MODE = "live";
    setPractice();
    const g = stagingPushGuardrailMessage({ confirmLiveCatalogPush: true });
    expect(g.liveWrite).toBe(false);
    expect(g.mode).toBe("practice");
    expect(g.label).toMatch(/Practice mode/);
    setLive();
    process.env.WOO_LEDGER_MODE = "log";
    process.env.DOWNSTREAM_MUTATIONS = "false";
    expect(stagingPushGuardrailMessage().liveWrite).toBe(true);
    expect(stagingPushGuardrailMessage().mode).toBe("live");
  });
});

describe("the 7 catalog entry points return Practice before network I/O (source contract)", () => {
  const actions = read("src/app/embed/admin/master-catalog/actions.ts");
  const ecomActions = read("src/app/embed/admin/master-catalog/ecommerce/actions.ts");
  const route = read("src/app/api/ecommerce/woo-sync/route.ts");
  const channels = read("src/server/mdm/publish-channels.ts");
  const sync = read("src/server/woocommerce/woo-catalog-sync.ts");
  const fnBody = (src: string, name: string) => {
    const start = src.indexOf(`export async function ${name}(`);
    expect(start, name).toBeGreaterThan(-1);
    const next = src.indexOf("\nexport ", start + 10);
    return src.slice(start, next === -1 ? undefined : next);
  };

  it("pushSkuToWoo, syncApprovedToWoo, syncProduct3dToWoo gate before roster/Woo work", () => {
    for (const name of ["pushSkuToWoo", "syncApprovedToWoo", "syncProduct3dToWoo"]) {
      const body = fnBody(actions, name);
      const gate = body.indexOf("assertCatalogWriteAllowed()");
      expect(gate, name).toBeGreaterThan(-1);
      for (const io of ["getPhase1PortalRows(", "fetchWooStoreUnits(", "getProduct3dSlots(", "pushParentToWoo("]) {
        const at = body.indexOf(io);
        if (at > -1) expect(gate, `${name} gates before ${io}`).toBeLessThan(at);
      }
    }
  });

  it("Keep-Hub push gates before pushSkuToWoo and threads the overwrite choice", () => {
    const body = fnBody(ecomActions, "resolveAndSyncHubWooRowAction");
    const gate = body.indexOf("assertCatalogWriteAllowed()");
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(body.indexOf("await pushSkuToWoo("));
    expect(body).toContain("overwriteLegacyMedia:");
    expect(fnBody(ecomActions, "resolveAndSyncHubWooFamilyAction")).toContain(
      "resolveAndSyncHubWooRowAction(",
    );
  });

  it("POST /api/ecommerce/woo-sync answers 423 Practice before any push", () => {
    const gate = route.indexOf("assertCatalogWriteAllowed()");
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(route.indexOf("runPortalStagingPush({"));
    // Phase 5.1: the legacy batch path now forwards the caller's embed token.
    expect(gate).toBeLessThan(route.indexOf("syncApprovedToWoo(skus, actor.embedToken ?? null)"));
    expect(route).toContain("status: 423");
    expect(route).toContain("overwrite_legacy_media: body.overwrite_legacy_media === true");
  });

  it("runPortalStagingPush returns structured per-family failures and threads overwrite", () => {
    const body = fnBody(actions, "runPortalStagingPush");
    expect(body).toContain("failures.push({ familyTitle: card.familyTitle, seedSku, error: live.error })");
    expect(body).toContain("overwriteLegacyMedia: overwriteLegacy");
    expect((body.match(/\bfailures,\r?\n/g) ?? []).length).toBe(3);
  });

  it("MDM publish checks the lock before any channel_sync write; stale comment removed", () => {
    const body = fnBody(channels, "publishToWooCommerce");
    const gate = body.indexOf("assertCatalogWriteAllowed()");
    expect(gate).toBeGreaterThan(-1);
    expect(gate).toBeLessThan(body.indexOf("upsertChannelSync("));
    expect(channels).not.toContain("unset preserves legacy allow");
  });

  it("both HTTP chokepoints call the guard", () => {
    const v3 = sync.slice(sync.indexOf("export async function wooV3Fetch"), sync.indexOf("export async function fetchWooGlobalAttributeIds"));
    expect(v3.indexOf("guardWooCatalogHttpWrite(pathname, options.method)")).toBeLessThan(
      v3.indexOf("hydrateWooConnectionFromDb()"),
    );
    expect(read("src/lib/woocommerce-catalog.ts")).toContain("guardWooCatalogHttpWrite(pathname, options.method)");
  });

  it("no Protected Vault file imports the guard or was modified to reach it", () => {
    for (const vault of ["src/inngest/woo-order.ts", "src/app/api/webhooks/woocommerce/route.ts"]) {
      expect(read(vault)).not.toContain("publish-guard");
    }
  });
});

describe(":3105 QA egress preload (scripts/qa/qa-egress-preload.cjs)", () => {
  const preload = path.join(ROOT, "scripts", "qa", "qa-egress-preload.cjs");

  it("is committed, secret-free and machine-path-free", () => {
    const src = fs.readFileSync(preload, "utf8");
    expect(src).not.toMatch(/[A-Za-z]:\\\\|\/Users\/|AppData|\.env\.local/);
    expect(src).not.toMatch(/(sk|pk|ck|cs)_(live|test)_[A-Za-z0-9]{8,}/);
  });

  it("with QA_EGRESS_BLOCK=1, fetch/https/net to a vendor host are refused before a socket opens", () => {
    const script = `
      (async () => {
        const out = {};
        try { await fetch("https://example.com/wp-json?consumer_secret=zzz"); out.fetch = "allowed"; }
        catch (e) { out.fetch = String(e && e.message); }
        try { require("node:https").get("https://example.org/x"); out.https = "allowed"; }
        catch (e) { out.https = String(e && e.message); }
        try { require("node:net").connect(443, "example.net"); out.net = "allowed"; }
        catch (e) { out.net = String(e && e.message); }
        try { await fetch("http://127.0.0.1:9/"); out.local = "reached"; }
        catch (e) { out.local = /qa-egress/.test(String(e && e.message)) ? "blocked" : "not-blocked"; }
        process.stdout.write(JSON.stringify(out));
      })();`;
    const run = spawnSync(process.execPath, ["--require", preload, "-e", script], {
      env: { PATH: process.env.PATH ?? "", QA_EGRESS_BLOCK: "1", NODE_ENV: "test" } as NodeJS.ProcessEnv,
      encoding: "utf8",
      timeout: 20_000,
    });
    const out = JSON.parse(run.stdout || "{}") as Record<string, string>;
    expect(out.fetch).toMatch(/qa-egress blocked outbound request to example\.com/);
    expect(out.https).toMatch(/qa-egress blocked outbound request to example\.org/);
    expect(out.net).toMatch(/qa-egress blocked outbound request to example\.net/);
    expect(out.local).toBe("not-blocked");
    expect(run.stderr).toContain("[qa-egress] preload active block=true");
    expect(run.stderr).toContain("[qa-egress] BLOCK GET example.com/wp-json");
    expect(run.stderr).not.toContain("consumer_secret");
  });
});

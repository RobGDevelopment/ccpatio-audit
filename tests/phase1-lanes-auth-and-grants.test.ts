/**
 * Phase 1 — Katana lanes + 70/30 budget, Woo/FedEx timeouts and refresh guard, 3h freshness,
 * GHL exact order match + rate-limit pause + gated Opportunity status, 0095 grants, standalone
 * staff e-mail OTP and 16px login inputs. DB-free: every database and HTTP call is faked.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => {
  type Op = { kind: string; set?: Record<string, unknown>; values?: Record<string, unknown> };
  const state = { queue: [] as unknown[], ops: [] as Op[], executeRows: [{ taken: true, wait_ms: 0 }] as unknown[] };
  const chain = (op: Op) => {
    state.ops.push(op);
    const c: Record<string, unknown> = {};
    for (const m of ["from", "where", "orderBy", "limit", "returning", "onConflictDoNothing"]) {
      c[m] = () => c;
    }
    c.set = (v: Record<string, unknown>) => {
      op.set = v;
      return c;
    };
    c.values = (v: Record<string, unknown>) => {
      op.values = v;
      return c;
    };
    c.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => {
      const next = state.queue.length ? state.queue.shift() : [];
      // An Error in the queue makes that query reject (e.g. a pre-0095 42703).
      return (next instanceof Error ? Promise.reject(next) : Promise.resolve(next)).then(ok, bad);
    };
    return c;
  };
  const db = {
    select: () => chain({ kind: "select" }),
    insert: () => chain({ kind: "insert" }),
    update: () => chain({ kind: "update" }),
    delete: () => chain({ kind: "delete" }),
    execute: async () => state.executeRows,
  };
  return { state, db };
});

vi.mock("@/server/db/client", () => ({ getDb: () => fake.db, closeDb: async () => undefined }));
vi.mock("next/headers", () => ({
  headers: async () => ({ get: () => null }),
  cookies: async () => ({ get: () => undefined, set: () => undefined, delete: () => undefined }),
}));

import { runWithKatanaCatalogBudget as runCatalog } from "@/server/sre/katana-throttle";
import {
  KATANA_CATALOG_BG_CONCURRENCY,
  KATANA_CATALOG_BUCKET_CAPACITY,
  KATANA_CATALOG_BUCKET_KEY,
  KATANA_CATALOG_BUCKET_RATE_PER_SEC,
  KATANA_CATALOG_MIN_TOKENS,
  KATANA_CATALOG_RETRY_AFTER_MS,
  KATANA_LIVE_ORDER_RESERVED_TOKENS,
  KATANA_TENANT_CONCURRENCY,
  createKatanaSharedBucketPacer,
  planKatanaTokenTakes,
  resolveKatanaBudgetLane,
} from "@/server/sre/katana-throttle";
import { katanaAutonomousHeartbeat } from "@/inngest/functions";
import { katanaCatalogReconcile } from "@/inngest/katana-catalog-reconcile";
import { healKatanaVariantSkuFn } from "@/inngest/katana-variant-heal";
import { KatanaApiError } from "@/lib/katana";
import { resolveKatanaRetryWaitMs } from "@/lib/katana-rate-limit-wait";
import {
  WOO_FETCH_READ_TIMEOUT_MS,
  WOO_FETCH_WRITE_TIMEOUT_MS,
  wooFetchTimeoutMs,
} from "@/lib/woocommerce-catalog";
import {
  HUB_SYNC_FRESH_MS,
  HUB_SYNC_STALE_MS,
  KATANA_SYNC_CRON_MINUTES,
  resolveHubSyncBadge,
} from "@/server/stock/hub-sync-freshness";
import {
  FEDEX_FREIGHT_SANDBOX_AUTH_URL,
  FedExFreightError,
  externalOAuthRefreshDisabled,
  getFedExFreightRates,
  resetFedExTokenCache,
} from "@/lib/freight/fedex-freight";
import {
  GHL_RATE_LIMIT_PAUSE_MS,
  buildEcomOrderPaidStatusMessage,
  ecomOpportunityNameHasOrderToken,
  findExistingEcomOpportunity,
  getGhlEcomStatusRouting,
  opportunityStatusFieldUnchanged,
  parseOpportunity,
  planEcomStatusMessageField,
  readGhlOpportunityCustomFieldValue,
  upsertGhlEcommerceOpportunity,
  withGhlRateLimitPause,
} from "@/server/ghl/ecom-order-upsert";
import { sendEcomStatusMessage } from "@/server/ghl/ecom-status-message";
import { readGhlRateLimitRemaining, type GhlResult } from "@/server/ghl/private-api";
import {
  STANDALONE_OTP_GENERIC_MESSAGE,
  STANDALONE_OTP_REQUEST_FLOOR_MS,
  STANDALONE_STAFF_SESSION_COOKIE,
  isStandaloneEmailOtpEnabled,
  isUndefinedColumnError,
  padToStandaloneOtpFloor,
  requestStandaloneStaffOtp,
  resolveStaffSessionFromRequest,
  resolveStandaloneOtpKeys,
  resolveStandaloneOtpProviderMode,
  standaloneOtpDigest,
  standaloneOtpIpHmac,
  verifyStaffOtp,
  verifyStandaloneStaffOtp,
} from "@/server/staff/staff-auth";
import { POST as otpPost } from "@/app/api/auth/otp/[action]/route";
import { STAFF_TOKEN_HEADER } from "@/server/staff/roles";

const ROOT = path.resolve(__dirname, "..");
const src = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function entriesOf(fn: unknown): Array<Record<string, unknown>> {
  const c = (fn as { opts?: { concurrency?: unknown } }).opts?.concurrency;
  return (Array.isArray(c) ? c : [c]) as Array<Record<string, unknown>>;
}

beforeEach(() => {
  fake.state.queue = [];
  fake.state.ops = [];
  fake.state.executeRows = [{ taken: true, wait_ms: 0 }];
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/* ── F6: Katana lanes + 70/30 budget ─────────────────────────────────────── */

describe("F6 Katana catalog lane and 70/30 budget", () => {
  it("defines an env-wide catalog lane distinct from the live-order tenant lane", () => {
    expect(KATANA_CATALOG_BG_CONCURRENCY).toEqual({ scope: "env", key: '"katana-catalog-bg"', limit: 1 });
    expect(KATANA_CATALOG_BG_CONCURRENCY.key).not.toBe(KATANA_TENANT_CONCURRENCY.key);
  });

  it.each([
    ["katanaAutonomousHeartbeat", katanaAutonomousHeartbeat],
    ["katanaCatalogReconcile", katanaCatalogReconcile],
    ["healKatanaVariantSkuFn", healKatanaVariantSkuFn],
  ])("%s runs on the catalog lane, never the tenant lane", (_n, fn) => {
    expect(entriesOf(fn)).toContainEqual(KATANA_CATALOG_BG_CONCURRENCY);
    expect(entriesOf(fn)).not.toContainEqual(KATANA_TENANT_CONCURRENCY);
  });

  it("every catalog-lane Katana step body runs on the catalog budget", () => {
    const fns = src("src/inngest/functions.ts");
    expect(fns).toMatch(/"publish-katana",\s*\(\)\s*=>\s*runWithKatanaCatalogBudget/);
    expect(fns).toMatch(/"sync-katana-showroom-and-alignments",\s*\(\)\s*=>\s*runWithKatanaCatalogBudget/);
    expect(fns).toMatch(/runWithKatanaCatalogBudget\(fn\)/); // archive's wrapped step.run
    expect(src("src/inngest/katana-catalog-reconcile.ts")).toMatch(
      /runWithKatanaCatalogBudget\(\(\) => runKatanaCatalogReconcile\(\)\)/,
    );
    expect(src("src/inngest/katana-variant-heal.ts")).toMatch(
      /runWithKatanaCatalogBudget\(\(\) => loadKatanaVariantSku\(variantId\)\)/,
    );
  });

  it("splits the 60-token bucket 70/30 and keeps a 42-token live reserve", () => {
    expect(KATANA_LIVE_ORDER_RESERVED_TOKENS).toBe(42);
    expect(KATANA_CATALOG_MIN_TOKENS).toBe(43);
    expect(KATANA_CATALOG_BUCKET_CAPACITY).toBe(18);
    expect(KATANA_CATALOG_BUCKET_RATE_PER_SEC).toBeCloseTo(0.3);
  });

  it("live orders take ONE shared token exactly as before; catalog takes its 30% bucket then the shared bucket above the reserve", () => {
    const live = planKatanaTokenTakes("live-order", "priority");
    expect(live).toEqual([expect.objectContaining({ key: "katana:api", minTokensToTake: 1 })]);
    expect(live[0]!.retryAfterMs).toBeUndefined();
    expect(planKatanaTokenTakes("live-order", "bulk")).toEqual([
      expect.objectContaining({ key: "katana:api", minTokensToTake: 2 }),
    ]);
    const catalog = planKatanaTokenTakes("catalog-bg", "priority");
    expect(catalog.map((t) => [t.key, t.minTokensToTake])).toEqual([
      [KATANA_CATALOG_BUCKET_KEY, 1],
      ["katana:api", 43],
    ]);
    expect(catalog.every((t) => t.retryAfterMs === KATANA_CATALOG_RETRY_AFTER_MS)).toBe(true);
  });

  it("the budget lane is live-order by default and catalog-bg only inside runWithKatanaCatalogBudget", async () => {
    expect(resolveKatanaBudgetLane()).toBe("live-order");
    expect(await runCatalog(async () => resolveKatanaBudgetLane())).toBe("catalog-bg");
    expect(resolveKatanaBudgetLane()).toBe("live-order");
  });

  it("a starved catalog take raises a 429 with a Retry-After that runKatanaStep and reconcile both read", async () => {
    const nowMs = 1_800_000_000_000;
    const keys: string[] = [];
    const pacer = createKatanaSharedBucketPacer(
      { POSTGRES_URL: "postgres://fake" },
      {
        getDb: (() => fake.db) as never,
        now: () => nowMs,
        acquire: (async (opts: { key: string; onTimeout: (w: number) => Error }) => {
          keys.push(opts.key);
          if (opts.key === "katana:api") throw opts.onTimeout(30_000);
        }) as never,
      },
    );
    const err = await runCatalog(() => pacer()).catch((e: unknown) => e);
    expect(keys).toEqual([KATANA_CATALOG_BUCKET_KEY, "katana:api"]);
    expect(err).toBeInstanceOf(KatanaApiError);
    const k = err as KatanaApiError;
    expect(k.status).toBe(429);
    expect(k.rateLimitReset).toBe(Math.ceil((nowMs + KATANA_CATALOG_RETRY_AFTER_MS) / 1000));
    const wait = resolveKatanaRetryWaitMs(k.rateLimitReset, nowMs);
    expect(wait).toBeGreaterThanOrEqual(KATANA_CATALOG_RETRY_AFTER_MS);
    expect(wait).toBeLessThan(KATANA_CATALOG_RETRY_AFTER_MS + 2_000);
  });

  it("a starved LIVE take keeps the old behaviour (no Retry-After hint, one shared key)", async () => {
    const keys: string[] = [];
    const pacer = createKatanaSharedBucketPacer(
      { POSTGRES_URL: "postgres://fake" },
      {
        getDb: (() => fake.db) as never,
        acquire: (async (opts: { key: string; onTimeout: (w: number) => Error }) => {
          keys.push(opts.key);
          throw opts.onTimeout(5_000);
        }) as never,
      },
    );
    const err = (await pacer().catch((e: unknown) => e)) as KatanaApiError;
    expect(keys).toEqual(["katana:api"]);
    expect(err.status).toBe(429);
    expect(err.rateLimitReset).toBeUndefined();
  });
});

/* ── F6: Woo timeouts, freshness, FedEx guard ────────────────────────────── */

describe("F6 wooFetch timeouts", () => {
  it("uses 20s for reads and 45s for writes", () => {
    expect(WOO_FETCH_READ_TIMEOUT_MS).toBe(20_000);
    expect(WOO_FETCH_WRITE_TIMEOUT_MS).toBe(45_000);
    expect(wooFetchTimeoutMs(undefined)).toBe(20_000);
    expect(wooFetchTimeoutMs("GET")).toBe(20_000);
    for (const m of ["POST", "PUT", "PATCH", "DELETE"]) expect(wooFetchTimeoutMs(m)).toBe(45_000);
  });

  it("passes an AbortSignal.timeout and maps a timeout to a 504 WooCommerceApiError", () => {
    const woo = src("src/lib/woocommerce-catalog.ts");
    expect(woo).toMatch(/signal: AbortSignal\.timeout\(timeoutMs\)/);
    expect(woo).toMatch(/TimeoutError[\s\S]{0,500}504/);
    const v3 = src("src/server/woocommerce/woo-catalog-sync.ts");
    expect(v3).toMatch(/wooFetchTimeoutMs\(options\.method\)/);
    expect(v3).toMatch(/signal: AbortSignal\.timeout\(timeoutMs\)/);
  });
});

describe("F6 hub sync freshness aligned to the 180m Katana cron", () => {
  const now = Date.UTC(2026, 11, 23, 18, 0, 0);
  const ago = (min: number) => new Date(now - min * 60_000).toISOString();

  it("thresholds are 195m and 375m", () => {
    expect(KATANA_SYNC_CRON_MINUTES).toBe(180);
    expect(HUB_SYNC_FRESH_MS).toBe(195 * 60_000);
    expect(HUB_SYNC_STALE_MS).toBe(375 * 60_000);
  });

  it("<=195m green, 195–375m amber, >375m red", () => {
    expect(resolveHubSyncBadge(ago(179), now).tone).toBe("green");
    expect(resolveHubSyncBadge(ago(195), now).tone).toBe("green");
    expect(resolveHubSyncBadge(ago(196), now).tone).toBe("amber");
    expect(resolveHubSyncBadge(ago(375), now).tone).toBe("amber");
    expect(resolveHubSyncBadge(ago(376), now).tone).toBe("red");
  });

  it("a sync error is red even when the timestamp is fresh", () => {
    const badge = resolveHubSyncBadge(ago(5), now, { syncError: "Katana 503" });
    expect(badge.tone).toBe("red");
    expect(badge.showRefreshButton).toBe(true);
    expect(resolveHubSyncBadge(ago(5), now, { syncError: "  " }).tone).toBe("green");
  });
});

describe("F6 FedEx Freight honours DISABLE_EXTERNAL_OAUTH_REFRESH=1", () => {
  const ENV = {
    FEDEX_FREIGHT_CLIENT_ID: "client-id-123",
    FEDEX_FREIGHT_CLIENT_SECRET: "client-secret-xyz",
    FEDEX_FREIGHT_API_BASE: "https://rates.example.test",
    FEDEX_FREIGHT_ACCOUNT_NUMBER: "123456789",
  };
  const INPUT = {
    originZip: "85260",
    destZip: "90005",
    destCity: "Los Angeles",
    destState: "CA",
    items: [{ weightLb: 300, lengthIn: 48, widthIn: 40, heightIn: 36, freightClass: "175" }],
  };

  beforeEach(() => resetFedExTokenCache());

  it("reads only the exact value 1", () => {
    expect(externalOAuthRefreshDisabled({ DISABLE_EXTERNAL_OAUTH_REFRESH: "1" })).toBe(true);
    expect(externalOAuthRefreshDisabled({ DISABLE_EXTERNAL_OAUTH_REFRESH: "0" })).toBe(false);
    expect(externalOAuthRefreshDisabled({})).toBe(false);
  });

  it("refuses before any request reaches the FedEx auth host", async () => {
    const calls: Array<{ url: string; method: string }> = [];
    const doFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), method: String(init?.method ?? "GET") });
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    const err = await getFedExFreightRates(INPUT, {
      fetch: doFetch,
      env: { ...ENV, DISABLE_EXTERNAL_OAUTH_REFRESH: "1" },
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FedExFreightError);
    expect((err as FedExFreightError).code).toBe("NOT_CONFIGURED");
    expect(calls.filter((c) => c.url === FEDEX_FREIGHT_SANDBOX_AUTH_URL || c.method === "POST")).toEqual([]);
  });
});

/* ── F7: GHL exact match, rate-limit pause, gated Opportunity status ─────── */

describe("F7 WOO-# exact order match", () => {
  it("WOO-#123 never matches WOO-#1234 (the :684 substring bug)", () => {
    expect(ecomOpportunityNameHasOrderToken("WOO-#1234 — Jane Doe", "123")).toBe(false);
    expect(ecomOpportunityNameHasOrderToken("WOO-#123 — Jane Doe", "123")).toBe(true);
    expect(ecomOpportunityNameHasOrderToken("woo-#123", 123)).toBe(true);
    expect(ecomOpportunityNameHasOrderToken("Order (WOO-#123)", "123")).toBe(true);
    expect(ecomOpportunityNameHasOrderToken("XWOO-#123", "123")).toBe(false);
    expect(ecomOpportunityNameHasOrderToken("WOO-#123A", "123")).toBe(false);
    expect(ecomOpportunityNameHasOrderToken("WOO-#123", "")).toBe(false);
  });

  it("findExistingEcomOpportunity picks the exact order, not a longer id", () => {
    const opps = [
      { id: "o-1234", name: "WOO-#1234 — A", pipelineId: "P" },
      { id: "o-123", name: "WOO-#123 — B", pipelineId: "P" },
    ];
    expect(findExistingEcomOpportunity(opps as never, "P", "123")?.id).toBe("o-123");
    expect(findExistingEcomOpportunity(opps.slice(0, 1) as never, "P", "123")).toBeNull();
  });
});

describe("F7 GHL rate-limit pause", () => {
  const okWith = (remaining: number | null): GhlResult => ({
    ok: true,
    body: {},
    locationId: "L",
    ...(remaining == null ? {} : { rateLimitRemaining: remaining }),
  });

  it("parses X-RateLimit-Remaining", () => {
    expect(readGhlRateLimitRemaining(new Headers({ "x-ratelimit-remaining": "3" }))).toBe(3);
    expect(readGhlRateLimitRemaining(new Headers({}))).toBeNull();
    expect(readGhlRateLimitRemaining(new Headers({ "x-ratelimit-remaining": "abc" }))).toBeNull();
  });

  it("sleeps 10s only when remaining <= 3", async () => {
    const sleeps: number[] = [];
    const seq = [okWith(10), okWith(4), okWith(3), okWith(0), okWith(null), { ok: false, error: "x" } as GhlResult];
    const http = withGhlRateLimitPause(
      { get: async () => seq.shift()!, post: async () => okWith(1), put: async () => okWith(50) },
      async (ms) => {
        sleeps.push(ms);
      },
    );
    for (let i = 0; i < 6; i += 1) await http.get("/x");
    expect(sleeps).toEqual([GHL_RATE_LIMIT_PAUSE_MS, GHL_RATE_LIMIT_PAUSE_MS]);
    await http.post("/y", {});
    await http.put("/z", {});
    expect(sleeps).toHaveLength(3);
    expect(GHL_RATE_LIMIT_PAUSE_MS).toBe(10_000);
  });
});

describe("F7 Opportunity status message is gated (default log)", () => {
  it("defaults to log; only an explicit live routes", () => {
    expect(getGhlEcomStatusRouting({})).toBe("log");
    expect(getGhlEcomStatusRouting({ GHL_ECOM_STATUS_ROUTING: "LIVE " })).toBe("live");
    expect(getGhlEcomStatusRouting({ GHL_ECOM_STATUS_ROUTING: "on" })).toBe("log");
  });

  it("writes an Opportunity field_value only when live AND the field id is set", () => {
    expect(planEcomStatusMessageField({ env: {}, message: "Hi" })).toEqual({ write: false, reason: "routing_log" });
    expect(planEcomStatusMessageField({ env: { GHL_ECOM_STATUS_ROUTING: "live" }, message: "Hi" })).toEqual({
      write: false,
      reason: "field_unset",
    });
    expect(
      planEcomStatusMessageField({
        env: { GHL_ECOM_STATUS_ROUTING: "live", GHL_ECOM_CF_STATUS_MESSAGE: "hzzyfjRFmLvuna74Smwe" },
        message: "Hi",
      }),
    ).toEqual({ write: true, field: { id: "hzzyfjRFmLvuna74Smwe", field_value: "Hi" } });
    expect(planEcomStatusMessageField({ env: { GHL_ECOM_STATUS_ROUTING: "live" }, message: " " })).toEqual({
      write: false,
      reason: "no_message",
    });
  });

  it("woo-order.ts is untouched by F7 (no status-routing reference)", () => {
    expect(src("src/inngest/woo-order.ts")).not.toMatch(/GHL_ECOM_STATUS_ROUTING/);
  });

  it("reads Opportunity custom-field text from field_value / fieldValue / value", () => {
    const opp = parseOpportunity({
      id: "opp-1",
      name: "WOO-#123 — A",
      customFields: [{ id: "hzzyfjRFmLvuna74Smwe", fieldValue: "Hi there" }],
    });
    expect(readGhlOpportunityCustomFieldValue(opp, "hzzyfjRFmLvuna74Smwe")).toBe("Hi there");
    expect(opportunityStatusFieldUnchanged("Hi there", "Hi there")).toBe(true);
    expect(opportunityStatusFieldUnchanged("Hi there", "Hi there!")).toBe(false);
  });

  it.each(["fieldValue", "fieldValueString", "field_value", "value"] as const)(
    "reads the GHL v2 read shape %s (trimmed) for the unchanged skip",
    (key) => {
      const opp = parseOpportunity({
        id: "opp-1",
        name: "WOO-#123 — A",
        customFields: [{ id: "cf-status-1", [key]: "  Status: Delivered  " }],
      });
      expect(readGhlOpportunityCustomFieldValue(opp, "cf-status-1")).toBe("Status: Delivered");
      expect(
        opportunityStatusFieldUnchanged(
          readGhlOpportunityCustomFieldValue(opp, "cf-status-1"),
          "Status: Delivered\n",
        ),
      ).toBe(true);
    },
  );

  it("prefers fieldValue, then fieldValueString, then field_value, then value", () => {
    const opp = parseOpportunity({
      id: "opp-1",
      name: "WOO-#123 — A",
      customFields: [
        { id: "a", fieldValueString: "second", field_value: "third", value: "fourth" },
        { id: "b", field_value: "third", value: "fourth" },
        { id: "c", fieldValue: "first", fieldValueString: "second" },
        { id: "d", fieldValue: ["multi"], fieldValueString: "fallback" },
      ],
    });
    expect(readGhlOpportunityCustomFieldValue(opp, "a")).toBe("second");
    expect(readGhlOpportunityCustomFieldValue(opp, "b")).toBe("third");
    expect(readGhlOpportunityCustomFieldValue(opp, "c")).toBe("first");
    expect(readGhlOpportunityCustomFieldValue(opp, "d")).toBe("fallback");
  });

  it("paid-order upsert skips an unchanged status field read via fieldValueString", async () => {
    vi.stubEnv("GHL_PRIVATE_INTEGRATION_TOKEN", "tok");
    vi.stubEnv("GHL_LOCATION_ID", "L");
    try {
      const message = buildEcomOrderPaidStatusMessage({ wooOrderId: "123", customerName: "Pat" });
      const existing = parseOpportunity({
        id: "opp-123",
        name: "WOO-#123 — Pat",
        pipelineId: "P",
        customFields: [{ id: "cf-status-1", fieldValueString: message }],
      });
      const put = vi.fn(async (_path: string, _body: unknown) => ({
        ok: true as const,
        body: {},
        locationId: "L",
      }));
      const http = {
        get: vi.fn(async () => ({ ok: true as const, body: {}, locationId: "L" })),
        post: vi.fn(async () => ({ ok: true as const, body: {}, locationId: "L" })),
        put,
      };
      const env = {
        GHL_ECOM_PIPELINE_ID: "P",
        GHL_ECOM_STAGE_ID_ORDER_PAID: "S-paid",
        GHL_ECOM_STATUS_ROUTING: "live",
        GHL_ECOM_CF_STATUS_MESSAGE: "cf-status-1",
      };
      const res = await upsertGhlEcommerceOpportunity({
        existingOpportunityId: "opp-123",
        existingOpportunityStageId: "S-paid",
        contactId: "c1",
        title: "WOO-#123 — Pat",
        monetaryValue: 100,
        wooOrderId: "123",
        statusMessage: message,
        existingStatusFieldValue: readGhlOpportunityCustomFieldValue(existing, "cf-status-1"),
        http,
        env,
      });
      expect(res.statusFieldSkipReason).toBe("unchanged");
      const payload = put.mock.calls[0]?.[1] as { customFields?: Array<{ id: string }> };
      expect((payload.customFields ?? []).some((f) => f.id === "cf-status-1")).toBe(false);

      put.mockClear();
      const changed = await upsertGhlEcommerceOpportunity({
        existingOpportunityId: "opp-123",
        existingOpportunityStageId: "S-paid",
        contactId: "c1",
        title: "WOO-#123 — Pat",
        monetaryValue: 100,
        wooOrderId: "123",
        statusMessage: message,
        existingStatusFieldValue: "older text",
        http,
        env,
      });
      expect(changed.statusFieldSkipReason).toBeNull();
      const payload2 = put.mock.calls[0]?.[1] as { customFields?: Array<{ id: string; field_value: string }> };
      expect(payload2.customFields?.find((f) => f.id === "cf-status-1")?.field_value).toBe(message);
      expect(put.mock.calls.every((c) => String(c[0]).startsWith("/opportunities/"))).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("status-message live routing never writes Opportunity custom fields onto /contacts/", () => {
    const mod = src("src/server/ghl/ecom-status-message.ts");
    expect(mod).not.toMatch(/http\.put\(`\/contacts\//);
    expect(mod).toContain("findExistingEcomOpportunity");
    expect(mod).toContain("withGhlRateLimitPause");
    const route = src("src/app/api/embed/orders/status-message/route.ts");
    expect(route).toContain("mirror.woo_order_id");
    expect(route).toContain("opportunityLookupContactId: String(mirror.ghl_contact_id");
  });

  it("null-mirror fallback uses exact WOO-# matching and skips an unchanged status PUT", async () => {
    const composedNeedle = "WOO-#123";
    const get = vi.fn(async (path: string) => {
      if (path.includes("/opportunities/search")) {
        return {
          ok: true as const,
          body: {
            opportunities: [
              {
                id: "opp-1234",
                name: "WOO-#1234 — Longer",
                pipelineId: "P",
                customFields: [{ id: "cf-status-1", value: "stale" }],
              },
              {
                id: "opp-123",
                name: "WOO-#123 — Exact",
                pipelineId: "P",
                customFields: [{ id: "cf-status-1", value: "PLACEHOLDER" }],
              },
            ],
          },
          locationId: "L",
        };
      }
      return { ok: true as const, body: {}, locationId: "L" };
    });
    const post = vi.fn(async () => ({ ok: true as const, body: {}, locationId: "L" }));
    const put = vi.fn(async (_path: string, _body: unknown) => ({
      ok: true as const,
      body: {},
      locationId: "L",
    }));
    const first = await sendEcomStatusMessage(
      {
        wooOrderId: "123",
        contactId: "c1",
        opportunityId: null,
        opportunityLookupContactId: "c1",
        ecommerceStage: "delivered",
        fulfillmentMode: "FACTORY_DELIVERY_TEAM",
        confirmed: true,
      },
      {
        getMode: () => "live",
        http: { get, post, put },
        env: {
          GHL_ECOM_CF_STATUS_MESSAGE: "cf-status-1",
          GHL_ECOM_STATUS_ROUTING: "live",
          GHL_ECOM_PIPELINE_ID: "P",
        },
        locationId: "L",
      },
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.composed.plainText).toContain(composedNeedle);
    expect(put.mock.calls[0]?.[0]).toBe("/opportunities/opp-123");

    put.mockClear();
    get.mockImplementation(async (path: string) => {
      if (path.includes("/opportunities/search")) {
        return {
          ok: true as const,
          body: {
            opportunities: [
              {
                id: "opp-123",
                name: "WOO-#123 — Exact",
                pipelineId: "P",
                customFields: [{ id: "cf-status-1", value: first.composed.plainText }],
              },
            ],
          },
          locationId: "L",
        };
      }
      return { ok: true as const, body: {}, locationId: "L" };
    });
    const second = await sendEcomStatusMessage(
      {
        wooOrderId: "123",
        contactId: "c1",
        opportunityId: null,
        opportunityLookupContactId: "c1",
        ecommerceStage: "delivered",
        fulfillmentMode: "FACTORY_DELIVERY_TEAM",
        confirmed: true,
      },
      {
        getMode: () => "live",
        http: { get, post, put },
        env: {
          GHL_ECOM_CF_STATUS_MESSAGE: "cf-status-1",
          GHL_ECOM_STATUS_ROUTING: "live",
          GHL_ECOM_PIPELINE_ID: "P",
        },
        locationId: "L",
      },
    );
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.customFieldSkipReason).toBe("unchanged");
    expect(put).not.toHaveBeenCalled();
  });
});

/* ── 0095 migration ──────────────────────────────────────────────────────── */

describe("0095 security grants + staff OTP columns", () => {
  const sql = src("src/server/db/migrations/0095_security_grants_and_staff_otp.sql");
  const TABLES = [
    "hub_staff_members",
    "hub_staff_otp_challenges",
    "sentinel_scan_runs",
    "sentinel_issues",
    "sentinel_suppressions",
    "family_comments",
    "liz_audit_events",
    "showroom_stock_photos",
    "woo_media_attachment_map",
  ];

  it("is additive only", () => {
    expect(sql).not.toMatch(/\bDROP\s+(TABLE|COLUMN)\b|\bTRUNCATE\b|\bDELETE\s+FROM\b|\bRENAME\b|ALTER\s+COLUMN/i);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS "code_digest_alg" text DEFAULT 'sha256' NOT NULL/);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS "request_ip_hmac" text/);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS "delivery_provider" text/);
  });

  it("enables RLS on and revokes PUBLIC / anon / authenticated from all 9 tables", () => {
    for (const t of TABLES) {
      expect(sql).toContain(`ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY;`);
    }
    // `TABLE\s`, not `TABLES`: the default-privileges revokes below are checked separately.
    const revokes = sql.match(/REVOKE ALL ON TABLE\s([\s\S]*?)FROM (PUBLIC|anon, authenticated);/g) ?? [];
    expect(revokes).toHaveLength(2);
    for (const r of revokes) for (const t of TABLES) expect(r).toContain(`"${t}"`);
  });

  it("closes default privileges for future owner-created tables (PUBLIC never skipped by a missing role)", () => {
    const normalized = sql.replace(/\r\n/g, "\n");
    // PUBLIC on its own, unguarded: it always exists.
    expect(normalized).toContain(
      "ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public\n  REVOKE ALL ON TABLES FROM PUBLIC;--> statement-breakpoint",
    );
    // anon / authenticated inside the undefined_object guard.
    expect(normalized).toMatch(
      /DO \$\$ BEGIN\n  ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public\n    REVOKE ALL ON TABLES FROM anon, authenticated;\nEXCEPTION\n  WHEN undefined_object THEN NULL;\nEND \$\$;/,
    );
    expect(normalized).not.toMatch(/FROM PUBLIC, anon, authenticated/);
  });

  it("is journaled right after 0094 and schema.ts matches the new columns", () => {
    const journal = JSON.parse(src("src/server/db/migrations/meta/_journal.json")) as {
      entries: Array<{ idx: number; when: number; tag: string }>;
    };
    const at = journal.entries.findIndex((e) => e.tag === "0095_security_grants_and_staff_otp");
    expect(at).toBeGreaterThan(0);
    const entry = journal.entries[at]!;
    const prev = journal.entries[at - 1]!;
    expect(prev.tag).toBe("0094_woo_media_attachment_map");
    // Pinned by tag (findIndex), so later 0097+ entries never break this phase invariant.
    expect(entry.idx).toBe(97);
    expect(entry.idx).toBe(prev.idx + 1);
    expect(entry.when).toBeGreaterThan(prev.when);
    const schema = src("src/server/db/schema.ts");
    expect(schema).toMatch(/code_digest_alg: text\("code_digest_alg"\)/);
    expect(schema).toMatch(/request_ip_hmac: text\("request_ip_hmac"\)/);
    expect(schema).toMatch(/delivery_provider: text\("delivery_provider"\)/);
  });
});

/* ── Standalone staff e-mail OTP ─────────────────────────────────────────── */

const SECRET_ENV = {
  ENABLE_STANDALONE_EMAIL_OTP: "1",
  PIM_SESSION_SECRET: "phase1-test-pim-session-secret-0123456789abcdef",
};
const STAFF = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "kian@ccpatio.com",
  display_name: "Kian",
  role: "exec_admin",
  phone: null,
  ghl_user_id: null,
  is_active: true,
};

describe("standalone e-mail OTP", () => {
  it("is off unless ENABLE_STANDALONE_EMAIL_OTP=1, and fails closed without PIM_SESSION_SECRET", async () => {
    expect(isStandaloneEmailOtpEnabled({})).toBe(false);
    expect((await requestStandaloneStaffOtp({ email: STAFF.email, ip: "1.2.3.4" }, { env: {} })).outcome).toBe(
      "disabled",
    );
    expect(
      (
        await requestStandaloneStaffOtp(
          { email: STAFF.email, ip: "1.2.3.4" },
          { env: { ENABLE_STANDALONE_EMAIL_OTP: "1", GHL_EMBED_SECRET: "embed-key-must-not-be-used" } },
        )
      ).outcome,
    ).toBe("not_configured");
    expect(resolveStandaloneOtpKeys({ GHL_EMBED_SECRET: "x" })).toBeNull();
  });

  it("never reads GHL_EMBED_SECRET", () => {
    const auth = src("src/server/staff/staff-auth.ts");
    const standalone = auth.slice(auth.indexOf("Phase 1: standalone staff e-mail OTP"));
    expect(standalone).not.toMatch(/env\.GHL_EMBED_SECRET|getGhlEmbedSecret|embedKeyIsValid/);
    expect(src("src/app/api/auth/otp/[action]/route.ts")).not.toMatch(/GHL_EMBED_SECRET|getGhlEmbedSecret|embedKeyIsValid/);
  });

  it("uses an HKDF-keyed HMAC bound to the email, not a bare sha256", () => {
    const keys = resolveStandaloneOtpKeys(SECRET_ENV)!;
    const d = standaloneOtpDigest(keys, STAFF.email, "123456");
    expect(d).toMatch(/^[0-9a-f]{64}$/);
    expect(standaloneOtpDigest(keys, "other@ccpatio.com", "123456")).not.toBe(d);
    expect(d).not.toBe(createHash("sha256").update("123456").digest("hex"));
  });

  it("sends via Resend first and records a keyed challenge (channel Email)", async () => {
    fake.state.queue = [[STAFF], [{ n: 0 }], [{ id: "chal-1" }], []];
    const resend = vi.fn(async () => ({ ok: true as const }));
    const ghlEmail = vi.fn(async () => ({ ok: true as const }));
    const out = await requestStandaloneStaffOtp(
      { email: "Kian@CCPatio.com", ip: "203.0.113.9" },
      { env: SECRET_ENV, resend, ghlEmail, takeIpToken: async () => true },
    );
    expect(out).toEqual({ outcome: "sent", provider: "resend" });
    expect(resend).toHaveBeenCalledTimes(1);
    expect(ghlEmail).not.toHaveBeenCalled();
    const insert = fake.state.ops.find((o) => o.kind === "insert")!;
    expect(insert.values).toMatchObject({
      channel: "Email",
      code_digest_alg: "hkdf-hmac-sha256",
      request_ip_hmac: standaloneOtpIpHmac(resolveStandaloneOtpKeys(SECRET_ENV)!, "203.0.113.9"),
    });
    expect(String(insert.values?.request_ip_hmac)).not.toContain("203.0.113.9");
    expect(fake.state.ops.find((o) => o.kind === "update")?.set).toEqual({ delivery_provider: "resend" });
  });

  it("falls back to server-side GHL e-mail when Resend fails or is unset", async () => {
    fake.state.queue = [[STAFF], [{ n: 0 }], [{ id: "chal-2" }], []];
    const ghlEmail = vi.fn(async () => ({ ok: true as const }));
    const out = await requestStandaloneStaffOtp(
      { email: STAFF.email, ip: "1.1.1.1" },
      { env: SECRET_ENV, resend: async () => ({ ok: false, error: "Resend returned 500" }), ghlEmail, takeIpToken: async () => true },
    );
    expect(out).toEqual({ outcome: "sent", provider: "ghl" });
    expect(ghlEmail).toHaveBeenCalledWith(expect.objectContaining({ email: STAFF.email }));
  });

  it("limits 3 per email per 15m and 10 per IP per 15m", async () => {
    fake.state.queue = [[STAFF], [{ n: 3 }]];
    const resend = vi.fn(async () => ({ ok: true as const }));
    expect(
      (await requestStandaloneStaffOtp({ email: STAFF.email, ip: "1.1.1.1" }, { env: SECRET_ENV, resend, takeIpToken: async () => true }))
        .outcome,
    ).toBe("email_limited");
    const capacities: number[] = [];
    expect(
      (
        await requestStandaloneStaffOtp(
          { email: STAFF.email, ip: "1.1.1.1" },
          { env: SECRET_ENV, resend, takeIpToken: async (_k, cap) => (capacities.push(cap), false) },
        )
      ).outcome,
    ).toBe("ip_limited");
    expect(capacities).toEqual([10]);
    expect(resend).not.toHaveBeenCalled();
  });

  it("voids the challenge when no provider delivers", async () => {
    fake.state.queue = [[STAFF], [{ n: 0 }], [{ id: "chal-3" }], []];
    const out = await requestStandaloneStaffOtp(
      { email: STAFF.email, ip: "1.1.1.1" },
      { env: SECRET_ENV, resend: null, ghlEmail: async () => ({ ok: false, error: "down" }), takeIpToken: async () => true },
    );
    expect(out.outcome).toBe("delivery_failed");
    expect(fake.state.ops.find((o) => o.kind === "update")?.set).toHaveProperty("consumed_at");
  });

  it("verify: right code mints a session; wrong code bumps attempts; expired is refused", async () => {
    vi.stubEnv("PIM_SESSION_SECRET", SECRET_ENV.PIM_SESSION_SECRET);
    const keys = resolveStandaloneOtpKeys(SECRET_ENV)!;
    const challenge = {
      id: "chal-9",
      code_sha256: standaloneOtpDigest(keys, STAFF.email, "482913"),
      expires_at: new Date(Date.now() + 5 * 60_000),
      attempts: 0,
    };
    const deps = { env: SECRET_ENV, takeIpToken: async () => true };

    fake.state.queue = [[STAFF], [challenge], []];
    const wrong = await verifyStandaloneStaffOtp({ email: STAFF.email, code: "000000", ip: "1.1.1.1" }, deps);
    expect(wrong).toMatchObject({ ok: false, status: 401 });
    // Atomic SQL increment capped at the 0086 CHECK ceiling, not a read-modify-write number.
    const bump = fake.state.ops.find((o) => o.kind === "update")?.set as Record<string, unknown>;
    expect(Object.keys(bump)).toEqual(["attempts"]);
    expect(typeof bump.attempts).toBe("object");
    const chunks = ((bump.attempts as { queryChunks?: unknown[] }).queryChunks ?? [])
      .flatMap((c) => {
        const v = (c as { value?: unknown }).value;
        return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
      })
      .join("");
    expect(chunks).toContain("least(");
    expect(chunks).toContain(" + 1, ");

    fake.state.queue = [[STAFF], [{ ...challenge, expires_at: new Date(Date.now() - 1000) }]];
    expect(await verifyStandaloneStaffOtp({ email: STAFF.email, code: "482913", ip: "1.1.1.1" }, deps)).toMatchObject({
      ok: false,
      status: 401,
    });

    fake.state.queue = [[STAFF], [challenge], [{ id: "chal-9" }]];
    const ok = await verifyStandaloneStaffOtp({ email: STAFF.email, code: "482913", ip: "1.1.1.1" }, deps);
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.claims.email).toBe(STAFF.email);

    // Lost the single-use race → refused.
    fake.state.queue = [[STAFF], [challenge], []];
    expect((await verifyStandaloneStaffOtp({ email: STAFF.email, code: "482913", ip: "1.1.1.1" }, deps)).ok).toBe(false);
  });

  it("STAFF_OTP_EMAIL_PROVIDER: auto (default) / resend (no GHL fallback) / ghl (skip Resend)", async () => {
    expect(resolveStandaloneOtpProviderMode({})).toBe("auto");
    expect(resolveStandaloneOtpProviderMode({ STAFF_OTP_EMAIL_PROVIDER: " GHL " })).toBe("ghl");
    expect(resolveStandaloneOtpProviderMode({ STAFF_OTP_EMAIL_PROVIDER: "bogus" })).toBe("auto");

    const resend = vi.fn(async () => ({ ok: true as const }));
    const ghlEmail = vi.fn(async () => ({ ok: true as const }));
    fake.state.queue = [[STAFF], [{ n: 0 }], [{ id: "chal-g" }], []];
    expect(
      await requestStandaloneStaffOtp(
        { email: STAFF.email, ip: "1.1.1.1" },
        { env: { ...SECRET_ENV, STAFF_OTP_EMAIL_PROVIDER: "ghl" }, resend, ghlEmail, takeIpToken: async () => true },
      ),
    ).toEqual({ outcome: "sent", provider: "ghl" });
    expect(resend).not.toHaveBeenCalled();

    fake.state.queue = [[STAFF], [{ n: 0 }], [{ id: "chal-r" }], []];
    const out = await requestStandaloneStaffOtp(
      { email: STAFF.email, ip: "1.1.1.1" },
      {
        env: { ...SECRET_ENV, STAFF_OTP_EMAIL_PROVIDER: "resend" },
        resend: async () => ({ ok: false, error: "Resend returned 500" }),
        ghlEmail,
        takeIpToken: async () => true,
      },
    );
    expect(out.outcome).toBe("delivery_failed");
    expect(ghlEmail).toHaveBeenCalledTimes(1); // only the earlier `ghl` run
  });

  it("pre-0095 database: standalone request is schema_pending (generic 200), verify is 503", async () => {
    const missingColumn = Object.assign(new Error('column "code_digest_alg" does not exist'), { code: "42703" });
    const wrapped = Object.assign(new Error("Failed query"), { cause: missingColumn });
    expect(isUndefinedColumnError(missingColumn)).toBe(true);
    expect(isUndefinedColumnError(wrapped)).toBe(true);
    expect(isUndefinedColumnError(new Error("boom"))).toBe(false);

    const resend = vi.fn(async () => ({ ok: true as const }));
    fake.state.queue = [[STAFF], [{ n: 0 }], wrapped];
    expect(
      (await requestStandaloneStaffOtp({ email: STAFF.email, ip: "1.1.1.1" }, { env: SECRET_ENV, resend, takeIpToken: async () => true }))
        .outcome,
    ).toBe("schema_pending");
    expect(resend).not.toHaveBeenCalled();

    fake.state.queue = [[STAFF], wrapped];
    expect(
      await verifyStandaloneStaffOtp({ email: STAFF.email, code: "123456", ip: "1.1.1.1" }, { env: SECRET_ENV, takeIpToken: async () => true }),
    ).toMatchObject({ ok: false, status: 503 });

    // A non-schema DB error still propagates (no silent swallow).
    fake.state.queue = [[STAFF], new Error("connection reset")];
    await expect(
      verifyStandaloneStaffOtp({ email: STAFF.email, code: "123456", ip: "1.1.1.1" }, { env: SECRET_ENV, takeIpToken: async () => true }),
    ).rejects.toThrow("connection reset");
  });

  it("pre-0095 database: the live GHL-embed verify falls back to the 0086 columns and still signs in", async () => {
    vi.stubEnv("PIM_SESSION_SECRET", SECRET_ENV.PIM_SESSION_SECRET);
    const missingColumn = Object.assign(new Error('column "code_digest_alg" does not exist'), { code: "42703" });
    const legacy = {
      id: "legacy-1",
      code_sha256: createHash("sha256").update("654321").digest("hex"),
      expires_at: new Date(Date.now() + 5 * 60_000),
      attempts: 0,
    };
    fake.state.queue = [[STAFF], missingColumn, [legacy], []];
    const out = await verifyStaffOtp({ email: STAFF.email, code: "654321" });
    expect(out.ok).toBe(true);
    expect(fake.state.ops.filter((o) => o.kind === "select")).toHaveLength(3);

    // And the legacy insert has a raw 0086-column fallback.
    const auth = src("src/server/staff/staff-auth.ts");
    expect(auth).toMatch(
      /insert into hub_staff_otp_challenges \(staff_id, code_sha256, channel, expires_at, attempts\)/,
    );
  });

  it("request route never answers faster than the 1.5s floor (roster hit and miss look alike)", async () => {
    expect(STANDALONE_OTP_REQUEST_FLOOR_MS).toBe(1_500);
    const slept: number[] = [];
    const sleep = async (ms: number) => void slept.push(ms);
    await padToStandaloneOtpFloor(1_000, { now: () => 1_200, sleep });
    await padToStandaloneOtpFloor(1_000, { now: () => 4_000, sleep });
    expect(slept).toEqual([1_300]);
    expect(src("src/app/api/auth/otp/[action]/route.ts")).toContain("await padToStandaloneOtpFloor(startedAtMs);");
  });

  it("route: 404 when off, generic 200 for an unknown email, unknown action 404", async () => {
    const post = (action: string, body: unknown) =>
      otpPost(
        new Request(`https://hub.ccpatio.com/api/auth/otp/${action}`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.7" },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ action }) },
      );
    expect((await post("request", { email: STAFF.email })).status).toBe(404);

    vi.stubEnv("ENABLE_STANDALONE_EMAIL_OTP", "1");
    vi.stubEnv("PIM_SESSION_SECRET", SECRET_ENV.PIM_SESSION_SECRET);
    fake.state.queue = [[]]; // not on roster
    const res = await post("request", { email: "stranger@example.com" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ ok: true, message: STANDALONE_OTP_GENERIC_MESSAGE });
    expect((await post("nope", {})).status).toBe(404);
    const logout = await post("logout", {});
    expect(logout.status).toBe(200);
    const cleared = logout.headers.get("set-cookie") ?? "";
    expect(cleared).toContain(`${STANDALONE_STAFF_SESSION_COOKIE}=`);
    expect(cleared).toContain("Max-Age=0");
  });

  it("route verify: sets HttpOnly; Secure; SameSite=Lax ccpatio_m_session and returns the 30-day staff token JSON", async () => {
    vi.stubEnv("ENABLE_STANDALONE_EMAIL_OTP", "1");
    vi.stubEnv("PIM_SESSION_SECRET", SECRET_ENV.PIM_SESSION_SECRET);
    const keys = resolveStandaloneOtpKeys(SECRET_ENV)!;
    fake.state.queue = [
      [STAFF],
      [{ id: "c", code_sha256: standaloneOtpDigest(keys, STAFF.email, "111222"), expires_at: new Date(Date.now() + 60_000), attempts: 0 }],
      [{ id: "c" }],
    ];
    const res = await otpPost(
      new Request("https://hub.ccpatio.com/api/auth/otp/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: STAFF.email, code: "111222" }),
      }),
      { params: Promise.resolve({ action: "verify" }) },
    );
    expect(res.status).toBe(200);
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`${STANDALONE_STAFF_SESSION_COOKIE}=`);
    for (const part of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/", `Max-Age=${30 * 24 * 60 * 60}`]) {
      expect(cookie).toContain(part);
    }
    expect(cookie).not.toContain("SameSite=None");
    const body = (await res.json()) as { staffToken: string; staffTokenHeader: string; staff: { email: string } };
    expect(body.staffTokenHeader).toBe(STAFF_TOKEN_HEADER);
    expect(body.staffTokenHeader).toBe("x-ccpatio-staff-token");
    expect(body.staff.email).toBe(STAFF.email);

    // The first-party cookie is accepted as a staff session.
    fake.state.queue.push([{ email: STAFF.email, isActive: true }]);
    const claims = await resolveStaffSessionFromRequest(
      new Request("https://hub.ccpatio.com/x", {
        headers: { cookie: `${STANDALONE_STAFF_SESSION_COOKIE}=${encodeURIComponent(body.staffToken)}` },
      }),
    );
    expect(claims?.email).toBe(STAFF.email);
  });
});

/* ── 16px login inputs ───────────────────────────────────────────────────── */

describe("/ login inputs are >= 16px (no iOS focus zoom)", () => {
  it("both inputs force text-base over the unlayered 0.75rem .pim-input", () => {
    const form = src("src/app/LandingRegisterForm.tsx");
    expect(form.match(/className="pim-input w-full py-2\.5 text-base!"/g)).toHaveLength(2);
    expect(form).not.toMatch(/pim-input w-full py-2\.5 text-sm/);
  });
});

import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { NonRetriableError } from "inngest";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  makeClaimFake,
  makeHub,
  makeIncomingLogFake,
  VARIANT,
  wooLine,
  wooOrder,
} from "./helpers/woo-fakes";

/**
 * Wave 3B (PR #11): zero-DDL order-saga claim + paid fingerprint, Packet 2.2 reversal matrix,
 * Look-Ahead 3.3 deposit decoupling, 3.4 integer-cent tax hard-block, 3.2 Triple-Lock pull
 * reconciler watermark + fail-safe, anti-flap webhook breaker, GHL pipeline hard assert.
 * The claim SQL runs on a real PostgreSQL engine (PGlite); everything else is in-memory.
 */
const SECRET = "wave3b-secret";

const h = vi.hoisted(() => ({
  send: vi.fn(),
  alert: vi.fn(),
  sagaGet: vi.fn(),
  quarantineOnce: vi.fn(),
  resolvePending: vi.fn(),
  log: null as unknown as ReturnType<
    typeof import("./helpers/woo-fakes").makeIncomingLogFake
  >,
  hub: null as unknown as ReturnType<
    typeof import("./helpers/woo-fakes").makeHub
  >,
  claims: null as unknown as ReturnType<
    typeof import("./helpers/woo-fakes").makeClaimFake
  >,
}));

vi.mock("@/server/woocommerce/order-saga-claim", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/server/woocommerce/order-saga-claim")
  >()),
  claimWooOrderSaga: (input: Parameters<typeof h.claims.claim>[0]) =>
    h.claims.claim(input),
  claimWooReversal: (input: Parameters<typeof h.claims.claimReversal>[0]) =>
    h.claims.claimReversal(input),
  markWooClaimEnqueued: (id: string) => h.claims.markEnqueued(id),
  markWooReversalEnqueued: (key: string) => h.claims.markReversalEnqueued(key),
}));
vi.mock("@/inngest/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/inngest/client")>();
  return {
    inngest: {
      send: h.send,
      createFunction: actual.inngest.createFunction.bind(actual.inngest),
    },
  };
});
vi.mock("@/server/alerts/oh-crap", () => ({ sendOhCrapAlert: h.alert }));
vi.mock("@/server/sre/saga-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/sre/saga-store")>()),
  sagaStore: { get: h.sagaGet },
}));
vi.mock("@/server/webhooks/incoming-log", () => ({
  insertIncomingWebhookOnce: (input: Parameters<typeof h.log.insertOnce>[0]) =>
    h.log.insertOnce(input),
  updateIncomingWebhookStatus: (key: string, status: "processed" | "failed") =>
    h.log.updateStatus(key, status),
  getIncomingWebhook: (key: string) => h.log.get(key),
  setIncomingWebhookPayload: (
    key: string,
    status: "received" | "processed" | "failed",
    payload: unknown,
  ) => h.log.set(key, status, payload),
}));
vi.mock("@/server/woocommerce/quarantine-store", () => ({
  quarantineOnce: h.quarantineOnce,
  resolvePendingReviewForOrder: h.resolvePending,
}));
vi.mock("@/server/woocommerce/sku-resolver", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/server/woocommerce/sku-resolver")
  >()),
  hubResolveDeps: () => h.hub,
}));

import { POST } from "@/app/api/webhooks/woocommerce/route";
import { inngestFunctions } from "@/inngest/functions";
import {
  assertGhlEcomPipelineIsolation,
  runWooGhlEcomUpsert,
} from "@/inngest/woo-ghl-ecom-upsert";
import {
  applySelectedAddonChoicesToSalesOrder,
  processWooOrderReversal,
  runWooOrderReversal,
  runWooOrderSaga,
  type WooReversalDeps,
  type WooSagaDeps,
  type WooSagaStep,
} from "@/inngest/woo-order";
import {
  runWebhookHealth,
  runWooPullReconciler,
  wooPullReconciler,
  type WooPullReconcilerDeps,
} from "@/inngest/woo-pull-reconciler";
import type { KatanaSalesOrderPayload } from "@/lib/katana";
import { KATANA_TENANT_CONCURRENCY } from "@/server/sre/katana-throttle";
import type { SagaStatusValue } from "@/server/sre/saga";
import type { SagaRunRow, SagaStore } from "@/server/sre/saga-store";
import { isBareCanvasFabricValue } from "@/server/woocommerce/finish-keys";
import type { WooOrderWebhook } from "@/server/woocommerce/ingress.schema";
import {
  extractSelectedAddonChoices,
  extractWooLineSpecs,
} from "@/server/woocommerce/line-specs";
import {
  katanaProductionState,
  planWooReversal,
  refundedLineItemIdsFromRefunds,
  SAFE_CANCEL_PREFIX,
  STOP_WORK_PREFIX,
  type KatanaProductionSnapshot,
} from "@/server/woocommerce/order-reversal";
import {
  classifyWooReversal,
  decideWooOrderClaim,
  lockIdForWooOrder,
  paidLineFingerprint,
  PRELAUNCH_TOMBSTONE_NOOP,
  wooFpCorrelationKey,
} from "@/server/woocommerce/order-saga-claim";
import {
  decideWebhookReenable,
  evaluateReconcileCandidate,
  HISTORICAL_PRELAUNCH_ORDER_DENYLIST,
  readCutoverWatermark,
  reconcilerScope,
  WOO_LIVE_MIN_ORDER_ID_DEFAULT,
  WOO_WEBHOOK_AUTO_REENABLED_ACTION,
  WOO_WEBHOOK_CIRCUIT_OPEN_ACTION,
} from "@/server/woocommerce/pull-reconciler-policy";
import {
  computeWooTaxCentsBalance,
  TaxPassthroughInvariantError,
  verifyWooTaxPassthrough,
} from "@/server/woocommerce/taxjar-passthrough";

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

beforeEach(() => {
  h.claims = makeClaimFake();
  h.log = makeIncomingLogFake();
  h.hub = makeHub();
  h.send.mockReset().mockResolvedValue({ ids: ["x"] });
  h.alert
    .mockReset()
    .mockResolvedValue({ ok: true, emailed: true, resolutionUrl: "http://x" });
  h.sagaGet.mockReset().mockResolvedValue(null);
  h.quarantineOnce.mockReset().mockResolvedValue("inserted");
  h.resolvePending.mockReset().mockResolvedValue(0);
  vi.stubEnv("WOOCOMMERCE_WEBHOOK_SECRET", SECRET);
  vi.stubEnv("ORDER_PIPELINE_MODE", "");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function post(order: unknown, delivery = "d-1", topic = "order.updated") {
  const body = JSON.stringify(order);
  return POST(
    new Request("http://localhost/api/webhooks/woocommerce", {
      method: "POST",
      body,
      headers: {
        "x-wc-webhook-signature": createHmac("sha256", SECRET)
          .update(body, "utf8")
          .digest("base64"),
        "x-wc-webhook-topic": topic,
        "x-wc-webhook-delivery-id": delivery,
      },
    }),
  );
}

// ---------------------------------------------------------------------------
// 1. Look-Ahead 3.1 claim on a REAL PostgreSQL engine
// ---------------------------------------------------------------------------

describe("Look-Ahead 3.1: xact-locked saga_runs claim (PGlite, real SQL)", () => {
  let pg: PGlite;
  let db: unknown;
  let actual: typeof import("@/server/woocommerce/order-saga-claim");

  beforeAll(async () => {
    actual = await vi.importActual<
      typeof import("@/server/woocommerce/order-saga-claim")
    >("@/server/woocommerce/order-saga-claim");
    pg = new PGlite();
    db = drizzle(pg);
    // Live column set of saga_runs (schema.ts) — zero new columns.
    await pg.exec(`
      CREATE TYPE saga_status AS ENUM ('PENDING','IN_PROGRESS','COMPLETED','COMPENSATING','COMPENSATED',
        'SAGA_FAILED_REQUIRES_MANUAL_INTERVENTION','AWAITING_DEPOSIT');
      CREATE TABLE saga_runs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        saga_type text NOT NULL,
        correlation_key text NOT NULL,
        status saga_status NOT NULL DEFAULT 'PENDING',
        current_step text,
        paid_at timestamptz,
        last_error text,
        release_requested_at timestamptz,
        release_source text,
        release_requested_by text,
        release_reason text,
        deposit_cents integer,
        deposit_ref text,
        deposit_recorded_at timestamptz,
        release_attempts integer,
        released_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX saga_runs_type_correlation_uidx ON saga_runs (saga_type, correlation_key);
    `);
  });

  afterAll(async () => {
    await pg.close();
  });

  async function rows(where = "true") {
    const res = await pg.query<{
      saga_type: string;
      correlation_key: string;
      status: string;
      current_step: string | null;
      last_error: string | null;
    }>(
      `SELECT saga_type, correlation_key, status, current_step, last_error FROM saga_runs WHERE ${where} ORDER BY saga_type, correlation_key`,
    );
    return res.rows;
  }

  it("first paid delivery claims fulfill + fp marker; 5 concurrent claims leave exactly one row each", async () => {
    const order = wooOrder({ id: 40001 });
    const fp16 = paidLineFingerprint(order).slice(0, 16);
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        actual.claimWooOrderSaga(
          { wooOrderId: 40001, fp16, live: false },
          db as never,
        ),
      ),
    );
    expect(results.every((r) => r.kind === "DISPATCH_PAID_ORDER")).toBe(true);
    expect(
      results.filter((r) => r.kind === "DISPATCH_PAID_ORDER" && r.insert),
    ).toHaveLength(5 - 4);
    expect(await rows("correlation_key LIKE 'woo:40001%'")).toEqual([
      {
        saga_type: "woo_order_fp",
        correlation_key: `woo:40001:${fp16}`,
        status: "COMPLETED",
        current_step: null,
        last_error: null,
      },
      {
        saga_type: "woo_order_fulfill",
        correlation_key: "woo:40001",
        status: "PENDING",
        current_step: "claimed",
        last_error: null,
      },
    ]);
  });

  it("non-live PENDING claims stay replayable; a confirmed LIVE claim dedupes; a changed paid line HOLDS", async () => {
    const order = wooOrder({ id: 40002 });
    const fp16 = paidLineFingerprint(order).slice(0, 16);
    expect(
      await actual.claimWooOrderSaga(
        { wooOrderId: 40002, fp16, live: false },
        db as never,
      ),
    ).toMatchObject({ kind: "DISPATCH_PAID_ORDER" });
    await pg.query(
      `UPDATE saga_runs SET current_step='enqueued' WHERE correlation_key='woo:40002' AND saga_type='woo_order_fulfill'`,
    );
    // log-mode replay after the live flip: same content is dispatched again and promoted to IN_PROGRESS.
    expect(
      await actual.claimWooOrderSaga(
        { wooOrderId: 40002, fp16, live: true },
        db as never,
      ),
    ).toEqual({ kind: "DISPATCH_PAID_ORDER", insert: false });
    expect(
      (
        await rows(
          "saga_type='woo_order_fulfill' AND correlation_key='woo:40002'",
        )
      )[0],
    ).toMatchObject({ status: "IN_PROGRESS", current_step: "claimed" });
    await pg.query(
      `UPDATE saga_runs SET current_step='enqueued' WHERE correlation_key='woo:40002' AND saga_type='woo_order_fulfill'`,
    );
    expect(
      await actual.claimWooOrderSaga(
        { wooOrderId: 40002, fp16, live: true },
        db as never,
      ),
    ).toEqual({
      kind: "DEDUPLICATED_NOOP",
      reason: "already_in_progress",
    });
    const edited = wooOrder({
      id: 40002,
      line_items: [wooLine({ quantity: 6 })],
    });
    const editedFp = paidLineFingerprint(edited).slice(0, 16);
    expect(editedFp).not.toBe(fp16);
    expect(
      await actual.claimWooOrderSaga(
        { wooOrderId: 40002, fp16: editedFp, live: true },
        db as never,
      ),
    ).toEqual({
      kind: "POST_PAYMENT_MUTATION_HOLD",
      knownFpKeys: [wooFpCorrelationKey(40002, fp16)],
    });
    // The hold never writes a second fingerprint marker.
    expect(
      await rows(
        "saga_type='woo_order_fp' AND correlation_key LIKE 'woo:40002:%'",
      ),
    ).toHaveLength(1);
  });

  it("PRELAUNCH_TOMBSTONE_NOOP rows win over everything (claim + reversal)", async () => {
    await pg.query(
      `INSERT INTO saga_runs (saga_type, correlation_key, status, current_step, last_error) VALUES ('woo_order_fulfill','woo:30736','COMPLETED','prelaunch_tombstone',$1)`,
      [PRELAUNCH_TOMBSTONE_NOOP],
    );
    expect(
      await actual.claimWooOrderSaga(
        { wooOrderId: 30736, fp16: "abc", live: true },
        db as never,
      ),
    ).toEqual({ kind: "TOMBSTONED_NOOP" });
    expect(
      await actual.claimWooReversal(
        { wooOrderId: 30736, reversalKey: "woo:30736:rev:x" },
        db as never,
      ),
    ).toEqual({
      dispatch: false,
      fulfillClaimed: false,
      tombstoned: true,
    });
    expect(await rows("correlation_key LIKE 'woo:30736%'")).toHaveLength(1);
  });

  it("reversal claim dispatches once per reversal key (re-sends only while unconfirmed)", async () => {
    const key = "woo:40001:rev:aaaaaaaaaaaa";
    expect(
      await actual.claimWooReversal(
        { wooOrderId: 40001, reversalKey: key },
        db as never,
      ),
    ).toEqual({ dispatch: true, fulfillClaimed: true });
    expect(
      await actual.claimWooReversal(
        { wooOrderId: 40001, reversalKey: key },
        db as never,
      ),
    ).toEqual({ dispatch: true, fulfillClaimed: true });
    await pg.query(
      `UPDATE saga_runs SET current_step='enqueued' WHERE correlation_key=$1`,
      [key],
    );
    expect(
      await actual.claimWooReversal(
        { wooOrderId: 40001, reversalKey: key },
        db as never,
      ),
    ).toEqual({ dispatch: false, fulfillClaimed: true });
  });

  it("the lock is TRANSACTION scoped (pg_advisory_xact_lock(77410, id)) on getMutexDb, never advisory-lock.ts", () => {
    const src = read("src/server/woocommerce/order-saga-claim.ts");
    expect(src).toContain(
      "pg_advisory_xact_lock(${WOO_LOCK_NS}::int, ${id}::int)",
    );
    expect(src).toContain("getMutexDb()");
    expect(src).not.toMatch(/pg_advisory_lock\(/);
    expect(src).not.toMatch(
      /from "@\/server\/db\/advisory-lock"|withAdvisoryLock/,
    );
    expect(src).not.toMatch(
      /saga_runs\.(?:external_id|fingerprint)|sagaRuns\./,
    );
    expect(read("src/server/db/advisory-lock.ts")).toMatch(
      /postgres\(url, \{ max: 1, prepare: false \}\)/,
    );
    expect(lockIdForWooOrder("30885")).toBe(30885);
    expect(() => lockIdForWooOrder("abc")).toThrow(/int4/);
    expect(() => lockIdForWooOrder(2 ** 31)).toThrow(/int4/);
  });
});

describe("claim decision + paid line fingerprint (pure)", () => {
  const fpKey = "woo:1:aaaa";
  it("an unconfirmed send re-dispatches the latest content instead of holding it", () => {
    expect(
      decideWooOrderClaim({
        fulfill: {
          status: "IN_PROGRESS",
          current_step: "claimed",
          last_error: null,
        },
        knownFpKeys: ["woo:1:bbbb"],
        fpKey,
      }),
    ).toEqual({ kind: "DISPATCH_PAID_ORDER", insert: false });
  });
  it("terminal failure needs an explicit replay; a reversed order never re-dispatches", () => {
    const failed = {
      status: "SAGA_FAILED_REQUIRES_MANUAL_INTERVENTION",
      current_step: "enqueued",
      last_error: "x",
    };
    expect(
      decideWooOrderClaim({ fulfill: failed, knownFpKeys: [fpKey], fpKey }),
    ).toMatchObject({ kind: "DEDUPLICATED_NOOP" });
    expect(
      decideWooOrderClaim({
        fulfill: failed,
        knownFpKeys: [fpKey],
        fpKey,
        isExplicitReplay: true,
      }),
    ).toMatchObject({
      kind: "DISPATCH_PAID_ORDER",
    });
    expect(
      decideWooOrderClaim({
        fulfill: {
          status: "COMPENSATED",
          current_step: "reversed",
          last_error: null,
        },
        knownFpKeys: [fpKey],
        fpKey,
      }),
    ).toEqual({ kind: "DEDUPLICATED_NOOP", reason: "reversed" });
  });
  it("fingerprint ignores line order and notes; changes on qty, line total, finish", () => {
    const a = wooLine({ id: 1, product_id: 7, total: "100.00" });
    const b = wooLine({
      id: 2,
      product_id: 8,
      sku: "FIN-TST-CHA-001",
      total: "50.00",
    });
    const base = paidLineFingerprint(wooOrder({ line_items: [a, b] }));
    expect(
      paidLineFingerprint(
        wooOrder({ line_items: [b, a], customer_note: "rush" }),
      ),
    ).toBe(base);
    expect(
      paidLineFingerprint(wooOrder({ line_items: [{ ...a, quantity: 3 }, b] })),
    ).not.toBe(base);
    expect(
      paidLineFingerprint(
        wooOrder({ line_items: [{ ...a, total: "99.99" }, b] }),
      ),
    ).not.toBe(base);
    expect(
      paidLineFingerprint(
        wooOrder({
          line_items: [
            { ...a, meta_data: [{ key: "fabric", value: "FAB-CAN-NAV" }] },
            b,
          ],
        }),
      ),
    ).not.toBe(base);
  });
});

// ---------------------------------------------------------------------------
// 2. Route: pending / on-hold / denylist / claim outcomes / partial refund
// ---------------------------------------------------------------------------

describe("route: Look-Ahead 3.1 ingress gates", () => {
  it("live redelivery after a confirmed claim is a 200 dedupe with no second send", async () => {
    vi.stubEnv("ORDER_PIPELINE_MODE", "live");
    expect((await post(wooOrder(), "d-a")).status).toBe(202);
    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.claims.fulfill.get("1042")).toMatchObject({
      status: "IN_PROGRESS",
      current_step: "enqueued",
    });
    // Woo redelivers the same delivery id (baseline decision: "redelivery").
    const res = await post(wooOrder(), "d-a");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      deduplicated: true,
      reason: "already_in_progress",
    });
    expect(h.send).toHaveBeenCalledTimes(1);
  });

  it("a paid-line fingerprint change after a confirmed claim is held as post_payment_edit (202, no send)", async () => {
    vi.stubEnv("ORDER_PIPELINE_MODE", "live");
    await post(wooOrder(), "d-a");
    h.send.mockClear();
    // Same manufacturing projection (so the baseline calls it a redelivery), different paid line
    // total: only the Look-Ahead 3.1 paid-line fingerprint catches it.
    const res = await post(
      wooOrder({ line_items: [wooLine({ total: "1.00" })] }),
      "d-a",
    );
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({
      quarantined: true,
      reason: "post_payment_edit",
    });
    expect(h.send).not.toHaveBeenCalled();
    expect(h.quarantineOnce).toHaveBeenCalledWith(
      expect.objectContaining({ status: "post_payment_edit" }),
    );
  });

  it("historical denylist ids (30258 … 30736) never claim or send, even when paid", async () => {
    for (const id of HISTORICAL_PRELAUNCH_ORDER_DENYLIST) {
      const res = await post(wooOrder({ id }), `d-${id}`);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        ignored: true,
        reason: "prelaunch_tombstone",
      });
    }
    expect(h.send).not.toHaveBeenCalled();
    expect(h.claims.fulfill.size).toBe(0);
  });

  it("a seeded PRELAUNCH_TOMBSTONE_NOOP row dedupes a paid delivery", async () => {
    h.claims.tombstone(1042);
    const res = await post(wooOrder(), "d-t");
    expect(await res.json()).toMatchObject({
      deduplicated: true,
      reason: "prelaunch_tombstone",
    });
    expect(h.send).not.toHaveBeenCalled();
  });

  it("partial shop_order_refund on a claimed order routes to the reversal leg only", async () => {
    await post(wooOrder(), "d-a");
    h.send.mockClear();
    const res = await post(
      wooOrder({ refunds: [{ id: 77, reason: "", total: "-25.00" }] }),
      "d-r",
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      reversal: "partial_refund",
      reversalDispatched: true,
    });
    expect(h.send).toHaveBeenCalledTimes(1);
    const sent = h.send.mock.calls[0]![0] as {
      name: string;
      data: Record<string, unknown>;
    };
    expect(sent.name).toBe("woo.order.reversal");
    expect(sent.data).toMatchObject({
      id: 1042,
      kind: "partial_refund",
      refundIds: [77],
    });
  });
});

// ---------------------------------------------------------------------------
// 3. Packet 2.2 reversal matrix
// ---------------------------------------------------------------------------

function snap(
  mos: Array<[number, string, number | null]>,
  opts: Partial<KatanaProductionSnapshot> = {},
): KatanaProductionSnapshot {
  return {
    salesOrderId: 500,
    salesOrderStatus: "NOT_SHIPPED",
    salesOrderAdditionalInfo: "source=woocommerce | woo_order=1042",
    rowLineKeys: { 11: "1", 12: "2" },
    mos: mos.map(([id, status, row]) => ({
      id,
      status,
      salesOrderRowId: row,
      additionalInfo: "",
    })),
    ...opts,
  };
}

describe("Packet 2.2 reversal matrix (pure)", () => {
  it("classifies cancel / full refund / partial refund with deterministic keys", () => {
    expect(classifyWooReversal({ id: 1, status: "processing" })).toBeNull();
    expect(classifyWooReversal({ id: 1, status: "cancelled" })).toMatchObject({
      kind: "cancel",
    });
    expect(
      classifyWooReversal({ id: 1, status: "refunded", refunds: [{ id: 9 }] }),
    ).toMatchObject({ kind: "full_refund", refundIds: [9] });
    const p1 = classifyWooReversal({
      id: 1,
      status: "processing",
      refunds: [{ id: 9 }, { id: 3 }],
    });
    const p2 = classifyWooReversal({
      id: 1,
      status: "processing",
      refunds: [{ id: 3 }, { id: 9 }],
    });
    expect(p1).toMatchObject({ kind: "partial_refund", refundIds: [3, 9] });
    expect(p1!.reversalKey).toBe(p2!.reversalKey);
    expect(
      classifyWooReversal({
        id: 1,
        status: "processing",
        refunds: [{ id: 3 }, { id: 9 }, { id: 10 }],
      })!.reversalKey,
    ).not.toBe(p1!.reversalKey);
  });

  it("NOT_STARTED -> SAFE_CANCEL (no SO: claim closed, nothing to stamp; never a delete)", () => {
    expect(
      planWooReversal({
        kind: "cancel",
        snapshot: snap([], { salesOrderId: null }),
        refundedLineItemIds: null,
      }),
    ).toEqual({
      action: "SAFE_CANCEL",
      production: "NOT_STARTED",
      patchSalesOrder: false,
      moIds: [],
      closeFulfillClaim: true,
      dlqCode: "LEDGER_REVERSAL_PENDING",
    });
    expect(
      planWooReversal({
        kind: "full_refund",
        snapshot: snap([[901, "NOT_STARTED", 11]]),
        refundedLineItemIds: null,
      }),
    ).toMatchObject({
      action: "SAFE_CANCEL",
      patchSalesOrder: true,
      moIds: [901],
    });
  });

  it("IN_PROGRESS / BLOCKED / DONE / shipped / unknown -> STOP_WORK_HOLD", () => {
    for (const [status, production] of [
      ["IN_PROGRESS", "IN_PROGRESS"],
      ["BLOCKED", "IN_PROGRESS"],
      ["SOMETHING_NEW", "IN_PROGRESS"],
      ["DONE", "DONE"],
    ] as const) {
      expect(
        planWooReversal({
          kind: "cancel",
          snapshot: snap([
            [901, "NOT_STARTED", 11],
            [902, status, 12],
          ]),
          refundedLineItemIds: null,
        }),
      ).toMatchObject({
        action: "STOP_WORK_HOLD",
        production,
        moIds: [901, 902],
        dlqCode: "SHOP_FLOOR_WIP_HOLD",
      });
    }
    expect(
      katanaProductionState(
        snap([[901, "NOT_STARTED", 11]], { salesOrderStatus: "DELIVERED" }),
      ),
    ).toBe("DONE");
  });

  it("partial refund: concession leaves Katana untouched; a line-qty refund is scoped to that line's MOs", () => {
    expect(
      planWooReversal({
        kind: "partial_refund",
        snapshot: snap([[901, "IN_PROGRESS", 11]]),
        refundedLineItemIds: [],
      }),
    ).toEqual({
      action: "CONCESSION_ONLY",
      dlqCode: "PARTIAL_REFUND_CONCESSION",
    });
    const scoped = snap([
      [901, "IN_PROGRESS", 11],
      [902, "NOT_STARTED", 12],
    ]);
    expect(
      planWooReversal({
        kind: "partial_refund",
        snapshot: scoped,
        refundedLineItemIds: [2],
      }),
    ).toMatchObject({
      action: "SAFE_CANCEL",
      moIds: [902],
      patchSalesOrder: false,
      closeFulfillClaim: false,
    });
    expect(
      planWooReversal({
        kind: "partial_refund",
        snapshot: scoped,
        refundedLineItemIds: [1],
      }),
    ).toMatchObject({
      action: "STOP_WORK_HOLD",
      moIds: [901],
    });
    expect(
      refundedLineItemIdsFromRefunds([
        {
          id: 5,
          line_items: [
            {
              quantity: -2,
              meta_data: [{ key: "_refunded_item_id", value: "2" }],
            },
          ],
        },
        {
          id: 6,
          line_items: [
            {
              quantity: 0,
              meta_data: [{ key: "_refunded_item_id", value: "1" }],
            },
          ],
        },
      ]),
    ).toEqual([2]);
  });
});

type MemRow = {
  status: SagaStatusValue;
  current_step: string | null;
  last_error: string | null;
};

function memStore() {
  const rows = new Map<string, MemRow>();
  const k = (t: string, c: string) => `${t}|${c}`;
  const ensure = (t: string, c: string) => {
    if (!rows.has(k(t, c)))
      rows.set(k(t, c), {
        status: "PENDING",
        current_step: null,
        last_error: null,
      });
    return rows.get(k(t, c))!;
  };
  const store: SagaStore = {
    async insertOnce(input) {
      const existing = rows.get(k(input.sagaType, input.correlationKey));
      if (existing)
        return { row: existing as unknown as SagaRunRow, inserted: false };
      const row: MemRow = {
        status: input.status ?? "IN_PROGRESS",
        current_step: input.currentStep ?? null,
        last_error: null,
      };
      rows.set(k(input.sagaType, input.correlationKey), row);
      return { row: row as unknown as SagaRunRow, inserted: true };
    },
    async get(t, c) {
      return (rows.get(k(t, c)) as unknown as SagaRunRow) ?? null;
    },
    async setStep(t, c, step) {
      ensure(t, c).current_step = step;
    },
    async setStatus(t, c, status, extra = {}) {
      const row = ensure(t, c);
      row.status = status;
      if (extra.currentStep !== undefined) row.current_step = extra.currentStep;
      if (extra.lastError !== undefined) row.last_error = extra.lastError;
    },
    async fail(
      t,
      c,
      error,
      status = "SAGA_FAILED_REQUIRES_MANUAL_INTERVENTION",
    ) {
      const row = ensure(t, c);
      row.status = status;
      row.last_error = error instanceof Error ? error.message : String(error);
    },
  };
  return { store, rows, row: (t: string, c: string) => rows.get(k(t, c)) };
}

function memoStep(): WooSagaStep & { ran: string[] } {
  const memo = new Map<string, unknown>();
  const ran: string[] = [];
  return {
    ran,
    run: async <T>(id: string, fn: () => Promise<T>): Promise<T> => {
      if (memo.has(id)) return memo.get(id) as T;
      const result = await fn();
      memo.set(id, result);
      ran.push(id);
      return result;
    },
  };
}

describe("Packet 2.2 reversal leg (runWooOrderReversal)", () => {
  function reversalDeps(
    snapshot: KatanaProductionSnapshot,
    mode: "log" | "live" = "live",
  ) {
    const mem = memStore();
    const calls = {
      stampSo: [] as Array<[number, string]>,
      stampMo: [] as Array<[number, string]>,
      snapshots: 0,
    };
    const dlq: Array<{ code: string; message: string }> = [];
    const closed: string[] = [];
    const alerts: string[] = [];
    const deps: WooReversalDeps = {
      store: mem.store,
      katana: {
        snapshot: async () => {
          calls.snapshots += 1;
          return snapshot;
        },
        stampSalesOrder: async (id, info) =>
          void calls.stampSo.push([id, info]),
        stampManufacturingOrder: async (id, info) =>
          void calls.stampMo.push([id, info]),
      },
      getOrderMode: () => mode,
      fetchRefunds: async () => [],
      fetchOrder: async () => null,
      canPostQbo: () => false,
      closeFulfillClaim: async (id) => void closed.push(id),
      recordDlq: async (input) => void dlq.push(input),
      alert: async ({ message }) => void alerts.push(message),
    };
    return { deps, mem, calls, dlq, closed, alerts };
  }
  const event = (kind = "cancel") => ({
    data: { id: 1042, kind, reversalKey: "woo:1042:rev:abc", refundIds: [] },
  });

  it("IN_PROGRESS: STOP WORK stamps SO + MOs, SHOP_FLOOR_WIP_HOLD dlq, manual-intervention row, alert", async () => {
    const t = reversalDeps(
      snap([
        [901, "IN_PROGRESS", 11],
        [902, "NOT_STARTED", 12],
      ]),
    );
    const result = await runWooOrderReversal({
      event: event(),
      step: memoStep(),
      deps: t.deps,
    });
    expect(result).toMatchObject({
      action: "STOP_WORK_HOLD",
      moIds: [901, 902],
    });
    expect(t.calls.stampSo).toEqual([
      [500, `${STOP_WORK_PREFIX}source=woocommerce | woo_order=1042`],
    ]);
    expect(
      t.calls.stampMo.map(([id, info]) => [
        id,
        info.startsWith(STOP_WORK_PREFIX),
      ]),
    ).toEqual([
      [901, true],
      [902, true],
    ]);
    expect(t.dlq).toEqual([
      expect.objectContaining({ code: "SHOP_FLOOR_WIP_HOLD" }),
    ]);
    expect(t.mem.row("woo_order_reversal", "woo:1042:rev:abc")).toMatchObject({
      status: "SAGA_FAILED_REQUIRES_MANUAL_INTERVENTION",
      last_error: "SHOP_FLOOR_WIP_HOLD",
    });
    expect(t.alerts[0]).toContain("HOLD - CUSTOMER CANCEL/REFUND - STOP WORK");
    expect(t.closed).toEqual([]);
  });

  it("an already-stamped MO / SO is not re-patched (idempotent replay)", async () => {
    const s = snap([[901, "IN_PROGRESS", 11]], {
      salesOrderAdditionalInfo: `${STOP_WORK_PREFIX}x`,
    });
    s.mos[0]!.additionalInfo = `${STOP_WORK_PREFIX}y`;
    const t = reversalDeps(s);
    await runWooOrderReversal({
      event: event(),
      step: memoStep(),
      deps: t.deps,
    });
    expect(t.calls.stampSo).toEqual([]);
    expect(t.calls.stampMo).toEqual([]);
  });

  it("NOT_STARTED: SAFE_CANCEL stamps DO NOT START, closes the fulfill claim, LEDGER_REVERSAL_PENDING dlq", async () => {
    const t = reversalDeps(snap([[901, "NOT_STARTED", 11]]));
    const result = await runWooOrderReversal({
      event: event("full_refund"),
      step: memoStep(),
      deps: t.deps,
    });
    expect(result).toMatchObject({ action: "SAFE_CANCEL" });
    expect(t.calls.stampMo[0]![1].startsWith(SAFE_CANCEL_PREFIX)).toBe(true);
    expect(t.closed).toEqual(["1042"]);
    expect(t.dlq).toEqual([
      expect.objectContaining({ code: "LEDGER_REVERSAL_PENDING" }),
    ]);
    expect(t.mem.row("woo_order_reversal", "woo:1042:rev:abc")).toMatchObject({
      status: "COMPLETED",
      current_step: "auto_cancelled_pre_production",
    });
  });

  it("log mode: dry run, zero Katana reads or writes", async () => {
    const t = reversalDeps(snap([[901, "IN_PROGRESS", 11]]), "log");
    const result = await runWooOrderReversal({
      event: event(),
      step: memoStep(),
      deps: t.deps,
    });
    expect(result).toMatchObject({ dryRun: true });
    expect(t.calls.snapshots).toBe(0);
    expect(t.calls.stampMo).toEqual([]);
    expect(t.mem.row("woo_order_reversal", "woo:1042:rev:abc")).toMatchObject({
      status: "PENDING",
      current_step: "dry_run_logged",
    });
  });

  it("rejects a malformed reversal event as non-retriable", async () => {
    const t = reversalDeps(snap([]));
    await expect(
      runWooOrderReversal({
        event: { data: { id: "x", kind: "cancel" } },
        step: memoStep(),
        deps: t.deps,
      }),
    ).rejects.toBeInstanceOf(NonRetriableError);
  });
});

// ---------------------------------------------------------------------------
// 4. Look-Ahead 3.4 integer-cent tax hard-block
// ---------------------------------------------------------------------------

describe("Look-Ahead 3.4: integer-cent TaxJar passthrough", () => {
  const order = (o: Record<string, unknown>) => ({ id: 7, ...o });
  it("balances on post-coupon line totals + fees + shipping + inclusive total_tax", () => {
    const bal = verifyWooTaxPassthrough(
      order({
        line_items: [{ total: "933.33" }, { total: "466.67" }],
        fee_lines: [{ total: "25.00", total_tax: "2.00" }],
        shipping_total: "250.00",
        cart_tax: "112.00",
        shipping_tax: "0.00",
        total_tax: "114.00",
        total: "1789.00",
        // subtotal - discount would drift; it is never read.
        subtotal: "1650.00",
        discount_total: "250.01",
      }),
    );
    expect(bal).toMatchObject({
      ok: true,
      deltaCents: 0,
      taxSubDeltaCents: 0,
      lineNetCents: 140000,
      feeNetCents: 2500,
    });
  });

  it("absorbs a <= 2 cent rounding residual as roundingAdjustmentCents", () => {
    const bal = computeWooTaxCentsBalance(
      order({
        line_items: [{ total: "10.00" }],
        total_tax: "0.80",
        total: "10.82",
      }),
    );
    expect(bal).toMatchObject({
      ok: true,
      deltaCents: 2,
      roundingAdjustmentCents: 2,
    });
  });

  it("hard-blocks a 3 cent imbalance and a tax-breakdown mismatch", () => {
    expect(() =>
      verifyWooTaxPassthrough(
        order({
          line_items: [{ total: "10.00" }],
          total_tax: "0.80",
          total: "10.83",
        }),
      ),
    ).toThrow(TaxPassthroughInvariantError);
    expect(() =>
      verifyWooTaxPassthrough(
        order({
          line_items: [{ total: "10.00" }],
          cart_tax: "0.50",
          shipping_tax: "0.00",
          total_tax: "0.80",
          total: "10.80",
        }),
      ),
    ).toThrow(/taxSubDelta=30c/);
  });
});

// ---------------------------------------------------------------------------
// 5. Look-Ahead 3.3 deposit decoupling + authoritative GET + Look-Ahead 2 covers
// ---------------------------------------------------------------------------

function fakeKatana() {
  const state = {
    created: [] as KatanaSalesOrderPayload[],
    calls: 0,
    nextMo: 9000,
    so: null as Record<string, unknown> | null,
  };
  let rows: Array<{ id: number; sku: string | null; lineKey: string | null }> =
    [];
  const deps: WooSagaDeps["katana"] = {
    async findSalesOrderByOrderNo() {
      state.calls += 1;
      return state.so;
    },
    async getSalesOrderRows() {
      return rows;
    },
    async createSalesOrder(payload) {
      state.calls += 1;
      state.created.push(payload);
      rows = payload.salesOrderRows.map((row, i) => ({
        id: 11 + i,
        sku: row.sku,
        lineKey:
          (row.attributes ?? []).find((a) => a.key === "woo_line_key")?.value ??
          null,
      }));
      state.so = {
        id: 500,
        order_no: payload.orderNo,
        ecommerce_order_id: payload.ecommerceOrderId,
      };
      return {
        salesOrderId: 500,
        orderNo: payload.orderNo,
        customerId: 1,
        rowCount: rows.length,
        salesOrderRowIds: rows.map((r) => r.id),
        salesOrderRows: rows.map((r) => ({
          id: r.id,
          variant_id: VARIANT.base,
          sku: r.sku ?? undefined,
          lineKey: r.lineKey,
        })),
      };
    },
    async findMoIdForRow() {
      state.calls += 1;
      return null;
    },
    async createMoForRow() {
      state.calls += 1;
      state.nextMo += 1;
      return state.nextMo;
    },
    async bindPlaceholder() {
      state.calls += 1;
      return { patchedCount: 1, alreadyBound: false };
    },
  };
  return { deps, state };
}

function sagaDeps(opts: {
  authoritative?: Awaited<
    ReturnType<NonNullable<WooSagaDeps["claims"]>["fetchAuthoritativeOrder"]>
  >;
  fulfillStatus?: SagaStatusValue;
}) {
  const mem = memStore();
  const katana = fakeKatana();
  const dlq: Array<{ code: string; message: string }> = [];
  const fulfillWrites: Array<{
    status: SagaStatusValue;
    currentStep?: string;
  }> = [];
  const deps: WooSagaDeps = {
    store: mem.store,
    katana: katana.deps,
    resolve: makeHub(),
    updateAudit: async () => undefined,
    getModes: () => ({ orderMode: "live", ledgerMode: "log" }),
    claims: {
      fetchAuthoritativeOrder: async () =>
        opts.authoritative ?? { kind: "unavailable", reason: "test" },
      readFulfillClaim: async () =>
        opts.fulfillStatus
          ? { status: opts.fulfillStatus, current_step: "x", last_error: null }
          : null,
      setFulfillClaim: async (_id, status, extra) =>
        void fulfillWrites.push({ status, currentStep: extra?.currentStep }),
      recordLegDlq: async (input) => void dlq.push(input),
    },
    now: () => new Date("2026-12-10T20:00:00Z"),
  };
  return { deps, mem, katana, dlq, fulfillWrites };
}

describe("Look-Ahead 3.3: QBO deposit leg decoupled BEFORE Katana", () => {
  it("deposit (tax verified) runs before the Katana SO; path_b_woo keeps its ledger marker; claim COMPLETED", async () => {
    const t = sagaDeps({});
    const step = memoStep();
    const result = await runWooOrderSaga({
      event: { data: { ...wooOrder(), _cc_delivery_key: "d" } },
      step,
      deps: t.deps,
    });
    expect(result).toMatchObject({
      ok: true,
      dryRun: false,
      ledgerMarker: "ledger_dry_run",
      katanaSalesOrderId: 500,
    });
    expect(
      step.ran.indexOf("post-qbo-customer-deposit-independent"),
    ).toBeLessThan(step.ran.indexOf("ensure-katana-sales-order"));
    expect(t.mem.row("woo_order_deposit", "woo:1042")).toMatchObject({
      status: "IN_PROGRESS",
      current_step: "ledger_dry_run",
    });
    expect(t.mem.row("path_b_woo", "1042")).toMatchObject({
      status: "IN_PROGRESS",
      current_step: "ledger_dry_run",
    });
    expect(t.fulfillWrites.at(-1)).toEqual({
      status: "COMPLETED",
      currentStep: "katana_ready",
    });
  });

  it("a tax imbalance DLQs the deposit WITHOUT killing Katana, then surfaces non-retriably", async () => {
    const t = sagaDeps({});
    const order = {
      ...wooOrder({
        total: "100.00",
        line_items: [wooLine({ total: "90.00" })],
      }),
      _cc_delivery_key: "d",
    };
    await expect(
      runWooOrderSaga({
        event: { data: order },
        step: memoStep(),
        deps: t.deps,
      }),
    ).rejects.toThrow(
      /Katana SO\/MO succeeded .* QBO Customer Deposit queued in DLQ/,
    );
    expect(t.katana.state.created).toHaveLength(1);
    expect(t.dlq).toEqual([
      expect.objectContaining({ code: "QBO_DEPOSIT_LEG_FAILED" }),
    ]);
    expect(t.mem.row("woo_order_deposit", "woo:1042")).toMatchObject({
      status: "SAGA_FAILED_REQUIRES_MANUAL_INTERVENTION",
    });
    expect(t.mem.row("path_b_woo", "1042")).toMatchObject({
      current_step: "ledger_deposit_dlq",
    });
  });

  it("Step-1 authoritative GET: a now-cancelled order is skipped with ZERO Katana calls; 404 is non-retriable", async () => {
    // Unpaid cancel (no capture proof) must still skip. Paid refund/cancel races
    // are covered by the PR #17A fast-refund test below.
    const cancelled = sagaDeps({
      authoritative: {
        kind: "fresh",
        order: {
          ...wooOrder(),
          status: "cancelled",
          transaction_id: "",
          date_paid: null,
          date_paid_gmt: null,
        },
      },
    });
    expect(
      await runWooOrderSaga({
        event: { data: wooOrder() },
        step: memoStep(),
        deps: cancelled.deps,
      }),
    ).toMatchObject({
      skipped: true,
      reason: "authoritative_status_cancelled",
    });
    expect(cancelled.katana.state.calls).toBe(0);

    const missing = sagaDeps({ authoritative: { kind: "not_found" } });
    await expect(
      runWooOrderSaga({
        event: { data: wooOrder() },
        step: memoStep(),
        deps: missing.deps,
      }),
    ).rejects.toBeInstanceOf(NonRetriableError);
  });

  it("PR #17A fast-refund: refunded+capture-proof does NOT skip; unpaid cancelled still skips", async () => {
    const refundedPaid = sagaDeps({
      authoritative: {
        kind: "fresh",
        order: {
          ...wooOrder(),
          status: "refunded",
          transaction_id: "ch_fast_refund_proof",
          date_paid: "2026-12-10T18:00:00",
        },
      },
    });
    const refundedResult = await runWooOrderSaga({
      event: { data: wooOrder() },
      step: memoStep(),
      deps: refundedPaid.deps,
    });
    expect(refundedResult).not.toMatchObject({
      skipped: true,
      reason: "authoritative_status_refunded",
    });
    expect(refundedPaid.katana.state.calls).toBeGreaterThan(0);

    const cancelledUnpaid = sagaDeps({
      authoritative: {
        kind: "fresh",
        order: {
          ...wooOrder(),
          status: "cancelled",
          transaction_id: "",
          date_paid: null,
          date_paid_gmt: null,
        },
      },
    });
    expect(
      await runWooOrderSaga({
        event: { data: wooOrder() },
        step: memoStep(),
        deps: cancelledUnpaid.deps,
      }),
    ).toMatchObject({
      skipped: true,
      reason: "authoritative_status_cancelled",
    });
    expect(cancelledUnpaid.katana.state.calls).toBe(0);
  });

  it("the authoritative body (not the webhook body) is what Katana receives", async () => {
    const fresh = wooOrder({ line_items: [wooLine({ quantity: 5 })] });
    const t = sagaDeps({
      authoritative: {
        kind: "fresh",
        order: fresh as unknown as Record<string, unknown>,
      },
    });
    await runWooOrderSaga({
      event: { data: wooOrder() },
      step: memoStep(),
      deps: t.deps,
    });
    expect(t.katana.state.created[0]!.salesOrderRows[0]).toMatchObject({
      quantity: 5,
    });
  });

  it("a reversal that closed the claim before Katana stops the saga with zero Katana calls", async () => {
    const t = sagaDeps({ fulfillStatus: "COMPENSATED" });
    expect(
      await runWooOrderSaga({
        event: { data: wooOrder() },
        step: memoStep(),
        deps: t.deps,
      }),
    ).toMatchObject({
      skipped: true,
      reason: "reversed_before_katana",
    });
    expect(t.katana.state.calls).toBe(0);
  });

  it("forwards the _ccpatio_selected_addons_v2 [Gray|Tan] cover choice onto the Katana SO", async () => {
    const coverMeta = {
      key: "_ccpatio_selected_addons_v2",
      value: JSON.stringify([
        {
          sku: "ADD-PRO-COV",
          qbo_sku: "COV-DAI-DIN-98",
          price: 334.8,
          qty: 1,
          choice: "grey",
        },
      ]),
    };
    const order = wooOrder({
      line_items: [
        wooLine({ id: 1, meta_data: [...wooLine().meta_data, coverMeta] }),
      ],
    });
    const t = sagaDeps({});
    await runWooOrderSaga({
      event: { data: order },
      step: memoStep(),
      deps: t.deps,
    });
    const so = t.katana.state.created[0]!;
    expect(so.salesOrderRows[0]!.attributes).toContainEqual({
      key: "addon_choice_ADD-PRO-COV",
      value: "Gray (COV-DAI-DIN-98) x1",
    });
    expect(so.additionalInfo).toContain(
      "Cover Color: Gray (ADD-PRO-COV COV-DAI-DIN-98) line 1 x1",
    );
    expect(
      applySelectedAddonChoicesToSalesOrder(
        { salesOrderRows: [], additionalInfo: "a" },
        wooOrder(),
      ),
    ).toEqual({
      salesOrderRows: [],
      additionalInfo: "a",
    });
  });
});

describe("WAPF fidelity guards (line-specs)", () => {
  const specIssues = (meta: Array<{ key: string; value: unknown }>) =>
    extractWooLineSpecs(
      wooOrder({
        line_items: [wooLine({ meta_data: meta })],
      }) as WooOrderWebhook,
    ).issues.map((i) => i.message);

  it('a bare "canvas" fabric quarantines unless a canonical cushion SKU fills the slot', () => {
    expect(isBareCanvasFabricValue("Canvas (+$0.00)")).toBe(true);
    expect(isBareCanvasFabricValue("Canvas Navy")).toBe(false);
    expect(specIssues([{ key: "fabric", value: "Canvas" }]).join()).toMatch(
      /ambiguous \(bare "canvas"/,
    );
    expect(
      specIssues([
        { key: "fabric", value: "Canvas" },
        { key: "_ccpatio_cushion_sku", value: "FAB-CAN-NAV" },
      ]),
    ).toEqual([]);
  });

  it("an unmapped required WAPF material field quarantines instead of being silently dropped", () => {
    expect(
      specIssues([{ key: "Choose Your Cushion Colour", value: "Navy" }]).join(),
    ).toMatch(/Unmapped required WAPF field/);
    expect(
      specIssues([
        { key: "Choose Your Cushion Colour", value: "Navy" },
        { key: "_ccpatio_cushion_sku", value: "FAB-CAN-NAV" },
      ]),
    ).toEqual([]);
    expect(
      specIssues([{ key: "Gift Message", value: "Happy birthday" }]),
    ).toEqual([]);
  });

  it("an invalid ADD-PRO-COV colour quarantines; Gray/Tan normalise", () => {
    const meta = (choice: string) => ({
      key: "_ccpatio_selected_addons_v2",
      value: [{ sku: "ADD-PRO-COV", choice }],
    });
    expect(specIssues([meta("Blue")]).join()).toMatch(/not one of Gray \| Tan/);
    expect(
      extractSelectedAddonChoices(
        wooOrder({ line_items: [wooLine({ meta_data: [meta("TAN")] })] }),
      ).choices[0],
    ).toMatchObject({
      choice: "Tan",
    });
  });
});

// ---------------------------------------------------------------------------
// 6. Look-Ahead 3.2 reconciler watermark / fail-safe + anti-flap breaker
// ---------------------------------------------------------------------------

const NOW = Date.parse("2026-12-10T22:00:00Z");
const CUTOVER = "2026-12-10T20:00:00Z";
const gmt = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "");

describe("Look-Ahead 3.2 Triple-Lock watermark (pure)", () => {
  it("min order id honors explicit WOO_LIVE_MIN_ORDER_ID (default 30665; no 30885 clamp); denylist = hardcoded + env", () => {
    expect(readCutoverWatermark({}).minOrderId).toBe(
      WOO_LIVE_MIN_ORDER_ID_DEFAULT,
    );
    expect(WOO_LIVE_MIN_ORDER_ID_DEFAULT).toBe(30665);
    expect(
      readCutoverWatermark({ WOO_LIVE_MIN_ORDER_ID: "30665" }).minOrderId,
    ).toBe(30665);
    expect(
      readCutoverWatermark({ WOO_LIVE_MIN_ORDER_ID: "30000" }).minOrderId,
    ).toBe(30000);
    expect(
      readCutoverWatermark({ WOO_LIVE_MIN_ORDER_ID: "31000" }).minOrderId,
    ).toBe(31000);
    expect([...HISTORICAL_PRELAUNCH_ORDER_DENYLIST]).toEqual([
      30258, 30360, 30392, 30665, 30725, 30726, 30730, 30731, 30732, 30733,
      30734, 30735, 30736, 30737,
    ]);
    expect(
      readCutoverWatermark({
        WOO_TOMBSTONED_ORDER_IDS: "30100, 30101",
      }).denylist.has(30101),
    ).toBe(true);
    expect(
      readCutoverWatermark({ WOO_LIVE_CUTOVER_AT_ISO: "garbage" }).cutoverAtMs,
    ).toBeNull();
  });

  it("fail-safe: no order pull unless ORDER_PIPELINE_MODE=live AND the cutover timestamp is set", () => {
    const wm = readCutoverWatermark({ WOO_LIVE_CUTOVER_AT_ISO: CUTOVER });
    expect(reconcilerScope({ orderMode: "log", watermark: wm })).toEqual({
      pullOrders: false,
      reason: "pipeline_not_live",
    });
    expect(
      reconcilerScope({
        orderMode: "live",
        watermark: readCutoverWatermark({}),
      }),
    ).toEqual({
      pullOrders: false,
      reason: "cutover_timestamp_unset",
    });
    expect(reconcilerScope({ orderMode: "live", watermark: wm })).toEqual({
      pullOrders: true,
    });
  });

  it("an admin edit of a pre-cutover order (fresh date_modified_gmt) is still skipped", () => {
    const wm = readCutoverWatermark({ WOO_LIVE_CUTOVER_AT_ISO: CUTOVER });
    const created = Date.parse(CUTOVER);
    const cases: Array<[Record<string, unknown>, string]> = [
      [
        {
          id: 30736,
          date_created_gmt: gmt(created + 1),
          date_modified_gmt: gmt(NOW - 600_000),
        },
        "denylisted",
      ],
      [
        {
          // Below default floor 30665 and not on the hard denylist.
          id: 30600,
          date_created_gmt: gmt(created + 1),
          date_modified_gmt: gmt(NOW - 600_000),
        },
        "at_or_below_min_order_id",
      ],
      [
        {
          id: 30900,
          date_created_gmt: gmt(created - 86_400_000),
          date_modified_gmt: gmt(NOW - 600_000),
        },
        "created_before_cutover",
      ],
      [
        { id: 30901, date_modified_gmt: gmt(NOW - 600_000) },
        "missing_created_gmt",
      ],
      [
        {
          id: 30902,
          date_created_gmt: gmt(created + 1),
          date_modified_gmt: gmt(NOW - 60_000),
        },
        "settling",
      ],
    ];
    for (const [order, reason] of cases) {
      expect(evaluateReconcileCandidate(order, wm, NOW)).toEqual({
        eligible: false,
        reason,
      });
    }
    expect(
      evaluateReconcileCandidate(
        {
          id: 30903,
          date_created_gmt: gmt(created + 1),
          date_modified_gmt: gmt(NOW - 600_000),
        },
        wm,
        NOW,
      ),
    ).toEqual({
      eligible: true,
    });
  });

  it("anti-flap breaker: < 2 re-enables per 60m re-enable, the 3rd opens the circuit; unhealthy DB never re-enables", () => {
    expect(
      decideWebhookReenable({ dbHealthy: true, reenablesInLastHour: 0 }),
    ).toBe("REENABLE");
    expect(
      decideWebhookReenable({ dbHealthy: true, reenablesInLastHour: 1 }),
    ).toBe("REENABLE");
    expect(
      decideWebhookReenable({ dbHealthy: true, reenablesInLastHour: 2 }),
    ).toBe("CIRCUIT_OPEN");
    expect(
      decideWebhookReenable({ dbHealthy: false, reenablesInLastHour: 0 }),
    ).toBe("DB_UNHEALTHY");
  });
});

function reconcilerDeps(opts: {
  mode?: "log" | "live";
  env?: Record<string, string | undefined>;
  orders?: Array<Record<string, unknown>>;
  claims?: Record<string, { status: SagaStatusValue; current_step: string }>;
  webhooks?: Array<{
    id: number;
    status: string;
    topic?: string;
    delivery_url?: string;
  }>;
  recentReenables?: number;
  dbHealthy?: boolean;
}) {
  const calls = {
    listOrders: 0,
    activated: [] as number[],
    audits: [] as string[],
    alerts: [] as string[],
    paid: [] as string[],
    reversals: [] as string[],
  };
  const deps: WooPullReconcilerDeps = {
    getOrderMode: () => opts.mode ?? "live",
    env: opts.env ?? { WOO_LIVE_CUTOVER_AT_ISO: CUTOVER },
    now: () => NOW,
    listWebhooks: async () =>
      (opts.webhooks ?? []).map((w) => ({
        id: w.id,
        name: `wh${w.id}`,
        status: w.status,
        topic: w.topic ?? "order.updated",
        delivery_url:
          w.delivery_url ?? "https://hub.ccpatio.com/api/webhooks/woocommerce",
      })),
    activateWebhook: async (id) => void calls.activated.push(id),
    dbHealthy: async () => opts.dbHealthy ?? true,
    countRecentReenables: async () => opts.recentReenables ?? 0,
    recordWebhookAudit: async ({ action }) => void calls.audits.push(action),
    alert: async ({ message }) => void calls.alerts.push(message),
    listOrders: async ({ page }) => {
      calls.listOrders += 1;
      return page === 1 ? (opts.orders ?? []) : [];
    },
    readFulfillClaim: async (id) => {
      const c = opts.claims?.[id];
      return c
        ? { status: c.status, current_step: c.current_step, last_error: null }
        : null;
    },
    dispatchPaid: async (order) => {
      calls.paid.push(String(order.id));
      return "dispatched";
    },
    dispatchReversal: async (order) => {
      calls.reversals.push(String(order.id));
      return true;
    },
  };
  return { deps, calls };
}

describe("woo-pull-reconciler", () => {
  const created = gmt(Date.parse(CUTOVER) + 60_000);
  const modified = gmt(NOW - 600_000);

  it("fail-safe in log mode: webhook health only, ZERO order pulls", async () => {
    const t = reconcilerDeps({
      mode: "log",
      webhooks: [{ id: 1, status: "disabled" }],
    });
    const result = await runWooPullReconciler({
      step: memoStep(),
      deps: t.deps,
    });
    expect(result).toMatchObject({
      pullOrders: false,
      reason: "pipeline_not_live",
    });
    expect(t.calls.listOrders).toBe(0);
    expect(t.calls.activated).toEqual([1]);
  });

  it("fail-safe in live mode without WOO_LIVE_CUTOVER_AT_ISO: ZERO order pulls", async () => {
    const t = reconcilerDeps({ env: {} });
    expect(
      await runWooPullReconciler({ step: memoStep(), deps: t.deps }),
    ).toMatchObject({ reason: "cutover_timestamp_unset" });
    expect(t.calls.listOrders).toBe(0);
  });

  it("live: only post-cutover, unclaimed paid orders dispatch; claimed reversals route to the reversal leg", async () => {
    const t = reconcilerDeps({
      orders: [
        {
          id: 30736,
          status: "processing",
          date_created_gmt: created,
          date_modified_gmt: modified,
        },
        {
          // Below default floor 30665 → skipped as at_or_below_min_order_id.
          id: 30600,
          status: "processing",
          date_created_gmt: created,
          date_modified_gmt: modified,
        },
        {
          id: 30950,
          status: "processing",
          date_created_gmt: gmt(Date.parse(CUTOVER) - 1000),
          date_modified_gmt: modified,
        },
        {
          id: 31001,
          status: "processing",
          date_created_gmt: created,
          date_modified_gmt: modified,
        },
        {
          id: 31002,
          status: "completed",
          date_created_gmt: created,
          date_modified_gmt: modified,
        },
        {
          id: 31003,
          status: "cancelled",
          date_created_gmt: created,
          date_modified_gmt: modified,
        },
        {
          id: 31004,
          status: "on-hold",
          date_created_gmt: created,
          date_modified_gmt: modified,
        },
        {
          id: 31005,
          status: "processing",
          date_created_gmt: created,
          date_modified_gmt: modified,
        },
      ],
      claims: {
        "31002": { status: "IN_PROGRESS", current_step: "enqueued" },
        "31003": { status: "IN_PROGRESS", current_step: "enqueued" },
        "31005": { status: "PENDING", current_step: "enqueued" },
      },
    });
    const result = await runWooPullReconciler({
      step: memoStep(),
      deps: t.deps,
    });
    expect(t.calls.paid).toEqual(["31001", "31005"]);
    expect(t.calls.reversals).toEqual(["31003"]);
    expect(result).toMatchObject({
      pullOrders: true,
      pages: [
        expect.objectContaining({
          skipped: expect.objectContaining({
            denylisted: 1,
            at_or_below_min_order_id: 1,
            created_before_cutover: 1,
            already_claimed: 1,
            not_actionable: 1,
          }),
          dispatched: 3,
        }),
      ],
    });
  });

  it("anti-flap: two inactive hub webhooks with one prior re-enable -> one re-enabled, one circuit-open; foreign webhooks ignored", async () => {
    const t = reconcilerDeps({
      recentReenables: 1,
      webhooks: [
        { id: 1, status: "disabled" },
        { id: 2, status: "paused" },
        {
          id: 3,
          status: "disabled",
          delivery_url: "https://zapier.example/hook",
        },
        { id: 4, status: "active" },
      ],
    });
    const health = await runWebhookHealth(t.deps);
    expect(health).toMatchObject({
      inactive: 2,
      reenabled: [1],
      circuitOpen: [2],
    });
    expect(t.calls.activated).toEqual([1]);
    expect(t.calls.audits).toEqual([
      WOO_WEBHOOK_AUTO_REENABLED_ACTION,
      WOO_WEBHOOK_CIRCUIT_OPEN_ACTION,
    ]);
    expect(t.calls.alerts[1]).toMatch(/^P0: .*Circuit OPEN, NOT re-enabled/);
  });

  it("an unhealthy hub DB never re-enables; a Woo REST outage is reported, not thrown", async () => {
    const t = reconcilerDeps({
      dbHealthy: false,
      webhooks: [{ id: 1, status: "disabled" }],
    });
    expect(await runWebhookHealth(t.deps)).toMatchObject({
      dbUnhealthy: [1],
      reenabled: [],
    });
    t.deps.listWebhooks = async () => {
      throw new Error("Woo 503");
    };
    expect(await runWebhookHealth(t.deps)).toMatchObject({
      ok: false,
      error: "Woo 503",
    });
  });

  it("is registered as a */10 cron with concurrency 1; the reversal leg carries the Katana tenant limit", () => {
    const opts = (fn: unknown) =>
      (fn as { opts: Record<string, unknown> }).opts;
    expect(inngestFunctions).toContain(wooPullReconciler);
    expect(inngestFunctions).toContain(processWooOrderReversal);
    expect(opts(wooPullReconciler).triggers).toEqual([
      { cron: "*/10 * * * *" },
    ]);
    expect(opts(wooPullReconciler).concurrency).toEqual({ limit: 1 });
    expect(opts(processWooOrderReversal).concurrency).toContainEqual(
      KATANA_TENANT_CONCURRENCY,
    );
  });
});

// ---------------------------------------------------------------------------
// 7. GHL ecom pipeline hard assert
// ---------------------------------------------------------------------------

describe("woo-ghl-ecom-upsert: wrong_pipeline is a HARD assert", () => {
  it("live mode refuses an unset pipeline or one equal to the factory pipeline; log mode never blocks", () => {
    expect(() =>
      assertGhlEcomPipelineIsolation({ mode: "live", env: {} }),
    ).toThrow(NonRetriableError);
    expect(() =>
      assertGhlEcomPipelineIsolation({
        mode: "live",
        env: { GHL_ECOM_PIPELINE_ID: "p1", GHL_FACTORY_PIPELINE_ID: "p1" },
      }),
    ).toThrow(/wrong_pipeline/);
    expect(() =>
      assertGhlEcomPipelineIsolation({ mode: "log", env: {} }),
    ).not.toThrow();
  });

  it("post-upsert verification aborts when the opportunity is not in GHL_ECOM_PIPELINE_ID", async () => {
    vi.stubEnv("GHL_ECOM_SYNC_MODE", "live");
    const env = {
      GHL_ECOM_PIPELINE_ID: "ecom",
      GHL_FACTORY_PIPELINE_ID: "factory",
    };
    const upsert = vi
      .fn()
      .mockResolvedValue({ ok: true, ghlOpportunityId: "opp-1", mode: "live" });
    const run = (pipelineId: string) =>
      runWooGhlEcomUpsert({
        event: { data: wooOrder() },
        step: memoStep(),
        deps: {
          env,
          upsert: upsert as never,
          getGhl: async () =>
            ({
              ok: true,
              body: { opportunity: { id: "opp-1", pipelineId } },
            }) as never,
        },
      });
    await expect(run("factory")).rejects.toThrow(
      /wrong_pipeline: GHL opportunity opp-1 is in pipeline "factory"/,
    );
    await expect(run("ecom")).resolves.toMatchObject({
      ghlOpportunityId: "opp-1",
    });
  });
});

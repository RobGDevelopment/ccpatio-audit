import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GHL_ECOM_STAGE_PUSH_EVENT,
  deriveWooEcomStageFromKatana,
  katanaOrderStatusReconcile,
  runKatanaMoDone,
  runSyncKatanaOrderStatus,
  type MoDoneStepLike,
  type OrderStatusStepLike,
} from "@/inngest/katana-order-status";
import { wooGhlEcomUpsert } from "@/inngest/woo-ghl-ecom-upsert";
import { pushGhlEcomStage } from "@/inngest/ghl-ecom-stage-push";
import { mapWooOrderToKatanaSalesOrder } from "@/lib/katana";
import {
  ecommerce_order_mirrors,
  order_intake,
} from "@/server/db/schema";
import { autoReleaseExpiredHolds } from "@/server/inngest/inventory-holds";
import { canPushWooEcomReverseStage } from "@/server/pipeline/ghl-ecom-sync-mode";
import {
  buildPickupRates,
  RATE_LABEL_WILLCALL_FACTORY_PHOENIX,
} from "@/server/shipping/woo-checkout-quote";
import { sweepExpiredInventoryHolds } from "@/server/stock/sweep-expired-holds";
import {
  CANARY_FULL_WRITE_THROUGH_META_KEY,
  CANARY_WRITE_THROUGH_SKU,
  detectTestOrderMarkers,
  isControlledCanaryFullWriteThrough,
  readWooTestOrderGate,
} from "@/server/woocommerce/test-order-markers";
import { wooOrder } from "./helpers/woo-fakes";

const ROOT = process.cwd();
function read(rel: string): string {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function optsOf(fn: unknown): Record<string, unknown> {
  return ((fn as { opts?: Record<string, unknown> }).opts ?? {}) as Record<
    string,
    unknown
  >;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Part 0 — Inngest quota-saving crons & local QA Cloud-leak isolation", () => {
  it("dials down high-frequency empty polling crons while preserving function IDs", () => {
    const sweepTriggers = optsOf(sweepExpiredInventoryHolds).triggers as Array<{
      cron?: string;
    }>;
    const releaseTriggers = optsOf(autoReleaseExpiredHolds).triggers as Array<{
      cron?: string;
    }>;
    const reconcileTriggers = optsOf(katanaOrderStatusReconcile)
      .triggers as Array<{ cron?: string }>;

    expect(sweepTriggers).toEqual([{ cron: "30 */4 * * *" }]);
    expect(releaseTriggers).toEqual([{ cron: "0 */4 * * *" }]);
    expect(reconcileTriggers).toEqual([{ cron: "15 */3 * * *" }]);
  });

  it("forces local Inngest sink env in QA runner, Playwright webServer, and Phase 4 simulator", () => {
    const runner = read("scripts/qa/proof-of-life.runner.ts");
    const pw = read("playwright.config.ts");
    const sim = read("scripts/qa/simulate-webhooks.ts");

    expect(runner).toContain('INNGEST_EVENT_KEY: "local"');
    expect(runner).toContain(
      'INNGEST_EVENT_API_BASE_URL: "http://127.0.0.1:8288"',
    );
    expect(pw).toContain('INNGEST_EVENT_KEY: "local"');
    expect(pw).toContain('INNGEST_EVENT_API_BASE_URL: "http://127.0.0.1:8288"');
    expect(sim).toContain(
      "Refusing to run QA Phase 4 webhook simulation with a live INNGEST_EVENT_KEY",
    );
  });
});

describe("Part 1.1 — portal_audit_log.batch_id UUID fix", () => {
  it("passes batchId: null and stores testOrderBatchKey in afterState (never non-UUID string)", () => {
    const src = read("src/server/woocommerce/test-order-markers.ts");
    expect(src).toContain("batchId: null");
    expect(src).toContain("testOrderBatchKey: `woo-test-order:${entityId}`");
    expect(src).not.toContain("batchId: `woo-test-order:${entityId}`");
  });
});

describe("Part 1.2 — Katana → GHL WOO-* reverse sync against ecommerce_order_mirrors", () => {
  it("maps Katana SO/MO statuses to valid E-Commerce stages", () => {
    expect(
      deriveWooEcomStageFromKatana(
        { id: 1, orderNo: "WOO-30730", status: "NOT_SHIPPED", productionStatus: "IN_PROGRESS" },
        [{ id: 10, salesOrderId: 1, status: "IN_PROGRESS" }],
      ),
    ).toBe("in_production");

    expect(
      deriveWooEcomStageFromKatana(
        { id: 1, orderNo: "WOO-30730", status: "NOT_SHIPPED", productionStatus: "DONE" },
        [{ id: 10, salesOrderId: 1, status: "DONE" }],
      ),
    ).toBe("dispatched");

    expect(
      deriveWooEcomStageFromKatana(
        { id: 1, orderNo: "WOO-30730", status: "PACKED", productionStatus: "DONE" },
        [],
      ),
    ).toBe("dispatched");

    expect(
      deriveWooEcomStageFromKatana(
        { id: 1, orderNo: "WOO-30730", status: "DELIVERED", productionStatus: "DONE" },
        [{ id: 10, salesOrderId: 1, status: "DONE" }],
      ),
    ).toBe("delivered");
  });

  it("gates WOO-* GHL event emission via GHL_ECOM_SYNC_MODE / KATANA_REVERSE_SYNC_MODE (fail-closed)", () => {
    expect(canPushWooEcomReverseStage({})).toBe(false);
    expect(
      canPushWooEcomReverseStage({
        GHL_ECOM_SYNC_MODE: "log",
        KATANA_REVERSE_SYNC_MODE: "live",
      }),
    ).toBe(false);
    expect(canPushWooEcomReverseStage({ GHL_ECOM_SYNC_MODE: "live" })).toBe(true);
    expect(canPushWooEcomReverseStage({ KATANA_REVERSE_SYNC_MODE: "live" })).toBe(true);
  });

  it("updates ecommerce_order_mirrors, leaves order_intake untouched, emits GHL_ECOM_STAGE_PUSH_EVENT, and resolves MO via Postgres-only lookup", async () => {
    const pglite = new PGlite();
    await pglite.exec(`
      CREATE TABLE "order_intake" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "ghl_opportunity_id" text NOT NULL UNIQUE,
        "status" text DEFAULT 'received' NOT NULL,
        "raw_payload" jsonb NOT NULL,
        "katana_sales_order_id" integer,
        "katana_mo_ids" jsonb,
        "created_at" timestamp DEFAULT now() NOT NULL,
        "updated_at" timestamp DEFAULT now() NOT NULL
      );
      CREATE TABLE "custom_build_jobs" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "client_slug" text NOT NULL,
        "display_name" text NOT NULL,
        "ghl_opportunity_id" text UNIQUE,
        "created_by" text NOT NULL,
        "katana_sales_order_id" integer,
        "katana_mo_ids" jsonb,
        "created_at" timestamp DEFAULT now() NOT NULL,
        "updated_at" timestamp DEFAULT now() NOT NULL
      );
      CREATE TABLE "custom_build_job_items" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "job_id" uuid NOT NULL,
        "global_sku" text NOT NULL UNIQUE,
        "quantity" integer DEFAULT 1 NOT NULL,
        "design_status" text DEFAULT 'awaiting_cad' NOT NULL,
        "katana_mo_id" integer,
        "created_at" timestamptz DEFAULT now() NOT NULL,
        "updated_at" timestamptz DEFAULT now() NOT NULL
      );
      CREATE TABLE "ecommerce_order_mirrors" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "woo_order_id" text NOT NULL UNIQUE,
        "correlation_key" text NOT NULL,
        "ghl_contact_id" text,
        "ghl_opportunity_id" text,
        "ecommerce_stage" text DEFAULT 'order_paid' NOT NULL,
        "promised_by" timestamptz,
        "fulfillment_mode" text DEFAULT 'FACTORY_WILL_CALL_PHOENIX' NOT NULL,
        "tracking_or_bol" text,
        "katana_so_id" integer,
        "katana_mo_ids" jsonb,
        "mo_progress" jsonb,
        "line_snapshot" jsonb,
        "crm_context" jsonb,
        "ghl_stage_pushed" text,
        "ghl_stage_pushed_at" timestamptz,
        "needs_attention_at" timestamptz,
        "created_at" timestamptz DEFAULT now() NOT NULL,
        "updated_at" timestamptz DEFAULT now() NOT NULL
      );
    `);

    const db = drizzle(pglite);
    const getDb = () => db as unknown as Parameters<typeof runSyncKatanaOrderStatus>[1] extends infer D
      ? D extends { getDb?: () => infer R }
        ? R
        : never
      : never;

    await db.insert(ecommerce_order_mirrors).values({
      woo_order_id: "30799",
      correlation_key: "woo:30799",
      ecommerce_stage: "order_paid",
      fulfillment_mode: "FACTORY_WILL_CALL_PHOENIX",
      katana_so_id: 77001,
      katana_mo_ids: [88001],
    });

    // 1. Live mode advances order_paid -> in_production and emits GHL_ECOM_STAGE_PUSH_EVENT
    const sentEvents: Array<{ name: string; data: Record<string, unknown> }> = [];
    const step: OrderStatusStepLike = {
      run: async (_id, fn) => fn(),
      sendEvent: async (_id, payload) => {
        sentEvents.push({
          name: payload.name,
          data: payload.data as unknown as Record<string, unknown>,
        });
      },
    };

    const resLive = await runSyncKatanaOrderStatus(
      { event: { data: { salesOrderId: 77001 } }, step },
      {
        getDb,
        fetchSalesOrder: async () => ({
          id: 77001,
          orderNo: "WOO-30799",
          status: "NOT_SHIPPED",
          productionStatus: "IN_PROGRESS",
        }),
        listMosForSalesOrder: async () => [
          { id: 88001, salesOrderId: 77001, status: "IN_PROGRESS" },
        ],
        env: { GHL_ECOM_SYNC_MODE: "live" },
      },
    );

    expect(resLive).toMatchObject({
      ok: true,
      lane: "woo",
      wooOrderId: "30799",
      stage: "in_production",
      ghlEventEmitted: true,
    });
    expect(sentEvents).toHaveLength(1);
    expect(sentEvents[0]?.name).toBe(GHL_ECOM_STAGE_PUSH_EVENT);
    expect(sentEvents[0]?.data).toMatchObject({
      wooOrderId: "30799",
      targetStage: "in_production",
      katanaSoId: 77001,
      katanaMoIds: [88001],
    });

    // order_intake remains completely untouched
    expect(
      await db.select({ id: order_intake.id }).from(order_intake),
    ).toHaveLength(0);

    // 2. Log mode updates mirror to dispatched, emits ZERO events
    sentEvents.length = 0;
    const resLog = await runSyncKatanaOrderStatus(
      { event: { data: { salesOrderId: 77001 } }, step },
      {
        getDb,
        fetchSalesOrder: async () => ({
          id: 77001,
          orderNo: "WOO-30799",
          status: "NOT_SHIPPED",
          productionStatus: "DONE",
        }),
        listMosForSalesOrder: async () => [
          { id: 88001, salesOrderId: 77001, status: "DONE" },
        ],
        env: { GHL_ECOM_SYNC_MODE: "log" },
      },
    );
    expect(resLog).toMatchObject({
      ok: true,
      lane: "woo",
      stage: "dispatched",
      ghlEventEmitted: false,
    });
    expect(sentEvents).toHaveLength(0);

    const [updatedMirror] = await db
      .select()
      .from(ecommerce_order_mirrors)
      .where(eq(ecommerce_order_mirrors.woo_order_id, "30799"));
    expect(updatedMirror?.ecommerce_stage).toBe("dispatched");

    // 3. runKatanaMoDone resolves WOO-* mirror MO with ZERO fetch calls (QA-R9-04)
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const moSent: Array<{ name: string; data: Record<string, unknown> }> = [];
    const moStep: MoDoneStepLike = {
      run: async (_id, fn) => fn(),
      sleep: async () => undefined,
      sendEvent: async (_id, payload) => {
        moSent.push({ name: payload.name, data: payload.data });
      },
    };
    const moRes = await runKatanaMoDone(
      { event: { data: { manufacturingOrderId: 88001 } }, step: moStep },
      { getDb },
    );
    expect(moRes).toEqual({ ok: true, salesOrderId: 77001 });
    expect(moSent).toHaveLength(1);
    expect(fetchSpy).not.toHaveBeenCalled();

    await pglite.close();
  });
});

describe("Part 1.3 — wooGhlEcomUpsert rate-limit throttle", () => {
  it("matches pushGhlEcomStage throttle (20 / 10s)", () => {
    expect(optsOf(wooGhlEcomUpsert).throttle).toEqual({
      limit: 20,
      period: "10s",
    });
    expect(optsOf(wooGhlEcomUpsert).throttle).toEqual(
      optsOf(pushGhlEcomStage).throttle,
    );
  });
});

describe("Part 1.4 — Controlled FIN-TST-CANARY-01 full write-through option", () => {
  it("allows fullWriteThrough ONLY when _ccpatio_canary_full_write_through=1 AND 100% of line items are FIN-TST-CANARY-01", () => {
    const canaryFull = wooOrder({
      customer_note: "Option A Canary — TEST DO NOT BUILD",
      line_items: [
        { id: 1, name: "Canary", sku: CANARY_WRITE_THROUGH_SKU, quantity: 1, meta_data: [] },
      ],
      meta_data: [{ key: CANARY_FULL_WRITE_THROUGH_META_KEY, value: "1" }],
    });
    expect(isControlledCanaryFullWriteThrough(canaryFull)).toBe(true);
    const detFull = detectTestOrderMarkers(canaryFull);
    expect(detFull.isTestOrder).toBe(true);
    expect(detFull.fullWriteThrough).toBe(true);

    // Katana SO additionalInfo carries TEST DO NOT BUILD
    const soPayload = mapWooOrderToKatanaSalesOrder(canaryFull);
    expect(soPayload.additionalInfo).toContain("TEST DO NOT BUILD");

    // Default canary (no flag) remains gated
    const canaryDefault = wooOrder({
      customer_note: "Option A Canary — TEST DO NOT BUILD",
      line_items: [{ id: 1, name: "Canary", sku: CANARY_WRITE_THROUGH_SKU, quantity: 1 }],
    });
    expect(isControlledCanaryFullWriteThrough(canaryDefault)).toBe(false);
    expect(detectTestOrderMarkers(canaryDefault).fullWriteThrough).toBe(false);

    // Mixed cart with ANY non-canary SKU is strictly denied even with flag="1"
    const mixedOrder = wooOrder({
      customer_note: "TEST DO NOT BUILD",
      line_items: [
        { id: 1, name: "Canary", sku: CANARY_WRITE_THROUGH_SKU, quantity: 1 },
        { id: 2, name: "Real Sofa", sku: "FIN-BRV-ARM-SOF-72X34", quantity: 1 },
      ],
      meta_data: [{ key: CANARY_FULL_WRITE_THROUGH_META_KEY, value: "1" }],
    });
    expect(isControlledCanaryFullWriteThrough(mixedOrder)).toBe(false);
    expect(detectTestOrderMarkers(mixedOrder).fullWriteThrough).toBe(false);

    // Event gate reader preserves fullWriteThrough boolean
    expect(
      readWooTestOrderGate({
        _ccpatio_test_order: { isTestOrder: true, fullWriteThrough: true, badgeLabel: "TEST" },
      }),
    ).toEqual({ isTestOrder: true, fullWriteThrough: true, badgeLabel: "TEST" });
  });
});

describe("Part 2 — Phoenix Factory Will Call street address & token-health guards", () => {
  it("enriches Phoenix Factory Will Call meta with 2628 E Adams St and pickup note while preserving 85043 label/zip", () => {
    const rates = buildPickupRates();
    expect(rates).toHaveLength(1);
    expect(rates[0]?.label).toBe(RATE_LABEL_WILLCALL_FACTORY_PHOENIX);
    expect(rates[0]?.meta.postalCode).toBe("85043");
    expect(String(rates[0]?.meta.address)).toContain("2628 E Adams St");
    expect(String(rates[0]?.meta.pickupNote)).toContain(
      "We will notify you as soon as fabrication and inspection are complete to schedule pickup",
    );
  });

  it("token-health.ts checks woocommerce_rest / env fallback and skips unconfigured Clover without daily authFailed DLQ storm", () => {
    const src = read("src/server/mdm/token-health.ts");
    expect(src).toContain("hydrateWooConnectionFromDb");
    expect(src).toContain("WOOCOMMERCE_CONSUMER_KEY");
    expect(src).toContain("Clover POS not configured — skipped");
  });
});

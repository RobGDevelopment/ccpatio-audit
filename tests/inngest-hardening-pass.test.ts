import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DLQ_ALERT_UNDELIVERED_TAG,
  globalDlqHandler,
  handleFunctionFailed,
  recordDlqEvent,
} from "@/inngest/dlq";
import { pushGhlEcomStage } from "@/inngest/ghl-ecom-stage-push";
import { katanaCatalogReconcile } from "@/inngest/katana-catalog-reconcile";
import {
  GHL_ECOM_STAGE_PUSH_EVENT,
  runSyncKatanaOrderStatus,
  type OrderStatusStepLike,
} from "@/inngest/katana-order-status";
import { healKatanaVariantSkuFn } from "@/inngest/katana-variant-heal";
import { wooGhlEcomUpsert } from "@/inngest/woo-ghl-ecom-upsert";
import { processWooCommerceOrder } from "@/inngest/woo-order";
import {
  dlq_events,
  ecommerce_order_mirrors,
} from "@/server/db/schema";
import {
  VARIANT_HEAL_DEDUPE_WINDOW_MS,
  VARIANT_HEAL_ECHO_WINDOW_MS,
  formatVariantHealWindowBucket,
  hasLocalVariantMapping,
  shouldEnqueueKatanaVariantHeal,
} from "@/server/katana/variant-heal-prefilter";
import { KATANA_TENANT_CONCURRENCY } from "@/server/sre/katana-throttle";

const ROOT = process.cwd();

function optsOf(fn: unknown): Record<string, unknown> {
  return ((fn as { opts?: Record<string, unknown> }).opts ?? {}) as Record<string, unknown>;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Task 1 — Global DLQ Handler persists cleanly with zero unhandled throws", () => {
  it("persists real dlq_events row in PGlite even when OH_CRAP_ADMIN_EMAIL is unset (no throw)", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const pg = new PGlite();
    await pg.exec(`
      CREATE TABLE "dlq_events" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "run_id" text NOT NULL UNIQUE,
        "function_id" text NOT NULL,
        "event_id" text,
        "event_name" text NOT NULL,
        "error_name" text,
        "error_message" text NOT NULL,
        "error_stack" text,
        "original_event" jsonb NOT NULL,
        "alert_sent" boolean DEFAULT false NOT NULL,
        "alert_attempts" integer DEFAULT 0 NOT NULL,
        "alert_last_error" text,
        "alert_next_at" timestamptz,
        "status" text DEFAULT 'open' NOT NULL,
        "created_at" timestamptz DEFAULT now() NOT NULL,
        "updated_at" timestamptz DEFAULT now() NOT NULL
      );
    `);
    const db = drizzle(pg);

    const out = await handleFunctionFailed(
      {
        function_id: "ccpatio-middleware-system-health-ping",
        run_id: "01M92CKDR0N5NKTHA9JDNMWSX7",
        error: { name: "Error", message: "Health check failed for: WooCommerce, Clover" },
        event: { id: "evt-1", name: "inngest/scheduled.timer", data: {} },
      },
      {
        record: (input) => recordDlqEvent(input, db as never),
        isAlertSent: async () => false,
        markAlertSent: async () => undefined,
        alert: async () => ({
          ok: false,
          error: "OH_CRAP_ADMIN_EMAIL (or ADMIN_ALERT_EMAIL) is not set — alert logged only.",
        }),
      },
      { attempt: 0, maxAttempts: 5 },
    );

    expect(out).toEqual({
      status: "recorded",
      inserted: true,
      alerted: false,
      alertFailure: "ADMIN_EMAIL_NOT_CONFIGURED",
    });

    const rows = await db.select().from(dlq_events);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.run_id).toBe("01M92CKDR0N5NKTHA9JDNMWSX7");
    expect(rows[0]?.alert_sent).toBe(false);
    expect(
      spy.mock.calls.map((c) => String(c[0])).some((line) => line.includes(DLQ_ALERT_UNDELIVERED_TAG)),
    ).toBe(true);

    await pg.close();
  });

  it("globalDlqHandler runs at negative priority so DLQ bookkeeping never preempts customer orders", () => {
    expect(optsOf(globalDlqHandler).priority).toEqual({ run: "-25" });
  });
});

describe("Task 2 — Variant heal Postgres pre-filter, windowed dedupe, singleton & low priority", () => {
  it("skips no_local_mapping and recent_hub_echo in real PGlite Postgres, and allows stale mapped variants", async () => {
    const pg = new PGlite();
    await pg.exec(`
      CREATE TYPE "item_type" AS ENUM ('finished_good', 'raw_material', 'sub_assembly', 'placeholder');
      CREATE TABLE "sku_mappings" (
        "id" serial PRIMARY KEY NOT NULL,
        "global_sku" text NOT NULL UNIQUE,
        "katana_variant_id" integer,
        "updated_at" timestamp DEFAULT now() NOT NULL
      );
      CREATE TABLE "logistics_profiles" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        "variant_sku" text NOT NULL UNIQUE,
        "katana_variant_id" integer UNIQUE,
        "updated_at" timestamptz DEFAULT now() NOT NULL
      );
    `);
    const db = drizzle(pg);
    const now = new Date("2026-12-05T16:10:00.000Z");

    // 1. Unmapped variant -> skipped as no_local_mapping
    expect(
      await shouldEnqueueKatanaVariantHeal(999001, { db: db as never, now }),
    ).toEqual({ shouldEnqueue: false, reason: "no_local_mapping" });
    expect(await hasLocalVariantMapping(999001, db as never)).toBe(false);

    // 2. Recently updated by Hub (2 seconds ago) -> skipped as recent_hub_echo
    await pg.query(
      `INSERT INTO sku_mappings (global_sku, katana_variant_id, updated_at) VALUES ($1, $2, $3)`,
      ["PWD-FANUC-GRAY", 42049886, new Date(now.getTime() - 2_000)],
    );
    expect(
      await shouldEnqueueKatanaVariantHeal(42049886, { db: db as never, now }),
    ).toEqual({ shouldEnqueue: false, reason: "recent_hub_echo" });
    expect(await hasLocalVariantMapping(42049886, db as never)).toBe(true);

    // 3. Stale mapped variant (> echo window) -> allowed through
    await pg.query(
      `INSERT INTO sku_mappings (global_sku, katana_variant_id, updated_at) VALUES ($1, $2, $3)`,
      [
        "FIN-BRV-CHR-CLUB",
        42049900,
        new Date(now.getTime() - VARIANT_HEAL_ECHO_WINDOW_MS - 60_000),
      ],
    );
    expect(
      await shouldEnqueueKatanaVariantHeal(42049900, { db: db as never, now }),
    ).toEqual({ shouldEnqueue: true, reason: "needs_check" });

    // 4. Variant mapped only in logistics_profiles -> allowed through
    await pg.query(
      `INSERT INTO logistics_profiles (variant_sku, katana_variant_id, updated_at) VALUES ($1, $2, $3)`,
      ["FIN-LOG-ONLY", 42049901, new Date(now.getTime() - 3600_000)],
    );
    expect(
      await shouldEnqueueKatanaVariantHeal(42049901, { db: db as never, now }),
    ).toEqual({ shouldEnqueue: true, reason: "needs_check" });
    expect(await hasLocalVariantMapping(42049901, db as never)).toBe(true);

    await pg.close();
  });

  it("formatVariantHealWindowBucket collapses bursts inside one 15-minute bucket", () => {
    const t0 = new Date("2026-12-05T16:07:03.000Z");
    const t1 = new Date("2026-12-05T16:07:19.000Z");
    const tNext = new Date(t0.getTime() + VARIANT_HEAL_DEDUPE_WINDOW_MS);
    expect(formatVariantHealWindowBucket(t0)).toBe(formatVariantHealWindowBucket(t1));
    expect(formatVariantHealWindowBucket(tNext)).not.toBe(formatVariantHealWindowBucket(t0));
  });

  it("configures singleton, priority -50, throttle, and KATANA_TENANT_CONCURRENCY on heal-katana-variant-sku & katana-catalog-reconcile", () => {
    const healOpts = optsOf(healKatanaVariantSkuFn);
    expect(healOpts.id).toBe("heal-katana-variant-sku");
    expect(healOpts.singleton).toEqual({ key: "event.data.variantId", mode: "skip" });
    expect(healOpts.priority).toEqual({ run: "-50" });
    expect(healOpts.throttle).toEqual({ limit: 10, period: "1m" });
    expect(healOpts.concurrency).toEqual([
      { limit: 1, key: "event.data.variantId" },
      KATANA_TENANT_CONCURRENCY,
    ]);

    const recOpts = optsOf(katanaCatalogReconcile);
    expect(recOpts.id).toBe("katana-catalog-reconcile");
    expect(recOpts.singleton).toEqual({ mode: "skip" });
    expect(recOpts.priority).toEqual({ run: "-50" });
    expect(recOpts.throttle).toEqual({ limit: 30, period: "1m" });
  });
});

describe("Task 3 — Priority +100 on paying customer flows & Inngest Sessions order_id correlation", () => {
  it("sets priority: { run: '100' } on process-woocommerce-order, woo-ghl-ecom-upsert, and push-ghl-ecom-stage", () => {
    expect(optsOf(processWooCommerceOrder).priority).toEqual({ run: "100" });
    expect(optsOf(wooGhlEcomUpsert).priority).toEqual({ run: "100" });
    expect(optsOf(pushGhlEcomStage).priority).toEqual({ run: "100" });
  });

  it("emits meta.sessions.order_id on ghl/ecom_stage.push_requested from runSyncKatanaOrderStatus", async () => {
    const pg = new PGlite();
    await pg.exec(`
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
    const db = drizzle(pg);
    await db.insert(ecommerce_order_mirrors).values({
      woo_order_id: "30812",
      correlation_key: "woo:30812",
      ecommerce_stage: "order_paid",
      fulfillment_mode: "FACTORY_WILL_CALL_PHOENIX",
      katana_so_id: 91001,
      katana_mo_ids: [92001],
    });

    const sent: Array<{
      name: string;
      data: Record<string, unknown>;
      meta?: { sessions?: Record<string, string> };
    }> = [];
    const step: OrderStatusStepLike = {
      run: async (_id, fn) => fn(),
      sendEvent: async (_id, payload) => {
        sent.push({
          name: payload.name,
          data: payload.data as unknown as Record<string, unknown>,
          meta: payload.meta,
        });
      },
    };

    await runSyncKatanaOrderStatus(
      { event: { data: { salesOrderId: 91001 } }, step },
      {
        getDb: () => db as never,
        fetchSalesOrder: async () => ({
          id: 91001,
          orderNo: "WOO-30812",
          status: "NOT_SHIPPED",
          productionStatus: "IN_PROGRESS",
        }),
        listMosForSalesOrder: async () => [
          { id: 92001, salesOrderId: 91001, status: "IN_PROGRESS" },
        ],
        env: { GHL_ECOM_SYNC_MODE: "live" },
      },
    );

    expect(sent).toHaveLength(1);
    expect(sent[0]?.name).toBe(GHL_ECOM_STAGE_PUSH_EVENT);
    expect(sent[0]?.meta).toEqual({ sessions: { order_id: "30812" } });

    await pg.close();
  });

  it("attaches meta.sessions.order_id in Woo webhook route and quarantine replay", () => {
    const wooRoute = fs.readFileSync(
      path.join(ROOT, "src/app/api/webhooks/woocommerce/route.ts"),
      "utf8",
    );
    const wooActions = fs.readFileSync(
      path.join(ROOT, "src/app/admin/quarantine/woo-actions.ts"),
      "utf8",
    );
    expect(wooRoute).toMatch(/meta:\s*\{\s*sessions:\s*\{\s*order_id:\s*String\(order\.id\)/);
    expect(wooActions).toMatch(/meta:\s*\{\s*sessions:\s*\{\s*order_id:\s*String\(order\.id\)/);
  });
});

describe("Task 5 — docs/architecture/inngest-protocols.md codification", () => {
  it("documents all 6 mandatory Inngest protocol guardrails", () => {
    const rulePath = path.join(ROOT, "docs/architecture/inngest-protocols.md");
    expect(fs.existsSync(rulePath)).toBe(true);
    const mdc = fs.readFileSync(rulePath, "utf8");
    expect(mdc).toContain('priority: { run: "100" }');
    expect(mdc).toContain('priority: { run: "-50" }');
    expect(mdc).toContain("throttle");
    expect(mdc).toContain("rateLimit");
    expect(mdc).toContain("singleton");
    expect(mdc).toContain("NonRetriableError");
    expect(mdc).toContain("meta: { sessions: { order_id:");
    expect(mdc).toContain("INNGEST_SIGNING_KEY_FALLBACK");
  });
});

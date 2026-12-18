import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ALERT_RETRY_CRON,
  ALERT_RETRY_FUNCTION_ID,
  getAlertRetryMode,
  retryUndeliveredAlerts,
  runAlertRetryBatch,
} from "@/inngest/alert-retry";
import {
  DLQ_ALERT_MAX_ATTEMPTS,
  computeAlertNextAt,
  handleFunctionFailed,
  markDlqAlertSent,
  recordDlqAlertFailure,
  recordDlqEvent,
  recordDlqEventWithId,
  redactAlertText,
  scrubSecretText,
  upsertDlqNotification,
} from "@/inngest/dlq";
import {
  inngestFunctions,
  sendStaffFeedbackDigestEmail,
} from "@/inngest/functions";
import { dlq_events, hub_notifications } from "@/server/db/schema";

const ROOT = process.cwd();

async function createAlertRetryTestDb() {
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
      "status" text DEFAULT 'open' NOT NULL,
      "created_at" timestamptz DEFAULT now() NOT NULL,
      "updated_at" timestamptz DEFAULT now() NOT NULL
    );
  `);
  const migration0090 = fs.readFileSync(
    path.join(
      ROOT,
      "src/server/db/migrations/0090_hub_notifications_and_alert_retry.sql",
    ),
    "utf8",
  );
  // Strip Drizzle breakpoint comments and execute real migration 0090 DDL in PGlite.
  await pg.exec(migration0090.replace(/-->\s*statement-breakpoint/g, ""));
  return { pg, db: drizzle(pg) };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PR-02 alert retry + hub_notifications", () => {
  it("failed email increments alert_attempts=1, redacts error, sets alert_next_at=now+2^n min; success sets alert_sent=true", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { pg, db } = await createAlertRetryTestDb();
    try {
      const t0 = new Date("2026-12-17T12:00:00.000Z");
      const outFail = await handleFunctionFailed(
        {
          function_id: "ccpatio-middleware-process-woocommerce-order",
          run_id: "run-fail-1",
          error: { name: "Error", message: "Order sync failed for buyer@example.com" },
          event: { id: "evt-1", name: "woo.order.validated", data: { id: 901 } },
        },
        {
          record: (input) => recordDlqEvent(input, db as never),
          resolveRowId: async (runId) => {
            const [r] = await db
              .select({ id: dlq_events.id })
              .from(dlq_events)
              .where(eq(dlq_events.run_id, runId))
              .limit(1);
            return r?.id ?? null;
          },
          upsertNotification: (input) => upsertDlqNotification(input, db as never),
          isAlertSent: async () => false,
          markAlertSent: (runId) => markDlqAlertSent(runId, db as never, t0),
          recordAlertFailure: (runId, err) =>
            recordDlqAlertFailure(runId, err, db as never, t0),
          alert: async () => ({
            ok: false,
            error:
              "Resend failed (503): Bearer super-secret-token for owner@example.com card 4111-2222-3333-4444",
          }),
        },
      );

      expect(outFail).toEqual({
        status: "recorded",
        inserted: true,
        alerted: false,
        alertFailure: "RESEND_HTTP_503",
      });

      const [dlqRow] = await db
        .select()
        .from(dlq_events)
        .where(eq(dlq_events.run_id, "run-fail-1"));
      expect(dlqRow).toBeDefined();
      expect(dlqRow!.alert_sent).toBe(false);
      expect(dlqRow!.alert_attempts).toBe(1);
      expect(dlqRow!.alert_next_at?.toISOString()).toBe(
        computeAlertNextAt(1, t0).toISOString(),
      );
      expect(dlqRow!.alert_last_error).not.toContain("super-secret-token");
      expect(dlqRow!.alert_last_error).not.toContain("owner@example.com");
      expect(dlqRow!.alert_last_error).not.toContain("4111-2222-3333-4444");
      expect(dlqRow!.alert_last_error).toContain("[REDACTED]@example.com");

      // Notification row was upserted with source='dlq' and source_key='dlq:<id>'
      const notifications = await db.select().from(hub_notifications);
      expect(notifications).toHaveLength(1);
      expect(notifications[0]?.source).toBe("dlq");
      expect(notifications[0]?.source_key).toBe(`dlq:${dlqRow!.id}`);
      expect(notifications[0]?.severity).toBe("critical");
      expect(notifications[0]?.body).not.toContain("buyer@example.com");

      // Success case marks alert_sent=true and clears retry error/schedule
      const t1 = new Date("2026-12-17T12:05:00.000Z");
      const outOk = await handleFunctionFailed(
        {
          function_id: "ccpatio-middleware-process-woocommerce-order",
          run_id: "run-ok-1",
          error: { name: "Error", message: "Transient glitch" },
          event: { id: "evt-2", name: "woo.order.validated", data: { id: 902 } },
        },
        {
          record: (input) => recordDlqEvent(input, db as never),
          resolveRowId: async (runId) => {
            const [r] = await db
              .select({ id: dlq_events.id })
              .from(dlq_events)
              .where(eq(dlq_events.run_id, runId))
              .limit(1);
            return r?.id ?? null;
          },
          upsertNotification: (input) => upsertDlqNotification(input, db as never),
          isAlertSent: async () => false,
          markAlertSent: (runId) => markDlqAlertSent(runId, db as never, t1),
          recordAlertFailure: (runId, err) =>
            recordDlqAlertFailure(runId, err, db as never, t1),
          alert: async () => ({
            ok: true,
            emailed: true,
            resolutionUrl: "https://hub.ccpatio.com/admin/dictionary",
          }),
        },
      );
      expect(outOk).toEqual({
        status: "recorded",
        inserted: true,
        alerted: true,
      });

      const [okRow] = await db
        .select()
        .from(dlq_events)
        .where(eq(dlq_events.run_id, "run-ok-1"));
      expect(okRow!.alert_sent).toBe(true);
      expect(okRow!.alert_attempts).toBe(0);
      expect(okRow!.alert_next_at).toBeNull();
      expect(okRow!.alert_last_error).toBeNull();
    } finally {
      spy.mockRestore();
      await pg.close();
    }
  });

  it("caps alert_attempts at 6 with 2^n minute exponential backoff", async () => {
    const { pg, db } = await createAlertRetryTestDb();
    try {
      await recordDlqEvent(
        {
          runId: "run-cap-test",
          functionId: "fn-cap",
          eventName: "evt.cap",
          errorMessage: "boom",
          originalEvent: {},
        },
        db as never,
      );

      const base = new Date("2026-12-17T12:00:00.000Z");
      for (let i = 1; i <= 8; i += 1) {
        const res = await recordDlqAlertFailure(
          "run-cap-test",
          `fail #${i}`,
          db as never,
          base,
        );
        const expectedAttempt = Math.min(i, DLQ_ALERT_MAX_ATTEMPTS);
        expect(res.alertAttempts).toBe(expectedAttempt);
        expect(res.alertNextAt.getTime() - base.getTime()).toBe(
          2 ** expectedAttempt * 60_000,
        );
      }

      const [row] = await db
        .select()
        .from(dlq_events)
        .where(eq(dlq_events.run_id, "run-cap-test"));
      expect(row!.alert_attempts).toBe(6);
    } finally {
      await pg.close();
    }
  });

  it("idempotency: two DLQ notification upserts for the same DLQ id produce exactly 1 hub_notifications row", async () => {
    const { pg, db } = await createAlertRetryTestDb();
    try {
      const id = "11111111-1111-4111-8111-111111111111";
      const first = await upsertDlqNotification(
        {
          dlqEventId: id,
          functionId: "fn-a",
          eventName: "evt.a",
          errorMessage: "first error",
        },
        db as never,
      );
      const second = await upsertDlqNotification(
        {
          dlqEventId: id,
          functionId: "fn-a",
          eventName: "evt.a",
          errorMessage: "duplicate redelivery",
        },
        db as never,
      );
      expect(first).toBe(true);
      expect(second).toBe(false);

      const rows = await db.select().from(hub_notifications);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.source_key).toBe(`dlq:${id}`);
    } finally {
      await pg.close();
    }
  });

  it("ALERT_RETRY_MODE defaults to log and sends 0 emails in log mode", async () => {
    expect(getAlertRetryMode({})).toBe("log");
    expect(getAlertRetryMode({ ALERT_RETRY_MODE: "log" })).toBe("log");
    expect(getAlertRetryMode({ ALERT_RETRY_MODE: "invalid" })).toBe("log");
    expect(getAlertRetryMode({ ALERT_RETRY_MODE: "live" })).toBe("live");

    const infoSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const { pg, db } = await createAlertRetryTestDb();
    try {
      await db.insert(dlq_events).values({
        run_id: "run-due-log",
        function_id: "fn-due",
        event_name: "evt.due",
        error_message: "boom",
        original_event: {},
        alert_sent: false,
        alert_attempts: 1,
        alert_next_at: new Date("2026-12-17T11:50:00.000Z"),
      });

      const alertFn = vi.fn();
      const res = await runAlertRetryBatch({
        db: db as never,
        env: { ALERT_RETRY_MODE: "log" },
        now: () => new Date("2026-12-17T12:00:00.000Z"),
        alert: alertFn,
      });

      expect(res).toEqual({
        mode: "log",
        dryRun: true,
        dueCount: 1,
        attempted: 0,
        sent: 0,
        failed: 0,
        skipped: 1,
      });
      expect(alertFn).not.toHaveBeenCalled();

      const [row] = await db
        .select()
        .from(dlq_events)
        .where(eq(dlq_events.run_id, "run-due-log"));
      expect(row!.alert_sent).toBe(false);
      expect(row!.alert_attempts).toBe(1);
    } finally {
      infoSpy.mockRestore();
      await pg.close();
    }
  });

  it("ALERT_RETRY_MODE=live retries only due rows with attempts<6 and marks alert_sent=true on success", async () => {
    const { pg, db } = await createAlertRetryTestDb();
    try {
      const now = new Date("2026-12-17T12:00:00.000Z");
      await db.insert(dlq_events).values([
        {
          run_id: "due-row",
          function_id: "process-woocommerce-order",
          event_name: "woo.order.validated",
          error_message: "db hiccup",
          original_event: { data: { id: 777 } },
          alert_sent: false,
          alert_attempts: 1,
          alert_next_at: new Date("2026-12-17T11:55:00.000Z"),
        },
        {
          run_id: "future-row",
          function_id: "fn-future",
          event_name: "evt.future",
          error_message: "not due yet",
          original_event: {},
          alert_sent: false,
          alert_attempts: 1,
          alert_next_at: new Date("2026-12-17T12:15:00.000Z"),
        },
        {
          run_id: "exhausted-row",
          function_id: "fn-max",
          event_name: "evt.max",
          error_message: "hit cap",
          original_event: {},
          alert_sent: false,
          alert_attempts: 6,
          alert_next_at: new Date("2026-12-17T11:00:00.000Z"),
        },
        {
          run_id: "already-sent-row",
          function_id: "fn-sent",
          event_name: "evt.sent",
          error_message: "done",
          original_event: {},
          alert_sent: true,
          alert_attempts: 1,
          alert_next_at: new Date("2026-12-17T11:00:00.000Z"),
        },
      ]);

      const alertFn = vi.fn(async () => ({
        ok: true as const,
        emailed: true,
        resolutionUrl: "https://hub.ccpatio.com/admin/dictionary",
      }));

      const res = await runAlertRetryBatch({
        db: db as never,
        env: { ALERT_RETRY_MODE: "live" },
        now: () => now,
        alert: alertFn,
      });

      expect(res).toEqual({
        mode: "live",
        dryRun: false,
        dueCount: 1,
        attempted: 1,
        sent: 1,
        failed: 0,
        skipped: 0,
      });
      expect(alertFn).toHaveBeenCalledTimes(1);

      const [updated] = await db
        .select()
        .from(dlq_events)
        .where(eq(dlq_events.run_id, "due-row"));
      expect(updated!.alert_sent).toBe(true);
      expect(updated!.alert_attempts).toBe(2);
      expect(updated!.alert_next_at).toBeNull();
      expect(updated!.alert_last_error).toBeNull();
    } finally {
      await pg.close();
    }
  });

  it("concurrency idempotency: concurrent cron runs send at most 1 email for the same due row", async () => {
    const { pg, db } = await createAlertRetryTestDb();
    try {
      const now = new Date("2026-12-17T12:00:00.000Z");
      await db.insert(dlq_events).values({
        run_id: "concurrent-row",
        function_id: "fn-race",
        event_name: "evt.race",
        error_message: "race error",
        original_event: {},
        alert_sent: false,
        alert_attempts: 1,
        alert_next_at: new Date("2026-12-17T11:50:00.000Z"),
      });

      const alertFn = vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 15));
        return {
          ok: true as const,
          emailed: true,
          resolutionUrl: "https://hub.ccpatio.com/admin/quarantine",
        };
      });

      const [runA, runB] = await Promise.all([
        runAlertRetryBatch({
          db: db as never,
          env: { ALERT_RETRY_MODE: "live" },
          now: () => now,
          alert: alertFn,
        }),
        runAlertRetryBatch({
          db: db as never,
          env: { ALERT_RETRY_MODE: "live" },
          now: () => now,
          alert: alertFn,
        }),
      ]);

      expect(alertFn).toHaveBeenCalledTimes(1);
      expect(runA.sent + runB.sent).toBe(1);
      expect(runA.attempted + runB.attempted).toBe(1);

      const [row] = await db
        .select()
        .from(dlq_events)
        .where(eq(dlq_events.run_id, "concurrent-row"));
      expect(row!.alert_sent).toBe(true);
    } finally {
      await pg.close();
    }
  });

  it("F2 & F3: picks up null alert_next_at rows and redacts emails, cards, and secrets in retry email body", async () => {
    const { pg, db } = await createAlertRetryTestDb();
    try {
      const now = new Date("2026-12-17T12:00:00.000Z");
      await db.insert(dlq_events).values({
        run_id: "pre-0090-null-schedule",
        function_id: "process-woocommerce-order",
        event_name: "woo.order.validated",
        error_message:
          "Failed with Bearer tok_secret_999 for jane.doe@customer.com card 4111-2222-3333-4444",
        original_event: { data: { id: 888 } },
        alert_sent: false,
        alert_attempts: 0,
        alert_next_at: null,
      });

      const sentMessages: string[] = [];
      const alertFn = vi.fn(async (input: { message: string }) => {
        sentMessages.push(input.message);
        return {
          ok: true as const,
          emailed: true,
          resolutionUrl: "https://hub.ccpatio.com/admin/dictionary",
        };
      });

      const dryRun = await runAlertRetryBatch({
        db: db as never,
        env: { ALERT_RETRY_MODE: "log" },
        now: () => now,
        alert: alertFn,
      });
      expect(dryRun.dueCount).toBe(1);
      expect(alertFn).not.toHaveBeenCalled();

      const live = await runAlertRetryBatch({
        db: db as never,
        env: { ALERT_RETRY_MODE: "live" },
        now: () => now,
        alert: alertFn,
      });
      expect(live).toEqual({
        mode: "live",
        dryRun: false,
        dueCount: 1,
        attempted: 1,
        sent: 1,
        failed: 0,
        skipped: 0,
      });
      expect(sentMessages).toHaveLength(1);
      expect(sentMessages[0]).not.toContain("tok_secret_999");
      expect(sentMessages[0]).not.toContain("jane.doe@customer.com");
      expect(sentMessages[0]).not.toContain("4111-2222-3333-4444");
      expect(sentMessages[0]).toContain("[REDACTED]@customer.com");
      expect(sentMessages[0]).toContain("[REDACTED_CARD]");

      const [updated] = await db
        .select()
        .from(dlq_events)
        .where(eq(dlq_events.run_id, "pre-0090-null-schedule"));
      expect(updated!.alert_sent).toBe(true);
      expect(updated!.alert_attempts).toBe(1);
    } finally {
      await pg.close();
    }
  });

  it("F4 & F5: recordDlqEventWithId resolves existing id on conflict for deterministic dlq:<id> source_key, and recordDlqAlertFailure increments atomically in SQL", async () => {
    const { pg, db } = await createAlertRetryTestDb();
    try {
      const first = await recordDlqEventWithId(
        {
          runId: "run-idempotent-uuid",
          functionId: "process-woocommerce-order",
          eventName: "woo.order.validated",
          errorMessage: "boom",
          originalEvent: { data: { id: 101 } },
        },
        db as never,
      );
      expect(first.inserted).toBe(true);
      expect(first.id).toBeTruthy();

      const second = await recordDlqEventWithId(
        {
          runId: "run-idempotent-uuid",
          functionId: "process-woocommerce-order",
          eventName: "woo.order.validated",
          errorMessage: "boom duplicate",
          originalEvent: { data: { id: 101 } },
        },
        db as never,
      );
      expect(second.inserted).toBe(false);
      expect(second.id).toBe(first.id);

      // handleFunctionFailed on conflict delivery still upserts source_key = dlq:<dlq_events.id> (never dlq:<runId>)
      const out = await handleFunctionFailed(
        {
          function_id: "process-woocommerce-order",
          run_id: "run-idempotent-uuid",
          error: { name: "Error", message: "boom duplicate" },
          event: { id: "evt-dup", name: "woo.order.validated", data: { id: 101 } },
        },
        {
          record: (input) => recordDlqEvent(input, db as never),
          recordWithId: (input) => recordDlqEventWithId(input, db as never),
          upsertNotification: (input) => upsertDlqNotification(input, db as never),
          isAlertSent: async () => false,
          markAlertSent: (runId) => markDlqAlertSent(runId, db as never),
          recordAlertFailure: (runId, err) =>
            recordDlqAlertFailure(runId, err, db as never),
          alert: async () => ({
            ok: true,
            emailed: true,
            resolutionUrl: "https://hub.ccpatio.com/admin/dictionary",
          }),
        },
      );
      expect(out).toMatchObject({
        status: "recorded",
        inserted: false,
      });

      const notifications = await db.select().from(hub_notifications);
      expect(notifications).toHaveLength(1);
      expect(notifications[0]?.source_key).toBe(`dlq:${first.id}`);
      expect(notifications[0]?.source_key).not.toBe("dlq:run-idempotent-uuid");

      // Atomic SQL increment on concurrent recordDlqAlertFailure calls
      await recordDlqEvent(
        {
          runId: "run-atomic-inc",
          functionId: "fn-atomic",
          eventName: "evt.atomic",
          errorMessage: "err",
          originalEvent: {},
        },
        db as never,
      );
      const t = new Date("2026-12-17T12:00:00.000Z");
      await Promise.all([
        recordDlqAlertFailure("run-atomic-inc", "fail A", db as never, t),
        recordDlqAlertFailure("run-atomic-inc", "fail B", db as never, t),
        recordDlqAlertFailure("run-atomic-inc", "fail C", db as never, t),
      ]);
      const [atomicRow] = await db
        .select()
        .from(dlq_events)
        .where(eq(dlq_events.run_id, "run-atomic-inc"));
      expect(atomicRow!.alert_attempts).toBe(3);

      // Verify dlq.ts does NOT fall back to `dlq:<runId>`
      const dlqSrc = fs.readFileSync(path.join(ROOT, "src/inngest/dlq.ts"), "utf8");
      expect(dlqSrc).not.toContain("resolvedId ?? runId");
      expect(dlqSrc).toContain("${dlq_events.alert_attempts} + 1");
    } finally {
      await pg.close();
    }
  });

  it("alert-retry cron is registered in inngestFunctions with */10 * * * * and never replays business events", () => {
    expect(inngestFunctions).toContain(retryUndeliveredAlerts);
    const opts = ((retryUndeliveredAlerts as unknown as { opts?: Record<string, unknown> })
      .opts ?? {}) as Record<string, unknown>;
    expect(opts.id).toBe(ALERT_RETRY_FUNCTION_ID);
    expect(opts.triggers).toEqual([{ cron: ALERT_RETRY_CRON }]);
    expect(opts.priority).toEqual({ run: "-25" });

    const src = fs.readFileSync(path.join(ROOT, "src/inngest/alert-retry.ts"), "utf8");
    expect(src).not.toMatch(/inngest\.send\s*\(/);
  });

  it("send-staff-feedback-digest fails closed without RESEND_API_KEY and never uses re_placeholder", async () => {
    const fnSrc = fs.readFileSync(path.join(ROOT, "src/inngest/functions.ts"), "utf8");
    expect(fnSrc).not.toContain("re_placeholder");

    await expect(
      sendStaffFeedbackDigestEmail("<p>notes</p>", {
        env: { OH_CRAP_ADMIN_EMAIL: "owner@ccpatio.com" },
      }),
    ).rejects.toThrow(/RESEND_API_KEY/);

    await expect(
      sendStaffFeedbackDigestEmail("<p>notes</p>", {
        env: { RESEND_API_KEY: "re_test_key" },
      }),
    ).rejects.toThrow(/OH_CRAP_ADMIN_EMAIL/);

    const sent: Array<{ apiKey: string; from: string; to: string; subject: string; html: string }> =
      [];
    const res = await sendStaffFeedbackDigestEmail("<p>notes</p>", {
      env: {
        RESEND_API_KEY: "re_test_key",
        OH_CRAP_ADMIN_EMAIL: "owner@ccpatio.com",
        OH_CRAP_FROM_EMAIL: "CC Patio Alerts <alerts@ccpatio.com>",
      },
      sendEmail: async (payload) => {
        sent.push(payload);
      },
    });
    expect(res).toEqual({
      sent: true,
      to: "owner@ccpatio.com",
      from: "CC Patio Alerts <alerts@ccpatio.com>",
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.apiKey).toBe("re_test_key");
  });

  it("scrubSecretText and redactAlertText mask spaced labels and known credential prefixes while leaving ordinary words intact", () => {
    const sample =
      "Resend failed with api key re_live_AbCdEf1234567890xyzQ and realm token=qbo_live_tok_77aa88bb99cc while re_rendered retry_count=2 re_sync_queue_items";
    const scrubbed = scrubSecretText(sample);
    expect(scrubbed).not.toContain("re_live_AbCdEf1234567890xyzQ");
    expect(scrubbed).not.toContain("qbo_live_tok_77aa88bb99cc");
    expect(scrubbed).toContain("[REDACTED]");
    expect(scrubbed).toContain("re_rendered");
    expect(scrubbed).toContain("retry_count=2");
    expect(scrubbed).toContain("re_sync_queue_items");

    // Bare prefixes without a label and spaced/underscored/generic labels
    const extra = redactAlertText(
      "sk_live_AbCd12345678 whsec_998877665544 re_AbCdEf1234567890 rt_token9876543210 client secret: topSecret99 access token=acc_999 passwd=hunter2 re_try re_sync_queue_items",
    );
    expect(extra).not.toContain("sk_live_AbCd12345678");
    expect(extra).not.toContain("whsec_998877665544");
    expect(extra).not.toContain("re_AbCdEf1234567890");
    expect(extra).not.toContain("rt_token9876543210");
    expect(extra).not.toContain("topSecret99");
    expect(extra).not.toContain("acc_999");
    expect(extra).not.toContain("hunter2");
    expect(extra).toContain("re_try");
    expect(extra).toContain("re_sync_queue_items");
  });

  it("scrubSecretText and redactAlertText resist ReDoS on 60 KB adversarial input and guard non-string inputs", () => {
    expect(scrubSecretText(null as unknown as string)).toBe("");
    expect(scrubSecretText(undefined as unknown as string)).toBe("");
    expect(scrubSecretText(12345 as unknown as string)).toBe("");
    expect(scrubSecretText({} as unknown as string)).toBe("");
    expect(redactAlertText(null as unknown as string)).toBe("");
    expect(redactAlertText(undefined as unknown as string)).toBe("");

    const adversarial = "-re_abcdefgh".repeat(5500);
    expect(adversarial.length).toBeGreaterThan(60_000);

    const t0 = performance.now();
    const scrubbed = scrubSecretText(adversarial);
    const scrubElapsedMs = performance.now() - t0;
    expect(scrubbed).toBe(adversarial);
    expect(scrubElapsedMs).toBeLessThan(25);

    const t1 = performance.now();
    const redacted = redactAlertText(adversarial);
    const redactElapsedMs = performance.now() - t1;
    expect(redacted.length).toBeLessThanOrEqual(500);
    expect(redactElapsedMs).toBeLessThan(25);
  });
});

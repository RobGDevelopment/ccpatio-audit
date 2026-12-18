/**
 * PR-02 — Retry undelivered owner Oh-Crap alerts on a bounded exponential schedule.
 *
 * Rules (ccpatio-alerting-and-ops):
 *   - Alerts retry, business events NEVER replay from here.
 *   - Mode flag: `ALERT_RETRY_MODE=log|live`, default `log` (dry-run, 0 emails sent).
 *   - Queries `alert_sent = false AND alert_attempts < 6 AND (alert_next_at IS NULL OR alert_next_at <= now())`.
 *   - Atomic conditional claim with `WHERE alert_sent = false AND (alert_next_at IS NULL OR alert_next_at <= now())`
 *     so concurrent cron executions send at most 1 email per due row.
 */
import { and, eq, isNull, lt, lte, or, sql } from "drizzle-orm";
import { inngest } from "@/inngest/client";
import {
  DLQ_ALERT_LAST_ERROR_MAX_CHARS,
  DLQ_ALERT_MAX_ATTEMPTS,
  classifyAlertFailure,
  computeAlertNextAt,
  redactAlertText,
} from "@/inngest/dlq";
import { resolveDlqContext } from "@/inngest/dlq-context";
import { logStructured } from "@/lib/log/structured";
import { sendOhCrapAlert, type OhCrapAlertResult } from "@/server/alerts/oh-crap";
import { getDb } from "@/server/db/client";
import { dlq_events } from "@/server/db/schema";

export const ALERT_RETRY_FUNCTION_ID = "retry-undelivered-owner-alerts";
export const ALERT_RETRY_CRON = "*/10 * * * *";
export const ALERT_RETRY_BATCH_LIMIT = 25;

export type AlertRetryMode = "log" | "live";

/** Read `ALERT_RETRY_MODE` through one helper. Default is always `"log"`. */
export function getAlertRetryMode(
  env: NodeJS.Dict<string> = process.env,
): AlertRetryMode {
  const raw = (env.ALERT_RETRY_MODE ?? "").trim().toLowerCase();
  return raw === "live" ? "live" : "log";
}

type AlertRetryDb = Pick<ReturnType<typeof getDb>, "select" | "update">;

export type AlertRetryBatchResult = {
  mode: AlertRetryMode;
  dryRun: boolean;
  dueCount: number;
  attempted: number;
  sent: number;
  failed: number;
  skipped: number;
};

export type AlertRetryDeps = {
  db?: AlertRetryDb;
  env?: NodeJS.Dict<string>;
  now?: () => Date;
  batchLimit?: number;
  alert?: (input: Parameters<typeof sendOhCrapAlert>[0]) => Promise<OhCrapAlertResult>;
};

/**
 * Find due undelivered DLQ alerts and retry email delivery when `ALERT_RETRY_MODE=live`.
 * Never replays the underlying business event.
 */
export async function runAlertRetryBatch(
  deps: AlertRetryDeps = {},
): Promise<AlertRetryBatchResult> {
  const db = deps.db ?? getDb();
  const mode = getAlertRetryMode(deps.env ?? process.env);
  const now = (deps.now ?? (() => new Date()))();
  const batchLimit = deps.batchLimit ?? ALERT_RETRY_BATCH_LIMIT;
  const sendAlert = deps.alert ?? sendOhCrapAlert;

  const isDuePredicate = or(
    isNull(dlq_events.alert_next_at),
    lte(dlq_events.alert_next_at, now),
  );

  const dueRows = await db
    .select({
      id: dlq_events.id,
      run_id: dlq_events.run_id,
      function_id: dlq_events.function_id,
      event_name: dlq_events.event_name,
      error_message: dlq_events.error_message,
      original_event: dlq_events.original_event,
      alert_attempts: dlq_events.alert_attempts,
      alert_next_at: dlq_events.alert_next_at,
    })
    .from(dlq_events)
    .where(
      and(
        eq(dlq_events.alert_sent, false),
        lt(dlq_events.alert_attempts, DLQ_ALERT_MAX_ATTEMPTS),
        isDuePredicate,
      ),
    )
    .orderBy(sql`${dlq_events.alert_next_at} ASC NULLS FIRST`)
    .limit(batchLimit);

  if (mode !== "live") {
    logStructured("info", "alert-retry-dry-run", {
      mode,
      dueCount: dueRows.length,
      dueIds: dueRows.map((r) => r.id),
    });
    return {
      mode,
      dryRun: true,
      dueCount: dueRows.length,
      attempted: 0,
      sent: 0,
      failed: 0,
      skipped: dueRows.length,
    };
  }

  let attempted = 0;
  let sent = 0;
  let failed = 0;
  let skipped = 0;

  for (const candidate of dueRows) {
    // Atomic claim before sending: advances alert_attempts and pushes alert_next_at
    // into the future under a WHERE alert_sent = false AND (alert_next_at IS NULL OR alert_next_at <= now) guard.
    // A concurrent cron run sees 0 updated rows and sends 0 duplicate emails.
    const nextAttempts = Math.min(candidate.alert_attempts + 1, DLQ_ALERT_MAX_ATTEMPTS);
    const nextBackoffAt = computeAlertNextAt(nextAttempts, now);

    const claimed = await db
      .update(dlq_events)
      .set({
        alert_attempts: sql`LEAST(${dlq_events.alert_attempts} + 1, ${DLQ_ALERT_MAX_ATTEMPTS})`,
        alert_next_at: nextBackoffAt,
        updated_at: now,
      })
      .where(
        and(
          eq(dlq_events.id, candidate.id),
          eq(dlq_events.alert_sent, false),
          lt(dlq_events.alert_attempts, DLQ_ALERT_MAX_ATTEMPTS),
          isDuePredicate,
        ),
      )
      .returning({
        id: dlq_events.id,
        run_id: dlq_events.run_id,
        function_id: dlq_events.function_id,
        event_name: dlq_events.event_name,
        error_message: dlq_events.error_message,
        original_event: dlq_events.original_event,
        alert_attempts: dlq_events.alert_attempts,
      });

    const row = claimed[0];
    if (!row) {
      skipped += 1;
      continue;
    }

    attempted += 1;
    const context = resolveDlqContext(row.function_id, row.original_event);
    let result: OhCrapAlertResult;
    let failureError: string | null = null;

    try {
      result = await sendAlert({
        reason: "function_failed",
        source: context.source ?? "system",
        externalId: context.externalId ?? row.run_id,
        ...(context.sku ? { sku: context.sku } : {}),
        ...(context.resolutionPath ? { resolutionPath: context.resolutionPath } : {}),
        message: `${row.function_id} exhausted retries (alert retry #${row.alert_attempts}): ${redactAlertText(row.error_message, 500)} [run ${row.run_id}]`,
      });
      if (!result.ok) {
        failureError = result.error;
      } else if (result.emailed !== true) {
        failureError = "RESEND_API_KEY_NOT_CONFIGURED";
      }
    } catch (error) {
      failureError = error instanceof Error ? error.message : String(error);
    }

    if (failureError === null) {
      await db
        .update(dlq_events)
        .set({
          alert_sent: true,
          alert_last_error: null,
          alert_next_at: null,
          updated_at: now,
        })
        .where(and(eq(dlq_events.id, row.id), eq(dlq_events.alert_sent, false)));
      sent += 1;
    } else {
      const sanitized = redactAlertText(failureError, DLQ_ALERT_LAST_ERROR_MAX_CHARS);
      const classified = classifyAlertFailure(failureError);
      await db
        .update(dlq_events)
        .set({
          alert_last_error: sanitized,
          alert_next_at: computeAlertNextAt(row.alert_attempts, now),
          updated_at: now,
        })
        .where(and(eq(dlq_events.id, row.id), eq(dlq_events.alert_sent, false)));
      logStructured("error", "dlq-alert-retry-failed", {
        dlqId: row.id,
        runId: row.run_id,
        functionId: row.function_id,
        alertAttempts: row.alert_attempts,
        ...classified,
      });
      failed += 1;
    }
  }

  return {
    mode,
    dryRun: false,
    dueCount: dueRows.length,
    attempted,
    sent,
    failed,
    skipped,
  };
}

export const retryUndeliveredAlerts = inngest.createFunction(
  {
    id: ALERT_RETRY_FUNCTION_ID,
    name: "Retry Undelivered Owner Alerts",
    triggers: [{ cron: ALERT_RETRY_CRON }],
    priority: { run: "-25" },
    singleton: { mode: "skip" },
    concurrency: { limit: 1 },
    retries: 1,
  },
  async ({ step }) =>
    step.run("retry-undelivered-dlq-alerts", () => runAlertRetryBatch()),
);

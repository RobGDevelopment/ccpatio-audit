/**
 * Phase 9 Task 3 + PR-02 — global dead-letter queue.
 *
 * Every Inngest function that exhausts its retries emits `inngest/function.failed`.
 * This handler persists one `dlq_events` row per failed run (idempotent on run_id),
 * upserts one `hub_notifications` row (`source_key = dlq:<id>`, ON CONFLICT DO NOTHING),
 * and then attempts the Oh-Crap email alert.
 *
 * Order of durability:
 *   1. DB row FIRST (`dlq_events`, idempotent on `run_id`)
 *   2. In-app notification upsert (`hub_notifications`, idempotent on `source_key`)
 *   3. Oh-Crap email alert
 *      - On success: `alert_sent = true`
 *      - On failure (`!ok`, `emailed: false`, or thrown error): increment `alert_attempts`
 *        (capped at 6), record redacted `alert_last_error`, schedule `alert_next_at = now + 2^n min`.
 */
import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { inngest } from "@/inngest/client";
import { resolveDlqContext } from "@/inngest/dlq-context";
import { logError, logStructured } from "@/lib/log/structured";
import { getDb } from "@/server/db/client";
import { dlq_events, hub_notifications } from "@/server/db/schema";
import { sendOhCrapAlert, type OhCrapAlertResult } from "@/server/alerts/oh-crap";

export const GLOBAL_DLQ_HANDLER_ID = "global-dlq-handler";

/** Keys whose values must never be persisted. */
export const DLQ_REDACT_KEY_PATTERN = /token|secret|authorization|password|api[_-]?key/i;
/** original_event larger than this is replaced by a summary. */
export const DLQ_MAX_EVENT_BYTES = 256 * 1024;
export const DLQ_MAX_STACK_CHARS = 8 * 1024;
export const DLQ_MAX_MESSAGE_CHARS = 4 * 1024;
export const DLQ_REDACTED = "[REDACTED]";

/** Bounded retry ceiling for undelivered Oh-Crap alerts (PR-02). */
export const DLQ_ALERT_MAX_ATTEMPTS = 6;
export const DLQ_ALERT_LAST_ERROR_MAX_CHARS = 500;

/** Recursively replace the value of any key matching the redaction pattern. */
export function redactSecrets(value: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value as object)) return "[Circular]";
  seen.add(value as object);
  if (Array.isArray(value)) {
    return value.map((item) => redactSecrets(item, seen));
  }
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    out[key] = DLQ_REDACT_KEY_PATTERN.test(key) ? DLQ_REDACTED : redactSecrets(child, seen);
  }
  return out;
}

/** Redact, then enforce the size cap. Never throws on odd input. */
export function prepareOriginalEvent(value: unknown): unknown {
  const redacted = redactSecrets(value);
  let serialized: string;
  try {
    serialized = JSON.stringify(redacted) ?? "null";
  } catch (error) {
    // Persist a marker instead of dropping the failure, and leave a trail for the operator.
    logError("dlq-original-event-unserializable", error);
    return { truncated: true, bytes: 0, keys: [], reason: "unserializable" };
  }
  const bytes = Buffer.byteLength(serialized, "utf8");
  if (bytes <= DLQ_MAX_EVENT_BYTES) return redacted;
  const keys =
    redacted !== null && typeof redacted === "object" && !Array.isArray(redacted)
      ? Object.keys(redacted as Record<string, unknown>)
      : [];
  return { truncated: true, bytes, keys };
}

/** Strip bearer tokens / key=value secrets / known credential prefixes that leak into free-text error messages. */
export function scrubSecretText(text: string): string {
  if (typeof text !== "string") return "";
  return text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, `Bearer ${DLQ_REDACTED}`)
    .replace(
      /("?(?:access[_ -]?token|refresh[_ -]?token|client[_ -]?secret|api[_ -]?key|authorization)"?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;)"'&}]+)/gi,
      `$1"${DLQ_REDACTED}"`,
    )
    .replace(
      /("?\b(?:token|secret|password|passwd|api_key|apikey)"?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;)"'&}]+)/gi,
      `$1"${DLQ_REDACTED}"`,
    )
    .replace(
      /\b(?:sk_live|sk_test|rk_live|rk_test|re_live|re_test|whsec|qbo_live_tok)_[A-Za-z0-9_-]{8,}\b/g,
      DLQ_REDACTED,
    )
    .replace(
      /\b(?:re|rt)_(?=[a-z_-]{0,64}[A-Z0-9])[A-Za-z0-9_-]{12,256}\b/g,
      DLQ_REDACTED,
    );
}

/**
 * Redact secrets, email local-parts (keeping domain), and card-like digit sequences
 * from alert text / excerpts, then truncate.
 */
export function redactAlertText(
  text: string,
  maxChars: number = DLQ_ALERT_LAST_ERROR_MAX_CHARS,
): string {
  const cleaned = scrubSecretText(text)
    .replace(
      /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@([A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24})\b/g,
      `${DLQ_REDACTED}@$1`,
    )
    .replace(/\b(?:\d[ -]?){12,18}\d\b/g, "[REDACTED_CARD]");
  return cleaned.length > maxChars ? `${cleaned.slice(0, Math.max(0, maxChars - 1))}…` : cleaned;
}

export function truncateStack(stack: string | null | undefined): string | null {
  if (!stack) return null;
  const scrubbed = scrubSecretText(stack);
  return scrubbed.length > DLQ_MAX_STACK_CHARS ? scrubbed.slice(0, DLQ_MAX_STACK_CHARS) : scrubbed;
}

/** Exponential backoff: now + 2^n minutes (where n is the 1-based attempt count, clamped to [1, 6]). */
export function computeAlertNextAt(attempts: number, now: Date = new Date()): Date {
  const clamped = Math.max(1, Math.min(Math.floor(attempts), DLQ_ALERT_MAX_ATTEMPTS));
  const delayMinutes = 2 ** clamped;
  return new Date(now.getTime() + delayMinutes * 60_000);
}

export type DlqRecordInput = {
  runId: string;
  functionId: string;
  eventId?: string | null;
  eventName: string;
  errorName?: string | null;
  errorMessage: string;
  errorStack?: string | null;
  originalEvent: unknown;
};

export type DlqNotificationInput = {
  dlqEventId: string;
  functionId: string;
  eventName: string;
  errorMessage: string;
};

type DlqDb = Pick<ReturnType<typeof getDb>, "insert" | "select" | "update">;

/**
 * INSERT ... ON CONFLICT (run_id) DO NOTHING and return `{ inserted, id }`.
 * On conflict, queries the existing `dlq_events` row by `run_id` so the
 * canonical row `id` is always resolved deterministically.
 */
export async function recordDlqEventWithId(
  input: DlqRecordInput,
  db: DlqDb = getDb(),
): Promise<{ inserted: boolean; id: string | null }> {
  const inserted = await db
    .insert(dlq_events)
    .values({
      run_id: input.runId,
      function_id: input.functionId,
      event_id: input.eventId ?? null,
      event_name: input.eventName,
      error_name: input.errorName ?? null,
      error_message: scrubSecretText(input.errorMessage).slice(0, DLQ_MAX_MESSAGE_CHARS),
      error_stack: truncateStack(input.errorStack),
      original_event: prepareOriginalEvent(input.originalEvent),
    })
    .onConflictDoNothing({ target: dlq_events.run_id })
    .returning({ id: dlq_events.id });

  if (inserted[0]?.id) {
    return { inserted: true, id: inserted[0].id };
  }

  const [existing] = await db
    .select({ id: dlq_events.id })
    .from(dlq_events)
    .where(eq(dlq_events.run_id, input.runId))
    .limit(1);

  return { inserted: false, id: existing?.id ?? null };
}

/** INSERT ... ON CONFLICT (run_id) DO NOTHING. Returns true when a row was inserted. */
export async function recordDlqEvent(
  input: DlqRecordInput,
  db: DlqDb = getDb(),
): Promise<boolean> {
  const inserted = await db
    .insert(dlq_events)
    .values({
      run_id: input.runId,
      function_id: input.functionId,
      event_id: input.eventId ?? null,
      event_name: input.eventName,
      error_name: input.errorName ?? null,
      error_message: scrubSecretText(input.errorMessage).slice(0, DLQ_MAX_MESSAGE_CHARS),
      error_stack: truncateStack(input.errorStack),
      original_event: prepareOriginalEvent(input.originalEvent),
    })
    .onConflictDoNothing({ target: dlq_events.run_id })
    .returning({ id: dlq_events.id });
  return inserted.length > 0;
}

/** Upsert a durable hub_notifications row for a DLQ event (`ON CONFLICT (source_key) DO NOTHING`). */
export async function upsertDlqNotification(
  input: DlqNotificationInput,
  db: DlqDb = getDb(),
): Promise<boolean> {
  const sourceKey = `dlq:${input.dlqEventId}`;
  const title = `DLQ failure: ${input.functionId} (${input.eventName})`.slice(0, 200);
  const body = redactAlertText(input.errorMessage, 500);
  const inserted = await db
    .insert(hub_notifications)
    .values({
      source: "dlq",
      source_key: sourceKey,
      severity: "critical",
      title,
      body,
    })
    .onConflictDoNothing({ target: hub_notifications.source_key })
    .returning({ id: hub_notifications.id });
  return inserted.length > 0;
}

/** Record an alert delivery failure on `dlq_events` atomically in SQL with bounded exponential backoff. */
export async function recordDlqAlertFailure(
  runId: string,
  errorText: string,
  db: DlqDb = getDb(),
  now: Date = new Date(),
): Promise<{
  alertAttempts: number;
  alertNextAt: Date;
  alertLastError: string;
}> {
  const alertLastError = redactAlertText(errorText, DLQ_ALERT_LAST_ERROR_MAX_CHARS);
  const nowIso = now.toISOString();

  const updated = await db
    .update(dlq_events)
    .set({
      alert_attempts: sql<number>`LEAST(${dlq_events.alert_attempts} + 1, ${DLQ_ALERT_MAX_ATTEMPTS})`,
      alert_last_error: alertLastError,
      alert_next_at: sql<Date>`${nowIso}::timestamptz + (POWER(2, LEAST(${dlq_events.alert_attempts} + 1, ${DLQ_ALERT_MAX_ATTEMPTS})) * INTERVAL '1 minute')`,
      updated_at: now,
    })
    .where(and(eq(dlq_events.run_id, runId), eq(dlq_events.alert_sent, false)))
    .returning({
      alert_attempts: dlq_events.alert_attempts,
      alert_next_at: dlq_events.alert_next_at,
    });

  const row = updated[0];
  const alertAttempts = row?.alert_attempts ?? 0;
  const alertNextAt =
    row?.alert_next_at ?? computeAlertNextAt(Math.max(1, alertAttempts), now);

  return {
    alertAttempts,
    alertNextAt,
    alertLastError,
  };
}

/** Mark `alert_sent = true` and clear retry error/schedule metadata. */
export async function markDlqAlertSent(
  runId: string,
  db: DlqDb = getDb(),
  now: Date = new Date(),
): Promise<void> {
  await db
    .update(dlq_events)
    .set({
      alert_sent: true,
      alert_last_error: null,
      alert_next_at: null,
      updated_at: now,
    })
    .where(and(eq(dlq_events.run_id, runId), eq(dlq_events.alert_sent, false)));
}

/**
 * LOOP GUARD. Inngest reports `function_id` with the app prefix
 * (`ccpatio-middleware-global-dlq-handler`), so match both the bare and prefixed id.
 * Without this, the DLQ handler failing would re-trigger itself forever.
 */
export function isDlqHandlerFunction(functionId: string | undefined | null): boolean {
  if (!functionId) return false;
  return functionId === GLOBAL_DLQ_HANDLER_ID || functionId.endsWith(`-${GLOBAL_DLQ_HANDLER_ID}`);
}

export type FunctionFailedData = {
  function_id?: string;
  run_id?: string;
  error?: { name?: string; message?: string; stack?: string } | null;
  event?: { id?: string; name?: string; data?: unknown } | null;
};

export type DlqDeps = {
  record: (input: DlqRecordInput) => Promise<boolean>;
  recordWithId?: (
    input: DlqRecordInput,
  ) => Promise<{ inserted: boolean; id: string | null }>;
  isAlertSent: (runId: string) => Promise<boolean>;
  markAlertSent: (runId: string) => Promise<void>;
  alert: (input: Parameters<typeof sendOhCrapAlert>[0]) => Promise<OhCrapAlertResult>;
  resolveRowId?: (runId: string) => Promise<string | null>;
  upsertNotification?: (input: DlqNotificationInput) => Promise<boolean>;
  recordAlertFailure?: (
    runId: string,
    errorText: string,
    now?: Date,
  ) => Promise<{
    alertAttempts: number;
    alertNextAt: Date;
    alertLastError: string;
  }>;
};

const defaultDeps: DlqDeps = {
  record: (input) => recordDlqEvent(input),
  recordWithId: (input) => recordDlqEventWithId(input),
  resolveRowId: async (runId) => {
    const [row] = await getDb()
      .select({ id: dlq_events.id })
      .from(dlq_events)
      .where(eq(dlq_events.run_id, runId))
      .limit(1);
    return row?.id ?? null;
  },
  upsertNotification: (input) => upsertDlqNotification(input),
  isAlertSent: async (runId) => {
    const [row] = await getDb()
      .select({ alert_sent: dlq_events.alert_sent })
      .from(dlq_events)
      .where(eq(dlq_events.run_id, runId))
      .limit(1);
    return row?.alert_sent === true;
  },
  markAlertSent: (runId) => markDlqAlertSent(runId),
  recordAlertFailure: (runId, errorText, now) =>
    recordDlqAlertFailure(runId, errorText, getDb(), now),
  alert: (input) => sendOhCrapAlert(input),
};

export type DlqOutcome =
  | { status: "ignored"; reason: "self_loop" }
  | {
      status: "recorded";
      inserted: boolean;
      alerted: boolean;
      alertFailure?: string;
      synthetic?: true;
    };

/** Prefix on `error_message` when the failure event had no `run_id`. */
export const DLQ_MALFORMED_PREFIX = "[malformed failure event: no run_id] ";

/** Alert reaches nobody: the handler cannot alert about itself (loop guard), so log loudly. */
export const DLQ_ALERT_UNDELIVERED_TAG = "dlq-alert-undelivered";

/**
 * Turns the alert transport's free-text failure into a stable code plus a digest, so the
 * loud log line says WHY nobody was told without ever carrying provider text.
 */
export function classifyAlertFailure(text: string): { alertFailure: string; ref: string } {
  const ref = createHash("sha256").update(text).digest("hex").slice(0, 12);
  if (/OH_CRAP_ADMIN_EMAIL/.test(text)) return { alertFailure: "ADMIN_EMAIL_NOT_CONFIGURED", ref };
  const resend = /Resend failed \((\d{3})\)/.exec(text);
  if (resend) return { alertFailure: `RESEND_HTTP_${resend[1]}`, ref };
  return { alertFailure: "ALERT_TRANSPORT_FAILED", ref };
}

/**
 * Deterministic stand-in for a missing `run_id`:
 * `norunid:<function_id|unknown>:<event.id | first 16 hex of sha256(redacted event JSON)>`.
 * Same input => same key, so redelivery stays idempotent on the unique `run_id` column.
 */
export function syntheticRunId(data: FunctionFailedData): string {
  const fn = data.function_id?.trim() || "unknown";
  const eventId = typeof data.event?.id === "string" ? data.event.id.trim() : "";
  if (eventId) return `norunid:${fn}:${eventId}`;
  let serialized: string;
  try {
    serialized = JSON.stringify(redactSecrets(data.event ?? null)) ?? "null";
  } catch (error) {
    logError("dlq-synthetic-id-unserializable", error, { functionId: fn });
    serialized = "unserializable";
  }
  const digest = createHash("sha256").update(serialized).digest("hex").slice(0, 16);
  return `norunid:${fn}:${digest}`;
}

/** The `attempt` / `maxAttempts` the Inngest handler context exposes (BaseContext). */
export type DlqAttemptContext = { attempt?: number; maxAttempts?: number };

/** `retries` of `globalDlqHandler` (so total attempts = retries + 1). */
export const DLQ_HANDLER_RETRIES = 4;

/**
 * Testable core of the global DLQ handler.
 *
 * NEVER DROPS a failure: the only ignored event is the DLQ handler's own failure (loop guard).
 * A missing `run_id` gets a synthetic deterministic key, a missing `function_id` records
 * `"unknown"`.
 *
 * Order of durability:
 *   1. Persist `dlq_events` FIRST (throws on DB error so Inngest retries persistence).
 *   2. Upsert durable `hub_notifications` row (`source = 'dlq'`, `source_key = 'dlq:' + id`).
 *   3. Attempt the Oh-Crap alert best-effort. Once the durable DLQ row exists, an undeliverable
 *      alert records `alert_attempts`, `alert_last_error`, and `alert_next_at` for retry,
 *      logs loudly via `dlq-alert-undelivered`, and returns cleanly with `alerted: false`.
 */
export async function handleFunctionFailed(
  data: FunctionFailedData,
  deps: DlqDeps = defaultDeps,
  _attemptCtx: DlqAttemptContext = {},
): Promise<DlqOutcome> {
  const safeData: FunctionFailedData =
    data && typeof data === "object" ? data : {};
  const functionId = typeof safeData.function_id === "string" ? safeData.function_id : "";
  if (isDlqHandlerFunction(functionId)) {
    return { status: "ignored", reason: "self_loop" };
  }

  const synthetic = !safeData.run_id;
  const runId = safeData.run_id || syntheticRunId(safeData);
  const baseMessage =
    safeData.error?.message?.trim() || "Unknown error (no message on failure event)";
  const errorMessage = synthetic ? `${DLQ_MALFORMED_PREFIX}${baseMessage}` : baseMessage;

  if (synthetic) {
    logStructured("error", "dlq-malformed-failure-event", {
      functionId: functionId || "unknown",
      eventId: safeData.event?.id ?? null,
      syntheticRunId: runId,
    });
  }

  // 1. DB row first (idempotent on run_id). If this throws, Inngest retries persistence.
  const recordInput: DlqRecordInput = {
    runId,
    functionId: functionId || "unknown",
    eventId: safeData.event?.id ?? null,
    eventName: safeData.event?.name ?? "unknown",
    errorName: safeData.error?.name ?? null,
    errorMessage,
    errorStack: safeData.error?.stack ?? null,
    originalEvent: safeData.event ?? {},
  };
  let inserted: boolean;
  let persistedId: string | null = null;
  if (deps.recordWithId) {
    const recorded = await deps.recordWithId(recordInput);
    inserted = recorded.inserted;
    persistedId = recorded.id;
  } else {
    inserted = await deps.record(recordInput);
  }
  const outcome = (alerted: boolean, alertFailure?: string): DlqOutcome => ({
    status: "recorded",
    inserted,
    alerted,
    ...(alertFailure ? { alertFailure } : {}),
    ...(synthetic ? { synthetic: true as const } : {}),
  });

  // 1b. Durable in-app notification row (idempotent on source_key = 'dlq:' + id).
  // Never fall back to `dlq:<runId>`: always resolve the canonical `dlq_events.id` row.
  if (deps.upsertNotification) {
    try {
      const resolvedId =
        persistedId ?? (deps.resolveRowId ? await deps.resolveRowId(runId) : null);
      if (resolvedId) {
        await deps.upsertNotification({
          dlqEventId: resolvedId,
          functionId: functionId || "unknown",
          eventName: safeData.event?.name ?? "unknown",
          errorMessage,
        });
      } else {
        logStructured("error", "dlq-hub-notification-missing-row-id", {
          runId,
          functionId: functionId || "unknown",
        });
      }
    } catch (notifyError) {
      logError("dlq-hub-notification-upsert-failed", notifyError, {
        runId,
        functionId: functionId || "unknown",
      });
    }
  }

  // Double delivery / retry after a successful alert must not alert twice.
  let alreadyAlerted = false;
  try {
    alreadyAlerted = await deps.isAlertSent(runId);
  } catch (checkError) {
    logError("dlq-alert-status-check-failed", checkError, {
      runId,
      functionId: functionId || "unknown",
    });
  }
  if (alreadyAlerted) {
    return outcome(false);
  }

  const persistFailureBookkeeping = async (rawError: string): Promise<void> => {
    if (!deps.recordAlertFailure) return;
    try {
      await deps.recordAlertFailure(runId, rawError);
    } catch (bookkeepingError) {
      logError("dlq-alert-failure-bookkeeping-failed", bookkeepingError, {
        runId,
        functionId: functionId || "unknown",
      });
    }
  };

  // 2. The ONE alert for this run. Per-function id + resolution link come from the resolver
  //    (it replaced the old per-function onFailure alerts, which doubled every alert).
  const context = resolveDlqContext(functionId, safeData.event);
  let result: OhCrapAlertResult;
  try {
    result = await deps.alert({
      reason: "function_failed",
      source: context.source ?? "system",
      externalId: context.externalId ?? runId,
      ...(context.sku ? { sku: context.sku } : {}),
      ...(context.resolutionPath ? { resolutionPath: context.resolutionPath } : {}),
      message: `${functionId || "unknown function"} exhausted retries: ${scrubSecretText(errorMessage).slice(0, 500)} [run ${runId}]`,
    });
  } catch (alertError) {
    const errorText = alertError instanceof Error ? alertError.message : String(alertError);
    const classified = classifyAlertFailure(errorText);
    await persistFailureBookkeeping(errorText);
    logStructured("error", DLQ_ALERT_UNDELIVERED_TAG, {
      runId,
      functionId: functionId || "unknown",
      ...classified,
    });
    return outcome(false, classified.alertFailure);
  }

  if (!result.ok) {
    // Row is already durably persisted in `dlq_events` with `alert_sent = false`.
    // Log loudly with classified failure code and exit cleanly (no unhandled throw).
    const classified = classifyAlertFailure(result.error);
    await persistFailureBookkeeping(result.error);
    logStructured("error", DLQ_ALERT_UNDELIVERED_TAG, {
      runId,
      functionId: functionId || "unknown",
      ...classified,
    });
    return outcome(false, classified.alertFailure);
  }

  if (result.emailed !== true) {
    // Alert transport logged locally only (e.g. RESEND_API_KEY unset on Vercel).
    // Never falsely set alert_sent = true when zero alert email was actually delivered.
    await persistFailureBookkeeping("RESEND_API_KEY_NOT_CONFIGURED");
    logStructured("error", DLQ_ALERT_UNDELIVERED_TAG, {
      runId,
      functionId: functionId || "unknown",
      alertFailure: "RESEND_API_KEY_NOT_CONFIGURED",
    });
    return outcome(false, "RESEND_API_KEY_NOT_CONFIGURED");
  }

  // 3. Mark delivered (best-effort after email actually succeeded so handler never crashes post-alert).
  try {
    await deps.markAlertSent(runId);
  } catch (markError) {
    logError("dlq-mark-alert-sent-failed", markError, {
      runId,
      functionId: functionId || "unknown",
    });
  }
  return outcome(true);
}

export const globalDlqHandler = inngest.createFunction(
  {
    id: GLOBAL_DLQ_HANDLER_ID,
    name: "Global DLQ handler",
    retries: DLQ_HANDLER_RETRIES,
    priority: { run: "-25" },
    triggers: [{ event: "inngest/function.failed" }],
  },
  async ({ event, attempt, maxAttempts }) =>
    handleFunctionFailed((event?.data ?? {}) as FunctionFailedData, undefined, {
      attempt,
      maxAttempts,
    }),
);

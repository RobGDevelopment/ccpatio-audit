/**
 * PR-02 — Owner SuperAdmin read-only read model for `hub_notifications` and `dlq_events`.
 *
 * Strictly read-only: exposes ZERO retry, archive, resolve, or redrive mutations.
 * Payload excerpts and error text are always redacted and truncated before leaving the server.
 */
import { desc } from "drizzle-orm";
import {
  LAUNCHPAD_SUPER_ADMIN_EMAILS,
  isLaunchpadRoleSuperAdmin,
} from "@/lib/launchpad-rbac";
import { isBackofficeAllowedEmail } from "@/server/backoffice/access";
import { redactAlertText, redactSecrets } from "@/inngest/dlq";
import { getDb } from "@/server/db/client";
import { dlq_events, hub_notifications } from "@/server/db/schema";

const GODMODE_TEST_EMAIL = "godmode@ccpatio.com";
const EXCERPT_MAX_CHARS = 300;

export type SuperAdminReadSession = {
  email?: string | null;
  role?: string | null;
};

export type HubNotificationReadRow = {
  id: string;
  source: string;
  sourceKey: string;
  severity: "info" | "warn" | "critical";
  title: string;
  body: string | null;
  createdAt: string;
  readAt: string | null;
};

export type DlqReadonlyRow = {
  id: string;
  runId: string;
  functionId: string;
  eventName: string;
  status: "open" | "resolved";
  alertSent: boolean;
  alertAttempts: number;
  alertLastError: string | null;
  alertNextAt: string | null;
  errorMessage: string;
  payloadExcerpt: string;
  createdAt: string;
};

export type BackofficeNotificationsSnapshot =
  | {
      ok: true;
      notifications: HubNotificationReadRow[];
      dlqEvents: DlqReadonlyRow[];
    }
  | {
      ok: false;
      status: 403;
      error: string;
    };

/**
 * Owner SuperAdmin gate for back-office notifications & read-only DLQ status.
 * // TODO(PR-08): migrate to shared isSuperAdmin
 */
export function isOwnerSuperAdminSession(
  session: SuperAdminReadSession | null | undefined,
  env: NodeJS.Dict<string> = process.env,
): boolean {
  const email = (session?.email ?? "").trim().toLowerCase();
  if (!email) return false;
  if (email === GODMODE_TEST_EMAIL && env.NODE_ENV === "production") {
    return false;
  }
  const onOwnerAllowlist = (
    LAUNCHPAD_SUPER_ADMIN_EMAILS as readonly string[]
  ).includes(email);
  if (!onOwnerAllowlist) return false;

  const role = (session?.role ?? "").trim();
  if (role) {
    return isLaunchpadRoleSuperAdmin(role) && role !== "IT_Admin";
  }
  return isBackofficeAllowedEmail(email);
}

/** Produce a bounded, secret-free excerpt of `original_event`. */
export function formatRedactedPayloadExcerpt(
  payload: unknown,
  maxChars: number = EXCERPT_MAX_CHARS,
): string {
  const redacted = redactSecrets(payload);
  let serialized: string;
  try {
    serialized = JSON.stringify(redacted) ?? "null";
  } catch {
    serialized = "[unserializable]";
  }
  return redactAlertText(serialized, maxChars);
}

type ReadonlyDb = Pick<ReturnType<typeof getDb>, "select">;

export async function readBackofficeNotificationsAndDlq(
  session: SuperAdminReadSession | null | undefined,
  deps?: {
    db?: ReadonlyDb;
    env?: NodeJS.Dict<string>;
    limit?: number;
  },
): Promise<BackofficeNotificationsSnapshot> {
  const env = deps?.env ?? process.env;
  if (!isOwnerSuperAdminSession(session, env)) {
    return {
      ok: false,
      status: 403,
      error: "Forbidden: owner SuperAdmin access is required to view notifications and DLQ status.",
    };
  }

  const db = deps?.db ?? getDb();
  const limit = Math.max(1, Math.min(deps?.limit ?? 50, 100));

  const [rawNotifications, rawDlq] = await Promise.all([
    db
      .select({
        id: hub_notifications.id,
        source: hub_notifications.source,
        source_key: hub_notifications.source_key,
        severity: hub_notifications.severity,
        title: hub_notifications.title,
        body: hub_notifications.body,
        created_at: hub_notifications.created_at,
        read_at: hub_notifications.read_at,
      })
      .from(hub_notifications)
      .orderBy(desc(hub_notifications.created_at))
      .limit(limit),
    db
      .select({
        id: dlq_events.id,
        run_id: dlq_events.run_id,
        function_id: dlq_events.function_id,
        event_name: dlq_events.event_name,
        status: dlq_events.status,
        alert_sent: dlq_events.alert_sent,
        alert_attempts: dlq_events.alert_attempts,
        alert_last_error: dlq_events.alert_last_error,
        alert_next_at: dlq_events.alert_next_at,
        error_message: dlq_events.error_message,
        original_event: dlq_events.original_event,
        created_at: dlq_events.created_at,
      })
      .from(dlq_events)
      .orderBy(desc(dlq_events.created_at))
      .limit(limit),
  ]);

  const notifications: HubNotificationReadRow[] = rawNotifications.map((n) => ({
    id: n.id,
    source: n.source,
    sourceKey: n.source_key,
    severity: n.severity,
    title: redactAlertText(n.title, 200),
    body: n.body ? redactAlertText(n.body, EXCERPT_MAX_CHARS) : null,
    createdAt: n.created_at.toISOString(),
    readAt: n.read_at ? n.read_at.toISOString() : null,
  }));

  const dlqEvents: DlqReadonlyRow[] = rawDlq.map((row) => ({
    id: row.id,
    runId: row.run_id,
    functionId: row.function_id,
    eventName: row.event_name,
    status: row.status,
    alertSent: row.alert_sent,
    alertAttempts: row.alert_attempts,
    alertLastError: row.alert_last_error
      ? redactAlertText(row.alert_last_error, EXCERPT_MAX_CHARS)
      : null,
    alertNextAt: row.alert_next_at ? row.alert_next_at.toISOString() : null,
    errorMessage: redactAlertText(row.error_message, EXCERPT_MAX_CHARS),
    payloadExcerpt: formatRedactedPayloadExcerpt(row.original_event, EXCERPT_MAX_CHARS),
    createdAt: row.created_at.toISOString(),
  }));

  return {
    ok: true,
    notifications,
    dlqEvents,
  };
}

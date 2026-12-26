/**
 * Hub inventory sync freshness + operator-facing badge copy for Current Inventory.
 *
 * Phase 1 F6: aligned to the Katana heartbeat cron (`0 *\/3 * * *`, every 180 minutes).
 *   <= 195m (one cycle + 15m grace)  → green
 *   195m – 375m (missed one cycle)   → amber, background re-sync queued
 *   >  375m (missed two) or a sync error → red, Refresh shown
 * The old 45m / 2h thresholds turned the badge amber/red between two healthy 3h runs.
 */

export const KATANA_SYNC_CRON_MINUTES = 180;
export const HUB_SYNC_FRESH_MS = (KATANA_SYNC_CRON_MINUTES + 15) * 60 * 1000;
export const HUB_SYNC_STALE_MS = (2 * KATANA_SYNC_CRON_MINUTES + 15) * 60 * 1000;

export type HubSyncBadgeTone = "green" | "amber" | "red";

export type HubSyncBadge = {
  tone: HubSyncBadgeTone;
  ageMs: number;
  label: string;
  /** Short status line shown beside / instead of raw timestamps when not green. */
  statusLabel: string;
  showRefreshButton: boolean;
  /** True when a background sync should be (re)queued. */
  shouldQueueBackgroundSync: boolean;
};

export function hubSyncAgeMs(
  lastSyncedAt: string | Date | null | undefined,
  nowMs: number = Date.now(),
): number {
  if (lastSyncedAt == null) return Number.POSITIVE_INFINITY;
  const ms =
    typeof lastSyncedAt === "number"
      ? lastSyncedAt
      : new Date(lastSyncedAt).getTime();
  if (!Number.isFinite(ms)) return Number.POSITIVE_INFINITY;
  return Math.max(0, nowMs - ms);
}

/** Operator-facing age fragment: "just now" / "12m ago" / "3h ago". */
export function formatHubSyncAge(ageMs: number): string {
  if (!Number.isFinite(ageMs) || ageMs === Number.POSITIVE_INFINITY) return "never";
  if (ageMs < 60_000) return "just now";
  const mins = Math.floor(ageMs / 60_000);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function resolveHubSyncBadge(
  lastSyncedAt: string | Date | null | undefined,
  nowMs: number = Date.now(),
  options: { syncError?: string | null } = {},
): HubSyncBadge {
  const ageMs = hubSyncAgeMs(lastSyncedAt, nowMs);
  const ageLabel = formatHubSyncAge(ageMs);
  const errored = Boolean(options.syncError?.trim());
  // <= 195m = Green · 195m–375m = Amber · > 375m or a sync error = Red
  if (!errored && ageMs <= HUB_SYNC_FRESH_MS) {
    return {
      tone: "green",
      ageMs,
      label: "Hub synced",
      statusLabel:
        ageLabel === "just now" ? "Healthy · Synced just now" : `Fresh · ${ageLabel}`,
      showRefreshButton: false,
      shouldQueueBackgroundSync: false,
    };
  }
  // 195m exclusive – 375m inclusive → Amber; > 375m → Red
  if (!errored && ageMs <= HUB_SYNC_STALE_MS) {
    return {
      tone: "amber",
      ageMs,
      label: "Hub synced",
      statusLabel: `Refreshing in background · ${ageLabel}`,
      showRefreshButton: false,
      shouldQueueBackgroundSync: true,
    };
  }
  return {
    tone: "red",
    ageMs,
    label: "Hub synced",
    statusLabel: "Snapshot Stale — Refresh",
    showRefreshButton: true,
    // Purely age-based: a persistent sync error on a fresh snapshot shows red + manual Refresh,
    // but must never auto-queue a background Katana sync on page view.
    shouldQueueBackgroundSync: ageMs > HUB_SYNC_FRESH_MS,
  };
}

const RATE_LIMIT_LEAK_RE =
  /rate-limit bucket|no token available after|Deferring\.|Katana API rate limit|RATE_LIMIT/i;
const SYNC_TIMEOUT_LEAK_RE =
  /timed out after \d+ms|Katana inventory sync timed out/i;
const SQL_OR_STACK_LEAK_RE =
  /Failed query:|INSERT INTO|SELECT\s+|PostgresError|DrizzleQueryError|\$\d+,\s*\$\d+/i;

/** Strip developer / throttle / timeout / SQL strings so sales reps never see raw errors. */
export function sanitizeShowroomSyncWarning(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > 220) return null;
  if (SQL_OR_STACK_LEAK_RE.test(trimmed)) return null;
  if (RATE_LIMIT_LEAK_RE.test(trimmed)) return null;
  if (SYNC_TIMEOUT_LEAK_RE.test(trimmed)) return null;
  return trimmed;
}

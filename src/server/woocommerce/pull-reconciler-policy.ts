/**
 * Wave 3B / Look-Ahead 3.2 — Triple-Lock Cutover Watermark + anti-flap webhook breaker for the
 * 10-minute Woo pull reconciler. PURE: no I/O; env is passed in.
 *
 * An order is auto-reconciled ONLY when all three locks pass:
 *   1. not on the historical pre-launch denylist (hardcoded + `WOO_TOMBSTONED_ORDER_IDS`),
 *   2. `id > WOO_LIVE_MIN_ORDER_ID` (default 30665: HPOS live IDs allocate from maxOrderId+1),
 *   3. `date_created_gmt >= WOO_LIVE_CUTOVER_AT_ISO` (an admin "Update" on #30392 bumps
 *      `date_modified_gmt`, never `date_created_gmt`).
 * Fail-safe: when ORDER_PIPELINE_MODE !== "live" or the cutover timestamp is unset/invalid,
 * the reconciler only checks webhook health and never pulls orders.
 */

/**
 * Pre-launch test/staging orders that must never reach live Katana / QBO: Look-Ahead 3.2's list
 * plus every order behind the 17 Wave-1 tombstoned `incoming_webhooks` rows (2026-12-10 backup).
 */
export const HISTORICAL_PRELAUNCH_ORDER_DENYLIST: ReadonlySet<number> = new Set(
  [
    30258, 30360, 30392, 30665, 30725, 30726, 30730, 30731, 30732, 30733, 30734,
    30735, 30736, 30737,
  ],
);

export const WOO_LIVE_MIN_ORDER_ID_DEFAULT = 30665;
/** Webhooks settle first: skip orders modified in the last 5 minutes. */
export const RECONCILE_SETTLEMENT_GRACE_MS = 5 * 60_000;
/** Look-back window for `modified_after` (10-min cadence with a wide overlap). */
export const RECONCILE_LOOKBACK_MS = 135 * 60_000;
export const RECONCILE_MAX_PAGES = 4;
export const RECONCILE_STATUSES = [
  "processing",
  "completed",
  "on-hold",
  "cancelled",
  "refunded",
] as const;

/** Anti-flap: at most this many automatic webhook re-enables per trailing 60 minutes. */
export const WEBHOOK_REENABLE_MAX_PER_HOUR = 2;
export const WOO_WEBHOOK_AUTO_REENABLED_ACTION = "WOO_WEBHOOK_AUTO_REENABLED";
export const WOO_WEBHOOK_CIRCUIT_OPEN_ACTION = "WOO_WEBHOOK_CIRCUIT_OPEN";

export type CutoverWatermark = {
  minOrderId: number;
  cutoverAtMs: number | null;
  denylist: ReadonlySet<number>;
};

function parseIdList(raw: string | undefined): number[] {
  return (raw ?? "")
    .split(/[\s,;]+/)
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
}

/** Woo `*_gmt` fields carry no zone suffix; they are UTC. */
export function parseWooGmt(raw: unknown): number | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const s = raw.trim();
  const ms = Date.parse(/[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? s : `${s}Z`);
  return Number.isFinite(ms) ? ms : null;
}

export function readCutoverWatermark(
  env: Record<string, string | undefined> = process.env,
): CutoverWatermark {
  const minRaw = Number((env.WOO_LIVE_MIN_ORDER_ID ?? "").trim());
  // Honor an explicit positive integer (e.g. 30665 for HPOS). Do not clamp up to a higher floor —
  // denylist + date_created_gmt cutover still block pre-cutover orders regardless of ID sequence.
  const minOrderId =
    Number.isInteger(minRaw) && minRaw > 0
      ? minRaw
      : WOO_LIVE_MIN_ORDER_ID_DEFAULT;
  const cutoverRaw = (env.WOO_LIVE_CUTOVER_AT_ISO ?? "").trim();
  const cutoverMs = cutoverRaw ? Date.parse(cutoverRaw) : Number.NaN;
  return {
    minOrderId,
    cutoverAtMs: Number.isFinite(cutoverMs) ? cutoverMs : null,
    denylist: new Set([
      ...HISTORICAL_PRELAUNCH_ORDER_DENYLIST,
      ...parseIdList(env.WOO_TOMBSTONED_ORDER_IDS),
    ]),
  };
}

export type ReconcilerScope =
  | { pullOrders: true }
  | {
      pullOrders: false;
      reason: "pipeline_not_live" | "cutover_timestamp_unset";
    };

export function reconcilerScope(input: {
  orderMode: string;
  watermark: CutoverWatermark;
}): ReconcilerScope {
  if (input.orderMode !== "live")
    return { pullOrders: false, reason: "pipeline_not_live" };
  if (input.watermark.cutoverAtMs === null)
    return { pullOrders: false, reason: "cutover_timestamp_unset" };
  return { pullOrders: true };
}

export type ReconcileSkipReason =
  | "invalid_id"
  | "denylisted"
  | "at_or_below_min_order_id"
  | "missing_created_gmt"
  | "created_before_cutover"
  | "settling";

export function evaluateReconcileCandidate(
  order: {
    id?: unknown;
    date_created_gmt?: unknown;
    date_modified_gmt?: unknown;
  },
  watermark: CutoverWatermark,
  nowMs: number,
): { eligible: true } | { eligible: false; reason: ReconcileSkipReason } {
  const id = Number(order.id);
  if (!Number.isInteger(id) || id <= 0)
    return { eligible: false, reason: "invalid_id" };
  if (watermark.denylist.has(id))
    return { eligible: false, reason: "denylisted" };
  if (id <= watermark.minOrderId)
    return { eligible: false, reason: "at_or_below_min_order_id" };
  const created = parseWooGmt(order.date_created_gmt);
  if (created === null || watermark.cutoverAtMs === null) {
    return { eligible: false, reason: "missing_created_gmt" };
  }
  if (created < watermark.cutoverAtMs)
    return { eligible: false, reason: "created_before_cutover" };
  const modified = parseWooGmt(order.date_modified_gmt);
  if (modified !== null && nowMs - modified < RECONCILE_SETTLEMENT_GRACE_MS) {
    return { eligible: false, reason: "settling" };
  }
  return { eligible: true };
}

export type WebhookReenableDecision =
  "REENABLE" | "CIRCUIT_OPEN" | "DB_UNHEALTHY";

export function decideWebhookReenable(input: {
  dbHealthy: boolean;
  reenablesInLastHour: number;
}): WebhookReenableDecision {
  if (!input.dbHealthy) return "DB_UNHEALTHY";
  return input.reenablesInLastHour < WEBHOOK_REENABLE_MAX_PER_HOUR
    ? "REENABLE"
    : "CIRCUIT_OPEN";
}

/** Hub-owned Woo webhooks deliver to `/api/webhooks/woocommerce`. */
export function isHubOrderWebhook(webhook: {
  delivery_url: string;
  topic: string;
}): boolean {
  return (
    /\/api\/webhooks\/woocommerce\/?(?:\?|$)/.test(webhook.delivery_url) &&
    webhook.topic.startsWith("order.")
  );
}

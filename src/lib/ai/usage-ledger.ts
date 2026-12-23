/**
 * Atomic daily + monthly reserved_usd reservation / reconciliation helpers.
 * SQL strings are exported for the real Postgres adapter; pure checkers for tests.
 */

export type UsageCaps = {
  dailyUsdCap: number;
  monthlyUsdCap: number;
};

export type UsageSnapshot = {
  spendUsd: number;
  reservedUsd: number;
};

export type ReservationDecision =
  | { ok: true; estimatedUsd: number }
  | { ok: false; code: "DAILY_CAP_EXCEEDED" | "MONTHLY_CAP_EXCEEDED"; detail: string };

export function wouldExceedCap(
  current: UsageSnapshot,
  estimatedUsd: number,
  cap: number,
): boolean {
  return current.spendUsd + current.reservedUsd + estimatedUsd > cap + 1e-9;
}

/**
 * Pre-stream gate: both daily and monthly must accept the reservation.
 * Call inside a short DB transaction; release connection before SSE.
 */
export function evaluateReservation(input: {
  estimatedUsd: number;
  daily: UsageSnapshot;
  monthly: UsageSnapshot;
  caps: UsageCaps;
}): ReservationDecision {
  const est = Math.max(0, Number(input.estimatedUsd) || 0);
  if (wouldExceedCap(input.daily, est, input.caps.dailyUsdCap)) {
    return {
      ok: false,
      code: "DAILY_CAP_EXCEEDED",
      detail: `Daily cap $${input.caps.dailyUsdCap} would be exceeded`,
    };
  }
  if (wouldExceedCap(input.monthly, est, input.caps.monthlyUsdCap)) {
    return {
      ok: false,
      code: "MONTHLY_CAP_EXCEEDED",
      detail: `Monthly cap $${input.caps.monthlyUsdCap} would be exceeded`,
    };
  }
  return { ok: true, estimatedUsd: est };
}

export function applyReservation(
  snap: UsageSnapshot,
  estimatedUsd: number,
): UsageSnapshot {
  return {
    spendUsd: snap.spendUsd,
    reservedUsd: snap.reservedUsd + estimatedUsd,
  };
}

export function applyReconciliation(
  snap: UsageSnapshot,
  estimatedUsd: number,
  actualUsd: number,
): UsageSnapshot {
  return {
    spendUsd: snap.spendUsd + Math.max(0, actualUsd),
    reservedUsd: Math.max(0, snap.reservedUsd - estimatedUsd),
  };
}

/** Parallel-tab simulation: N reservations against empty counters. */
export function simulateParallelReservations(input: {
  estimatedUsd: number;
  parallel: number;
  caps: UsageCaps;
}): { accepted: number; rejected: number } {
  let daily: UsageSnapshot = { spendUsd: 0, reservedUsd: 0 };
  let monthly: UsageSnapshot = { spendUsd: 0, reservedUsd: 0 };
  let accepted = 0;
  let rejected = 0;
  for (let i = 0; i < input.parallel; i++) {
    const d = evaluateReservation({
      estimatedUsd: input.estimatedUsd,
      daily,
      monthly,
      caps: input.caps,
    });
    if (!d.ok) {
      rejected += 1;
      continue;
    }
    daily = applyReservation(daily, d.estimatedUsd);
    monthly = applyReservation(monthly, d.estimatedUsd);
    accepted += 1;
  }
  return { accepted, rejected };
}

/** Parameterized SQL for production adapter (not executed in PR1). */
export const RESERVE_DAILY_SQL = `
INSERT INTO ai_daily_usage (user_id, usage_date, spend_usd, reserved_usd, request_count, last_request_at)
VALUES ($1::uuid, CURRENT_DATE, 0, $2::numeric, 1, now())
ON CONFLICT (user_id, usage_date) DO UPDATE
SET
  reserved_usd = ai_daily_usage.reserved_usd + EXCLUDED.reserved_usd,
  request_count = ai_daily_usage.request_count + 1,
  last_request_at = now()
WHERE ai_daily_usage.spend_usd + ai_daily_usage.reserved_usd + EXCLUDED.reserved_usd
      <= $3::numeric
RETURNING *;
`.trim();

export const RESERVE_MONTHLY_SQL = `
INSERT INTO ai_monthly_usage (user_id, usage_month, spend_usd, reserved_usd, request_count)
VALUES ($1::uuid, date_trunc('month', CURRENT_DATE)::date, 0, $2::numeric, 1)
ON CONFLICT (user_id, usage_month) DO UPDATE
SET
  reserved_usd = ai_monthly_usage.reserved_usd + EXCLUDED.reserved_usd,
  request_count = ai_monthly_usage.request_count + 1
WHERE ai_monthly_usage.spend_usd + ai_monthly_usage.reserved_usd + EXCLUDED.reserved_usd
      <= $3::numeric
RETURNING *;
`.trim();

export const RECONCILE_DAILY_SQL = `
UPDATE ai_daily_usage
SET reserved_usd = GREATEST(0, reserved_usd - $2::numeric),
    spend_usd = spend_usd + $3::numeric,
    input_tokens = input_tokens + COALESCE($4::bigint, 0),
    output_tokens = output_tokens + COALESCE($5::bigint, 0),
    cache_read_tokens = cache_read_tokens + COALESCE($6::bigint, 0)
WHERE user_id = $1::uuid AND usage_date = CURRENT_DATE
RETURNING *;
`.trim();

export const RECONCILE_MONTHLY_SQL = `
UPDATE ai_monthly_usage
SET reserved_usd = GREATEST(0, reserved_usd - $2::numeric),
    spend_usd = spend_usd + $3::numeric
WHERE user_id = $1::uuid AND usage_month = date_trunc('month', CURRENT_DATE)::date
RETURNING *;
`.trim();

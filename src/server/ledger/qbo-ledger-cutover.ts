/**
 * Historical QBO ledger cutover quarantine (Phase 0 ringfence).
 *
 * When `QBO_LEDGER_CUTOVER_AT` is set to a parseable UTC/ISO timestamptz, any Clover or Woo
 * capital event whose payment timestamp is strictly before that instant is quarantined in
 * `ledger_triage` and must never POST to QuickBooks.
 *
 * When the env var is unset/blank/unparseable, cutover quarantine is inactive (no false
 * positives) — operators must set an explicit cutover instant before live posting.
 */

import type { LedgerTriageReason } from "@/server/ledger/customer-deposit";
import { parseWooGmt, readCutoverWatermark } from "@/server/woocommerce/pull-reconciler-policy";

export const QBO_LEDGER_CUTOVER_ENV = "QBO_LEDGER_CUTOVER_AT" as const;
export const PRE_CUTOVER_TRIAGE_REASON: LedgerTriageReason = "pre_cutover";

/**
 * Parse `QBO_LEDGER_CUTOVER_AT` as a UTC instant.
 * Accepts ISO-8601 (`2026-12-01T00:00:00.000Z`) and values Date.parse understands.
 * Returns null when unset or unparseable.
 */
export function parseQboLedgerCutoverAt(
  env: Record<string, string | undefined> = process.env,
): Date | null {
  const raw = env[QBO_LEDGER_CUTOVER_ENV]?.trim();
  if (!raw) return null;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms);
}

/** Epoch ms of the cutover instant, or null when inactive. */
export function qboLedgerCutoverEpochMs(
  env: Record<string, string | undefined> = process.env,
): number | null {
  const at = parseQboLedgerCutoverAt(env);
  return at ? at.getTime() : null;
}

/**
 * True when a payment timestamp (epoch ms) is strictly before the configured cutover.
 * False when cutover is unset/unparseable or the payment is at/after cutover.
 */
export function isPreCutoverPayment(
  paymentEpochMs: number,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (!Number.isFinite(paymentEpochMs)) return false;
  const cutoverMs = qboLedgerCutoverEpochMs(env);
  if (cutoverMs === null) return false;
  return paymentEpochMs < cutoverMs;
}

/** Static, secret-free triage detail for an open `ledger_triage` row. */
export function preCutoverTriageDetail(input: {
  paymentEpochMs: number;
  cutoverIso: string;
}): string {
  const paidIso = new Date(input.paymentEpochMs).toISOString();
  return `payment_at ${paidIso} is before ${QBO_LEDGER_CUTOVER_ENV}=${input.cutoverIso}; historical capital event quarantined — never POST to QBO`;
}

// ---------------------------------------------------------------------------
// PR #13.1 Path B Woo admission: dual watermarks (QBO_LEDGER_CUTOVER_AT never admits Woo)
// ---------------------------------------------------------------------------

/** Stable, secret-free reasons for `ledger_triage.detail` / structured logs. */
export const WOO_QBO_ADMISSION_REASON = {
  invalidId: "woo_order_id_invalid",
  denylisted: "woo_order_on_prelaunch_denylist",
  atOrBelowMinOrderId: "woo_order_id_at_or_below_WOO_LIVE_MIN_ORDER_ID",
  cutoverUnset: "WOO_LIVE_CUTOVER_AT_ISO_unset_or_invalid",
  createdMissing: "woo_date_created_gmt_missing",
  createdBeforeCutover: "woo_created_before_WOO_LIVE_CUTOVER_AT_ISO",
} as const;
export type WooQboAdmissionReason = (typeof WOO_QBO_ADMISSION_REASON)[keyof typeof WOO_QBO_ADMISSION_REASON];

export type WooQboAdmissionDecision =
  | { admitted: true; orderId: number; minOrderId: number; cutoverAtMs: number }
  | { admitted: false; reason: WooQboAdmissionReason; detail: string };

/**
 * Path B Woo orders reach QBO only when ALL hold:
 *   1. not on `HISTORICAL_PRELAUNCH_ORDER_DENYLIST` (+ `WOO_TOMBSTONED_ORDER_IDS`),
 *   2. `order.id > WOO_LIVE_MIN_ORDER_ID` (floor 30885, via `readCutoverWatermark`),
 *   3. `date_created_gmt` (UTC, no suffix) >= `WOO_LIVE_CUTOVER_AT_ISO`.
 * Fail closed: an unset/invalid `WOO_LIVE_CUTOVER_AT_ISO` admits nothing. `QBO_LEDGER_CUTOVER_AT`
 * is NOT consulted here — on its own it can never admit a Woo order (e.g. #30736 stays blocked).
 */
export function evaluateWooOrderQboLedgerAdmission(
  order: { id?: unknown; date_created_gmt?: unknown },
  env: Record<string, string | undefined> = process.env,
): WooQboAdmissionDecision {
  const id = Number(order.id);
  if (!Number.isInteger(id) || id <= 0) {
    return { admitted: false, reason: WOO_QBO_ADMISSION_REASON.invalidId, detail: `order.id=${String(order.id)}` };
  }
  const watermark = readCutoverWatermark(env);
  if (watermark.denylist.has(id)) {
    return {
      admitted: false,
      reason: WOO_QBO_ADMISSION_REASON.denylisted,
      detail: `Woo #${id} is a pre-launch test/staging order; never POST to QBO`,
    };
  }
  if (id <= watermark.minOrderId) {
    return {
      admitted: false,
      reason: WOO_QBO_ADMISSION_REASON.atOrBelowMinOrderId,
      detail: `Woo #${id} <= WOO_LIVE_MIN_ORDER_ID=${watermark.minOrderId}; never POST to QBO`,
    };
  }
  if (watermark.cutoverAtMs === null) {
    return {
      admitted: false,
      reason: WOO_QBO_ADMISSION_REASON.cutoverUnset,
      detail: `Woo #${id}: WOO_LIVE_CUTOVER_AT_ISO is unset/invalid; QBO_LEDGER_CUTOVER_AT alone never admits Woo orders`,
    };
  }
  const createdMs = parseWooGmt(order.date_created_gmt);
  if (createdMs === null) {
    return {
      admitted: false,
      reason: WOO_QBO_ADMISSION_REASON.createdMissing,
      detail: `Woo #${id} has no parseable date_created_gmt`,
    };
  }
  if (createdMs < watermark.cutoverAtMs) {
    return {
      admitted: false,
      reason: WOO_QBO_ADMISSION_REASON.createdBeforeCutover,
      detail: `Woo #${id} created ${new Date(createdMs).toISOString()} is before WOO_LIVE_CUTOVER_AT_ISO=${new Date(watermark.cutoverAtMs).toISOString()}; never POST to QBO`,
    };
  }
  return { admitted: true, orderId: id, minOrderId: watermark.minOrderId, cutoverAtMs: watermark.cutoverAtMs };
}

export function isWooOrderAdmittedToQboLedger(
  order: { id?: unknown; date_created_gmt?: unknown },
  env: Record<string, string | undefined> = process.env,
): boolean {
  return evaluateWooOrderQboLedgerAdmission(order, env).admitted;
}

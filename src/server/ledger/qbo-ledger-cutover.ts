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

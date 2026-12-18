/**
 * PR-04 — Pure, fail-closed ASC 606 deposit relief gate.
 *
 * Guarantees before any QBO JournalEntry POST on delivery/pickup recognition:
 *  1. Phoenix calendar date (`America/Phoenix`) >= cutover date
 *     (`DEPOSIT_RELIEF_CUTOVER_DATE`, defaulting fail-closed to `2027-01-01`).
 *  2. `QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID` is configured and numeric.
 *  3. `resolvedDebitAccountId === QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID` (exact match;
 *     never trust alias-matched Unearned / Deferred Revenue accounts).
 *  4. Origin-deposit / baseline guard: a verified Hub-recorded deposit baseline
 *     exists for the order (legacy pre-Hub orders park cleanly with 0 POSTs).
 *  5. `DEPOSIT_RELIEF_MODE === "live"` (unset / anything else defaults to `"log"`).
 *
 * PURE: zero DB, QBO, network, or module-scope `process.env` reads.
 */

import {
  accountingDate,
  LEDGER_ACCOUNT_ENV,
  qboStableShortKey,
} from "@/server/ledger/customer-deposit";
import {
  assertDocNumber,
  QBO_DOC_NUMBER_MAX,
} from "@/server/ledger/ledger-doc-numbers";

export const DEFAULT_DEPOSIT_RELIEF_CUTOVER_DATE = "2027-01-01" as const;

export const DEPOSIT_RELIEF_ENV = {
  mode: "DEPOSIT_RELIEF_MODE",
  cutoverDate: "DEPOSIT_RELIEF_CUTOVER_DATE",
  customerDepositAccountId: LEDGER_ACCOUNT_ENV.customerDeposits,
} as const;

export type DepositReliefMode = "log" | "live";

export const DEPOSIT_RELIEF_HOLD_REASONS = [
  "pre_go_live",
  "deposit_account_unset",
  "wrong_relief_account",
  "missing_origin_deposit",
  "log_mode",
  "qbo_lane_not_live",
] as const;

export type DepositReliefHoldReason =
  (typeof DEPOSIT_RELIEF_HOLD_REASONS)[number];

const ISO_CALENDAR_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const QBO_ACCOUNT_ID_RE = /^\d{1,20}$/;

function stripQuotes(raw: string | undefined): string {
  return (raw ?? "").trim().replace(/^["']|["']$/g, "").trim();
}

function isRealCalendarDate(isoDate: string): boolean {
  if (!ISO_CALENDAR_DATE_RE.test(isoDate)) return false;
  const [yStr, mStr, dStr] = isoDate.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (!Number.isFinite(dt.getTime())) return false;
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() + 1 === m &&
    dt.getUTCDate() === d
  );
}

/**
 * Single fail-closed reader for `DEPOSIT_RELIEF_MODE`.
 * Only exact `"live"` (trimmed, case-insensitive) permits live posting; all other values resolve to `"log"`.
 */
export function getDepositReliefMode(
  env: Record<string, string | undefined> = process.env,
): DepositReliefMode {
  return stripQuotes(env[DEPOSIT_RELIEF_ENV.mode]).toLowerCase() === "live"
    ? "live"
    : "log";
}

/**
 * Reads `QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID` (numeric QBO Account Id, e.g. `"27"`).
 * Returns `null` when unset, empty, or non-numeric.
 */
export function readCustomerDepositAccountId(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const val = stripQuotes(env[DEPOSIT_RELIEF_ENV.customerDepositAccountId]);
  return QBO_ACCOUNT_ID_RE.test(val) ? val : null;
}

/**
 * Resolves the Phoenix cutover date from `DEPOSIT_RELIEF_CUTOVER_DATE`.
 * - Unset/blank -> fail-closed default `2027-01-01`.
 * - Set to valid `YYYY-MM-DD` (e.g. `2026-12-18`) -> honors that exact date.
 * - Set to malformed/non-existent date -> fails closed (`ok: false`).
 */
export function resolveDepositReliefCutoverDate(
  env: Record<string, string | undefined> = process.env,
):
  | { ok: true; cutoverDate: string; source: "env" | "default" }
  | { ok: false; reason: "pre_go_live"; detail: string } {
  const raw = stripQuotes(env[DEPOSIT_RELIEF_ENV.cutoverDate]);
  if (!raw) {
    return {
      ok: true,
      cutoverDate: DEFAULT_DEPOSIT_RELIEF_CUTOVER_DATE,
      source: "default",
    };
  }
  if (!isRealCalendarDate(raw)) {
    return {
      ok: false,
      reason: "pre_go_live",
      detail: `${DEPOSIT_RELIEF_ENV.cutoverDate} "${raw}" is not a valid YYYY-MM-DD calendar date; failing closed.`,
    };
  }
  return { ok: true, cutoverDate: raw, source: "env" };
}

/**
 * Converts a YYYY-MM-DD string, ISO timestamp, Date, or epoch ms to its
 * `America/Phoenix` calendar date (`YYYY-MM-DD`), or `null` if invalid.
 */
export function toPhoenixCalendarDate(
  input: string | number | Date | null | undefined,
): string | null {
  if (input === null || input === undefined) return null;
  if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed) return null;
    if (ISO_CALENDAR_DATE_RE.test(trimmed)) {
      return isRealCalendarDate(trimmed) ? trimmed : null;
    }
    const parsedMs = Date.parse(trimmed);
    if (!Number.isFinite(parsedMs)) return null;
    return accountingDate(parsedMs);
  }
  if (input instanceof Date) {
    const ms = input.getTime();
    return Number.isFinite(ms) ? accountingDate(ms) : null;
  }
  if (typeof input === "number" && Number.isFinite(input)) {
    return accountingDate(input);
  }
  return null;
}

/**
 * Deterministic QBO DocNumber for deposit relief (`<= 21` chars):
 * `DEP-REL-<quoteRef|orderId>-<shipmentId>`.
 * Compacts deterministically with a stable 6-char hash if raw segments exceed QBO's 21-char cap.
 */
export function depositReliefDocNumber(input: {
  quoteRef?: string | null;
  wooOrderId?: string | null;
  shipmentId?: string | null;
}): string {
  const sanitize = (raw: string | null | undefined): string =>
    String(raw ?? "")
      .trim()
      .replace(/[^A-Za-z0-9_-]/g, "");

  const ref = sanitize(input.quoteRef) || sanitize(input.wooOrderId);
  if (!ref) {
    throw new RangeError(
      "depositReliefDocNumber requires a non-empty quoteRef or wooOrderId.",
    );
  }
  const ship = sanitize(input.shipmentId) || "1";
  const prefix = "DEP-REL-";
  const direct = `${prefix}${ref}-${ship}`;
  if (direct.length <= QBO_DOC_NUMBER_MAX) {
    return assertDocNumber(direct);
  }
  const shortHash = qboStableShortKey(`${ref}:${ship}`);
  // prefix (8) + refPrefix (<=6) + "-" (1) + shortHash (6) = <= 21 chars
  const compactRef = ref.slice(0, Math.max(1, QBO_DOC_NUMBER_MAX - prefix.length - 1 - shortHash.length));
  return assertDocNumber(`${prefix}${compactRef}-${shortHash}`);
}

export type DepositReliefGateInput = {
  /** Transaction date (Phoenix YYYY-MM-DD, ISO timestamp, Date, or epoch ms). */
  txnDate: string | number | Date;
  /** The resolved debit AccountRef value that would be debited on the relief JE. */
  resolvedDebitAccountId: string | null | undefined;
  /**
   * Origin-deposit / baseline guard: true ONLY when Hub has verified a recorded
   * deposit baseline for this order (`pos_receipts` / `saga_runs`). Fails closed when false or omitted.
   */
  originDepositVerified?: boolean;
  env?: Record<string, string | undefined>;
};

export type DepositReliefGateResult =
  | {
      ok: true;
      txnDate: string;
      cutoverDate: string;
      depositAccountId: string;
    }
  | {
      ok: false;
      reason: Exclude<DepositReliefHoldReason, "qbo_lane_not_live">;
      detail: string;
      txnDate: string | null;
      cutoverDate: string | null;
      expectedDepositAccountId?: string | null;
      resolvedDebitAccountId?: string | null;
    };

/**
 * Pure, fail-closed gate evaluated BEFORE `canPostToQbo("woo")` and BEFORE any QBO POST.
 *
 * Evaluation order:
 *  1. `pre_go_live`            — invalid/missing date or Phoenix txnDate < cutover date
 *  2. `deposit_account_unset`  — `QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID` missing or non-numeric
 *  3. `wrong_relief_account`   — `resolvedDebitAccountId !== QBO_CUSTOMER_DEPOSIT_ACCOUNT_ID` (caller MUST raise Oh-Crap)
 *  4. `missing_origin_deposit` — no verified Hub deposit baseline exists for this order (legacy pre-Hub order)
 *  5. `log_mode`               — `DEPOSIT_RELIEF_MODE !== "live"`
 */
export function assertDepositReliefAllowed(
  input: DepositReliefGateInput,
): DepositReliefGateResult {
  const env = input.env ?? process.env;
  const phoenixDate = toPhoenixCalendarDate(input.txnDate);
  const cutover = resolveDepositReliefCutoverDate(env);

  if (!cutover.ok) {
    return {
      ok: false,
      reason: "pre_go_live",
      detail: cutover.detail,
      txnDate: phoenixDate,
      cutoverDate: null,
    };
  }

  if (!phoenixDate) {
    return {
      ok: false,
      reason: "pre_go_live",
      detail: "Transaction date is missing or invalid; failing closed to pre_go_live.",
      txnDate: null,
      cutoverDate: cutover.cutoverDate,
    };
  }

  if (phoenixDate < cutover.cutoverDate) {
    return {
      ok: false,
      reason: "pre_go_live",
      detail: `Phoenix transaction date ${phoenixDate} is before deposit relief cutover ${cutover.cutoverDate}.`,
      txnDate: phoenixDate,
      cutoverDate: cutover.cutoverDate,
    };
  }

  const expectedDepositAccountId = readCustomerDepositAccountId(env);
  if (!expectedDepositAccountId) {
    return {
      ok: false,
      reason: "deposit_account_unset",
      detail: `${DEPOSIT_RELIEF_ENV.customerDepositAccountId} is unset or non-numeric; failing closed.`,
      txnDate: phoenixDate,
      cutoverDate: cutover.cutoverDate,
      expectedDepositAccountId: null,
    };
  }

  const resolvedDebit = stripQuotes(
    typeof input.resolvedDebitAccountId === "string"
      ? input.resolvedDebitAccountId
      : undefined,
  );
  if (resolvedDebit !== expectedDepositAccountId) {
    return {
      ok: false,
      reason: "wrong_relief_account",
      detail: `Resolved debit account "${resolvedDebit || "unset"}" does not match ${DEPOSIT_RELIEF_ENV.customerDepositAccountId} "${expectedDepositAccountId}". Refusing to post against alias-matched Unearned/Deferred Revenue.`,
      txnDate: phoenixDate,
      cutoverDate: cutover.cutoverDate,
      expectedDepositAccountId,
      resolvedDebitAccountId: resolvedDebit || null,
    };
  }

  if (input.originDepositVerified !== true) {
    return {
      ok: false,
      reason: "missing_origin_deposit",
      detail:
        "No verified Hub-recorded deposit baseline exists for this order; parked cleanly for manual bookkeeper cleanup.",
      txnDate: phoenixDate,
      cutoverDate: cutover.cutoverDate,
      expectedDepositAccountId,
      resolvedDebitAccountId: resolvedDebit,
    };
  }

  if (getDepositReliefMode(env) !== "live") {
    return {
      ok: false,
      reason: "log_mode",
      detail: `${DEPOSIT_RELIEF_ENV.mode} is not live; entry built and held without QBO POST.`,
      txnDate: phoenixDate,
      cutoverDate: cutover.cutoverDate,
      expectedDepositAccountId,
      resolvedDebitAccountId: resolvedDebit,
    };
  }

  return {
    ok: true,
    txnDate: phoenixDate,
    cutoverDate: cutover.cutoverDate,
    depositAccountId: expectedDepositAccountId,
  };
}

/**
 * PR #24 — Classify open DLQ rows into stale test failures vs accounting holds.
 * Archive button only targets stale tests; accounting/QBO/Katana holds stay open.
 */

export type DlqClassifyInput = {
  functionId?: string | null;
  eventName?: string | null;
  errorMessage?: string | null;
};

const STALE_TEST_RE =
  /\b(TEST[-_]?SMOKE|stale[-_\s]?test|canary|dry[-_]?run|smoke[-_]?test|qa[-_]?lifecycle|playwright)\b/i;

const ACCOUNTING_HOLD_RE =
  /\b(qbo|quickbooks|katana|clover|ledger|invoice|journal|sales[-_\s]?order|manufactur|accounting|gaap)\b/i;

/** True when a DLQ row is a disposable stale test failure (safe to archive). */
export function isStaleTestDlqFailure(row: DlqClassifyInput): boolean {
  const blob = [row.functionId, row.eventName, row.errorMessage]
    .filter(Boolean)
    .join(" ");
  if (!blob.trim()) return false;
  if (ACCOUNTING_HOLD_RE.test(blob) && !STALE_TEST_RE.test(blob)) {
    return false;
  }
  return STALE_TEST_RE.test(blob);
}

export function countStaleTestDlqFailures(
  rows: readonly DlqClassifyInput[],
): number {
  let n = 0;
  for (const row of rows) {
    if (isStaleTestDlqFailure(row)) n += 1;
  }
  return n;
}

export const STALE_TEST_ZERO_BUTTON_LABEL =
  "0 stale test failures — active DLQ holds require accounting review";

export function resolveStaleTestArchiveAction(staleTest: number): {
  id: string;
  label: string;
  disabled: boolean;
} {
  if (staleTest <= 0) {
    return {
      id: "dlq_archive_stale",
      label: STALE_TEST_ZERO_BUTTON_LABEL,
      disabled: true,
    };
  }
  return {
    id: "dlq_archive_stale",
    label: "Resolve / Archive Stale Test Failures",
    disabled: false,
  };
}

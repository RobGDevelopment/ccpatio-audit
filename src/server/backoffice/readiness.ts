import type { DataQualityNote, QboNormalizedReport } from "@/server/backoffice/types";
import {
  isCustomerDepositAccount,
  isUndepositedFundsAccount,
} from "@/server/backoffice/proforma-engine";

export type QboHistoryCoverage = {
  reportName: string;
  monthColumns: number;
  yearSpan: number[];
  earliest: string | null;
  latest: string | null;
};

export function analyzeReportCoverage(
  report: QboNormalizedReport | null | undefined,
): QboHistoryCoverage {
  if (!report) {
    return {
      reportName: "missing",
      monthColumns: 0,
      yearSpan: [],
      earliest: null,
      latest: null,
    };
  }
  const monthCols = report.columns.filter((c) => c.year && c.month);
  const years = [...new Set(monthCols.map((c) => c.year!))].sort((a, b) => a - b);
  const sorted = [...monthCols].sort((a, b) =>
    a.year === b.year ? (a.month! - b.month!) : a.year! - b.year!,
  );
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  return {
    reportName: report.reportName,
    monthColumns: monthCols.length,
    yearSpan: years,
    earliest: first ? `${first.year}-${String(first.month).padStart(2, "0")}` : null,
    latest: last ? `${last.year}-${String(last.month).padStart(2, "0")}` : null,
  };
}

export function detectUndepositedFundsBalance(
  balanceSheet: QboNormalizedReport | null | undefined,
): { accountName: string; latestBalance: number } | null {
  if (!balanceSheet) return null;
  let best: { accountName: string; latestBalance: number } | null = null;
  for (const row of balanceSheet.rows) {
    if (!isUndepositedFundsAccount(row.accountName) && !isUndepositedFundsAccount(row.group)) {
      continue;
    }
    // last numeric value
    for (let i = row.values.length - 1; i >= 0; i--) {
      const v = row.values[i]!;
      if (Number.isFinite(v) && v !== 0) {
        if (!best || Math.abs(v) > Math.abs(best.latestBalance)) {
          best = { accountName: row.accountName, latestBalance: v };
        }
        break;
      }
    }
  }
  return best;
}

export function detectCustomerDepositLiability(
  balanceSheet: QboNormalizedReport | null | undefined,
): { accountName: string; latestBalance: number } | null {
  if (!balanceSheet) return null;
  let best: { accountName: string; latestBalance: number } | null = null;
  for (const row of balanceSheet.rows) {
    if (
      !isCustomerDepositAccount(row.accountName) &&
      !isCustomerDepositAccount(row.group)
    ) {
      continue;
    }
    for (let i = row.values.length - 1; i >= 0; i--) {
      const v = row.values[i]!;
      if (Number.isFinite(v) && v !== 0) {
        if (!best || Math.abs(v) > Math.abs(best.latestBalance)) {
          best = { accountName: row.accountName, latestBalance: v };
        }
        break;
      }
    }
  }
  return best;
}

export function buildDataQualityNotes(input: {
  connected: boolean;
  lastSyncAt: string | null;
  pl: QboHistoryCoverage;
  bs: QboHistoryCoverage;
  cf: QboHistoryCoverage;
  coaAccountCount: number;
  undeposited: { accountName: string; latestBalance: number } | null;
  deposits: { accountName: string; latestBalance: number } | null;
  error?: string | null;
}): DataQualityNote[] {
  const notes: DataQualityNote[] = [];

  if (!input.connected) {
    notes.push({
      severity: "critical",
      code: "QBO_DISCONNECTED",
      message: input.error
        ? `QBO connection failed: ${input.error}`
        : "QBO is not connected — reconnect OAuth before packaging buyer materials.",
    });
  } else {
    notes.push({
      severity: "info",
      code: "QBO_CONNECTED",
      message: `QBO connected. Last sync/probe: ${input.lastSyncAt ?? "n/a"}.`,
    });
  }

  if (input.pl.monthColumns < 12) {
    notes.push({
      severity: "warn",
      code: "PL_HISTORY_SHORT",
      message: `Profit & Loss by Month covers ${input.pl.monthColumns} month column(s) (${input.pl.earliest ?? "?"} → ${input.pl.latest ?? "?"}). Prefer ≥24 months for institutional YoY.`,
    });
  } else {
    notes.push({
      severity: "info",
      code: "PL_HISTORY_OK",
      message: `P&L by Month: ${input.pl.monthColumns} months across ${input.pl.yearSpan.join(", ") || "n/a"} (${input.pl.earliest} → ${input.pl.latest}).`,
    });
  }

  if (input.bs.monthColumns < 12) {
    notes.push({
      severity: "warn",
      code: "BS_HISTORY_SHORT",
      message: `Balance Sheet by Month covers ${input.bs.monthColumns} month column(s). Cash and ASC 606 liability runway may be incomplete.`,
    });
  }

  if (input.cf.monthColumns < 12) {
    notes.push({
      severity: "warn",
      code: "CF_HISTORY_SHORT",
      message: `Cash Flow by Month covers ${input.cf.monthColumns} month column(s). Deposit vs operating cash split may rely on Balance Sheet deltas.`,
    });
  }

  if (input.coaAccountCount === 0) {
    notes.push({
      severity: "warn",
      code: "COA_EMPTY",
      message: "Chart of Accounts returned zero active accounts.",
    });
  } else {
    notes.push({
      severity: "info",
      code: "COA_OK",
      message: `Chart of Accounts: ${input.coaAccountCount} active accounts.`,
    });
  }

  if (input.undeposited && Math.abs(input.undeposited.latestBalance) >= 50_000) {
    notes.push({
      severity: "critical",
      code: "UNDEPOSITED_FUNDS_BACKLOG",
      message: `${input.undeposited.accountName} balance ≈ $${Math.abs(input.undeposited.latestBalance).toLocaleString("en-US", { maximumFractionDigits: 0 })}. Annotate for buyers — clearing backlog is not free cash and may include gateway timing / ASC 606 deposit lag.`,
    });
  } else if (input.undeposited) {
    notes.push({
      severity: "info",
      code: "UNDEPOSITED_FUNDS_PRESENT",
      message: `${input.undeposited.accountName} ≈ $${Math.abs(input.undeposited.latestBalance).toLocaleString("en-US", { maximumFractionDigits: 0 })}.`,
    });
  }

  if (input.deposits) {
    notes.push({
      severity: "warn",
      code: "ASC606_DEPOSIT_LIABILITY",
      message: `${input.deposits.accountName} liability ≈ $${Math.abs(input.deposits.latestBalance).toLocaleString("en-US", { maximumFractionDigits: 0 })}. Excluded from free-cash burn and runway in the HUD.`,
    });
  } else {
    notes.push({
      severity: "warn",
      code: "ASC606_DEPOSIT_MISSING",
      message:
        "No Customer Deposit / Unearned Revenue liability detected on Balance Sheet — verify Arizona GAAP CoA mapping before investor packaging.",
    });
  }

  notes.push({
    severity: "info",
    code: "COGS_INVENTORY_CAVEAT",
    message:
      "Buyer diligence: confirm COGS includes aluminum/materials, Sunbrella/Ultraleather/Dekton, direct shop labor, and freight-in; flag missing inventory adjustments if present in Katana but not QBO.",
  });

  return notes;
}

export function renderReadinessMarkdown(input: {
  generatedAt: string;
  environment: string;
  realmId: string | null;
  companyName: string | null;
  connected: boolean;
  token: {
    hasAccessToken: boolean;
    hasRefreshToken: boolean;
    expiresAt: string | null;
  };
  pl: QboHistoryCoverage;
  bs: QboHistoryCoverage;
  cf: QboHistoryCoverage;
  coaAccountCount: number;
  undeposited: { accountName: string; latestBalance: number } | null;
  deposits: { accountName: string; latestBalance: number } | null;
  notes: DataQualityNote[];
  error?: string | null;
}): string {
  const lines: string[] = [
    "# QBO Proforma Readiness Assessment",
    "",
    `Generated: ${input.generatedAt}`,
    "",
    "## Connection",
    "",
    `| Field | Value |`,
    `| --- | --- |`,
    `| Environment | \`${input.environment}\` |`,
    `| Realm ID | \`${input.realmId ?? "n/a"}\` |`,
    `| Company | ${input.companyName ?? "n/a"} |`,
    `| Connected | ${input.connected ? "yes" : "no"} |`,
    `| Access token present | ${input.token.hasAccessToken ? "yes" : "no"} |`,
    `| Refresh token present | ${input.token.hasRefreshToken ? "yes" : "no"} |`,
    `| Access token expires | ${input.token.expiresAt ?? "n/a"} |`,
    "",
    "## Historical coverage",
    "",
    `| Report | Month columns | Years | Earliest | Latest |`,
    `| --- | ---: | --- | --- | --- |`,
    `| Profit & Loss (by Month) | ${input.pl.monthColumns} | ${input.pl.yearSpan.join(", ") || "—"} | ${input.pl.earliest ?? "—"} | ${input.pl.latest ?? "—"} |`,
    `| Balance Sheet (by Month) | ${input.bs.monthColumns} | ${input.bs.yearSpan.join(", ") || "—"} | ${input.bs.earliest ?? "—"} | ${input.bs.latest ?? "—"} |`,
    `| Cash Flow (by Month) | ${input.cf.monthColumns} | ${input.cf.yearSpan.join(", ") || "—"} | ${input.cf.earliest ?? "—"} | ${input.cf.latest ?? "—"} |`,
    `| Chart of Accounts (active) | ${input.coaAccountCount} accounts | — | — | — |`,
    "",
    "## Deposit / clearing diligence",
    "",
    input.undeposited
      ? `- **Undeposited Funds:** \`${input.undeposited.accountName}\` ≈ **$${Math.abs(input.undeposited.latestBalance).toLocaleString("en-US", { maximumFractionDigits: 2 })}**`
      : "- **Undeposited Funds:** not detected on Balance Sheet extract",
    input.deposits
      ? `- **ASC 606 Customer Deposits:** \`${input.deposits.accountName}\` ≈ **$${Math.abs(input.deposits.latestBalance).toLocaleString("en-US", { maximumFractionDigits: 2 })}** (excluded from free-cash burn)`
      : "- **ASC 606 Customer Deposits:** not detected — verify CoA",
    "",
    "## Buyer / investor packaging caveats",
    "",
  ];

  for (const note of input.notes) {
    lines.push(`- **[${note.severity}]** \`${note.code}\`: ${note.message}`);
  }

  if (input.error) {
    lines.push("", "## Probe error", "", "```", input.error, "```");
  }

  lines.push(
    "",
    "## Sufficiency verdict",
    "",
    input.connected && input.pl.monthColumns >= 12
      ? "**Sufficient for a first-pass institutional 12-month YoY proforma**, subject to the caveats above (especially Undeposited Funds cleanup and ASC 606 deposit exclusion)."
      : "**Insufficient live history for a clean institutional pack** without supplemental normalization or a successful QBO reconnect + report pull.",
    "",
  );

  return lines.join("\n");
}

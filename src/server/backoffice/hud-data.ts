import { fetchQboChartOfAccounts, fetchQboCompanyInfo } from "@/server/integrations/qbo/client";
import {
  fetchQboBalanceSheetByMonth,
  fetchQboCashFlowByMonth,
  fetchQboProfitAndLossByMonth,
  readQboTokenReadiness,
} from "@/server/integrations/qbo/reports";
import { probeLiveQboToken } from "@/server/integrations/qbo/live-token-probe";
import {
  buildProformaPackage,
  buildSyntheticBalanceSheet,
  buildSyntheticPlReport,
  monthHasActivity,
} from "@/server/backoffice/proforma-engine";
import { detectForensicAnomalies } from "@/server/backoffice/anomalies";
import {
  analyzeReportCoverage,
  buildDataQualityNotes,
  detectCustomerDepositLiability,
  detectUndepositedFundsBalance,
  renderReadinessMarkdown,
} from "@/server/backoffice/readiness";
import type { ProformaAssumptions, ProformaPackage } from "@/server/backoffice/types";
import { DEFAULT_PROFORMA_ASSUMPTIONS } from "@/server/backoffice/types";

function attachForensicFlags(pkg: ProformaPackage): ProformaPackage {
  const months = pkg.years.flatMap((y) => y.months).filter((m) => !m.isProforma);
  const undepositedLatest =
    pkg.accountLines
      .filter((l) => l.channelOrCategory === "undeposited_funds")
      .flatMap((l) => l.monthly)
      .filter((v) => v !== 0)
      .at(-1) ?? null;
  const forensicFlags = detectForensicAnomalies({
    accountLines: pkg.accountLines,
    months: months.filter(monthHasActivity),
    undepositedLatest,
  });
  return { ...pkg, forensicFlags };
}

function currentYear(): number {
  return new Date().getUTCFullYear();
}

function rangeStart(yearsBack: number): string {
  const y = currentYear() - yearsBack;
  return `${y}-01-01`;
}

function rangeEnd(): string {
  const d = new Date();
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Load institutional proforma package from live QBO (read-only).
 * Falls back to clearly-labeled synthetic actuals when QBO is unavailable
 * so the HUD still renders structure for the principal.
 */
export async function loadBackofficeProformaPackage(options?: {
  assumptions?: ProformaAssumptions;
  allowSyntheticFallback?: boolean;
}): Promise<{
  pkg: ProformaPackage;
  readinessMarkdown: string;
  source: "qbo" | "synthetic_fallback";
}> {
  const assumptions = options?.assumptions ?? DEFAULT_PROFORMA_ASSUMPTIONS;
  const allowSynthetic = options?.allowSyntheticFallback !== false;
  const y = currentYear();
  const actualYears = [y - 2, y - 1];
  const ytdYear = y;
  const proformaYear = y + 1;
  const startDate = rangeStart(2);
  const endDate = rangeEnd();

  const token = await readQboTokenReadiness().catch(() => ({
    environment: "unknown",
    realmId: null,
    hasAccessToken: false,
    hasRefreshToken: false,
    expiresAt: null,
  }));

  let companyName: string | null = null;
  let connected = false;
  let lastSyncAt: string | null = null;
  let error: string | null = null;
  let coaCount = 0;

  try {
    const probe = await probeLiveQboToken({ force: true });
    connected = probe.ok;
    lastSyncAt = probe.checkedAt;
    companyName = probe.companyName ?? null;
    if (!probe.ok) error = probe.detail;
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }

  try {
    if (connected) {
      const info = await fetchQboCompanyInfo();
      companyName = info.companyName || companyName;
      const coa = await fetchQboChartOfAccounts();
      coaCount = coa.length;
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
    connected = false;
  }

  if (connected) {
    try {
      const [pl, bs, cf] = await Promise.all([
        fetchQboProfitAndLossByMonth({ startDate, endDate }),
        fetchQboBalanceSheetByMonth({ startDate, endDate }),
        fetchQboCashFlowByMonth({ startDate, endDate }),
      ]);

      const plCov = analyzeReportCoverage(pl);
      const bsCov = analyzeReportCoverage(bs);
      const cfCov = analyzeReportCoverage(cf);
      const undeposited = detectUndepositedFundsBalance(bs);
      const deposits = detectCustomerDepositLiability(bs);
      const notes = buildDataQualityNotes({
        connected: true,
        lastSyncAt,
        pl: plCov,
        bs: bsCov,
        cf: cfCov,
        coaAccountCount: coaCount,
        undeposited,
        deposits,
      });

      const pkg = buildProformaPackage({
        companyName,
        realmId: token.realmId,
        profitAndLoss: pl,
        balanceSheet: bs,
        cashFlow: cf,
        actualYears: [...actualYears, ytdYear],
        ytdYear,
        proformaYear,
        assumptions,
        dataQuality: notes,
      });

      const readinessMarkdown = renderReadinessMarkdown({
        generatedAt: new Date().toISOString(),
        environment: token.environment,
        realmId: token.realmId,
        companyName,
        connected: true,
        token,
        pl: plCov,
        bs: bsCov,
        cf: cfCov,
        coaAccountCount: coaCount,
        undeposited,
        deposits,
        notes,
      });

      return { pkg: attachForensicFlags(pkg), readinessMarkdown, source: "qbo" };
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
      connected = false;
    }
  }

  if (!allowSynthetic) {
    throw new Error(error ?? "QBO reports unavailable");
  }

  const years = [...actualYears, ytdYear];
  const pl = buildSyntheticPlReport(years, {
    monthlyRevenue: 185_000,
    monthlyCogs: 97_000,
    monthlyOpex: 72_000,
    growthPerYear: 0.1,
  });
  const bs = buildSyntheticBalanceSheet(years, {
    startingCash: 420_000,
    monthlyCashDelta: -8_500,
    startingDepositLiability: 310_000,
    monthlyDepositDelta: 12_000,
  });
  const plCov = analyzeReportCoverage(pl);
  const bsCov = analyzeReportCoverage(bs);
  const undeposited = detectUndepositedFundsBalance(bs);
  const deposits = detectCustomerDepositLiability(bs);
  const notes = buildDataQualityNotes({
    connected: false,
    lastSyncAt,
    pl: plCov,
    bs: bsCov,
    cf: analyzeReportCoverage(null),
    coaAccountCount: coaCount,
    undeposited,
    deposits,
    error,
  });
  notes.unshift({
    severity: "critical",
    code: "SYNTHETIC_FALLBACK",
    message:
      "HUD is rendering synthetic institutional fixtures because live QBO reports were unavailable. Do not send this pack to buyers until QBO reconnect succeeds.",
  });

  const pkg = buildProformaPackage({
    companyName: companyName ?? "CC Patio (synthetic fixture)",
    realmId: token.realmId,
    profitAndLoss: pl,
    balanceSheet: bs,
    cashFlow: null,
    actualYears: years,
    ytdYear,
    proformaYear,
    assumptions,
    dataQuality: notes,
  });

  const readinessMarkdown = renderReadinessMarkdown({
    generatedAt: new Date().toISOString(),
    environment: token.environment,
    realmId: token.realmId,
    companyName,
    connected: false,
    token,
    pl: plCov,
    bs: bsCov,
    cf: analyzeReportCoverage(null),
    coaAccountCount: coaCount,
    undeposited,
    deposits,
    notes,
    error,
  });

  return { pkg: attachForensicFlags(pkg), readinessMarkdown, source: "synthetic_fallback" };
}

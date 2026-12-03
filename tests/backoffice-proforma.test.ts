import { describe, expect, it } from "vitest";
import {
  aggregateMonthlyActuals,
  buildProformaPackage,
  buildSyntheticBalanceSheet,
  buildSyntheticPlReport,
  computeBurnRate,
  projectProformaYear,
} from "@/server/backoffice/proforma-engine";
import { proformaToCsv, proformaToJson } from "@/server/backoffice/export";
import {
  analyzeReportCoverage,
  detectUndepositedFundsBalance,
  detectCustomerDepositLiability,
  buildDataQualityNotes,
} from "@/server/backoffice/readiness";

describe("backoffice proforma + burn-rate engine", () => {
  const years = [2024, 2025, 2026];

  it("aggregates 12 months per year with channel / cogs / opex detail", () => {
    const pl = buildSyntheticPlReport(years, {
      monthlyRevenue: 200_000,
      monthlyCogs: 100_000,
      monthlyOpex: 70_000,
      growthPerYear: 0.1,
    });
    const months = aggregateMonthlyActuals({
      profitAndLoss: pl,
      years,
    });

    expect(months).toHaveLength(36);
    const jan2024 = months.find((m) => m.year === 2024 && m.month === 1);
    expect(jan2024).toBeTruthy();
    expect(jan2024!.totalRevenue).toBeGreaterThan(0);
    expect(jan2024!.revenueByChannel.ecommerce).toBeGreaterThan(0);
    expect(jan2024!.revenueByChannel.showroom_mto).toBeGreaterThan(0);
    expect(jan2024!.cogsByCategory.aluminum_materials).toBeGreaterThan(0);
    expect(jan2024!.opexByCategory.payroll_benefits).toBeGreaterThan(0);
    expect(jan2024!.grossMarginPct).toBeGreaterThan(0.3);
    expect(jan2024!.grossMarginPct).toBeLessThan(0.7);
  });

  it("excludes ASC 606 customer deposit inflows from free-cash / net burn", () => {
    const pl = buildSyntheticPlReport([2025], {
      monthlyRevenue: 150_000,
      monthlyCogs: 80_000,
      monthlyOpex: 90_000, // intentional operating burn
    });
    const bs = buildSyntheticBalanceSheet([2025], {
      startingCash: 500_000,
      monthlyCashDelta: -5_000,
      startingDepositLiability: 200_000,
      monthlyDepositDelta: 25_000, // large deposit inflows
    });

    const months = aggregateMonthlyActuals({
      profitAndLoss: pl,
      balanceSheet: bs,
      years: [2025],
    });

    const mid = months.find((m) => m.month === 6)!;
    expect(mid.customerDepositLiability).toBeGreaterThan(200_000);
    expect(mid.customerDepositInflow).toBeGreaterThan(0);
    // Net burn must equal operating path — deposits do not improve free cash
    expect(mid.netCashBurn).toBe(mid.operatingCashBurn);
    expect(mid.freeCashFlow).toBe(mid.operatingCashBurn);
    // Operating burn should be negative given OpEx > GM roughly
    expect(mid.netCashBurn).toBeLessThan(0);

    const burn = computeBurnRate(months, { asOf: { year: 2025, month: 6 } });
    expect(burn.depositExcludedFromFreeCash).toBe(true);
    expect(burn.customerDepositLiability).toBe(mid.customerDepositLiability);
    expect(burn.trailing3MonthAvgBurn).toBeLessThan(0);
    expect(burn.monthsRunway).not.toBeNull();
    expect(burn.monthsRunway!).toBeGreaterThan(0);
  });

  it("builds YoY package with forward proforma and exportable CSV/JSON", () => {
    const pl = buildSyntheticPlReport([2024, 2025, 2026], {
      monthlyRevenue: 180_000,
      monthlyCogs: 95_000,
      monthlyOpex: 75_000,
      growthPerYear: 0.08,
    });
    const bs = buildSyntheticBalanceSheet([2024, 2025, 2026], {
      startingCash: 400_000,
      monthlyCashDelta: -7_500,
      startingDepositLiability: 250_000,
      monthlyDepositDelta: 10_000,
    });

    const pkg = buildProformaPackage({
      companyName: "CC Patio",
      realmId: "test-realm",
      profitAndLoss: pl,
      balanceSheet: bs,
      actualYears: [2024, 2025, 2026],
      ytdYear: 2026,
      proformaYear: 2027,
      dataQuality: [],
    });

    expect(pkg.years.map((y) => y.year)).toEqual([2024, 2025, 2026, 2027]);
    expect(pkg.years.find((y) => y.year === 2027)?.kind).toBe("proforma");
    expect(pkg.years.find((y) => y.year === 2026)?.kind).toBe("ytd");
    expect(pkg.yoy.length).toBeGreaterThanOrEqual(2);
    expect(pkg.kpis.ttmRevenue).toBeGreaterThan(0);
    expect(pkg.burn.depositExcludedFromFreeCash).toBe(true);

    const projected = projectProformaYear(
      pkg.years.find((y) => y.year === 2026)!.months,
      2027,
    );
    expect(projected).toHaveLength(12);
    expect(projected.every((m) => m.isProforma)).toBe(true);

    const csv = proformaToCsv(pkg);
    expect(csv).toContain("Total Revenue");
    expect(csv).toContain("Customer Deposit Inflow (ASC 606)");
    expect(csv).toContain("Net Cash Burn (ex-deposits)");

    const json = JSON.parse(proformaToJson(pkg));
    expect(json.kpis.asc606DepositLiability).toBeDefined();
  });

  it("flags Undeposited Funds backlog and deposit liability in readiness notes", () => {
    const bs = buildSyntheticBalanceSheet([2025], {
      startingCash: 100_000,
      monthlyCashDelta: 0,
      startingDepositLiability: 50_000,
      monthlyDepositDelta: 1_000,
    });
    const undeposited = detectUndepositedFundsBalance(bs);
    const deposits = detectCustomerDepositLiability(bs);
    expect(undeposited?.latestBalance).toBe(684_900);
    expect(deposits?.latestBalance).toBeGreaterThan(0);

    const plCov = analyzeReportCoverage(
      buildSyntheticPlReport([2025], {
        monthlyRevenue: 1,
        monthlyCogs: 1,
        monthlyOpex: 1,
      }),
    );
    const notes = buildDataQualityNotes({
      connected: true,
      lastSyncAt: new Date().toISOString(),
      pl: plCov,
      bs: analyzeReportCoverage(bs),
      cf: analyzeReportCoverage(null),
      coaAccountCount: 120,
      undeposited,
      deposits,
    });
    expect(notes.some((n) => n.code === "UNDEPOSITED_FUNDS_BACKLOG")).toBe(true);
    expect(notes.some((n) => n.code === "ASC606_DEPOSIT_LIABILITY")).toBe(true);
  });
});

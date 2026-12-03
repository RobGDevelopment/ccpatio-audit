import { describe, expect, it } from "vitest";
import {
  aggregateMonthlyActuals,
  buildProformaPackage,
  buildSyntheticBalanceSheet,
  buildSyntheticPlReport,
  classifyOpex,
  computeBurnRate,
  isBankCashAccount,
  latestCompletedMonth,
  projectProformaYear,
  resolveProformaBaseMonth,
} from "@/server/backoffice/proforma-engine";
import {
  detectForensicAnomalies,
  buildNormalizedProformaPackage,
} from "@/server/backoffice/anomalies";
import { proformaToCsv, proformaToJson } from "@/server/backoffice/export";
import {
  analyzeReportCoverage,
  detectUndepositedFundsBalance,
  detectCustomerDepositLiability,
  buildDataQualityNotes,
} from "@/server/backoffice/readiness";
import type { AccountLineItem, MonthlyActual } from "@/server/backoffice/types";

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
    expect(jan2024!.grossMonthlyCashBurn).toBe(
      jan2024!.totalCogs + jan2024!.totalOpex,
    );
  });

  it("maps marketing vendors and travel out of other/occupancy", () => {
    expect(classifyOpex("Facebook/Instagram")).toBe("marketing_ads");
    expect(classifyOpex("Google")).toBe("marketing_ads");
    expect(classifyOpex("LinkedIn")).toBe("marketing_ads");
    expect(classifyOpex("Exhibition/Conference")).toBe("marketing_ads");
    expect(classifyOpex("PrimeView")).toBe("marketing_ads");
    expect(classifyOpex("Dragonfly Productions")).toBe("marketing_ads");
    expect(classifyOpex("Airfare/Car Rental/Transportation")).toBe("travel_auto");
  });

  it("excludes loans/LOC and Undeposited Funds from bank cash", () => {
    expect(isBankCashAccount("Operating Checking", "Bank Accounts")).toBe(true);
    expect(isBankCashAccount("Undeposited Funds", "Other Current Assets")).toBe(
      false,
    );
    expect(
      isBankCashAccount("Line of Credit - WEBBANK", "Long Term Liabilities"),
    ).toBe(false);
    expect(
      isBankCashAccount("Loan - Bank of America (Truck)", "Long Term Liabilities"),
    ).toBe(false);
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
    // Operating = EBITDA; net = EBITDA - WC; deposits never improve free cash
    expect(mid.operatingCashBurn).toBe(mid.ebitda);
    expect(mid.netCashBurn).toBe(mid.ebitda - mid.workingCapitalDelta);
    expect(mid.freeCashFlow).toBe(mid.netCashBurn);
    expect(mid.operatingCashBurn).toBeLessThan(0);

    // LOC with "bank" in the name must not zero out cash
    expect(mid.cashBalance).toBeGreaterThan(0);

    const burn = computeBurnRate(months, { asOf: { year: 2025, month: 6 } });
    expect(burn.depositExcludedFromFreeCash).toBe(true);
    expect(burn.customerDepositLiability).toBe(mid.customerDepositLiability);
    expect(burn.asOfLabel).toBe("Jun 2025");
    expect(burn.grossMonthlyCashBurn).toBe(mid.grossMonthlyCashBurn);
    expect(burn.trailing3MonthAvgBurn).toBeLessThan(0);
    expect(burn.trailing3Direction).toBe("BURN");
    expect(burn.monthsRunway).not.toBeNull();
    expect(burn.monthsRunway!).toBeGreaterThan(0);
  });

  it("skips empty future months when selecting latest completed KPIs", () => {
    const pl = buildSyntheticPlReport([2026], {
      monthlyRevenue: 100_000,
      monthlyCogs: 40_000,
      monthlyOpex: 50_000,
    });
    // Zero out Dec in the report values
    const decCols = pl.columns
      .map((c, idx) => ({ c, idx }))
      .filter((x) => x.c.year === 2026 && x.c.month === 12);
    for (const row of pl.rows) {
      for (const { idx } of decCols) row.values[idx] = 0;
    }
    const months = aggregateMonthlyActuals({ profitAndLoss: pl, years: [2026] });
    const last = latestCompletedMonth(months);
    expect(last?.month).toBe(11);
    expect(last?.label).toBe("Nov 2026");
    const burn = computeBurnRate(months);
    expect(burn.asOfMonth).toBe(11);
    expect(burn.grossMonthlyCashBurn).toBeGreaterThan(0);
  });

  it("projects Dec proforma from seasonal baseline when base Dec is empty", () => {
    const pl = buildSyntheticPlReport([2024, 2025, 2026], {
      monthlyRevenue: 180_000,
      monthlyCogs: 95_000,
      monthlyOpex: 75_000,
      growthPerYear: 0.08,
    });
    const dec2026Cols = pl.columns
      .map((c, idx) => ({ c, idx }))
      .filter((x) => x.c.year === 2026 && x.c.month === 12);
    for (const row of pl.rows) {
      for (const { idx } of dec2026Cols) row.values[idx] = 0;
    }
    const months = aggregateMonthlyActuals({
      profitAndLoss: pl,
      years: [2024, 2025, 2026],
    });
    const base2026 = months.filter((m) => m.year === 2026);
    expect(base2026.find((m) => m.month === 12)?.totalRevenue).toBe(0);

    const resolved = resolveProformaBaseMonth(12, base2026, months);
    expect(resolved.totalRevenue).toBeGreaterThan(0);

    const projected = projectProformaYear(base2026, 2027, undefined, months);
    expect(projected[11]!.totalRevenue).toBeGreaterThan(0);
    expect(projected[11]!.isProforma).toBe(true);
  });

  it("builds YoY package with forward proforma, year-tagged account lines, and exportable CSV/JSON", () => {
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
    expect(pkg.kpis.asOfLabel).toBeTruthy();
    expect(pkg.kpis.grossMonthlyCashBurn).toBeGreaterThan(0);
    expect(pkg.burn.depositExcludedFromFreeCash).toBe(true);
    expect(pkg.accountLines.every((l) => typeof l.year === "number")).toBe(true);
    expect(pkg.accountLines.some((l) => l.section === "bs")).toBe(true);

    const csv = proformaToCsv(pkg);
    expect(csv).toContain("Total Revenue");
    expect(csv).toContain("Gross Monthly Cash Burn");
    expect(csv).toContain("Customer Deposit Inflow (ASC 606)");
    expect(csv).toContain("Total Net Cash Burn");

    const json = JSON.parse(proformaToJson(pkg));
    expect(json.kpis.asc606DepositLiability).toBeDefined();
    expect(json.kpis.grossMonthlyCashBurn).toBeDefined();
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

  it("detects forensic anomalies and supports normalized view stripping", () => {
    const lines: AccountLineItem[] = [
      {
        year: 2025,
        accountName: "Dekton",
        qboSection: "Cost of Goods Sold",
        section: "cogs",
        channelOrCategory: "sunbrella_ultraleather_dekton",
        monthly: [10_000, 12_000, 11_000, 10_000, 9_000, 11_000, 10_000, 12_000, 11_000, 10_000, 9_000, -316_900],
        annual: -211_900,
      },
      {
        year: 2024,
        accountName: "Leased Employees - CC Real Estate",
        qboSection: "Cost of Goods Sold",
        section: "cogs",
        channelOrCategory: "other",
        monthly: Array.from({ length: 12 }, (_, i) => (i === 11 ? -250_000 : 0)),
        annual: -250_000,
      },
      {
        year: 2025,
        accountName: "2628-2649 E Adams St",
        qboSection: "Cost of Goods Sold",
        section: "cogs",
        channelOrCategory: "other",
        monthly: Array.from({ length: 12 }, () => 43_000),
        annual: 516_000,
      },
      {
        year: 2026,
        accountName: "Furniture Sales",
        qboSection: "Income",
        section: "revenue",
        channelOrCategory: "ecommerce",
        monthly: Array.from({ length: 12 }, () => 80_000),
        annual: 960_000,
      },
    ];

    const months: MonthlyActual[] = Array.from({ length: 12 }, (_, i) => ({
      year: 2026,
      month: (i + 1) as 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12,
      label: `M${i + 1} 2026`,
      revenueByChannel: {
        ecommerce: 80_000,
        showroom_mto: 0,
        freight_addons: 0,
        discounts_refunds: 0,
        other: 0,
      },
      totalRevenue: 80_000,
      cogsByCategory: {
        aluminum_materials: 0,
        sunbrella_ultraleather_dekton: 0,
        direct_shop_labor: 0,
        freight_in: 0,
        other: 40_000,
      },
      totalCogs: 40_000,
      grossMargin: 40_000,
      grossMarginPct: 0.5,
      opexByCategory: {
        payroll_benefits: 0,
        occupancy: 0,
        marketing_ads: 0,
        software_integrations: 0,
        ga: 0,
        travel_auto: 0,
        other: 160_000,
      },
      totalOpex: 160_000,
      ebitda: -120_000,
      netIncome: -120_000,
      workingCapitalDelta: 0,
      grossMonthlyCashBurn: 200_000,
      operatingCashBurn: -120_000,
      customerDepositInflow: 0,
      netCashBurn: -120_000,
      cashBalance: 0,
      customerDepositLiability: 0,
      freeCashFlow: -120_000,
      isProforma: false,
    }));

    const flags = detectForensicAnomalies({
      accountLines: lines,
      months,
      undepositedLatest: 734_563,
    });

    expect(flags.some((f) => f.code === "YEAR_END_OR_SPIKE_REVERSAL")).toBe(true);
    expect(flags.some((f) => f.code === "INTERCOMPANY_WASH")).toBe(true);
    expect(flags.some((f) => f.code === "FACILITY_RENT_IN_COGS")).toBe(true);
    expect(flags.some((f) => f.code === "MISSING_CASH_BALANCE")).toBe(true);
    expect(flags.some((f) => f.code === "MISSING_SHOWROOM_MTO_CHANNEL")).toBe(true);
    expect(flags.some((f) => f.code === "CLEARING_OR_UNALLOCATED")).toBe(true);

    const pl = buildSyntheticPlReport([2025, 2026], {
      monthlyRevenue: 100_000,
      monthlyCogs: 40_000,
      monthlyOpex: 50_000,
    });
    const raw = buildProformaPackage({
      profitAndLoss: pl,
      actualYears: [2025, 2026],
      ytdYear: 2026,
      proformaYear: 2027,
      forensicFlags: flags,
      dataQuality: [],
    });
    // Inject facility + wash lines into package for normalization
    raw.accountLines = [...raw.accountLines, ...lines];
    raw.forensicFlags = flags;

    const normalized = buildNormalizedProformaPackage(raw);
    expect(
      normalized.dataQuality.some((n) => n.code === "NORMALIZED_VIEW"),
    ).toBe(true);
    const adams = normalized.accountLines.find(
      (l) => l.accountName === "2628-2649 E Adams St",
    );
    expect(adams?.annual).toBe(0);
  });
});

import {
  DEFAULT_PROFORMA_ASSUMPTIONS,
  MONTH_LABELS,
  type AccountLineItem,
  type BurnRateSnapshot,
  type CogsCategoryKey,
  type DataQualityNote,
  type MonthIndex,
  type MonthlyActual,
  type OpexCategoryKey,
  type ProformaAssumptions,
  type ProformaPackage,
  type QboNormalizedReport,
  type QboNormalizedRow,
  type RevenueChannelKey,
  type YearMatrix,
  type YoYVariance,
} from "@/server/backoffice/types";

function emptyRevenue(): Record<RevenueChannelKey, number> {
  return {
    ecommerce: 0,
    showroom_mto: 0,
    freight_addons: 0,
    discounts_refunds: 0,
    other: 0,
  };
}

function emptyCogs(): Record<CogsCategoryKey, number> {
  return {
    aluminum_materials: 0,
    sunbrella_ultraleather_dekton: 0,
    direct_shop_labor: 0,
    freight_in: 0,
    other: 0,
  };
}

function emptyOpex(): Record<OpexCategoryKey, number> {
  return {
    payroll_benefits: 0,
    occupancy: 0,
    marketing_ads: 0,
    software_integrations: 0,
    ga: 0,
    other: 0,
  };
}

export function classifyRevenueChannel(accountName: string): RevenueChannelKey {
  const n = accountName.toLowerCase();
  if (/discount|refund|return|allowance|contra/.test(n)) return "discounts_refunds";
  if (/freight|shipping|addon|add-on|delivery|white.?glove/.test(n)) {
    return "freight_addons";
  }
  if (/showroom|mto|retail|pos|clover|in.?store/.test(n)) return "showroom_mto";
  if (/e-?comm|online|woo|web|shopify|website/.test(n)) return "ecommerce";
  if (/sales|revenue|income/.test(n)) return "ecommerce";
  return "other";
}

export function classifyCogs(accountName: string): CogsCategoryKey {
  const n = accountName.toLowerCase();
  if (/sunbrella|ultraleather|dekton|fabric|textile|stone/.test(n)) {
    return "sunbrella_ultraleather_dekton";
  }
  if (/freight.?in|inbound|landed/.test(n)) return "freight_in";
  if (/labor|wages|shop|production|weld|fabricat/.test(n)) {
    return "direct_shop_labor";
  }
  if (/aluminum|material|cogs|cost of|inventory|raw|steel|extrusion/.test(n)) {
    return "aluminum_materials";
  }
  return "other";
}

export function classifyOpex(accountName: string): OpexCategoryKey {
  const n = accountName.toLowerCase();
  if (/payroll|salary|wage|benefit|401|health|insurance.?employee|payroll tax/.test(n)) {
    return "payroll_benefits";
  }
  if (/rent|lease|occupancy|utilities|factory|showroom.?rent|property/.test(n)) {
    return "occupancy";
  }
  if (/marketing|advertis|ads|meta|google.?ads|promo|brand/.test(n)) {
    return "marketing_ads";
  }
  if (/software|saas|subscription|integration|quickbooks|katana|shopify|hosting|aws|cloud/.test(n)) {
    return "software_integrations";
  }
  if (/legal|accounting|office|g.?&.?a|admin|insurance|bank|professional/.test(n)) {
    return "ga";
  }
  return "other";
}

function monthIndex(n: number): MonthIndex {
  return Math.min(12, Math.max(1, Math.round(n))) as MonthIndex;
}

function sumRecord(rec: Record<string, number>): number {
  return Object.values(rec).reduce((a, b) => a + b, 0);
}

function pctChange(a: number, b: number): number | null {
  if (a === 0) return b === 0 ? 0 : null;
  return ((b - a) / Math.abs(a)) * 100;
}

function avg(nums: number[]): number {
  if (nums.length === 0) return 0;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

export function buildEmptyMonth(
  year: number,
  month: MonthIndex,
  opts?: { isProforma?: boolean; cashBalance?: number; depositLiability?: number },
): MonthlyActual {
  return {
    year,
    month,
    label: `${MONTH_LABELS[month - 1]} ${year}`,
    revenueByChannel: emptyRevenue(),
    totalRevenue: 0,
    cogsByCategory: emptyCogs(),
    totalCogs: 0,
    grossMargin: 0,
    grossMarginPct: 0,
    opexByCategory: emptyOpex(),
    totalOpex: 0,
    ebitda: 0,
    netIncome: 0,
    workingCapitalDelta: 0,
    operatingCashBurn: 0,
    customerDepositInflow: 0,
    netCashBurn: 0,
    cashBalance: opts?.cashBalance ?? 0,
    customerDepositLiability: opts?.depositLiability ?? 0,
    freeCashFlow: 0,
    isProforma: Boolean(opts?.isProforma),
  };
}

function finalizeMonth(m: MonthlyActual): MonthlyActual {
  const totalRevenue = sumRecord(m.revenueByChannel);
  const totalCogs = sumRecord(m.cogsByCategory);
  const totalOpex = sumRecord(m.opexByCategory);
  const grossMargin = totalRevenue - totalCogs;
  const grossMarginPct = totalRevenue === 0 ? 0 : grossMargin / totalRevenue;
  const ebitda = grossMargin - totalOpex;
  const netIncome = m.netIncome !== 0 ? m.netIncome : ebitda;
  // Operating cash burn: negative ebitda adjusted for WC; deposits excluded.
  const operatingCashBurn = ebitda - m.workingCapitalDelta;
  const netCashBurn = operatingCashBurn; // ASC 606 deposits already excluded
  const freeCashFlow = operatingCashBurn;

  return {
    ...m,
    totalRevenue,
    totalCogs,
    totalOpex,
    grossMargin,
    grossMarginPct,
    ebitda,
    netIncome,
    operatingCashBurn,
    netCashBurn,
    freeCashFlow,
  };
}

/**
 * Detect customer-deposit / unearned-revenue accounts for ASC 606 exclusion.
 */
export function isCustomerDepositAccount(name: string): boolean {
  const n = name.toLowerCase();
  return /customer.?deposit|unearned|deferred.?revenue|asc\s*606|liability.?deposit/.test(
    n,
  );
}

export function isUndepositedFundsAccount(name: string): boolean {
  const n = name.toLowerCase();
  return /undeposited|payments to deposit|gateway clearing|merchant clearing/.test(
    n,
  );
}

/**
 * Aggregate P&L (+ optional BS/CF) normalized reports into monthly actuals.
 * Customer deposit liability changes are tracked separately and never inflate free cash.
 */
export function aggregateMonthlyActuals(input: {
  profitAndLoss: QboNormalizedReport;
  balanceSheet?: QboNormalizedReport | null;
  cashFlow?: QboNormalizedReport | null;
  years: number[];
}): MonthlyActual[] {
  const { profitAndLoss, balanceSheet, cashFlow, years } = input;
  const byKey = new Map<string, MonthlyActual>();

  for (const year of years) {
    for (let m = 1; m <= 12; m++) {
      const month = monthIndex(m);
      const key = `${year}-${month}`;
      byKey.set(key, buildEmptyMonth(year, month));
    }
  }

  const applyPlRow = (row: QboNormalizedRow, sectionHint: string) => {
    profitAndLoss.columns.forEach((col, idx) => {
      if (!col.year || !col.month) return;
      const key = `${col.year}-${col.month}`;
      const month = byKey.get(key);
      if (!month) return;
      const raw = Number(row.values[idx] ?? 0);
      if (!Number.isFinite(raw) || raw === 0) return;

      const group = `${sectionHint} ${row.group} ${row.accountName}`.toLowerCase();
      if (/income|revenue|sales/.test(group) && !/cogs|cost of|expense/.test(group)) {
        const channel = classifyRevenueChannel(row.accountName);
        // QBO income is usually positive; discounts may be negative
        month.revenueByChannel[channel] += raw;
        return;
      }
      if (/cogs|cost of goods|cost of sales|direct cost/.test(group)) {
        month.cogsByCategory[classifyCogs(row.accountName)] += Math.abs(raw);
        return;
      }
      if (/expense|operating|payroll|rent|marketing|sg.?&.?a/.test(group)) {
        month.opexByCategory[classifyOpex(row.accountName)] += Math.abs(raw);
        return;
      }
      // Fallback: expense-like account names
      if (/expense|payroll|rent|wage|software|insurance|utilities/.test(row.accountName.toLowerCase())) {
        month.opexByCategory[classifyOpex(row.accountName)] += Math.abs(raw);
      }
    });
  };

  for (const row of profitAndLoss.rows) {
    applyPlRow(row, row.group);
  }

  // Balance sheet: cash + customer deposit liability ending balances
  if (balanceSheet) {
    for (const row of balanceSheet.rows) {
      const name = row.accountName;
      balanceSheet.columns.forEach((col, idx) => {
        if (!col.year || !col.month) return;
        const month = byKey.get(`${col.year}-${col.month}`);
        if (!month) return;
        const raw = Number(row.values[idx] ?? 0);
        if (!Number.isFinite(raw)) return;
        if (/^cash\b|checking|savings|bank|money market/i.test(name) || /cash/i.test(row.group)) {
          // Prefer the largest cash-like balance if multiple accounts accumulate
          month.cashBalance += raw;
        }
        if (isCustomerDepositAccount(name) || isCustomerDepositAccount(row.group)) {
          month.customerDepositLiability += Math.abs(raw);
        }
      });
    }
  }

  // Cash flow: isolate deposit inflows vs operating
  if (cashFlow) {
    for (const row of cashFlow.rows) {
      cashFlow.columns.forEach((col, idx) => {
        if (!col.year || !col.month) return;
        const month = byKey.get(`${col.year}-${col.month}`);
        if (!month) return;
        const raw = Number(row.values[idx] ?? 0);
        if (!Number.isFinite(raw) || raw === 0) return;
        if (isCustomerDepositAccount(row.accountName) || isCustomerDepositAccount(row.group)) {
          // Positive = deposit cash received (liability increase) — exclude from free cash
          month.customerDepositInflow += raw;
          return;
        }
        if (/working capital|accounts receivable|inventory|accounts payable/i.test(row.accountName)) {
          month.workingCapitalDelta += raw;
        }
      });
    }
  }

  // Deposit liability month-over-month as inflow proxy when CF missing
  const sorted = [...byKey.values()].sort((a, b) =>
    a.year === b.year ? a.month - b.month : a.year - b.year,
  );
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i]!;
    if (cur.customerDepositInflow === 0 && i > 0) {
      const prev = sorted[i - 1]!;
      const delta = cur.customerDepositLiability - prev.customerDepositLiability;
      if (delta > 0) cur.customerDepositInflow = delta;
    }
    byKey.set(`${cur.year}-${cur.month}`, finalizeMonth(cur));
  }

  return [...byKey.values()].sort((a, b) =>
    a.year === b.year ? a.month - b.month : a.year - b.year,
  );
}

export function computeBurnRate(
  months: MonthlyActual[],
  opts?: { asOf?: { year: number; month: MonthIndex } },
): BurnRateSnapshot {
  const completed = months.filter((m) => !m.isProforma);
  let cursor = completed[completed.length - 1];
  if (opts?.asOf) {
    cursor =
      completed.find(
        (m) => m.year === opts.asOf!.year && m.month === opts.asOf!.month,
      ) ?? cursor;
  }
  if (!cursor) {
    return {
      currentMonthNetBurn: 0,
      trailing3MonthAvgBurn: 0,
      trailing6MonthAvgBurn: 0,
      grossCashBurn: 0,
      cashOnHand: 0,
      customerDepositLiability: 0,
      monthsRunway: null,
      depositExcludedFromFreeCash: true,
    };
  }

  const idx = completed.findIndex(
    (m) => m.year === cursor!.year && m.month === cursor!.month,
  );
  const window = (n: number) =>
    completed.slice(Math.max(0, idx - n + 1), idx + 1).map((m) => m.netCashBurn);

  const trailing3 = window(3);
  const trailing6 = window(6);
  const trailing3MonthAvgBurn = avg(trailing3);
  const trailing6MonthAvgBurn = avg(trailing6);

  // Burn for runway: use absolute average of negative net cash (burn); generation → null runway
  const burnForRunway =
    trailing3MonthAvgBurn < 0
      ? Math.abs(trailing3MonthAvgBurn)
      : trailing6MonthAvgBurn < 0
        ? Math.abs(trailing6MonthAvgBurn)
        : 0;

  const cashOnHand = Math.max(0, cursor.cashBalance);
  const monthsRunway =
    burnForRunway > 0 ? Number((cashOnHand / burnForRunway).toFixed(2)) : null;

  const grossCashBurn =
    cursor.operatingCashBurn < 0
      ? Math.abs(cursor.operatingCashBurn)
      : Math.abs(Math.min(0, trailing3MonthAvgBurn));

  return {
    currentMonthNetBurn: cursor.netCashBurn,
    trailing3MonthAvgBurn,
    trailing6MonthAvgBurn,
    grossCashBurn,
    cashOnHand,
    customerDepositLiability: cursor.customerDepositLiability,
    monthsRunway,
    depositExcludedFromFreeCash: true,
  };
}

export function projectProformaYear(
  baseYearMonths: MonthlyActual[],
  targetYear: number,
  assumptions: ProformaAssumptions = DEFAULT_PROFORMA_ASSUMPTIONS,
): MonthlyActual[] {
  const baseByMonth = new Map(baseYearMonths.map((m) => [m.month, m]));
  let cash = baseYearMonths[baseYearMonths.length - 1]?.cashBalance ?? 0;
  let deposit = baseYearMonths[baseYearMonths.length - 1]?.customerDepositLiability ?? 0;

  const out: MonthlyActual[] = [];
  for (let m = 1; m <= 12; m++) {
    const month = monthIndex(m);
    const base = baseByMonth.get(month) ?? buildEmptyMonth(targetYear - 1, month);
    const revenueByChannel = emptyRevenue();
    (Object.keys(revenueByChannel) as RevenueChannelKey[]).forEach((k) => {
      revenueByChannel[k] = base.revenueByChannel[k] * (1 + assumptions.revenueGrowthRate);
    });
    const totalRevenue = sumRecord(revenueByChannel);
    const totalCogs = totalRevenue * (1 - assumptions.grossMarginPct);
    const cogsByCategory = emptyCogs();
    cogsByCategory.aluminum_materials = totalCogs * 0.55;
    cogsByCategory.sunbrella_ultraleather_dekton = totalCogs * 0.2;
    cogsByCategory.direct_shop_labor = totalCogs * 0.15;
    cogsByCategory.freight_in = totalCogs * 0.07;
    cogsByCategory.other = totalCogs * 0.03;

    const opexByCategory = emptyOpex();
    (Object.keys(opexByCategory) as OpexCategoryKey[]).forEach((k) => {
      opexByCategory[k] = base.opexByCategory[k] * (1 + assumptions.opexGrowthRate);
    });

    const workingCapitalDelta = totalRevenue * assumptions.workingCapitalPctOfRevenue * 0.08;
    // Deposits: hold flat for proforma (do not treat as free cash)
    const customerDepositInflow = 0;

    let draft = {
      ...buildEmptyMonth(targetYear, month, {
        isProforma: true,
        cashBalance: cash,
        depositLiability: deposit,
      }),
      revenueByChannel,
      cogsByCategory,
      opexByCategory,
      workingCapitalDelta,
      customerDepositInflow,
    };
    draft = finalizeMonth(draft);
    cash = Math.max(0, cash + draft.operatingCashBurn);
    draft.cashBalance = cash;
    draft.customerDepositLiability = deposit;
    out.push(finalizeMonth(draft));
  }
  return out;
}

function yearTotals(months: MonthlyActual[]): YearMatrix["totals"] {
  const seed = buildEmptyMonth(0, 1);
  for (const m of months) {
    (Object.keys(seed.revenueByChannel) as RevenueChannelKey[]).forEach((k) => {
      seed.revenueByChannel[k] += m.revenueByChannel[k];
    });
    (Object.keys(seed.cogsByCategory) as CogsCategoryKey[]).forEach((k) => {
      seed.cogsByCategory[k] += m.cogsByCategory[k];
    });
    (Object.keys(seed.opexByCategory) as OpexCategoryKey[]).forEach((k) => {
      seed.opexByCategory[k] += m.opexByCategory[k];
    });
    seed.workingCapitalDelta += m.workingCapitalDelta;
    seed.customerDepositInflow += m.customerDepositInflow;
    seed.netIncome += m.netIncome;
  }
  const last = months[months.length - 1];
  seed.cashBalance = last?.cashBalance ?? 0;
  seed.customerDepositLiability = last?.customerDepositLiability ?? 0;
  const fin = finalizeMonth(seed);
  const { year: _y, month: _m, label: _l, isProforma: _p, ...totals } = fin;
  return totals;
}

export function buildYearMatrix(
  year: number,
  months: MonthlyActual[],
  kind: YearMatrix["kind"],
): YearMatrix {
  const filled = Array.from({ length: 12 }, (_, i) => {
    const month = monthIndex(i + 1);
    return (
      months.find((m) => m.year === year && m.month === month) ??
      buildEmptyMonth(year, month, { isProforma: kind === "proforma" })
    );
  });
  return { year, kind, months: filled, totals: yearTotals(filled) };
}

export function computeYoY(
  a: YearMatrix,
  b: YearMatrix,
): YoYVariance {
  return {
    yearA: a.year,
    yearB: b.year,
    revenuePct: pctChange(a.totals.totalRevenue, b.totals.totalRevenue),
    cogsPct: pctChange(a.totals.totalCogs, b.totals.totalCogs),
    opexPct: pctChange(a.totals.totalOpex, b.totals.totalOpex),
    ebitdaPct: pctChange(a.totals.ebitda, b.totals.ebitda),
    netIncomePct: pctChange(a.totals.netIncome, b.totals.netIncome),
    netBurnPct: pctChange(a.totals.netCashBurn, b.totals.netCashBurn),
  };
}

export function extractAccountLines(
  profitAndLoss: QboNormalizedReport,
  year: number,
): AccountLineItem[] {
  const monthCols = profitAndLoss.columns
    .map((c, idx) => ({ c, idx }))
    .filter((x) => x.c.year === year && x.c.month);

  const lines: AccountLineItem[] = [];
  for (const row of profitAndLoss.rows) {
    if (!row.accountName || /total/i.test(row.accountName)) continue;
    const monthly = Array.from({ length: 12 }, () => 0);
    for (const { c, idx } of monthCols) {
      monthly[(c.month as number) - 1] = Number(row.values[idx] ?? 0) || 0;
    }
    const annual = monthly.reduce((a, b) => a + b, 0);
    if (annual === 0 && monthly.every((v) => v === 0)) continue;

    const group = `${row.group} ${row.accountName}`.toLowerCase();
    let section: AccountLineItem["section"] = "other";
    let channelOrCategory = "other";
    if (/income|revenue|sales/.test(group) && !/cogs|cost of|expense/.test(group)) {
      section = "revenue";
      channelOrCategory = classifyRevenueChannel(row.accountName);
    } else if (/cogs|cost of/.test(group)) {
      section = "cogs";
      channelOrCategory = classifyCogs(row.accountName);
    } else if (/expense|operating/.test(group) || classifyOpex(row.accountName) !== "other") {
      section = "opex";
      channelOrCategory = classifyOpex(row.accountName);
    }

    lines.push({
      accountId: row.accountId,
      accountName: row.accountName,
      section,
      channelOrCategory,
      monthly,
      annual,
    });
  }
  return lines;
}

export function ttmRevenue(months: MonthlyActual[], asOf?: MonthlyActual): number {
  const completed = months.filter((m) => !m.isProforma);
  if (completed.length === 0) return 0;
  const end = asOf ?? completed[completed.length - 1]!;
  const idx = completed.findIndex((m) => m.year === end.year && m.month === end.month);
  const slice = completed.slice(Math.max(0, idx - 11), idx + 1);
  return slice.reduce((a, m) => a + m.totalRevenue, 0);
}

export function buildProformaPackage(input: {
  companyName?: string | null;
  realmId?: string | null;
  profitAndLoss: QboNormalizedReport;
  balanceSheet?: QboNormalizedReport | null;
  cashFlow?: QboNormalizedReport | null;
  actualYears: number[];
  ytdYear?: number;
  proformaYear?: number;
  assumptions?: ProformaAssumptions;
  dataQuality?: DataQualityNote[];
}): ProformaPackage {
  const assumptions = input.assumptions ?? DEFAULT_PROFORMA_ASSUMPTIONS;
  const allYears = [...input.actualYears];
  if (input.ytdYear && !allYears.includes(input.ytdYear)) allYears.push(input.ytdYear);

  const monthly = aggregateMonthlyActuals({
    profitAndLoss: input.profitAndLoss,
    balanceSheet: input.balanceSheet,
    cashFlow: input.cashFlow,
    years: allYears,
  });

  const years: YearMatrix[] = [];
  for (const year of input.actualYears) {
    const kind =
      input.ytdYear === year ? "ytd" : ("actual" as const);
    years.push(
      buildYearMatrix(
        year,
        monthly.filter((m) => m.year === year),
        kind,
      ),
    );
  }

  const baseForProforma =
    years.filter((y) => y.kind === "actual" || y.kind === "ytd").at(-1)?.months ??
    monthly.filter((m) => m.year === Math.max(...input.actualYears));

  if (input.proformaYear) {
    const projected = projectProformaYear(
      baseForProforma,
      input.proformaYear,
      assumptions,
    );
    years.push(buildYearMatrix(input.proformaYear, projected, "proforma"));
  }

  const yoy: YoYVariance[] = [];
  for (let i = 1; i < years.length; i++) {
    yoy.push(computeYoY(years[i - 1]!, years[i]!));
  }

  const burn = computeBurnRate(monthly);
  const lastActual = monthly.filter((m) => !m.isProforma).at(-1);
  const ttm = ttmRevenue(monthly, lastActual);
  const gm =
    lastActual && lastActual.totalRevenue !== 0
      ? lastActual.grossMarginPct
      : years.at(-2)?.totals.grossMarginPct ?? years[0]?.totals.grossMarginPct ?? 0;

  const accountLines = input.actualYears.flatMap((y) =>
    extractAccountLines(input.profitAndLoss, y),
  );

  return {
    generatedAt: new Date().toISOString(),
    companyName: input.companyName ?? null,
    realmId: input.realmId ?? null,
    years,
    yoy,
    burn,
    kpis: {
      ttmRevenue: ttm,
      grossMarginPct: gm,
      monthlyNetBurn: burn.currentMonthNetBurn,
      trailing3MonthAvgBurn: burn.trailing3MonthAvgBurn,
      trailing6MonthAvgBurn: burn.trailing6MonthAvgBurn,
      cashOnHand: burn.cashOnHand,
      asc606DepositLiability: burn.customerDepositLiability,
      ebitda: lastActual?.ebitda ?? years[0]?.totals.ebitda ?? 0,
    },
    accountLines,
    dataQuality: input.dataQuality ?? [],
    assumptions,
  };
}

/** Build a synthetic QBO-normalized P&L fixture for unit tests. */
export function buildSyntheticPlReport(
  years: number[],
  seed: {
    monthlyRevenue: number;
    monthlyCogs: number;
    monthlyOpex: number;
    growthPerYear?: number;
  },
): QboNormalizedReport {
  const columns: QboNormalizedReport["columns"] = [{ title: "Account" }];
  for (const year of years) {
    for (let m = 1; m <= 12; m++) {
      columns.push({
        title: `${MONTH_LABELS[m - 1]} ${year}`,
        year,
        month: monthIndex(m),
      });
    }
  }

  const growth = seed.growthPerYear ?? 0;
  const mkValues = (base: number, sign = 1) => {
    const values = [0]; // account col
    years.forEach((year, yi) => {
      const factor = 1 + growth * yi;
      for (let m = 1; m <= 12; m++) {
        // mild seasonality
        const season = 1 + 0.05 * Math.sin(((m - 1) / 12) * Math.PI * 2);
        values.push(sign * base * factor * season);
      }
    });
    return values;
  };

  return {
    reportName: "ProfitAndLoss",
    startDate: `${years[0]}-01-01`,
    endDate: `${years[years.length - 1]}-12-31`,
    columns,
    rows: [
      {
        group: "Income",
        accountName: "E-Commerce Sales",
        values: mkValues(seed.monthlyRevenue * 0.55),
      },
      {
        group: "Income",
        accountName: "Showroom MTO Sales",
        values: mkValues(seed.monthlyRevenue * 0.35),
      },
      {
        group: "Income",
        accountName: "Freight & Add-ons",
        values: mkValues(seed.monthlyRevenue * 0.12),
      },
      {
        group: "Income",
        accountName: "Sales Discounts",
        values: mkValues(seed.monthlyRevenue * 0.02, -1),
      },
      {
        group: "Cost of Goods Sold",
        accountName: "Aluminum Materials",
        values: mkValues(seed.monthlyCogs * 0.6),
      },
      {
        group: "Cost of Goods Sold",
        accountName: "Sunbrella Ultraleather Dekton",
        values: mkValues(seed.monthlyCogs * 0.25),
      },
      {
        group: "Cost of Goods Sold",
        accountName: "Direct Shop Labor",
        values: mkValues(seed.monthlyCogs * 0.15),
      },
      {
        group: "Expenses",
        accountName: "Payroll & Benefits",
        values: mkValues(seed.monthlyOpex * 0.45),
      },
      {
        group: "Expenses",
        accountName: "Showroom & Factory Rent",
        values: mkValues(seed.monthlyOpex * 0.2),
      },
      {
        group: "Expenses",
        accountName: "Marketing Ads",
        values: mkValues(seed.monthlyOpex * 0.15),
      },
      {
        group: "Expenses",
        accountName: "Software Integrations",
        values: mkValues(seed.monthlyOpex * 0.1),
      },
      {
        group: "Expenses",
        accountName: "G&A Office",
        values: mkValues(seed.monthlyOpex * 0.1),
      },
    ],
    fetchedAt: new Date().toISOString(),
  };
}

export function buildSyntheticBalanceSheet(
  years: number[],
  opts: {
    startingCash: number;
    monthlyCashDelta: number;
    startingDepositLiability: number;
    monthlyDepositDelta: number;
  },
): QboNormalizedReport {
  const columns: QboNormalizedReport["columns"] = [{ title: "Account" }];
  for (const year of years) {
    for (let m = 1; m <= 12; m++) {
      columns.push({
        title: `${MONTH_LABELS[m - 1]} ${year}`,
        year,
        month: monthIndex(m),
      });
    }
  }

  let cash = opts.startingCash;
  let deposit = opts.startingDepositLiability;
  const cashValues = [0];
  const depositValues = [0];
  const undepositedValues = [0];
  for (let i = 0; i < years.length * 12; i++) {
    cash += opts.monthlyCashDelta;
    deposit += opts.monthlyDepositDelta;
    cashValues.push(cash);
    depositValues.push(deposit);
    // Simulate a sticky Undeposited Funds backlog (~$684.9k) for diligence notes
    undepositedValues.push(684_900);
  }

  return {
    reportName: "BalanceSheet",
    startDate: `${years[0]}-01-01`,
    endDate: `${years[years.length - 1]}-12-31`,
    columns,
    rows: [
      { group: "Bank Accounts", accountName: "Cash Checking", values: cashValues },
      {
        group: "Other Current Assets",
        accountName: "Undeposited Funds",
        values: undepositedValues,
      },
      {
        group: "Other Current Liabilities",
        accountName: "Unearned Revenue / Customer Deposits",
        values: depositValues,
      },
    ],
    fetchedAt: new Date().toISOString(),
  };
}

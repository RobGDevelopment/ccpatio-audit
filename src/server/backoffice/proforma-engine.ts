import {
  DEFAULT_PROFORMA_ASSUMPTIONS,
  MONTH_LABELS,
  type AccountLineItem,
  type BurnDirection,
  type BurnRateSnapshot,
  type CogsCategoryKey,
  type DataQualityNote,
  type ForensicFlag,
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
    travel_auto: 0,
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
  if (/airfare|car rental|transportation|travel|mileage|uber|lyft|parking/.test(n)) {
    return "travel_auto";
  }
  if (/payroll|salary|salaries|wage|benefit|401|health|insurance.?employee|payroll tax|fica|futa|suta/.test(n)) {
    return "payroll_benefits";
  }
  // Occupancy / facility — exclude travel "rental" already handled above
  if (
    /rent|lease|occupancy|utilities|factory|showroom.?rent|property tax|aps\b|city of phoenix|pest control/.test(
      n,
    )
  ) {
    return "occupancy";
  }
  if (
    /marketing|advertis|ads|meta|facebook|instagram|google|linkedin|promo|brand|primeview|dragonfly|exhibition|conference|truck wrap|upwork|itrade/.test(
      n,
    )
  ) {
    return "marketing_ads";
  }
  if (/software|saas|subscription|integration|quickbooks|katana|shopify|hosting|aws|cloud/.test(n)) {
    return "software_integrations";
  }
  if (/legal|accounting|office|g.?&.?a|admin|insurance|bank charge|professional|tax preparation|depreciation|merchant fee/.test(n)) {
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

export function burnDirection(signed: number): BurnDirection {
  return signed < 0 ? "BURN" : "CASH_GEN";
}

export function monthHasActivity(m: MonthlyActual): boolean {
  return (
    m.totalRevenue !== 0 ||
    m.totalCogs !== 0 ||
    m.totalOpex !== 0 ||
    m.ebitda !== 0 ||
    m.workingCapitalDelta !== 0 ||
    m.cashBalance !== 0 ||
    m.customerDepositLiability !== 0
  );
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
 * True bank cash only — never Undeposited Funds, never loans/LOC/credit cards.
 * Prefer the Bank Accounts section; name heuristics are secondary.
 */
export function isBankCashAccount(accountName: string, group = ""): boolean {
  if (isUndepositedFundsAccount(accountName) || isUndepositedFundsAccount(group)) {
    return false;
  }
  const n = accountName.toLowerCase();
  const g = group.toLowerCase();

  if (
    /loan|line of credit|credit card|payable|liability|webbank|debt|note payable|mortgage|draw/.test(
      n,
    )
  ) {
    return false;
  }
  if (/liabilit|credit card|long.?term|loan|payable|equity/.test(g)) {
    return false;
  }

  // QBO "Bank Accounts" / "Bank" asset section
  if (/\bbank accounts?\b|\bbanks?\b/.test(g) && !/liabilit/.test(g)) {
    return true;
  }

  return /^(cash|petty cash)\b|cash on hand|checking|savings|money market|operating account/.test(
    n,
  );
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
    grossMonthlyCashBurn: 0,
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
  const grossMonthlyCashBurn = totalCogs + totalOpex;
  // Operating cash (ex-WC, ex-deposits) = EBITDA
  const operatingCashBurn = ebitda;
  // Total net cash incl. WC delta; ASC 606 deposits already excluded
  const netCashBurn = ebitda - m.workingCapitalDelta;
  const freeCashFlow = netCashBurn;

  return {
    ...m,
    totalRevenue,
    totalCogs,
    totalOpex,
    grossMargin,
    grossMarginPct,
    ebitda,
    netIncome,
    grossMonthlyCashBurn,
    operatingCashBurn,
    netCashBurn,
    freeCashFlow,
  };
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
        month.revenueByChannel[channel] += raw;
        return;
      }
      if (/cogs|cost of goods|cost of sales|direct cost/.test(group)) {
        // Preserve sign so year-end reversals remain visible in category totals
        month.cogsByCategory[classifyCogs(row.accountName)] += raw;
        return;
      }
      if (/expense|operating|payroll|rent|marketing|sg.?&.?a/.test(group)) {
        month.opexByCategory[classifyOpex(row.accountName)] += raw;
        return;
      }
      if (/expense|payroll|rent|wage|software|insurance|utilities/.test(row.accountName.toLowerCase())) {
        month.opexByCategory[classifyOpex(row.accountName)] += raw;
      }
    });
  };

  for (const row of profitAndLoss.rows) {
    applyPlRow(row, row.group);
  }

  // Balance sheet: bank cash + customer deposit liability ending balances
  if (balanceSheet) {
    for (const row of balanceSheet.rows) {
      const name = row.accountName;
      balanceSheet.columns.forEach((col, idx) => {
        if (!col.year || !col.month) return;
        const month = byKey.get(`${col.year}-${col.month}`);
        if (!month) return;
        const raw = Number(row.values[idx] ?? 0);
        if (!Number.isFinite(raw)) return;
        if (isBankCashAccount(name, row.group)) {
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

export function latestCompletedMonth(
  months: MonthlyActual[],
  opts?: { asOf?: { year: number; month: MonthIndex } },
): MonthlyActual | undefined {
  const completed = months.filter((m) => !m.isProforma && monthHasActivity(m));
  if (completed.length === 0) return undefined;
  if (opts?.asOf) {
    return (
      completed.find(
        (m) => m.year === opts.asOf!.year && m.month === opts.asOf!.month,
      ) ?? completed[completed.length - 1]
    );
  }
  return completed[completed.length - 1];
}

export function computeBurnRate(
  months: MonthlyActual[],
  opts?: { asOf?: { year: number; month: MonthIndex } },
): BurnRateSnapshot {
  const empty: BurnRateSnapshot = {
    asOfLabel: "n/a",
    asOfYear: 0,
    asOfMonth: 1,
    grossMonthlyCashBurn: 0,
    operatingCashBurnAbs: 0,
    operatingCashBurnSigned: 0,
    operatingDirection: "CASH_GEN",
    totalNetCashBurnAbs: 0,
    totalNetCashBurnSigned: 0,
    burnDirection: "CASH_GEN",
    trailing3MonthAvgBurn: 0,
    trailing3MonthAvgBurnAbs: 0,
    trailing3Direction: "CASH_GEN",
    trailing6MonthAvgBurn: 0,
    trailing6MonthAvgBurnAbs: 0,
    trailing6Direction: "CASH_GEN",
    currentMonthNetBurn: 0,
    grossCashBurn: 0,
    cashOnHand: 0,
    customerDepositLiability: 0,
    monthsRunway: null,
    depositExcludedFromFreeCash: true,
  };

  const active = months.filter((m) => !m.isProforma && monthHasActivity(m));
  const cursor = latestCompletedMonth(months, opts);
  if (!cursor) return empty;

  const idx = active.findIndex(
    (m) => m.year === cursor.year && m.month === cursor.month,
  );
  const window = (n: number) =>
    active.slice(Math.max(0, idx - n + 1), idx + 1).map((m) => m.netCashBurn);

  const trailing3MonthAvgBurn = avg(window(3));
  const trailing6MonthAvgBurn = avg(window(6));

  const burnForRunway =
    trailing3MonthAvgBurn < 0
      ? Math.abs(trailing3MonthAvgBurn)
      : trailing6MonthAvgBurn < 0
        ? Math.abs(trailing6MonthAvgBurn)
        : 0;

  const cashOnHand = Math.max(0, cursor.cashBalance);
  const monthsRunway =
    burnForRunway > 0 ? Number((cashOnHand / burnForRunway).toFixed(2)) : null;

  const totalNetCashBurnSigned = cursor.netCashBurn;
  const operatingCashBurnSigned = cursor.operatingCashBurn;

  return {
    asOfLabel: cursor.label,
    asOfYear: cursor.year,
    asOfMonth: cursor.month,
    grossMonthlyCashBurn: cursor.grossMonthlyCashBurn,
    operatingCashBurnAbs: Math.abs(operatingCashBurnSigned),
    operatingCashBurnSigned,
    operatingDirection: burnDirection(operatingCashBurnSigned),
    totalNetCashBurnAbs: Math.abs(totalNetCashBurnSigned),
    totalNetCashBurnSigned,
    burnDirection: burnDirection(totalNetCashBurnSigned),
    trailing3MonthAvgBurn,
    trailing3MonthAvgBurnAbs: Math.abs(trailing3MonthAvgBurn),
    trailing3Direction: burnDirection(trailing3MonthAvgBurn),
    trailing6MonthAvgBurn,
    trailing6MonthAvgBurnAbs: Math.abs(trailing6MonthAvgBurn),
    trailing6Direction: burnDirection(trailing6MonthAvgBurn),
    currentMonthNetBurn: totalNetCashBurnSigned,
    grossCashBurn: cursor.grossMonthlyCashBurn,
    cashOnHand,
    customerDepositLiability: cursor.customerDepositLiability,
    monthsRunway,
    depositExcludedFromFreeCash: true,
  };
}

function blendMonths(a: MonthlyActual, b: MonthlyActual, year: number, month: MonthIndex): MonthlyActual {
  const revenueByChannel = emptyRevenue();
  (Object.keys(revenueByChannel) as RevenueChannelKey[]).forEach((k) => {
    revenueByChannel[k] = (a.revenueByChannel[k] + b.revenueByChannel[k]) / 2;
  });
  const cogsByCategory = emptyCogs();
  (Object.keys(cogsByCategory) as CogsCategoryKey[]).forEach((k) => {
    cogsByCategory[k] = (a.cogsByCategory[k] + b.cogsByCategory[k]) / 2;
  });
  const opexByCategory = emptyOpex();
  (Object.keys(opexByCategory) as OpexCategoryKey[]).forEach((k) => {
    opexByCategory[k] = (a.opexByCategory[k] + b.opexByCategory[k]) / 2;
  });
  return finalizeMonth({
    ...buildEmptyMonth(year, month),
    revenueByChannel,
    cogsByCategory,
    opexByCategory,
    workingCapitalDelta: (a.workingCapitalDelta + b.workingCapitalDelta) / 2,
    cashBalance: (a.cashBalance + b.cashBalance) / 2,
    customerDepositLiability:
      (a.customerDepositLiability + b.customerDepositLiability) / 2,
  });
}

function ttmMonthlyRunRate(history: MonthlyActual[], month: MonthIndex): MonthlyActual {
  const active = history.filter((m) => !m.isProforma && monthHasActivity(m));
  const last = active[active.length - 1];
  const year = last?.year ?? new Date().getUTCFullYear();
  if (active.length === 0) return buildEmptyMonth(year, month);

  const slice = active.slice(-12);
  const n = slice.length;
  const revenueByChannel = emptyRevenue();
  const cogsByCategory = emptyCogs();
  const opexByCategory = emptyOpex();
  for (const m of slice) {
    (Object.keys(revenueByChannel) as RevenueChannelKey[]).forEach((k) => {
      revenueByChannel[k] += m.revenueByChannel[k] / n;
    });
    (Object.keys(cogsByCategory) as CogsCategoryKey[]).forEach((k) => {
      cogsByCategory[k] += m.cogsByCategory[k] / n;
    });
    (Object.keys(opexByCategory) as OpexCategoryKey[]).forEach((k) => {
      opexByCategory[k] += m.opexByCategory[k] / n;
    });
  }
  return finalizeMonth({
    ...buildEmptyMonth(year, month),
    revenueByChannel,
    cogsByCategory,
    opexByCategory,
    workingCapitalDelta: avg(slice.map((m) => m.workingCapitalDelta)),
    cashBalance: last?.cashBalance ?? 0,
    customerDepositLiability: last?.customerDepositLiability ?? 0,
  });
}

/**
 * Resolve a seasonal baseline for proforma when the same month in the base year
 * is empty/incomplete (e.g. Dec 2026 YTD → Dec 2027 must not be $0 × 1.12).
 */
export function resolveProformaBaseMonth(
  month: MonthIndex,
  baseYearMonths: MonthlyActual[],
  historyMonths: MonthlyActual[],
): MonthlyActual {
  const direct = baseYearMonths.find((m) => m.month === month);
  if (direct && monthHasActivity(direct)) return direct;

  const priors = historyMonths
    .filter((m) => m.month === month && !m.isProforma && monthHasActivity(m))
    .sort((a, b) => b.year - a.year);

  if (priors.length >= 2) {
    return blendMonths(priors[0]!, priors[1]!, priors[0]!.year, month);
  }
  if (priors.length === 1) return priors[0]!;
  return ttmMonthlyRunRate(historyMonths, month);
}

export function projectProformaYear(
  baseYearMonths: MonthlyActual[],
  targetYear: number,
  assumptions: ProformaAssumptions = DEFAULT_PROFORMA_ASSUMPTIONS,
  historyMonths: MonthlyActual[] = baseYearMonths,
): MonthlyActual[] {
  const lastActive =
    latestCompletedMonth(historyMonths) ??
    baseYearMonths.filter((m) => monthHasActivity(m)).at(-1);
  let cash = lastActive?.cashBalance ?? 0;
  let deposit = lastActive?.customerDepositLiability ?? 0;

  const out: MonthlyActual[] = [];
  for (let m = 1; m <= 12; m++) {
    const month = monthIndex(m);
    const base = resolveProformaBaseMonth(month, baseYearMonths, historyMonths);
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
    cash = Math.max(0, cash + draft.netCashBurn);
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
  const last = months.filter((m) => monthHasActivity(m)).at(-1) ?? months[months.length - 1];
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
  balanceSheet?: QboNormalizedReport | null,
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
      year,
      accountId: row.accountId,
      accountName: row.accountName,
      qboSection: row.group || section,
      section,
      channelOrCategory,
      monthly,
      annual,
    });
  }

  if (balanceSheet) {
    const bsCols = balanceSheet.columns
      .map((c, idx) => ({ c, idx }))
      .filter((x) => x.c.year === year && x.c.month);
    for (const row of balanceSheet.rows) {
      if (!row.accountName || /total/i.test(row.accountName)) continue;
      const isCash = isBankCashAccount(row.accountName, row.group);
      const isDeposit =
        isCustomerDepositAccount(row.accountName) ||
        isCustomerDepositAccount(row.group);
      const isUndep = isUndepositedFundsAccount(row.accountName);
      if (!isCash && !isDeposit && !isUndep) continue;

      const monthly = Array.from({ length: 12 }, () => 0);
      for (const { c, idx } of bsCols) {
        monthly[(c.month as number) - 1] = Number(row.values[idx] ?? 0) || 0;
      }
      if (monthly.every((v) => v === 0)) continue;
      lines.push({
        year,
        accountId: row.accountId,
        accountName: row.accountName,
        qboSection: row.group || "Balance Sheet",
        section: "bs",
        channelOrCategory: isCash
          ? "cash"
          : isUndep
            ? "undeposited_funds"
            : "deposit_liability",
        monthly,
        annual: monthly.reduce((a, b) => a + b, 0),
      });
    }
  }

  return lines;
}

export function ttmRevenue(months: MonthlyActual[], asOf?: MonthlyActual): number {
  const completed = months.filter((m) => !m.isProforma && monthHasActivity(m));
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
  forensicFlags?: ForensicFlag[];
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
      monthly,
    );
    years.push(buildYearMatrix(input.proformaYear, projected, "proforma"));
  }

  const yoy: YoYVariance[] = [];
  for (let i = 1; i < years.length; i++) {
    yoy.push(computeYoY(years[i - 1]!, years[i]!));
  }

  const burn = computeBurnRate(monthly);
  const lastActual = latestCompletedMonth(monthly);
  const ttm = ttmRevenue(monthly, lastActual);
  const gm =
    lastActual && lastActual.totalRevenue !== 0
      ? lastActual.grossMarginPct
      : years.at(-2)?.totals.grossMarginPct ?? years[0]?.totals.grossMarginPct ?? 0;

  const accountLines = input.actualYears.flatMap((y) =>
    extractAccountLines(input.profitAndLoss, y, input.balanceSheet),
  );

  return {
    generatedAt: new Date().toISOString(),
    companyName: input.companyName ?? null,
    realmId: input.realmId ?? null,
    years,
    yoy,
    burn,
    kpis: {
      asOfLabel: burn.asOfLabel,
      ttmRevenue: ttm,
      grossMarginPct: gm,
      monthlyNetBurn: burn.totalNetCashBurnSigned,
      monthlyNetBurnAbs: burn.totalNetCashBurnAbs,
      monthlyNetBurnDirection: burn.burnDirection,
      trailing3MonthAvgBurn: burn.trailing3MonthAvgBurn,
      trailing3MonthAvgBurnAbs: burn.trailing3MonthAvgBurnAbs,
      trailing3Direction: burn.trailing3Direction,
      trailing6MonthAvgBurn: burn.trailing6MonthAvgBurn,
      trailing6MonthAvgBurnAbs: burn.trailing6MonthAvgBurnAbs,
      trailing6Direction: burn.trailing6Direction,
      grossMonthlyCashBurn: burn.grossMonthlyCashBurn,
      operatingCashBurnAbs: burn.operatingCashBurnAbs,
      operatingDirection: burn.operatingDirection,
      cashOnHand: burn.cashOnHand,
      asc606DepositLiability: burn.customerDepositLiability,
      ebitda: lastActual?.ebitda ?? years[0]?.totals.ebitda ?? 0,
    },
    accountLines,
    forensicFlags: input.forensicFlags ?? [],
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
  const locValues = [0];
  for (let i = 0; i < years.length * 12; i++) {
    cash += opts.monthlyCashDelta;
    deposit += opts.monthlyDepositDelta;
    cashValues.push(cash);
    depositValues.push(deposit);
    undepositedValues.push(684_900);
    // Liability that must NOT be treated as cash (name contains "bank")
    locValues.push(-120_000);
  }

  return {
    reportName: "BalanceSheet",
    startDate: `${years[0]}-01-01`,
    endDate: `${years[years.length - 1]}-12-31`,
    columns,
    rows: [
      {
        group: "Bank Accounts",
        accountName: "Operating Checking",
        values: cashValues,
      },
      {
        group: "Other Current Assets",
        accountName: "Undeposited Funds",
        values: undepositedValues,
      },
      {
        group: "Long Term Liabilities",
        accountName: "Line of Credit - WEBBANK",
        values: locValues,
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

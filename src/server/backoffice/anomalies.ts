/**
 * Deterministic forensic anomaly engine for QBO P&L / BS CoA history.
 * Surfaces highly-probable inaccuracies, reclass needs, and year-end dumps.
 */
import {
  MONTH_LABELS,
  type AccountLineItem,
  type ForensicFlag,
  type ForensicSeverity,
  type MonthIndex,
  type MonthlyActual,
  type ProformaPackage,
  type RevenueChannelKey,
  type CogsCategoryKey,
  type OpexCategoryKey,
} from "@/server/backoffice/types";
import {
  buildEmptyMonth,
  buildYearMatrix,
  computeBurnRate,
  computeYoY,
  monthHasActivity,
} from "@/server/backoffice/proforma-engine";

export type ForensicScanInput = {
  accountLines: AccountLineItem[];
  months: MonthlyActual[];
  undepositedLatest?: number | null;
};

const SPIKE_ABS = 25_000;
const SPIKE_MULT = 3;

function monthIdx(n: number): MonthIndex {
  return Math.min(12, Math.max(1, Math.round(n))) as MonthIndex;
}

function flagId(parts: Array<string | number | null | undefined>): string {
  return parts.filter((p) => p != null && p !== "").join("|");
}

function trailingAvg(values: number[], endIdx: number, window = 6): number {
  const start = Math.max(0, endIdx - window);
  const slice = values.slice(start, endIdx).filter((v) => v !== 0);
  if (slice.length === 0) return 0;
  return slice.reduce((a, b) => a + b, 0) / slice.length;
}

function pushUnique(out: ForensicFlag[], flag: ForensicFlag) {
  if (out.some((f) => f.id === flag.id)) return;
  out.push(flag);
}

function isIntercompanyWashName(name: string): boolean {
  const n = name.toLowerCase();
  return (
    /leased employees?\s*-?\s*cc real estate/.test(n) ||
    /^management fees$/.test(n)
  );
}

function isFacilityRentInCogsName(name: string): boolean {
  return /adams st|e adams|factory-property taxes/i.test(name);
}

function isClearingAccountName(name: string): boolean {
  const n = name.toLowerCase();
  return (
    /allocate to cogs|unapplied cash|unearned revenue adjustment|undeposited funds|^reimbursements$/.test(
      n,
    )
  );
}

/**
 * Scan 35+ months of CoA lines + monthly aggregates for forensic flags.
 */
export function detectForensicAnomalies(input: ForensicScanInput): ForensicFlag[] {
  const flags: ForensicFlag[] = [];
  const { accountLines, months } = input;

  // --- Year-end / single-month reversal spikes ---
  for (const line of accountLines) {
    if (line.section === "bs") continue;
    for (let mi = 0; mi < 12; mi++) {
      const amount = line.monthly[mi] ?? 0;
      if (amount === 0) continue;
      const avg = trailingAvg(line.monthly, mi, 6);
      const absAmt = Math.abs(amount);
      const isNegativeSwing = amount < 0 && absAmt >= SPIKE_ABS;
      const isMultiple =
        avg !== 0 && absAmt >= SPIKE_ABS && absAmt >= Math.abs(avg) * SPIKE_MULT;
      if (!isNegativeSwing && !isMultiple) continue;
      // Prefer negative COGS/Revenue swings and huge single-month dumps
      if (line.section !== "cogs" && line.section !== "revenue" && line.section !== "opex") {
        continue;
      }
      if (!isNegativeSwing && !(mi === 11 && absAmt >= SPIKE_ABS * 2)) continue;

      const severity: ForensicSeverity =
        absAmt >= 100_000
          ? "HIGH_PROBABILITY_ERROR"
          : mi === 11
            ? "TIMING_YEAR_END_DUMP"
            : "HIGH_PROBABILITY_ERROR";

      pushUnique(flags, {
        id: flagId(["SPIKE", line.year, mi + 1, line.accountName, line.section]),
        severity,
        code: "YEAR_END_OR_SPIKE_REVERSAL",
        title: "Year-end / single-month reversal spike",
        message: `${line.accountName} ${MONTH_LABELS[mi]} ${line.year}: ${amount.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 })} vs trailing-6 avg ${avg.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 })}.`,
        year: line.year,
        month: monthIdx(mi + 1),
        accountName: line.accountName,
        accountId: line.accountId,
        amount,
        section: line.section,
        channelOrCategory: line.channelOrCategory,
        normalizable: true,
      });
    }
  }

  // --- Intercompany / related-party wash ---
  for (const line of accountLines) {
    if (!isIntercompanyWashName(line.accountName)) continue;
    const nonZero = line.monthly
      .map((v, i) => ({ v, i }))
      .filter((x) => x.v !== 0);
    for (const { v, i } of nonZero) {
      pushUnique(flags, {
        id: flagId(["IC", line.year, i + 1, line.accountName, line.section]),
        severity: "HIGH_PROBABILITY_ERROR",
        code: "INTERCOMPANY_WASH",
        title: "Intercompany / related-party wash",
        message: `${line.accountName} (${line.section}) ${MONTH_LABELS[i]} ${line.year}: ${v.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 })} — probable related-party wash / misclassification.`,
        year: line.year,
        month: monthIdx(i + 1),
        accountName: line.accountName,
        accountId: line.accountId,
        amount: v,
        section: line.section,
        channelOrCategory: line.channelOrCategory,
        normalizable: true,
      });
    }
    if (nonZero.length === 0 && line.annual !== 0) {
      pushUnique(flags, {
        id: flagId(["IC", line.year, "annual", line.accountName, line.section]),
        severity: "HIGH_PROBABILITY_ERROR",
        code: "INTERCOMPANY_WASH",
        title: "Intercompany / related-party wash",
        message: `${line.accountName} annual ${line.year}: ${line.annual.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 })}.`,
        year: line.year,
        month: null,
        accountName: line.accountName,
        accountId: line.accountId,
        amount: line.annual,
        section: line.section,
        channelOrCategory: line.channelOrCategory,
        normalizable: true,
      });
    }
  }

  // --- Facility rent buried in COGS ---
  for (const line of accountLines) {
    if (line.section !== "cogs" || !isFacilityRentInCogsName(line.accountName)) continue;
    pushUnique(flags, {
      id: flagId(["FACILITY_COGS", line.year, line.accountName]),
      severity: "ACCOUNTING_RECLASS_NEEDED",
      code: "FACILITY_RENT_IN_COGS",
      title: "Facility rent / occupancy buried in COGS",
      message: `${line.accountName} sits in COGS (${line.annual.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 })} in ${line.year}) — should be Occupancy / Facility Overhead.`,
      year: line.year,
      month: null,
      accountName: line.accountName,
      accountId: line.accountId,
      amount: line.annual,
      section: line.section,
      channelOrCategory: line.channelOrCategory,
      normalizable: true,
    });
  }

  // --- Unallocated / lump-sum clearing ---
  for (const line of accountLines) {
    if (!isClearingAccountName(line.accountName) && line.channelOrCategory !== "undeposited_funds") {
      continue;
    }
    for (let mi = 0; mi < 12; mi++) {
      const amount = line.monthly[mi] ?? 0;
      if (Math.abs(amount) < 10_000 && line.channelOrCategory !== "undeposited_funds") continue;
      if (amount === 0 && line.channelOrCategory !== "undeposited_funds") continue;
      const bal =
        line.channelOrCategory === "undeposited_funds"
          ? amount || line.monthly.filter((v) => v !== 0).at(-1) || line.annual
          : amount;
      if (bal === 0) continue;
      pushUnique(flags, {
        id: flagId(["CLEARING", line.year, mi + 1, line.accountName]),
        severity:
          Math.abs(bal) >= 100_000
            ? "HIGH_PROBABILITY_ERROR"
            : "TIMING_YEAR_END_DUMP",
        code: "CLEARING_OR_UNALLOCATED",
        title: "Unallocated / lump-sum clearing account",
        message: `${line.accountName}: ${bal.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 })} (${MONTH_LABELS[mi]} ${line.year}).`,
        year: line.year,
        month: monthIdx(mi + 1),
        accountName: line.accountName,
        accountId: line.accountId,
        amount: bal,
        section: line.section,
        channelOrCategory: line.channelOrCategory,
        normalizable: true,
      });
    }
  }

  // Undeposited Funds sticky balance
  if (input.undepositedLatest != null && Math.abs(input.undepositedLatest) >= 50_000) {
    const latestMonth = months.filter((m) => monthHasActivity(m)).at(-1);
    pushUnique(flags, {
      id: "CLEARING|UNDEPOSITED|LATEST",
      severity: "HIGH_PROBABILITY_ERROR",
      code: "CLEARING_OR_UNALLOCATED",
      title: "Undeposited Funds backlog",
      message: `Undeposited Funds ≈ ${Math.abs(input.undepositedLatest).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 })} — not free cash.`,
      year: latestMonth?.year ?? new Date().getUTCFullYear(),
      month: latestMonth?.month ?? null,
      accountName: "Undeposited Funds",
      amount: input.undepositedLatest,
      section: "bs",
      channelOrCategory: "undeposited_funds",
      normalizable: false,
    });
  }

  // --- Missing cash while OpEx high ---
  for (const m of months) {
    if (m.isProforma || !monthHasActivity(m)) continue;
    if (m.cashBalance === 0 && m.totalOpex >= 150_000) {
      pushUnique(flags, {
        id: flagId(["ZERO_CASH", m.year, m.month]),
        severity: "HIGH_PROBABILITY_ERROR",
        code: "MISSING_CASH_BALANCE",
        title: "Missing / zero Cash on Hand",
        message: `${m.label}: Cash on Hand is $0 while OpEx is ${m.totalOpex.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 })} — Balance Sheet cash extract likely incomplete or over-netted.`,
        year: m.year,
        month: m.month,
        accountName: "Cash on Hand",
        amount: 0,
        section: "bs",
        channelOrCategory: "cash",
        normalizable: false,
      });
    }
  }

  // --- Showroom MTO = 0 while Furniture Sales present ---
  const years = [...new Set(accountLines.map((l) => l.year))];
  for (const year of years) {
    const furniture = accountLines.filter(
      (l) =>
        l.year === year &&
        l.section === "revenue" &&
        /furniture sales/i.test(l.accountName),
    );
    const showroom = accountLines.filter(
      (l) =>
        l.year === year &&
        l.section === "revenue" &&
        l.channelOrCategory === "showroom_mto",
    );
    const furnitureAnnual = furniture.reduce((a, l) => a + l.annual, 0);
    const showroomAnnual = showroom.reduce((a, l) => a + l.annual, 0);
    if (furnitureAnnual > 50_000 && Math.abs(showroomAnnual) < 1) {
      pushUnique(flags, {
        id: flagId(["SHOWROOM_MTO_ZERO", year]),
        severity: "ACCOUNTING_RECLASS_NEEDED",
        code: "MISSING_SHOWROOM_MTO_CHANNEL",
        title: "Missing Showroom MTO channel",
        message: `${year}: Showroom MTO = $0 while Furniture Sales ≈ ${furnitureAnnual.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 })} — showroom likely commingled in e-commerce.`,
        year,
        month: null,
        accountName: "Showroom MTO",
        amount: 0,
        section: "revenue",
        channelOrCategory: "showroom_mto",
        normalizable: false,
      });
    }
  }

  // --- Duplicate / split account names ---
  const byName = new Map<string, AccountLineItem[]>();
  for (const line of accountLines) {
    const key = line.accountName.toLowerCase().trim();
    const arr = byName.get(key) ?? [];
    arr.push(line);
    byName.set(key, arr);
  }
  for (const [, lines] of byName) {
    const ids = [
      ...new Set(lines.map((l) => l.accountId).filter(Boolean) as string[]),
    ];
    const sections = [...new Set(lines.map((l) => l.section))];
    if (ids.length >= 2 || (sections.length >= 2 && /wage|salary|officer/i.test(lines[0]!.accountName))) {
      const sample = lines[0]!;
      pushUnique(flags, {
        id: flagId(["DUP", sample.accountName, ids.join(",")]),
        severity: "ACCOUNTING_RECLASS_NEEDED",
        code: "DUPLICATE_SPLIT_ACCOUNT",
        title: "Duplicate / split account names",
        message: `${sample.accountName} appears across account IDs [${ids.join(", ") || "n/a"}] / sections [${sections.join(", ")}] — confirm CoA hygiene.`,
        year: sample.year,
        month: null,
        accountName: sample.accountName,
        accountId: sample.accountId,
        amount: lines.reduce((a, l) => a + l.annual, 0),
        section: sample.section,
        channelOrCategory: sample.channelOrCategory,
        normalizable: false,
      });
    }
  }

  return flags.sort((a, b) => {
    const sev = severityRank(a.severity) - severityRank(b.severity);
    if (sev !== 0) return sev;
    return Math.abs(b.amount) - Math.abs(a.amount);
  });
}

function severityRank(s: ForensicSeverity): number {
  if (s === "HIGH_PROBABILITY_ERROR") return 0;
  if (s === "ACCOUNTING_RECLASS_NEEDED") return 1;
  return 2;
}

export function severityLabel(s: ForensicSeverity): string {
  if (s === "HIGH_PROBABILITY_ERROR") return "HIGH PROBABILITY ERROR";
  if (s === "ACCOUNTING_RECLASS_NEEDED") return "ACCOUNTING RECLASS NEEDED";
  return "TIMING / YEAR-END DUMP";
}

/**
 * Build a normalized package view: strip year-end dumps & intercompany wash
 * from P&L account lines and rebuild monthly matrices / burn KPIs.
 */
export function buildNormalizedProformaPackage(raw: ProformaPackage): ProformaPackage {
  const stripKeys = new Set(
    raw.forensicFlags
      .filter((f) => f.normalizable)
      .map((f) =>
        flagId([
          f.code === "INTERCOMPANY_WASH" ? "IC" : f.code,
          f.accountName.toLowerCase(),
        ]),
      ),
  );

  const shouldStripLine = (line: AccountLineItem): boolean => {
    const n = line.accountName.toLowerCase();
    if (isIntercompanyWashName(line.accountName)) return true;
    if (line.section === "cogs" && isFacilityRentInCogsName(line.accountName)) {
      return true;
    }
    if (isClearingAccountName(line.accountName)) return true;
    for (const f of raw.forensicFlags) {
      if (!f.normalizable) continue;
      if (
        f.accountName.toLowerCase() === n &&
        f.year === line.year &&
        (f.code === "YEAR_END_OR_SPIKE_REVERSAL" ||
          f.code === "INTERCOMPANY_WASH" ||
          f.code === "FACILITY_RENT_IN_COGS" ||
          f.code === "CLEARING_OR_UNALLOCATED")
      ) {
        return true;
      }
    }
    return stripKeys.has(flagId(["IC", n]));
  };

  // Zero stripped P&L amounts; move facility rent from COGS → occupancy via opex rebuild
  const normalizedLines: AccountLineItem[] = raw.accountLines.map((line) => {
    if (line.section === "bs") return line;
    if (line.section === "cogs" && isFacilityRentInCogsName(line.accountName)) {
      // Drop from COGS in normalized view (reclass out)
      return {
        ...line,
        monthly: line.monthly.map(() => 0),
        annual: 0,
        channelOrCategory: "occupancy_reclassed_out",
      };
    }
    if (shouldStripLine(line)) {
      return {
        ...line,
        monthly: line.monthly.map(() => 0),
        annual: 0,
      };
    }
    // Spike months only: zero flagged months on spike accounts
    const spikeFlags = raw.forensicFlags.filter(
      (f) =>
        f.normalizable &&
        f.code === "YEAR_END_OR_SPIKE_REVERSAL" &&
        f.accountName === line.accountName &&
        f.year === line.year &&
        f.month != null,
    );
    if (spikeFlags.length === 0) return line;
    const monthly = [...line.monthly];
    for (const f of spikeFlags) {
      if (f.month) monthly[f.month - 1] = 0;
    }
    return {
      ...line,
      monthly,
      annual: monthly.reduce((a, b) => a + b, 0),
    };
  });

  // Re-aggregate months from normalized lines + preserve BS cash/deposits from raw months
  const monthMap = new Map<string, MonthlyActual>();
  for (const y of raw.years) {
    for (const m of y.months) {
      if (y.kind === "proforma") {
        monthMap.set(`${m.year}-${m.month}`, { ...m });
        continue;
      }
      const draft = buildEmptyMonth(m.year, m.month, {
        cashBalance: m.cashBalance,
        depositLiability: m.customerDepositLiability,
      });
      draft.workingCapitalDelta = m.workingCapitalDelta;
      draft.customerDepositInflow = m.customerDepositInflow;
      draft.netIncome = m.netIncome;
      monthMap.set(`${m.year}-${m.month}`, draft);
    }
  }

  for (const line of normalizedLines) {
    if (line.section === "bs") continue;
    for (let mi = 0; mi < 12; mi++) {
      const amount = line.monthly[mi] ?? 0;
      if (amount === 0) continue;
      const key = `${line.year}-${mi + 1}`;
      const month = monthMap.get(key);
      if (!month || month.isProforma) continue;
      if (line.section === "revenue") {
        const ch = line.channelOrCategory as RevenueChannelKey;
        if (ch in month.revenueByChannel) month.revenueByChannel[ch] += amount;
        else month.revenueByChannel.other += amount;
      } else if (line.section === "cogs") {
        const cat = line.channelOrCategory as CogsCategoryKey;
        if (cat in month.cogsByCategory) month.cogsByCategory[cat] += amount;
        else month.cogsByCategory.other += amount;
      } else if (line.section === "opex") {
        const cat = line.channelOrCategory as OpexCategoryKey;
        if (cat in month.opexByCategory) month.opexByCategory[cat] += amount;
        else month.opexByCategory.other += amount;
      }
    }
  }

  // Reclass facility rent into occupancy (from raw lines)
  for (const line of raw.accountLines) {
    if (line.section !== "cogs" || !isFacilityRentInCogsName(line.accountName)) continue;
    for (let mi = 0; mi < 12; mi++) {
      const amount = line.monthly[mi] ?? 0;
      if (amount === 0) continue;
      const month = monthMap.get(`${line.year}-${mi + 1}`);
      if (!month || month.isProforma) continue;
      month.opexByCategory.occupancy += Math.abs(amount);
    }
  }

  const finalize = (m: MonthlyActual): MonthlyActual => {
    const totalRevenue = Object.values(m.revenueByChannel).reduce((a, b) => a + b, 0);
    const totalCogs = Object.values(m.cogsByCategory).reduce((a, b) => a + b, 0);
    const totalOpex = Object.values(m.opexByCategory).reduce((a, b) => a + b, 0);
    const grossMargin = totalRevenue - totalCogs;
    const grossMarginPct = totalRevenue === 0 ? 0 : grossMargin / totalRevenue;
    const ebitda = grossMargin - totalOpex;
    const grossMonthlyCashBurn = totalCogs + totalOpex;
    const operatingCashBurn = ebitda;
    const netCashBurn = ebitda - m.workingCapitalDelta;
    return {
      ...m,
      totalRevenue,
      totalCogs,
      totalOpex,
      grossMargin,
      grossMarginPct,
      ebitda,
      netIncome: m.netIncome !== 0 ? m.netIncome : ebitda,
      grossMonthlyCashBurn,
      operatingCashBurn,
      netCashBurn,
      freeCashFlow: netCashBurn,
    };
  };

  for (const [k, m] of monthMap) {
    if (!m.isProforma) monthMap.set(k, finalize(m));
  }

  const years = raw.years.map((y) => {
    if (y.kind === "proforma") return y;
    const months = y.months.map(
      (m) => monthMap.get(`${m.year}-${m.month}`) ?? m,
    );
    return buildYearMatrix(y.year, months, y.kind);
  });

  const allMonths = years.flatMap((y) => y.months);
  const burn = computeBurnRate(allMonths.filter((m) => !m.isProforma));
  const lastActual = allMonths.filter((m) => !m.isProforma && monthHasActivity(m)).at(-1);
  const yoy = [];
  for (let i = 1; i < years.length; i++) {
    yoy.push(computeYoY(years[i - 1]!, years[i]!));
  }

  return {
    ...raw,
    years,
    yoy,
    burn,
    kpis: {
      asOfLabel: burn.asOfLabel,
      ttmRevenue: raw.kpis.ttmRevenue,
      grossMarginPct:
        lastActual && lastActual.totalRevenue !== 0
          ? lastActual.grossMarginPct
          : raw.kpis.grossMarginPct,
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
      ebitda: lastActual?.ebitda ?? raw.kpis.ebitda,
    },
    accountLines: normalizedLines,
    dataQuality: [
      {
        severity: "info" as const,
        code: "NORMALIZED_VIEW",
        message:
          "Normalized View — year-end dumps, intercompany wash, clearing spikes stripped; facility rent in COGS reclassed to Occupancy.",
      },
      ...raw.dataQuality,
    ],
  };
}

export function flagsForCell(
  flags: ForensicFlag[],
  opts: {
    year: number;
    month?: MonthIndex | null;
    section?: string;
    channelOrCategory?: string;
    accountName?: string;
  },
): ForensicFlag[] {
  return flags.filter((f) => {
    if (f.year !== opts.year) return false;
    if (opts.month != null && f.month != null && f.month !== opts.month) return false;
    if (opts.accountName && f.accountName !== opts.accountName) return false;
    if (opts.section && f.section !== opts.section && opts.section !== "summary") {
      // summary lines: include any flag in that month
      if (opts.section !== "summary") return false;
    }
    if (
      opts.channelOrCategory &&
      f.channelOrCategory !== opts.channelOrCategory &&
      opts.section !== "summary"
    ) {
      return false;
    }
    return true;
  });
}

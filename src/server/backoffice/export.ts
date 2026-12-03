import { MONTH_LABELS, type ProformaPackage, type YearMatrix } from "@/server/backoffice/types";

function csvEscape(value: string | number | null | undefined): string {
  const s = value == null ? "" : String(value);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function yearRow(
  label: string,
  year: YearMatrix,
  picker: (m: YearMatrix["months"][number]) => number,
  annualMode: "sum" | "ending" = "sum",
): string {
  const monthVals = year.months.map((m) => Number(picker(m).toFixed(2)));
  const annual =
    annualMode === "ending"
      ? monthVals[monthVals.length - 1] ?? 0
      : monthVals.reduce((a, b) => a + b, 0);
  return [
    csvEscape(label),
    csvEscape(year.year),
    csvEscape(year.kind),
    ...monthVals.map(csvEscape),
    csvEscape(Number(annual.toFixed(2))),
  ].join(",");
}

/** Print-ready CSV for institutional buyer packaging. */
export function proformaToCsv(pkg: ProformaPackage): string {
  const header = ["Line", "Year", "Kind", ...MONTH_LABELS, "Annual"].join(",");
  const blocks: string[] = [header];

  for (const year of pkg.years) {
    blocks.push(yearRow("Total Revenue", year, (m) => m.totalRevenue));
    blocks.push(yearRow("Total COGS", year, (m) => m.totalCogs));
    blocks.push(yearRow("Gross Margin", year, (m) => m.grossMargin));
    blocks.push(yearRow("Total OpEx", year, (m) => m.totalOpex));
    blocks.push(yearRow("EBITDA", year, (m) => m.ebitda));
    blocks.push(yearRow("Net Income", year, (m) => m.netIncome));
    blocks.push(
      yearRow("Gross Monthly Cash Burn (COGS+OpEx)", year, (m) => m.grossMonthlyCashBurn),
    );
    blocks.push(
      yearRow("Operating Cash Burn (ex-WC, ex-deposits)", year, (m) => m.operatingCashBurn),
    );
    blocks.push(
      yearRow("Working Capital Delta", year, (m) => m.workingCapitalDelta),
    );
    blocks.push(
      yearRow(
        "Customer Deposit Inflow (ASC 606)",
        year,
        (m) => m.customerDepositInflow,
      ),
    );
    blocks.push(
      yearRow("Total Net Cash Burn (incl WC, ex-deposits)", year, (m) => m.netCashBurn),
    );
    blocks.push(yearRow("Cash Balance", year, (m) => m.cashBalance, "ending"));
    blocks.push(
      yearRow(
        "ASC 606 Deposit Liability",
        year,
        (m) => m.customerDepositLiability,
        "ending",
      ),
    );
    blocks.push("");
  }

  blocks.push("YoY Variance %");
  blocks.push(["Metric", "From", "To", "Pct"].join(","));
  for (const v of pkg.yoy) {
    blocks.push(
      ["Revenue", v.yearA, v.yearB, v.revenuePct?.toFixed(2) ?? ""]
        .map(csvEscape)
        .join(","),
    );
    blocks.push(
      ["EBITDA", v.yearA, v.yearB, v.ebitdaPct?.toFixed(2) ?? ""]
        .map(csvEscape)
        .join(","),
    );
    blocks.push(
      ["Net Burn", v.yearA, v.yearB, v.netBurnPct?.toFixed(2) ?? ""]
        .map(csvEscape)
        .join(","),
    );
  }

  blocks.push("");
  blocks.push("Burn Rate Snapshot");
  blocks.push(
    [
      "As Of",
      pkg.burn.asOfLabel,
      "Gross Monthly Cash Burn",
      pkg.burn.grossMonthlyCashBurn,
      "Operating Burn Abs",
      pkg.burn.operatingCashBurnAbs,
      pkg.burn.operatingDirection,
      "Total Net Burn Abs",
      pkg.burn.totalNetCashBurnAbs,
      pkg.burn.burnDirection,
      "T3M Avg Abs",
      pkg.burn.trailing3MonthAvgBurnAbs,
      pkg.burn.trailing3Direction,
      "T6M Avg Abs",
      pkg.burn.trailing6MonthAvgBurnAbs,
      pkg.burn.trailing6Direction,
      "Cash On Hand",
      pkg.burn.cashOnHand,
      "Deposit Liability (excluded)",
      pkg.burn.customerDepositLiability,
      "Months Runway",
      pkg.burn.monthsRunway ?? "n/a (cash generative)",
    ]
      .map(csvEscape)
      .join(","),
  );

  if (pkg.forensicFlags?.length) {
    blocks.push("");
    blocks.push("Forensic Flags");
    blocks.push(
      ["Severity", "Code", "Year", "Month", "Account", "Amount", "Message"].join(","),
    );
    for (const f of pkg.forensicFlags) {
      blocks.push(
        [
          f.severity,
          f.code,
          f.year,
          f.month ?? "",
          f.accountName,
          f.amount,
          f.message,
        ]
          .map(csvEscape)
          .join(","),
      );
    }
  }

  return blocks.join("\n");
}

/** CoA drill-down CSV for a single month/line slice. */
export function drillDownToCsv(
  rows: Array<{
    accountId?: string;
    accountName: string;
    qboSection: string;
    mappedCategory: string;
    monthAmount: number;
    pctOfLine: number;
    momDelta: number | null;
    momPct: number | null;
    yoyDelta: number | null;
    yoyPct: number | null;
    annual: number;
    flags: string;
  }>,
): string {
  const header = [
    "Account ID",
    "Account Name",
    "QBO Section",
    "Mapped Category",
    "Month Amount",
    "% of Line",
    "MoM $",
    "MoM %",
    "YoY $",
    "YoY %",
    "Annual Total",
    "Forensic Flags",
  ].join(",");
  const lines = rows.map((r) =>
    [
      r.accountId ?? "",
      r.accountName,
      r.qboSection,
      r.mappedCategory,
      Number(r.monthAmount.toFixed(2)),
      Number((r.pctOfLine * 100).toFixed(2)),
      r.momDelta == null ? "" : Number(r.momDelta.toFixed(2)),
      r.momPct == null ? "" : Number(r.momPct.toFixed(2)),
      r.yoyDelta == null ? "" : Number(r.yoyDelta.toFixed(2)),
      r.yoyPct == null ? "" : Number(r.yoyPct.toFixed(2)),
      Number(r.annual.toFixed(2)),
      r.flags,
    ]
      .map(csvEscape)
      .join(","),
  );
  return [header, ...lines].join("\n");
}

export function proformaToJson(pkg: ProformaPackage): string {
  return `${JSON.stringify(pkg, null, 2)}\n`;
}

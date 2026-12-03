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
      yearRow("Operating Cash (ex-deposits)", year, (m) => m.operatingCashBurn),
    );
    blocks.push(
      yearRow(
        "Customer Deposit Inflow (ASC 606)",
        year,
        (m) => m.customerDepositInflow,
      ),
    );
    blocks.push(
      yearRow("Net Cash Burn (ex-deposits)", year, (m) => m.netCashBurn),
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
      "Current Month Net Burn",
      pkg.burn.currentMonthNetBurn,
      "T3M Avg",
      pkg.burn.trailing3MonthAvgBurn,
      "T6M Avg",
      pkg.burn.trailing6MonthAvgBurn,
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

  return blocks.join("\n");
}

export function proformaToJson(pkg: ProformaPackage): string {
  return `${JSON.stringify(pkg, null, 2)}\n`;
}

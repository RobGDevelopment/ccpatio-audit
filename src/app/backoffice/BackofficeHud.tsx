"use client";

import { useMemo, useState } from "react";
import type { ProformaPackage, YearMatrix } from "@/server/backoffice/types";
import { MONTH_LABELS } from "@/server/backoffice/types";

function money(n: number): string {
  const abs = Math.abs(n);
  const formatted = abs.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  });
  return n < 0 ? `(${formatted})` : formatted;
}

function pct(n: number): string {
  return `${(n * 100).toFixed(1)}%`;
}

function Kpi({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="rounded-xl border border-zinc-800/80 bg-zinc-950/50 px-4 py-3">
      <p className="text-[10px] font-medium uppercase tracking-[0.16em] text-zinc-500">
        {label}
      </p>
      <p className="mt-1 text-xl font-semibold tabular-nums text-zinc-50">
        {value}
      </p>
      {hint ? <p className="mt-1 text-[11px] text-zinc-500">{hint}</p> : null}
    </div>
  );
}

function MiniBars({
  series,
  colors,
}: {
  series: Array<{ name: string; values: number[] }>;
  colors: string[];
}) {
  const max = Math.max(
    1,
    ...series.flatMap((s) => s.values.map((v) => Math.abs(v))),
  );
  const h = 120;
  const barW = 8;
  const gap = 4;
  const groupW = series.length * barW + gap;
  const width = 12 * groupW + 20;

  return (
    <svg viewBox={`0 0 ${width} ${h + 24}`} className="h-40 w-full">
      {MONTH_LABELS.map((label, mi) => {
        const x0 = 10 + mi * groupW;
        return (
          <g key={label}>
            {series.map((s, si) => {
              const v = s.values[mi] ?? 0;
              const bh = (Math.abs(v) / max) * h;
              const y = v >= 0 ? h - bh : h;
              return (
                <rect
                  key={s.name}
                  x={x0 + si * barW}
                  y={y}
                  width={barW - 1}
                  height={bh}
                  fill={colors[si % colors.length]}
                  opacity={0.85}
                />
              );
            })}
            <text
              x={x0 + groupW / 2 - gap}
              y={h + 14}
              textAnchor="middle"
              className="fill-zinc-500"
              fontSize={8}
            >
              {label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function BurnTrend({ values }: { values: number[] }) {
  const max = Math.max(1, ...values.map((v) => Math.abs(v)));
  const w = 360;
  const h = 100;
  const pts = values
    .map((v, i) => {
      const x = (i / Math.max(1, values.length - 1)) * (w - 20) + 10;
      const y = h / 2 - (v / max) * (h / 2 - 8);
      return `${x},${y}`;
    })
    .join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-28 w-full">
      <line
        x1={0}
        x2={w}
        y1={h / 2}
        y2={h / 2}
        stroke="#3f3f46"
        strokeDasharray="4 4"
      />
      <polyline
        fill="none"
        stroke="#34d399"
        strokeWidth={2}
        points={pts}
      />
    </svg>
  );
}

export function BackofficeHud({
  pkg,
  source,
}: {
  pkg: ProformaPackage;
  source: "qbo" | "synthetic_fallback";
}) {
  const yearOptions = pkg.years.map((y) => y.year);
  const [year, setYear] = useState(yearOptions[yearOptions.length - 2] ?? yearOptions[0]!);
  const [expanded, setExpanded] = useState(false);

  const matrix: YearMatrix | undefined = pkg.years.find((y) => y.year === year);
  const channelMix = useMemo(() => {
    if (!matrix) return [];
    const keys = [
      "ecommerce",
      "showroom_mto",
      "freight_addons",
      "discounts_refunds",
      "other",
    ] as const;
    return keys.map((k) => ({
      key: k,
      value: matrix.months.reduce((a, m) => a + m.revenueByChannel[k], 0),
    }));
  }, [matrix]);

  const trendYear = pkg.years.find((y) => y.kind !== "proforma") ?? pkg.years[0];

  return (
    <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6" data-testid="backoffice-hud">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-[10px] font-medium uppercase tracking-[0.22em] text-zinc-500">
            CC Patio · Institutional Economic HUD
          </p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight text-zinc-50">
            Backoffice
          </h1>
          <p className="mt-1 text-sm text-zinc-400">
            {pkg.companyName ?? "CC Patio"} · read-only QBO telemetry · generated{" "}
            {new Date(pkg.generatedAt).toLocaleString()}
          </p>
        </div>
        <div className="flex gap-2">
          <a
            href="/api/backoffice/export?format=csv"
            className="rounded-lg border border-zinc-700 px-3 py-2 text-xs text-zinc-300 hover:border-zinc-500"
            data-testid="backoffice-export-csv"
          >
            Export CSV
          </a>
          <a
            href="/api/backoffice/export?format=json"
            className="rounded-lg border border-zinc-700 px-3 py-2 text-xs text-zinc-300 hover:border-zinc-500"
            data-testid="backoffice-export-json"
          >
            Export JSON
          </a>
          <button
            type="button"
            onClick={() => window.print()}
            className="rounded-lg bg-zinc-100 px-3 py-2 text-xs font-medium text-zinc-900"
          >
            Print executive view
          </button>
        </div>
      </header>

      <section
        className="mb-6 rounded-xl border border-amber-500/30 bg-amber-500/5 px-4 py-3"
        data-testid="backoffice-data-quality"
      >
        <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-amber-200/90">
          Data quality / normalization
        </p>
        <p className="mt-1 text-xs text-zinc-400">
          Source: <span className="text-zinc-200">{source}</span>
          {source === "synthetic_fallback"
            ? " — not for buyer distribution until live QBO reconnect."
            : " — live QBO read-only."}
        </p>
        <ul className="mt-2 space-y-1">
          {pkg.dataQuality.map((n) => (
            <li key={n.code} className="text-xs text-zinc-300">
              <span
                className={
                  n.severity === "critical"
                    ? "text-rose-400"
                    : n.severity === "warn"
                      ? "text-amber-300"
                      : "text-emerald-400"
                }
              >
                [{n.severity}]
              </span>{" "}
              {n.message}
            </li>
          ))}
        </ul>
      </section>

      <section className="mb-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <Kpi label="TTM Revenue" value={money(pkg.kpis.ttmRevenue)} />
        <Kpi label="Gross Margin %" value={pct(pkg.kpis.grossMarginPct)} />
        <Kpi
          label="Monthly Net Burn"
          value={money(pkg.kpis.monthlyNetBurn)}
          hint={`3M ${money(pkg.kpis.trailing3MonthAvgBurn)} · 6M ${money(pkg.kpis.trailing6MonthAvgBurn)}`}
        />
        <Kpi label="Cash on Hand" value={money(pkg.kpis.cashOnHand)} />
        <Kpi
          label="ASC 606 Deposits"
          value={money(pkg.kpis.asc606DepositLiability)}
          hint="Excluded from free cash"
        />
        <Kpi
          label="EBITDA (latest mo)"
          value={money(pkg.kpis.ebitda)}
          hint={
            pkg.burn.monthsRunway == null
              ? "Runway: cash generative / flat"
              : `Runway ≈ ${pkg.burn.monthsRunway} mo`
          }
        />
      </section>

      <section className="mb-8 grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-zinc-800 bg-zinc-950/40 p-4">
          <h2 className="text-sm font-semibold text-zinc-200">
            Revenue vs COGS vs OpEx
          </h2>
          {trendYear && (
            <MiniBars
              series={[
                {
                  name: "Revenue",
                  values: trendYear.months.map((m) => m.totalRevenue),
                },
                {
                  name: "COGS",
                  values: trendYear.months.map((m) => m.totalCogs),
                },
                {
                  name: "OpEx",
                  values: trendYear.months.map((m) => m.totalOpex),
                },
              ]}
              colors={["#34d399", "#fbbf24", "#60a5fa"]}
            />
          )}
        </div>
        <div className="rounded-xl border border-zinc-800 bg-zinc-950/40 p-4">
          <h2 className="text-sm font-semibold text-zinc-200">
            Monthly Net Burn (ex-deposits)
          </h2>
          {trendYear && (
            <BurnTrend values={trendYear.months.map((m) => m.netCashBurn)} />
          )}
          <p className="mt-2 text-[11px] text-zinc-500">
            Positive = cash generation; negative = operating burn. ASC 606
            customer deposit inflows are excluded.
          </p>
        </div>
      </section>

      <section className="mb-8 rounded-xl border border-zinc-800 bg-zinc-950/40 p-4">
        <h2 className="text-sm font-semibold text-zinc-200">Channel mix</h2>
        <div className="mt-3 grid gap-2 sm:grid-cols-5">
          {channelMix.map((c) => (
            <div
              key={c.key}
              className="rounded-lg border border-zinc-800/80 px-3 py-2"
            >
              <p className="text-[10px] uppercase tracking-wider text-zinc-500">
                {c.key.replace(/_/g, " ")}
              </p>
              <p className="mt-1 text-sm tabular-nums text-zinc-100">
                {money(c.value)}
              </p>
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-xl border border-zinc-800 bg-zinc-950/40 p-4 print:border-0">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-zinc-200">
            12-Month YoY Proforma Matrix
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            {yearOptions.map((y) => (
              <button
                key={y}
                type="button"
                onClick={() => setYear(y)}
                className={`rounded-md px-2.5 py-1 text-xs ${
                  year === y
                    ? "bg-emerald-600 text-white"
                    : "border border-zinc-700 text-zinc-400"
                }`}
                data-testid={`backoffice-year-${y}`}
              >
                {y}
                {pkg.years.find((yy) => yy.year === y)?.kind === "proforma"
                  ? " Proforma"
                  : pkg.years.find((yy) => yy.year === y)?.kind === "ytd"
                    ? " YTD"
                    : ""}
              </button>
            ))}
            <button
              type="button"
              className="text-xs text-zinc-500 underline"
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? "Hide account lines" : "Expand account lines"}
            </button>
          </div>
        </div>

        {matrix && (
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-xs tabular-nums">
              <thead>
                <tr className="border-b border-zinc-800 text-zinc-500">
                  <th className="py-2 pr-3 font-medium">Line</th>
                  {MONTH_LABELS.map((m) => (
                    <th key={m} className="px-1 py-2 font-medium">
                      {m}
                    </th>
                  ))}
                  <th className="py-2 pl-2 font-medium">Annual</th>
                </tr>
              </thead>
              <tbody className="text-zinc-300">
                {(
                  [
                    ["Revenue", (m: YearMatrix["months"][number]) => m.totalRevenue],
                    ["COGS", (m) => m.totalCogs],
                    ["Gross Margin", (m) => m.grossMargin],
                    ["OpEx", (m) => m.totalOpex],
                    ["EBITDA", (m) => m.ebitda],
                    ["Net Income", (m) => m.netIncome],
                    ["Net Burn (ex-dep)", (m) => m.netCashBurn],
                    ["Cash Balance", (m) => m.cashBalance],
                    ["Deposit Liability", (m) => m.customerDepositLiability],
                  ] as Array<[string, (m: YearMatrix["months"][number]) => number]>
                ).map(([label, pick]) => {
                  const vals = matrix.months.map(pick);
                  const annual = vals.reduce((a, b) => a + b, 0);
                  const isBurn = label.startsWith("Net Burn");
                  return (
                    <tr
                      key={label}
                      className={`border-b border-zinc-900/80 ${isBurn ? "bg-rose-500/5 text-rose-100" : ""}`}
                    >
                      <td className="py-1.5 pr-3 font-medium text-zinc-200">
                        {label}
                      </td>
                      {vals.map((v, i) => (
                        <td key={i} className="px-1 py-1.5 whitespace-nowrap">
                          {money(v)}
                        </td>
                      ))}
                      <td className="py-1.5 pl-2 font-medium text-zinc-100">
                        {label === "Cash Balance" || label === "Deposit Liability"
                          ? money(vals[vals.length - 1] ?? 0)
                          : money(annual)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {pkg.yoy.length > 0 && (
          <div className="mt-4 grid gap-2 sm:grid-cols-3">
            {pkg.yoy.map((v) => (
              <div
                key={`${v.yearA}-${v.yearB}`}
                className="rounded-lg border border-zinc-800 px-3 py-2 text-xs text-zinc-400"
              >
                YoY {v.yearA}→{v.yearB}: Rev{" "}
                <span className="text-zinc-200">
                  {v.revenuePct == null ? "n/a" : `${v.revenuePct.toFixed(1)}%`}
                </span>
                {" · "}EBITDA{" "}
                <span className="text-zinc-200">
                  {v.ebitdaPct == null ? "n/a" : `${v.ebitdaPct.toFixed(1)}%`}
                </span>
              </div>
            ))}
          </div>
        )}

        {expanded && (
          <div className="mt-4 max-h-80 overflow-auto rounded-lg border border-zinc-800">
            <table className="min-w-full text-left text-[11px]">
              <thead>
                <tr className="border-b border-zinc-800 text-zinc-500">
                  <th className="px-2 py-2">Account</th>
                  <th className="px-2 py-2">Section</th>
                  <th className="px-2 py-2">Category</th>
                  <th className="px-2 py-2">Annual</th>
                </tr>
              </thead>
              <tbody>
                {pkg.accountLines
                  .filter((l) => l.annual !== 0)
                  .slice(0, 200)
                  .map((l) => (
                    <tr
                      key={`${l.accountName}-${l.section}-${l.channelOrCategory}`}
                      className="border-b border-zinc-900 text-zinc-400"
                    >
                      <td className="px-2 py-1 text-zinc-200">{l.accountName}</td>
                      <td className="px-2 py-1">{l.section}</td>
                      <td className="px-2 py-1">{l.channelOrCategory}</td>
                      <td className="px-2 py-1 tabular-nums">{money(l.annual)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </main>
  );
}

"use client";

import { useMemo } from "react";
import { drillDownToCsv } from "@/server/backoffice/export";
import { severityLabel } from "@/server/backoffice/anomalies";
import type {
  AccountLineItem,
  DrillDownTarget,
  ForensicFlag,
  MonthIndex,
  ProformaPackage,
} from "@/server/backoffice/types";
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

function pct(n: number | null): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return `${n.toFixed(1)}%`;
}

export type DrillRow = {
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
  flags: ForensicFlag[];
};

function lineMatchesTarget(line: AccountLineItem, target: DrillDownTarget): boolean {
  if (line.year !== target.year) return false;
  if (target.section === "summary") return true;
  if (line.section !== target.section) {
    if (target.channelOrCategory) {
      return line.channelOrCategory === target.channelOrCategory;
    }
    return false;
  }
  if (target.channelOrCategory && line.channelOrCategory !== target.channelOrCategory) {
    return false;
  }
  return true;
}

function buildDrillRows(
  pkg: ProformaPackage,
  target: DrillDownTarget,
): DrillRow[] {
  const month = target.month === "annual" ? null : target.month;
  const lines = pkg.accountLines.filter((l) => lineMatchesTarget(l, target));

  const priorYearLines = pkg.accountLines.filter((l) => l.year === target.year - 1);

  const amountAt = (line: AccountLineItem, m: MonthIndex | null) =>
    m == null ? line.annual : (line.monthly[m - 1] ?? 0);

  const raw = lines
    .map((line) => {
      const monthAmount = amountAt(line, month);
      if (monthAmount === 0 && line.annual === 0) return null;

      const prevMonthAmount =
        month != null && month > 1
          ? (line.monthly[month - 2] ?? 0)
          : month === 1
            ? priorYearLines.find(
                (p) =>
                  p.accountName === line.accountName &&
                  p.section === line.section,
              )?.monthly[11] ?? null
            : null;

      const momDelta =
        prevMonthAmount == null ? null : monthAmount - prevMonthAmount;
      const momPct =
        prevMonthAmount == null || prevMonthAmount === 0
          ? null
          : ((monthAmount - prevMonthAmount) / Math.abs(prevMonthAmount)) * 100;

      const yoyLine = priorYearLines.find(
        (p) => p.accountName === line.accountName && p.section === line.section,
      );
      const yoyAmount =
        yoyLine == null
          ? null
          : month == null
            ? yoyLine.annual
            : (yoyLine.monthly[month - 1] ?? 0);
      const yoyDelta = yoyAmount == null ? null : monthAmount - yoyAmount;
      const yoyPct =
        yoyAmount == null || yoyAmount === 0
          ? null
          : ((monthAmount - yoyAmount) / Math.abs(yoyAmount)) * 100;

      const flags = pkg.forensicFlags.filter((f) => {
        if (f.accountName !== line.accountName) return false;
        if (f.year !== line.year) return false;
        if (month != null && f.month != null && f.month !== month) return false;
        return true;
      });

      return {
        accountId: line.accountId,
        accountName: line.accountName,
        qboSection: line.qboSection,
        mappedCategory: line.channelOrCategory,
        monthAmount,
        pctOfLine: 0,
        momDelta,
        momPct,
        yoyDelta,
        yoyPct,
        annual: line.annual,
        flags,
      } satisfies DrillRow;
    })
    .filter(Boolean) as DrillRow[];

  const total = raw.reduce((a, r) => a + Math.abs(r.monthAmount), 0) || 1;
  return raw
    .map((r) => ({ ...r, pctOfLine: Math.abs(r.monthAmount) / total }))
    .sort((a, b) => Math.abs(b.monthAmount) - Math.abs(a.monthAmount));
}

export function CoaDrillDown({
  pkg,
  target,
  onClose,
}: {
  pkg: ProformaPackage;
  target: DrillDownTarget;
  onClose: () => void;
}) {
  const rows = useMemo(() => buildDrillRows(pkg, target), [pkg, target]);
  const cellFlags = useMemo(() => {
    const month = target.month === "annual" ? null : target.month;
    return pkg.forensicFlags.filter((f) => {
      if (f.year !== target.year) return false;
      if (month != null && f.month != null && f.month !== month) return false;
      if (target.section === "summary") return true;
      if (f.section === target.section) return true;
      if (target.channelOrCategory && f.channelOrCategory === target.channelOrCategory) {
        return true;
      }
      return false;
    });
  }, [pkg.forensicFlags, target]);

  const exportCsv = () => {
    const csv = drillDownToCsv(
      rows.map((r) => ({
        ...r,
        flags: r.flags.map((f) => f.code).join("; "),
      })),
    );
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const monthLabel =
      target.month === "annual" ? "annual" : MONTH_LABELS[target.month - 1];
    a.href = url;
    a.download = `coa-drilldown-${target.year}-${monthLabel}-${target.lineKey}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/50"
      role="dialog"
      aria-modal="true"
      data-testid="coa-drilldown-panel"
      onClick={onClose}
    >
      <aside
        className="flex h-full w-full max-w-3xl flex-col border-l border-zinc-800 bg-zinc-950 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-start justify-between gap-3 border-b border-zinc-800 px-5 py-4">
          <div>
            <p className="text-[10px] font-medium uppercase tracking-[0.18em] text-zinc-500">
              Chart of Accounts drill-down
            </p>
            <h2 className="mt-1 text-lg font-semibold text-zinc-50">
              {target.label}
            </h2>
            <p className="mt-1 text-xs text-zinc-400">
              {target.year}
              {target.month === "annual"
                ? " · Annual"
                : ` · ${MONTH_LABELS[target.month - 1]}`}
              {" · "}
              {target.section}
              {target.channelOrCategory ? ` / ${target.channelOrCategory}` : ""}
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={exportCsv}
              className="rounded-lg border border-zinc-700 px-3 py-1.5 text-xs text-zinc-200 hover:border-zinc-500"
              data-testid="coa-drilldown-export"
            >
              Export Drill-Down CSV
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg bg-zinc-800 px-3 py-1.5 text-xs text-zinc-200"
            >
              Close
            </button>
          </div>
        </header>

        {cellFlags.length > 0 && (
          <div className="border-b border-rose-900/40 bg-rose-950/20 px-5 py-3">
            <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-rose-300">
              Forensic flags in this slice
            </p>
            <ul className="mt-2 max-h-28 space-y-1 overflow-auto">
              {cellFlags.slice(0, 12).map((f) => (
                <li key={f.id} className="text-[11px] text-zinc-300">
                  <span className="mr-1 rounded bg-rose-500/20 px-1.5 py-0.5 text-[9px] font-semibold text-rose-200">
                    {severityLabel(f.severity)}
                  </span>
                  {f.message}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex-1 overflow-auto px-3 py-3">
          <table className="min-w-full text-left text-[11px] tabular-nums">
            <thead className="sticky top-0 bg-zinc-950 text-zinc-500">
              <tr className="border-b border-zinc-800">
                <th className="px-2 py-2 font-medium">Account</th>
                <th className="px-2 py-2 font-medium">ID</th>
                <th className="px-2 py-2 font-medium">QBO Section</th>
                <th className="px-2 py-2 font-medium">Mapped</th>
                <th className="px-2 py-2 font-medium">Month $</th>
                <th className="px-2 py-2 font-medium">% Line</th>
                <th className="px-2 py-2 font-medium">MoM</th>
                <th className="px-2 py-2 font-medium">YoY</th>
                <th className="px-2 py-2 font-medium">Annual</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const hot = r.flags.length > 0;
                return (
                  <tr
                    key={`${r.accountName}-${r.mappedCategory}-${r.accountId ?? ""}`}
                    className={`border-b border-zinc-900 ${
                      hot ? "bg-rose-500/10 text-rose-50" : "text-zinc-300"
                    }`}
                  >
                    <td className="px-2 py-1.5 text-zinc-100">
                      {hot ? <span className="mr-1 text-amber-300">⚠</span> : null}
                      {r.accountName}
                    </td>
                    <td className="px-2 py-1.5 text-zinc-500">{r.accountId ?? "—"}</td>
                    <td className="px-2 py-1.5">{r.qboSection}</td>
                    <td className="px-2 py-1.5">{r.mappedCategory}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap">{money(r.monthAmount)}</td>
                    <td className="px-2 py-1.5">{(r.pctOfLine * 100).toFixed(1)}%</td>
                    <td className="px-2 py-1.5 whitespace-nowrap">
                      {r.momDelta == null ? "—" : `${money(r.momDelta)} (${pct(r.momPct)})`}
                    </td>
                    <td className="px-2 py-1.5 whitespace-nowrap">
                      {r.yoyDelta == null ? "—" : `${money(r.yoyDelta)} (${pct(r.yoyPct)})`}
                    </td>
                    <td className="px-2 py-1.5 whitespace-nowrap">{money(r.annual)}</td>
                  </tr>
                );
              })}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={9} className="px-2 py-8 text-center text-zinc-500">
                    No Chart of Accounts rows for this cell.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </aside>
    </div>
  );
}

// silence unused in case tree-shaking; keep helper exported for tests
export { lineMatchesTarget };

"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronDown, ChevronRight, Download, Loader2 } from "lucide-react";
import { useEmbedSession } from "@/components/embed/EmbedSessionProvider";
import { loadWebsitePageCleanupAction } from "./actions";
import type { WebsitePageCleanupItem } from "@/server/ecommerce/three-way-harvest-store";

function csvCell(value: string | null | undefined): string {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

export default function WebsitePageCleanupPanel() {
  const { embedToken } = useEmbedSession();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [items, setItems] = useState<WebsitePageCleanupItem[]>([]);
  const [countsByIssue, setCountsByIssue] = useState<
    Array<{ issueType: string; count: number }>
  >([]);
  const [filterType, setFilterType] = useState<string>("");

  const loadList = useCallback(async () => {
    setLoading(true);
    const res = await loadWebsitePageCleanupAction(embedToken).catch(() => null);
    setLoading(false);
    if (!res?.ok) return;
    setItems(res.items);
    setCountsByIssue(res.countsByIssue);
  }, [embedToken]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const filtered = filterType
    ? items.filter((i) => i.issueType === filterType)
    : items;

  function handleDownloadCsv() {
    const header = [
      "Priority",
      "Issue Type",
      "Product Code",
      "Page URL",
      "What Needs Cleanup",
      "Found on Page",
      "Suggested Fix",
    ]
      .map(csvCell)
      .join(",");
    const body = filtered.map((r) =>
      [
        r.priority,
        r.issueType,
        r.productCode ?? "",
        r.pageUrl,
        r.summary,
        r.detail,
        r.suggestedFix,
      ]
        .map(csvCell)
        .join(","),
    );
    const csv = [header, ...body].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "ccpatio-website-page-cleanup.csv";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  return (
    <section
      data-testid="website-page-cleanup-panel"
      className="mt-6 rounded-2xl border border-slate-200 bg-white shadow-2xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
        <button
          type="button"
          data-testid="website-page-cleanup-toggle"
          onClick={() => setOpen((v) => !v)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          {open ? (
            <ChevronDown className="h-4 w-4 shrink-0 text-slate-500" />
          ) : (
            <ChevronRight className="h-4 w-4 shrink-0 text-slate-500" />
          )}
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Website Page Cleanup (For Web Team)
            </h3>
            <p className="mt-0.5 text-xs text-slate-600">
              {loading
                ? "Checking marketing and blog pages on ccpatio.com…"
                : `${items.length} website page items mentioning steel frames, coastal holdover wording, or outdated gallery popup prices.`}
            </p>
          </div>
        </button>

        <button
          type="button"
          data-testid="download-web-team-csv-btn"
          disabled={loading || filtered.length === 0}
          onClick={handleDownloadCsv}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-45"
        >
          <Download className="h-3.5 w-3.5" />
          Download Web Team CSV
        </button>
      </div>

      {open ? (
        <div className="border-t border-slate-100 px-5 py-4">
          {loading ? (
            <div className="flex items-center gap-2 py-4 text-xs text-slate-600">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading cleanup list…
            </div>
          ) : items.length === 0 ? (
            <p className="text-xs text-slate-600">
              No website cleanup items found in the latest scan.
            </p>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setFilterType("")}
                  className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
                    filterType === ""
                      ? "border-slate-900 bg-slate-900 text-white"
                      : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  All ({items.length})
                </button>
                {countsByIssue.map((c) => (
                  <button
                    key={c.issueType}
                    type="button"
                    onClick={() => setFilterType(c.issueType)}
                    className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold ${
                      filterType === c.issueType
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                    }`}
                  >
                    {c.issueType} ({c.count})
                  </button>
                ))}
              </div>

              <div className="max-h-96 overflow-auto rounded-xl border border-slate-200">
                <table className="min-w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-[10.5px] font-semibold uppercase tracking-wide text-slate-600">
                    <tr>
                      <th className="px-3 py-2">Priority</th>
                      <th className="px-3 py-2">Issue</th>
                      <th className="px-3 py-2">Website Page</th>
                      <th className="px-3 py-2">Suggested Fix</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filtered.slice(0, 100).map((item) => (
                      <tr key={item.id}>
                        <td className="px-3 py-2">
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                              item.priority === "High"
                                ? "border-rose-200 bg-rose-50 text-rose-800"
                                : item.priority === "Medium"
                                  ? "border-amber-200 bg-amber-50 text-amber-900"
                                  : "border-slate-200 bg-slate-50 text-slate-700"
                            }`}
                          >
                            {item.priority}
                          </span>
                        </td>
                        <td className="px-3 py-2 font-medium text-slate-800">
                          {item.issueType}
                        </td>
                        <td className="px-3 py-2">
                          <a
                            href={item.pageUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="break-all text-emerald-800 underline hover:text-emerald-950"
                          >
                            {item.pageUrl}
                          </a>
                          <p className="mt-0.5 text-[11px] text-slate-500">
                            {item.summary}
                          </p>
                        </td>
                        <td className="px-3 py-2 text-slate-700">
                          {item.suggestedFix}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}

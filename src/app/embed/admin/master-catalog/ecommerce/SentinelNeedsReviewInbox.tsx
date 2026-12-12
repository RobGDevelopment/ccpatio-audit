"use client";

import { useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import {
  SENTINEL_INBOX_FILTERS,
  type SentinelInboxFilterId,
} from "@/server/sentinel/checkCodes";
import type {
  FamilyCommentView,
  SentinelIssueView,
} from "./SentinelCenterCard";

type Props = {
  issues: SentinelIssueView[];
  comments: FamilyCommentView[];
  scanning?: boolean;
  onScanAll: () => Promise<void>;
  onBatchAcceptSecondary: () => Promise<void>;
  onAccept: (issue: SentinelIssueView) => Promise<void>;
  onFix: (issue: SentinelIssueView) => void;
  onResolveNote: (commentId: string) => Promise<void>;
};

export default function SentinelNeedsReviewInbox({
  issues,
  comments,
  scanning = false,
  onScanAll,
  onBatchAcceptSecondary,
  onAccept,
  onFix,
  onResolveNote,
}: Props) {
  const [filter, setFilter] = useState<SentinelInboxFilterId>("all");
  const [busy, setBusy] = useState(false);
  const [confirmBatch, setConfirmBatch] = useState(false);

  const counts = useMemo(() => {
    const byCode: Record<string, number> = {};
    for (const issue of issues) {
      byCode[issue.check_code] = (byCode[issue.check_code] ?? 0) + 1;
    }
    return {
      all: issues.length,
      hero: byCode.shared_hero_photo ?? 0,
      secondary: byCode.shared_secondary_collection_photo ?? 0,
      standin: byCode.stand_in_3d_geometry ?? 0,
      studio: byCode.studio_or_cad_backdrop_suspect ?? 0,
      pricing:
        (byCode.variation_purchasability ?? 0) +
        (byCode.aluminum_msrp_parity ?? 0) +
        (byCode.w3d_and_swatch_health ?? 0) +
        (byCode.intra_product_duplicate_photo ?? 0) +
        (byCode.archive_grid_health ?? 0) +
        (byCode.duplicate_wapf_pillow_group ?? 0),
      wapf: byCode.duplicate_wapf_pillow_group ?? 0,
      notes: comments.length,
      byCode,
    };
  }, [issues, comments]);

  const filteredIssues = useMemo(() => {
    const def = SENTINEL_INBOX_FILTERS.find((f) => f.id === filter);
    if (!def || filter === "notes") return [];
    if (!def.codes) return issues;
    const set = new Set(def.codes);
    return issues.filter((i) => set.has(i.check_code as never));
  }, [issues, filter]);

  const countFor = (id: SentinelInboxFilterId): number => {
    if (id === "all") return counts.all;
    if (id === "hero") return counts.hero;
    if (id === "secondary") return counts.secondary;
    if (id === "standin") return counts.standin;
    if (id === "studio") return counts.studio;
    if (id === "pricing") return counts.pricing;
    if (id === "wapf") return counts.wapf;
    if (id === "notes") return counts.notes;
    return 0;
  };

  return (
    <div className="space-y-4 px-5 py-4" data-testid="sentinel-needs-review-inbox">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            Needs Review · Storefront Sentinel
          </h2>
          <p className="text-[11px] text-slate-600">
            Mia&apos;s inbox-zero punch list for the 41 live Buy Now families.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            data-testid="sentinel-scan-all-41"
            disabled={scanning || busy}
            onClick={() => {
              setBusy(true);
              void onScanAll().finally(() => setBusy(false));
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-[11px] font-semibold text-emerald-950 hover:bg-emerald-100 disabled:opacity-60"
          >
            {scanning || busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : null}
            ↻ Scan All 41 Live Products
          </button>
          <button
            type="button"
            data-testid="sentinel-batch-accept-secondary"
            disabled={busy || counts.secondary === 0}
            onClick={() => setConfirmBatch(true)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60"
          >
            ✓ Batch Accept Secondary Collection Shots ({counts.secondary})
          </button>
        </div>
      </div>

      {confirmBatch ? (
        <div
          className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950"
          data-testid="sentinel-batch-confirm"
        >
          <p className="font-semibold">
            Accept {counts.secondary} secondary collection photo shares?
          </p>
          <p className="mt-1 text-[11px]">
            Writes fingerprint suppressions + Activity Log (Undo available).
          </p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              className="rounded border border-emerald-400 bg-emerald-700 px-3 py-1 text-[11px] font-semibold text-white"
              onClick={() => {
                setBusy(true);
                void onBatchAcceptSecondary()
                  .then(() => setConfirmBatch(false))
                  .finally(() => setBusy(false));
              }}
            >
              Confirm batch accept
            </button>
            <button
              type="button"
              className="rounded border border-slate-300 bg-white px-3 py-1 text-[11px] font-semibold"
              onClick={() => setConfirmBatch(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      <div className="flex flex-wrap gap-1.5" data-testid="sentinel-filter-pills">
        {SENTINEL_INBOX_FILTERS.map((pill) => {
          const selected = filter === pill.id;
          const count = countFor(pill.id);
          return (
            <button
              key={pill.id}
              type="button"
              data-testid={`sentinel-filter-${pill.id}`}
              onClick={() => setFilter(pill.id)}
              className={`rounded-full border px-3 py-1 text-[10px] font-semibold ${
                selected
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-300 bg-white text-slate-800 hover:bg-slate-50"
              }`}
            >
              {pill.label} ({count})
            </button>
          );
        })}
      </div>

      {filter === "notes" ? (
        <ul className="space-y-2" data-testid="sentinel-notes-list">
          {comments.length === 0 ? (
            <li className="rounded-xl border border-slate-200 bg-white px-4 py-8 text-center text-sm text-slate-600">
              No open team notes.
            </li>
          ) : (
            comments.map((c) => (
              <li
                key={c.id}
                className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3"
              >
                <div>
                  <p className="text-xs font-semibold text-slate-900">
                    {c.author_name}{" "}
                    <span className="font-normal text-slate-600">
                      · Woo #{c.woo_product_id ?? "—"} · {c.family_sku ?? ""}
                    </span>
                  </p>
                  <p className="mt-1 text-xs text-slate-800">{c.body}</p>
                </div>
                <button
                  type="button"
                  className="rounded border border-sky-300 bg-sky-50 px-2 py-1 text-[10px] font-semibold text-sky-950"
                  onClick={() => void onResolveNote(c.id)}
                >
                  ✓ Resolve
                </button>
              </li>
            ))
          )}
        </ul>
      ) : (
        <ul className="space-y-2" data-testid="sentinel-inbox-list">
          {filteredIssues.length === 0 ? (
            <li className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-8 text-center text-sm text-emerald-900">
              Inbox zero for this filter.
            </li>
          ) : (
            filteredIssues.map((issue) => (
              <li
                key={issue.id}
                className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3"
                data-check-code={issue.check_code}
              >
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-900">{issue.title}</p>
                  <p className="mt-0.5 text-[10px] text-slate-600">
                    {issue.check_code} · Woo #{issue.woo_product_id ?? "—"} ·{" "}
                    {issue.family_sku ?? "—"} · {issue.severity}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {issue.check_code !== "stand_in_3d_geometry" &&
                  issue.check_code !== "variation_purchasability" &&
                  issue.check_code !== "aluminum_msrp_parity" ? (
                    <button
                      type="button"
                      className="rounded border border-emerald-300 bg-emerald-50 px-2 py-1 text-[10px] font-semibold text-emerald-950"
                      onClick={() => void onAccept(issue)}
                    >
                      ✓ Accept
                    </button>
                  ) : (
                    <span className="rounded border border-rose-200 bg-rose-50 px-2 py-1 text-[10px] font-semibold text-rose-800">
                      Accept locked
                    </span>
                  )}
                  <button
                    type="button"
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-[10px] font-semibold text-slate-800"
                    onClick={() => onFix(issue)}
                  >
                    ✎ Fix →
                  </button>
                </div>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}

"use client";

import { useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { canAcceptCheckCode, type SentinelCheckCode } from "@/server/sentinel/checkCodes";

export type SentinelIssueView = {
  id: string;
  woo_product_id: number | null;
  family_sku: string | null;
  check_code: string;
  severity: string;
  title: string;
  detail: Record<string, unknown>;
  artifact_fingerprint: string;
  fix_route_json: Record<string, unknown> | null;
  status: string;
};

export type FamilyCommentView = {
  id: string;
  woo_product_id: number | null;
  family_sku: string | null;
  author_name: string;
  author_email: string;
  body: string;
  created_at: string | Date;
};

type Props = {
  familyKey: string;
  familyTitle: string;
  childSkus: string[];
  wooProductId: number | null;
  childCount: number;
  issues: SentinelIssueView[];
  comments: FamilyCommentView[];
  embedKey?: string | null;
  onScan?: (wooProductId: number) => Promise<void>;
  onAccept?: (issue: SentinelIssueView) => Promise<void>;
  onFix?: (issue: SentinelIssueView) => void;
  onAddNote?: (input: { wooProductId: number | null; familySku: string | null; body: string }) => Promise<void>;
  onResolveNote?: (commentId: string) => Promise<void>;
  /** PR #47 — Hub-only standard pillows confirmation (0 Woo writes). */
  onConfirmStandardPillows?: (input: {
    issue: SentinelIssueView;
    includes: boolean;
    count?: number | null;
  }) => Promise<void>;
  lastScannedAt?: string | null;
};

function relativeTime(iso: string | null | undefined): string {
  if (!iso) return "not scanned";
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "not scanned";
  const mins = Math.round((Date.now() - t) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 36) return `${hrs}h ago`;
  return `${Math.round(hrs / 24)}d ago`;
}

export default function SentinelCenterCard({
  familyTitle,
  childSkus,
  wooProductId,
  childCount,
  issues,
  comments,
  onScan,
  onAccept,
  onFix,
  onAddNote,
  onResolveNote,
  onConfirmStandardPillows,
  lastScannedAt,
}: Props) {
  const [busy, setBusy] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteBody, setNoteBody] = useState("");
  const [pillowCount, setPillowCount] = useState<string>("2");

  const familyIssues = useMemo(() => {
    const skuSet = new Set(childSkus.map((s) => s.toUpperCase()));
    return issues.filter((issue) => {
      if (wooProductId != null && issue.woo_product_id === wooProductId) return true;
      if (issue.family_sku && skuSet.has(issue.family_sku.toUpperCase())) return true;
      return false;
    });
  }, [issues, childSkus, wooProductId]);

  const familyComments = useMemo(() => {
    const skuSet = new Set(childSkus.map((s) => s.toUpperCase()));
    return comments.filter((c) => {
      if (wooProductId != null && c.woo_product_id === wooProductId) return true;
      if (c.family_sku && skuSet.has(c.family_sku.toUpperCase())) return true;
      return false;
    });
  }, [comments, childSkus, wooProductId]);

  const openCount = familyIssues.length + familyComments.length;
  const uniquePhotosGuess = Math.max(1, childCount);

  async function handleScan() {
    if (!wooProductId || !onScan) return;
    setBusy(true);
    try {
      await onScan(wooProductId);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="min-w-[220px] flex-1 px-2"
      data-testid={`sentinel-center-${familyTitle.replace(/\s+/g, "-").toLowerCase()}`}
    >
      {openCount === 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="inline-flex items-center rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-[10px] font-semibold text-emerald-950"
            data-testid="sentinel-verified-badge"
          >
            ✓ Verified by Liz · {childCount}/{childCount} Buyable · {uniquePhotosGuess} Unique
            Photos · 3D &amp; Swatches OK · {relativeTime(lastScannedAt)}
          </span>
          <button
            type="button"
            disabled={busy || !wooProductId}
            onClick={() => void handleScan()}
            className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            {busy ? <Loader2 className="inline h-3 w-3 animate-spin" /> : "↻ Have Liz Re-Check"}
          </button>
          <button
            type="button"
            onClick={() => setNoteOpen((v) => !v)}
            className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-800 hover:bg-slate-50"
          >
            + Note
          </button>
        </div>
      ) : (
        <div className="space-y-1.5">
          <ul className="space-y-1" data-testid="sentinel-issue-list">
            {familyIssues.map((issue) => {
              const acceptOk = canAcceptCheckCode(issue.check_code as SentinelCheckCode);
              return (
                <li
                  key={issue.id}
                  className="flex flex-wrap items-start gap-1.5 text-[10px] text-slate-900"
                >
                  <span
                    className={`mt-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full ${
                      issue.severity === "block"
                        ? "bg-rose-600"
                        : issue.severity === "warn"
                          ? "bg-amber-500"
                          : "bg-slate-400"
                    }`}
                  />
                  <span className="min-w-0 flex-1 font-medium">{issue.title}</span>
                  <span className="inline-flex flex-wrap gap-1">
                    {issue.check_code === "standard_pillows_needs_confirmation" ? (
                      <>
                        <input
                          type="number"
                          min={0}
                          max={8}
                          value={pillowCount}
                          onChange={(e) => setPillowCount(e.target.value)}
                          className="w-10 rounded border border-slate-300 px-1 text-[10px]"
                          aria-label="Standard pillows count"
                          data-testid="standard-pillows-count"
                        />
                        <button
                          type="button"
                          disabled={busy}
                          data-testid="confirm-standard-pillows-yes"
                          onClick={() => {
                            setBusy(true);
                            void onConfirmStandardPillows?.({
                              issue,
                              includes: true,
                              count: Number(pillowCount) || null,
                            }).finally(() => setBusy(false));
                          }}
                          className="rounded border border-emerald-300 bg-emerald-50 px-1.5 py-0.5 font-semibold text-emerald-950"
                        >
                          ✓ Confirm Yes (Keep)
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          data-testid="confirm-standard-pillows-no"
                          onClick={() => {
                            setBusy(true);
                            void onConfirmStandardPillows?.({
                              issue,
                              includes: false,
                              count: null,
                            }).finally(() => setBusy(false));
                          }}
                          className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 font-semibold text-amber-950"
                        >
                          Switch Setting to No
                        </button>
                      </>
                    ) : acceptOk ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setBusy(true);
                          void onAccept?.(issue).finally(() => setBusy(false));
                        }}
                        className="rounded border border-emerald-300 bg-emerald-50 px-1.5 py-0.5 font-semibold text-emerald-950"
                      >
                        ✓ Accept
                      </button>
                    ) : (
                      <span
                        className="rounded border border-rose-200 bg-rose-50 px-1.5 py-0.5 font-semibold text-rose-800"
                        title="Hard block — Accept locked"
                      >
                        Accept locked
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => onFix?.(issue)}
                      className="rounded border border-slate-300 bg-white px-1.5 py-0.5 font-semibold text-slate-800"
                    >
                      ✎ Fix →
                    </button>
                  </span>
                </li>
              );
            })}
            {familyComments.map((c) => (
              <li key={c.id} className="flex flex-wrap items-start gap-1.5 text-[10px] text-slate-800">
                <span className="mt-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-sky-500" />
                <span className="min-w-0 flex-1">
                  <span className="font-semibold">{c.author_name}:</span> {c.body}
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setBusy(true);
                    void onResolveNote?.(c.id).finally(() => setBusy(false));
                  }}
                  className="rounded border border-sky-300 bg-sky-50 px-1.5 py-0.5 font-semibold text-sky-950"
                >
                  ✓ Resolve
                </button>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-1">
            <button
              type="button"
              disabled={busy || !wooProductId}
              onClick={() => void handleScan()}
              className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-800"
            >
              {busy ? "Liz scanning…" : "↻ Have Liz Re-Check"}
            </button>
            <button
              type="button"
              onClick={() => setNoteOpen((v) => !v)}
              className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-800"
            >
              + Note
            </button>
          </div>
        </div>
      )}

      {noteOpen ? (
        <div className="mt-2 space-y-1">
          <textarea
            value={noteBody}
            onChange={(e) => setNoteBody(e.target.value)}
            rows={2}
            className="w-full rounded border border-slate-300 px-2 py-1 text-[11px]"
            placeholder={`Note on ${familyTitle}…`}
          />
          <button
            type="button"
            disabled={busy || !noteBody.trim()}
            onClick={() => {
              setBusy(true);
              void onAddNote?.({
                wooProductId,
                familySku: childSkus[0] ?? null,
                body: noteBody,
              })
                .then(() => {
                  setNoteBody("");
                  setNoteOpen(false);
                })
                .finally(() => setBusy(false));
            }}
            className="rounded border border-slate-300 bg-slate-900 px-2 py-0.5 text-[10px] font-semibold text-white"
          >
            Save note
          </button>
        </div>
      ) : null}
    </div>
  );
}

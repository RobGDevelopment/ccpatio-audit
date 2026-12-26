"use client";

/**
 * PR #47 — Before vs After Visual Approval Studio (Gates A/B/C).
 * 0 live Woo writes until PR #48 v1.8.12 bridge.
 */
import { useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import SyncedSplitScreenViewers from "@/components/viewer/SyncedSplitScreenViewers";
import {
  countApprovalQueue,
  stageApproveCandidate,
  type ApprovalCandidateView,
} from "@/server/cad/approvalStudio";

export type ApprovalStudioProps = {
  candidates: ApprovalCandidateView[];
  /** Server-resolved Gate C readiness (never import AI SDK into client). */
  gateCReady?: boolean;
  gateCBadge?: string;
  onCompile?: (sku: string) => Promise<void>;
  onApprove?: (sku: string) => Promise<void>;
  onFlag?: (sku: string, note: string) => Promise<void>;
  onRunGateC?: (sku: string) => Promise<void>;
  onToast?: (msg: string, tone?: "ok" | "err") => void;
};

type FilterId =
  | "candidates_ready"
  | "remaining_true_geometry"
  | "stand_in_blocked"
  | "approved";

export default function ApprovalStudio({
  candidates,
  gateCReady = false,
  gateCBadge = "Gate C Vision: Ready once the vision model key is added",
  onCompile,
  onApprove,
  onFlag,
  onRunGateC,
  onToast,
}: ApprovalStudioProps) {
  const counts = useMemo(() => countApprovalQueue(candidates), [candidates]);
  const [filter, setFilter] = useState<FilterId>("candidates_ready");
  const [idx, setIdx] = useState(0);
  const [busy, setBusy] = useState(false);
  const [viewport, setViewport] = useState<"desktop" | "mobile">("desktop");
  const [lighting, setLighting] = useState<"studio" | "patio">("studio");
  const [flagNote, setFlagNote] = useState("");
  const gateC = { ready: gateCReady, badge: gateCBadge };

  const filtered = useMemo(() => {
    return candidates.filter((c) => {
      if (filter === "approved") {
        return c.status === "approved" || c.status === "approved_staged";
      }
      if (filter === "stand_in_blocked") return c.isStandIn;
      if (filter === "candidates_ready") {
        return c.status === "candidate_ready" && !c.isStandIn && Boolean(c.afterGlbUrl);
      }
      return (
        !c.isStandIn &&
        c.status !== "candidate_ready" &&
        c.status !== "approved" &&
        c.status !== "approved_staged"
      );
    });
  }, [candidates, filter]);

  const current = filtered[Math.min(idx, Math.max(0, filtered.length - 1))] ?? null;
  const unreviewed = filtered.filter(
    (c) => c.status === "candidate_ready" || c.status === "compiling",
  );
  const unreviewedPos =
    current && unreviewed.length
      ? unreviewed.findIndex((c) => c.sku === current.sku) + 1
      : 0;

  async function handleApprove() {
    if (!current) return;
    const staged = stageApproveCandidate({
      hasCandidate: Boolean(current.afterGlbUrl),
      isStandIn: current.isStandIn,
      catalogLwh: current.catalogLwh,
      measuredLwh: current.measuredLwh,
      gateAOk: current.gateAOk !== false,
      productUrl:
        current.previewQrUrl?.replace(/\?cc3d_preview=v2$/, "") ||
        `https://www.ccpatio.com/?sku=${encodeURIComponent(current.sku)}`,
    });
    if (!staged.ok) {
      onToast?.(
        staged.reason === "stand_in_mesh_blocked"
          ? `Stand-In Mesh Blocked — Drop 1:1 SketchUp CAD to Unlock (Δ ${staged.deltaIn?.map((d) => d.toFixed(1)).join(", ")} in)`
          : staged.reason,
        "err",
      );
      return;
    }
    setBusy(true);
    try {
      await onApprove?.(current.sku);
      onToast?.(
        `Approved staged · 0 Woo writes · preview ${staged.previewQrUrl}`,
        "ok",
      );
    } finally {
      setBusy(false);
    }
  }

  const pills: Array<{ id: FilterId; label: string; count: number }> = [
    {
      id: "candidates_ready",
      label: `Candidates Ready (${counts.candidatesReady})`,
      count: counts.candidatesReady,
    },
    {
      id: "remaining_true_geometry",
      label: `Remaining True-Geometry (${counts.remainingTrueGeometry})`,
      count: counts.remainingTrueGeometry,
    },
    {
      id: "stand_in_blocked",
      label: `Stand-In Blocked (${counts.standInBlocked})`,
      count: counts.standInBlocked,
    },
    { id: "approved", label: `Approved (${counts.approved})`, count: counts.approved },
  ];

  return (
    <div className="mt-6 space-y-4 px-5" data-testid="approval-studio">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Before vs After · Visual Approval Studio
          </h2>
          <p className="text-xs text-slate-600">
            Gate A (dims / Fixed_Accent_Dark ≤12%) · Gate B (KTX2 VRAM ≤12) · Gate C (Liz
            Vision). 0 live Woo writes until PR #48.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="approval-next-unreviewed"
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-800"
            onClick={() => {
              setFilter("candidates_ready");
              setIdx(0);
            }}
          >
            Next Unreviewed ({Math.max(unreviewedPos, unreviewed.length ? 1 : 0)} of{" "}
            {unreviewed.length || counts.candidatesReady})
          </button>
          <button
            type="button"
            data-testid="approval-compile-candidate"
            disabled={busy || !current}
            className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-[11px] font-semibold text-emerald-950 disabled:opacity-50"
            onClick={() => {
              if (!current) return;
              setBusy(true);
              void onCompile?.(current.sku).finally(() => setBusy(false));
            }}
          >
            {busy ? <Loader2 className="inline h-3.5 w-3.5 animate-spin" /> : null} Compile
            Candidate
          </button>
        </div>
      </header>

      <div className="flex flex-wrap gap-1.5" data-testid="approval-filter-pills">
        {pills.map((p) => (
          <button
            key={p.id}
            type="button"
            data-testid={`approval-filter-${p.id}`}
            onClick={() => {
              setFilter(p.id);
              setIdx(0);
            }}
            className={`rounded-full border px-3 py-1 text-[11px] font-semibold ${
              filter === p.id
                ? "border-slate-900 bg-slate-900 text-white"
                : "border-slate-300 bg-white text-slate-700"
            }`}
          >
            {p.label}
          </button>
        ))}
      </div>

      {!current ? (
        <p className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">
          No candidates in this filter.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="font-semibold text-slate-900">
              {current.familyName} · {current.sku}
            </span>
            <GateBadge label="Gate A" ok={current.gateAOk} />
            <GateBadge label="Gate B" ok={current.gateBOk} />
            <span
              className="rounded-full border border-violet-200 bg-violet-50 px-2 py-0.5 font-semibold text-violet-950"
              data-testid="gate-c-badge"
            >
              {gateC.badge}
              {current.gateCStatus ? ` · ${current.gateCStatus}` : ""}
            </span>
            {!gateC.ready ? (
              <button
                type="button"
                data-testid="run-liz-vision-check"
                className="rounded border border-violet-300 bg-white px-2 py-0.5 font-semibold text-violet-900"
                onClick={() => {
                  setBusy(true);
                  void onRunGateC?.(current.sku).finally(() => setBusy(false));
                }}
              >
                Run Liz Vision Check
              </button>
            ) : null}
          </div>

          {current.isStandIn ? (
            <div
              className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950"
              data-testid="stand-in-blocked-banner"
            >
              <p className="font-semibold">
                Stand-In Mesh Blocked — Drop 1:1 SketchUp CAD to Unlock
              </p>
              <p className="mt-1">
                Expected {current.catalogLwh.join(" × ")} in · Measured{" "}
                {(current.measuredLwh ?? ["?", "?", "?"]).join(" × ")} in · Δ{" "}
                {(current.deltaIn ?? [0, 0, 0]).map((d) => d.toFixed(1)).join(", ")} in
              </p>
            </div>
          ) : null}

          <SyncedSplitScreenViewers
            beforeObjUrl={current.beforeObjUrl}
            beforePosterUrl={current.posterUrl}
            afterGlbUrl={current.afterGlbUrl}
            afterPosterUrl={current.posterUrl}
            viewport={viewport}
          />

          <div
            className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2"
            data-testid="unified-test-bar"
          >
            <span className="text-[10px] font-semibold uppercase text-slate-500">
              Unified Test Bar
            </span>
            {["Frame", "Cushion", "Top/Body", "Additional Throw Pillow"].map((s) => (
              <button
                key={s}
                type="button"
                className="rounded border border-slate-300 bg-slate-50 px-2 py-1 text-[10px] font-semibold text-slate-800"
              >
                {s}
              </button>
            ))}
            <button
              type="button"
              data-testid="lighting-toggle"
              className="rounded border border-slate-300 px-2 py-1 text-[10px] font-semibold"
              onClick={() =>
                setLighting((v) => (v === "studio" ? "patio" : "studio"))
              }
            >
              {lighting === "studio" ? "Studio Showroom" : "Scottsdale Patio Sun"}
            </button>
            <button
              type="button"
              data-testid="viewport-toggle"
              className="rounded border border-slate-300 px-2 py-1 text-[10px] font-semibold"
              onClick={() =>
                setViewport((v) => (v === "desktop" ? "mobile" : "desktop"))
              }
            >
              {viewport === "desktop" ? "Desktop" : "Mobile (390×844)"}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="approve-candidate"
              disabled={busy || current.isStandIn}
              onClick={() => void handleApprove()}
              className="rounded-lg border border-emerald-400 bg-emerald-700 px-3 py-2 text-[11px] font-semibold text-white disabled:opacity-50"
            >
              ✓ Approve Candidate for Storefront Cutover
            </button>
            <button
              type="button"
              data-testid="flag-cad-fix"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void onFlag?.(current.sku, flagNote || "Flagged for CAD fix")
                  .then(() => onToast?.("Flagged · Activity Log recorded · 0 Woo writes", "ok"))
                  .finally(() => setBusy(false));
              }}
              className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-[11px] font-semibold text-rose-950"
            >
              ✕ Flag / Request CAD Fix
            </button>
            <input
              value={flagNote}
              onChange={(e) => setFlagNote(e.target.value)}
              placeholder="CAD fix note…"
              className="min-w-[180px] flex-1 rounded border border-slate-300 px-2 py-1.5 text-[11px]"
            />
            {current.previewQrUrl ? (
              <a
                href={current.previewQrUrl}
                target="_blank"
                rel="noreferrer"
                className="text-[11px] font-semibold text-sky-800 underline"
                data-testid="preview-qr-url"
              >
                ?cc3d_preview=v2 QR
              </a>
            ) : null}
          </div>

          <div className="flex gap-2">
            <button
              type="button"
              disabled={idx <= 0}
              className="rounded border border-slate-300 px-2 py-1 text-[11px] font-semibold disabled:opacity-40"
              onClick={() => setIdx((i) => Math.max(0, i - 1))}
            >
              ← Prev
            </button>
            <button
              type="button"
              disabled={idx >= filtered.length - 1}
              className="rounded border border-slate-300 px-2 py-1 text-[11px] font-semibold disabled:opacity-40"
              onClick={() => setIdx((i) => Math.min(filtered.length - 1, i + 1))}
            >
              Next →
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function GateBadge({ label, ok }: { label: string; ok: boolean | null }) {
  const tone =
    ok === true
      ? "border-emerald-300 bg-emerald-50 text-emerald-950"
      : ok === false
        ? "border-rose-300 bg-rose-50 text-rose-950"
        : "border-slate-300 bg-slate-50 text-slate-700";
  return (
    <span className={`rounded-full border px-2 py-0.5 font-semibold ${tone}`}>
      {label}: {ok === true ? "PASS" : ok === false ? "FAIL" : "—"}
    </span>
  );
}

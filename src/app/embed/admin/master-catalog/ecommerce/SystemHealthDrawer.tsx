"use client";

import { useEffect, useState, useTransition } from "react";
import { Loader2, X, Activity, RefreshCw, BookOpen, AlertTriangle } from "lucide-react";
import {
  getSystemHealthAction,
  requestKatanaSelfHealAction,
  replayHeldWooOrderAction,
  listOpenDlqEventsAction,
  resolveDlqEventAction,
  retryDlqEventAction,
  getMutationPreflightAction,
  type SystemHealthSnapshot,
  type DlqOpenRow,
} from "../actions";
import {
  assertSyncTargetLock,
  buildMutationPreflightSummary,
  type MutationPreflightSummary,
  type WooTargetEnvironment,
} from "@/server/pipeline/ledger-mode";

type Lamp = SystemHealthSnapshot["katanaSyncAge"];

function LampDot({ state }: { state: Lamp["state"] }) {
  const color =
    state === "healthy"
      ? "bg-emerald-500"
      : state === "degraded"
        ? "bg-amber-500"
        : "bg-rose-500";
  return <span className={`inline-block h-2.5 w-2.5 rounded-full ${color}`} />;
}

function LampRow({
  lamp,
  action,
}: {
  lamp: Lamp;
  action?: React.ReactNode;
}) {
  return (
    <div
      className="flex items-start justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/80 px-3 py-2.5"
      data-testid={`health-lamp-${lamp.id}`}
    >
      <div className="min-w-0">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-800">
          <LampDot state={lamp.state} />
          {lamp.label}
        </div>
        <p className="mt-0.5 text-xs text-slate-500">{lamp.detail}</p>
      </div>
      {action}
    </div>
  );
}

const RUNBOOK = [
  {
    q: "A new item appeared in Katana — how does it reach Showroom?",
    a: "Every 2 hours the Hub self-heal sync pulls Katana stock and new SKUs automatically. Showroom reads the Hub snapshot (no live Katana call), so Current Inventory stays fresh even if a webhook drops. New items land as Phase 2 (not published to the website).",
  },
  {
    q: "How do I approve a Phase 2 item for the website?",
    a: "Open the Phase 2 & New Products tab, fill MSRP / dims / story, upload swatches or 3D if needed, then promote to Live E-Commerce. The Hub never auto-publishes — website publish is always a deliberate click.",
  },
  {
    q: "How do I upload 3D models or fabric/powder swatches?",
    a: "Use Swatches, Finishes & Add-Ons for FAB-*/PWD-*/DEC-* placeholders, and the 3D media drawer on a listing for .glb/.usdz. Placeholders arrive as placeholder_lowres until a photoshoot upload replaces them.",
  },
  {
    q: "A website order is Held — what do I do?",
    a: "Usually a typoed SKU. Fix the SKU in the catalog/dictionary, then click Re-Verify SKU & Replay Order below (Phase B pre-flight required). Retries are idempotent; paid orders are never deleted. Check the Retry → dry-run / log vs live QBO badge before confirming.",
  },
  {
    q: "An Inngest failure is stuck in the DLQ — what do I do?",
    a: "Open the DLQ Audit section below. Link to Live Orders when a Woo order id is present, Acknowledge to clear stale test noise, or Retry via the idempotent Inngest path after pre-flight. There is no admin redrive route.",
  },
  {
    q: "How do we rotate API keys (Katana / Woo / QuickBooks)?",
    a: "Update the secret in Vercel (or Vault for Katana), then redeploy. For QuickBooks, use Mission Control → Reconnect OAuth. After rotating Katana, click Run Self-Heal Sync Now to prove the new token works.",
  },
];

export type PreflightModalProps = {
  open: boolean;
  summary: MutationPreflightSummary | null;
  selectedDestination: WooTargetEnvironment;
  onDestinationChange: (next: WooTargetEnvironment) => void;
  typedConfirmation: string;
  onTypedConfirmationChange: (next: string) => void;
  /** Catalog push / staging sync enforce host match; order replay skips host lock. */
  requireTargetLock?: boolean;
  /** Restrict destination to Staging only (partner_ecommerce sessions). */
  partnerStagingOnly?: boolean;
  confirmLabel?: string;
  busy?: boolean;
  lockError?: string | null;
  /** Phase E: dry-run vs live QBO clarity for order / DLQ retries. */
  qboRetryModeLabel?: string | null;
  canPostToQboFlag?: boolean | null;
  onCancel: () => void;
  onConfirm: () => void;
};

/** Shared pre-flight modal for catalog push / order replay (no writes until Confirm). */
export function PreflightSummaryModal({
  open,
  summary,
  selectedDestination,
  onDestinationChange,
  typedConfirmation,
  onTypedConfirmationChange,
  requireTargetLock = true,
  partnerStagingOnly = false,
  confirmLabel = "Confirm & Continue",
  busy = false,
  lockError = null,
  qboRetryModeLabel = null,
  canPostToQboFlag = null,
  onCancel,
  onConfirm,
}: PreflightModalProps) {
  if (!open || !summary) return null;

  const effectiveDestination: WooTargetEnvironment =
    partnerStagingOnly && selectedDestination === "Production"
      ? "Staging"
      : selectedDestination;
  const productionNeedsType =
    requireTargetLock && effectiveDestination === "Production";
  const partnerBlockedOnProduction =
    partnerStagingOnly &&
    requireTargetLock &&
    summary.activeEnvironment !== "Staging";
  const lock = partnerBlockedOnProduction
    ? ({
        ok: false as const,
        error:
          "Partner sessions may only push approved catalog updates to Staging (ccpatiodev2). Production pushes are Admin-only.",
        activeEnvironment: summary.activeEnvironment,
        activeHost: summary.activeHost,
      })
    : requireTargetLock
      ? assertSyncTargetLock({
          activeHost: summary.activeHost,
          selectedDestination: effectiveDestination,
          typedEnvironmentConfirmation: typedConfirmation,
        })
      : ({ ok: true as const, activeEnvironment: effectiveDestination, activeHost: summary.activeHost });
  const canConfirm = lock.ok && !busy;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[2px]"
      data-testid="preflight-summary-modal"
      role="dialog"
      aria-modal="true"
      aria-label={summary.title}
    >
      <div className="w-full max-w-lg overflow-hidden rounded-2xl border border-[#CBD5E1] bg-white shadow-2xl">
        <header className="flex items-start justify-between gap-3 border-b border-[#CBD5E1] bg-[#F1F5F9] px-4 py-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">{summary.title}</h2>
            <p className="mt-0.5 text-[12px] text-slate-500">
              Review the affected set before any Hub write or Inngest emit.
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
            aria-label="Cancel pre-flight"
            data-testid="preflight-cancel-x"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="space-y-3 px-4 py-4 text-sm text-slate-800">
          <p data-testid="preflight-affected-count">
            <span className="font-semibold">{summary.affectedCount}</span> item
            {summary.affectedCount === 1 ? "" : "s"} affected
          </p>
          {summary.sampleIds.length > 0 ? (
            <div data-testid="preflight-sample-ids">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                Sample IDs
              </p>
              <p className="mt-1 font-mono text-[11px] text-slate-700">
                {summary.sampleIds.join(", ")}
              </p>
            </div>
          ) : null}
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              Destinations
            </p>
            <ul className="mt-1 list-disc pl-4 text-xs text-slate-700">
              {summary.destinations.map((d) => (
                <li key={d}>{d}</li>
              ))}
            </ul>
          </div>
          <p
            className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-950"
            data-testid="preflight-idempotency-note"
          >
            {summary.idempotencyNote}
          </p>
          <p
            className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700"
            data-testid="preflight-rollback-note"
          >
            {summary.rollbackNote}
          </p>
          {qboRetryModeLabel ? (
            <p
              className={`rounded-lg px-3 py-2 text-xs ${
                canPostToQboFlag
                  ? "border border-emerald-200 bg-emerald-50 text-emerald-950"
                  : "border border-amber-200 bg-amber-50 text-amber-950"
              }`}
              data-testid="preflight-qbo-mode-note"
              data-can-post-to-qbo={canPostToQboFlag ? "true" : "false"}
            >
              {canPostToQboFlag
                ? "Live QBO posting (canPostToQbo=true). "
                : "Dry-run / log mode (canPostToQbo=false). "}
              {qboRetryModeLabel}
            </p>
          ) : null}

          {requireTargetLock ? (
            <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              Push destination (must match badge host)
              <select
                data-testid="preflight-destination-select"
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-semibold text-slate-900"
                value={effectiveDestination}
                onChange={(e) =>
                  onDestinationChange(e.target.value as WooTargetEnvironment)
                }
              >
                <option value="Staging">Staging</option>
                {!partnerStagingOnly ? (
                  <option value="Production">Production</option>
                ) : null}
              </select>
            </label>
          ) : null}

          {productionNeedsType ? (
            <label className="block text-[10px] font-semibold uppercase tracking-wide text-rose-700">
              Type <span className="font-mono">Production</span> to confirm
              <input
                data-testid="preflight-typed-confirmation"
                className="mt-1 w-full rounded-lg border border-rose-300 bg-white px-2.5 py-2 font-mono text-xs text-slate-900"
                value={typedConfirmation}
                onChange={(e) => onTypedConfirmationChange(e.target.value)}
                placeholder="Production"
                autoComplete="off"
              />
            </label>
          ) : null}

          {!lock.ok || lockError ? (
            <p
              className="rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-800"
              data-testid="preflight-lock-error"
            >
              {lockError || (!lock.ok ? lock.error : "Push blocked.")}
            </p>
          ) : null}
        </div>

        <footer className="flex justify-end gap-2 border-t border-slate-200 px-4 py-3">
          <button
            type="button"
            data-testid="preflight-cancel"
            onClick={onCancel}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700"
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="preflight-confirm"
            disabled={!canConfirm}
            onClick={onConfirm}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            {confirmLabel}
          </button>
        </footer>
      </div>
    </div>
  );
}

export default function SystemHealthDrawer({
  open,
  onClose,
  embedToken = null,
}: {
  open: boolean;
  onClose: () => void;
  /** GHL iframe cookie-less auth — forward into DLQ list/resolve/retry. */
  embedToken?: string | null;
}) {
  const [pending, startTransition] = useTransition();
  const [snapshot, setSnapshot] = useState<SystemHealthSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [dlqRows, setDlqRows] = useState<DlqOpenRow[]>([]);
  const [dlqRetryModeLabel, setDlqRetryModeLabel] = useState<string | null>(null);
  const [dlqCanPostToQbo, setDlqCanPostToQbo] = useState(false);
  const [replayTarget, setReplayTarget] = useState<{
    id: number;
    externalId: string;
  } | null>(null);
  const [dlqRetryTarget, setDlqRetryTarget] = useState<DlqOpenRow | null>(null);
  const [preflightSummary, setPreflightSummary] =
    useState<MutationPreflightSummary | null>(null);
  const [preflightCanPostToQbo, setPreflightCanPostToQbo] = useState<boolean | null>(
    null,
  );
  const [preflightQboModeLabel, setPreflightQboModeLabel] = useState<string | null>(
    null,
  );
  const [destination, setDestination] = useState<WooTargetEnvironment>("Staging");
  const [typedConfirmation, setTypedConfirmation] = useState("");

  function reload() {
    startTransition(async () => {
      const [result, dlq] = await Promise.all([
        getSystemHealthAction(embedToken),
        listOpenDlqEventsAction(embedToken),
      ]);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setError(null);
      setSnapshot(result.snapshot);
      if (dlq.ok) {
        setDlqRows(dlq.rows);
        setDlqRetryModeLabel(dlq.retryModeLabel);
        setDlqCanPostToQbo(dlq.canPostToQbo);
      }
    });
  }

  useEffect(() => {
    if (open) reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function openReplayPreflight(row: { id: number; externalId: string }) {
    setDlqRetryTarget(null);
    startTransition(async () => {
      const preflight = await getMutationPreflightAction({
        kind: "order_replay",
        affectedCount: 1,
        sampleIds: [row.externalId],
        destinations: ["Hub order ledger · Woo held-order replay (idempotent)"],
      });
      const summary = preflight.ok
        ? preflight.summary
        : buildMutationPreflightSummary({
            kind: "order_replay",
            affectedCount: 1,
            sampleIds: [row.externalId],
            destinations: ["Hub order ledger · Woo held-order replay (idempotent)"],
            activeHost: null,
          });
      setReplayTarget(row);
      setPreflightSummary(summary);
      setPreflightCanPostToQbo(preflight.ok ? preflight.canPostToQbo : null);
      setPreflightQboModeLabel(preflight.ok ? preflight.retryModeLabel : null);
      setDestination("Staging");
      setTypedConfirmation("");
    });
  }

  function openDlqRetryPreflight(row: DlqOpenRow) {
    setReplayTarget(null);
    startTransition(async () => {
      const sample = row.wooOrderId ? `WOO-${row.wooOrderId}` : row.eventName;
      const preflight = await getMutationPreflightAction({
        kind: "order_replay",
        affectedCount: 1,
        sampleIds: [sample],
        destinations: [
          "Inngest idempotent re-queue (no admin redrive route)",
          `Function ${row.functionId}`,
        ],
      });
      const summary = preflight.ok
        ? preflight.summary
        : buildMutationPreflightSummary({
            kind: "order_replay",
            affectedCount: 1,
            sampleIds: [sample],
            destinations: ["Inngest idempotent re-queue (no admin redrive route)"],
            activeHost: null,
          });
      setDlqRetryTarget(row);
      setPreflightSummary(summary);
      setPreflightCanPostToQbo(
        preflight.ok ? preflight.canPostToQbo : dlqCanPostToQbo,
      );
      setPreflightQboModeLabel(
        preflight.ok ? preflight.retryModeLabel : dlqRetryModeLabel,
      );
      setDestination("Staging");
      setTypedConfirmation("");
    });
  }

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-900/40 backdrop-blur-[2px]"
      data-testid="system-health-drawer"
      role="dialog"
      aria-label="System Health, Held Orders & Admin Runbook"
    >
      <button
        type="button"
        className="flex-1 cursor-default"
        aria-label="Close system health drawer"
        onClick={onClose}
      />
      <aside className="flex h-full w-full max-w-lg flex-col bg-white shadow-2xl">
        <header className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-sky-600" />
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                System Health, Held Orders &amp; Admin Runbook
              </h2>
              <p className="text-[11px] text-slate-500">
                {snapshot?.overall ?? "Loading…"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4">
          {error && (
            <p className="rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">{error}</p>
          )}
          {toast && (
            <p className="rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-800">{toast}</p>
          )}
          {pending && !snapshot ? (
            <div className="flex items-center gap-2 text-sm text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading health…
            </div>
          ) : snapshot ? (
            <>
              <section className="space-y-2" data-testid="health-lamps">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Live lamps
                </h3>
                <LampRow
                  lamp={snapshot.katanaSyncAge}
                  action={
                    <button
                      type="button"
                      data-testid="run-self-heal-btn"
                      disabled={pending}
                      onClick={() => {
                        startTransition(async () => {
                          const result = await requestKatanaSelfHealAction();
                          setToast(
                            result.ok
                              ? "Self-heal sync queued — inventory refreshes within a few minutes."
                              : result.error,
                          );
                          reload();
                        });
                      }}
                      className="shrink-0 inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1.5 text-[11px] font-semibold text-white disabled:opacity-60"
                    >
                      <RefreshCw className="h-3 w-3" />
                      Run Self-Heal Sync Now
                    </button>
                  }
                />
                <LampRow lamp={snapshot.wooWebhook} />
                <LampRow lamp={snapshot.qbo} />
                <LampRow lamp={snapshot.heldOrders} />
              </section>

              <section data-testid="held-orders-replay">
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                  1-Click Held Order Replay
                </h3>
                <p
                  data-testid="held-orders-qbo-mode-hint"
                  className="mb-2 text-[11px] text-slate-500"
                >
                  {dlqRetryModeLabel ??
                    "Replay uses Phase B pre-flight. Dry-run vs live QBO follows canPostToQbo."}
                </p>
                {snapshot.heldOrderRows.length === 0 ? (
                  <p className="text-xs text-slate-500">No held Woo orders right now.</p>
                ) : (
                  <ul className="space-y-2">
                    {snapshot.heldOrderRows.map((row) => (
                      <li
                        key={row.id}
                        className="rounded-xl border border-slate-200 bg-white px-3 py-2.5"
                        data-testid={`held-order-${row.id}`}
                      >
                        <div className="font-mono text-xs font-semibold text-slate-800">
                          {row.externalId}
                        </div>
                        <p className="mt-1 text-xs text-slate-600">{row.reason}</p>
                        <a
                          href={`/embed/orders?wooOrderId=${encodeURIComponent(
                            row.externalId.replace(/^WOO-/i, ""),
                          )}`}
                          className="mt-1 inline-block text-[11px] font-medium text-sky-800 underline underline-offset-2"
                          data-testid={`held-order-live-link-${row.id}`}
                        >
                          Open in Live Orders
                        </a>
                        <button
                          type="button"
                          disabled={pending || row.status !== "pending_review"}
                          onClick={() => openReplayPreflight(row)}
                          className="mt-2 block rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] font-semibold text-amber-900 disabled:opacity-50"
                        >
                          Re-Verify SKU &amp; Replay Order
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section data-testid="dlq-audit-surface">
                <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-400">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  DLQ Audit (acknowledge / retry)
                </h3>
                <p className="mb-2 text-[11px] text-slate-500">
                  Open Inngest failures from <span className="font-mono">dlq_events</span>.
                  Acknowledge clears the row; Retry re-queues the original event through the
                  idempotent path. No admin redrive endpoint.
                </p>
                {dlqRows.length === 0 ? (
                  <p className="text-xs text-slate-500" data-testid="dlq-audit-empty">
                    No open DLQ events.
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {dlqRows.map((row) => (
                      <li
                        key={row.id}
                        className="rounded-xl border border-slate-200 bg-white px-3 py-2.5"
                        data-testid={`dlq-row-${row.id}`}
                      >
                        <div className="font-mono text-[11px] font-semibold text-slate-800">
                          {row.functionId}
                        </div>
                        <p className="mt-0.5 text-[11px] text-slate-500">{row.eventName}</p>
                        <p className="mt-1 text-xs text-rose-800 line-clamp-2">
                          {row.errorMessage}
                        </p>
                        {row.wooOrderId && row.liveOrdersHref ? (
                          <a
                            href={row.liveOrdersHref}
                            className="mt-1 inline-block text-[11px] font-medium text-sky-800 underline underline-offset-2"
                            data-testid={`dlq-order-link-${row.id}`}
                          >
                            Order context · WOO-#{row.wooOrderId}
                          </a>
                        ) : (
                          <p className="mt-1 text-[11px] text-slate-400">
                            No Woo order id on this event payload.
                          </p>
                        )}
                        <div className="mt-2 flex flex-wrap gap-2">
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() => openDlqRetryPreflight(row)}
                            className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] font-semibold text-amber-950 disabled:opacity-50"
                            data-testid={`dlq-retry-${row.id}`}
                          >
                            Retry (pre-flight)
                          </button>
                          <button
                            type="button"
                            disabled={pending}
                            onClick={() => {
                              startTransition(async () => {
                                const result = await resolveDlqEventAction(
                                  row.id,
                                  embedToken,
                                );
                                setToast(
                                  result.ok
                                    ? "DLQ event acknowledged / resolved."
                                    : result.error,
                                );
                                reload();
                              });
                            }}
                            className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-[11px] font-semibold text-slate-800 disabled:opacity-50"
                            data-testid={`dlq-ack-${row.id}`}
                          >
                            Acknowledge
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section data-testid="baton-pass-runbook">
                <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-400">
                  <BookOpen className="h-3.5 w-3.5" />
                  Pass-the-Baton Operator Guide
                </h3>
                <dl className="space-y-3">
                  {RUNBOOK.map((item) => (
                    <div key={item.q} className="rounded-xl border border-slate-100 bg-slate-50/70 px-3 py-2">
                      <dt className="text-xs font-semibold text-slate-800">{item.q}</dt>
                      <dd className="mt-1 text-xs leading-relaxed text-slate-600">{item.a}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            </>
          ) : null}
        </div>
      </aside>

      <PreflightSummaryModal
        open={Boolean((replayTarget || dlqRetryTarget) && preflightSummary)}
        summary={preflightSummary}
        selectedDestination={destination}
        onDestinationChange={setDestination}
        typedConfirmation={typedConfirmation}
        onTypedConfirmationChange={setTypedConfirmation}
        requireTargetLock={false}
        confirmLabel={dlqRetryTarget ? "Confirm DLQ Retry" : "Confirm Replay"}
        busy={pending}
        qboRetryModeLabel={preflightQboModeLabel}
        canPostToQboFlag={preflightCanPostToQbo}
        onCancel={() => {
          setReplayTarget(null);
          setDlqRetryTarget(null);
          setPreflightSummary(null);
          setPreflightCanPostToQbo(null);
          setPreflightQboModeLabel(null);
        }}
        onConfirm={() => {
          if (dlqRetryTarget) {
            startTransition(async () => {
              const result = await retryDlqEventAction(dlqRetryTarget.id, {
                confirmPreflight: true,
                embedToken,
              });
              setToast(result.ok ? result.message : result.error);
              setDlqRetryTarget(null);
              setPreflightSummary(null);
              setPreflightCanPostToQbo(null);
              setPreflightQboModeLabel(null);
              reload();
            });
            return;
          }
          if (!replayTarget) return;
          startTransition(async () => {
            const result = await replayHeldWooOrderAction(replayTarget.id, {
              confirmPreflight: true,
            });
            setToast(result.ok ? result.message : result.error);
            setReplayTarget(null);
            setPreflightSummary(null);
            setPreflightCanPostToQbo(null);
            setPreflightQboModeLabel(null);
            reload();
          });
        }}
      />
    </div>
  );
}

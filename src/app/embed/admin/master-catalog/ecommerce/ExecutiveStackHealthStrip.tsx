"use client";

import { useCallback, useEffect, useState } from "react";
import { X } from "lucide-react";
import { useEmbedSession } from "@/components/embed/EmbedSessionProvider";
import {
  buildWooDiagnosticReportAction,
  getEnvGuardrailsBadgeAction,
  getExecutiveStackHealthAction,
  resetKatanaBucketAndSyncAction,
  runKatanaSyncNowAction,
  testWooConnectionAction,
} from "../actions";
import {
  probeFailedStackLayers,
  type StackLayerPill,
  type StackLampStatus,
} from "@/server/ecommerce/executive-stack-health";
import {
  QBO_OAUTH_COMPLETE_MESSAGE_TYPE,
  QBO_OAUTH_RESULT_MESSAGE_TYPE,
} from "@/server/integrations/qbo/oauth";
import type { WooTargetEnvironment } from "@/server/pipeline/ledger-mode";

const LAMP_CLASS: Record<StackLampStatus, string> = {
  Healthy: "bg-emerald-50 text-emerald-900 border border-emerald-300",
  Degraded: "bg-amber-50 text-amber-950 border border-amber-300",
  "Action Required": "bg-rose-50 text-rose-900 border border-rose-300",
};

const LAMP_DOT: Record<StackLampStatus, string> = {
  Healthy: "bg-emerald-500",
  Degraded: "bg-amber-500",
  "Action Required": "bg-rose-500",
};

type Props = {
  onToast: (msg: string) => void;
  onLayerClick?: (layerId: StackLayerPill["id"]) => void;
  initialLayers?: StackLayerPill[] | null;
  onDrawerAction?: (
    layerId: StackLayerPill["id"],
    actionId: string,
  ) => void | Promise<void>;
  drawerExtras?: React.ReactNode;
};

function laneModeLabel(mode: string): string {
  const normalized = mode.trim().toLowerCase();
  if (normalized === "live") return "live";
  if (normalized === "log") return "log";
  return mode || "log";
}

function probeStatusFromDetail(detail: string): string | null {
  const text = detail.trim();
  if (!text) return null;
  if (/not configured/i.test(text)) return "Not configured";
  if (/probe failed/i.test(text)) return "Probe Failed";
  const http = text.match(/\bHTTP\s+(\d{3})\b/i);
  if (http) return `HTTP ${http[1]}`;
  if (/\b500\b/.test(text) && /error|fail|critical/i.test(text)) return "HTTP 500";
  return null;
}

export default function ExecutiveStackHealthStrip({
  onToast,
  onLayerClick,
  initialLayers = null,
  onDrawerAction,
  drawerExtras,
}: Props) {
  const { embedToken } = useEmbedSession();
  const [layers, setLayers] = useState<StackLayerPill[]>(
    () => initialLayers ?? probeFailedStackLayers("Checking live stack…"),
  );
  const [loading, setLoading] = useState(!initialLayers?.length);
  const [busy, setBusy] = useState<string | null>(null);
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [openLayer, setOpenLayer] = useState<StackLayerPill["id"] | null>(null);
  const [envBadge, setEnvBadge] = useState<{
    hubEnvironment: string;
    wooActiveHost: string | null;
    wooTargetEnvironment: WooTargetEnvironment;
    downstreamMutationsRaw: string;
    wooLedgerMode: string;
    qboLedgerMode: string;
    cloverLedgerMode: string;
  } | null>(null);

  const refresh = useCallback(async (force = false) => {
    setLoading(true);
    try {
      const [res, badgeRes] = await Promise.all([
        getExecutiveStackHealthAction(
          embedToken,
          force ? { force: true } : undefined,
        ),
        getEnvGuardrailsBadgeAction(embedToken),
      ]);
      if (res.ok) {
        setLayers(res.health.layers);
      } else {
        onToast(res.error);
        setLayers(probeFailedStackLayers());
      }
      if (badgeRes.ok) {
        setEnvBadge({
          hubEnvironment: badgeRes.badge.hubEnvironment,
          wooActiveHost: badgeRes.badge.wooActiveHost,
          wooTargetEnvironment: badgeRes.badge.wooTargetEnvironment,
          downstreamMutationsRaw: badgeRes.badge.downstreamMutationsRaw,
          wooLedgerMode: badgeRes.badge.wooLedgerMode,
          qboLedgerMode: badgeRes.badge.qboLedgerMode,
          cloverLedgerMode: badgeRes.badge.cloverLedgerMode,
        });
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Stack health probe failed");
      setLayers(probeFailedStackLayers());
    } finally {
      setLoading(false);
    }
  }, [embedToken, onToast]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    function onMessage(event: MessageEvent) {
      const data = event.data as { type?: string; ok?: boolean } | null;
      if (
        !data ||
        (data.type !== QBO_OAUTH_RESULT_MESSAGE_TYPE &&
          data.type !== QBO_OAUTH_COMPLETE_MESSAGE_TYPE)
      ) {
        return;
      }
      onToast(
        data.ok !== false
          ? "QuickBooks Online Connected — refreshing stack…"
          : "QuickBooks reconnect failed — check credentials",
      );
      void refresh();
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [onToast, refresh]);

  useEffect(() => {
    if (!openLayer) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpenLayer(null);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openLayer]);

  function toggleDrawer(id: StackLayerPill["id"]) {
    const next = openLayer === id ? null : id;
    setOpenLayer(next);
    if (next) onLayerClick?.(next);
  }

  const selectedLayer = layers.find((l) => l.id === openLayer) ?? null;
  const selectedProbeStatus = selectedLayer
    ? probeStatusFromDetail(selectedLayer.detail)
    : null;

  /* ── Internal action handlers (existing wired actions) ── */
  async function runAction(layerId: StackLayerPill["id"], actionId: string) {
    setBusy(`${layerId}-${actionId}`);
    const syncingKatana =
      actionId === "katana_sync_now" || actionId === "katana_reset_bucket_sync";
    if (syncingKatana) setBusyLabel("Syncing live Katana inventory…");
    try {
      if (actionId === "katana_sync_now") {
        const res = await runKatanaSyncNowAction();
        onToast(
          res.ok
            ? `Synced ${res.syncedItemsCount} Katana items · just now`
            : res.error,
        );
        if (res.ok) await refresh();
      } else if (actionId === "katana_reset_bucket_sync") {
        const res = await resetKatanaBucketAndSyncAction();
        onToast(
          res.ok
            ? `Bucket reset · synced ${res.syncedItemsCount} Katana items · just now`
            : res.error,
        );
        if (res.ok) await refresh();
      } else if (actionId === "qbo_reconnect") {
        const embedKey =
          typeof window !== "undefined"
            ? new URLSearchParams(window.location.search).get("key")
            : null;
        const connectUrl = embedKey
          ? `/api/auth/qbo/connect?key=${encodeURIComponent(embedKey)}`
          : "/api/auth/qbo/connect";
        window.open(connectUrl, "ccpatio_qbo_oauth", "popup,width=680,height=780");
      } else if (actionId === "layer_recheck" || actionId === "layer_reprobe") {
        onToast("Re-checking live connections…");
        await refresh(true);
      } else if (actionId === "woo_retest") {
        const res = await testWooConnectionAction();
        onToast(res.ok ? `Connected to ${res.host}` : res.reason);
        await refresh(true);
      } else if (actionId === "woo_copy_diagnostic") {
        const res = await buildWooDiagnosticReportAction();
        if (!res.ok) {
          onToast(res.error);
        } else {
          try {
            await navigator.clipboard.writeText(res.report);
            onToast("Woo diagnostic copied for PrimeView");
          } catch {
            onToast("Could not copy — select diagnostic from toast log");
          }
        }
      } else if (onDrawerAction) {
        await onDrawerAction(layerId, actionId);
        // DLQ resolve/archive + QBO verify + re-check must refresh the pill strip in place.
        if (
          actionId.startsWith("dlq_") ||
          actionId === "layer_reprobe" ||
          actionId === "layer_recheck" ||
          actionId === "qbo_verify_token" ||
          actionId === "qbo_verify_credentials_pair"
        ) {
          await refresh(true);
        }
      }
    } finally {
      setBusy(null);
      setBusyLabel(null);
    }
  }

  return (
    <div className="mb-4">
      {envBadge ? (
        <div
          className="mb-2 space-y-1.5"
          data-testid="stack-env-guardrails-badge"
        >
          <div className="flex flex-wrap gap-1.5">
            <span className="rounded-full border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-800">
              Hub · {envBadge.hubEnvironment}
            </span>
            <span
              className="rounded-full border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-800"
              data-woo-environment={envBadge.wooTargetEnvironment}
            >
              Woo · {envBadge.wooTargetEnvironment}
              {envBadge.wooActiveHost ? ` · ${envBadge.wooActiveHost}` : ""}
            </span>
            <span
              className="rounded-full border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-800"
              data-testid="lane-mode-downstream"
            >
              Downstream mutations ·{" "}
              {envBadge.downstreamMutationsRaw === "true" ? "on" : "off"}
            </span>
            <span
              className="rounded-full border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-800"
              data-testid="lane-mode-woo-ledger"
            >
              Woo ledger · {laneModeLabel(envBadge.wooLedgerMode)}
            </span>
            <span
              className="rounded-full border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-800"
              data-testid="lane-mode-qbo-ledger"
            >
              QBO ledger · {laneModeLabel(envBadge.qboLedgerMode)}
            </span>
            <span
              className="rounded-full border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-800"
              data-testid="lane-mode-clover-ledger"
            >
              Clover ledger · {laneModeLabel(envBadge.cloverLedgerMode)}
            </span>
          </div>
          <p className="text-[10px] text-slate-500">
            Lane modes above are configured write policy (`log` / `live`). Live
            connection health is shown on each stack pill (Not configured / Probe
            Failed / HTTP status) — not mixed into lane chips.
          </p>
          <details
            className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2"
            data-testid="stack-technical-details"
          >
            <summary className="cursor-pointer text-[10px] font-semibold uppercase tracking-wide text-slate-700">
              Technical Details
            </summary>
            <dl className="mt-2 space-y-1 font-mono text-[10px] text-slate-700">
              <div className="flex flex-wrap gap-x-2">
                <dt className="text-slate-500">DOWNSTREAM_MUTATIONS</dt>
                <dd>{envBadge.downstreamMutationsRaw || "(empty)"}</dd>
              </div>
              <div className="flex flex-wrap gap-x-2">
                <dt className="text-slate-500">WOO_LEDGER_MODE</dt>
                <dd>{envBadge.wooLedgerMode}</dd>
              </div>
              <div className="flex flex-wrap gap-x-2">
                <dt className="text-slate-500">QBO_LEDGER_MODE</dt>
                <dd>{envBadge.qboLedgerMode}</dd>
              </div>
              <div className="flex flex-wrap gap-x-2">
                <dt className="text-slate-500">CLOVER_LEDGER_MODE</dt>
                <dd>{envBadge.cloverLedgerMode}</dd>
              </div>
            </dl>
          </details>
        </div>
      ) : null}
      {/* ───── Compact pill bar ───── */}
      <div
        className="flex flex-nowrap gap-1.5 overflow-x-auto pb-1"
        data-testid="executive-stack-health-strip"
        data-collapsed-height="true"
        data-probing={loading ? "true" : "false"}
        style={{ maxHeight: openLayer ? undefined : 120 }}
      >
        {layers.map((layer) => {
          const probe = probeStatusFromDetail(layer.detail);
          return (
            <button
              key={layer.id}
              type="button"
              data-testid={`stack-layer-${layer.id}`}
              data-layer-status={layer.status}
              data-probe-status={probe ?? undefined}
              data-fedex-reason={
                layer.id === "fedex" ? layer.errorSnippet ?? undefined : undefined
              }
              title={layer.detail}
              onClick={() => toggleDrawer(layer.id)}
              className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1.5 text-[11px] font-semibold transition hover:brightness-95 ${LAMP_CLASS[layer.status]} ${
                openLayer === layer.id ? "ring-2 ring-slate-400" : ""
              }`}
            >
              <span
                className={`inline-block h-2 w-2 shrink-0 rounded-full ${LAMP_DOT[layer.status]}`}
                aria-hidden="true"
              />
              <span className="leading-tight">
                {layer.label}
                {probe ? (
                  <span className="ml-1 font-medium opacity-80">· {probe}</span>
                ) : null}
                {loading ? " …" : ""}
              </span>
            </button>
          );
        })}
      </div>

      {/* ───── Diagnostic drawer (Metal-White) ───── */}
      {selectedLayer && (
        <div
          data-testid="stack-diagnostic-drawer"
          className="mt-2 rounded-xl border border-slate-300 bg-white px-4 py-3 shadow-sm"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h3 className="text-sm font-bold text-slate-900">
                {selectedLayer.label}
                <span
                  className={`ml-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${LAMP_CLASS[selectedLayer.status]}`}
                >
                  <span
                    className={`inline-block h-1.5 w-1.5 rounded-full ${LAMP_DOT[selectedLayer.status]}`}
                  />
                  {selectedLayer.status}
                </span>
                {selectedProbeStatus ? (
                  <span
                    className="ml-2 inline-flex items-center rounded-full border border-slate-300 bg-slate-50 px-2 py-0.5 text-[10px] font-semibold text-slate-800"
                    data-testid="stack-probe-status-chip"
                  >
                    Probe · {selectedProbeStatus}
                  </span>
                ) : null}
              </h3>
              <p className="mt-1 text-xs text-slate-700">{selectedLayer.detail}</p>
              {busyLabel && openLayer === selectedLayer.id ? (
                <p
                  className="mt-2 flex items-center gap-2 text-xs text-amber-950"
                  data-testid="katana-sync-spinner"
                >
                  <span
                    className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-amber-300 border-t-amber-700"
                    aria-hidden="true"
                  />
                  {busyLabel}
                </p>
              ) : null}
            </div>
            <button
              type="button"
              data-testid="stack-drawer-close"
              onClick={() => setOpenLayer(null)}
              className="rounded p-1.5 text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
              aria-label="Close drawer"
            >
              <X size={16} strokeWidth={2.25} />
            </button>
          </div>

          {selectedLayer.errorSnippet && selectedLayer.id === "woocommerce" ? (
            <details className="mt-2 rounded-md border border-slate-300 bg-slate-50 px-3 py-2">
              <summary className="cursor-pointer text-[10px] font-semibold uppercase tracking-wide text-slate-700">
                Technical Details
              </summary>
              <pre className="mt-2 max-h-32 overflow-auto font-mono text-[10px] leading-relaxed text-rose-900 whitespace-pre-wrap break-all">
                {selectedLayer.errorSnippet}
              </pre>
            </details>
          ) : selectedLayer.errorSnippet ? (
            <details className="mt-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-2">
              <summary className="cursor-pointer text-[10px] font-semibold uppercase tracking-wide text-slate-700">
                Technical Details
              </summary>
              <pre className="mt-2 max-h-24 overflow-auto font-mono text-[10px] leading-relaxed text-rose-900 whitespace-pre-wrap break-all">
                {selectedLayer.errorSnippet}
              </pre>
            </details>
          ) : null}

          {selectedLayer.actions?.length ? (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {selectedLayer.actions.map((a, idx) => {
                const isBusy = busy === `${selectedLayer.id}-${a.id}`;
                const isDisabled = Boolean(a.disabled) || isBusy;
                const label = isBusy
                  ? syncingLabel(a.id, a.label, busyLabel)
                  : a.label;
                return (
                  <button
                    key={a.id}
                    type="button"
                    data-testid={`stack-action-${selectedLayer.id}-${a.id}`}
                    data-disabled={a.disabled ? "true" : "false"}
                    disabled={isDisabled}
                    title={a.label}
                    aria-label={a.label}
                    aria-disabled={isDisabled}
                    onClick={() => {
                      if (a.disabled) return;
                      void runAction(selectedLayer.id, a.id);
                    }}
                    className={
                      idx === 0
                        ? "inline-flex min-w-[4.5rem] items-center justify-center gap-1.5 rounded-md bg-slate-900 px-2.5 py-1 text-[10px] font-semibold normal-case tracking-normal text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
                        : "inline-flex min-w-[4.5rem] items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[10px] font-semibold normal-case tracking-normal text-slate-800 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
                    }
                  >
                    {isBusy ? (
                      <span
                        className="inline-block h-2.5 w-2.5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent"
                        aria-hidden="true"
                      />
                    ) : null}
                    {label}
                  </button>
                );
              })}
            </div>
          ) : null}

          {/* Render drawerExtras when inngest DLQ layer is open */}
          {openLayer === "inngest_dlq" && drawerExtras ? (
            <div className="mt-3 border-t border-slate-200 pt-3">{drawerExtras}</div>
          ) : null}
        </div>
      )}
    </div>
  );
}

/** Keep the action readable while busy — never replace the label with a bare "…". */
function syncingLabel(
  actionId: string,
  actionLabel: string,
  busyLabel: string | null,
): string {
  if (
    (actionId === "katana_sync_now" || actionId === "katana_reset_bucket_sync") &&
    busyLabel
  ) {
    return busyLabel;
  }
  const base = actionLabel.trim() || "Working";
  return base.endsWith("…") ? base : `${base}…`;
}

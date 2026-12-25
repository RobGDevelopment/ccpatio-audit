"use client";

/**
 * Phase 8 — Live System Pulse bar for the desktop catalog.
 *
 * Replaces the permanent environment / ledger pill strip with: a breathing live dot, the active
 * store target, a live catalog readiness meter computed from the loaded catalog, and one
 * "System Status" chip that opens the full environment & ledger pills on demand. Primary daily
 * tools sit on the right; utilities (Stack Health, Activity Log, user badge) sit in a calm
 * cluster beside them.
 */
import { useEffect, useState, type ReactNode } from "react";
import {
  BreathingDot,
  SystemStatusChip,
  useEmbedSystemStatus,
} from "@/components/embed/EmbedSystemStatus";
import { formatReadinessMeter, type CatalogReadinessMeter } from "@/lib/catalog/cascading-explorer";

export type HubSystemPulseProps = {
  meter: CatalogReadinessMeter;
  loading: boolean;
  publishingLive: boolean;
  /** Used when the page is not inside the /embed layout (no layout store label). */
  fallbackStoreLabel?: string | null;
  primaryActions?: ReactNode;
  utilityActions?: ReactNode;
};

function pct(part: number, total: number): number {
  return total > 0 ? Math.round((part / total) * 100) : 0;
}

export default function HubSystemPulse({
  meter,
  loading,
  publishingLive,
  fallbackStoreLabel = null,
  primaryActions,
  utilityActions,
}: HubSystemPulseProps) {
  const ctx = useEmbedSystemStatus();
  const register = ctx?.registerPulse;
  useEffect(() => (register ? register() : undefined), [register]);
  const [localExpanded, setLocalExpanded] = useState(false);
  const expanded = ctx ? ctx.expanded : localExpanded;
  const toggle = () => (ctx ? ctx.setExpanded(!ctx.expanded) : setLocalExpanded((v) => !v));
  const storeLabel = ctx?.storeTargetLabel ?? fallbackStoreLabel ?? "Store · checking…";
  const tone = publishingLive || ctx?.storeEnvironment === "Production" ? "amber" : "emerald";
  const meterText = loading && meter.total === 0 ? "Reading the catalog…" : formatReadinessMeter(meter);

  return (
    <div data-testid="hub-system-pulse-wrap">
      <section
        className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-[#CBD5E1] bg-gradient-to-r from-white via-[#FBFAF6] to-[#F3F2EE] px-5 py-2 max-md:px-3"
        data-testid="hub-system-pulse"
        aria-label="System pulse"
      >
        <div className="flex min-w-0 items-center gap-2">
          <BreathingDot
            tone={tone}
            label={publishingLive ? "Website publishing is live" : "CC Patio Hub is online, website publishing is in Practice"}
          />
          <div className="min-w-0 leading-tight">
            <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-500">CC Patio Hub · Live</p>
            <p className="truncate text-[11px] font-semibold text-slate-800" data-testid="hub-system-pulse-store">
              {storeLabel}
              <span className="font-normal text-slate-500">
                {publishingLive ? " · publishing live" : " · publishing in Practice"}
              </span>
            </p>
          </div>
        </div>

        <div className="flex min-w-[220px] flex-1 flex-col gap-1" data-testid="hub-readiness-meter" aria-live="polite">
          <p className="text-[11px] font-semibold text-slate-800">{meterText}</p>
          <div
            className="flex h-1.5 w-full max-w-md overflow-hidden rounded-full bg-slate-200"
            role="img"
            aria-label={`${pct(meter.live, meter.total)}% live, ${pct(meter.readyForSearchAndAi, meter.total)}% ready for search and AI`}
          >
            <span className="h-full bg-emerald-500" style={{ width: `${pct(meter.readyForSearchAndAi, meter.total)}%` }} />
            <span
              className="h-full bg-emerald-300"
              style={{ width: `${Math.max(0, pct(meter.live, meter.total) - pct(meter.readyForSearchAndAi, meter.total))}%` }}
            />
            <span
              className="h-full bg-amber-300"
              style={{ width: `${Math.max(0, pct(meter.miaCertified, meter.total) - pct(meter.live, meter.total))}%` }}
            />
          </div>
        </div>

        <SystemStatusChip expanded={expanded} onToggle={toggle} tone="light" testId="hub-system-status-chip" />

        {primaryActions ? (
          <div className="flex flex-wrap items-center gap-2 max-md:w-full" data-testid="hub-primary-actions">
            {primaryActions}
          </div>
        ) : null}
        <div
          className="flex flex-wrap items-center gap-1.5 border-l border-slate-200 pl-3 max-md:w-full max-md:border-l-0 max-md:pl-0"
          data-testid="hub-utility-cluster"
        >
          {utilityActions}
          {ctx?.userControls ? (
            <div className="rounded-lg bg-[#0d121c] px-2 py-1" data-testid="hub-user-badge">
              {ctx.userControls}
            </div>
          ) : null}
        </div>
      </section>
      {expanded ? (
        <div id="embed-system-status-panel" data-testid="hub-system-status-panel" className="border-b border-slate-800">
          {ctx?.statusPills ?? (
            <p className="bg-[#0d121c] px-3 py-1.5 text-[10px] font-semibold text-slate-300">
              {storeLabel} · website publishing {publishingLive ? "live" : "in Practice (locked)"}
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}

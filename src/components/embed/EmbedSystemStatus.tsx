"use client";

/**
 * Phase 8 — calm System Status for every /embed page.
 *
 * The embed layout used to print six environment / ledger pills on every screen. They now sit
 * behind one "System Status" chip. The server layout renders the pills (they read env on the
 * server) and hands them to this provider as rendered output; a page that has its own System
 * Pulse bar (the Master Catalog) registers itself and shows the chip there instead, so the thin
 * layout strip steps aside on that page.
 */
import { usePathname } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export type EmbedSystemStatusValue = {
  hubEnvironment: string;
  /** "Woo · Staging · host" style label for the active store target. */
  storeTargetLabel: string;
  /** Production | Staging | Unknown. */
  storeEnvironment: string;
  /** Full environment & ledger pills (server-rendered). */
  statusPills: ReactNode;
  /** Signed-in user display name + sign-out (server-rendered; never an email). */
  userControls: ReactNode;
  expanded: boolean;
  setExpanded: (next: boolean) => void;
  /** A page-level System Pulse bar calls this on mount; the returned function unregisters. */
  registerPulse: () => () => void;
  pulseHosts: number;
};

const EmbedSystemStatusContext = createContext<EmbedSystemStatusValue | null>(null);

/** Pages that render their own System Pulse bar (the layout strip steps aside there). */
const PULSE_HOST_PATHS = ["/embed/admin/master-catalog"];

export function EmbedSystemStatusProvider({
  hubEnvironment,
  storeTargetLabel,
  storeEnvironment,
  statusPills,
  userControls,
  children,
}: {
  hubEnvironment: string;
  storeTargetLabel: string;
  storeEnvironment: string;
  statusPills: ReactNode;
  userControls: ReactNode;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const [pulseHosts, setPulseHosts] = useState(0);
  const registerPulse = useCallback(() => {
    setPulseHosts((n) => n + 1);
    return () => setPulseHosts((n) => Math.max(0, n - 1));
  }, []);
  const value = useMemo<EmbedSystemStatusValue>(
    () => ({
      hubEnvironment,
      storeTargetLabel,
      storeEnvironment,
      statusPills,
      userControls,
      expanded,
      setExpanded,
      registerPulse,
      pulseHosts,
    }),
    [hubEnvironment, storeTargetLabel, storeEnvironment, statusPills, userControls, expanded, registerPulse, pulseHosts],
  );
  return <EmbedSystemStatusContext.Provider value={value}>{children}</EmbedSystemStatusContext.Provider>;
}

/** Null outside the /embed layout (e.g. the partner handoff page). */
export function useEmbedSystemStatus(): EmbedSystemStatusValue | null {
  return useContext(EmbedSystemStatusContext);
}

/** Small breathing "live" dot. Colour carries meaning; the animation respects reduced motion. */
export function BreathingDot({ tone, label }: { tone: "emerald" | "amber"; label: string }) {
  return (
    <span className="relative inline-flex h-2.5 w-2.5 shrink-0" role="img" aria-label={label}>
      <span
        className={`hub-breathe absolute inline-flex h-full w-full rounded-full ${tone === "emerald" ? "bg-emerald-400" : "bg-amber-400"}`}
        aria-hidden
      />
      <span
        className={`relative inline-flex h-2.5 w-2.5 rounded-full ${tone === "emerald" ? "bg-emerald-500" : "bg-amber-500"}`}
        aria-hidden
      />
    </span>
  );
}

/** "System Status" chip: expands / collapses the full environment & ledger pills. */
export function SystemStatusChip({
  expanded,
  onToggle,
  tone = "dark",
  testId = "system-status-chip",
}: {
  expanded: boolean;
  onToggle: () => void;
  tone?: "dark" | "light";
  testId?: string;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-expanded={expanded}
      // Only point at the panel while it exists (it is not rendered when collapsed).
      aria-controls={expanded ? "embed-system-status-panel" : undefined}
      onClick={onToggle}
      className={
        tone === "dark"
          ? "inline-flex min-h-7 items-center gap-1 rounded-full border border-slate-600 bg-slate-800/80 px-2.5 py-0.5 text-[10px] font-semibold text-slate-100 hover:border-slate-400 max-md:min-h-11"
          : "inline-flex min-h-7 items-center gap-1 rounded-full border border-slate-300 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 max-md:min-h-11"
      }
    >
      System Status <span aria-hidden>{expanded ? "▴" : "▾"}</span>
    </button>
  );
}

/** Thin layout strip for /embed pages without their own pulse bar. */
export function EmbedSystemStatusStrip() {
  const ctx = useEmbedSystemStatus();
  const pathname = usePathname() ?? "";
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  if (!ctx) return null;
  const pulsePage = PULSE_HOST_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  // On a pulse page the bar lives in the page itself. Before hydration we cannot know whether the
  // page mounted its bar (it may be showing a sign-in gate), so stay out of the way until then.
  if (ctx.pulseHosts > 0 || (pulsePage && !hydrated)) return null;
  return (
    <div className="shrink-0 border-b border-slate-800 bg-[#0d121c]" data-testid="embed-system-status-strip">
      <div className="flex flex-wrap items-center gap-2 px-3 py-1 text-[10px] font-semibold tracking-wide text-slate-300">
        <BreathingDot tone={ctx.storeEnvironment === "Production" ? "amber" : "emerald"} label="CC Patio Hub is online" />
        <span className="text-slate-100">CC Patio Hub · {ctx.hubEnvironment}</span>
        <span className="text-slate-400" data-testid="embed-system-status-store">
          {ctx.storeTargetLabel}
        </span>
        <SystemStatusChip expanded={ctx.expanded} onToggle={() => ctx.setExpanded(!ctx.expanded)} testId="embed-system-status-toggle" />
        <div className="ml-auto flex items-center gap-2">{ctx.userControls}</div>
      </div>
      {ctx.expanded ? <div id="embed-system-status-panel">{ctx.statusPills}</div> : null}
    </div>
  );
}

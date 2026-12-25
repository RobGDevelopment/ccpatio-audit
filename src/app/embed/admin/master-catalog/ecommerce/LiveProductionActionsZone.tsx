"use client";

/**
 * Phase 8 — Sync & Health "Live Production Actions (Requires Confirmation)" zone.
 *
 * High-impact live buttons (Push 32 Swatches & Scales, Push Certified Catalog, Seed Live Arizona
 * QBO GAAP CoA) sit in this separated card, collapsed by default, below the safe read / download
 * / preview tools. Each button asks for an explicit confirm before its existing handler runs; the
 * handlers and their server-side gates (Practice lock, typed preflight, RBAC) are unchanged.
 */
import { useState, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";

/** Plain confirm text for one live action (exported for tests). */
export function liveActionConfirmText(actionLabel: string, effect: string): string {
  return `${actionLabel}\n\n${effect}\n\nThis is a live production action. Continue?`;
}

/**
 * Explicit confirm step before a live handler. Returns false (and the handler must not run) when
 * the person cancels or no browser confirm is available.
 */
export function confirmLiveAction(actionLabel: string, effect: string): boolean {
  if (typeof window === "undefined" || typeof window.confirm !== "function") return false;
  return window.confirm(liveActionConfirmText(actionLabel, effect));
}

export default function LiveProductionActionsZone({
  children,
  defaultOpen = false,
  testId = "sync-live-actions-zone",
}: {
  children: ReactNode;
  defaultOpen?: boolean;
  testId?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const panelId = `${testId}-panel`;
  return (
    <section
      className="rounded-2xl border-2 border-dashed border-rose-300 bg-rose-50/40 p-4"
      data-testid={testId}
      data-open={open ? "true" : "false"}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
        data-testid={`${testId}-toggle`}
        className="flex min-h-11 w-full items-center justify-between gap-3 text-left"
      >
        <span className="flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 text-rose-700" aria-hidden />
          <span>
            <span className="block text-sm font-semibold text-rose-950">Live Production Actions (Requires Confirmation)</span>
            <span className="block text-[11px] text-rose-900/80">
              These write to the live store or the books. Each one asks you to confirm first.
            </span>
          </span>
        </span>
        <span className="rounded-full border border-rose-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-900">
          {open ? "Hide ▴" : "Show ▾"}
        </span>
      </button>
      {open ? (
        <div id={panelId} className="mt-3 flex flex-wrap items-center gap-2 border-t border-rose-200 pt-3">
          {children}
        </div>
      ) : null}
    </section>
  );
}

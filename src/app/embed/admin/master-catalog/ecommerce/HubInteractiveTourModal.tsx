"use client";

/**
 * Phase 8 — "✨ Walk Me Through" interactive guided tour.
 *
 * Seven coach cards (copy in `@/lib/hub/interactive-tour`), each with what the tool does, who
 * uses it, a live status line from the loaded catalog and a "Take Me There" button that opens
 * that workspace or dialog. Keyboard: focus starts on the card, Tab stays inside the dialog,
 * ← / → move between steps, Escape closes. React state only (nothing is stored).
 */
import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import {
  buildTourSteps,
  nextTourIndex,
  TOUR_TITLE,
  type TourDestination,
  type TourStats,
} from "@/lib/hub/interactive-tour";

type Props = {
  open: boolean;
  onClose: () => void;
  stats: TourStats;
  onTakeMeThere: (destination: TourDestination) => void;
};

const TONE_CLASS = {
  good: "border-emerald-200 bg-emerald-50 text-emerald-900",
  attention: "border-amber-200 bg-amber-50 text-amber-950",
  info: "border-sky-200 bg-sky-50 text-sky-900",
} as const;

const TONE_DOT = { good: "bg-emerald-500", attention: "bg-amber-500", info: "bg-sky-500" } as const;

export default function HubInteractiveTourModal({ open, onClose, stats, onTakeMeThere }: Props) {
  const [index, setIndex] = useState(0);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const steps = buildTourSteps(stats);
  const total = steps.length;
  const step = steps[Math.min(index, total - 1)]!;

  useEffect(() => {
    if (!open) return;
    setIndex(0);
    // Return focus to whatever opened the tour (the ✨ Walk Me Through button) when it closes,
    // unless the tour handed focus to a new dialog (Take Me There → Lead-Time Studio).
    const opener = typeof document !== "undefined" ? (document.activeElement as HTMLElement | null) : null;
    return () => {
      const active = typeof document !== "undefined" ? document.activeElement : null;
      if (opener && opener.isConnected && (!active || active === document.body)) opener.focus();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    cardRef.current?.focus();
  }, [open, index]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      if (e.key === "ArrowRight") setIndex((i) => nextTourIndex(i, 1, total));
      if (e.key === "ArrowLeft") setIndex((i) => nextTourIndex(i, -1, total));
      if (e.key === "Tab" && cardRef.current) {
        // Simple focus trap: keep Tab inside the dialog.
        const focusables = Array.from(
          cardRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'),
        );
        if (focusables.length === 0) return;
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey && (active === first || active === cardRef.current)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, total]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end justify-center bg-slate-900/45 p-4 sm:items-center"
      data-testid="hub-interactive-tour"
      role="dialog"
      aria-modal="true"
      aria-labelledby="hub-tour-title"
      aria-describedby="hub-tour-what"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={cardRef}
        tabIndex={-1}
        className="w-full max-w-xl rounded-2xl border border-slate-200 bg-white shadow-2xl outline-none"
        data-testid={`hub-tour-step-${step.number}`}
        data-step={step.id}
      >
        <header className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div className="min-w-0">
            <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-500">
              ✨ {TOUR_TITLE} · Step {step.number} of {total}
            </p>
            <h2 id="hub-tour-title" className="mt-1 text-base font-semibold text-slate-900">
              {step.title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close the tour"
            data-testid="hub-tour-close"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="space-y-3 px-5 py-4">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">What it does</p>
            <p id="hub-tour-what" className="text-sm text-slate-800">
              {step.whatItDoes}
            </p>
          </div>
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Who uses it</p>
            <p className="text-sm text-slate-800">{step.whoUsesIt}</p>
          </div>
          <p
            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-semibold ${TONE_CLASS[step.tone]}`}
            data-testid="hub-tour-status"
            aria-live="polite"
          >
            <span className={`h-2 w-2 rounded-full ${TONE_DOT[step.tone]}`} aria-hidden />
            Live now: {step.status}
          </p>
          <div className="flex items-center gap-1.5 pt-1" aria-hidden>
            {steps.map((s, i) => (
              <span key={s.id} className={`h-1.5 flex-1 rounded-full ${i <= index ? "bg-slate-900" : "bg-slate-200"}`} />
            ))}
          </div>
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-5 py-3">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setIndex((i) => nextTourIndex(i, -1, total))}
              disabled={index === 0}
              data-testid="hub-tour-back"
              className="min-h-11 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-40"
            >
              ← Back
            </button>
            {index < total - 1 ? (
              <button
                type="button"
                onClick={() => setIndex((i) => nextTourIndex(i, 1, total))}
                data-testid="hub-tour-next"
                className="min-h-11 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
              >
                Next →
              </button>
            ) : (
              <button
                type="button"
                onClick={onClose}
                data-testid="hub-tour-finish"
                className="min-h-11 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
              >
                Finish
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              onTakeMeThere(step.id);
              onClose();
            }}
            data-testid="hub-tour-take-me-there"
            className="min-h-11 rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
          >
            Take Me There · {step.takeMeThereLabel}
          </button>
        </footer>
      </div>
    </div>
  );
}

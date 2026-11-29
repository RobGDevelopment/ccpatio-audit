"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { HelpCircle } from "lucide-react";

export type ActionGuideTooltipProps = {
  what: string;
  when: string;
  expected: string;
  stepBadge?: string;
  children: ReactNode;
  className?: string;
};

/**
 * Plain-English Metal-White guide popover on hover, keyboard focus, or `?` tap.
 * Uses smart viewport/iframe edge detection so it never clips inside GHL iframes.
 */
export default function ActionGuideTooltip({
  what,
  when,
  expected,
  stepBadge,
  children,
  className = "",
}: ActionGuideTooltipProps) {
  const [open, setOpen] = useState(false);
  const [placeAbove, setPlaceAbove] = useState(false);
  const [alignRight, setAlignRight] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const tooltipId = useId();

  const recomputePosition = useCallback(() => {
    const el = wrapRef.current;
    if (!el || typeof window === "undefined") return;
    const rect = el.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceRight = window.innerWidth - rect.left;
    setPlaceAbove(spaceBelow < 210 && rect.top > 210);
    setAlignRight(spaceRight < 320 && rect.right > 280);
  }, []);

  const openGuide = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    recomputePosition();
    setOpen(true);
  }, [recomputePosition]);

  const scheduleClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
    }
    closeTimerRef.current = window.setTimeout(() => {
      setOpen(false);
    }, 120);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onOutside = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onOutside);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onOutside);
    };
  }, [open]);

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
  }, []);

  return (
    <div
      ref={wrapRef}
      className={`relative inline-flex items-center gap-1 ${className}`}
      data-testid="action-guide-tooltip-wrapper"
      onMouseEnter={openGuide}
      onMouseLeave={scheduleClose}
      onFocus={openGuide}
      onBlur={(e) => {
        if (!wrapRef.current?.contains(e.relatedTarget as Node | null)) {
          scheduleClose();
        }
      }}
    >
      <div aria-describedby={open ? tooltipId : undefined} className="inline-flex items-center">
        {children}
      </div>
      <button
        type="button"
        aria-label="Explain this action"
        aria-expanded={open}
        aria-controls={tooltipId}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (open) setOpen(false);
          else openGuide();
        }}
        className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-slate-300 bg-white text-slate-600 hover:border-slate-400 hover:text-slate-900"
        data-testid="action-guide-trigger"
      >
        <HelpCircle className="h-3 w-3" />
      </button>

      {open ? (
        <div
          id={tooltipId}
          role="tooltip"
          data-testid="action-guide-popover"
          onMouseEnter={openGuide}
          onMouseLeave={scheduleClose}
          className={`absolute z-50 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-slate-200 bg-white p-3 text-left text-[11px] leading-relaxed text-slate-800 shadow-xl ring-1 ring-slate-900/5 ${
            placeAbove ? "bottom-full mb-2" : "top-full mt-2"
          } ${alignRight ? "right-0" : "left-0"}`}
        >
          {stepBadge ? (
            <span className="mb-1.5 inline-flex rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-800">
              {stepBadge}
            </span>
          ) : null}
          <div className="space-y-1.5">
            <p>
              <strong className="font-semibold text-slate-900">What this does: </strong>
              {what}
            </p>
            <p>
              <strong className="font-semibold text-slate-900">When to click: </strong>
              {when}
            </p>
            <p>
              <strong className="font-semibold text-slate-900">Expected result: </strong>
              {expected}
            </p>
          </div>
        </div>
      ) : null}
    </div>
  );
}

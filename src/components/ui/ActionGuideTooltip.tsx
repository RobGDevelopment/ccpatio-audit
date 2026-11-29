"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { HelpCircle } from "lucide-react";

export const ACTION_GUIDE_TOOLTIP_OPEN_EVENT = "ccpatio:tooltip-open";

export type ActionGuideTooltipProps = {
  what: string;
  when: string;
  expected: string;
  stepBadge?: string;
  children: ReactNode;
  className?: string;
};

export type ClampedTooltipPosition = {
  top: number;
  left: number;
  width: number;
  placedAbove: boolean;
};

/**
 * Pure viewport-clamping calculator for `position: fixed` `?` guide popovers.
 * Prevents right-edge clipping inside narrow GHL iframes and flips above when bottom space is tight.
 */
export function computeClampedTooltipPosition(input: {
  triggerRect: { top: number; bottom: number; left: number; right: number };
  viewportWidth: number;
  viewportHeight: number;
  popoverHeight?: number;
}): ClampedTooltipPosition {
  const padding = 12;
  const width = Math.min(288, Math.max(160, input.viewportWidth - padding * 2));
  const estHeight = Math.max(120, input.popoverHeight ?? 190);
  const left = Math.max(
    padding,
    Math.min(input.triggerRect.left - 120, input.viewportWidth - width - padding),
  );
  const spaceBelow = input.viewportHeight - input.triggerRect.bottom;
  const placeBelow = spaceBelow >= 190 || input.triggerRect.top < estHeight + 16;
  const rawTop = placeBelow
    ? input.triggerRect.bottom + 8
    : input.triggerRect.top - estHeight - 8;
  const top = Math.max(
    padding,
    Math.min(rawTop, Math.max(padding, input.viewportHeight - estHeight - padding)),
  );
  return { top, left, width, placedAbove: !placeBelow };
}

/**
 * Plain-English Metal-White guide popover triggered strictly from the `?` badge
 * (hover, focus, or click) so passing across wide buttons never flashes popups
 * and two tooltips can never stay open at the same time.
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
  const [coords, setCoords] = useState<ClampedTooltipPosition>({
    top: 12,
    left: 12,
    width: 288,
    placedAbove: false,
  });
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const tooltipId = useId();

  const cancelScheduledClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const recomputePosition = useCallback((measuredHeight?: number) => {
    const trigger = triggerRef.current;
    if (!trigger || typeof window === "undefined") return;
    const rect = trigger.getBoundingClientRect();
    setCoords(
      computeClampedTooltipPosition({
        triggerRect: rect,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        popoverHeight: measuredHeight ?? popoverRef.current?.offsetHeight ?? 190,
      }),
    );
  }, []);

  const openGuide = useCallback(() => {
    cancelScheduledClose();
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent(ACTION_GUIDE_TOOLTIP_OPEN_EVENT, { detail: { id: tooltipId } }),
      );
    }
    recomputePosition();
    setOpen(true);
  }, [cancelScheduledClose, recomputePosition, tooltipId]);

  const scheduleClose = useCallback(() => {
    cancelScheduledClose();
    closeTimerRef.current = window.setTimeout(() => {
      setOpen(false);
    }, 120);
  }, [cancelScheduledClose]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onOtherTooltipOpen = (e: Event) => {
      const detail = (e as CustomEvent<{ id?: string }>).detail;
      if (detail?.id && detail.id !== tooltipId) {
        cancelScheduledClose();
        setOpen(false);
      }
    };
    window.addEventListener(ACTION_GUIDE_TOOLTIP_OPEN_EVENT, onOtherTooltipOpen);
    return () => {
      window.removeEventListener(ACTION_GUIDE_TOOLTIP_OPEN_EVENT, onOtherTooltipOpen);
    };
  }, [cancelScheduledClose, tooltipId]);

  useEffect(() => {
    if (!open) return;
    const raf = window.requestAnimationFrame(() => {
      if (popoverRef.current) {
        recomputePosition(popoverRef.current.offsetHeight);
      }
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      const inTrigger = triggerRef.current?.contains(target) ?? false;
      const inPopover = popoverRef.current?.contains(target) ?? false;
      if (!inTrigger && !inPopover) {
        setOpen(false);
      }
    };
    const onViewportChange = () => {
      setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onViewportChange, true);
    window.addEventListener("resize", onViewportChange);
    document.addEventListener("mousedown", onOutside);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onViewportChange, true);
      window.removeEventListener("resize", onViewportChange);
      document.removeEventListener("mousedown", onOutside);
    };
  }, [open, recomputePosition]);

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
    >
      <div aria-describedby={open ? tooltipId : undefined} className="inline-flex items-center">
        {children}
      </div>
      <button
        ref={triggerRef}
        type="button"
        aria-label="Explain this action"
        aria-expanded={open}
        aria-controls={tooltipId}
        onMouseEnter={openGuide}
        onMouseLeave={scheduleClose}
        onFocus={openGuide}
        onBlur={(e) => {
          const next = e.relatedTarget as Node | null;
          if (!popoverRef.current?.contains(next) && !triggerRef.current?.contains(next)) {
            scheduleClose();
          }
        }}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (open) setOpen(false);
          else openGuide();
        }}
        className="inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-full border border-slate-300 bg-white text-slate-600 hover:border-slate-400 hover:text-slate-900"
        data-testid="action-guide-trigger"
      >
        <HelpCircle className="h-3 w-3" />
      </button>

      {open ? (
        <div
          ref={popoverRef}
          id={tooltipId}
          role="tooltip"
          data-testid="action-guide-popover"
          onMouseEnter={cancelScheduledClose}
          onMouseLeave={scheduleClose}
          style={{ top: coords.top, left: coords.left, width: coords.width }}
          className="fixed z-[100] max-w-[calc(100vw-24px)] rounded-xl border border-slate-200 bg-white p-3 text-left text-[11px] leading-relaxed text-slate-800 shadow-xl ring-1 ring-slate-900/5"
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

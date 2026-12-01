"use client";

import type { PortalEmptyCta, PortalEmptyStateCopy } from "@/server/ecommerce/two-tab-portal";

export default function PortalEmptyState({
  copy,
  testId,
  onClearFilters,
  onOpenSync,
}: {
  copy: PortalEmptyStateCopy;
  testId: string;
  onClearFilters?: () => void;
  onOpenSync?: () => void;
}) {
  const cta: PortalEmptyCta = copy.cta;
  const chips = copy.filterChips ?? [];
  return (
    <div
      className="rounded-2xl border border-slate-200 bg-white px-6 py-12 text-center"
      data-testid={testId}
      data-empty-cta={cta}
    >
      <p className="text-sm font-semibold text-slate-900">{copy.title}</p>
      <p className="mx-auto mt-2 max-w-lg text-sm text-slate-700">{copy.body}</p>
      {chips.length > 0 ? (
        <div
          className="mt-4 flex flex-wrap items-center justify-center gap-1.5"
          data-testid={`${testId}-filter-chips`}
        >
          {chips.map((chip) => (
            <span
              key={chip.id}
              data-testid={`${testId}-chip-${chip.id}`}
              className="rounded-full border border-slate-300 bg-slate-50 px-2.5 py-1 text-[10px] font-semibold text-slate-800"
            >
              {chip.label}
              {chip.count != null ? ` (${chip.count})` : ""}
            </span>
          ))}
        </div>
      ) : null}
      <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
        {cta === "clear_filters" ? (
          <button
            type="button"
            data-testid={`${testId}-clear-filters`}
            onClick={onClearFilters}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900 hover:bg-slate-50"
          >
            {copy.ctaLabel}
          </button>
        ) : (
          <button
            type="button"
            data-testid={`${testId}-open-sync`}
            onClick={onOpenSync}
            className="rounded-lg border border-slate-900 bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800"
          >
            {copy.ctaLabel}
          </button>
        )}
      </div>
    </div>
  );
}

"use client";

/**
 * Phase 8 — selection-driven Cascading Catalog Explorer.
 *
 * Step 1 collection / partner-brand cards → Step 2 furniture types present in that collection →
 * Step 3 readiness lens + search + Compact / Studio view. All counts come from the pure helpers
 * in `@/lib/catalog/cascading-explorer`, over the same rows the list below shows.
 */
import { useMemo, type ReactNode } from "react";
import {
  deriveCategoryCards,
  deriveCollectionCards,
  deriveLensSegments,
  effectiveLens,
  scopeForLens,
  selectCollection,
  type ExplorerRow,
  type ExplorerSelection,
  type FurnitureTypeKey,
  type ReadinessLensKey,
} from "@/lib/catalog/cascading-explorer";

export type ExplorerView = "studio" | "compact";

type Props = {
  rows: readonly ExplorerRow[];
  selection: ExplorerSelection;
  onSelectionChange: (next: ExplorerSelection) => void;
  view: ExplorerView;
  onViewChange: (next: ExplorerView) => void;
  /** The catalog search box (keeps its existing `portal-search-input` hook). */
  searchSlot?: ReactNode;
  /** Website launch group switch (Phase 1 / all). */
  scopeSlot?: ReactNode;
  loading?: boolean;
};

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "all";

const LENS_TONE: Record<ReadinessLensKey, { on: string; off: string }> = {
  all: { on: "bg-slate-900 text-white ring-2 ring-slate-900/20", off: "text-slate-700 hover:bg-slate-100" },
  live: { on: "bg-emerald-700 text-white ring-2 ring-emerald-700/25", off: "text-emerald-900 hover:bg-emerald-50" },
  ready_to_certify: { on: "bg-sky-700 text-white ring-2 ring-sky-700/25", off: "text-sky-900 hover:bg-sky-50" },
  needs_attention: { on: "bg-amber-600 text-white ring-2 ring-amber-600/25", off: "text-amber-950 hover:bg-amber-50" },
};

export default function CascadingCatalogExplorer({
  rows,
  selection,
  onSelectionChange,
  view,
  onViewChange,
  searchSlot,
  scopeSlot,
  loading = false,
}: Props) {
  const collections = useMemo(() => deriveCollectionCards(rows), [rows]);
  const categories = useMemo(() => deriveCategoryCards(rows, selection.collectionKey), [rows, selection.collectionKey]);
  const lensRows = useMemo(() => scopeForLens(rows, selection), [rows, selection]);
  const lenses = useMemo(() => deriveLensSegments(lensRows), [lensRows]);
  const activeLens = effectiveLens(rows, selection);

  return (
    <section
      className="space-y-3 rounded-2xl border border-[#CBD5E1] bg-white px-4 py-3 shadow-xs max-md:px-3"
      data-testid="cascading-catalog-explorer"
      aria-label="Catalog explorer"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-500">Explore the catalog</p>
          <p className="text-xs text-slate-700">Pick a collection, then a furniture type, then a readiness lens.</p>
        </div>
        {scopeSlot}
      </div>

      {/* Step 1 — collections & partner brands */}
      <div>
        <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">1 · Collection or brand</p>
        <div className="flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Collections and partner brands" data-testid="explorer-collections">
          {collections.map((c) => {
            const active = c.key === selection.collectionKey;
            return (
              <button
                key={c.key}
                type="button"
                aria-pressed={active}
                data-testid={`explorer-collection-${slug(c.kind === "all" ? "all" : c.key)}`}
                onClick={() => onSelectionChange(selectCollection(rows, selection, c.key))}
                className={`flex min-h-11 min-w-[132px] shrink-0 flex-col items-start rounded-xl border px-3 py-2 text-left transition ${
                  active
                    ? "border-slate-900 bg-slate-900 text-white shadow-md ring-2 ring-slate-900/15"
                    : "border-slate-200 bg-[#FBFAF6] text-slate-900 hover:border-slate-400"
                }`}
              >
                <span className="flex w-full items-center justify-between gap-2 text-xs font-semibold">
                  {c.label}
                  {c.kind === "partner_brand" ? (
                    <span className={`rounded-full px-1.5 py-px text-[9px] font-bold uppercase ${active ? "bg-white/20" : "bg-indigo-50 text-indigo-800"}`}>
                      Partner
                    </span>
                  ) : null}
                </span>
                <span className={`text-[10px] ${active ? "text-slate-200" : "text-slate-600"}`}>
                  {loading && rows.length === 0 ? "…" : `${c.count} item${c.count === 1 ? "" : "s"} · ${c.completionPct}% complete`}
                </span>
                <span className={`mt-1 h-1 w-full overflow-hidden rounded-full ${active ? "bg-white/25" : "bg-slate-200"}`} aria-hidden>
                  <span className={`block h-full ${active ? "bg-emerald-300" : "bg-emerald-500"}`} style={{ width: `${c.completionPct}%` }} />
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Step 2 — furniture types present in that collection */}
      <div>
        <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">2 · Furniture type</p>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Furniture types" data-testid="explorer-categories">
          {categories.map((c) => {
            const active = c.key === selection.furnitureType;
            return (
              <button
                key={c.key}
                type="button"
                aria-pressed={active}
                data-testid={`explorer-category-${c.key}`}
                onClick={() => onSelectionChange({ ...selection, furnitureType: c.key as FurnitureTypeKey })}
                className={`min-h-9 rounded-full border px-3 py-1 text-[11px] font-semibold transition max-md:min-h-11 ${
                  active
                    ? "border-slate-900 bg-slate-900 text-white ring-2 ring-slate-900/15"
                    : "border-slate-300 bg-white text-slate-800 hover:border-slate-500"
                }`}
              >
                {c.label} <span className={active ? "text-slate-300" : "text-slate-500"}>({c.count})</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Step 3 — readiness lens, search, view */}
      <div className="flex flex-wrap items-center gap-2">
        <p className="w-full text-[10px] font-semibold uppercase tracking-wide text-slate-500">3 · Readiness</p>
        {/* Toggle buttons (aria-pressed), not ARIA tabs: there is no tab panel or arrow-key model here. */}
        <div
          className="inline-flex flex-wrap rounded-xl border border-slate-300 bg-white p-0.5"
          role="group"
          aria-label="Readiness lens"
          data-testid="explorer-lenses"
        >
          {lenses.map((l) => {
            const active = l.key === activeLens;
            return (
              <button
                key={l.key}
                type="button"
                aria-pressed={active}
                data-testid={`explorer-lens-${l.key}`}
                onClick={() => onSelectionChange({ ...selection, lens: l.key })}
                className={`min-h-8 rounded-lg px-3 py-1 text-[11px] font-semibold transition max-md:min-h-11 ${active ? LENS_TONE[l.key].on : LENS_TONE[l.key].off}`}
              >
                {l.label} · {l.count}
              </button>
            );
          })}
        </div>
        <div className="min-w-[200px] flex-1">{searchSlot}</div>
        <div className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5" role="group" aria-label="Card layout">
          {(["studio", "compact"] as const).map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={view === v}
              data-testid={`explorer-view-${v}`}
              onClick={() => onViewChange(v)}
              className={`min-h-8 rounded-md px-3 py-1 text-[11px] font-semibold max-md:min-h-11 ${
                view === v ? "bg-slate-900 text-white" : "text-slate-700 hover:text-slate-900"
              }`}
            >
              {v === "studio" ? "Studio View" : "Compact View"}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

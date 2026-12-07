"use client";

import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  EyeOff,
  Loader2,
  Sparkles,
  Undo2,
} from "lucide-react";
import { useEmbedSession } from "@/components/embed/EmbedSessionProvider";
import { undoPortalHarvestBatchAction } from "../actions";
import {
  applyBlankHubFieldsAction,
  hideStandaloneFromWebsiteAction,
  loadNeedsReviewBackfillSummaryAction,
} from "./actions";
import type { NeedsReviewBackfillSummary } from "@/server/ecommerce/three-way-harvest-store";

export default function NeedsReviewBackfillPanel({
  onToast,
  onCatalogChanged,
}: {
  onToast: (msg: string) => void;
  onCatalogChanged?: () => void;
}) {
  const { embedToken } = useEmbedSession();
  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState<NeedsReviewBackfillSummary | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewSearch, setPreviewSearch] = useState("");
  const [overrides, setOverrides] = useState<Record<string, string>>({});
  const [applying, setApplying] = useState(false);
  const [lastBatchId, setLastBatchId] = useState<string | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [hidingSku, setHidingSku] = useState<string | null>(null);

  const loadSummary = useCallback(async () => {
    setLoading(true);
    const res = await loadNeedsReviewBackfillSummaryAction(embedToken).catch(() => null);
    setLoading(false);
    if (!res?.ok) return;
    setSummary(res.summary);
  }, [embedToken]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  async function handleApproveAllBlank() {
    setApplying(true);
    const res = await applyBlankHubFieldsAction({
      embedToken,
      overrides,
    }).catch(() => null);
    setApplying(false);
    if (!res?.ok) {
      onToast(res && "error" in res ? res.error : "Could not fill blank Hub fields.");
      return;
    }
    setLastBatchId(res.batchId);
    onToast(
      res.updatedFields > 0
        ? `Filled ${res.updatedFields} blank fields across ${res.updatedProducts} products (1-click Undo ready).`
        : "All blank Hub fields are already filled.",
    );
    await loadSummary();
    onCatalogChanged?.();
  }

  async function handleUndoLastBatch() {
    if (!lastBatchId) return;
    setUndoing(true);
    const res = await undoPortalHarvestBatchAction(
      lastBatchId,
      embedToken ?? undefined,
    ).catch(() => null);
    setUndoing(false);
    if (!res?.ok) {
      onToast(res && "error" in res ? res.error : "Could not undo batch.");
      return;
    }
    setLastBatchId(null);
    onToast(`Undid fill batch (${res.undone} entries restored).`);
    await loadSummary();
    onCatalogChanged?.();
  }

  async function handleHideStandalone(globalSku: string, friendlyName: string) {
    setHidingSku(globalSku);
    const res = await hideStandaloneFromWebsiteAction({
      globalSku,
      embedToken,
    }).catch(() => null);
    setHidingSku(null);
    if (!res?.ok) {
      onToast(res && "error" in res ? res.error : `Could not hide ${friendlyName}.`);
      return;
    }
    onToast(`${friendlyName} hidden from Website (moved to Drafts).`);
    await loadSummary();
    onCatalogChanged?.();
  }

  if (loading) {
    return (
      <div
        data-testid="needs-review-backfill-loading"
        className="flex items-center gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-xs text-slate-600"
      >
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Checking blank Hub fields…
      </div>
    );
  }

  if (!summary) return null;

  const q = previewSearch.trim().toLowerCase();
  const visibleItems = summary.items.filter((item) => {
    if (!q) return true;
    return (
      item.friendlyName.toLowerCase().includes(q) ||
      item.globalSku.toLowerCase().includes(q) ||
      item.fields.some((f) => f.plainLabel.toLowerCase().includes(q))
    );
  });

  const activeStandalones = summary.standaloneUncurated.filter(
    (x) => x.currentlyOnWebsite,
  );

  return (
    <div className="space-y-4" data-testid="needs-review-backfill-panel">
      {/* 1-Click Fill Blank Hub Fields Card */}
      <section className="rounded-2xl border border-[#CBD5E1] bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <Sparkles className="h-4 w-4 text-emerald-600" />
              <h2 className="text-sm font-semibold text-slate-900">
                Fill Blank Hub Fields from Website &amp; Brand Defaults
              </h2>
              <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-900">
                {summary.productsWithBlankFields} products · {summary.totalBlankFieldsReady} blank fields ready
              </span>
            </div>
            <p className="mt-1.5 text-[12px] leading-relaxed text-slate-500">
              Fills blank Hub fields and cleans legacy aluminum-only, staging-photo, or
              size/orientation issues on online listings — never changes prices, never
              touches factory MTO records, and supports 1-click Undo.
            </p>
            <div className="mt-3 flex flex-wrap gap-2 text-[11px]">
              <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 font-medium text-slate-700">
                Photos: <strong>{summary.countsByCategory.photos}</strong>
              </span>
              <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 font-medium text-slate-700">
                Descriptions: <strong>{summary.countsByCategory.descriptions}</strong>
              </span>
              <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 font-medium text-slate-700">
                Materials &amp; Care: <strong>{summary.countsByCategory.materialsAndCare}</strong>
              </span>
              <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 font-medium text-slate-700">
                Warranty: <strong>{summary.countsByCategory.warranty}</strong>
              </span>
              <span className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 font-medium text-slate-700">
                Google Search: <strong>{summary.countsByCategory.googleSearch}</strong>
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {lastBatchId ? (
              <button
                type="button"
                data-testid="needs-review-undo-backfill"
                disabled={undoing}
                onClick={() => void handleUndoLastBatch()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                {undoing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Undo2 className="h-3.5 w-3.5" />
                )}
                Undo Last Fill
              </button>
            ) : null}
            <button
              type="button"
              data-testid="needs-review-toggle-preview"
              onClick={() => setPreviewOpen((v) => !v)}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              {previewOpen ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
              {previewOpen ? "Hide Preview" : "Preview & Edit Before Filling"}
            </button>
            <button
              type="button"
              data-testid="needs-review-approve-all-blank"
              disabled={applying || summary.totalBlankFieldsReady === 0}
              onClick={() => void handleApproveAllBlank()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
            >
              {applying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              {applying ? "Filling Blank Fields…" : "Approve & Fill Blank Hub Fields"}
            </button>
          </div>
        </div>

        {previewOpen ? (
          <div className="mt-4 space-y-3 border-t border-slate-100 pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <input
                type="search"
                value={previewSearch}
                onChange={(e) => setPreviewSearch(e.target.value)}
                placeholder="Filter products or field names…"
                className="h-8 w-72 rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-800 placeholder:text-slate-400"
              />
              <span className="text-[11px] text-slate-500">
                Showing {Math.min(visibleItems.length, 30)} of {visibleItems.length} products
              </span>
            </div>

            {visibleItems.length === 0 ? (
              <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-xs text-slate-600">
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                No blank Hub fields left to fill.
              </div>
            ) : (
              <div className="space-y-3">
                {visibleItems.slice(0, 30).map((item) => (
                  <div
                    key={item.listingId}
                    data-testid={`needs-review-preview-card-${item.globalSku}`}
                    className="rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-3.5 shadow-2xs"
                  >
                    <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        {item.heroImageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={item.heroImageUrl}
                            alt={item.friendlyName}
                            className="h-10 w-10 rounded-lg border border-slate-200 object-cover"
                          />
                        ) : null}
                        <div>
                          <p className="text-xs font-semibold text-slate-900">
                            {item.friendlyName}
                          </p>
                          <p className="font-mono text-[10.5px] text-slate-500">
                            {item.globalSku}
                          </p>
                        </div>
                      </div>
                      <span className="rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-medium text-slate-600">
                        {item.isThirdParty ? "Partner Brand" : "CC Patio Phoenix"}
                      </span>
                    </div>

                    <div className="space-y-2">
                      {item.fields.map((f) => {
                        const key = `${item.globalSku}::${f.field}`;
                        const currentVal = overrides[key] ?? f.proposedValue;
                        const isFieldDirty =
                          overrides[key] !== undefined &&
                          overrides[key] !== f.proposedValue;
                        return (
                          <div
                            key={f.field}
                            className="cc-recommend-beam p-2.5"
                          >
                            <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-[11.5px] font-semibold text-slate-900">
                                  {f.plainLabel}
                                </span>
                                <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-900">
                                  {f.sourceLabel}
                                </span>
                                {f.cleanedNotice ? (
                                  <span className="rounded-full border border-emerald-200 bg-white px-2 py-0.5 text-[10px] font-medium text-emerald-800">
                                    {f.cleanedNotice}
                                  </span>
                                ) : null}
                                {isFieldDirty ? (
                                  <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-900">
                                    Edited
                                  </span>
                                ) : null}
                              </div>
                              <div className="flex items-center gap-2">
                                <span className="text-[10.5px] text-slate-500">
                                  {f.reason}
                                </span>
                                {isFieldDirty ? (
                                  <button
                                    type="button"
                                    data-testid={`needs-review-reset-${item.globalSku}-${f.field}`}
                                    onClick={() =>
                                      setOverrides((prev) => {
                                        const next = { ...prev };
                                        delete next[key];
                                        return next;
                                      })
                                    }
                                    className="rounded-md border border-slate-300 bg-white px-2 py-0.5 text-[10.5px] font-semibold text-slate-700 hover:bg-slate-50"
                                  >
                                    Reset
                                  </button>
                                ) : null}
                              </div>
                            </div>

                            {f.field === "image_url" ||
                            f.field === "seo_title" ||
                            f.field === "slug" ||
                            f.field === "storefront_display_title" ? (
                              <input
                                type="text"
                                value={currentVal}
                                maxLength={f.field === "seo_title" ? 60 : undefined}
                                onChange={(e) =>
                                  setOverrides((prev) => ({
                                    ...prev,
                                    [key]: e.target.value,
                                  }))
                                }
                                className="h-8 w-full rounded-md border border-slate-300 bg-white px-2.5 text-[12px] text-slate-900"
                              />
                            ) : (
                              <textarea
                                rows={f.field === "marketing_description" ? 3 : 2}
                                value={currentVal}
                                onChange={(e) =>
                                  setOverrides((prev) => ({
                                    ...prev,
                                    [key]: e.target.value,
                                  }))
                                }
                                className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-[12px] leading-relaxed text-slate-900"
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : null}
      </section>

      {/* Standalone Uncurated Items + 8 Active Child Variations Safeguard */}
      {summary.standaloneUncurated.length > 0 ? (
        <section
          data-testid="needs-review-standalone-card"
          className="rounded-2xl border border-[#CBD5E1] bg-white p-5 shadow-xs"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Standalone Uncurated Items Marked Visible on Website
              </h3>
              <p className="mt-1 text-[12px] text-slate-500">
                These standalone items do not have full curated website listings yet.
                Hide them to move them safely into Drafts without deleting any factory records.
              </p>
            </div>
            <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-medium text-emerald-900">
              {summary.activeChildVariationsCount} active child size variations remain safely attached to their parent families
            </span>
          </div>

          <div className="mt-3 divide-y divide-slate-100 rounded-xl border border-slate-200">
            {summary.standaloneUncurated.map((item) => (
              <div
                key={item.globalSku}
                data-testid={`standalone-item-${item.globalSku}`}
                className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5"
              >
                <div>
                  <p className="text-xs font-semibold text-slate-900">
                    {item.friendlyName}{" "}
                    <span className="ml-1 font-mono text-[10.5px] font-normal text-slate-500">
                      {item.globalSku}
                    </span>
                  </p>
                  <p className="text-[11px] text-slate-600">{item.reason}</p>
                </div>
                {item.currentlyOnWebsite ? (
                  <button
                    type="button"
                    data-testid={`hide-standalone-${item.globalSku}`}
                    disabled={hidingSku === item.globalSku}
                    onClick={() =>
                      void handleHideStandalone(item.globalSku, item.friendlyName)
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                  >
                    {hidingSku === item.globalSku ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <EyeOff className="h-3.5 w-3.5 text-slate-500" />
                    )}
                    Hide from Website (Move to Drafts)
                  </button>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-medium text-emerald-800">
                    <CheckCircle2 className="h-3.5 w-3.5" /> Hidden in Drafts
                  </span>
                )}
              </div>
            ))}
          </div>

          {activeStandalones.length === 0 ? (
            <p className="mt-2.5 text-[11px] text-emerald-800">
              All {summary.standaloneUncurated.length} standalone uncurated items are safely
              hidden in Drafts.
            </p>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

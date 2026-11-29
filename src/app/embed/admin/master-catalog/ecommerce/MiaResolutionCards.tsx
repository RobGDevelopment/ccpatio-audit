"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RotateCcw,
  X,
} from "lucide-react";
import { useEmbedSession } from "@/components/embed/EmbedSessionProvider";
import {
  listOpenMiaResolutions,
  listResolvedMiaResolutions,
  resolveMiaConflict,
  reopenMiaResolution,
  type MiaResolutionRow,
} from "../actions";
import {
  plainEnglishMiaTitle,
  keepBothPricesGuarantee,
  diffBeforeAfter,
} from "@/lib/ecommerce/mia-resolution-ui";

type ViewMode = "open" | "resolved";

export default function MiaResolutionCards({
  onToast,
  onResolved,
  initialOpenItems,
}: {
  onToast: (msg: string) => void;
  onResolved?: () => void;
  initialOpenItems?: MiaResolutionRow[];
}) {
  const { embedToken } = useEmbedSession();
  const [viewMode, setViewMode] = useState<ViewMode>("open");
  const [openItems, setOpenItems] = useState<MiaResolutionRow[]>(() => initialOpenItems ?? []);
  const [resolvedItems, setResolvedItems] = useState<MiaResolutionRow[]>([]);
  const [loading, setLoading] = useState(() => initialOpenItems === undefined);
  const [busy, setBusy] = useState<string | null>(null);
  const [selectedChoice, setSelectedChoice] = useState<
    Record<string, "a" | "b" | "c">
  >({});
  const [confirmItem, setConfirmItem] = useState<MiaResolutionRow | null>(null);

  const refreshOpen = useCallback(async (background = false) => {
    if (!background) setLoading(true);
    const res = await listOpenMiaResolutions(embedToken);
    if (res.ok) {
      setOpenItems(res.items);
    } else if (!background) {
      onToast("error" in res ? res.error : "Failed to load open resolutions");
    }
    setLoading(false);
  }, [embedToken, onToast]);

  const refreshResolved = useCallback(async () => {
    const res = await listResolvedMiaResolutions(embedToken);
    if (res.ok) {
      setResolvedItems(res.items);
    } else {
      onToast("error" in res ? res.error : "Failed to load resolved resolutions");
    }
  }, [embedToken, onToast]);

  useEffect(() => {
    void refreshOpen(initialOpenItems !== undefined);
    void refreshResolved();
  }, [refreshOpen, refreshResolved, initialOpenItems]);

  const items = viewMode === "open" ? openItems : resolvedItems;

  async function handleConfirmSave() {
    if (!confirmItem) return;
    const choice = selectedChoice[confirmItem.id];
    if (!choice) return;
    setBusy(confirmItem.id);
    setConfirmItem(null);
    const res = await resolveMiaConflict({ id: confirmItem.id, choice, embedToken });
    setBusy(null);
    if (!res.ok) {
      onToast("error" in res ? res.error : "Failed");
      return;
    }
    setOpenItems((prev) => prev.filter((i) => i.id !== confirmItem.id));
    setSelectedChoice((prev) => {
      const next = { ...prev };
      delete next[confirmItem.id];
      return next;
    });
    onToast(
      `Conflict resolved — option ${choice.toUpperCase()}${choice === "c" ? " (kept both prices)" : ""}`,
    );
    onResolved?.();
    void refreshResolved();
  }

  async function handleReopen(id: string) {
    setBusy(id);
    const res = await reopenMiaResolution({ id, embedToken });
    setBusy(null);
    if (!res.ok) {
      onToast("error" in res ? res.error : "Failed");
      return;
    }
    setResolvedItems((prev) => prev.filter((i) => i.id !== id));
    onToast("Resolution reopened — moved back to Open queue");
    void refreshOpen();
    onResolved?.();
  }

  function choiceLabel(choice: "a" | "b" | "c", item: MiaResolutionRow) {
    if (choice === "a")
      return `Option A${item.titleA ? ` · ${item.titleA}` : ""}${item.skuA ? ` (${item.skuA})` : ""}`;
    if (choice === "b")
      return `Option B${item.titleB ? ` · ${item.titleB}` : ""}${item.skuB ? ` (${item.skuB})` : ""}`;
    return "Keep Both Prices (Valid Size Pricing — Dismiss Alert)";
  }

  function buildDiffRows(item: MiaResolutionRow, choice: "a" | "b" | "c") {
    if (choice === "c") return [];
    const winner = choice === "a" ? item.optionA : item.optionB;
    const loser = choice === "a" ? item.optionB : item.optionA;
    return diffBeforeAfter(loser, winner);
  }

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-4 text-xs text-slate-700">
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading Mia
        resolution queue…
      </div>
    );
  }

  return (
    <div className="space-y-4" data-testid="mia-resolution-cards">
      {/* Segmented toggle */}
      <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
        <button
          type="button"
          data-testid="mia-view-open"
          onClick={() => setViewMode("open")}
          className={`rounded-md px-4 py-1.5 text-xs font-semibold transition-colors ${
            viewMode === "open"
              ? "bg-slate-900 text-white shadow-sm"
              : "text-slate-700 hover:text-slate-900"
          }`}
        >
          Open ({openItems.length})
        </button>
        <button
          type="button"
          data-testid="mia-view-resolved"
          onClick={() => {
            setViewMode("resolved");
            void refreshResolved();
          }}
          className={`rounded-md px-4 py-1.5 text-xs font-semibold transition-colors ${
            viewMode === "resolved"
              ? "bg-slate-900 text-white shadow-sm"
              : "text-slate-700 hover:text-slate-900"
          }`}
        >
          Resolved History ({resolvedItems.length})
        </button>
      </div>

      {items.length === 0 ? (
        <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs text-slate-700">
          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
          {viewMode === "open"
            ? "No open Mia resolution items."
            : "No resolved items yet."}
        </div>
      ) : null}

      {items.map((item) => {
        const choice = selectedChoice[item.id];
        const isOpen = item.status === "open";
        return (
          <div
            key={item.id}
            className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
            data-testid={`mia-card-${item.id}`}
          >
            <div className="flex items-start gap-2">
              <AlertTriangle
                className={`mt-0.5 h-4 w-4 shrink-0 ${isOpen ? "text-amber-500" : "text-slate-400"}`}
              />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-slate-900">
                  {plainEnglishMiaTitle({
                    conflictType: item.conflictType,
                    title: item.title,
                    why: item.why,
                    optionA: item.optionA,
                    optionB: item.optionB,
                    displayNameA: item.titleA,
                    displayNameB: item.titleB,
                    dimsA: item.dimsA,
                    dimsB: item.dimsB,
                  })}
                </p>
                <p className="mt-1 text-xs text-slate-700">{item.why}</p>

                {isOpen ? (
                  <>
                    <div className="mt-3 grid gap-2 sm:grid-cols-3">
                      {/* Option A */}
                      <button
                        type="button"
                        disabled={busy === item.id}
                        onClick={() =>
                          setSelectedChoice((prev) => ({
                            ...prev,
                            [item.id]: "a",
                          }))
                        }
                        data-testid={`mia-choose-a-${item.id}`}
                        className={`rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                          choice === "a"
                            ? "border-amber-400 bg-amber-50 text-slate-900 ring-1 ring-amber-400"
                            : "border-slate-200 bg-white text-slate-700 hover:border-amber-300 hover:bg-amber-50/50"
                        } disabled:opacity-50`}
                      >
                        <span className="block text-[10px] font-bold uppercase tracking-wide text-slate-900">
                          Option A{item.skuA ? ` · ${item.skuA}` : ""}
                        </span>
                        {item.titleA ? (
                          <span
                            className="mt-1 block text-xs font-semibold text-slate-900"
                            data-testid={`mia-title-a-${item.id}`}
                          >
                            {item.titleA}
                          </span>
                        ) : null}
                        <span className="mt-1 block text-slate-700">
                          {describeOption(item.optionA)}
                        </span>
                      </button>

                      {/* Option B */}
                      <button
                        type="button"
                        disabled={busy === item.id}
                        onClick={() =>
                          setSelectedChoice((prev) => ({
                            ...prev,
                            [item.id]: "b",
                          }))
                        }
                        data-testid={`mia-choose-b-${item.id}`}
                        className={`rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                          choice === "b"
                            ? "border-sky-400 bg-sky-50 text-slate-900 ring-1 ring-sky-400"
                            : "border-slate-200 bg-white text-slate-700 hover:border-sky-300 hover:bg-sky-50/50"
                        } disabled:opacity-50`}
                      >
                        <span className="block text-[10px] font-bold uppercase tracking-wide text-slate-900">
                          Option B{item.skuB ? ` · ${item.skuB}` : ""}
                        </span>
                        {item.titleB ? (
                          <span
                            className="mt-1 block text-xs font-semibold text-slate-900"
                            data-testid={`mia-title-b-${item.id}`}
                          >
                            {item.titleB}
                          </span>
                        ) : null}
                        <span className="mt-1 block text-slate-700">
                          {describeOption(item.optionB)}
                        </span>
                      </button>

                      {/* Option C */}
                      <button
                        type="button"
                        disabled={busy === item.id}
                        onClick={() =>
                          setSelectedChoice((prev) => ({
                            ...prev,
                            [item.id]: "c",
                          }))
                        }
                        data-testid={`mia-choose-c-${item.id}`}
                        className={`rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                          choice === "c"
                            ? "border-emerald-400 bg-emerald-50 text-slate-900 ring-1 ring-emerald-400"
                            : "border-slate-200 bg-white text-slate-700 hover:border-emerald-300 hover:bg-emerald-50/50"
                        } disabled:opacity-50`}
                      >
                        <span className="block text-[10px] font-bold uppercase tracking-wide text-slate-900">
                          Option C
                        </span>
                        <span className="mt-1 block text-slate-700">
                          Keep Both Prices (Valid Size Pricing — Dismiss Alert)
                        </span>
                      </button>
                    </div>

                    {choice ? (
                      <div className="mt-3">
                        <button
                          type="button"
                          disabled={busy === item.id}
                          onClick={() => setConfirmItem(item)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                        >
                          {busy === item.id ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : null}
                          Review &amp; Confirm Selection…
                        </button>
                        <span className="ml-2 text-xs text-slate-700">
                          Selected:{" "}
                          <span className="font-semibold text-slate-700">
                            {choiceLabel(choice, item)}
                          </span>
                        </span>
                      </div>
                    ) : null}
                  </>
                ) : (
                  /* Resolved card */
                  <div className="mt-3 flex items-center gap-3">
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-1 text-[10px] font-medium text-emerald-900 border border-emerald-300">
                      <CheckCircle2 className="h-3 w-3" />
                      {item.resolvedChoice === "keep_both" || item.resolvedChoice === "c"
                        ? "Resolved · Keep Both"
                        : `Resolved · Option ${(item.resolvedChoice ?? "?").toUpperCase()}`}
                    </span>
                    <button
                      type="button"
                      disabled={busy === item.id}
                      onClick={() => void handleReopen(item.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      {busy === item.id ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <RotateCcw className="h-3 w-3" />
                      )}
                      Re-open / Undo
                    </button>
                  </div>
                )}

                <p className="mt-2 text-[10px] text-slate-700">
                  {item.conflictType.replace(/_/g, " ")} · created{" "}
                  {new Date(item.createdAt).toLocaleDateString()}
                </p>
              </div>
            </div>
          </div>
        );
      })}

      {/* ── Confirm Modal ── */}
      {confirmItem ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
          data-testid="mia-confirm-modal"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-xl">
            <header className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Confirm Resolution
                </h3>
                <p className="mt-0.5 text-xs text-slate-700">
                  {plainEnglishMiaTitle({
                    conflictType: confirmItem.conflictType,
                    title: confirmItem.title,
                    why: confirmItem.why,
                    optionA: confirmItem.optionA,
                    optionB: confirmItem.optionB,
                  })}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setConfirmItem(null)}
                className="rounded-md p-1 text-slate-700 hover:text-slate-900"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </header>
            <div className="space-y-3 px-5 py-4">
              <div>
                <p className="text-xs font-semibold text-slate-700">
                  Selected:{" "}
                  <span className="text-slate-900">
                    {choiceLabel(
                      selectedChoice[confirmItem.id]!,
                      confirmItem,
                    )}
                  </span>
                </p>
                <p className="mt-0.5 text-xs text-slate-700">
                  SKUs: {confirmItem.skuA ?? "—"} / {confirmItem.skuB ?? "—"}
                </p>
              </div>

              {selectedChoice[confirmItem.id] === "c" ? (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
                  <p className="font-semibold">Keep Both Prices Guarantee</p>
                  <p className="mt-0.5">{keepBothPricesGuarantee()}</p>
                </div>
              ) : null}

              {(() => {
                const rows = buildDiffRows(
                  confirmItem,
                  selectedChoice[confirmItem.id]!,
                );
                if (rows.length === 0) return null;
                return (
                  <div>
                    <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-700">
                      Before → After
                    </p>
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 text-left text-[10px] uppercase tracking-wide text-slate-700 font-semibold">
                          <th className="py-1 pr-3">Field</th>
                          <th className="py-1 pr-3">Before</th>
                          <th className="py-1">After</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r) => (
                          <tr
                            key={r.field}
                            className="border-b border-slate-100"
                          >
                            <td className="py-1 pr-3 font-medium text-slate-700">
                              {r.field.replace(/_/g, " ")}
                            </td>
                            <td className="py-1 pr-3 text-rose-900">
                              {r.before}
                            </td>
                            <td className="py-1 text-emerald-900">
                              {r.after}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                );
              })()}
            </div>
            <footer className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-3">
              <button
                type="button"
                onClick={() => setConfirmItem(null)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="mia-confirm-save"
                onClick={() => void handleConfirmSave()}
                className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
              >
                Confirm &amp; Save
              </button>
            </footer>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function fmtMoney(v: unknown): string | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? `$${n.toFixed(2)}` : String(v);
}

function pickFirst(opt: Record<string, unknown>, keys: string[]): unknown {
  for (const k of keys) {
    const v = opt[k];
    if (v != null && v !== "") return v;
  }
  return null;
}

/** Human-readable `SKU: … · Storefront MSRP: $… · Dimensions: …` (never raw `sku=… aluminum_msrp=…`). */
function describeOption(opt: Record<string, unknown>): string {
  const parts: string[] = [];
  const sku = pickFirst(opt, ["sku", "SKU"]);
  if (sku != null) parts.push(`SKU: ${String(sku)}`);
  const msrp = fmtMoney(
    pickFirst(opt, ["aluminum_msrp", "storefront_msrp", "msrp", "price"]),
  );
  if (msrp) parts.push(`Storefront MSRP: ${msrp}`);
  const dimsRaw = pickFirst(opt, ["dimensions", "dims", "dimension_label", "size"]);
  if (dimsRaw != null) {
    parts.push(`Dimensions: ${String(dimsRaw)}`);
  } else {
    const w = pickFirst(opt, ["width_in", "width"]);
    const l = pickFirst(opt, ["length_in", "length", "depth_in", "depth"]);
    if (w != null && l != null) parts.push(`Dimensions: ${String(w)}×${String(l)}`);
  }
  return parts.join(" · ") || "No details";
}
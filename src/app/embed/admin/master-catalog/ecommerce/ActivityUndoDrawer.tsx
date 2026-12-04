"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  Loader2,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import { useEmbedSession } from "@/components/embed/EmbedSessionProvider";

type AuditEntry = {
  id: string;
  createdAt: string;
  actorEmail: string | null;
  actorLabel: string;
  actionType: string;
  entityType: string | null;
  entityId: string | null;
  entitySku: string | null;
  summary: string;
  beforeState: Record<string, unknown>;
  afterState: Record<string, unknown>;
  undoable: boolean;
  revertedAt: string | null;
  revertedBy: string | null;
  batchId?: string | null;
};

type Props = {
  open: boolean;
  onClose: () => void;
  onToast: (msg: string) => void;
};

/** Always include Yardi (matches PrimeView (Yardi) server-side) + John + System. */
const ACTOR_FILTERS = [
  { value: "all", label: "All Actors" },
  { value: "System", label: "System" },
  { value: "Mia", label: "Mia" },
  { value: "Rob", label: "Rob" },
  { value: "Kian", label: "Kian" },
  { value: "Alejandra", label: "Alejandra" },
  { value: "Paula", label: "Paula" },
  { value: "Yardi", label: "Yardi" },
  { value: "John", label: "John" },
];

const ACTION_TYPES = [
  { value: "all", label: "All Actions" },
  { value: "mia_resolution_applied", label: "Mia Resolution" },
  { value: "mia_resolution_reopened", label: "Resolution Reopened" },
  { value: "product_saved", label: "Product Saved" },
  { value: "product_approval_changed", label: "Approval Changed" },
  { value: "listing_launch_phase_changed", label: "Launch Phase Changed" },
  { value: "product_minted", label: "Product Minted" },
  { value: "finish_saved", label: "Finish Saved" },
  { value: "finish_promoted", label: "Finish Promoted" },
  { value: "media_uploaded", label: "Media Uploaded" },
  { value: "woo_harvest_applied", label: "Woo Harvest" },
  { value: "catalog_hydrate_applied", label: "Catalog Hydrate" },
  { value: "audit_undo_executed", label: "Undo Executed" },
];

/** Per-SKU harvest/hydrate noise that drowns out real errors in the Activity Log. */
const ROUTINE_NOISE_ACTION_TYPES = new Set([
  "woo_harvest_applied",
  "catalog_hydrate_applied",
]);

const ROUTINE_NOISE_SUMMARY =
  /^(Harvested|Hydrated)\s+(slug|hero image)\b/i;

export function isRoutineActivityNoise(entry: {
  actionType: string;
  summary: string;
}): boolean {
  if (ROUTINE_NOISE_ACTION_TYPES.has(entry.actionType)) return true;
  return ROUTINE_NOISE_SUMMARY.test(entry.summary.trim());
}

export default function ActivityUndoDrawer({ open, onClose, onToast }: Props) {
  const { embedFetch } = useEmbedSession();
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [actorFilter, setActorFilter] = useState("all");
  const [actionFilter, setActionFilter] = useState("all");
  const [hideRoutineNoise, setHideRoutineNoise] = useState(true);
  const [skuSearch, setSkuSearch] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [undoConfirmId, setUndoConfirmId] = useState<string | null>(null);
  const [undoConfirmBatchId, setUndoConfirmBatchId] = useState<string | null>(null);
  const [undoBusy, setUndoBusy] = useState<string | null>(null);

  const fetchEntries = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (actorFilter !== "all") params.set("actorLabel", actorFilter);
      if (actionFilter !== "all") params.set("actionType", actionFilter);
      if (skuSearch.trim()) params.set("skuQuery", skuSearch.trim());
      const res = await embedFetch(
        `/api/ecommerce/audit-log?${params.toString()}`,
        { credentials: "include" },
      );
      if (!res.ok) {
        onToast(`Failed to load audit log (HTTP ${res.status})`);
        setLoading(false);
        return;
      }
      const json = (await res.json()) as { entries: AuditEntry[] };
      setEntries(json.entries ?? []);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Failed to load audit log");
    }
    setLoading(false);
  }, [actorFilter, actionFilter, skuSearch, onToast, embedFetch]);

  useEffect(() => {
    if (open) void fetchEntries();
  }, [open, fetchEntries]);

  async function handleUndo(id: string) {
    setUndoBusy(id);
    setUndoConfirmId(null);
    try {
      const res = await embedFetch("/api/ecommerce/audit-log", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ auditId: id }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (json.ok) {
        onToast("Undo successful — prior state restored");
        void fetchEntries();
      } else {
        onToast(json.error ?? "Undo failed");
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Undo failed");
    }
    setUndoBusy(null);
  }

  async function handleBatchUndo(batchId: string) {
    setUndoBusy(`batch:${batchId}`);
    setUndoConfirmBatchId(null);
    try {
      const res = await embedFetch("/api/ecommerce/audit-log", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ batchId }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        undone?: number;
      };
      if (json.ok) {
        onToast(`Batch undo successful — ${json.undone ?? 0} entries restored`);
        void fetchEntries();
      } else {
        onToast(json.error ?? "Batch undo failed");
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Batch undo failed");
    }
    setUndoBusy(null);
  }

  const undoTarget = useMemo(
    () => entries.find((e) => e.id === undoConfirmId),
    [entries, undoConfirmId],
  );

  const batchUndoCount = useMemo(() => {
    if (!undoConfirmBatchId) return 0;
    return entries.filter(
      (e) =>
        e.batchId === undoConfirmBatchId && e.undoable && !e.revertedAt,
    ).length;
  }, [entries, undoConfirmBatchId]);

  const visibleEntries = useMemo(() => {
    if (!hideRoutineNoise) return entries;
    return entries.filter((e) => !isRoutineActivityNoise(e));
  }, [entries, hideRoutineNoise]);

  const hiddenRoutineCount = useMemo(() => {
    if (!hideRoutineNoise) return 0;
    return entries.length - visibleEntries.length;
  }, [entries.length, hideRoutineNoise, visibleEntries.length]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      data-testid="activity-undo-drawer"
    >
      <div
        className="absolute inset-0 bg-black/40"
        onClick={onClose}
      />
      <aside className="relative flex h-full w-full max-w-lg flex-col border-l border-slate-200 bg-white shadow-xl">
        {/* Header */}
        <header className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <h2 className="text-sm font-semibold text-slate-900">
            Activity Log &amp; Undo
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-slate-400 hover:text-slate-600"
            aria-label="Close"
          >
            <X className="h-5 w-5" />
          </button>
        </header>

        {/* Filters */}
        <div className="space-y-2 border-b border-slate-200 px-5 py-3">
          <div className="flex gap-2">
            <select
              value={actorFilter}
              onChange={(e) => setActorFilter(e.target.value)}
              className="h-8 rounded-lg border border-slate-300 bg-white px-2 text-xs text-slate-700"
            >
              {ACTOR_FILTERS.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </select>
            <select
              value={actionFilter}
              onChange={(e) => setActionFilter(e.target.value)}
              className="h-8 rounded-lg border border-slate-300 bg-white px-2 text-xs text-slate-700"
            >
              {ACTION_TYPES.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </select>
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
            <input
              value={skuSearch}
              onChange={(e) => setSkuSearch(e.target.value)}
              placeholder="Search SKU…"
              className="h-8 w-full rounded-lg border border-slate-300 bg-white pl-8 pr-3 text-xs text-slate-700 placeholder:text-slate-400"
            />
          </div>
          <label
            className="flex items-center gap-2 text-[11px] text-slate-700"
            data-testid="activity-hide-routine-noise"
          >
            <input
              type="checkbox"
              checked={hideRoutineNoise}
              onChange={(e) => setHideRoutineNoise(e.target.checked)}
              className="rounded border-slate-300"
            />
            Hide routine harvest / hydrate noise
            {hiddenRoutineCount > 0 ? (
              <span className="font-semibold text-slate-500">
                ({hiddenRoutineCount} hidden)
              </span>
            ) : null}
          </label>
        </div>

        {/* List */}
        <div className="flex-1 overflow-y-auto">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-xs text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading…
            </div>
          ) : visibleEntries.length === 0 ? (
            <p className="py-12 text-center text-xs text-slate-400">
              {entries.length > 0 && hideRoutineNoise
                ? "Only routine harvest/hydrate entries match — uncheck the filter to show them."
                : "No audit entries match."}
            </p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {visibleEntries.map((entry) => {
                const expanded = expandedId === entry.id;
                const diffFields = Object.keys(entry.beforeState).length > 0;
                return (
                  <li key={entry.id} className="px-5 py-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-medium text-slate-900 leading-tight">
                          {entry.summary}
                        </p>
                        <p className="mt-0.5 text-[10px] text-slate-400">
                          {entry.actorLabel} ·{" "}
                          {entry.actionType.replace(/_/g, " ")} ·{" "}
                          {new Date(entry.createdAt).toLocaleString()}
                          {entry.entitySku
                            ? ` · ${entry.entitySku}`
                            : null}
                          {entry.batchId
                            ? ` · batch ${entry.batchId.slice(0, 8)}`
                            : null}
                        </p>
                        {entry.revertedAt ? (
                          <p className="mt-0.5 text-[10px] font-semibold text-rose-500">
                            Undone by {entry.revertedBy} ·{" "}
                            {new Date(entry.revertedAt).toLocaleString()}
                          </p>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-1">
                        {diffFields ? (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedId(expanded ? null : entry.id)
                            }
                            className="rounded p-1 text-slate-400 hover:text-slate-600"
                            title="Before/After"
                          >
                            {expanded ? (
                              <ChevronUp className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5" />
                            )}
                          </button>
                        ) : null}
                        {entry.batchId && entry.undoable && !entry.revertedAt ? (
                          <button
                            type="button"
                            data-testid="activity-batch-undo-btn"
                            disabled={undoBusy === `batch:${entry.batchId}`}
                            onClick={() => setUndoConfirmBatchId(entry.batchId!)}
                            className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2 py-1 text-[10px] font-semibold text-amber-950 hover:bg-amber-100 disabled:opacity-50"
                          >
                            {undoBusy === `batch:${entry.batchId}` ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <RotateCcw className="h-3 w-3" />
                            )}
                            Batch Undo
                          </button>
                        ) : null}
                        {entry.undoable && !entry.revertedAt ? (
                          <button
                            type="button"
                            data-testid="activity-undo-btn"
                            disabled={undoBusy === entry.id}
                            onClick={() => setUndoConfirmId(entry.id)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[10px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                          >
                            {undoBusy === entry.id ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <RotateCcw className="h-3 w-3" />
                            )}
                            Undo
                          </button>
                        ) : null}
                      </div>
                    </div>

                    {expanded ? (
                      <div className="mt-2 overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-2">
                        <table className="w-full text-[10px]">
                          <thead>
                            <tr className="text-left text-slate-400">
                              <th className="pb-1 pr-2">Field</th>
                              <th className="pb-1 pr-2">Before</th>
                              <th className="pb-1">After</th>
                            </tr>
                          </thead>
                          <tbody>
                            {Object.keys({
                              ...entry.beforeState,
                              ...entry.afterState,
                            }).map((key) => {
                              const b = entry.beforeState[key];
                              const a = entry.afterState[key];
                              const bStr =
                                b == null
                                  ? "—"
                                  : typeof b === "object"
                                    ? JSON.stringify(b).slice(0, 100)
                                    : String(b);
                              const aStr =
                                a == null
                                  ? "—"
                                  : typeof a === "object"
                                    ? JSON.stringify(a).slice(0, 100)
                                    : String(a);
                              return (
                                <tr
                                  key={key}
                                  className="border-t border-slate-100"
                                >
                                  <td className="py-0.5 pr-2 font-medium text-slate-600">
                                    {key.replace(/_/g, " ")}
                                  </td>
                                  <td className="py-0.5 pr-2 text-rose-600">
                                    {bStr}
                                  </td>
                                  <td className="py-0.5 text-emerald-700">
                                    {aStr}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Undo confirm dialog */}
        {undoTarget ? (
          <div
            className="absolute inset-0 z-10 flex items-center justify-center bg-black/30 p-6"
            data-testid="activity-undo-confirm"
          >
            <div className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
              <p className="text-sm font-semibold text-slate-900">
                Confirm Undo
              </p>
              <p className="mt-1 text-xs text-slate-600">
                Restore{" "}
                <span className="font-semibold">
                  {undoTarget.entitySku ?? "entry"}
                </span>{" "}
                back to prior state?
              </p>
              <p className="mt-2 text-[10px] text-slate-400">
                {undoTarget.summary}
              </p>
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setUndoConfirmId(null)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void handleUndo(undoTarget.id)}
                  className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800"
                >
                  Confirm Undo
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {undoConfirmBatchId ? (
          <div
            className="absolute inset-0 z-10 flex items-center justify-center bg-black/30 p-6"
            data-testid="activity-batch-undo-confirm"
          >
            <div className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-5 shadow-xl">
              <p className="text-sm font-semibold text-slate-900">
                Confirm Batch Undo
              </p>
              <p className="mt-1 text-xs text-slate-600">
                Revert all {batchUndoCount} undoable entries sharing batch{" "}
                <span className="font-mono font-semibold">
                  {undoConfirmBatchId.slice(0, 8)}…
                </span>
                ?
              </p>
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setUndoConfirmBatchId(null)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  data-testid="activity-batch-undo-confirm-btn"
                  onClick={() => void handleBatchUndo(undoConfirmBatchId)}
                  className="rounded-lg bg-amber-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-800"
                >
                  Confirm Batch Undo
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </aside>
    </div>
  );
}

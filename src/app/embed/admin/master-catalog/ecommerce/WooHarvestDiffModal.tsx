"use client";

/**
 * Sync-tab side-by-side Woo harvest preview (Strike M1 / Phase G1).
 * Fill Empty Only is checked + locked ON so Mia's portal edits stay protected.
 */
import { useMemo, useState, useTransition } from "react";
import { Loader2, Undo2, X } from "lucide-react";
import { undoPortalHarvestBatchAction } from "../actions";

export type HarvestDiffRow = {
  sku: string;
  field: string;
  before: unknown;
  after: unknown;
  confidence: number;
  reason: string;
  action: string;
};

export type WooHarvestDiffModalProps = {
  open: boolean;
  onClose: () => void;
  embedToken?: string | null;
  onToast?: (msg: string) => void;
  /** Phase 5.1: refresh the Master Catalog list right after a successful apply. */
  onApplied?: (updated: number) => void;
};

/** Phase 5.1: every harvest `skipped*` action (hub_has_value, locked, quarantine) kept Hub's value. */
export function countHarvestKeptHubValue(
  diffs: ReadonlyArray<{ action?: string | null }>,
): number {
  return diffs.filter((d) => {
    const action = String(d.action ?? "");
    return action.startsWith("skipped") || action === "skip_protected";
  }).length;
}

/** Phase 5.1: the harvest route authenticates embed tokens via `?embedToken=` (portal-route-auth). */
export function harvestRouteQuery(embedToken: string | null | undefined): string {
  const token = (embedToken ?? "").trim();
  return token ? `?embedToken=${encodeURIComponent(token)}` : "";
}

const FIELD_GROUPS = [
  { id: "descriptions", label: "Descriptions", write: true },
  { id: "gallery", label: "Hero + Multi-Photo Gallery", write: true },
  { id: "models_3d", label: "3D (.glb / .usdz)", write: true },
  { id: "slugs", label: "Product URLs / Slugs", write: true },
] as const;

const READ_ONLY_PREVIEW_NOTES = [
  "Matching is read-only until you queue a fill-blank pull.",
  "Existing portal copy, photos, and 3D assets stay protected (Fill Empty Only).",
  "Approved / operator-locked fields are never overwritten by this harvest.",
] as const;

function previewValue(v: unknown): string {
  if (v == null) return "—";
  if (Array.isArray(v)) return v.length ? `[${v.length} urls]` : "[]";
  const s = String(v);
  return s.length > 120 ? `${s.slice(0, 117)}…` : s;
}

export function WooHarvestDiffModal({
  open,
  onClose,
  embedToken,
  onToast,
  onApplied,
}: WooHarvestDiffModalProps) {
  const [busy, start] = useTransition();
  const [groups, setGroups] = useState<string[]>([
    "descriptions",
    "gallery",
    "models_3d",
    "slugs",
  ]);
  const [diffs, setDiffs] = useState<HarvestDiffRow[]>([]);
  const [batchId, setBatchId] = useState<string | null>(null);
  const [summary, setSummary] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scanned, setScanned] = useState(0);
  const [wouldUpdate, setWouldUpdate] = useState(0);
  const [updated, setUpdated] = useState(0);
  const fillEmptyOnly = true; // locked ON

  const actionable = useMemo(
    () => diffs.filter((d) => d.action === "would_update" || d.action === "updated"),
    [diffs],
  );

  const matchedSkuCount = useMemo(() => {
    return new Set(actionable.map((d) => d.sku)).size;
  }, [actionable]);

  const skippedProtectedCount = useMemo(() => countHarvestKeptHubValue(diffs), [diffs]);

  const writeFieldCount = groups.length;
  const readOnlyFieldCount = 0; // harvest groups are write-capable; preview itself is dry-run

  if (!open) return null;

  async function postHarvest(mode: "dry_run" | "apply") {
    setError(null);
    const q = harvestRouteQuery(embedToken);
    const res = await fetch(`/api/ecommerce/woo-harvest-3d${q}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mode,
        catalog: true,
        fieldGroups: groups,
        fillEmptyOnly: true,
      }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
      message?: string;
      diffs?: HarvestDiffRow[];
      batchId?: string | null;
      wouldUpdate?: number;
      updated?: number;
      scanned?: number;
      errors?: string[];
    };
    if (!res.ok || json.ok === false) {
      throw new Error(json.message ?? json.error ?? json.errors?.[0] ?? `HTTP ${res.status}`);
    }
    const nextDiffs = json.diffs ?? [];
    const keptHub = countHarvestKeptHubValue(nextDiffs);
    setDiffs(nextDiffs);
    setBatchId(json.batchId ?? null);
    setScanned(json.scanned ?? 0);
    setWouldUpdate(json.wouldUpdate ?? 0);
    setUpdated(json.updated ?? 0);
    setSummary(
      mode === "apply"
        ? `Queued fill-blank pull applied ${json.updated ?? 0} empty fields (scanned ${json.scanned ?? 0} products). ${keptHub} fields kept Hub value.`
        : `Dry run ready: ${json.wouldUpdate ?? 0} empty fields can be filled (scanned ${json.scanned ?? 0} products). ${keptHub} fields kept Hub value.`,
    );
    if (mode === "apply") onApplied?.(json.updated ?? 0);
    return json;
  }

  async function undoBatch() {
    if (!batchId) return;
    setError(null);
    const out = await undoPortalHarvestBatchAction(batchId, embedToken ?? undefined);
    if (!out.ok) throw new Error(out.error);
    onToast?.(`Undid batch (${out.undone} entries)`);
    setBatchId(null);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      data-testid="woo-harvest-diff-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Pull Copy, Photos & 3D from WooCommerce"
    >
      <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Pull Copy, Photos &amp; 3D from WooCommerce
            </h2>
            <p className="mt-1 text-[12px] text-slate-600">
              Preview what would change (dry run), then queue a fill-blank-only pull.
              Protected portal edits are never overwritten.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 overflow-auto px-5 py-4">
          <div
            className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2"
            data-testid="woo-harvest-preflight-scope"
          >
            <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
              Pre-action scope preview
            </p>
            <ul className="mt-1.5 grid gap-1 text-[12px] text-slate-800 sm:grid-cols-2">
              <li>
                Products scanned: <strong>{scanned}</strong>
              </li>
              <li>
                Matching SKUs with fills: <strong>{matchedSkuCount}</strong>
              </li>
              <li>
                Fields that would write: <strong>{wouldUpdate || actionable.length}</strong>
              </li>
              <li>
                Fields already applied: <strong>{updated}</strong>
              </li>
              <li>
                Write-capable groups selected: <strong>{writeFieldCount}</strong>
              </li>
              <li>
                Read-only preview groups: <strong>{readOnlyFieldCount}</strong>
              </li>
              <li className="sm:col-span-2">
                Fields kept Hub value (protected / skipped):{" "}
                <strong data-testid="woo-harvest-kept-hub-count">{skippedProtectedCount}</strong>
              </li>
            </ul>
            <div className="mt-2 space-y-1 text-[11px] text-slate-600">
              {READ_ONLY_PREVIEW_NOTES.map((note) => (
                <p key={note}>• {note}</p>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap gap-3">
            {FIELD_GROUPS.map((g) => (
              <label
                key={g.id}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-[12px] text-slate-800"
              >
                <input
                  type="checkbox"
                  checked={groups.includes(g.id)}
                  onChange={(e) => {
                    setGroups((prev) =>
                      e.target.checked
                        ? [...prev, g.id]
                        : prev.filter((x) => x !== g.id),
                    );
                  }}
                />
                {g.label}
                <span className="text-[10px] font-semibold uppercase text-amber-800">
                  write if empty
                </span>
              </label>
            ))}
          </div>

          <label
            className="inline-flex items-center gap-2 text-[12px] font-semibold text-amber-950"
            title="Existing portal edits are never overwritten"
          >
            <input type="checkbox" checked={fillEmptyOnly} disabled readOnly />
            Fill Empty Only (locked on — protects Mia&apos;s work)
          </label>

          {error ? (
            <p className="rounded-lg bg-red-50 px-3 py-2 text-[12px] text-red-800" data-testid="woo-harvest-diff-error">
              {error}
            </p>
          ) : null}
          {summary ? (
            <p className="text-[12px] text-slate-700" data-testid="woo-harvest-diff-summary">
              {summary}
              {batchId ? (
                <span className="ml-2 font-mono text-[10px] text-slate-500">batch {batchId}</span>
              ) : null}
            </p>
          ) : null}

          <div className="overflow-hidden rounded-xl border border-slate-200">
            <table className="min-w-full text-left text-[11px]">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  <th className="px-3 py-2 font-semibold">SKU</th>
                  <th className="px-3 py-2 font-semibold">Field</th>
                  <th className="px-3 py-2 font-semibold">Before</th>
                  <th className="px-3 py-2 font-semibold">After</th>
                  <th className="px-3 py-2 font-semibold">Conf</th>
                </tr>
              </thead>
              <tbody>
                {actionable.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-6 text-center text-slate-500">
                      Run Preview Pull (Dry Run) to see matched fill-blank diffs.
                    </td>
                  </tr>
                ) : (
                  actionable.slice(0, 80).map((d, i) => (
                    <tr key={`${d.sku}-${d.field}-${i}`} className="border-t border-slate-100">
                      <td className="px-3 py-1.5 font-mono text-slate-700">{d.sku}</td>
                      <td className="px-3 py-1.5 text-slate-700">{d.field}</td>
                      <td className="px-3 py-1.5 text-slate-500">{previewValue(d.before)}</td>
                      <td className="px-3 py-1.5 text-slate-900">{previewValue(d.after)}</td>
                      <td className="px-3 py-1.5 font-mono text-slate-600">
                        {d.confidence.toFixed(2)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 bg-slate-50 px-5 py-3">
          {batchId ? (
            <button
              type="button"
              data-testid="woo-harvest-undo-batch"
              disabled={busy}
              onClick={() =>
                start(async () => {
                  try {
                    await undoBatch();
                  } catch (e) {
                    setError(e instanceof Error ? e.message : String(e));
                  }
                })
              }
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Undo2 className="h-3.5 w-3.5" />}
              Undo Batch
            </button>
          ) : null}
          <button
            type="button"
            data-testid="woo-harvest-diff-dry"
            disabled={busy || groups.length === 0}
            onClick={() =>
              start(async () => {
                try {
                  await postHarvest("dry_run");
                } catch (e) {
                  setError(e instanceof Error ? e.message : String(e));
                }
              })
            }
            className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700"
          >
            {busy ? <Loader2 className="inline h-3.5 w-3.5 animate-spin" /> : null}{" "}
            Preview Pull (Dry Run)
          </button>
          <button
            type="button"
            data-testid="woo-harvest-diff-apply"
            disabled={busy || groups.length === 0}
            onClick={() =>
              start(async () => {
                try {
                  const json = await postHarvest("apply");
                  onToast?.(
                    `Queued fill-blank pull for ${json.updated ?? 0} fields${json.batchId ? ` · batch ${json.batchId}` : ""}`,
                  );
                } catch (e) {
                  setError(e instanceof Error ? e.message : String(e));
                }
              })
            }
            className="rounded-xl bg-amber-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-800"
          >
            Queue Fill-Blank Pull
          </button>
        </div>
      </div>
    </div>
  );
}

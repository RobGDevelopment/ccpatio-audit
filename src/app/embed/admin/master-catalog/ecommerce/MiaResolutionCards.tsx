"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";
import {
  listOpenMiaResolutions,
  resolveMiaConflict,
  type MiaResolutionRow,
} from "../actions";

export default function MiaResolutionCards({
  onToast,
  onResolved,
}: {
  onToast: (msg: string) => void;
  onResolved?: () => void;
}) {
  const [items, setItems] = useState<MiaResolutionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    const res = await listOpenMiaResolutions();
    if (res.ok) setItems(res.items);
    setLoading(false);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function handleResolve(id: string, choice: "a" | "b") {
    setBusy(id);
    const res = await resolveMiaConflict({ id, choice });
    setBusy(null);
    if (!res.ok) {
      onToast(res.error);
      return;
    }
    setItems((prev) => prev.filter((i) => i.id !== id));
    onToast(`Conflict resolved (chose option ${choice.toUpperCase()})`);
    onResolved?.();
  }

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-4 text-xs text-slate-400">
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading Mia resolution queue…
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-white/10 bg-[#111827] px-4 py-3 text-xs text-slate-500">
        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
        No open Mia resolution items.
      </div>
    );
  }

  return (
    <div className="space-y-3" data-testid="mia-resolution-cards">
      {items.map((item) => (
        <div
          key={item.id}
          className="rounded-xl border border-amber-500/30 bg-[#111827] p-4"
          data-testid={`mia-card-${item.id}`}
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-white">{item.title}</p>
              <p className="mt-1 text-xs text-slate-400">{item.why}</p>
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  disabled={busy === item.id}
                  onClick={() => void handleResolve(item.id, "a")}
                  data-testid={`mia-choose-a-${item.id}`}
                  className="rounded-lg border border-amber-400/40 bg-amber-500/20 px-3 py-2 text-left text-xs text-amber-200 hover:bg-amber-500/30 disabled:opacity-50"
                >
                  <span className="block text-[10px] font-bold uppercase tracking-wide text-amber-400">
                    Option A{item.skuA ? ` · ${item.skuA}` : ""}
                  </span>
                  <span className="mt-1 block text-slate-300">
                    {describeOption(item.optionA)}
                  </span>
                  {busy === item.id ? (
                    <Loader2 className="mt-1 h-3 w-3 animate-spin" />
                  ) : null}
                </button>
                <button
                  type="button"
                  disabled={busy === item.id}
                  onClick={() => void handleResolve(item.id, "b")}
                  data-testid={`mia-choose-b-${item.id}`}
                  className="rounded-lg border border-sky-400/40 bg-sky-500/20 px-3 py-2 text-left text-xs text-sky-200 hover:bg-sky-500/30 disabled:opacity-50"
                >
                  <span className="block text-[10px] font-bold uppercase tracking-wide text-sky-400">
                    Option B{item.skuB ? ` · ${item.skuB}` : ""}
                  </span>
                  <span className="mt-1 block text-slate-300">
                    {describeOption(item.optionB)}
                  </span>
                </button>
              </div>
              <p className="mt-2 text-[10px] text-slate-500">
                {item.conflictType.replace(/_/g, " ")} · created{" "}
                {new Date(item.createdAt).toLocaleDateString()}
              </p>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function describeOption(opt: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(opt)) {
    if (v == null) continue;
    const label = k.replace(/_/g, " ");
    parts.push(`${label}: ${typeof v === "number" ? `$${v.toFixed(2)}` : String(v)}`);
  }
  return parts.join(" · ") || "No details";
}

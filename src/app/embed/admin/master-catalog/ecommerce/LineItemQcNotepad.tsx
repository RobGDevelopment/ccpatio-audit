"use client";

/**
 * Line-Item QC Notepad — add / view / resolve item-specific notes in product & finish drawers.
 */

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Loader2, MessageSquareText, RotateCcw } from "lucide-react";
import { useEmbedSession } from "@/components/embed/EmbedSessionProvider";
import {
  addLineItemQcNoteAction,
  listLineItemQcNotesAction,
  setLineItemQcNoteStatusAction,
} from "../actions";
import type { LineItemQcNote } from "@/server/ecommerce/line-item-qc-notepad-pure";

function formatWhen(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

export default function LineItemQcNotepad({
  globalSku,
  entityKind = "product",
  onToast,
  onOpenCountChange,
  compact = false,
}: {
  globalSku: string;
  entityKind?: "product" | "finish";
  onToast?: (msg: string) => void;
  onOpenCountChange?: (openCount: number) => void;
  compact?: boolean;
}) {
  const { embedToken } = useEmbedSession();
  const [notes, setNotes] = useState<LineItemQcNote[]>([]);
  const [openCount, setOpenCount] = useState(0);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showResolved, setShowResolved] = useState(false);

  const sku = globalSku.trim().toUpperCase();

  const refresh = useCallback(async () => {
    if (!sku) return;
    setLoading(true);
    setError(null);
    try {
      const res = await listLineItemQcNotesAction({
        globalSku: sku,
        includeResolved: true,
        embedToken,
      });
      if (!res.ok) {
        setError(res.error);
        setNotes([]);
        setOpenCount(0);
        onOpenCountChange?.(0);
        return;
      }
      setNotes(res.notes);
      setOpenCount(res.openCount);
      onOpenCountChange?.(res.openCount);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to load notes");
      setNotes([]);
      setOpenCount(0);
      onOpenCountChange?.(0);
    } finally {
      setLoading(false);
    }
  }, [sku, embedToken, onOpenCountChange]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function handleAdd() {
    const body = draft.trim();
    if (!body || busy) return;
    setBusy(true);
    setError(null);
    const res = await addLineItemQcNoteAction({
      globalSku: sku,
      body,
      embedToken,
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      onToast?.(res.error);
      return;
    }
    setDraft("");
    setNotes((prev) => [res.note, ...prev]);
    setOpenCount(res.openCount);
    onOpenCountChange?.(res.openCount);
    onToast?.(`QC note added on ${sku}`);
  }

  async function handleToggle(note: LineItemQcNote) {
    if (busy) return;
    const next = note.status === "open" ? "resolved" : "open";
    setBusy(true);
    setError(null);
    const res = await setLineItemQcNoteStatusAction({
      noteId: note.id,
      status: next,
      embedToken,
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      onToast?.(res.error);
      return;
    }
    setNotes((prev) => prev.map((n) => (n.id === res.note.id ? res.note : n)));
    setOpenCount(res.openCount);
    onOpenCountChange?.(res.openCount);
    onToast?.(
      next === "resolved" ? `QC note resolved on ${sku}` : `QC note reopened on ${sku}`,
    );
  }

  const visible = showResolved ? notes : notes.filter((n) => n.status === "open");
  const testPrefix =
    entityKind === "finish" ? `finish-qc-notepad-${sku}` : `portal-qc-notepad-${sku}`;

  return (
    <section
      className={
        compact
          ? "rounded-lg border border-slate-200 bg-slate-50/80 p-2.5"
          : "rounded-xl border border-slate-200 bg-slate-50 p-4"
      }
      data-testid={testPrefix}
      data-open-count={openCount}
    >
      <div className="flex items-center justify-between gap-2">
        <h3
          className={
            compact
              ? "flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-700"
              : "flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-700"
          }
        >
          <MessageSquareText className="h-3.5 w-3.5 text-slate-500" />
          Line-Item Notes / QC Notepad
          {openCount > 0 ? (
            <span
              className="rounded-full border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-950"
              data-testid={`${testPrefix}-open-badge`}
            >
              {openCount} open
            </span>
          ) : null}
        </h3>
        <label className="flex items-center gap-1 text-[10px] text-slate-600">
          <input
            type="checkbox"
            checked={showResolved}
            onChange={(e) => setShowResolved(e.target.checked)}
            data-testid={`${testPrefix}-show-resolved`}
            className="rounded border-slate-300"
          />
          Show resolved
        </label>
      </div>
      <p className="mt-1 text-[10px] text-slate-600">
        Mia, Alejandra, Yardi, and John can leave item-specific QC notes here (audited in
        portal activity log).
      </p>

      <div className="mt-2 flex gap-2">
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={compact ? 2 : 3}
          placeholder="Add a QC note for this line item…"
          data-testid={`${testPrefix}-draft`}
          className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[12px] text-slate-900 placeholder:text-slate-400"
        />
        <button
          type="button"
          disabled={busy || !draft.trim()}
          onClick={() => void handleAdd()}
          data-testid={`${testPrefix}-add`}
          className="self-end rounded-lg bg-slate-900 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Add"}
        </button>
      </div>

      {error ? (
        <p className="mt-2 text-[11px] text-rose-700" data-testid={`${testPrefix}-error`}>
          {error}
        </p>
      ) : null}

      {loading ? (
        <p className="mt-3 flex items-center gap-1.5 text-[11px] text-slate-500">
          <Loader2 className="h-3 w-3 animate-spin" /> Loading notes…
        </p>
      ) : visible.length === 0 ? (
        <p
          className="mt-3 text-[11px] text-slate-500"
          data-testid={`${testPrefix}-empty`}
        >
          {showResolved ? "No notes yet." : "No open QC notes."}
        </p>
      ) : (
        <ul className="mt-3 space-y-2" data-testid={`${testPrefix}-list`}>
          {visible.map((note) => (
            <li
              key={note.id}
              className={`rounded-lg border px-2.5 py-2 ${
                note.status === "open"
                  ? "border-amber-200 bg-amber-50/60"
                  : "border-slate-200 bg-white"
              }`}
              data-testid={`${testPrefix}-note-${note.id}`}
              data-status={note.status}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <p className="whitespace-pre-wrap text-[12px] text-slate-900">{note.body}</p>
                  <p className="mt-1 text-[10px] text-slate-500">
                    <span className="font-semibold text-slate-700">{note.authorLabel}</span>
                    {" · "}
                    {formatWhen(note.createdAt)}
                    {note.status === "resolved" ? " · Resolved" : " · Open"}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleToggle(note)}
                  data-testid={`${testPrefix}-toggle-${note.id}`}
                  className={`inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-[10px] font-semibold disabled:opacity-50 ${
                    note.status === "open"
                      ? "border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
                      : "border-amber-300 bg-amber-50 text-amber-950 hover:bg-amber-100"
                  }`}
                  title={note.status === "open" ? "Mark resolved" : "Reopen"}
                >
                  {note.status === "open" ? (
                    <>
                      <CheckCircle2 className="h-3 w-3" /> Resolve
                    </>
                  ) : (
                    <>
                      <RotateCcw className="h-3 w-3" /> Reopen
                    </>
                  )}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

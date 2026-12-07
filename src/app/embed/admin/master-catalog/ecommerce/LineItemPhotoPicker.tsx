"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2, UploadCloud, X } from "lucide-react";
import {
  LINE_ITEM_PHOTO_ACTIONS,
  type PhotoCandidate,
  type PhotoCandidateSource,
} from "@/lib/photo-picker-candidates";
import { useEmbedSession } from "@/components/embed/EmbedSessionProvider";
import {
  clearProductPrimaryImageAction,
  discoverProductPhotoCandidatesAction,
  setProductPrimaryImageAction,
} from "./actions";

const SOURCE_PILL: Record<PhotoCandidateSource, string> = {
  woo: "border-indigo-300 bg-indigo-50 text-indigo-900",
  hub: "border-emerald-300 bg-emerald-50 text-emerald-900",
  katana: "border-amber-300 bg-amber-50 text-amber-950",
  drizzle: "border-slate-300 bg-slate-100 text-slate-800",
  cad: "border-violet-300 bg-violet-50 text-violet-900",
};

export type LineItemPhotoPickerProps = {
  open: boolean;
  globalSku: string;
  wooSku?: string | null;
  currentImageUrl?: string | null;
  onClose: () => void;
  onToast?: (msg: string) => void;
  /** Open staged replace panel for upload / tune. */
  onUploadNew: (file?: File | null) => void;
  onTuneCrop: (sourceUrl?: string | null) => void;
  /** After Set as Hero / Clear — parent patches listing row (+ gallery when returned). */
  onPrimaryChanged: (nextUrl: string | null, galleryUrls?: string[]) => void;
};

/**
 * Smart +Photo action sheet — multi-source candidates + line-item photo actions.
 */
export default function LineItemPhotoPicker({
  open,
  globalSku,
  wooSku = null,
  currentImageUrl = null,
  onClose,
  onToast,
  onUploadNew,
  onTuneCrop,
  onPrimaryChanged,
}: LineItemPhotoPickerProps) {
  const { embedToken } = useEmbedSession();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<PhotoCandidate[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const selected = useMemo(
    () => candidates.find((c) => c.id === selectedId) ?? null,
    [candidates, selectedId],
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await discoverProductPhotoCandidatesAction({
      globalSku,
      embedToken,
    }).catch(() => null);
    setLoading(false);
    if (!res?.ok) {
      setError(res && "error" in res ? res.error : "Failed to discover photos");
      setCandidates([]);
      return;
    }
    setCandidates(res.candidates);
    const prefer =
      res.candidates.find((c) => c.url === currentImageUrl)?.id ??
      res.candidates[0]?.id ??
      null;
    setSelectedId(prefer);
  }, [currentImageUrl, embedToken, globalSku]);

  useEffect(() => {
    if (!open) {
      setConfirmClear(false);
      setError(null);
      setBusy(false);
      return;
    }
    void load();
  }, [open, load]);

  async function setAsMain(url: string) {
    setBusy(true);
    setError(null);
    const res = await setProductPrimaryImageAction({
      globalSku,
      imageUrl: url,
      embedToken,
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      setError(res && "error" in res ? res.error : "Failed to set main image");
      return;
    }
    onPrimaryChanged(url, res.galleryUrls);
    onToast?.(`Hero image set for ${globalSku} (excluded from secondary gallery)`);
    onClose();
  }

  async function clearImage() {
    setBusy(true);
    setError(null);
    const res = await clearProductPrimaryImageAction({
      globalSku,
      embedToken,
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      setError(res && "error" in res ? res.error : "Failed to clear image");
      setConfirmClear(false);
      return;
    }
    onPrimaryChanged(null);
    onToast?.(`Image cleared for ${globalSku} (undoable in Activity Log)`);
    setConfirmClear(false);
    onClose();
  }

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/45 p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Photo picker for ${globalSku}`}
      data-testid={`line-item-photo-picker-${globalSku}`}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        className="flex max-h-[90vh] w-[95vw] max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-slate-900">
              + Photo · {globalSku}
            </h2>
            <p className="mt-1 text-[12px] text-slate-600">
              Pick from Woo, Hub Storage, Katana/CAD lineage, or Drizzle catalog —
              or upload, tune, set main, or clear.
              {wooSku && wooSku !== globalSku ? (
                <span className="ml-1 font-mono text-slate-500">({wooSku})</span>
              ) : null}
            </p>
          </div>
          <button
            type="button"
            onClick={() => !busy && onClose()}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"
            aria-label="Close photo picker"
            data-testid={`line-item-photo-picker-close-${globalSku}`}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-auto px-5 py-4">
          <div
            className="flex flex-wrap gap-2"
            data-testid={`line-item-photo-actions-${globalSku}`}
          >
            {LINE_ITEM_PHOTO_ACTIONS.map((action) => {
              const disabled = busy || loading;
              if (action.id === "upload_new") {
                return (
                  <button
                    key={action.id}
                    type="button"
                    data-testid={`photo-action-upload-new-${globalSku}`}
                    disabled={disabled}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                  >
                    <UploadCloud className="h-3.5 w-3.5" />
                    {action.label}
                  </button>
                );
              }
              if (action.id === "select_existing") {
                return (
                  <button
                    key={action.id}
                    type="button"
                    data-testid={`photo-action-select-existing-${globalSku}`}
                    disabled={disabled || !selected}
                    onClick={() => selected && void setAsMain(selected.url)}
                    className="rounded-xl bg-slate-900 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    {action.label}
                  </button>
                );
              }
              if (action.id === "tune_crop") {
                return (
                  <button
                    key={action.id}
                    type="button"
                    data-testid={`photo-action-tune-crop-${globalSku}`}
                    disabled={disabled}
                    onClick={() => {
                      onTuneCrop(selected?.url ?? currentImageUrl);
                      onClose();
                    }}
                    className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-[11px] font-semibold text-amber-950 hover:bg-amber-100 disabled:opacity-50"
                  >
                    {action.label}
                  </button>
                );
              }
              if (action.id === "set_main") {
                return (
                  <button
                    key={action.id}
                    type="button"
                    data-testid={`photo-action-set-main-${globalSku}`}
                    disabled={disabled || !selected}
                    onClick={() => selected && void setAsMain(selected.url)}
                    className="rounded-xl border border-emerald-400 bg-emerald-50 px-3 py-1.5 text-[11px] font-semibold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50"
                  >
                    {action.label}
                  </button>
                );
              }
              return (
                <button
                  key={action.id}
                  type="button"
                  data-testid={`photo-action-remove-clear-${globalSku}`}
                  disabled={disabled || (!currentImageUrl && !selected)}
                  onClick={() => setConfirmClear(true)}
                  className="rounded-xl border border-rose-300 bg-rose-50 px-3 py-1.5 text-[11px] font-semibold text-rose-900 hover:bg-rose-100 disabled:opacity-50"
                >
                  {action.label}
                </button>
              );
            })}
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif,.jpg,.jpeg,.png,.webp"
            className="hidden"
            data-testid={`photo-action-file-input-${globalSku}`}
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              e.target.value = "";
              if (f) {
                onUploadNew(f);
                onClose();
              }
            }}
          />

          {confirmClear ? (
            <div
              className="rounded-xl border border-rose-300 bg-rose-50 px-3 py-3 text-[12px] text-rose-950"
              data-testid={`photo-clear-confirm-${globalSku}`}
            >
              <p className="font-semibold">Clear primary image for {globalSku}?</p>
              <p className="mt-1 text-rose-800">
                Hub primary + poster will be cleared. Undoable via Activity Log.
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  type="button"
                  data-testid={`photo-clear-confirm-yes-${globalSku}`}
                  disabled={busy}
                  onClick={() => void clearImage()}
                  className="rounded-lg bg-rose-700 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-rose-800 disabled:opacity-50"
                >
                  Yes, Clear Image
                </button>
                <button
                  type="button"
                  data-testid={`photo-clear-confirm-no-${globalSku}`}
                  disabled={busy}
                  onClick={() => setConfirmClear(false)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-700"
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : null}

          {error ? (
            <p
              className="rounded-xl border border-rose-300 bg-rose-50 px-3 py-2 text-[12px] font-medium text-rose-950"
              data-testid={`line-item-photo-picker-error-${globalSku}`}
            >
              {error}
            </p>
          ) : null}

          {loading ? (
            <div className="flex items-center gap-2 text-[12px] text-slate-600">
              <Loader2 className="h-4 w-4 animate-spin" />
              Discovering photos across Woo · Hub · Katana · CAD · Drizzle…
            </div>
          ) : candidates.length === 0 ? (
            <p
              className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-3 py-6 text-center text-[12px] text-slate-600"
              data-testid={`line-item-photo-empty-${globalSku}`}
            >
              No existing images found. Upload a new file to get started.
            </p>
          ) : (
            <ul
              className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4"
              data-testid={`line-item-photo-candidates-${globalSku}`}
            >
              {candidates.map((c) => {
                const active = c.id === selectedId;
                return (
                  <li key={c.id}>
                    <button
                      type="button"
                      data-testid={`photo-candidate-${c.source}-${c.role}-${globalSku}`}
                      data-source={c.source}
                      data-candidate-url={c.url}
                      disabled={busy}
                      onClick={() => setSelectedId(c.id)}
                      className={`w-full overflow-hidden rounded-xl border text-left transition ${
                        active
                          ? "border-slate-900 ring-2 ring-slate-900/20"
                          : "border-slate-200 hover:border-slate-400"
                      }`}
                    >
                      <div className="aspect-square bg-slate-100">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={c.url}
                          alt={c.label}
                          className="h-full w-full object-cover"
                        />
                      </div>
                      <div className="space-y-1 px-2 py-1.5">
                        <span
                          className={`inline-flex rounded-full border px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide ${SOURCE_PILL[c.source]}`}
                        >
                          {c.source}
                        </span>
                        <p className="truncate text-[10px] text-slate-600">{c.label}</p>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 bg-slate-50 px-5 py-3">
          <button
            type="button"
            onClick={() => !busy && onClose()}
            className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

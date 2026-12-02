"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Loader2, Replace, UploadCloud, X } from "lucide-react";
import {
  clampCropBox,
  defaultCenteredCrop,
  MIN_CROP_SIDE_PX,
  type CropBox,
} from "@/lib/intake-crop-math";
import IntakeCropOverlay from "./IntakeCropOverlay";
import { uploadEmbedAsset, type StudioUploadSlot } from "./SwatchesFinishesDrawer";

const IMAGE_ACCEPT = "image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp";
const SUPPORTED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const SUPPORTED_EXT = /\.(jpe?g|png|webp)$/i;

export type StagedMediaReplaceSlot = "thumb" | "texture_2k" | "poster";
export type StagedMediaReplaceKind = "finish_swatch" | "product_3d";

export type StagedMediaReplacePanelProps = {
  open: boolean;
  sku: string;
  slot: StagedMediaReplaceSlot;
  kind: StagedMediaReplaceKind;
  /** Live URL for the slot being replaced (texture / poster / thumb). */
  currentUrl: string | null;
  /** Optional secondary current asset (finish thumb when replacing texture, etc.). */
  currentThumbUrl?: string | null;
  currentMeta?: {
    filename?: string | null;
    sha256?: string | null;
    byteSize?: number | null;
    displayName?: string | null;
  };
  embedToken: string | null;
  /** When opened from a DropButton that already picked a file. */
  initialFile?: File | null;
  wooSku?: string | null;
  onClose: () => void;
  onSuccess: (result: { publicUrl: string; slot: StagedMediaReplaceSlot }) => void;
};

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

function isSupportedImageFile(file: File): boolean {
  if (!file.size || file.size <= 0) return false;
  if (SUPPORTED_TYPES.has(file.type)) return true;
  return SUPPORTED_EXT.test(file.name);
}

function classifyStageError(error: string): string {
  const lower = error.toLowerCase();
  if (lower.includes("abort") || lower.includes("cancel")) {
    return "Upload cancelled. Your current image was not changed.";
  }
  if (
    lower.includes("network") ||
    lower.includes("failed to fetch") ||
    lower.includes("load failed")
  ) {
    return "Network error during upload. Your current image was kept. Retry with the same file, or Cancel / Keep Current.";
  }
  if (lower.includes("invalid") || lower.includes("unsupported") || lower.includes("empty")) {
    return error;
  }
  if (lower.includes("http") || lower.includes("presign") || lower.includes("commit")) {
    return `Server error: ${error}. Your current image was kept.`;
  }
  return `${error}. Your current image was kept.`;
}

async function cropSourceToFile(
  imageUrl: string,
  crop: CropBox,
  filename: string,
): Promise<File> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("Could not decode staged image for crop"));
    // Object URLs are same-origin; only remote URLs need CORS.
    if (!imageUrl.startsWith("blob:") && !imageUrl.startsWith("data:")) {
      el.crossOrigin = "anonymous";
    }
    el.src = imageUrl;
  });
  const side = Math.max(1, Math.floor(crop.cropSidePx));
  const canvas = document.createElement("canvas");
  canvas.width = side;
  canvas.height = side;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable for crop");
  ctx.drawImage(
    img,
    Math.floor(crop.cropX),
    Math.floor(crop.cropY),
    side,
    side,
    0,
    0,
    side,
    side,
  );
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("Crop encode failed"))),
      "image/jpeg",
      0.92,
    );
  });
  const base = filename.replace(/\.[^.]+$/, "") || "replacement";
  return new File([blob], `${base}-crop.jpg`, { type: "image/jpeg" });
}

function slotLabel(slot: StagedMediaReplaceSlot, kind: StagedMediaReplaceKind): string {
  if (kind === "product_3d" || slot === "poster") return "Product Photo";
  if (slot === "thumb") return "UI Swatch";
  return "2048px Texture";
}

/**
 * Staged Current vs New media replace — crop (finish), Cancel/Discard, Retry / Keep Current,
 * abortable upload. Never fire-and-forget; live assets stay untouched until Confirm succeeds.
 */
export default function StagedMediaReplacePanel({
  open,
  sku,
  slot,
  kind,
  currentUrl,
  currentThumbUrl = null,
  currentMeta,
  embedToken,
  initialFile = null,
  wooSku = null,
  onClose,
  onSuccess,
}: StagedMediaReplacePanelProps) {
  const needsSquareCrop = kind === "finish_swatch" && (slot === "thumb" || slot === "texture_2k");
  const [stagedFile, setStagedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [crop, setCrop] = useState<CropBox | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const confirmLockRef = useRef(false);

  const revokePreview = useCallback(() => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setPreviewUrl(null);
  }, []);

  const resetStaged = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    revokePreview();
    setStagedFile(null);
    setNatural(null);
    setCrop(null);
    setError(null);
    setBusy(false);
    setProgress(null);
    confirmLockRef.current = false;
    if (inputRef.current) inputRef.current.value = "";
  }, [revokePreview]);

  const discardAndClose = useCallback(() => {
    resetStaged();
    onClose();
  }, [onClose, resetStaged]);

  const stageFile = useCallback(
    (file: File) => {
      setError(null);
      if (!isSupportedImageFile(file)) {
        setError(
          "Unsupported or empty image file. Use JPEG, PNG, or WebP. Your current image was kept.",
        );
        setStagedFile(null);
        revokePreview();
        setNatural(null);
        setCrop(null);
        return;
      }
      revokePreview();
      const url = URL.createObjectURL(file);
      previewUrlRef.current = url;
      setPreviewUrl(url);
      setStagedFile(file);
      setNatural(null);
      setCrop(null);
    },
    [revokePreview],
  );

  useEffect(() => {
    if (!open) {
      resetStaged();
      return;
    }
    if (initialFile) stageFile(initialFile);
  }, [open, initialFile, resetStaged, stageFile]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    };
  }, []);

  const handleCropChange = useCallback(
    (next: CropBox) => {
      if (!natural) return;
      setCrop(clampCropBox(next, natural.w, natural.h));
      setError(null);
    },
    [natural],
  );

  const cropValid = useMemo(() => {
    if (!needsSquareCrop) return true;
    if (!natural || !crop) return false;
    if (crop.cropSidePx < MIN_CROP_SIDE_PX) return false;
    if (crop.cropSidePx <= 0 || natural.w <= 0 || natural.h <= 0) return false;
    if (crop.cropX < 0 || crop.cropY < 0) return false;
    if (crop.cropX + crop.cropSidePx > natural.w) return false;
    if (crop.cropY + crop.cropSidePx > natural.h) return false;
    return true;
  }, [needsSquareCrop, natural, crop]);

  const canConfirm =
    Boolean(stagedFile) &&
    !busy &&
    !error?.toLowerCase().includes("unsupported") &&
    cropValid &&
    (!needsSquareCrop || (natural != null && crop != null));

  async function confirmReplace() {
    if (!canConfirm || !stagedFile || confirmLockRef.current) return;
    confirmLockRef.current = true;
    setBusy(true);
    setProgress(0);
    setError(null);
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      let fileToUpload = stagedFile;
      if (needsSquareCrop) {
        if (!previewUrl || !crop || !natural) {
          setError(`Crop must be at least ${MIN_CROP_SIDE_PX}px on each side.`);
          setBusy(false);
          confirmLockRef.current = false;
          return;
        }
        const safe = clampCropBox(crop, natural.w, natural.h);
        if (safe.cropSidePx < MIN_CROP_SIDE_PX) {
          setError(`Crop must be at least ${MIN_CROP_SIDE_PX}px on each side.`);
          setBusy(false);
          confirmLockRef.current = false;
          return;
        }
        fileToUpload = await cropSourceToFile(previewUrl, safe, stagedFile.name);
      }
      if (ac.signal.aborted) throw new DOMException("Aborted", "AbortError");
      const res = await uploadEmbedAsset({
        embedToken,
        kind,
        slot: slot as StudioUploadSlot,
        sku: kind === "finish_swatch" ? sku : undefined,
        wooSku: kind === "product_3d" ? wooSku || sku : undefined,
        file: fileToUpload,
        signal: ac.signal,
        onProgress: (pct) => setProgress(pct),
      });
      if (!res.ok) {
        setError(classifyStageError(res.error));
        setBusy(false);
        setProgress(null);
        confirmLockRef.current = false;
        if (abortRef.current === ac) abortRef.current = null;
        return;
      }
      setBusy(false);
      setProgress(null);
      confirmLockRef.current = false;
      if (abortRef.current === ac) abortRef.current = null;
      const publicUrl = res.publicUrl;
      resetStaged();
      onSuccess({ publicUrl, slot });
      onClose();
    } catch (err: unknown) {
      if (isAbortError(err)) {
        // Cancel / Discard mid-upload — silent; live assets untouched.
        setBusy(false);
        setProgress(null);
        confirmLockRef.current = false;
        if (abortRef.current === ac) abortRef.current = null;
        return;
      }
      setError(
        classifyStageError(err instanceof Error ? err.message : "Upload failed"),
      );
      setBusy(false);
      setProgress(null);
      confirmLockRef.current = false;
      if (abortRef.current === ac) abortRef.current = null;
    }
  }

  function retryUpload() {
    setError(null);
    void confirmReplace();
  }

  if (!open) return null;

  const currentDisplayUrl = currentUrl || currentThumbUrl;
  const title = `Replace ${slotLabel(slot, kind)} · ${sku}`;

  return (
    <div
      data-testid="staged-media-replace-panel"
      data-slot={slot}
      data-kind={kind}
      data-sku={sku}
      className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/50 p-3 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div className="flex max-h-[calc(100dvh-1.5rem)] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2">
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-slate-900">{title}</h2>
            <p className="text-[10px] text-slate-600">
              Current vs New — Confirm commits; Cancel / Discard leaves live assets unchanged.
            </p>
          </div>
          <button
            type="button"
            data-testid="staged-replace-close"
            disabled={busy}
            onClick={discardAndClose}
            className="rounded-md p-1.5 text-slate-700 hover:bg-slate-100 disabled:opacity-40"
            aria-label="Close staged replace"
          >
            <X size={18} />
          </button>
        </header>

        <div className="grid min-h-0 flex-1 gap-3 overflow-auto p-3 md:grid-cols-2">
          <section
            data-testid="staged-replace-current"
            className="flex flex-col gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3"
          >
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-700">
              Current Image
            </h3>
            {currentDisplayUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={currentDisplayUrl}
                alt={`Current ${sku}`}
                className={`w-full rounded-md border border-slate-200 bg-white object-contain ${
                  needsSquareCrop ? "aspect-square" : "max-h-72"
                }`}
              />
            ) : (
              <div
                data-testid="staged-replace-current-empty"
                className="flex aspect-square items-center justify-center rounded-md border border-dashed border-slate-300 bg-white text-xs text-slate-600"
              >
                No prior image — Confirm will set the first asset.
              </div>
            )}
            <dl className="space-y-1 text-[11px] text-slate-700">
              <div>
                <dt className="font-semibold text-slate-500">SKU</dt>
                <dd className="font-mono">{sku}</dd>
              </div>
              {currentMeta?.displayName ? (
                <div>
                  <dt className="font-semibold text-slate-500">Name</dt>
                  <dd>{currentMeta.displayName}</dd>
                </div>
              ) : null}
              {currentMeta?.filename ? (
                <div>
                  <dt className="font-semibold text-slate-500">File</dt>
                  <dd className="break-all">{currentMeta.filename}</dd>
                </div>
              ) : null}
              {currentMeta?.sha256 ? (
                <div>
                  <dt className="font-semibold text-slate-500">SHA-256</dt>
                  <dd className="font-mono">{currentMeta.sha256.slice(0, 12)}…</dd>
                </div>
              ) : null}
            </dl>
          </section>

          <section
            data-testid="staged-replace-new"
            className="flex flex-col gap-2 rounded-lg border border-slate-200 bg-white p-3"
          >
            <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-700">
              New Replacement Preview
            </h3>
            {!stagedFile || !previewUrl ? (
              <button
                type="button"
                data-testid="staged-replace-choose-file"
                disabled={busy}
                onClick={() => inputRef.current?.click()}
                className="flex aspect-square flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed border-slate-300 bg-slate-50 text-xs font-semibold text-slate-700 hover:border-amber-400 hover:bg-amber-50 disabled:opacity-50"
              >
                <UploadCloud className="h-5 w-5" />
                Choose JPEG / PNG / WebP
              </button>
            ) : needsSquareCrop ? (
              <div className="flex max-h-[360px] justify-center overflow-auto">
                <IntakeCropOverlay
                  imageUrl={previewUrl}
                  alt={`New ${sku}`}
                  sourceWidth={natural?.w ?? null}
                  sourceHeight={natural?.h ?? null}
                  crop={
                    crop ??
                    (natural ? defaultCenteredCrop(natural.w, natural.h) : null)
                  }
                  onChange={handleCropChange}
                  onNaturalSize={(w, h) => {
                    setNatural((prev) => (prev?.w === w && prev?.h === h ? prev : { w, h }));
                    setCrop((prev) => prev ?? defaultCenteredCrop(w, h));
                  }}
                  disabled={busy}
                />
              </div>
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={previewUrl}
                alt={`New ${sku}`}
                className="max-h-72 w-full rounded-md border border-slate-200 object-contain"
              />
            )}
            {stagedFile ? (
              <p className="text-[11px] text-slate-600" data-testid="staged-replace-file-meta">
                {stagedFile.name} · {(stagedFile.size / 1024).toFixed(1)} KB
                {natural ? ` · ${natural.w}×${natural.h}px` : ""}
              </p>
            ) : null}
            {needsSquareCrop && crop && natural ? (
              <p className="font-mono text-[10px] text-slate-600" data-testid="staged-replace-crop-readout">
                crop x {crop.cropX} · y {crop.cropY} · side {crop.cropSidePx}px
                {crop.cropSidePx < MIN_CROP_SIDE_PX
                  ? ` · below min ${MIN_CROP_SIDE_PX}px`
                  : ""}
              </p>
            ) : null}
            {stagedFile ? (
              <button
                type="button"
                data-testid="staged-replace-change-file"
                disabled={busy}
                onClick={() => inputRef.current?.click()}
                className="self-start text-[11px] font-semibold text-slate-700 underline hover:text-slate-900 disabled:opacity-50"
              >
                Choose different file
              </button>
            ) : null}
            <input
              ref={inputRef}
              type="file"
              accept={IMAGE_ACCEPT}
              className="hidden"
              data-testid="staged-replace-file-input"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) stageFile(file);
              }}
            />
          </section>
        </div>

        {error ? (
          <div
            role="alert"
            data-testid="staged-replace-error"
            className="mx-3 mb-2 flex items-start gap-2 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-[12px] text-rose-950"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="min-w-0 flex-1 space-y-2">
              <p>{error}</p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  data-testid="staged-replace-retry"
                  disabled={!stagedFile || busy}
                  onClick={retryUpload}
                  className="rounded-md border border-rose-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-900 hover:bg-rose-100 disabled:opacity-40"
                >
                  Retry
                </button>
                <button
                  type="button"
                  data-testid="staged-replace-keep-current"
                  disabled={busy}
                  onClick={discardAndClose}
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-800 hover:bg-slate-50"
                >
                  Cancel / Keep Current
                </button>
              </div>
            </div>
          </div>
        ) : null}

        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-3 py-2">
          <button
            type="button"
            data-testid="staged-replace-discard"
            onClick={discardAndClose}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
          >
            {busy ? "Cancel Upload" : "Cancel / Discard"}
          </button>
          <div className="flex items-center gap-2">
            {busy && progress != null ? (
              <span
                data-testid="staged-replace-progress"
                className="text-[11px] font-medium text-slate-600"
              >
                Uploading {progress}%
              </span>
            ) : null}
            <button
              type="button"
              data-testid="staged-replace-confirm"
              disabled={!canConfirm}
              onClick={() => void confirmReplace()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {busy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Replace className="h-3.5 w-3.5" />
              )}
              {busy ? "Replacing…" : "Confirm Replace"}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}

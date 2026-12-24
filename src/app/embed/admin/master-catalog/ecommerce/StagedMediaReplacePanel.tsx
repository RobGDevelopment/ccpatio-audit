"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Grid3X3,
  Loader2,
  Replace,
  RotateCw,
  UploadCloud,
  X,
} from "lucide-react";
import {
  clampCropBox,
  defaultCenteredCrop,
  MIN_CROP_SIDE_PX,
  type CropBox,
} from "@/lib/intake-crop-math";
import {
  clampPanOffset,
  DEFAULT_ON_PRODUCT_LIGHTING,
  DEFAULT_SWATCH_PAN,
  isZoomPannable,
  resetSwatchZoomPan,
  swatchCompareTransform,
  SWATCH_TILE_2X2_BACKGROUND_SIZE,
  type OnProductLightingPreset,
  type SwatchPanOffset,
  type SwatchZoomMode,
} from "@/lib/swatch-on-product-preview";
import {
  applyTuneToImageData,
  bakeOutputMime,
  DEFAULT_SWATCH_TUNE,
  hasSwatchTuneAdjustments,
  isSupportedSwatchImageFile,
  nextRotation90,
  normalizeSwatchTune,
  resetSwatchTune,
  SWATCH_IMAGE_ACCEPT,
  swatchReplacePropagationSummary,
  swatchTuneCssFilter,
  totalRotationDeg,
  type SwatchTuneAdjustments,
} from "@/lib/swatch-visual-tune";
import {
  checkStagedImageSize,
  shouldSkipBrowserReencode,
} from "@/lib/staged-media-upload-policy";
import IntakeCropOverlay from "./IntakeCropOverlay";
import SwatchOnProductPreviewLazy from "./SwatchOnProductPreviewLazy";
import { uploadEmbedAsset, type StudioUploadSlot } from "./SwatchesFinishesDrawer";

export type StagedMediaReplaceSlot = "thumb" | "texture_2k" | "poster";
export type StagedMediaReplaceKind = "finish_swatch" | "product_3d";
export type StagedReplaceStep = "stage" | "tune" | "confirm";

export type StagedMediaReplacePanelProps = {
  open: boolean;
  sku: string;
  slot: StagedMediaReplaceSlot;
  kind: StagedMediaReplaceKind;
  /** Live URL for the slot being replaced (texture / poster / thumb). */
  currentUrl: string | null;
  /** Optional secondary current asset (finish thumb when replacing texture, etc.). */
  currentThumbUrl?: string | null;
  /**
   * Existing raw/source swatch image (or best available live asset) the operator can
   * load for re-crop / visual tuning without picking a new disk file.
   */
  sourceUrl?: string | null;
  currentMeta?: {
    filename?: string | null;
    sha256?: string | null;
    byteSize?: number | null;
    displayName?: string | null;
  };
  /** Hub finish category for on-product material mesh (`fabric` | `powder` | `dekton`). */
  finishCategory?: string | null;
  embedToken: string | null;
  /** When opened from a DropButton that already picked a file. */
  initialFile?: File | null;
  /** Open directly into tune after loading sourceUrl (Update Swatch Image). */
  preferLoadExisting?: boolean;
  wooSku?: string | null;
  onClose: () => void;
  onSuccess: (result: { publicUrl: string; slot: StagedMediaReplaceSlot }) => void;
};

const ZOOM_MODES: ReadonlyArray<{ id: SwatchZoomMode; label: string }> = [
  { id: "fit", label: "Fit" },
  { id: "1x", label: "100% Native" },
  { id: "2x", label: "2x" },
  { id: "4x", label: "4x" },
];

function SyncZoomImage(props: {
  src: string;
  alt: string;
  zoomMode: SwatchZoomMode;
  pan: SwatchPanOffset;
  onPanChange: (next: SwatchPanOffset) => void;
  filter?: string;
  rotateDeg?: number;
  square?: boolean;
  testId: string;
  disabled?: boolean;
}) {
  const {
    src,
    alt,
    zoomMode,
    pan,
    onPanChange,
    filter = "none",
    rotateDeg = 0,
    square = true,
    testId,
    disabled = false,
  } = props;
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origin: SwatchPanOffset;
  } | null>(null);
  const visual = swatchCompareTransform(zoomMode, pan);
  const pannable = isZoomPannable(zoomMode) && !disabled;

  return (
    <div
      data-testid={testId}
      className={`relative w-full overflow-hidden rounded-md border border-slate-200 bg-white ${
        square ? "aspect-square" : "max-h-72 min-h-48"
      }`}
      style={{ cursor: pannable ? visual.cursor : "default", touchAction: "none" }}
      onPointerDown={(e) => {
        if (!pannable) return;
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        dragRef.current = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          origin: { ...pan },
        };
      }}
      onPointerMove={(e) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== e.pointerId) return;
        const dx = e.clientX - drag.startX;
        const dy = e.clientY - drag.startY;
        onPanChange(
          clampPanOffset({
            x: drag.origin.x + dx,
            y: drag.origin.y + dy,
          }),
        );
      }}
      onPointerUp={(e) => {
        if (dragRef.current?.pointerId === e.pointerId) dragRef.current = null;
      }}
      onPointerCancel={() => {
        dragRef.current = null;
      }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={alt}
        draggable={false}
        className="h-full w-full select-none"
        style={{
          objectFit: visual.objectFit,
          filter,
          transform:
            visual.transform === "none"
              ? rotateDeg
                ? `rotate(${rotateDeg}deg)`
                : undefined
              : `${visual.transform}${rotateDeg ? ` rotate(${rotateDeg}deg)` : ""}`,
          transformOrigin: "center center",
        }}
      />
    </div>
  );
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

function classifyStageError(error: string, phase: "load" | "upload" | "bake" = "upload"): string {
  const lower = error.toLowerCase();
  if (lower.includes("abort") || lower.includes("cancel")) {
    return phase === "upload"
      ? "Upload cancelled. Your current image was not changed."
      : "Load cancelled. Your current image was not changed.";
  }
  // Existing-image load failures must NEVER be labeled as upload network errors —
  // CORS / remote fetch issues are load problems with Retry on the same source URL.
  if (phase === "load") {
    if (
      lower.includes("network") ||
      lower.includes("failed to fetch") ||
      lower.includes("load failed") ||
      lower.includes("cors") ||
      lower.includes("could not load")
    ) {
      return "Could not load the existing image for preview. Retry, pick another source, or Cancel / Keep Current.";
    }
    return `${error}. Your current image was kept.`;
  }
  if (phase === "bake") {
    return `${error}. Adjust crop/tune and try again, or Cancel / Keep Current.`;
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

async function loadImageElement(imageUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("Could not decode staged image"));
    if (!imageUrl.startsWith("blob:") && !imageUrl.startsWith("data:")) {
      el.crossOrigin = "anonymous";
    }
    el.src = imageUrl;
  });
}

/**
 * Bake crop + rotation + visual tune into a clean File (no UI chrome).
 * Intentionally omits zoom/pan/lighting/on-product inspection state — those
 * never enter the committed export blob.
 */
async function bakeTunedSwatchFile(opts: {
  imageUrl: string;
  crop: CropBox | null;
  needsSquareCrop: boolean;
  tune: SwatchTuneAdjustments;
  filename: string;
  sourceType?: string;
}): Promise<File> {
  const img = await loadImageElement(opts.imageUrl);
  const tune = normalizeSwatchTune(opts.tune);
  const rotation = totalRotationDeg(tune);
  const crop = opts.needsSquareCrop && opts.crop ? opts.crop : null;
  const side = crop ? Math.max(1, Math.floor(crop.cropSidePx)) : Math.max(img.naturalWidth, 1);
  const outW = crop ? side : img.naturalWidth;
  const outH = crop ? side : img.naturalHeight;

  // Draw source (optionally cropped) onto a working canvas, then rotate into final.
  const srcCanvas = document.createElement("canvas");
  srcCanvas.width = outW;
  srcCanvas.height = outH;
  const srcCtx = srcCanvas.getContext("2d");
  if (!srcCtx) throw new Error("Canvas unavailable for tune bake");

  if (crop) {
    srcCtx.drawImage(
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
  } else {
    srcCtx.drawImage(img, 0, 0);
  }

  if (hasSwatchTuneAdjustments({ ...tune, rotation90: 0, fineAngleDeg: 0 })) {
    const raw = srcCtx.getImageData(0, 0, outW, outH);
    const tuned = applyTuneToImageData(raw, {
      ...tune,
      rotation90: 0,
      fineAngleDeg: 0,
    });
    raw.data.set(tuned.data);
    srcCtx.putImageData(raw, 0, 0);
  }

  let finalCanvas = srcCanvas;
  if (rotation !== 0) {
    const rad = (rotation * Math.PI) / 180;
    const cos = Math.abs(Math.cos(rad));
    const sin = Math.abs(Math.sin(rad));
    const rw = Math.max(1, Math.round(outW * cos + outH * sin));
    const rh = Math.max(1, Math.round(outW * sin + outH * cos));
    const rotCanvas = document.createElement("canvas");
    rotCanvas.width = opts.needsSquareCrop ? Math.max(rw, rh) : rw;
    rotCanvas.height = opts.needsSquareCrop ? Math.max(rw, rh) : rh;
    const rotCtx = rotCanvas.getContext("2d");
    if (!rotCtx) throw new Error("Canvas unavailable for rotation");
    rotCtx.translate(rotCanvas.width / 2, rotCanvas.height / 2);
    rotCtx.rotate(rad);
    rotCtx.drawImage(srcCanvas, -outW / 2, -outH / 2);
    if (opts.needsSquareCrop) {
      // Re-center square crop of rotated result.
      const sq = Math.min(rotCanvas.width, rotCanvas.height);
      const sqCanvas = document.createElement("canvas");
      sqCanvas.width = sq;
      sqCanvas.height = sq;
      const sqCtx = sqCanvas.getContext("2d");
      if (!sqCtx) throw new Error("Canvas unavailable for square rotate");
      const ox = Math.floor((rotCanvas.width - sq) / 2);
      const oy = Math.floor((rotCanvas.height - sq) / 2);
      sqCtx.drawImage(rotCanvas, ox, oy, sq, sq, 0, 0, sq, sq);
      finalCanvas = sqCanvas;
    } else {
      finalCanvas = rotCanvas;
    }
  }

  const { mime, ext, quality } = bakeOutputMime(opts.filename, opts.sourceType);
  const blob = await new Promise<Blob>((resolve, reject) => {
    finalCanvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("Tune encode failed"))),
      mime,
      quality,
    );
  });
  const base = opts.filename.replace(/\.[^.]+$/, "") || "replacement";
  return new File([blob], `${base}-tuned.${ext}`, { type: mime });
}

async function fetchUrlAsFileViaProxy(
  url: string,
  fallbackName: string,
  embedToken: string | null,
): Promise<File> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (embedToken) headers["x-ccpatio-embed-token"] = embedToken;
  const res = await fetch("/api/assets/fetch-remote-image", {
    method: "POST",
    credentials: "include",
    headers,
    body: JSON.stringify({ url, token: embedToken }),
  });
  // P0-4: success is a streamed binary image; failures are JSON `{ ok:false, error }`.
  const type = (res.headers.get("content-type") || "").split(";")[0]!.trim().toLowerCase();
  if (!res.ok || !type.startsWith("image/")) {
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(String(json.error ?? `Could not load existing image (HTTP ${res.status})`));
  }
  let blob: Blob;
  try {
    blob = await res.blob();
  } catch (error: unknown) {
    // The proxy errors the stream mid-flight past the 50 MB cap.
    throw new Error(
      `Could not load existing image: ${error instanceof Error ? error.message : "stream interrupted"}`,
    );
  }
  if (!blob.size) throw new Error("Could not load existing image: empty response");
  const ext =
    type.includes("png") ? "png" : type.includes("webp") ? "webp" : type.includes("gif") ? "gif" : type.includes("avif") ? "avif" : "jpg";
  const name = fallbackName.replace(/\.[^.]+$/, "") || "existing-image";
  return new File([blob], `${name}.${ext}`, { type });
}

/**
 * Load an existing image URL as a File for tune/crop.
 * Tries browser CORS fetch first; on failure uses authenticated server proxy
 * so Woo/CDN/Hub Storage URLs do not surface a false "Network error during upload".
 */
async function fetchUrlAsFile(
  url: string,
  fallbackName: string,
  embedToken: string | null = null,
): Promise<File> {
  try {
    const res = await fetch(url, { credentials: "omit", mode: "cors" });
    if (!res.ok) throw new Error(`Could not load existing image (HTTP ${res.status})`);
    const blob = await res.blob();
    if (!blob.size) throw new Error("Existing image was empty");
    const type = blob.type || "image/jpeg";
    const ext =
      type.includes("png") ? "png" : type.includes("webp") ? "webp" : "jpg";
    const name = fallbackName.replace(/\.[^.]+$/, "") || "existing-image";
    return new File([blob], `${name}.${ext}`, { type });
  } catch (directErr: unknown) {
    // Blob / same-origin URLs cannot use the proxy — rethrow.
    if (url.startsWith("blob:") || url.startsWith("data:")) {
      throw directErr instanceof Error
        ? directErr
        : new Error("Could not load existing image");
    }
    try {
      return await fetchUrlAsFileViaProxy(url, fallbackName, embedToken);
    } catch (proxyErr: unknown) {
      const msg =
        proxyErr instanceof Error
          ? proxyErr.message
          : directErr instanceof Error
            ? directErr.message
            : "Could not load existing image";
      throw new Error(msg);
    }
  }
}

function slotLabel(slot: StagedMediaReplaceSlot, kind: StagedMediaReplaceKind): string {
  if (kind === "product_3d" || slot === "poster") return "Product Photo";
  if (slot === "thumb") return "UI Swatch";
  return "2048px Texture";
}

/**
 * Staged Current vs New media replace — crop + visual tune (finish), fail-safe
 * "Are you sure?" confirmation, Cancel/Discard, Retry / Keep Current, abortable upload.
 * Live assets stay untouched until Yes, Replace Everywhere succeeds.
 */
export default function StagedMediaReplacePanel({
  open,
  sku,
  slot,
  kind,
  currentUrl,
  currentThumbUrl = null,
  sourceUrl = null,
  currentMeta,
  finishCategory = null,
  embedToken,
  initialFile = null,
  preferLoadExisting = false,
  wooSku = null,
  onClose,
  onSuccess,
}: StagedMediaReplacePanelProps) {
  const needsSquareCrop = kind === "finish_swatch" && (slot === "thumb" || slot === "texture_2k");
  const enableVisualTune = kind === "finish_swatch";
  const [step, setStep] = useState<StagedReplaceStep>("stage");
  const [stagedFile, setStagedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [crop, setCrop] = useState<CropBox | null>(null);
  const [tune, setTune] = useState<SwatchTuneAdjustments>(DEFAULT_SWATCH_TUNE);
  const [previewMode, setPreviewMode] = useState<"fit" | "tile">("fit");
  /** Inspection-only zoom — never passed into bakeTunedSwatchFile. */
  const [zoomMode, setZoomMode] = useState<SwatchZoomMode>("fit");
  const [pan, setPan] = useState<SwatchPanOffset>({ ...DEFAULT_SWATCH_PAN });
  const [lightingPreset, setLightingPreset] =
    useState<OnProductLightingPreset>(DEFAULT_ON_PRODUCT_LIGHTING);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [loadingExisting, setLoadingExisting] = useState(false);
  const [confirmPreviewUrl, setConfirmPreviewUrl] = useState<string | null>(null);
  /** Baked upload candidate — separate from staged source so Go Back keeps original tune state. */
  const [uploadCandidate, setUploadCandidate] = useState<File | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const confirmPreviewRef = useRef<string | null>(null);
  const confirmLockRef = useRef(false);
  const openedWithFileRef = useRef(false);

  const resetInspectionTools = useCallback(() => {
    const z = resetSwatchZoomPan();
    setZoomMode(z.zoomMode);
    setPan(z.pan);
    setLightingPreset(DEFAULT_ON_PRODUCT_LIGHTING);
  }, []);

  const existingSource =
    sourceUrl || currentUrl || currentThumbUrl || null;

  const revokePreview = useCallback(() => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setPreviewUrl(null);
  }, []);

  const revokeConfirmPreview = useCallback(() => {
    if (confirmPreviewRef.current) {
      URL.revokeObjectURL(confirmPreviewRef.current);
      confirmPreviewRef.current = null;
    }
    setConfirmPreviewUrl(null);
  }, []);

  const resetStaged = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    revokePreview();
    revokeConfirmPreview();
    setStagedFile(null);
    setNatural(null);
    setCrop(null);
    setTune(resetSwatchTune());
    setPreviewMode("fit");
    resetInspectionTools();
    setError(null);
    setBusy(false);
    setProgress(null);
    setLoadingExisting(false);
    setUploadCandidate(null);
    setStep("stage");
    confirmLockRef.current = false;
    openedWithFileRef.current = false;
    if (inputRef.current) inputRef.current.value = "";
  }, [resetInspectionTools, revokeConfirmPreview, revokePreview]);

  const discardAndClose = useCallback(() => {
    resetStaged();
    onClose();
  }, [onClose, resetStaged]);

  const stageFile = useCallback(
    (file: File) => {
      setError(null);
      if (!isSupportedSwatchImageFile(file)) {
        setError(
          "Unsupported or empty image file. Use JPEG, PNG, or WebP. Your current image was kept.",
        );
        setStagedFile(null);
        revokePreview();
        setNatural(null);
        setCrop(null);
        setStep("stage");
        return;
      }
      // Phase 5.1: refuse > 50 MiB before any presign / upload starts.
      const tooLarge = checkStagedImageSize(file);
      if (tooLarge) {
        setError(tooLarge);
        setStagedFile(null);
        revokePreview();
        setNatural(null);
        setCrop(null);
        setStep("stage");
        return;
      }
      revokePreview();
      revokeConfirmPreview();
      const url = URL.createObjectURL(file);
      previewUrlRef.current = url;
      setPreviewUrl(url);
      setStagedFile(file);
      setUploadCandidate(null);
      setNatural(null);
      setCrop(null);
      setTune(resetSwatchTune());
      resetInspectionTools();
      setStep(enableVisualTune ? "tune" : "stage");
    },
    [enableVisualTune, resetInspectionTools, revokeConfirmPreview, revokePreview],
  );

  const loadExistingSource = useCallback(async () => {
    if (!existingSource || busy || loadingExisting) return;
    setLoadingExisting(true);
    setError(null);
    try {
      const name =
        currentMeta?.filename?.split(/[/\\]/).pop() ||
        `${sku}-existing-image.jpg`;
      const file = await fetchUrlAsFile(existingSource, name, embedToken);
      stageFile(file);
    } catch (err: unknown) {
      setError(
        classifyStageError(
          err instanceof Error ? err.message : "Could not load existing image",
          "load",
        ),
      );
    } finally {
      setLoadingExisting(false);
    }
  }, [
    busy,
    currentMeta?.filename,
    embedToken,
    existingSource,
    loadingExisting,
    sku,
    stageFile,
  ]);

  useEffect(() => {
    if (!open) {
      resetStaged();
      return;
    }
    if (initialFile) {
      openedWithFileRef.current = true;
      stageFile(initialFile);
      return;
    }
    if (preferLoadExisting && existingSource && !openedWithFileRef.current) {
      openedWithFileRef.current = true;
      void loadExistingSource();
    }
  }, [
    open,
    initialFile,
    preferLoadExisting,
    existingSource,
    resetStaged,
    stageFile,
    loadExistingSource,
  ]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
      if (confirmPreviewRef.current) URL.revokeObjectURL(confirmPreviewRef.current);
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

  const canAdvanceToConfirm =
    Boolean(stagedFile) &&
    !busy &&
    !loadingExisting &&
    !error?.toLowerCase().includes("unsupported") &&
    cropValid &&
    (!needsSquareCrop || (natural != null && crop != null));

  const canConfirmReplace =
    canAdvanceToConfirm && step === "confirm" && !confirmLockRef.current;

  const propagationLines = useMemo(
    () => swatchReplacePropagationSummary({ sku, slot, kind }),
    [sku, slot, kind],
  );

  const cssFilter = enableVisualTune ? swatchTuneCssFilter(tune) : "none";
  const rotDeg = enableVisualTune ? totalRotationDeg(tune) : 0;

  async function prepareConfirmStep() {
    if (!canAdvanceToConfirm || !stagedFile || !previewUrl) return;
    setBusy(true);
    setError(null);
    try {
      let safeCrop = crop;
      if (needsSquareCrop) {
        if (!natural || !crop) {
          setError(`Crop must be at least ${MIN_CROP_SIDE_PX}px on each side.`);
          setBusy(false);
          return;
        }
        safeCrop = clampCropBox(crop, natural.w, natural.h);
        if (safeCrop.cropSidePx < MIN_CROP_SIDE_PX) {
          setError(`Crop must be at least ${MIN_CROP_SIDE_PX}px on each side.`);
          setBusy(false);
          return;
        }
      }
      // Phase 5.1: photographer masters with no crop / tune keep their original bytes
      // (no lossy canvas re-encode); the server strips EXIF / GPS at commit.
      const skipReencode = shouldSkipBrowserReencode({
        kind,
        needsSquareCrop,
        hasTuneAdjustments: enableVisualTune && hasSwatchTuneAdjustments(tune),
      });
      const baked = skipReencode
        ? stagedFile
        : await bakeTunedSwatchFile({
            imageUrl: previewUrl,
            crop: safeCrop,
            needsSquareCrop,
            tune: enableVisualTune ? tune : DEFAULT_SWATCH_TUNE,
            filename: stagedFile.name,
            sourceType: stagedFile.type,
          });
      const bakedTooLarge = checkStagedImageSize(baked);
      if (bakedTooLarge) {
        setError(bakedTooLarge);
        return;
      }
      revokeConfirmPreview();
      const url = URL.createObjectURL(baked);
      confirmPreviewRef.current = url;
      setConfirmPreviewUrl(url);
      setUploadCandidate(baked);
      setStep("confirm");
    } catch (err: unknown) {
      setError(
        classifyStageError(
          err instanceof Error ? err.message : "Could not bake tuned preview",
          "bake",
        ),
      );
    } finally {
      setBusy(false);
    }
  }

  async function confirmReplaceEverywhere() {
    const fileToUpload = uploadCandidate || stagedFile;
    if (step !== "confirm" || !fileToUpload || confirmLockRef.current || busy) return;
    confirmLockRef.current = true;
    setBusy(true);
    setProgress(0);
    setError(null);
    const ac = new AbortController();
    abortRef.current = ac;
    try {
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
    if (step === "confirm") {
      void confirmReplaceEverywhere();
      return;
    }
    void prepareConfirmStep();
  }

  if (!open) return null;

  const currentDisplayUrl = currentUrl || currentThumbUrl;
  const title =
    step === "confirm"
      ? `Are you sure? Replace ${slotLabel(slot, kind)} · ${sku}`
      : `Update Swatch Image · ${slotLabel(slot, kind)} · ${sku}`;

  return (
    <div
      data-testid="staged-media-replace-panel"
      data-slot={slot}
      data-kind={kind}
      data-sku={sku}
      data-step={step}
      className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/50 p-3 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div className="flex max-h-[calc(100dvh-1.5rem)] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2">
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-slate-900">{title}</h2>
            <p className="text-[10px] text-slate-600">
              {step === "confirm"
                ? "Fail-safe confirmation — Yes replaces Hub / 3D / Woo-linked assets; Go Back keeps live images."
                : "Current vs Tuned — Confirm only after Are you sure?; Cancel / Discard leaves live assets unchanged."}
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

        {step === "confirm" ? (
          <div className="grid min-h-0 flex-1 gap-3 overflow-auto p-3 md:grid-cols-2">
            <section
              data-testid="staged-replace-confirm-current"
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
                <div className="flex aspect-square items-center justify-center rounded-md border border-dashed border-slate-300 bg-white text-xs text-slate-600">
                  No prior image — Replace will set the first asset.
                </div>
              )}
            </section>
            <section
              data-testid="staged-replace-confirm-final"
              className="flex flex-col gap-2 rounded-lg border border-amber-300 bg-amber-50/40 p-3"
            >
              <h3 className="text-[11px] font-semibold uppercase tracking-wide text-amber-950">
                Final Tuned Image
              </h3>
              {confirmPreviewUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={confirmPreviewUrl}
                  alt={`Final tuned ${sku}`}
                  className={`w-full rounded-md border border-amber-200 bg-white object-contain ${
                    needsSquareCrop ? "aspect-square" : "max-h-72"
                  }`}
                />
              ) : (
                <div className="flex aspect-square items-center justify-center text-xs text-slate-600">
                  Preparing final preview…
                </div>
              )}
            </section>
            <section
              data-testid="staged-replace-propagation"
              className="md:col-span-2 rounded-lg border border-slate-200 bg-white p-3"
            >
              <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-700">
                Stack-wide update · {sku}
                {currentMeta?.displayName ? ` · ${currentMeta.displayName}` : ""}
              </h3>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-[12px] text-slate-800">
                {propagationLines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
              <p className="mt-2 text-[11px] text-slate-600">
                Are you sure? This writes Hub Catalog finish/swatch fields and revalidates studio
                previews. Woo picks up cache-busted URLs without flipping ledger or mutation modes.
              </p>
            </section>
          </div>
        ) : (
          <div className="grid min-h-0 flex-1 gap-3 overflow-auto p-3 lg:grid-cols-[1fr_1.2fr]">
            {enableVisualTune && stagedFile ? (
              <div
                className="lg:col-span-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2"
                data-testid="staged-replace-zoom-controls"
              >
                <div className="inline-flex flex-wrap rounded-md border border-slate-200 bg-slate-50 p-0.5">
                  {ZOOM_MODES.map((z) => (
                    <button
                      key={z.id}
                      type="button"
                      data-testid={`staged-replace-zoom-${z.id}`}
                      disabled={busy}
                      onClick={() => {
                        setZoomMode(z.id);
                        if (z.id === "fit") setPan({ ...DEFAULT_SWATCH_PAN });
                      }}
                      className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                        zoomMode === z.id
                          ? "bg-slate-900 text-white"
                          : "text-slate-700 hover:bg-slate-100"
                      }`}
                    >
                      {z.label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  data-testid="staged-replace-zoom-reset"
                  disabled={busy}
                  onClick={() => {
                    const z = resetSwatchZoomPan();
                    setZoomMode(z.zoomMode);
                    setPan(z.pan);
                  }}
                  className="rounded-md border border-slate-300 bg-white px-2 py-1 text-[10px] font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50"
                >
                  Reset Zoom
                </button>
                <p className="w-full text-[10px] text-slate-500 sm:w-auto">
                  Zoom / pan is inspection-only and never baked into the exported swatch.
                  {isZoomPannable(zoomMode) ? " Drag either pane to pan both in lockstep." : ""}
                </p>
              </div>
            ) : null}
            <section
              data-testid="staged-replace-current"
              className="flex flex-col gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3"
            >
              <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-700">
                Current Live Swatch
              </h3>
              {currentDisplayUrl ? (
                enableVisualTune && isZoomPannable(zoomMode) ? (
                  <SyncZoomImage
                    src={currentDisplayUrl}
                    alt={`Current ${sku}`}
                    zoomMode={zoomMode}
                    pan={pan}
                    onPanChange={setPan}
                    square={needsSquareCrop}
                    testId="staged-replace-current-zoom"
                    disabled={busy}
                  />
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={currentDisplayUrl}
                    alt={`Current ${sku}`}
                    data-testid="staged-replace-current-fit"
                    className={`w-full rounded-md border border-slate-200 bg-white object-contain ${
                      needsSquareCrop ? "aspect-square" : "max-h-72"
                    }`}
                  />
                )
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
                    <dt className="font-semibold text-slate-500">Finish</dt>
                    <dd>{currentMeta.displayName}</dd>
                  </div>
                ) : null}
                <div>
                  <dt className="font-semibold text-slate-500">Assets</dt>
                  <dd className="text-[10px]">
                    Thumb: {currentThumbUrl || currentUrl ? "yes" : "missing"} · 2K:{" "}
                    {slot === "texture_2k" && currentUrl
                      ? "yes"
                      : currentUrl && slot !== "thumb"
                        ? "yes"
                        : "—"}
                  </dd>
                </div>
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
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-700">
                  New Tuned Preview
                </h3>
                {stagedFile && needsSquareCrop ? (
                  <div
                    className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5"
                    data-testid="staged-replace-preview-mode"
                  >
                    <button
                      type="button"
                      data-testid="staged-replace-preview-fit"
                      disabled={busy}
                      onClick={() => setPreviewMode("fit")}
                      className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                        previewMode === "fit"
                          ? "bg-slate-900 text-white"
                          : "text-slate-700 hover:bg-slate-100"
                      }`}
                    >
                      1:1 Crop
                    </button>
                    <button
                      type="button"
                      data-testid="staged-replace-preview-tile"
                      disabled={busy}
                      onClick={() => setPreviewMode("tile")}
                      className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-semibold ${
                        previewMode === "tile"
                          ? "bg-slate-900 text-white"
                          : "text-slate-700 hover:bg-slate-100"
                      }`}
                    >
                      <Grid3X3 className="h-3 w-3" /> Tile 2×2
                    </button>
                  </div>
                ) : null}
              </div>

              {stagedFile ? (
                <button
                  type="button"
                  data-testid="staged-replace-change-file"
                  disabled={busy}
                  onClick={() => inputRef.current?.click()}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-amber-400 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-950 hover:bg-amber-100 disabled:opacity-50"
                >
                  <UploadCloud className="h-3.5 w-3.5" />
                  Upload new replacement
                </button>
              ) : null}

              {!stagedFile || !previewUrl ? (
                <div className="flex flex-col gap-2">
                  <button
                    type="button"
                    data-testid="staged-replace-choose-file"
                    disabled={busy || loadingExisting}
                    onClick={() => inputRef.current?.click()}
                    className="flex aspect-[4/3] flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed border-slate-300 bg-slate-50 text-xs font-semibold text-slate-700 hover:border-amber-400 hover:bg-amber-50 disabled:opacity-50"
                  >
                    <UploadCloud className="h-5 w-5" />
                    Choose JPEG / PNG / WebP from disk
                  </button>
                  {existingSource ? (
                    <button
                      type="button"
                      data-testid="staged-replace-load-existing"
                      disabled={busy || loadingExisting}
                      onClick={() => void loadExistingSource()}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                    >
                      {loadingExisting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : null}
                      Load existing raw / source swatch for tuning
                    </button>
                  ) : null}
                </div>
              ) : previewMode === "tile" && needsSquareCrop ? (
                <div
                  data-testid="staged-replace-tile-preview"
                  className="aspect-square w-full overflow-hidden rounded-md border border-slate-200"
                  style={{
                    backgroundImage: `url(${previewUrl})`,
                    backgroundSize: SWATCH_TILE_2X2_BACKGROUND_SIZE,
                    backgroundRepeat: "repeat",
                    filter: cssFilter,
                    transform: rotDeg ? `rotate(${rotDeg}deg) scale(1.15)` : undefined,
                  }}
                  role="img"
                  aria-label={`Tile 2×2 seamless preview for ${sku}`}
                />
              ) : enableVisualTune && isZoomPannable(zoomMode) ? (
                <SyncZoomImage
                  src={previewUrl}
                  alt={`New ${sku}`}
                  zoomMode={zoomMode}
                  pan={pan}
                  onPanChange={setPan}
                  filter={cssFilter}
                  rotateDeg={rotDeg}
                  square={needsSquareCrop}
                  testId="staged-replace-new-zoom"
                  disabled={busy}
                />
              ) : needsSquareCrop ? (
                <div
                  className="flex max-h-[360px] justify-center overflow-auto"
                  style={{ filter: cssFilter }}
                >
                  <div style={{ transform: rotDeg ? `rotate(${rotDeg}deg)` : undefined }}>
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
                        setNatural((prev) =>
                          prev?.w === w && prev?.h === h ? prev : { w, h },
                        );
                        setCrop((prev) => prev ?? defaultCenteredCrop(w, h));
                      }}
                      disabled={busy}
                    />
                  </div>
                </div>
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={previewUrl}
                  alt={`New ${sku}`}
                  className="max-h-72 w-full rounded-md border border-slate-200 object-contain"
                  style={{
                    filter: cssFilter,
                    transform: rotDeg ? `rotate(${rotDeg}deg)` : undefined,
                  }}
                />
              )}

              {stagedFile ? (
                <p className="text-[11px] text-slate-600" data-testid="staged-replace-file-meta">
                  {stagedFile.name} · {(stagedFile.size / 1024).toFixed(1)} KB
                  {natural ? ` · ${natural.w}×${natural.h}px` : ""}
                </p>
              ) : null}
              {needsSquareCrop && crop && natural ? (
                <p
                  className="font-mono text-[10px] text-slate-600"
                  data-testid="staged-replace-crop-readout"
                >
                  crop x {crop.cropX} · y {crop.cropY} · side {crop.cropSidePx}px
                  {crop.cropSidePx < MIN_CROP_SIDE_PX
                    ? ` · below min ${MIN_CROP_SIDE_PX}px`
                    : ""}
                </p>
              ) : null}

              {enableVisualTune && stagedFile ? (
                <div
                  data-testid="staged-replace-tune-controls"
                  className="space-y-2 rounded-lg border border-slate-100 bg-slate-50 p-2"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid="staged-replace-rotate-90"
                      disabled={busy}
                      onClick={() =>
                        setTune((t) => ({
                          ...t,
                          rotation90: nextRotation90(t.rotation90),
                        }))
                      }
                      className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50"
                    >
                      <RotateCw className="h-3 w-3" /> Rotate 90°
                    </button>
                    <button
                      type="button"
                      data-testid="staged-replace-reset-tune"
                      disabled={busy}
                      onClick={() => {
                        setTune(resetSwatchTune());
                        if (natural) setCrop(defaultCenteredCrop(natural.w, natural.h));
                        resetInspectionTools();
                      }}
                      className="rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50"
                    >
                      Reset Adjustments
                    </button>
                  </div>
                  {(
                    [
                      ["fineAngleDeg", "Level (°)", -15, 15, 0.1],
                      ["brightness", "Brightness", -100, 100, 1],
                      ["contrast", "Contrast", -100, 100, 1],
                      ["saturation", "Saturation", -100, 100, 1],
                      ["warmth", "Warmth / WB", -100, 100, 1],
                      ["clarity", "Texture clarity", 0, 100, 1],
                    ] as const
                  ).map(([key, label, min, max, stepSize]) => (
                    <label
                      key={key}
                      className="grid grid-cols-[7rem_1fr_2.5rem] items-center gap-2 text-[10px] font-semibold uppercase tracking-wide text-slate-500"
                    >
                      {label}
                      <input
                        type="range"
                        min={min}
                        max={max}
                        step={stepSize}
                        value={tune[key]}
                        data-testid={`staged-replace-tune-${key}`}
                        disabled={busy}
                        onChange={(e) =>
                          setTune((t) =>
                            normalizeSwatchTune({
                              ...t,
                              [key]: Number(e.target.value),
                            }),
                          )
                        }
                      />
                      <span className="font-mono text-[10px] normal-case text-slate-700">
                        {tune[key]}
                      </span>
                    </label>
                  ))}
                </div>
              ) : null}

              <input
                ref={inputRef}
                type="file"
                accept={SWATCH_IMAGE_ACCEPT}
                className="hidden"
                data-testid="staged-replace-file-input"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) stageFile(file);
                }}
              />
            </section>

            {enableVisualTune && stagedFile && previewUrl ? (
              <div className="lg:col-span-2" data-testid="staged-replace-on-product-host">
                <SwatchOnProductPreviewLazy
                  imageUrl={previewUrl}
                  tune={tune}
                  finishCategory={finishCategory}
                  sku={sku}
                  displayName={currentMeta?.displayName ?? null}
                  lightingPreset={lightingPreset}
                  onLightingPresetChange={setLightingPreset}
                  disabled={busy}
                />
              </div>
            ) : null}
          </div>
        )}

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
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              data-testid="staged-replace-discard"
              onClick={discardAndClose}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
            >
              {busy ? "Cancel Upload" : "Cancel / Discard"}
            </button>
            {step === "confirm" ? (
              <button
                type="button"
                data-testid="staged-replace-go-back"
                disabled={busy}
                onClick={() => {
                  setError(null);
                  setStep(enableVisualTune ? "tune" : "stage");
                }}
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-40"
              >
                Go Back
              </button>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            {busy && progress != null ? (
              <span
                data-testid="staged-replace-progress"
                className="text-[11px] font-medium text-slate-600"
              >
                Uploading {progress}%
              </span>
            ) : null}
            {step === "confirm" ? (
              <button
                type="button"
                data-testid="staged-replace-confirm-everywhere"
                disabled={
                  !canConfirmReplace ||
                  busy ||
                  !confirmPreviewUrl ||
                  !(uploadCandidate || stagedFile)
                }
                onClick={() => void confirmReplaceEverywhere()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-700 px-3 py-2 text-xs font-semibold text-white hover:bg-amber-800 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {busy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Replace className="h-3.5 w-3.5" />
                )}
                {busy ? "Replacing…" : "Yes, Replace Everywhere"}
              </button>
            ) : (
              <button
                type="button"
                data-testid="staged-replace-confirm"
                disabled={!canAdvanceToConfirm || busy}
                onClick={() => void prepareConfirmStep()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {busy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Replace className="h-3.5 w-3.5" />
                )}
                {busy ? "Preparing…" : "Review & Confirm…"}
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}

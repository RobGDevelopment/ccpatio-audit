"use client";

/**
 * Phase 3 guided camera capture component (Floor stock + 4-angle product gallery).
 * - Uses explicit JPEG/PNG/WebP accept list.
 * - Separate "Take photo" (`capture="environment"`) and "Choose photo" inputs.
 * - Downsamples previews via `createImageBitmap(file, { resizeWidth: 512 })` for advisory checks.
 * - Uploads bytes directly to signed storage URL with 3-attempt fresh-sign retry.
 */
import { useCallback, useRef, useState } from "react";
import {
  ANGLE_SLOTS,
  evaluateDownsampledQuality,
  PRODUCT_WARN_PIXELS,
  type AngleSlot,
  type QualityGateMode,
} from "@/lib/camera/quality-thresholds";
import { putFileToSignedUrl } from "@/lib/image-upload";
import { isMobileSkuParam, M_COPY } from "@/lib/m/m-copy";

export const MOBILE_PHOTO_ACCEPT = "image/jpeg,image/png,image/webp";

const ALLOWED_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_UPLOAD_ATTEMPTS = 3;

const ANGLE_LABELS: Record<AngleSlot, string> = {
  front: M_COPY.captureAngleFront,
  three_quarter: M_COPY.captureAngleThreeQuarter,
  detail: M_COPY.captureAngleDetail,
  lifestyle: M_COPY.captureAngleLifestyle,
};

type SlotState = {
  status: "idle" | "uploading" | "saved" | "error";
  progressText: string | null;
  warnings: string[];
  error: string | null;
  width: number | null;
  height: number | null;
};

const EMPTY_SLOT: SlotState = {
  status: "idle",
  progressText: null,
  warnings: [],
  error: null,
  width: null,
  height: null,
};

type SignResponseBody =
  | { ok: true; finalKey: string; signedUrl: string; expiresInSec: number }
  | { ok: false; error?: string; message?: string };

type CommitResponseBody =
  | { ok: true; masterUrl: string; width: number; height: number; warning: string | null }
  | { ok: false; error?: string; message?: string };

async function runAdvisoryCheck(
  file: File,
  target: "floor_stock" | "gallery_slot",
  mode: QualityGateMode,
): Promise<{ warnings: string[]; width: number | null; height: number | null }> {
  if (typeof createImageBitmap !== "function" || typeof document === "undefined") {
    return { warnings: [], width: null, height: null };
  }
  let fullMetaBitmap: ImageBitmap | null = null;
  let smallBitmap: ImageBitmap | null = null;
  try {
    smallBitmap = await createImageBitmap(file, { resizeWidth: 512 });
    const width = Math.max(1, smallBitmap.width);
    const height = Math.max(1, smallBitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return { warnings: [], width: null, height: null };
    ctx.drawImage(smallBitmap, 0, 0, width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    canvas.width = 0;
    canvas.height = 0;

    // Best-effort read of native pixel dimensions without drawing full-res canvas.
    let nativeWidth: number | undefined;
    let nativeHeight: number | undefined;
    try {
      fullMetaBitmap = await createImageBitmap(file);
      nativeWidth = fullMetaBitmap.width;
      nativeHeight = fullMetaBitmap.height;
    } catch {
      nativeWidth = undefined;
      nativeHeight = undefined;
    }

    const quality = evaluateDownsampledQuality({
      width,
      height,
      rgba: imageData.data,
      nativeWidth,
      nativeHeight,
      target,
      mode,
    });
    return {
      warnings: quality.warnings,
      width: nativeWidth ?? null,
      height: nativeHeight ?? null,
    };
  } catch {
    return { warnings: [], width: null, height: null };
  } finally {
    smallBitmap?.close?.();
    fullMetaBitmap?.close?.();
  }
}

export function GuidedCameraCapture({
  initialSku = "",
  initialTarget = "floor_stock",
  canEditGallery,
  qualityMode,
}: {
  initialSku?: string;
  initialTarget?: "floor_stock" | "gallery_slot";
  canEditGallery: boolean;
  qualityMode: QualityGateMode;
}) {
  const [target, setTarget] = useState<"floor_stock" | "gallery_slot">(
    initialTarget === "gallery_slot" && canEditGallery ? "gallery_slot" : "floor_stock",
  );
  const [sku, setSku] = useState(initialSku.toUpperCase());
  const [websitePhoto, setWebsitePhoto] = useState(false);
  const [activeSlot, setActiveSlot] = useState<AngleSlot>("front");
  const [slots, setSlots] = useState<Record<AngleSlot, SlotState>>({
    front: EMPTY_SLOT,
    three_quarter: EMPTY_SLOT,
    detail: EMPTY_SLOT,
    lifestyle: EMPTY_SLOT,
  });
  const [floorState, setFloorState] = useState<SlotState>(EMPTY_SLOT);
  const [busy, setBusy] = useState(false);

  const cameraInputRef = useRef<HTMLInputElement>(null);
  const libraryInputRef = useRef<HTMLInputElement>(null);

  const updateCurrentState = useCallback(
    (patch: SlotState, currentTarget: "floor_stock" | "gallery_slot", slot: AngleSlot) => {
      if (currentTarget === "floor_stock") {
        setFloorState(patch);
      } else {
        setSlots((prev) => ({ ...prev, [slot]: patch }));
      }
    },
    [],
  );

  const handleFile = useCallback(
    async (file: File | null) => {
      if (!file) return;
      const cleanSku = sku.trim().toUpperCase();
      const currentTarget = target;
      const currentSlot = activeSlot;

      if (!isMobileSkuParam(cleanSku)) {
        updateCurrentState(
          {
            status: "error",
            progressText: null,
            warnings: [],
            error: M_COPY.captureInvalidSku,
            width: null,
            height: null,
          },
          currentTarget,
          currentSlot,
        );
        return;
      }

      const mime = (file.type || "").trim().toLowerCase();
      if (!ALLOWED_MIMES.has(mime)) {
        updateCurrentState(
          {
            status: "error",
            progressText: null,
            warnings: [],
            error: M_COPY.captureSwatchError415,
            width: null,
            height: null,
          },
          currentTarget,
          currentSlot,
        );
        return;
      }

      setBusy(true);
      updateCurrentState(
        {
          status: "uploading",
          progressText: M_COPY.captureUploading,
          warnings: [],
          error: null,
          width: null,
          height: null,
        },
        currentTarget,
        currentSlot,
      );

      const advisory = await runAdvisoryCheck(file, currentTarget, qualityMode);

      let lastError: string = M_COPY.captureUploadFailed;
      let succeeded = false;

      for (let attempt = 1; attempt <= MAX_UPLOAD_ATTEMPTS; attempt += 1) {
        if (attempt > 1) {
          updateCurrentState(
            {
              status: "uploading",
              progressText: M_COPY.captureRetrying,
              warnings: advisory.warnings,
              error: null,
              width: advisory.width,
              height: advisory.height,
            },
            currentTarget,
            currentSlot,
          );
        }

        try {
          const signPayload =
            currentTarget === "floor_stock"
              ? {
                  target: "floor_stock" as const,
                  globalSku: cleanSku,
                  mime,
                  byteSize: file.size,
                  website: websitePhoto,
                }
              : {
                  target: "gallery_slot" as const,
                  globalSku: cleanSku,
                  slot: currentSlot,
                  mime,
                  byteSize: file.size,
                };

          const signRes = await fetch("/api/m/photos/sign", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(signPayload),
          });
          const signJson = (await signRes.json().catch(() => ({}))) as SignResponseBody;

          if (!signRes.ok || !signJson.ok) {
            const msg =
              (!signJson.ok && signJson.message) ||
              (signRes.status === 401 ? M_COPY.captureSignInAgain : null) ||
              (signRes.status === 413
                ? M_COPY.captureSwatchError413
                : signRes.status === 415
                  ? M_COPY.captureSwatchError415
                  : signRes.status === 503
                    ? M_COPY.captureStoragePaused
                    : M_COPY.captureUploadFailed);
            lastError = msg;
            if (signRes.status >= 400 && signRes.status < 500) break;
            continue;
          }

          const putRes = await putFileToSignedUrl(signJson.signedUrl, file, mime);
          if (!putRes.ok) {
            lastError = putRes.error;
            continue;
          }

          const commitPayload =
            currentTarget === "floor_stock"
              ? {
                  target: "floor_stock" as const,
                  globalSku: cleanSku,
                  finalKey: signJson.finalKey,
                  website: websitePhoto,
                }
              : {
                  target: "gallery_slot" as const,
                  globalSku: cleanSku,
                  slot: currentSlot,
                  finalKey: signJson.finalKey,
                };

          const commitRes = await fetch("/api/m/photos/commit", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(commitPayload),
          });
          const commitJson = (await commitRes.json().catch(() => ({}))) as CommitResponseBody;

          if (!commitRes.ok || !commitJson.ok) {
            const msg =
              (!commitJson.ok && commitJson.message) ||
              (commitRes.status === 401 ? M_COPY.captureSignInAgain : null) ||
              (commitRes.status === 413
                ? M_COPY.captureSwatchError413
                : commitRes.status === 415
                  ? M_COPY.captureSwatchError415
                  : commitRes.status === 422
                    ? M_COPY.captureError422
                    : M_COPY.captureUploadFailed);
            lastError = msg;
            if (commitRes.status >= 400 && commitRes.status < 500) break;
            continue;
          }

          const finalWarnings = [...advisory.warnings];
          if (commitJson.warning && !finalWarnings.includes(commitJson.warning)) {
            finalWarnings.unshift(commitJson.warning);
          } else if (
            commitJson.width * commitJson.height < PRODUCT_WARN_PIXELS &&
            !finalWarnings.some((w) => w.includes("12 MP"))
          ) {
            finalWarnings.unshift(M_COPY.captureBelowRecommendedWarning);
          }

          updateCurrentState(
            {
              status: "saved",
              progressText:
                finalWarnings.length > 0 ? M_COPY.captureSavedWithWarning : M_COPY.captureSaved,
              warnings: finalWarnings,
              error: null,
              width: commitJson.width,
              height: commitJson.height,
            },
            currentTarget,
            currentSlot,
          );
          succeeded = true;
          break;
        } catch {
          lastError = M_COPY.captureUploadFailed;
        }
      }

      if (!succeeded) {
        updateCurrentState(
          {
            status: "error",
            progressText: null,
            warnings: advisory.warnings,
            error: lastError,
            width: advisory.width,
            height: advisory.height,
          },
          currentTarget,
          currentSlot,
        );
      }

      setBusy(false);
    },
    [activeSlot, qualityMode, sku, target, updateCurrentState, websitePhoto],
  );

  const currentState = target === "floor_stock" ? floorState : slots[activeSlot];

  return (
    <section className="m-card" aria-label="Product photo capture">
      <div className="m-row" style={{ marginBottom: 12 }}>
        <button
          type="button"
          className="m-btn"
          data-variant={target === "floor_stock" ? "primary" : undefined}
          onClick={() => setTarget("floor_stock")}
          disabled={busy}
        >
          {M_COPY.captureTargetFloorStock}
        </button>
        <button
          type="button"
          className="m-btn"
          data-variant={target === "gallery_slot" ? "primary" : undefined}
          onClick={() => setTarget("gallery_slot")}
          disabled={busy || !canEditGallery}
        >
          {M_COPY.captureTargetGallery}
        </button>
      </div>

      {!canEditGallery ? (
        <p className="m-muted" style={{ marginBottom: 12 }}>
          {M_COPY.captureGalleryEditRequired}
        </p>
      ) : null}

      <p className="m-muted" style={{ marginBottom: 12, fontSize: 14 }}>
        {qualityMode === "enforce"
          ? M_COPY.captureQualityEnforceBadge
          : M_COPY.captureQualityAdvisoryBadge}
      </p>

      <label className="m-label" htmlFor="m-capture-sku">
        {M_COPY.captureSkuLabel}
      </label>
      <input
        id="m-capture-sku"
        className="m-input"
        type="text"
        value={sku}
        onChange={(e) => setSku(e.target.value.toUpperCase())}
        placeholder={M_COPY.captureSkuPlaceholder}
        autoCapitalize="characters"
        autoComplete="off"
        maxLength={80}
        disabled={busy}
        style={{ marginBottom: 12 }}
      />

      {target === "floor_stock" ? (
        <label className="m-check" style={{ marginBottom: 12 }}>
          <input
            type="checkbox"
            checked={websitePhoto}
            onChange={(e) => setWebsitePhoto(e.target.checked)}
            disabled={busy}
          />
          <span>{M_COPY.captureWebsiteLabel}</span>
        </label>
      ) : (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
            gap: 8,
            marginBottom: 12,
          }}
          role="group"
          aria-label="Angle slots"
        >
          {ANGLE_SLOTS.map((slot) => {
            const st = slots[slot];
            const selected = slot === activeSlot;
            const badge = st.status === "saved" ? " ✓" : st.status === "error" ? " !" : "";
            return (
              <button
                key={slot}
                type="button"
                className="m-btn"
                data-slot={slot}
                data-variant={selected ? "primary" : undefined}
                onClick={() => setActiveSlot(slot)}
                disabled={busy}
              >
                {ANGLE_LABELS[slot]}
                {badge}
              </button>
            );
          })}
        </div>
      )}

      {/* Explicit JPEG/PNG/WebP accept list (excludes HEIC). */}
      <input
        ref={cameraInputRef}
        type="file"
        accept={MOBILE_PHOTO_ACCEPT}
        capture="environment"
        data-capture-input="camera"
        style={{ display: "none" }}
        onChange={(e) => {
          const file = e.target.files?.[0] ?? null;
          e.target.value = "";
          void handleFile(file);
        }}
      />
      <input
        ref={libraryInputRef}
        type="file"
        accept={MOBILE_PHOTO_ACCEPT}
        data-capture-input="library"
        style={{ display: "none" }}
        onChange={(e) => {
          const file = e.target.files?.[0] ?? null;
          e.target.value = "";
          void handleFile(file);
        }}
      />

      <div className="m-row">
        <button
          type="button"
          className="m-btn"
          data-variant="primary"
          disabled={busy}
          onClick={() => cameraInputRef.current?.click()}
        >
          {M_COPY.captureTakePhoto}
        </button>
        <button
          type="button"
          className="m-btn"
          disabled={busy}
          onClick={() => libraryInputRef.current?.click()}
        >
          {M_COPY.captureChoosePhoto}
        </button>
      </div>

      {currentState.status === "uploading" && currentState.progressText ? (
        <div className="m-notice" role="status" style={{ marginTop: 12 }}>
          {currentState.progressText}
        </div>
      ) : null}

      {currentState.status === "saved" ? (
        <div
          className="m-notice"
          data-tone={currentState.warnings.length > 0 ? "warn" : undefined}
          role="status"
          style={{ marginTop: 12 }}
        >
          <p style={{ margin: 0, fontWeight: 700 }}>{currentState.progressText}</p>
          {currentState.width && currentState.height ? (
            <p className="m-meta" style={{ marginTop: 4 }}>
              Saved size: {currentState.width} × {currentState.height} px
            </p>
          ) : null}
          {currentState.warnings.map((w) => (
            <p key={w} className="m-meta" style={{ marginTop: 4 }}>
              {w}
            </p>
          ))}
        </div>
      ) : null}

      {currentState.status === "error" && currentState.error ? (
        <div className="m-notice" data-tone="err" role="alert" style={{ marginTop: 12 }}>
          {currentState.error}
        </div>
      ) : null}
    </section>
  );
}

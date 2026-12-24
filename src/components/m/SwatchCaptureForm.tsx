"use client";

/**
 * Phase 3 physical swatch capture form.
 * Stages new swatches directly into finish_intake with status="pending" (insert-only).
 * Sample W x H is client-only scale math (pixels-per-inch readout).
 */
import { useCallback, useMemo, useRef, useState } from "react";
import {
  validateSwatchSpec,
  type SwatchMaterialClass,
} from "@/lib/camera/quality-thresholds";
import { putFileToSignedUrl } from "@/lib/image-upload";
import { M_COPY } from "@/lib/m/m-copy";

export const MOBILE_SWATCH_ACCEPT = "image/jpeg,image/png,image/webp";
const ALLOWED_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_UPLOAD_ATTEMPTS = 3;

const MATERIAL_OPTIONS: ReadonlyArray<{ value: SwatchMaterialClass; label: string }> = [
  { value: "sunbrella", label: M_COPY.captureMaterialSunbrella },
  { value: "ultraleather", label: M_COPY.captureMaterialUltraleather },
  { value: "dekton", label: M_COPY.captureMaterialDekton },
  { value: "powder", label: M_COPY.captureMaterialPowder },
  { value: "addon", label: M_COPY.captureMaterialAddon },
];

type SignResponseBody =
  | { ok: true; finalKey: string; signedUrl: string; expiresInSec: number }
  | { ok: false; error?: string; message?: string };

type CommitResponseBody =
  | { ok: true; masterUrl: string; width: number; height: number; recordId: string | null }
  | { ok: false; error?: string; message?: string };

export function SwatchCaptureForm({ canEditSwatch }: { canEditSwatch: boolean }) {
  const [displayName, setDisplayName] = useState("");
  const [materialClass, setMaterialClass] = useState<SwatchMaterialClass>("sunbrella");
  const [vendorSku, setVendorSku] = useState("");
  const [sampleWidthIn, setSampleWidthIn] = useState("6");
  const [sampleHeightIn, setSampleHeightIn] = useState("6");
  const [patternMode, setPatternMode] = useState<"solid" | "repeat">("solid");
  const [repeatWIn, setRepeatWIn] = useState("");
  const [repeatHIn, setRepeatHIn] = useState("");
  const [nativeSize, setNativeSize] = useState<{ w: number; h: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const cameraRef = useRef<HTMLInputElement>(null);
  const libraryRef = useRef<HTMLInputElement>(null);

  const ppiLabel = useMemo(() => {
    if (!nativeSize) return null;
    const sw = Number(sampleWidthIn);
    const sh = Number(sampleHeightIn);
    if (!Number.isFinite(sw) || sw <= 0 || !Number.isFinite(sh) || sh <= 0) return null;
    const ppiW = Math.round(nativeSize.w / sw);
    const ppiH = Math.round(nativeSize.h / sh);
    return `Estimated detail: ${ppiW} × ${ppiH} px/in`;
  }, [nativeSize, sampleHeightIn, sampleWidthIn]);

  const handleFile = useCallback(
    async (file: File | null) => {
      if (!file) return;
      setStatusMessage(null);
      setErrorMessage(null);

      if (!canEditSwatch) {
        setErrorMessage(M_COPY.captureGalleryEditRequired);
        return;
      }

      const mime = (file.type || "").trim().toLowerCase();
      if (!ALLOWED_MIMES.has(mime)) {
        setErrorMessage(M_COPY.captureSwatchError415);
        return;
      }

      const validated = validateSwatchSpec({
        displayName,
        materialClass,
        vendorSku,
        sampleWidthIn: Number(sampleWidthIn),
        sampleHeightIn: Number(sampleHeightIn),
        patternMode,
        repeatWIn: patternMode === "repeat" ? Number(repeatWIn) : null,
        repeatHIn: patternMode === "repeat" ? Number(repeatHIn) : null,
      });

      if (!validated.ok) {
        setErrorMessage(validated.error);
        return;
      }

      setBusy(true);
      setStatusMessage(M_COPY.captureUploading);

      if (typeof createImageBitmap === "function") {
        try {
          const bmp = await createImageBitmap(file);
          setNativeSize({ w: bmp.width, h: bmp.height });
          bmp.close?.();
        } catch {
          setNativeSize(null);
        }
      }

      let lastError: string = M_COPY.captureUploadFailed;
      let succeeded = false;

      for (let attempt = 1; attempt <= MAX_UPLOAD_ATTEMPTS; attempt += 1) {
        if (attempt > 1) setStatusMessage(M_COPY.captureRetrying);
        try {
          const signRes = await fetch("/api/m/photos/sign", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              target: "swatch",
              mime,
              byteSize: file.size,
            }),
          });
          const signJson = (await signRes.json().catch(() => ({}))) as SignResponseBody;
          if (!signRes.ok || !signJson.ok) {
            lastError =
              (!signJson.ok && signJson.message) ||
              (signRes.status === 401 ? M_COPY.captureSignInAgain : null) ||
              (signRes.status === 503
                ? M_COPY.captureStoragePaused
                : signRes.status === 415
                  ? M_COPY.captureSwatchError415
                  : signRes.status === 413
                    ? M_COPY.captureSwatchError413
                    : M_COPY.captureUploadFailed);
            if (signRes.status >= 400 && signRes.status < 500) break;
            continue;
          }

          const putRes = await putFileToSignedUrl(signJson.signedUrl, file, mime);
          if (!putRes.ok) {
            lastError = putRes.error;
            continue;
          }

          const commitRes = await fetch("/api/m/photos/commit", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              target: "swatch",
              finalKey: signJson.finalKey,
              swatch: validated.value,
            }),
          });
          const commitJson = (await commitRes.json().catch(() => ({}))) as CommitResponseBody;
          if (!commitRes.ok || !commitJson.ok) {
            lastError =
              (!commitJson.ok && commitJson.message) ||
              (commitRes.status === 401 ? M_COPY.captureSignInAgain : null) ||
              (commitRes.status === 415
                ? M_COPY.captureSwatchError415
                : commitRes.status === 422
                  ? M_COPY.captureError422
                  : M_COPY.captureUploadFailed);
            if (commitRes.status >= 400 && commitRes.status < 500) break;
            continue;
          }

          setStatusMessage(M_COPY.captureSwatchSaved);
          setDisplayName("");
          setVendorSku("");
          succeeded = true;
          break;
        } catch {
          lastError = M_COPY.captureUploadFailed;
        }
      }

      if (!succeeded) {
        setStatusMessage(null);
        setErrorMessage(lastError);
      }
      setBusy(false);
    },
    [
      canEditSwatch,
      displayName,
      materialClass,
      patternMode,
      repeatHIn,
      repeatWIn,
      sampleHeightIn,
      sampleWidthIn,
      vendorSku,
    ],
  );

  return (
    <section className="m-card" aria-label={M_COPY.captureSwatchTitle}>
      <h2 className="m-subtitle">{M_COPY.captureSwatchTitle}</h2>
      <p className="m-muted" style={{ marginBottom: 12 }}>
        {M_COPY.captureSwatchSubtitle}
      </p>

      {!canEditSwatch ? (
        <div className="m-notice" data-tone="warn" role="status" style={{ marginBottom: 12 }}>
          {M_COPY.captureGalleryEditRequired}
        </div>
      ) : null}

      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div>
          <label className="m-label" htmlFor="m-swatch-name">
            {M_COPY.captureSwatchNameLabel}
          </label>
          <input
            id="m-swatch-name"
            className="m-input"
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            maxLength={120}
            disabled={busy || !canEditSwatch}
          />
        </div>

        <div>
          <label className="m-label" htmlFor="m-swatch-material">
            {M_COPY.captureSwatchMaterialLabel}
          </label>
          <select
            id="m-swatch-material"
            className="m-input"
            value={materialClass}
            onChange={(e) => setMaterialClass(e.target.value as SwatchMaterialClass)}
            disabled={busy || !canEditSwatch}
          >
            {MATERIAL_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="m-label" htmlFor="m-swatch-vendor">
            {M_COPY.captureSwatchVendorCodeLabel}
          </label>
          <input
            id="m-swatch-vendor"
            className="m-input"
            type="text"
            value={vendorSku}
            onChange={(e) => setVendorSku(e.target.value)}
            maxLength={64}
            disabled={busy || !canEditSwatch}
          />
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
            gap: 12,
          }}
        >
          <div>
            <label className="m-label" htmlFor="m-swatch-w">
              {M_COPY.captureSwatchSampleWidthLabel}
            </label>
            <input
              id="m-swatch-w"
              className="m-input"
              type="number"
              inputMode="decimal"
              min="0.1"
              max="120"
              step="0.1"
              value={sampleWidthIn}
              onChange={(e) => setSampleWidthIn(e.target.value)}
              disabled={busy || !canEditSwatch}
            />
          </div>
          <div>
            <label className="m-label" htmlFor="m-swatch-h">
              {M_COPY.captureSwatchSampleHeightLabel}
            </label>
            <input
              id="m-swatch-h"
              className="m-input"
              type="number"
              inputMode="decimal"
              min="0.1"
              max="120"
              step="0.1"
              value={sampleHeightIn}
              onChange={(e) => setSampleHeightIn(e.target.value)}
              disabled={busy || !canEditSwatch}
            />
          </div>
        </div>

        {ppiLabel ? (
          <p className="m-meta" style={{ margin: 0 }}>
            {ppiLabel}
          </p>
        ) : null}

        <div className="m-row" role="group" aria-label="Pattern mode">
          <button
            type="button"
            className="m-btn"
            data-variant={patternMode === "solid" ? "primary" : undefined}
            onClick={() => setPatternMode("solid")}
            disabled={busy || !canEditSwatch}
          >
            {M_COPY.captureSwatchSolid}
          </button>
          <button
            type="button"
            className="m-btn"
            data-variant={patternMode === "repeat" ? "primary" : undefined}
            onClick={() => setPatternMode("repeat")}
            disabled={busy || !canEditSwatch}
          >
            {M_COPY.captureSwatchRepeat}
          </button>
        </div>

        {patternMode === "repeat" ? (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
              gap: 12,
            }}
          >
            <div>
              <label className="m-label" htmlFor="m-swatch-rw">
                {M_COPY.captureSwatchRepeatWidthLabel}
              </label>
              <input
                id="m-swatch-rw"
                className="m-input"
                type="number"
                inputMode="decimal"
                min="0.1"
                max="120"
                step="0.1"
                value={repeatWIn}
                onChange={(e) => setRepeatWIn(e.target.value)}
                disabled={busy || !canEditSwatch}
              />
            </div>
            <div>
              <label className="m-label" htmlFor="m-swatch-rh">
                {M_COPY.captureSwatchRepeatHeightLabel}
              </label>
              <input
                id="m-swatch-rh"
                className="m-input"
                type="number"
                inputMode="decimal"
                min="0.1"
                max="120"
                step="0.1"
                value={repeatHIn}
                onChange={(e) => setRepeatHIn(e.target.value)}
                disabled={busy || !canEditSwatch}
              />
            </div>
          </div>
        ) : null}

        <input
          ref={cameraRef}
          type="file"
          accept={MOBILE_SWATCH_ACCEPT}
          capture="environment"
          data-swatch-input="camera"
          style={{ display: "none" }}
          onChange={(e) => {
            const file = e.target.files?.[0] ?? null;
            e.target.value = "";
            void handleFile(file);
          }}
        />
        <input
          ref={libraryRef}
          type="file"
          accept={MOBILE_SWATCH_ACCEPT}
          data-swatch-input="library"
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
            disabled={busy || !canEditSwatch}
            onClick={() => cameraRef.current?.click()}
          >
            {M_COPY.captureTakeSwatchPhoto}
          </button>
          <button
            type="button"
            className="m-btn"
            disabled={busy || !canEditSwatch}
            onClick={() => libraryRef.current?.click()}
          >
            {M_COPY.captureChooseSwatchPhoto}
          </button>
        </div>

        {statusMessage ? (
          <div className="m-notice" role="status">
            {statusMessage}
          </div>
        ) : null}
        {errorMessage ? (
          <div className="m-notice" data-tone="err" role="alert">
            {errorMessage}
          </div>
        ) : null}
      </div>
    </section>
  );
}

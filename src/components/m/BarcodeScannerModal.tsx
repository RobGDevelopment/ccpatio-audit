"use client";

/**
 * Phase 3 progressive barcode / QR scanner modal.
 * - Uses native `BarcodeDetector` when supported for `code_128` and `qr_code`.
 * - Falls back to lazy `await import("@zxing/browser")` inside the modal ONLY
 *   (0 KB added to the initial `/m` bundle).
 */
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { M_COPY } from "@/lib/m/m-copy";

export type ResolveSkuResult =
  | { ok: true; globalSku: string; productName: string | null }
  | { ok: false; error: string };

type BarcodeDetectorLike = {
  detect(source: ImageBitmapSource): Promise<Array<{ rawValue?: string }>>;
};

type BarcodeDetectorCtor = {
  new (opts: { formats: string[] }): BarcodeDetectorLike;
  getSupportedFormats?: () => Promise<string[]>;
};

export function buildScannedProductHref(globalSku: string): string {
  return `/m/products/${encodeURIComponent(globalSku)}`;
}

async function createNativeDetectorIfSupported(): Promise<BarcodeDetectorLike | null> {
  const ctor = (globalThis as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
  if (!ctor) return null;
  try {
    const supported =
      typeof ctor.getSupportedFormats === "function" ? await ctor.getSupportedFormats() : [];
    if (supported.includes("code_128") && supported.includes("qr_code")) {
      return new ctor({ formats: ["code_128", "qr_code"] });
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Progressive decode helper: uses native `BarcodeDetector` when available, otherwise
 * lazily loads `@zxing/browser` so initial page loads pay zero scanner bundle cost.
 */
export async function detectWithBarcodeFallback(
  source: HTMLVideoElement | HTMLCanvasElement | HTMLImageElement,
  deps?: {
    loadZxing?: () => Promise<{
      BrowserMultiFormatReader: new () => {
        decodeFromImageElement?: (el: HTMLImageElement) => Promise<{ getText(): string }>;
        decodeFromCanvas?: (el: HTMLCanvasElement) => { getText(): string };
        decodeFromVideoElement?: (
          el: HTMLVideoElement,
          cb: (res: { getText(): string } | undefined) => void,
        ) => Promise<{ stop(): void }>;
      };
    }>;
  },
): Promise<{ text: string; engine: "native" | "zxing" } | null> {
  const native = await createNativeDetectorIfSupported();
  if (native) {
    try {
      const hits = await native.detect(source);
      const raw = hits.find((h) => typeof h.rawValue === "string" && h.rawValue.trim())?.rawValue;
      if (raw) return { text: raw.trim(), engine: "native" };
    } catch {
      // fall through to lazy zxing
    }
  }

  const zxing = deps?.loadZxing ? await deps.loadZxing() : await import("@zxing/browser");
  const reader = new zxing.BrowserMultiFormatReader();

  if (typeof HTMLCanvasElement !== "undefined" && source instanceof HTMLCanvasElement) {
    try {
      const res = reader.decodeFromCanvas?.(source);
      const text = res?.getText()?.trim();
      return text ? { text, engine: "zxing" } : null;
    } catch {
      return null;
    }
  }
  if (typeof HTMLImageElement !== "undefined" && source instanceof HTMLImageElement) {
    try {
      const res = await reader.decodeFromImageElement?.(source);
      const text = res?.getText()?.trim();
      return text ? { text, engine: "zxing" } : null;
    } catch {
      return null;
    }
  }
  if (typeof reader.decodeFromImageElement === "function") {
    try {
      const res = await reader.decodeFromImageElement(source as unknown as HTMLImageElement);
      const text = res?.getText()?.trim();
      return text ? { text, engine: "zxing" } : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function BarcodeScannerModal({
  resolveSku,
}: {
  resolveSku: (rawInput: string) => Promise<ResolveSkuResult>;
}) {
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);
  const zxingStopRef = useRef<{ stop(): void } | null>(null);
  const resolvingRef = useRef(false);

  const [open, setOpen] = useState(false);
  const [manualInput, setManualInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [cameraStatus, setCameraStatus] = useState<string>(M_COPY.scannerScanningHint);

  const stopCamera = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (zxingStopRef.current) {
      try {
        zxingStopRef.current.stop();
      } catch {
        // ignore stop errors
      }
      zxingStopRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setTorchOn(false);
    setTorchSupported(false);
  }, []);

  const handleClose = useCallback(() => {
    stopCamera();
    setOpen(false);
    setError(null);
  }, [stopCamera]);

  const handleResolvedCode = useCallback(
    async (raw: string) => {
      const cleaned = raw.trim();
      if (!cleaned || resolvingRef.current) return;
      resolvingRef.current = true;
      setBusy(true);
      setError(null);
      setCameraStatus(M_COPY.scannerChecking);
      try {
        const res = await resolveSku(cleaned);
        if (!res.ok) {
          setError(res.error);
          setCameraStatus(M_COPY.scannerScanningHint);
          return;
        }
        stopCamera();
        setOpen(false);
        router.push(buildScannedProductHref(res.globalSku));
      } catch {
        setError(M_COPY.scannerNotFound);
        setCameraStatus(M_COPY.scannerScanningHint);
      } finally {
        setBusy(false);
        resolvingRef.current = false;
      }
    },
    [resolveSku, router, stopCamera],
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    const start = async () => {
      setError(null);
      setCameraStatus(M_COPY.scannerScanningHint);

      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        setCameraStatus(M_COPY.scannerCameraError);
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment" },
          audio: false,
        });
        if (cancelled) {
          for (const t of stream.getTracks()) t.stop();
          return;
        }
        streamRef.current = stream;
        const track = stream.getVideoTracks()[0];
        if (track && typeof track.getCapabilities === "function") {
          const caps = track.getCapabilities() as { torch?: boolean };
          setTorchSupported(Boolean(caps.torch));
        }

        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play().catch(() => undefined);

        const native = await createNativeDetectorIfSupported();
        if (native) {
          timerRef.current = window.setInterval(() => {
            if (!videoRef.current || resolvingRef.current) return;
            void native
              .detect(videoRef.current)
              .then((hits) => {
                const raw = hits.find((h) => h.rawValue?.trim())?.rawValue;
                if (raw) void handleResolvedCode(raw);
              })
              .catch(() => undefined);
          }, 350);
          return;
        }

        // Lazy-load @zxing/browser only when native BarcodeDetector is unavailable (e.g. iOS).
        const { BrowserMultiFormatReader } = await import("@zxing/browser");
        if (cancelled || !videoRef.current) return;
        const reader = new BrowserMultiFormatReader();
        const controls = await reader.decodeFromVideoElement(videoRef.current, (result) => {
          const text = result?.getText()?.trim();
          if (text && !resolvingRef.current) {
            void handleResolvedCode(text);
          }
        });
        zxingStopRef.current = controls;
      } catch {
        if (!cancelled) setCameraStatus(M_COPY.scannerCameraError);
      }
    };

    void start();
    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [handleResolvedCode, open, stopCamera]);

  const toggleTorch = useCallback(async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || !torchSupported) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      setTorchSupported(false);
    }
  }, [torchOn, torchSupported]);

  return (
    <>
      <button
        type="button"
        className="m-btn"
        data-testid="open-scanner-btn"
        onClick={() => setOpen(true)}
      >
        {M_COPY.scannerOpenButton}
      </button>

      <dialog
        ref={dialogRef}
        className="m-sheet"
        aria-label={M_COPY.scannerTitle}
        onClose={handleClose}
        onCancel={(e) => {
          e.preventDefault();
          handleClose();
        }}
      >
        <div className="m-sheet-inner">
          <div className="m-sheet-bar">
            <button type="button" className="m-btn" onClick={handleClose}>
              {M_COPY.closeViewer}
            </button>
            <span className="m-sheet-title">{M_COPY.scannerTitle}</span>
            <button
              type="button"
              className="m-btn"
              onClick={() => void toggleTorch()}
              disabled={!torchSupported}
            >
              {torchOn ? M_COPY.scannerTorchOn : M_COPY.scannerTorchOff}
            </button>
          </div>

          <div
            style={{
              flex: "1 1 auto",
              overflowY: "auto",
              padding: 16,
              display: "flex",
              flexDirection: "column",
              gap: 16,
              maxWidth: 640,
              margin: "0 auto",
              width: "100%",
            }}
          >
            <div
              style={{
                borderRadius: 14,
                overflow: "hidden",
                border: "1px solid var(--m-border-strong)",
                background: "var(--m-bg-surface)",
                aspectRatio: "4 / 3",
              }}
            >
              <video
                ref={videoRef}
                playsInline
                muted
                autoPlay
                style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
              />
            </div>

            <p className="m-muted" role="status">
              {cameraStatus}
            </p>

            <form
              className="m-card"
              onSubmit={(e) => {
                e.preventDefault();
                void handleResolvedCode(manualInput);
              }}
            >
              <label className="m-label" htmlFor="m-scanner-manual">
                {M_COPY.scannerManualLabel}
              </label>
              <div className="m-row" style={{ flexWrap: "nowrap" }}>
                <input
                  id="m-scanner-manual"
                  className="m-input"
                  type="text"
                  value={manualInput}
                  onChange={(e) => setManualInput(e.target.value.toUpperCase())}
                  placeholder={M_COPY.scannerManualPlaceholder}
                  autoCapitalize="characters"
                  autoComplete="off"
                  maxLength={120}
                  disabled={busy}
                />
                <button className="m-btn" data-variant="primary" type="submit" disabled={busy}>
                  {M_COPY.scannerLookupButton}
                </button>
              </div>
            </form>

            {error ? (
              <div className="m-notice" data-tone="err" role="alert">
                {error}
              </div>
            ) : null}
          </div>
        </div>
      </dialog>
    </>
  );
}

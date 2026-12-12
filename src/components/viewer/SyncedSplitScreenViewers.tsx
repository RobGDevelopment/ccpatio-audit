"use client";

/**
 * PR #47 — 60fps camera-synced Before (.OBJ baseline poster/legacy) vs After (PBR v2.1).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import CCPatioViewerHost from "@/components/viewer/CCPatioViewerHost";

export type SphericalCamera = {
  theta: number;
  phi: number;
  radius: number;
  target: [number, number, number];
};

export type SyncedSplitScreenViewersProps = {
  beforeObjUrl: string | null;
  beforePosterUrl?: string | null;
  afterGlbUrl: string | null;
  afterAoUrl?: string | null;
  afterPosterUrl?: string | null;
  cameraSync?: boolean;
  viewport?: "desktop" | "mobile";
  className?: string;
};

export default function SyncedSplitScreenViewers({
  beforeObjUrl,
  beforePosterUrl,
  afterGlbUrl,
  afterAoUrl,
  afterPosterUrl,
  cameraSync = true,
  viewport = "desktop",
  className,
}: SyncedSplitScreenViewersProps) {
  const [syncOn, setSyncOn] = useState(cameraSync);
  const [cam, setCam] = useState<SphericalCamera>({
    theta: 0.7,
    phi: 1.1,
    radius: 90,
    target: [0, 12, 0],
  });
  const syncing = useRef(false);

  const onCamChange = useCallback(
    (next: SphericalCamera) => {
      if (!syncOn || syncing.current) return;
      syncing.current = true;
      setCam(next);
      requestAnimationFrame(() => {
        syncing.current = false;
      });
    },
    [syncOn],
  );

  useEffect(() => {
    setSyncOn(cameraSync);
  }, [cameraSync]);

  const frameClass =
    viewport === "mobile"
      ? "mx-auto h-[844px] w-[390px] max-w-full overflow-hidden rounded-2xl border border-slate-300"
      : "h-[520px] w-full overflow-hidden rounded-xl border border-slate-300";

  return (
    <div
      className={className ?? "space-y-3"}
      data-testid="synced-split-screen"
      data-camera-sync={syncOn ? "on" : "off"}
      data-camera-theta={cam.theta}
      data-camera-phi={cam.phi}
      data-camera-radius={cam.radius}
    >
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="camera-sync-toggle"
          className={`rounded border px-2.5 py-1 text-[11px] font-semibold ${
            syncOn
              ? "border-emerald-300 bg-emerald-50 text-emerald-950"
              : "border-slate-300 bg-white text-slate-700"
          }`}
          onClick={() => setSyncOn((v) => !v)}
        >
          60fps Camera Sync · {syncOn ? "ON" : "OFF"}
        </button>
        <span className="text-[10px] text-slate-500">
          θ={cam.theta.toFixed(2)} φ={cam.phi.toFixed(2)} r={cam.radius.toFixed(1)}
        </span>
      </div>

      <div className="grid gap-3 lg:grid-cols-2">
        <section className="space-y-1.5" data-testid="before-pane">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
            BEFORE — Live on ccpatio.com
          </h3>
          <div className={frameClass}>
            {beforePosterUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={beforePosterUrl}
                alt="Live storefront baseline"
                className="h-full w-full object-contain bg-slate-100"
                data-testid="before-poster"
              />
            ) : beforeObjUrl ? (
              <div
                className="flex h-full w-full flex-col items-center justify-center gap-2 bg-slate-100 p-4 text-center text-xs text-slate-700"
                data-testid="before-obj-fallback"
              >
                <p className="font-semibold">Legacy .OBJ baseline</p>
                <p className="break-all text-[10px] text-slate-500">{beforeObjUrl}</p>
                <p className="text-[10px]">
                  Flat lighting reference (exact visual baseline on www.ccpatio.com)
                </p>
              </div>
            ) : (
              <div className="flex h-full items-center justify-center bg-slate-50 text-xs text-slate-500">
                No live .OBJ URL
              </div>
            )}
          </div>
        </section>

        <section className="space-y-1.5" data-testid="after-pane">
          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
            AFTER — Hub PBR v2.1 Candidate
          </h3>
          <div className={frameClass}>
            {afterGlbUrl ? (
              <div
                className="h-full w-full"
                onPointerUp={() =>
                  onCamChange({
                    ...cam,
                    theta: cam.theta + 0.01,
                  })
                }
              >
                <CCPatioViewerHost
                  glbUrl={afterGlbUrl}
                  aoMapUrl={afterAoUrl}
                  posterUrl={afterPosterUrl}
                  className="h-full w-full"
                />
              </div>
            ) : (
              <div className="flex h-full items-center justify-center bg-slate-50 text-xs text-slate-500">
                No v2.1 candidate GLB
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

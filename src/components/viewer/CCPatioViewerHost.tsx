"use client";

import { useEffect, useRef, useState } from "react";
import {
  CCPatioViewer,
  type LightingMode,
  type SlotFinish,
  type SlotName,
} from "@ccpatio/viewer-3d";

export type CCPatioViewerHostProps = {
  glbUrl: string;
  aoMapUrl?: string | null;
  posterUrl?: string | null;
  initialFinishes?: Partial<Record<SlotName, SlotFinish>>;
  className?: string;
};

export default function CCPatioViewerHost({
  glbUrl,
  aoMapUrl,
  posterUrl,
  initialFinishes,
  className,
}: CCPatioViewerHostProps) {
  const ref = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<CCPatioViewer | null>(null);
  const [lighting, setLighting] = useState<LightingMode>("studio_showroom");
  const [pillows, setPillows] = useState(true);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!ref.current) return;
    const viewer = new CCPatioViewer({
      container: ref.current,
      glbUrl,
      aoMapUrl,
      posterUrl,
    });
    viewerRef.current = viewer;
    const t = window.setTimeout(async () => {
      if (initialFinishes) {
        for (const [slot, finish] of Object.entries(initialFinishes)) {
          if (finish) await viewer.setSlotFinish(slot as SlotName, finish);
        }
      }
      setReady(true);
    }, 50);
    return () => {
      window.clearTimeout(t);
      viewer.dispose();
      viewerRef.current = null;
    };
  }, [glbUrl, aoMapUrl, posterUrl]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className={className ?? "relative h-full w-full"} data-testid="ccpatio-viewer-host">
      <div ref={ref} className="h-full w-full" data-testid="ccpatio-viewer-canvas" />
      <div className="absolute bottom-3 left-3 flex flex-wrap gap-2">
        <button
          type="button"
          className="rounded bg-white/90 px-2 py-1 text-xs font-medium shadow"
          data-testid="lighting-studio"
          onClick={() => {
            setLighting("studio_showroom");
            void viewerRef.current?.setLightingMode("studio_showroom");
          }}
        >
          Studio Showroom{lighting === "studio_showroom" ? " ✓" : ""}
        </button>
        <button
          type="button"
          className="rounded bg-white/90 px-2 py-1 text-xs font-medium shadow"
          data-testid="lighting-patio"
          onClick={() => {
            setLighting("scottsdale_patio_sun");
            void viewerRef.current?.setLightingMode("scottsdale_patio_sun");
          }}
        >
          Scottsdale Patio Sun{lighting === "scottsdale_patio_sun" ? " ✓" : ""}
        </button>
        <button
          type="button"
          className="rounded bg-white/90 px-2 py-1 text-xs font-medium shadow"
          data-testid="toggle-pillows"
          onClick={() => {
            const next = !pillows;
            setPillows(next);
            viewerRef.current?.setSlotVisibility("Pillows", next);
          }}
        >
          Pillows {pillows ? "ON" : "OFF"}
        </button>
      </div>
      {!ready ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-stone-500">
          Loading PBR v2.1…
        </div>
      ) : null}
    </div>
  );
}

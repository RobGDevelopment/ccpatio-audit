"use client";

import nextDynamic from "next/dynamic";
import type { ComponentProps } from "react";

/**
 * Client-only lazy boundary for the photoreal PBR studio viewer.
 * Keeps Three.js / R3F out of the SSR bundle; forwards studio control props.
 */
const PhotorealisticProductViewer = nextDynamic(
  () => import("@/components/viewer/PhotorealisticProductViewer"),
  {
    ssr: false,
    loading: () => (
      <div
        className="flex h-full min-h-[360px] w-full items-center justify-center bg-stone-100 text-sm text-stone-500"
        data-testid="photorealistic-product-viewer-loading"
      >
        Loading 3D studio…
      </div>
    ),
  },
);

export type PhotorealisticProductViewerLazyProps = ComponentProps<
  typeof PhotorealisticProductViewer
>;

export default function PhotorealisticProductViewerLazy(
  props: PhotorealisticProductViewerLazyProps,
) {
  return <PhotorealisticProductViewer {...props} />;
}

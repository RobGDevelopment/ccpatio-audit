"use client";

import nextDynamic from "next/dynamic";
import type { ComponentProps } from "react";

const PhotorealisticProductViewer = nextDynamic(
  () => import("@/components/viewer/PhotorealisticProductViewer"),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-full min-h-[360px] w-full items-center justify-center bg-stone-100 text-sm text-stone-500">
        Loading 3D studio…
      </div>
    ),
  },
);

export default function PhotorealisticProductViewerLazy(
  props: ComponentProps<typeof PhotorealisticProductViewer>,
) {
  return <PhotorealisticProductViewer {...props} />;
}

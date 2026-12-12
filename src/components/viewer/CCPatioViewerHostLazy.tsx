"use client";

import dynamic from "next/dynamic";

const CCPatioViewerHostLazy = dynamic(() => import("./CCPatioViewerHost"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full w-full items-center justify-center text-sm text-stone-500">
      Loading 3D engine…
    </div>
  ),
});

export default CCPatioViewerHostLazy;

"use client";

import dynamic from "next/dynamic";
import type { SwatchOnProductPreviewProps } from "./SwatchOnProductPreview";

const SwatchOnProductPreviewLazy = dynamic(() => import("./SwatchOnProductPreview"), {
  ssr: false,
  loading: () => (
    <section
      data-testid="staged-replace-on-product"
      className="flex aspect-[16/10] items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-[11px] text-slate-500"
    >
      Loading on-product preview…
    </section>
  ),
});

export default function SwatchOnProductPreviewLazyHost(props: SwatchOnProductPreviewProps) {
  return <SwatchOnProductPreviewLazy {...props} />;
}

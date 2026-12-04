"use client";

/**
 * Phase E — Adaptive Studio shell: Step 1 upload-type selector + conditional panels
 * + contextual Guide modal (replaces inline How-to-Add cards).
 */

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { HelpCircle, RotateCcw, UploadCloud } from "lucide-react";
import { useEmbedSession } from "@/components/embed/EmbedSessionProvider";
import { uploadEmbedAsset } from "./SwatchesFinishesDrawer";
import {
  STUDIO_UPLOAD_TYPES,
  cadAssetKindForUploadType,
  cadLayoutForUploadType,
  studioUploadTypeDef,
  type StudioUploadType,
} from "@/server/ecommerce/studio-upload-types";
import type { FinishIntakeView } from "@/server/ecommerce/finish-intake";
import IntakeMediaStudio from "./IntakeMediaStudio";
import CadIntakeStudio from "./CadIntakeStudio";
import StudioGuideModal from "./StudioGuideModal";

const GuidedAssetUploadModal = dynamic(
  () => import("@/components/upload/GuidedAssetUploadModal"),
  { ssr: false },
);

export type StudioUploadShellProps = {
  /** Pre-select a type (e.g. Swatch Queue sub-tab). Null shows Step 1 only. */
  initialType?: StudioUploadType | null;
  onToast?: (msg: string, tone?: "ok" | "err") => void;
  initialItems: FinishIntakeView[];
  onRefresh?: () => void;
  productsNeedingMedia?: Array<{ wooSku: string; title: string }>;
  onSwitchToProductsTab?: () => void;
  onOpenCertifiedFinishes?: () => void;
  onOpenMasterProducts?: () => void;
  onOpenMiaResolution?: () => void;
  miaResolutionCount?: number;
  certifiedPhotoshootCount?: number;
  batchGlbAutoMatchEnabled?: boolean;
  /** Phase J — open StagedMediaReplacePanel from certified Upload Studio detail. */
  onUpdateSwatchImage?: (item: FinishIntakeView) => void;
};

export default function StudioUploadShell({
  initialType = null,
  onToast,
  initialItems,
  onRefresh,
  productsNeedingMedia = [],
  onSwitchToProductsTab,
  onOpenCertifiedFinishes,
  onOpenMasterProducts,
  onOpenMiaResolution,
  miaResolutionCount = 0,
  certifiedPhotoshootCount = 27,
  batchGlbAutoMatchEnabled = false,
  onUpdateSwatchImage,
}: StudioUploadShellProps) {
  const { embedToken } = useEmbedSession();
  const [uploadType, setUploadType] = useState<StudioUploadType | null>(initialType);
  const [guideOpen, setGuideOpen] = useState(false);
  const [guidedUploadOpen, setGuidedUploadOpen] = useState(false);
  const guidedTargetSku = productsNeedingMedia[0]?.wooSku ?? "";

  useEffect(() => {
    setUploadType(initialType);
  }, [initialType]);

  const selected = studioUploadTypeDef(uploadType);
  const cadKind = uploadType ? cadAssetKindForUploadType(uploadType) : null;
  const cadLayout = uploadType ? cadLayoutForUploadType(uploadType) : null;

  return (
    <div className="mt-6 space-y-4 px-5" data-testid="studio-upload-shell">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
            Step 1
          </p>
          <h2 className="text-base font-semibold text-slate-900">
            What are you uploading?
          </h2>
          <p className="max-w-2xl text-xs text-slate-600">
            Choose the item type. Only the matching steps and review panels appear.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {uploadType ? (
            <button
              type="button"
              data-testid="studio-upload-change-type"
              onClick={() => setUploadType(null)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Change type
            </button>
          ) : null}
          <button
            type="button"
            data-testid="studio-guided-upload-open"
            onClick={() => setGuidedUploadOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-slate-800"
          >
            <UploadCloud className="h-3.5 w-3.5" />
            Guided Upload (.obj / Photo / AR)
          </button>
          <button
            type="button"
            data-testid="studio-guide-open"
            onClick={() => setGuideOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
          >
            <HelpCircle className="h-3.5 w-3.5" />
            Guide
          </button>
        </div>
      </header>

      <div
        className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4"
        data-testid="studio-upload-type-selector"
        role="listbox"
        aria-label="Upload type"
      >
        {STUDIO_UPLOAD_TYPES.map((t) => {
          const active = uploadType === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="option"
              aria-selected={active}
              data-testid={t.testId}
              onClick={() => setUploadType(t.id)}
              className={`rounded-xl border px-3 py-3 text-left transition-colors ${
                active
                  ? "border-slate-900 bg-slate-900 text-white shadow-sm"
                  : "border-slate-200 bg-white text-slate-800 hover:border-slate-400"
              }`}
            >
              <p className={`text-sm font-semibold ${active ? "text-white" : "text-slate-900"}`}>
                {t.label}
              </p>
              <p
                className={`mt-1 text-[11px] leading-snug ${
                  active ? "text-slate-200" : "text-slate-600"
                }`}
              >
                {t.shortBlurb}
              </p>
            </button>
          );
        })}
      </div>

      {selected ? (
        <div
          className="flex flex-wrap items-center gap-2"
          data-testid="studio-upload-steps"
        >
          {selected.steps.map((step, i) => (
            <span
              key={step}
              className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[10px] font-medium text-slate-700"
            >
              <span className="font-bold text-slate-500">{i + 2}.</span>
              {step}
            </span>
          ))}
        </div>
      ) : (
        <p
          className="rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-4 py-8 text-center text-xs text-slate-600"
          data-testid="studio-upload-empty"
        >
          Select Swatch, New Product, New Add-On, or 3D Model to continue.
        </p>
      )}

      {uploadType === "swatch" ? (
        <div data-testid="studio-panel-swatch">
          <IntakeMediaStudio
            initialItems={initialItems}
            onRefresh={onRefresh}
            productsNeedingMedia={productsNeedingMedia}
            onSwitchToProductsTab={onSwitchToProductsTab}
            onOpenCertifiedFinishes={onOpenCertifiedFinishes}
            onOpenMasterProducts={onOpenMasterProducts}
            onOpenMiaResolution={onOpenMiaResolution}
            miaResolutionCount={miaResolutionCount}
            certifiedPhotoshootCount={certifiedPhotoshootCount}
            batchGlbAutoMatchEnabled={batchGlbAutoMatchEnabled}
            hideInlineGuide
            compactHeader
            onUpdateSwatchImage={onUpdateSwatchImage}
          />
        </div>
      ) : null}

      {uploadType === "product" ? (
        <div data-testid="studio-panel-product" className="space-y-3">
          <p
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-[11px] text-slate-600"
            data-testid="studio-product-catalog-hint"
          >
            Need a brand-new storefront row? Mint FIN-* under{" "}
            <strong className="font-semibold text-slate-800">Catalog → Products</strong>.
            This panel stages the SketchUp mesh and dual approval for an existing or
            helper-built FIN- SKU. Product gallery photos live with the Swatch / media
            queues.
          </p>
          <CadIntakeStudio
            onToast={onToast}
            initialAssetKind="product"
            lockAssetKind
            layout="standard"
          />
        </div>
      ) : null}

      {uploadType === "addon" && cadKind === "addon" ? (
        <div data-testid="studio-panel-addon">
          <CadIntakeStudio
            onToast={onToast}
            initialAssetKind="addon"
            lockAssetKind
            layout="standard"
          />
        </div>
      ) : null}

      {uploadType === "model3d" && cadLayout === "dropzone_first" ? (
        <div data-testid="studio-panel-model3d">
          <CadIntakeStudio
            onToast={onToast}
            initialAssetKind="product"
            lockAssetKind
            layout="dropzone_first"
          />
        </div>
      ) : null}

      <StudioGuideModal
        open={guideOpen}
        onClose={() => setGuideOpen(false)}
        focusType={uploadType}
      />

      {guidedUploadOpen ? (
        <GuidedAssetUploadModal
          open
          onClose={() => setGuidedUploadOpen(false)}
          productCode={guidedTargetSku || productsNeedingMedia[0]?.wooSku}
          productLabel={
            productsNeedingMedia.find((p) => p.wooSku === guidedTargetSku)?.title ??
            productsNeedingMedia[0]?.title
          }
          initialCategory={uploadType === "model3d" ? "studio_3d_model" : undefined}
          onConfirmUpload={async (result) => {
            const targetSku = guidedTargetSku || productsNeedingMedia[0]?.wooSku;
            if (!targetSku) {
              onToast?.("Open a product from Catalog to attach this asset directly.", "err");
              return;
            }
            const slot =
              result.category === "studio_3d_model"
                ? "glb"
                : result.category === "phone_ar_preview"
                  ? "usdz"
                  : "poster";
            const res = await uploadEmbedAsset({
              embedToken,
              kind: "product_3d",
              slot,
              wooSku: targetSku,
              file: result.primaryFile,
            });
            if (!res.ok) {
              onToast?.(res.error, "err");
              return;
            }
            if (result.category === "studio_3d_model" && result.sourceFiles?.length) {
              for (const srcFile of result.sourceFiles) {
                await uploadEmbedAsset({ embedToken, kind: "product_3d", slot: "source", wooSku: targetSku, file: srcFile });
              }
            }
            onToast?.(`${targetSku}: asset uploaded`, "ok");
            onRefresh?.();
          }}
        />
      ) : null}
    </div>
  );
}

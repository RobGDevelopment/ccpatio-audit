"use client";

import { X } from "lucide-react";
import {
  STUDIO_PHOTOS_MEDIA_FOLD,
  STUDIO_UPLOAD_TYPES,
  studioUploadTypeDef,
  type StudioUploadType,
} from "@/server/ecommerce/studio-upload-types";

type Props = {
  open: boolean;
  onClose: () => void;
  /** When set, modal highlights steps for that upload type. */
  focusType?: StudioUploadType | null;
};

export default function StudioGuideModal({ open, onClose, focusType = null }: Props) {
  if (!open) return null;

  const focused = studioUploadTypeDef(focusType);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      data-testid="studio-guide-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="studio-guide-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <header className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              3D &amp; Studio
            </p>
            <h2
              id="studio-guide-title"
              className="mt-0.5 text-sm font-semibold text-slate-900"
            >
              {focused ? `How to add — ${focused.label}` : "How to add"}
            </h2>
            <p className="mt-1 text-xs text-slate-600">
              Pick a Step 1 type first. Only the tools for that item appear — no
              competing tab walls.
            </p>
          </div>
          <button
            type="button"
            data-testid="studio-guide-close"
            onClick={onClose}
            className="rounded-md border border-slate-300 p-1.5 text-slate-700 hover:bg-slate-100"
            aria-label="Close guide"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="space-y-4 px-5 py-4">
          <ol className="grid gap-3 sm:grid-cols-2" data-testid="studio-guide-steps">
            {(focused ? [focused] : STUDIO_UPLOAD_TYPES).map((t, idx) => (
              <li
                key={t.id}
                className="rounded-xl border border-slate-200 bg-slate-50/80 p-3"
                data-testid={`studio-guide-card-${t.id}`}
              >
                <div className="flex items-center gap-2">
                  <span className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-slate-300 bg-white text-[11px] font-bold text-slate-800">
                    {focused ? "→" : idx + 1}
                  </span>
                  <p className="text-xs font-semibold text-slate-900">{t.label}</p>
                </div>
                <p className="mt-2 text-[11px] leading-relaxed text-slate-600">
                  {t.shortBlurb}
                </p>
                <ul className="mt-2 space-y-1">
                  {t.steps.map((step) => (
                    <li
                      key={step}
                      className="flex items-start gap-1.5 text-[10px] text-slate-700"
                    >
                      <span className="mt-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-slate-400" />
                      {step}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>

          <p
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-[11px] text-slate-600"
            data-testid="studio-guide-photos-fold"
          >
            {STUDIO_PHOTOS_MEDIA_FOLD}
          </p>

          <p className="text-[11px] text-slate-500">
            Hub prices are never changed by CAD upload or swatch certification.
            Catalog minting for brand-new FIN-* rows stays under{" "}
            <strong className="font-semibold text-slate-700">Catalog → Products</strong>.
          </p>
        </div>
      </div>
    </div>
  );
}

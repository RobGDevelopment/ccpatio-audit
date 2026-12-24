"use client";

/**
 * PR #20 / PR #24 — Full visual Customer Buy-Box & Page Preview for Mia.
 * Selected-row MSRP + net dims; interactive GLB; Hub Managed add-on badges.
 */

import { useEffect, useMemo, useState } from "react";
import type { ComparisonVariantRow } from "./ComparisonApprovalPanel";
import {
  bindSelectedRowNetDims,
  bindSelectedRowRetailPrice,
  HUB_MANAGED_BADGE,
} from "@/server/ecommerce/drawer-live-woo-hydrate-pure";

const MODEL_VIEWER_SRC =
  "https://unpkg.com/@google/model-viewer/dist/model-viewer.min.js";

export type StorefrontPreviewAddon = {
  addonSku: string;
  label: string;
  description?: string | null;
  priceDelta?: number | null;
  pricingMode?: "flat" | "per_arm" | string | null;
  enabled?: boolean;
  dependsOnArms?: boolean;
  isHeadrestFabric?: boolean;
  hubManaged?: boolean;
};

export type StorefrontPreviewSwatch = {
  label: string;
  imageUrl?: string | null;
  hex?: string | null;
  group: string;
};

export type CustomerStorefrontPreviewProps = {
  title: string;
  retailPrice: string | null;
  netDimsLabel: string | null;
  heroUrl: string | null;
  galleryUrls: string[];
  glbUrl?: string | null;
  variants: ComparisonVariantRow[];
  swatches: StorefrontPreviewSwatch[];
  addons: StorefrontPreviewAddon[];
  disclaimerHtml?: string | null;
  installPdfUrl?: string | null;
  faqs?: Array<{ question: string; answer: string }> | null;
  onToggleAddon?: (addonSku: string, enabled: boolean) => void;
  onSetHero?: (url: string) => void;
  onDeleteGallery?: (url: string) => void;
  onUploadClick?: () => void;
  /** Phase 5.1: move one gallery photo one step left / right (hero is never moved). */
  onMoveGallery?: (url: string, direction: "left" | "right") => void;
  onToggleVariantPhase?: (
    row: ComparisonVariantRow,
    next: "phase_1" | "later",
  ) => void;
};

export default function CustomerStorefrontPreview({
  title,
  retailPrice,
  netDimsLabel,
  heroUrl,
  galleryUrls,
  glbUrl,
  variants,
  swatches,
  addons,
  disclaimerHtml,
  installPdfUrl,
  faqs,
  onToggleAddon,
  onSetHero,
  onDeleteGallery,
  onUploadClick,
  onMoveGallery,
  onToggleVariantPhase,
}: CustomerStorefrontPreviewProps) {
  const phase1 = useMemo(
    () => variants.filter((v) => v.launchPhase === "phase_1"),
    [variants],
  );
  const [selectedSku, setSelectedSku] = useState(
    () => phase1[0]?.globalSku ?? variants[0]?.globalSku ?? "",
  );
  const selected =
    variants.find((v) => v.globalSku === selectedSku) ?? phase1[0] ?? null;

  const displayRetail = bindSelectedRowRetailPrice({
    selectedRetailPrice: selected?.retailPrice ?? null,
    parentRetailPrice: retailPrice,
  });
  const displayDims = bindSelectedRowNetDims({
    selectedNetDims: selected?.netDimsLabel ?? null,
    parentNetDims: netDimsLabel,
  });

  const [modal3d, setModal3d] = useState(false);
  // PR #26: only the selected SKU row's own .glb — never a sibling/parent fallback claim.
  // Fall back to explicit prop only when the selected row carries the same URL.
  // PR #26: selected SKU row's own .glb only (never sibling/parent claim).
  const trimmedGlb = selected?.model3dGlbUrl?.trim() || null;
  void glbUrl; // retained for API compat; readiness is row-scoped above.

  useEffect(() => {
    if (!modal3d || typeof document === "undefined") return;
    if (customElements.get("model-viewer")) return;
    const existing = document.querySelector(
      `script[src="${MODEL_VIEWER_SRC}"]`,
    );
    if (existing) return;
    const script = document.createElement("script");
    script.type = "module";
    script.src = MODEL_VIEWER_SRC;
    document.head.appendChild(script);
  }, [modal3d]);

  const swatchGroups = useMemo(() => {
    const map = new Map<string, StorefrontPreviewSwatch[]>();
    for (const s of swatches) {
      const list = map.get(s.group) ?? [];
      list.push(s);
      map.set(s.group, list);
    }
    return [...map.entries()];
  }, [swatches]);

  return (
    <section
      data-testid="customer-storefront-preview"
      className="rounded-xl border border-sky-200 bg-gradient-to-br from-slate-50 to-sky-50 shadow-sm"
    >
      <div className="border-b border-sky-200 bg-sky-100/70 px-4 py-2.5">
        <h3 className="text-[13px] font-semibold text-slate-900">
          Customer Storefront Preview
        </h3>
        <p className="text-[11px] text-slate-600">
          Exact buy-box view · selected-row MSRP &amp; dims · zero WordPress required
        </p>
      </div>

      <div className="grid gap-4 p-4 lg:grid-cols-2">
        {/* Visual Media Column */}
        <div className="space-y-3" data-testid="storefront-preview-media">
          <div className="relative overflow-hidden rounded-lg border border-slate-200 bg-white">
            {heroUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={heroUrl}
                alt={title}
                className="aspect-[4/3] w-full object-cover"
              />
            ) : (
              <div className="flex aspect-[4/3] items-center justify-center bg-slate-100 text-[12px] text-slate-500">
                No hero image
              </div>
            )}
          </div>
          <div className="flex flex-wrap gap-2" data-testid="storefront-preview-thumbnails">
            {[heroUrl, ...galleryUrls].filter(Boolean).map((url, idx) => {
              const isHero = idx === 0 && Boolean(heroUrl);
              const galleryIdx = heroUrl ? idx - 1 : idx;
              return (
                <div
                  key={url!}
                  className="group relative"
                  tabIndex={0}
                  aria-label={isHero ? "Hero photo controls" : "Gallery photo controls"}
                  data-testid={isHero ? "storefront-preview-thumb-hero" : "storefront-preview-thumb-gallery"}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={url!}
                    alt=""
                    className="h-16 w-16 rounded border border-slate-200 object-cover"
                  />
                  {/* Phase 5.1 / Stage 4 R4: on touch (coarse-pointer) devices of any width the controls sit in normal flow below the 64×64 thumbnail so they never cover the hero preview; on mouse desktops they overlay the thumbnail on hover / keyboard focus. Out of flow on fine pointers, so the overlay is scoped to the image box. */}
                  <div
                    data-testid="storefront-preview-thumb-controls"
                    className="mt-1 flex w-16 flex-col items-stretch justify-end gap-0.5 rounded bg-slate-900/80 p-0.5 pointer-fine:mt-0 pointer-fine:w-auto pointer-fine:rounded-none pointer-fine:bg-black/55 pointer-fine:absolute pointer-fine:inset-0 pointer-fine:hidden pointer-fine:group-hover:flex pointer-fine:group-focus-within:flex"
                  >
                    {!isHero ? (
                      <button
                        type="button"
                        className="rounded bg-white/90 text-[9px] font-semibold"
                        onClick={() => onSetHero?.(url!)}
                      >
                        Set as Hero
                      </button>
                    ) : null}
                    {!isHero && onMoveGallery ? (
                      <span className="flex gap-0.5">
                        <button
                          type="button"
                          aria-label="Move photo left"
                          data-testid="storefront-preview-move-left"
                          disabled={galleryIdx <= 0}
                          className="flex-1 rounded bg-white/90 text-[9px] font-semibold disabled:opacity-40"
                          onClick={() => onMoveGallery(url!, "left")}
                        >
                          ◀
                        </button>
                        <button
                          type="button"
                          aria-label="Move photo right"
                          data-testid="storefront-preview-move-right"
                          disabled={galleryIdx >= galleryUrls.length - 1}
                          className="flex-1 rounded bg-white/90 text-[9px] font-semibold disabled:opacity-40"
                          onClick={() => onMoveGallery(url!, "right")}
                        >
                          ▶
                        </button>
                      </span>
                    ) : null}
                    <button
                      type="button"
                      className="rounded bg-rose-600/90 text-[9px] font-semibold text-white"
                      onClick={() => onDeleteGallery?.(url!)}
                    >
                      🗑️ Delete
                    </button>
                  </div>
                </div>
              );
            })}
            <button
              type="button"
              data-testid="storefront-preview-upload"
              onClick={() => onUploadClick?.()}
              className="flex h-16 w-16 items-center justify-center rounded border border-dashed border-slate-400 text-[11px] font-semibold text-slate-600 hover:bg-white"
            >
              + Upload
            </button>
          </div>
          <div
            data-testid="storefront-preview-3d"
            className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-[11px]"
          >
            {trimmedGlb ? (
              <>
                <span className="font-semibold text-emerald-800">
                  Interactive 3D · .glb ready
                </span>
                <button
                  type="button"
                  data-testid="storefront-preview-3d-modal"
                  onClick={() => setModal3d(true)}
                  className="rounded-full border border-emerald-400 bg-emerald-50 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-900"
                >
                  Preview 3D
                </button>
              </>
            ) : (
              <span className="rounded bg-amber-100 px-2 py-0.5 font-semibold text-amber-900">
                No 3D GLB Linked
              </span>
            )}
          </div>
        </div>

        {/* Visual Buy-Box Column */}
        <div className="space-y-3" data-testid="storefront-preview-buybox">
          <div>
            <h4 className="text-[18px] font-semibold leading-tight text-slate-900">
              {title}
            </h4>
            <div className="mt-1 flex flex-wrap items-baseline gap-2">
              <span
                className="text-[16px] font-bold text-slate-900"
                data-testid="storefront-preview-msrp"
                data-selected-sku={selected?.globalSku ?? ""}
              >
                {displayRetail || "—"}
              </span>
              {displayDims ? (
                <span
                  className="rounded bg-slate-200 px-2 py-0.5 text-[11px] font-medium text-slate-800"
                  data-testid="storefront-preview-net-dims"
                >
                  {displayDims}
                </span>
              ) : null}
            </div>
          </div>

          {variants.length > 1 ? (
            <label className="block text-[11px] font-semibold text-slate-700">
              Select Configuration
              <select
                data-testid="storefront-preview-config"
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-[12px]"
                value={selected?.globalSku ?? ""}
                onChange={(e) => setSelectedSku(e.target.value)}
              >
                {variants.map((v) => (
                  <option key={v.globalSku} value={v.globalSku}>
                    {v.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          <div className="space-y-1">
            {variants.map((v) => (
              <div
                key={v.globalSku}
                className="flex items-center justify-between gap-2 rounded border border-slate-200 bg-white px-2 py-1 text-[11px]"
              >
                <span className="truncate font-medium text-slate-800">
                  {v.label}
                </span>
                <div className="flex shrink-0 gap-1">
                  <button
                    type="button"
                    data-testid={`preview-phase1-${v.globalSku}`}
                    onClick={() => onToggleVariantPhase?.(v, "phase_1")}
                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                      v.launchPhase === "phase_1"
                        ? "bg-emerald-600 text-white"
                        : "bg-slate-100 text-slate-600"
                    }`}
                  >
                    Phase 1 (Live)
                  </button>
                  <button
                    type="button"
                    data-testid={`preview-phase2-${v.globalSku}`}
                    onClick={() => onToggleVariantPhase?.(v, "later")}
                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                      v.launchPhase !== "phase_1"
                        ? "bg-amber-500 text-white"
                        : "bg-slate-100 text-slate-600"
                    }`}
                  >
                    Phase 2 (Hold)
                  </button>
                </div>
              </div>
            ))}
          </div>

          {swatchGroups.length > 0 ? (
            <div data-testid="storefront-preview-swatches" className="space-y-2">
              <div className="text-[11px] font-bold uppercase tracking-wide text-slate-600">
                Finish Swatches
              </div>
              {swatchGroups.map(([group, chips]) => (
                <div key={group}>
                  <div className="mb-1 text-[11px] font-semibold text-slate-700">
                    {group}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {chips.map((c) => (
                      <div
                        key={`${group}-${c.label}`}
                        title={c.label}
                        className="h-7 w-7 overflow-hidden rounded-full border border-slate-300"
                        style={{
                          background: c.hex || "#e2e8f0",
                        }}
                      >
                        {c.imageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={c.imageUrl}
                            alt={c.label}
                            className="h-full w-full object-cover"
                          />
                        ) : null}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          <div data-testid="storefront-preview-addons" className="space-y-2">
            <div className="text-[11px] font-bold uppercase tracking-wide text-slate-600">
              Add-Ons
            </div>
            {addons.length === 0 ? (
              <p className="text-[11px] text-slate-500">No add-ons assigned</p>
            ) : (
              addons.map((a) => (
                <label
                  key={a.addonSku}
                  className={`flex cursor-pointer items-start gap-2 rounded border border-slate-200 bg-white px-2 py-1.5 text-[11px] ${
                    a.isHeadrestFabric ? "border-violet-200 bg-violet-50/40" : ""
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={a.enabled !== false}
                    onChange={(e) =>
                      onToggleAddon?.(a.addonSku, e.target.checked)
                    }
                    className="mt-0.5"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="font-semibold text-slate-900">
                      {a.label}
                    </span>
                    {a.priceDelta != null ? (
                      <span className="text-slate-700">
                        {" "}
                        (+${Number(a.priceDelta).toFixed(0)})
                      </span>
                    ) : null}
                    <span className="ml-1 rounded bg-slate-100 px-1 text-[9px] uppercase text-slate-600">
                      {a.pricingMode === "per_arm" ? "Qty" : "Flat"}
                    </span>
                    <span
                      data-testid={`storefront-addon-hub-managed-${a.addonSku}`}
                      className="ml-1 rounded border border-emerald-300 bg-emerald-50 px-1 text-[9px] font-semibold text-emerald-900"
                    >
                      {HUB_MANAGED_BADGE}
                    </span>
                    {a.dependsOnArms ? (
                      <span className="ml-1 rounded bg-amber-100 px-1 text-[9px] text-amber-900">
                        Contingent on Arms
                      </span>
                    ) : null}
                    {a.isHeadrestFabric ? (
                      <span className="ml-1 rounded bg-violet-100 px-1 text-[9px] text-violet-900">
                        Visual swatches
                      </span>
                    ) : null}
                    {a.description ? (
                      <span className="mt-0.5 block text-[10px] leading-snug text-slate-600">
                        {a.description}
                      </span>
                    ) : null}
                  </span>
                </label>
              ))
            )}
          </div>

          {(disclaimerHtml || installPdfUrl || (faqs && faqs.length > 0)) && (
            <div
              data-testid="storefront-preview-copy"
              className="space-y-2 rounded border border-slate-200 bg-white p-2"
            >
              <div className="text-[11px] font-bold uppercase tracking-wide text-slate-600">
                Product Details (Hub)
              </div>
              {disclaimerHtml ? (
                <div
                  className="text-[11px] text-slate-700"
                  dangerouslySetInnerHTML={{ __html: disclaimerHtml }}
                />
              ) : null}
              {installPdfUrl ? (
                <a
                  href={installPdfUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="block text-[11px] font-semibold text-sky-700 underline"
                >
                  Installation / Spec PDF
                </a>
              ) : null}
              {(faqs ?? []).map((f, i) => (
                <details key={i} className="text-[11px]">
                  <summary className="cursor-pointer font-semibold">
                    {f.question}
                  </summary>
                  <p className="mt-1 text-slate-600">{f.answer}</p>
                </details>
              ))}
            </div>
          )}
        </div>
      </div>

      {modal3d && trimmedGlb ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          data-testid="storefront-preview-3d-modal-root"
          role="dialog"
          aria-modal="true"
          onClick={() => setModal3d(false)}
        >
          <div
            className="w-full max-w-3xl overflow-hidden rounded-xl border border-slate-300 bg-white shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2">
              <h4 className="text-sm font-semibold text-slate-900">
                3D Preview · {title}
              </h4>
              <button
                type="button"
                data-testid="storefront-preview-3d-modal-close"
                onClick={() => setModal3d(false)}
                className="rounded px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                Close
              </button>
            </div>
            {/* Native model-viewer — never the plugin demo / examples Astronaut page. */}
            <div className="h-[70vh] w-full bg-slate-50">
              {/* @ts-expect-error model-viewer web component */}
              <model-viewer
                src={trimmedGlb}
                alt={`${title} 3D`}
                camera-controls
                touch-action="pan-y"
                shadow-intensity="1"
                style={{ width: "100%", height: "100%" }}
                data-testid="storefront-preview-model-viewer"
              />
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

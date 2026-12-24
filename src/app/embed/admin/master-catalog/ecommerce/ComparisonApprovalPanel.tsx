"use client";

/**
 * First-class "Comparison & Approval" tab for Mia's parent workflow:
 * Hub vs Woo side-by-side summary, notes, Approve / Needs Changes / Reset,
 * Go-Live Preflight checklist, and Phase 1 / Phase 2 variant toggles.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import type { ParentWooPublishGateResult } from "@/server/ecommerce/woo-parent-publish-gate-pure";
import {
  saveMiaParentReviewAction,
  setMiaParentApprovalAction,
  setVariantLaunchPhaseAction,
  saveStorefrontCopyFieldsAction,
  toggleParentAssignedAddonAction,
} from "@/app/embed/admin/master-catalog/ecommerce/actions";
import {
  dryRunWooPushForSku,
  getLiveWooProductForDrawerAction,
} from "@/app/embed/admin/master-catalog/actions";
import CustomerStorefrontPreview, {
  type StorefrontPreviewAddon,
  type StorefrontPreviewSwatch,
} from "./CustomerStorefrontPreview";
import {
  LIVE_WOO_HYDRATE_TIMEOUT_MS,
  LIVE_WOO_NOT_MAPPED,
  LIVE_WOO_UNAVAILABLE,
  shapeLiveWooProductHydrate,
  withLiveWooHydrateTimeout,
} from "@/server/ecommerce/drawer-live-woo-hydrate-pure";

export type ComparisonVariantRow = {
  globalSku: string;
  listingId?: string | null;
  label: string;
  launchPhase: "phase_1" | "later" | string;
  netDimsLabel?: string | null;
  /** Selected-row MSRP for Customer Storefront Preview (never parent fallback). */
  retailPrice?: string | null;
  /** Selected-row .glb — never claim Interactive 3D ready from a sibling. */
  model3dGlbUrl?: string | null;
};

export type ComparisonSideValues = {
  title: string | null;
  retailPrice: string | null;
  netDims: string | null;
  variations: string | null;
  finishProfile: string | null;
  addons: string | null;
  heroUrl: string | null;
  galleryUrls: string[];
  glbLinked: boolean;
};

type Props = {
  parentSku: string;
  childSkus: string[];
  variants: ComparisonVariantRow[];
  hub: ComparisonSideValues;
  woo: ComparisonSideValues | null;
  miaNotes?: string | null;
  miaStatus?: "pending" | "approved" | "needs_changes" | string | null;
  miaReviewedBy?: string | null;
  miaReviewedAt?: string | null;
  embedToken?: string | null;
  onToast?: (msg: string, ok?: boolean) => void;
  onChanged?: () => void;
  /** When true, show Sync Approved CTA that calls parent-provided sync handler. */
  onSyncApproved?: () => Promise<void> | void;
  syncBusy?: boolean;
  /** PR #20 visual buy-box preview inputs. */
  previewAddons?: StorefrontPreviewAddon[];
  previewSwatches?: StorefrontPreviewSwatch[];
  glbUrl?: string | null;
  disclaimerHtml?: string | null;
  installPdfUrl?: string | null;
  faqs?: Array<{ question: string; answer: string }> | null;
  /** Mapped Woo product id — triggers GET-only LIVE WOO VALUE hydrate. */
  wooProductId?: number | string | null;
  /** Phase 5.1: photo controls wired through to the drawer's handlers. */
  onSetHero?: (url: string) => void;
  onDeleteGallery?: (url: string) => void;
  onUploadClick?: () => void;
  onMoveGallery?: (url: string, direction: "left" | "right") => void;
  /** Phase 5.1: tell the drawer an add-on was toggled here so its live state stays in sync. */
  onAddonToggled?: (addonSku: string, enabled: boolean) => void;
};

function Pill({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
        ok
          ? "border-emerald-400 bg-emerald-50 text-emerald-900"
          : "border-amber-400 bg-amber-50 text-amber-950"
      }`}
      data-ok={ok ? "1" : "0"}
    >
      {ok ? "✓" : "!"} {label}
    </span>
  );
}

function SideCell({
  label,
  hubValue,
  wooValue,
}: {
  label: string;
  hubValue: string | null;
  wooValue: string | null;
}) {
  return (
    <div className="grid grid-cols-3 gap-2 border-b border-slate-100 py-2 text-[11px]">
      <div className="font-semibold text-slate-700">{label}</div>
      <div className="text-slate-900" data-side="hub">
        {hubValue || "—"}
      </div>
      <div className="text-slate-600" data-side="woo">
        {wooValue || "—"}
      </div>
    </div>
  );
}

export default function ComparisonApprovalPanel({
  parentSku,
  childSkus,
  variants,
  hub,
  woo,
  miaNotes,
  miaStatus,
  miaReviewedBy,
  miaReviewedAt,
  embedToken,
  onToast,
  onChanged,
  onSyncApproved,
  syncBusy,
  previewAddons,
  previewSwatches,
  glbUrl,
  disclaimerHtml,
  installPdfUrl,
  faqs,
  wooProductId,
  onSetHero,
  onDeleteGallery,
  onUploadClick,
  onMoveGallery,
  onAddonToggled,
}: Props) {
  const [notes, setNotes] = useState(miaNotes ?? "");
  const [status, setStatus] = useState(miaStatus ?? "pending");
  const [busy, setBusy] = useState(false);
  const [gate, setGate] = useState<ParentWooPublishGateResult | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [localAddons, setLocalAddons] = useState<StorefrontPreviewAddon[]>(
    () => previewAddons ?? [],
  );
  // Phase 5.1: follow the drawer's LIVE assigned add-ons (not a one-time snapshot).
  const previewAddonsKey = JSON.stringify(
    (previewAddons ?? []).map((a) => [a.addonSku, a.enabled, a.priceDelta]),
  );
  useEffect(() => {
    setLocalAddons(previewAddons ?? []);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on content, not identity
  }, [previewAddonsKey]);
  const [disclaimer, setDisclaimer] = useState(disclaimerHtml ?? "");
  const [pdfUrl, setPdfUrl] = useState(installPdfUrl ?? "");
  const [faqText, setFaqText] = useState(() =>
    JSON.stringify(faqs ?? [], null, 2),
  );
  const [liveWoo, setLiveWoo] = useState(() =>
    shapeLiveWooProductHydrate(null, {
      loading: Boolean(wooProductId) || Boolean(parentSku),
    }),
  );

  useEffect(() => {
    let cancelled = false;
    const shouldHydrate = Boolean(wooProductId) || Boolean(parentSku);
    if (!shouldHydrate) {
      setLiveWoo(shapeLiveWooProductHydrate(null));
      return;
    }
    setLiveWoo(shapeLiveWooProductHydrate(null, { loading: true }));
    void (async () => {
      try {
        const raced = await withLiveWooHydrateTimeout(
          getLiveWooProductForDrawerAction({
            wooProductId,
            globalSku: parentSku,
            embedToken,
          }),
          LIVE_WOO_HYDRATE_TIMEOUT_MS,
        );
        if (cancelled) return;
        if (raced && typeof raced === "object" && "timedOut" in raced) {
          setLiveWoo(
            shapeLiveWooProductHydrate({
              name: LIVE_WOO_UNAVAILABLE,
              regular_price: null,
              status: LIVE_WOO_UNAVAILABLE,
              variationCount: 0,
            }),
          );
          return;
        }
        const res = raced as Awaited<
          ReturnType<typeof getLiveWooProductForDrawerAction>
        >;
        if (!res.ok) {
          setLiveWoo(
            shapeLiveWooProductHydrate({
              name: LIVE_WOO_UNAVAILABLE,
              regular_price: null,
              status: LIVE_WOO_UNAVAILABLE,
              variationCount: 0,
            }),
          );
          return;
        }
        setLiveWoo(
          shapeLiveWooProductHydrate({
            name: res.name ?? LIVE_WOO_NOT_MAPPED,
            regular_price: res.regularPrice,
            status: res.status ?? LIVE_WOO_UNAVAILABLE,
            variationCount: res.variationCount,
          }),
        );
      } finally {
        if (!cancelled) {
          setLiveWoo((prev) =>
            prev.loading
              ? {
                  ...prev,
                  loading: false,
                  name: prev.name === "Loading…" ? LIVE_WOO_UNAVAILABLE : prev.name,
                  regularPrice:
                    prev.regularPrice === "Loading…"
                      ? LIVE_WOO_NOT_MAPPED
                      : prev.regularPrice,
                  status:
                    prev.status === "Loading…"
                      ? LIVE_WOO_UNAVAILABLE
                      : prev.status,
                }
              : prev,
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [wooProductId, parentSku, embedToken]);

  const glbBadge = hub.glbLinked
    ? "3D GLB Linked"
    : "No 3D GLB — Lifestyle Gallery Mode";

  const refreshGate = useCallback(async () => {
    setPreviewBusy(true);
    try {
      const preview = await dryRunWooPushForSku(parentSku, embedToken);
      if (preview.ok && "publishGate" in preview && preview.publishGate) {
        setGate(preview.publishGate as ParentWooPublishGateResult);
      } else if (preview.ok && "blockReasons" in preview) {
        setGate({
          canPublish: Boolean(preview.canPublish),
          blockReasons: preview.blockReasons ?? [],
          checklist: [],
          phase1Rows: [],
          strippedLaterSkus: [],
        });
      }
    } finally {
      setPreviewBusy(false);
    }
  }, [parentSku, embedToken]);

  const canPublish = gate?.canPublish === true;

  const saveNotes = async () => {
    setBusy(true);
    try {
      const res = await saveMiaParentReviewAction({
        parentSku,
        childSkus,
        notes,
        embedToken,
      });
      if (!res.ok) {
        onToast?.(res.error, false);
        return;
      }
      onToast?.("Mia notes saved", true);
      onChanged?.();
    } finally {
      setBusy(false);
    }
  };

  const setApproval = async (next: "pending" | "approved" | "needs_changes") => {
    setBusy(true);
    try {
      const res = await setMiaParentApprovalAction({
        parentSku,
        childSkus,
        status: next,
        embedToken,
      });
      if (!res.ok) {
        onToast?.(res.error, false);
        return;
      }
      setStatus(next);
      onToast?.(
        next === "approved"
          ? "Approved for Live ✅"
          : next === "needs_changes"
            ? "Marked Needs Changes ⚠️"
            : "Reset to Pending",
        true,
      );
      onChanged?.();
      await refreshGate();
    } finally {
      setBusy(false);
    }
  };

  const toggleVariant = async (
    row: ComparisonVariantRow,
    next: "phase_1" | "later",
  ) => {
    setBusy(true);
    try {
      const res = await setVariantLaunchPhaseAction({
        globalSku: row.globalSku,
        listingId: row.listingId,
        launchPhase: next,
        embedToken,
      });
      if (!res.ok) {
        onToast?.(res.error, false);
        return;
      }
      onToast?.(
        next === "phase_1"
          ? `${row.globalSku} → Phase 1 (Include Live)`
          : `${row.globalSku} → Phase 2 (Hold)`,
        true,
      );
      onChanged?.();
      await refreshGate();
    } finally {
      setBusy(false);
    }
  };

  const checklist = useMemo(() => gate?.checklist ?? [], [gate]);

  return (
    <section
      data-testid="comparison-approval-panel"
      className="rounded-xl border border-[#CBD5E1] bg-white shadow-sm"
    >
      <div className="border-b border-[#CBD5E1] bg-[#F1F5F9] px-4 py-2.5">
        <h3 className="text-[13px] font-semibold text-slate-900">
          Comparison &amp; Approval
        </h3>
        <p className="text-[11px] text-slate-600">
          Hub vs Live Woo · Mia sign-off · Go-Live Preflight
        </p>
      </div>

      <div className="space-y-4 p-4">
        <CustomerStorefrontPreview
          title={hub.title || parentSku}
          retailPrice={hub.retailPrice}
          netDimsLabel={hub.netDims}
          heroUrl={hub.heroUrl}
          galleryUrls={hub.galleryUrls}
          glbUrl={glbUrl}
          variants={variants}
          swatches={previewSwatches ?? []}
          addons={localAddons}
          disclaimerHtml={disclaimer || null}
          installPdfUrl={pdfUrl || null}
          faqs={faqs ?? []}
          onToggleVariantPhase={(row, next) => void toggleVariant(row, next)}
          onSetHero={onSetHero}
          onDeleteGallery={onDeleteGallery}
          onUploadClick={onUploadClick}
          onMoveGallery={onMoveGallery}
          onToggleAddon={(sku, enabled) => {
            setLocalAddons((prev) =>
              prev.map((a) =>
                a.addonSku === sku ? { ...a, enabled } : a,
              ),
            );
            onAddonToggled?.(sku, enabled);
            void toggleParentAssignedAddonAction({
              parentSku,
              childSkus,
              addonSku: sku,
              enabled,
              embedToken,
            }).then((res) => {
              if (!res.ok) onToast?.(res.error, false);
              else {
                onToast?.(
                  enabled ? `${sku} enabled` : `${sku} disabled`,
                  true,
                );
                onChanged?.();
              }
            });
          }}
        />

        <div
          data-testid="hub-storefront-copy-controls"
          className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3"
        >
          <div className="text-[11px] font-bold uppercase tracking-wide text-slate-700">
            Zero-WP Storefront Copy Controls
          </div>
          <p className="text-[10px] text-slate-500">
            Leave blank to preserve live Woo content (anti-bulldozer). Populate
            to push Hub SSOT on next approved sync.
          </p>
          <label className="block text-[11px] font-semibold text-slate-700">
            Product Disclaimer Banner
            <textarea
              data-testid="hub-disclaimer-html"
              value={disclaimer}
              onChange={(e) => setDisclaimer(e.target.value)}
              rows={2}
              className="mt-1 w-full rounded border border-slate-300 px-2 py-1 text-[12px]"
              placeholder="e.g. Bravada Swing contractor anchor disclaimer…"
            />
          </label>
          <label className="block text-[11px] font-semibold text-slate-700">
            Installation / Spec PDF URL
            <input
              data-testid="hub-install-pdf-url"
              value={pdfUrl}
              onChange={(e) => setPdfUrl(e.target.value)}
              className="mt-1 w-full rounded border border-slate-300 px-2 py-1 text-[12px]"
              placeholder="https://…/install-spec.pdf"
            />
          </label>
          <label className="block text-[11px] font-semibold text-slate-700">
            Product FAQs JSON
            <textarea
              data-testid="hub-faqs-json"
              value={faqText}
              onChange={(e) => setFaqText(e.target.value)}
              rows={3}
              className="mt-1 w-full rounded border border-slate-300 px-2 py-1 font-mono text-[11px]"
              placeholder='[{"question":"…","answer":"…"}]'
            />
          </label>
          <button
            type="button"
            disabled={busy}
            data-testid="hub-save-storefront-copy"
            onClick={() => {
              setBusy(true);
              void saveStorefrontCopyFieldsAction({
                parentSku,
                childSkus,
                disclaimerHtml: disclaimer,
                installPdfUrl: pdfUrl,
                faqsJson: faqText,
                embedToken,
              })
                .then((res) => {
                  if (!res.ok) onToast?.(res.error, false);
                  else {
                    onToast?.("Storefront copy saved (Hub SSOT)", true);
                    onChanged?.();
                  }
                })
                .finally(() => setBusy(false));
            }}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-900 hover:bg-slate-50 disabled:opacity-50"
          >
            Save Hub Copy Fields
          </button>
        </div>

        <div>
          <div className="mb-1 grid grid-cols-3 gap-2 text-[10px] font-bold uppercase tracking-wide text-slate-500">
            <span>Field</span>
            <span>Hub Value</span>
            <span>Live Woo Value</span>
          </div>
          <SideCell
            label="Title"
            hubValue={hub.title}
            wooValue={liveWoo.loading ? "Loading…" : liveWoo.name ?? woo?.title ?? null}
          />
          <SideCell
            label="Retail Price"
            hubValue={hub.retailPrice}
            wooValue={
              liveWoo.loading
                ? "Loading…"
                : liveWoo.regularPrice ?? woo?.retailPrice ?? null
            }
          />
          <SideCell
            label={'Net W" × D" × H"'}
            hubValue={hub.netDims}
            wooValue={woo?.netDims ?? null}
          />
          <SideCell
            label="Active Variations"
            hubValue={hub.variations}
            wooValue={
              liveWoo.loading
                ? "Loading…"
                : liveWoo.variationCount > 0
                  ? `${liveWoo.variationCount} variations`
                  : woo?.variations ?? null
            }
          />
          <SideCell
            label="Woo Status"
            hubValue={null}
            wooValue={
              liveWoo.loading ? "Loading…" : liveWoo.status ?? null
            }
          />
          <SideCell
            label="Finish Profile"
            hubValue={hub.finishProfile}
            wooValue={woo?.finishProfile ?? null}
          />
          <SideCell
            label="Assigned Add-Ons"
            hubValue={hub.addons}
            wooValue={woo?.addons ?? null}
          />
          <SideCell
            label="3D .glb Status"
            hubValue={glbBadge}
            wooValue={
              woo?.glbLinked
                ? "3D GLB Linked"
                : woo
                  ? "No 3D GLB — Lifestyle Gallery Mode"
                  : null
            }
          />
          <div className="grid grid-cols-3 gap-2 border-b border-slate-100 py-2 text-[11px]">
            <div className="font-semibold text-slate-700">Hero + Gallery</div>
            <div className="flex flex-wrap gap-1">
              {hub.heroUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={hub.heroUrl} alt="Hub hero" className="h-10 w-10 rounded object-cover" />
              ) : (
                <span>—</span>
              )}
              {hub.galleryUrls.slice(0, 4).map((u) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img key={u} src={u} alt="" className="h-10 w-10 rounded object-cover opacity-80" />
              ))}
            </div>
            <div className="flex flex-wrap gap-1">
              {woo?.heroUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={woo.heroUrl} alt="Woo hero" className="h-10 w-10 rounded object-cover" />
              ) : (
                <span>—</span>
              )}
              {(woo?.galleryUrls ?? []).slice(0, 4).map((u) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img key={u} src={u} alt="" className="h-10 w-10 rounded object-cover opacity-80" />
              ))}
            </div>
          </div>
        </div>

        <div>
          <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-700">
            Parent Notes &amp; Comments
            <textarea
              data-testid="mia-parent-notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-[12px] text-slate-900"
              placeholder="Mia / Rob review notes for this parent…"
            />
          </label>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              data-testid="mia-save-notes"
              onClick={() => void saveNotes()}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-900 hover:bg-slate-50 disabled:opacity-50"
            >
              Save Notes
            </button>
            {miaReviewedBy ? (
              <span className="text-[10px] text-slate-500">
                Last reviewer: {miaReviewedBy}
                {miaReviewedAt
                  ? ` · ${new Date(miaReviewedAt).toLocaleString()}`
                  : ""}
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            data-testid="mia-approve-live"
            onClick={() => void setApproval("approved")}
            className="rounded-lg bg-emerald-700 px-3 py-1.5 text-[12px] font-bold text-white hover:bg-emerald-800 disabled:opacity-50"
          >
            Approve for Live ✅
          </button>
          <button
            type="button"
            disabled={busy}
            data-testid="mia-needs-changes"
            onClick={() => void setApproval("needs_changes")}
            className="rounded-lg bg-amber-500 px-3 py-1.5 text-[12px] font-bold text-white hover:bg-amber-600 disabled:opacity-50"
          >
            Needs Changes ⚠️
          </button>
          <button
            type="button"
            disabled={busy}
            data-testid="mia-reset-pending"
            onClick={() => void setApproval("pending")}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[12px] font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            Reset to Pending
          </button>
          <span
            data-testid="mia-live-status"
            className="inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-2 py-1 text-[10px] font-semibold uppercase text-slate-700"
          >
            Status: {status || "pending"}
          </span>
        </div>

        <div>
          <div className="mb-1 flex items-center justify-between gap-2">
            <h4 className="text-[11px] font-bold uppercase tracking-wide text-slate-700">
              Go-Live Preflight Checklist
            </h4>
            <button
              type="button"
              disabled={previewBusy}
              onClick={() => void refreshGate()}
              className="text-[10px] font-semibold text-indigo-700 hover:underline disabled:opacity-50"
            >
              {previewBusy ? "Checking…" : "Refresh Preflight"}
            </button>
          </div>
          <div className="flex flex-wrap gap-1.5" data-testid="go-live-preflight">
            {checklist.length === 0 ? (
              <span className="text-[11px] text-slate-500">
                Click Refresh Preflight to evaluate Phase 1 + Mia + consumer checks.
              </span>
            ) : (
              checklist.map((c) => (
                <Pill key={c.id} ok={c.ok} label={`${c.label}: ${c.detail}`} />
              ))
            )}
          </div>
          {gate && !gate.canPublish ? (
            <ul className="mt-2 list-disc pl-5 text-[11px] text-rose-800">
              {gate.blockReasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          ) : null}
          <button
            type="button"
            disabled={syncBusy || busy || !canPublish || !onSyncApproved}
            data-testid="sync-approved-to-woo"
            onClick={() => void onSyncApproved?.()}
            className="mt-2 rounded-lg bg-indigo-700 px-3 py-1.5 text-[12px] font-bold text-white hover:bg-indigo-800 disabled:cursor-not-allowed disabled:opacity-40"
            title={
              canPublish
                ? "Push approved Phase-1 parent to Woo"
                : "Blocked until Go-Live Preflight passes"
            }
          >
            {syncBusy ? "Syncing…" : "Sync Approved Item to Woo"}
          </button>
        </div>

        <div>
          <h4 className="mb-1 text-[11px] font-bold uppercase tracking-wide text-slate-700">
            Configurations / Heights &amp; Sizes
          </h4>
          <div className="space-y-1.5" data-testid="variant-launch-phase-panel">
            {variants.length === 0 ? (
              <p className="text-[11px] text-slate-500">No child variants in this family.</p>
            ) : (
              variants.map((v) => {
                const phase1 = String(v.launchPhase).toLowerCase() === "phase_1";
                return (
                  <div
                    key={v.globalSku}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-[12px] font-semibold text-slate-900">
                        {v.label}
                      </p>
                      <p className="font-mono text-[10px] text-slate-500">{v.globalSku}</p>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      data-testid={`variant-phase-toggle-${v.globalSku}`}
                      onClick={() =>
                        void toggleVariant(v, phase1 ? "later" : "phase_1")
                      }
                      className={`rounded-full border px-2.5 py-1 text-[10px] font-bold ${
                        phase1
                          ? "border-emerald-400 bg-emerald-50 text-emerald-900"
                          : "border-slate-300 bg-white text-slate-700"
                      }`}
                    >
                      {phase1 ? "Phase 1 (Include Live)" : "Phase 2 (Hold)"}
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

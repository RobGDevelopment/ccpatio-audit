"use client";

import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Loader2, Lock, Pencil, Plus } from "lucide-react";
import {
  assertHandednessSafety,
  buildWebsiteFamilyCards,
  type WebsiteFamilyCard,
  type WebsiteFamilyChild,
  type WebsiteFamilySourceRow,
} from "@/server/ecommerce/website-families";
import { miaApprovedReadinessFlags } from "@/server/ecommerce/mia-resolution";
import { CatalogFamilyCardsSkeleton } from "../CatalogFirstPaintSkeleton";
import {
  familyChecksWaiting,
  studioReadinessLabel,
  type ReadinessDots,
  type StudioCardMeta,
} from "@/lib/catalog/cascading-explorer";
import SentinelCenterCard, {
  type FamilyCommentView,
  type SentinelIssueView,
} from "./SentinelCenterCard";

type Props = {
  rows: WebsiteFamilySourceRow[];
  loading?: boolean;
  /** Row click / `Edit` button → opens the product drawer for that SKU. */
  onOpenChild?: (globalSku: string, listingId?: string | null) => void;
  onSyncFamily?: (family: WebsiteFamilyCard) => void | Promise<void>;
  /** Opens Mia's `+ Add Size / Config` builder for this family. */
  onAddVariant?: (family: WebsiteFamilyCard) => void;
  /** Family key currently syncing to Woo — shows spinner / disables button. */
  syncingFamilyKey?: string | null;
  /** Family key whose Add Size / Config modal is open. */
  addingVariantFamilyKey?: string | null;
  /** Inline confirmation or error banner under the cards. */
  actionBanner?: { tone: "ok" | "error"; text: string } | null;
  /** Expand every card on first paint (tests / print views). */
  defaultOpen?: boolean;
  testIdPrefix?: string;
  /** PR #42 Sentinel center-card inputs */
  sentinelIssues?: SentinelIssueView[];
  sentinelComments?: FamilyCommentView[];
  sentinelLastScannedAt?: string | null;
  resolveWooProductId?: (family: WebsiteFamilyCard) => number | null;
  onSentinelScanFamily?: (wooProductId: number) => Promise<void>;
  onSentinelAccept?: (issue: SentinelIssueView) => Promise<void>;
  onSentinelFix?: (issue: SentinelIssueView) => void;
  onSentinelAddNote?: (input: {
    wooProductId: number | null;
    familySku: string | null;
    body: string;
  }) => Promise<void>;
  onSentinelResolveNote?: (commentId: string) => Promise<void>;
  /**
   * Phase 8 Studio View: photo-first cards with progressive disclosure. A closed card shows the
   * hero photo, net sizes, starting MSRP, a 4-dot readiness meter, the Build & Ship pill and a
   * calm "N checks waiting" pill; opening it reveals the Sentinel checks, variation selects,
   * family actions and the size rows (all existing hooks unchanged).
   */
  studioMode?: boolean;
  studioMeta?: (card: WebsiteFamilyCard) => StudioCardMeta | null;
};

const DOT_LABELS: Array<[keyof ReadinessDots, string]> = [
  ["photo", "Photo"],
  ["netSizes", "Net Sizes"],
  ["copyAndPrice", "Copy & Price"],
  ["miaCertified", "Mia Certified"],
];

function ReadinessDotsMeter({ dots, testId }: { dots: ReadinessDots; testId: string }) {
  const done = DOT_LABELS.filter(([k]) => dots[k]).length;
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2 py-0.5"
      data-testid={testId}
      data-score={done}
      title={DOT_LABELS.map(([k, l]) => `${l}: ${dots[k] ? "done" : "to do"}`).join(" · ")}
      aria-label={`Readiness ${done} of 4: ${DOT_LABELS.map(([k, l]) => `${l} ${dots[k] ? "done" : "to do"}`).join(", ")}`}
    >
      {DOT_LABELS.map(([k, l]) => (
        <span
          key={k}
          aria-hidden
          className={`h-2 w-2 rounded-full ${dots[k] ? "bg-emerald-500" : "border border-slate-300 bg-slate-100"}`}
          title={l}
        />
      ))}
      <span className="ml-0.5 text-[10px] font-semibold text-slate-700">{done}/4</span>
    </span>
  );
}

const SELECT_CLASS =
  "ml-1 h-8 rounded border border-slate-300 bg-white px-2 text-xs text-slate-900";
const LABEL_CLASS = "text-[10px] font-semibold uppercase tracking-wide text-slate-700";

function slugKey(key: string): string {
  return key.replace(/\s+/g, "-");
}

function katanaCell(child: WebsiteFamilyChild): { text: string; title: string } {
  const id = child.katanaVariantId;
  const sku = child.katanaMatchedSku;
  if (!id && !sku) return { text: "—", title: "No Katana variant matched yet" };
  const text = [id ? `#${id}` : null, sku].filter(Boolean).join(" · ");
  return { text, title: child.katanaMatchedName || sku || `Katana variant ${id}` };
}

export default function WebsiteFamilyCards({
  rows,
  loading = false,
  onOpenChild,
  onSyncFamily,
  onAddVariant,
  syncingFamilyKey = null,
  addingVariantFamilyKey = null,
  actionBanner = null,
  defaultOpen = false,
  testIdPrefix = "website-family",
  sentinelIssues = [],
  sentinelComments = [],
  sentinelLastScannedAt = null,
  resolveWooProductId,
  onSentinelScanFamily,
  onSentinelAccept,
  onSentinelFix,
  onSentinelAddNote,
  onSentinelResolveNote,
  studioMode = false,
  studioMeta,
}: Props) {
  const cards = useMemo(() => buildWebsiteFamilyCards(rows), [rows]);
  const [openKeys, setOpenKeys] = useState<Record<string, boolean>>({});
  const [previewSize, setPreviewSize] = useState<Record<string, string>>({});
  const [previewConfig, setPreviewConfig] = useState<Record<string, string>>({});

  if (loading && rows.length === 0) {
    return (
      <CatalogFamilyCardsSkeleton
        testId={`${testIdPrefix}-loading`}
        statusText="Loading certified catalog…"
      />
    );
  }

  if (cards.length === 0) {
    return (
      <div
        className="rounded-2xl border border-slate-200 bg-white px-6 py-12 text-center text-sm text-slate-700"
        data-testid={`${testIdPrefix}-empty`}
      >
        No website families match this filter.
      </div>
    );
  }

  return (
    <div className="space-y-3" data-testid={`${testIdPrefix}-list`}>
      {actionBanner ? (
        <div
          role="status"
          data-testid={`${testIdPrefix}-action-banner`}
          data-tone={actionBanner.tone}
          className={`rounded-xl border px-4 py-2 text-xs font-medium ${
            actionBanner.tone === "ok"
              ? "border-emerald-300 bg-emerald-50 text-emerald-900"
              : "border-rose-300 bg-rose-50 text-rose-900"
          }`}
        >
          {actionBanner.text}
        </div>
      ) : null}
      {cards.map((card) => {
        const open = openKeys[card.familyKey] ?? defaultOpen;
        const key = slugKey(card.familyKey);
        const mode = card.axisMode ?? "none";
        const showSize = mode === "size_only" || mode === "two_axis";
        const showConfig = mode === "config_only" || mode === "two_axis";
        const sizeVal = previewSize[card.familyKey] ?? card.sizeOptions[0] ?? "";
        const configVal =
          previewConfig[card.familyKey] ?? card.configurationOptions[0] ?? "";
        const handedOk = assertHandednessSafety(card);
        const isSyncing = syncingFamilyKey === card.familyKey;
        const isAdding = addingVariantFamilyKey === card.familyKey;
        const meta = studioMode ? studioMeta?.(card) ?? null : null;
        const wooProductId = resolveWooProductId?.(card) ?? null;
        const checksWaiting = studioMode
          ? familyChecksWaiting({
              issues: sentinelIssues,
              comments: sentinelComments,
              childSkus: card.children.map((c) => c.globalSku),
              wooProductId,
            })
          : 0;
        // Studio View: noisy controls (Sentinel chips, variation selects, family actions) only
        // appear once the card is opened. Classic view always shows them.
        const showDetail = !studioMode || open;
        const toggleOpen = () =>
          setOpenKeys((prev) => ({
            ...prev,
            [card.familyKey]: !open,
          }));
        return (
          <section
            key={card.familyKey}
            className={`overflow-hidden rounded-2xl border bg-white ${
              studioMode && open ? "border-slate-400 shadow-md ring-1 ring-slate-300" : "border-slate-200"
            }`}
            data-testid={`${testIdPrefix}-card-${key}`}
            data-handedness-safe={handedOk ? "true" : "false"}
            data-axis-mode={mode}
            data-studio-open={studioMode ? (open ? "true" : "false") : undefined}
          >
            <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 bg-slate-50 px-4 py-3">
              {studioMode ? (
                <button
                  type="button"
                  onClick={toggleOpen}
                  aria-label={`${open ? "Close" : "Open"} ${card.familyTitle}`}
                  className="h-16 w-16 shrink-0 overflow-hidden rounded-xl border border-slate-200 bg-white"
                  data-testid={`${testIdPrefix}-hero-${key}`}
                >
                  {meta?.heroUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={meta.heroUrl} alt="" className="h-full w-full object-cover" loading="lazy" />
                  ) : (
                    <span className="flex h-full w-full items-center justify-center bg-[repeating-linear-gradient(45deg,#f8fafc,#f8fafc_6px,#eef2f6_6px,#eef2f6_12px)] text-[9px] font-semibold uppercase tracking-wide text-slate-500">
                      No photo
                    </span>
                  )}
                </button>
              ) : null}
              <div className="min-w-0 flex-1">
                <button
                  type="button"
                  className="flex items-center gap-2 text-left"
                  data-testid={`${testIdPrefix}-toggle-${key}`}
                  aria-expanded={open}
                  onClick={toggleOpen}
                >
                  {open ? (
                    <ChevronDown className="h-4 w-4 text-slate-900" />
                  ) : (
                    <ChevronRight className="h-4 w-4 text-slate-700" />
                  )}
                  <span className="text-sm font-semibold text-slate-900">{card.familyTitle}</span>
                  {card.sectionalSetBadge ? (
                    <span
                      data-testid={`${testIdPrefix}-set-badge-${key}`}
                      className="rounded-full border border-indigo-300 bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-indigo-800"
                    >
                      {card.sectionalSetBadge}
                    </span>
                  ) : null}
                </button>
                <p
                  className="mt-1 pl-6 text-[11px] text-slate-700"
                  data-testid={`${testIdPrefix}-readiness-${key}`}
                >
                  {card.variationSummary} · {card.childCount} SKU
                  {card.childCount === 1 ? "" : "s"} ·{" "}
                  {studioMode && meta ? studioReadinessLabel(meta.dots) : card.readinessLabel}
                </p>
                {studioMode && meta ? (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5 pl-6" data-testid={`${testIdPrefix}-studio-${key}`}>
                    <span className="text-[11px] text-slate-800" data-testid={`${testIdPrefix}-net-${key}`}>
                      {meta.netDims ? `Net ${meta.netDims}` : "Net sizes to add"}
                    </span>
                    <span className="text-[11px] font-semibold text-slate-900" data-testid={`${testIdPrefix}-from-${key}`}>
                      {meta.startingMsrp ? `From ${meta.startingMsrp}` : "Price to add"}
                    </span>
                    <ReadinessDotsMeter dots={meta.dots} testId={`${testIdPrefix}-dots-${key}`} />
                    {meta.shipPill ? (
                      <span
                        className="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] font-semibold text-sky-900"
                        data-testid={`${testIdPrefix}-ship-${key}`}
                      >
                        Build &amp; Ship · {meta.shipPill}
                      </span>
                    ) : null}
                    {!open && checksWaiting > 0 ? (
                      <button
                        type="button"
                        onClick={toggleOpen}
                        className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-900 hover:bg-amber-100"
                        data-testid={`${testIdPrefix}-checks-${key}`}
                      >
                        {checksWaiting} check{checksWaiting === 1 ? "" : "s"} waiting
                      </button>
                    ) : null}
                  </div>
                ) : null}
                {showDetail ? (
                <div className="mt-2 flex flex-wrap items-center gap-2 pl-6">
                  {mode === "simple" && card.specLabel ? (
                    <span
                      data-testid={`${testIdPrefix}-spec-${key}`}
                      className="rounded-full border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-800"
                    >
                      {card.specLabel}
                    </span>
                  ) : null}
                  {showSize ? (
                    <label className={LABEL_CLASS}>
                      Size
                      <select
                        data-testid={`${testIdPrefix}-size-${key}`}
                        value={sizeVal}
                        onChange={(e) =>
                          setPreviewSize((p) => ({
                            ...p,
                            [card.familyKey]: e.target.value,
                          }))
                        }
                        className={SELECT_CLASS}
                      >
                        {card.sizeOptions.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                  {showConfig ? (
                    <label className={LABEL_CLASS}>
                      Configuration
                      <select
                        data-testid={`${testIdPrefix}-config-${key}`}
                        value={configVal}
                        onChange={(e) =>
                          setPreviewConfig((p) => ({
                            ...p,
                            [card.familyKey]: e.target.value,
                          }))
                        }
                        className={SELECT_CLASS}
                      >
                        {card.configurationOptions.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                </div>
                ) : null}
              </div>
              {showDetail ? (
              <>
              <SentinelCenterCard
                familyKey={card.familyKey}
                familyTitle={card.familyTitle}
                childSkus={card.children.map((c) => c.globalSku)}
                wooProductId={wooProductId}
                childCount={card.childCount}
                issues={sentinelIssues}
                comments={sentinelComments}
                lastScannedAt={sentinelLastScannedAt}
                onScan={onSentinelScanFamily}
                onAccept={onSentinelAccept}
                onFix={onSentinelFix}
                onAddNote={onSentinelAddNote}
                onResolveNote={onSentinelResolveNote}
              />
              <div className="flex flex-wrap items-center gap-2">
                {onAddVariant ? (
                  <button
                    type="button"
                    data-testid={`${testIdPrefix}-add-variant-${key}`}
                    disabled={isAdding || isSyncing}
                    aria-busy={isAdding}
                    onClick={() => onAddVariant(card)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-900 shadow-sm hover:bg-slate-50 disabled:opacity-60"
                  >
                    {isAdding ? (
                      <Loader2 className="h-3 w-3 animate-spin" data-testid={`${testIdPrefix}-add-spinner-${key}`} />
                    ) : (
                      <Plus className="h-3 w-3" />
                    )}
                    {isAdding ? "Opening…" : "Add Size / Arm / Left-Right"}
                  </button>
                ) : null}
                {onSyncFamily ? (
                  <button
                    type="button"
                    data-testid={`${testIdPrefix}-sync-${key}`}
                    disabled={isSyncing || isAdding}
                    aria-busy={isSyncing}
                    onClick={() => void onSyncFamily(card)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60"
                  >
                    {isSyncing ? (
                      <Loader2 className="h-3 w-3 animate-spin" data-testid={`${testIdPrefix}-sync-spinner-${key}`} />
                    ) : null}
                    {isSyncing ? "Syncing…" : "Sync Family to WooCommerce"}
                  </button>
                ) : null}
              </div>
              </>
              ) : null}
            </header>
            {open ? (
              <div className="overflow-x-auto">
                <table className="min-w-full text-left text-xs">
                  <thead className="bg-slate-100 text-[10px] font-semibold uppercase tracking-wide text-slate-700">
                    <tr>
                      <th className="px-3 py-2">FIN-* SKU</th>
                      <th className="px-3 py-2">Size / Config</th>
                      <th className="px-3 py-2">MSRP</th>
                      <th className="px-3 py-2">Katana Variant</th>
                      <th className="px-3 py-2">Build Dims</th>
                      <th className="px-3 py-2">Crate Dims</th>
                      <th className="px-3 py-2">Media</th>
                      <th className="px-3 py-2">Mia</th>
                      <th className="px-3 py-2" />
                    </tr>
                  </thead>
                  <tbody>
                    {card.children.map((child) => {
                      const katana = katanaCell(child);
                      const selected =
                        (!showSize || child.sizeLabel === sizeVal) &&
                        (!showConfig || child.configurationLabel === configVal) &&
                        (showSize || showConfig);
                      return (
                        <tr
                          key={child.globalSku}
                          className={`cursor-pointer border-t border-slate-200 text-slate-900 hover:bg-slate-50 ${
                            selected ? "bg-slate-50" : ""
                          }`}
                          data-testid={`${testIdPrefix}-child-${child.globalSku}`}
                          data-selected={selected ? "true" : "false"}
                          onClick={() => onOpenChild?.(child.globalSku, child.listingId)}
                        >
                          <td className="px-3 py-2">
                            <span className="inline-flex items-center gap-1 font-mono text-slate-900">
                              <Lock className="h-3 w-3 text-slate-700" />
                              {child.globalSku}
                            </span>
                          </td>
                          <td
                            className="px-3 py-2 text-slate-700"
                            data-testid={`${testIdPrefix}-size-config-${child.globalSku}`}
                          >
                            {child.sizeConfigLabel || "—"}
                          </td>
                          <td className="px-3 py-2 tabular-nums">
                            {child.aluminumMsrpLabel ||
                              (child.aluminumMsrp != null
                                ? `$${child.aluminumMsrp.toLocaleString()}`
                                : "—")}
                          </td>
                          <td
                            className="px-3 py-2 font-mono text-[10px] text-slate-700"
                            title={katana.title}
                            data-testid={`${testIdPrefix}-katana-${child.globalSku}`}
                          >
                            {katana.text}
                          </td>
                          <td
                            className="px-3 py-2 text-slate-700"
                            data-testid={`${testIdPrefix}-build-${child.globalSku}`}
                          >
                            {child.buildDimsLabel || "—"}
                          </td>
                          <td
                            className="px-3 py-2 text-slate-700"
                            data-testid={`${testIdPrefix}-crate-${child.globalSku}`}
                          >
                            {child.crateDimsLabel || "—"}
                          </td>
                          <td className="px-3 py-2">
                            {child.hasMedia ? (
                              <span className="inline-flex flex-wrap gap-1">
                                {child.imageUrl ? (
                                  <span className="rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-800">
                                    Photo
                                  </span>
                                ) : null}
                                {child.model3dGlbUrl ? (
                                  <span className="rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-800">
                                    3D
                                  </span>
                                ) : null}
                              </span>
                            ) : (
                              <span className="text-slate-700">—</span>
                            )}
                          </td>
                          <td className="px-3 py-2">
                            <div className="flex flex-wrap gap-1">
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                  child.miaApproved
                                    ? "bg-emerald-50 text-emerald-900 border border-emerald-300"
                                    : "bg-amber-50 text-amber-950 border border-amber-300"
                                }`}
                              >
                                {child.miaApproved ? "Mia Approved" : "Pending"}
                              </span>
                              {miaApprovedReadinessFlags({
                                miaApproved: Boolean(child.miaApproved),
                                aluminumMsrpValue: child.aluminumMsrp,
                                aluminumMsrpLabel: child.aluminumMsrpLabel,
                                katanaVariantId: child.katanaVariantId,
                                katanaMatchedSku: child.katanaMatchedSku,
                              }).map((flag) => (
                                <span
                                  key={flag}
                                  data-testid={`${testIdPrefix}-flag-${flag === "Needs Price" ? "needs-price" : "unlinked"}-${child.globalSku}`}
                                  className="rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-950"
                                >
                                  {flag}
                                </span>
                              ))}
                            </div>
                          </td>
                          <td className="px-3 py-2">
                            {onOpenChild ? (
                              <button
                                type="button"
                                data-testid={`${testIdPrefix}-edit-${child.globalSku}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onOpenChild(child.globalSku, child.listingId);
                                }}
                                className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-1 text-[10px] font-semibold text-slate-900 hover:bg-slate-50"
                              >
                                <Pencil className="h-3 w-3" />
                                Edit
                              </button>
                            ) : null}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

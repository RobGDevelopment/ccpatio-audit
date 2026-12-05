"use client";

import { useEffect, useMemo, useState } from "react";
import { Layers, Loader2, Plus, Trash2, X } from "lucide-react";
import {
  calculateSectionalSetPrice,
  formatSectionalSetBadge,
  summarizeSectionalDimensions,
  type SectionalBundleComponent,
  type SectionalBundleConfig,
  type SectionalComponentCatalogInfo,
  type SectionalComponentOrientation,
  type SectionalPricingMode,
  type SectionalStandaloneMode,
} from "@/server/ecommerce/sectional-bundle-pure";
import { normalizeSizeChildDisplayTitle } from "@/server/ecommerce/title-clean";
import { saveSectionalBundleAction } from "@/app/embed/admin/master-catalog/ecommerce/actions";

export type SectionalBuilderListingOption = {
  id: string;
  globalSku: string;
  productName: string;
  storefrontDisplayTitle?: string | null;
  collectionLabel?: string | null;
  aluminumMsrpValue?: number | null;
  overallWidthIn?: string | number | null;
  overallDepthIn?: string | number | null;
  overallHeightIn?: string | number | null;
  hubLength?: string | number | null;
  hubDepth?: string | number | null;
  hubHeight?: string | number | null;
  hubWeight?: string | number | null;
  sectionalBundle?: SectionalBundleConfig | null;
};

type Props = {
  open: boolean;
  onClose: () => void;
  listings: SectionalBuilderListingOption[];
  initialTargetSku?: string | null;
  embedToken?: string | null;
  onSaved?: (result: {
    targetSku: string;
    config: SectionalBundleConfig | null;
    effectiveMsrp: number | null;
  }) => void;
  onToast?: (msg: string) => void;
};

function toPositiveNum(raw: string | number | null | undefined): number | null {
  if (raw == null || raw === "") return null;
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function cleanDisplayTitle(row: SectionalBuilderListingOption): string {
  const norm = normalizeSizeChildDisplayTitle({
    globalSku: row.globalSku,
    title: row.storefrontDisplayTitle || row.productName,
    productName: row.productName,
    widthIn: row.overallWidthIn ?? row.hubLength,
    depthIn: row.overallDepthIn ?? row.hubDepth,
  });
  return norm.displayTitle || row.productName;
}

export default function SectionalBundleBuilderModal({
  open,
  onClose,
  listings,
  initialTargetSku,
  embedToken,
  onSaved,
  onToast,
}: Props) {
  const [targetSku, setTargetSku] = useState("");
  const [setPieceCountLabel, setSetPieceCountLabel] = useState("3-Piece Sectional");
  const [pricingMode, setPricingMode] = useState<SectionalPricingMode>("sum_pieces");
  const [customPriceText, setCustomPriceText] = useState("");
  const [standaloneMode, setStandaloneMode] = useState<SectionalStandaloneMode>(
    "also_sold_individually",
  );
  const [components, setComponents] = useState<SectionalBundleComponent[]>([]);
  const [pieceSearch, setPieceSearch] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sortedListings = useMemo(
    () =>
      [...listings].sort((a, b) =>
        cleanDisplayTitle(a).localeCompare(cleanDisplayTitle(b)),
      ),
    [listings],
  );

  const catalogInfoMap = useMemo(() => {
    const map = new Map<string, SectionalComponentCatalogInfo>();
    for (const l of listings) {
      map.set(l.globalSku.trim().toUpperCase(), {
        sku: l.globalSku.trim().toUpperCase(),
        title: cleanDisplayTitle(l),
        aluminumMsrp: l.aluminumMsrpValue ?? null,
        widthIn: toPositiveNum(l.overallWidthIn ?? l.hubLength),
        depthIn: toPositiveNum(l.overallDepthIn ?? l.hubDepth),
        heightIn: toPositiveNum(l.overallHeightIn ?? l.hubHeight),
        weightLb: toPositiveNum(l.hubWeight),
      });
    }
    return map;
  }, [listings]);

  const targetListing = useMemo(
    () =>
      listings.find(
        (l) => l.globalSku.trim().toUpperCase() === targetSku.trim().toUpperCase(),
      ) ?? null,
    [listings, targetSku],
  );

  useEffect(() => {
    if (!open) return;
    setError(null);
    const seedSku =
      (initialTargetSku ?? "").trim().toUpperCase() ||
      listings.find((l) => l.sectionalBundle?.isMultiPieceSet)?.globalSku ||
      sortedListings[0]?.globalSku ||
      "";
    setTargetSku(seedSku);
  }, [open, initialTargetSku, listings, sortedListings]);

  useEffect(() => {
    if (!open || !targetSku) return;
    const matched = listings.find(
      (l) => l.globalSku.trim().toUpperCase() === targetSku.trim().toUpperCase(),
    );
    const existing = matched?.sectionalBundle ?? null;
    if (existing?.isMultiPieceSet) {
      setSetPieceCountLabel(existing.setPieceCountLabel);
      setPricingMode(existing.pricingMode);
      setStandaloneMode(existing.componentStandaloneMode);
      setComponents(existing.components.map((c) => ({ ...c })));
      setCustomPriceText(
        matched?.aluminumMsrpValue != null
          ? matched.aluminumMsrpValue.toFixed(2)
          : "",
      );
    } else {
      setSetPieceCountLabel("3-Piece Sectional");
      setPricingMode("sum_pieces");
      setStandaloneMode("also_sold_individually");
      setComponents([]);
      setCustomPriceText(
        matched?.aluminumMsrpValue != null
          ? matched.aluminumMsrpValue.toFixed(2)
          : "",
      );
    }
  }, [open, targetSku, listings]);

  const candidatePieces = useMemo(() => {
    const q = pieceSearch.trim().toLowerCase();
    const tSku = targetSku.trim().toUpperCase();
    const chosen = new Set(components.map((c) => c.sku.toUpperCase()));
    return sortedListings
      .filter((l) => {
        const skuUpper = l.globalSku.trim().toUpperCase();
        if (skuUpper === tSku || chosen.has(skuUpper)) return false;
        if (!q) return true;
        return (
          skuUpper.toLowerCase().includes(q) ||
          cleanDisplayTitle(l).toLowerCase().includes(q) ||
          (l.collectionLabel ?? "").toLowerCase().includes(q)
        );
      })
      .slice(0, 40);
  }, [sortedListings, pieceSearch, targetSku, components]);

  const draftConfig: SectionalBundleConfig = useMemo(
    () => ({
      isMultiPieceSet: true,
      setPieceCountLabel:
        setPieceCountLabel.trim() ||
        `${Math.max(2, components.reduce((s, c) => s + Math.max(1, c.qty), 0))}-Piece Sectional`,
      components,
      pricingMode,
      componentStandaloneMode: standaloneMode,
    }),
    [setPieceCountLabel, components, pricingMode, standaloneMode],
  );

  const customPriceNum = toPositiveNum(customPriceText);
  const pricePreview = useMemo(
    () => calculateSectionalSetPrice(draftConfig, catalogInfoMap, customPriceNum),
    [draftConfig, catalogInfoMap, customPriceNum],
  );

  const dimPreview = useMemo(
    () => summarizeSectionalDimensions(draftConfig, catalogInfoMap),
    [draftConfig, catalogInfoMap],
  );

  const badgePreview = formatSectionalSetBadge(
    components.length >= 2 ? draftConfig : null,
  );

  if (!open) return null;

  function addComponent(row: SectionalBuilderListingOption) {
    const sku = row.globalSku.trim().toUpperCase();
    const label = cleanDisplayTitle(row);
    const orient: SectionalComponentOrientation | null = sku.endsWith("-LS")
      ? "LS"
      : sku.endsWith("-RS")
        ? "RS"
        : "standard";
    setComponents((prev) => [
      ...prev,
      { sku, qty: 1, pieceLabel: label, orientation: orient },
    ]);
    const nextCount = components.reduce((s, c) => s + Math.max(1, c.qty), 0) + 1;
    if (/^\d+-Piece Sectional$/i.test(setPieceCountLabel.trim())) {
      setSetPieceCountLabel(`${nextCount}-Piece Sectional`);
    }
  }

  function removeComponent(sku: string) {
    setComponents((prev) => prev.filter((c) => c.sku !== sku));
  }

  function updateComponent(
    sku: string,
    patch: Partial<SectionalBundleComponent>,
  ) {
    setComponents((prev) =>
      prev.map((c) => (c.sku === sku ? { ...c, ...patch } : c)),
    );
  }

  async function handleSave(clearSet = false) {
    if (!targetSku.trim()) {
      setError("Pick a target product for this sectional set.");
      return;
    }
    if (!clearSet && components.length < 2) {
      setError("Add at least 2 included pieces to save a Multi-Piece Sectional Set.");
      return;
    }
    setSaving(true);
    setError(null);
    const res = await saveSectionalBundleAction({
      targetSku,
      listingId: targetListing?.id ?? null,
      config: clearSet ? null : draftConfig,
      customSetMsrp:
        !clearSet && pricingMode === "custom_set_price" ? customPriceNum : null,
      embedToken,
    });
    setSaving(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    onSaved?.({
      targetSku: res.targetSku,
      config: res.config,
      effectiveMsrp: res.effectiveMsrp,
    });
    onToast?.(
      clearSet
        ? `Cleared Multi-Piece Set configuration on ${res.targetSku}`
        : `Saved ${res.config?.setPieceCountLabel ?? "Multi-Piece Set"} on ${res.targetSku}`,
    );
    onClose();
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="Multi-Piece Sectional Set Builder"
      data-testid="sectional-bundle-builder-modal"
    >
      <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-white">
              <Layers className="h-4 w-4" />
            </span>
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                Multi-Piece Sectional / Set Builder
              </h2>
              <p className="text-[11px] text-slate-600">
                Group 2 or more separate Hub pieces into one clean website product while keeping factory build SKUs and freight math accurate.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-200 hover:text-slate-900"
            aria-label="Close sectional set builder"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4 text-xs text-slate-800">
          {error ? (
            <div
              role="alert"
              className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-900"
            >
              {error}
            </div>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="text-[11px] font-semibold text-slate-700">
                Target Website Set Product
              </span>
              <select
                value={targetSku}
                onChange={(e) => setTargetSku(e.target.value)}
                data-testid="sectional-target-sku-select"
                className="mt-1 h-9 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900"
              >
                {sortedListings.map((l) => (
                  <option key={l.id} value={l.globalSku}>
                    {cleanDisplayTitle(l)} ({l.globalSku})
                  </option>
                ))}
              </select>
            </label>

            <label className="block">
              <span className="text-[11px] font-semibold text-slate-700">
                Set Label
              </span>
              <div className="mt-1 flex items-center gap-2">
                <input
                  type="text"
                  value={setPieceCountLabel}
                  onChange={(e) => setSetPieceCountLabel(e.target.value)}
                  placeholder="3-Piece Sectional"
                  data-testid="sectional-label-input"
                  className="h-9 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900"
                />
                {badgePreview ? (
                  <span className="rounded-full border border-indigo-300 bg-indigo-50 px-2.5 py-1 text-[10px] font-bold text-indigo-800">
                    {badgePreview}
                  </span>
                ) : null}
              </div>
            </label>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            {/* Left: Picker */}
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-[11px] font-bold uppercase tracking-wide text-slate-700">
                  1. Pick Included Hub Pieces
                </h3>
                <span className="text-[10px] text-slate-500">
                  Click + Add on each piece
                </span>
              </div>
              <input
                type="search"
                value={pieceSearch}
                onChange={(e) => setPieceSearch(e.target.value)}
                placeholder="Search Bravada, Left Arm, Corner, Sofa, SKU..."
                data-testid="sectional-piece-search"
                className="mb-2 h-8 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs text-slate-900"
              />
              <div className="max-h-56 space-y-1 overflow-y-auto pr-1">
                {candidatePieces.length === 0 ? (
                  <p className="py-4 text-center text-[11px] text-slate-500">
                    No matching products found.
                  </p>
                ) : (
                  candidatePieces.map((row) => (
                    <div
                      key={row.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-slate-900">
                          {cleanDisplayTitle(row)}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500">
                          <span className="font-mono">{row.globalSku}</span>
                          {row.aluminumMsrpValue != null ? (
                            <span className="font-semibold text-emerald-700">
                              ${row.aluminumMsrpValue.toLocaleString("en-US")}
                            </span>
                          ) : null}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => addComponent(row)}
                        data-testid={`sectional-add-piece-${row.globalSku}`}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-indigo-300 bg-indigo-50 px-2 py-1 text-[10px] font-semibold text-indigo-800 hover:bg-indigo-100"
                      >
                        <Plus className="h-3 w-3" />
                        Add
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Right: Included Pieces */}
            <div className="rounded-xl border border-slate-200 bg-white p-3">
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-[11px] font-bold uppercase tracking-wide text-slate-700">
                  2. Included Pieces ({components.length})
                </h3>
                <span className="text-[10px] text-slate-500">
                  Total units: {dimPreview.pieceCount}
                </span>
              </div>
              {components.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 px-3 py-6 text-center text-[11px] text-slate-500">
                  Add 2 or more separate Hub pieces from the left to build a sectional set.
                </div>
              ) : (
                <div className="max-h-56 space-y-2 overflow-y-auto pr-1">
                  {components.map((comp) => {
                    const info = catalogInfoMap.get(comp.sku.toUpperCase());
                    return (
                      <div
                        key={comp.sku}
                        data-testid={`sectional-component-row-${comp.sku}`}
                        className="rounded-lg border border-slate-200 bg-slate-50/70 p-2"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1 space-y-1">
                            <input
                              type="text"
                              value={comp.pieceLabel}
                              onChange={(e) =>
                                updateComponent(comp.sku, {
                                  pieceLabel: e.target.value,
                                })
                              }
                              className="h-7 w-full rounded border border-slate-300 bg-white px-2 text-xs font-semibold text-slate-900"
                              aria-label={`Piece label for ${comp.sku}`}
                            />
                            <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-600">
                              <span className="font-mono">{comp.sku}</span>
                              {info?.aluminumMsrp != null ? (
                                <span className="font-semibold text-emerald-700">
                                  ${info.aluminumMsrp.toLocaleString("en-US")} each
                                </span>
                              ) : (
                                <span className="text-amber-700">Price missing</span>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <label className="flex items-center gap-1 text-[10px] text-slate-600">
                              Qty
                              <input
                                type="number"
                                min={1}
                                max={20}
                                value={comp.qty}
                                onChange={(e) =>
                                  updateComponent(comp.sku, {
                                    qty: Math.max(1, Number(e.target.value) || 1),
                                  })
                                }
                                className="h-7 w-12 rounded border border-slate-300 bg-white px-1.5 text-center text-xs text-slate-900"
                              />
                            </label>
                            <select
                              value={comp.orientation ?? "standard"}
                              onChange={(e) =>
                                updateComponent(comp.sku, {
                                  orientation: e.target
                                    .value as SectionalComponentOrientation,
                                })
                              }
                              className="h-7 rounded border border-slate-300 bg-white px-1.5 text-[10px] text-slate-800"
                              aria-label={`Orientation for ${comp.sku}`}
                            >
                              <option value="standard">Standard</option>
                              <option value="LS">Left-Side</option>
                              <option value="RS">Right-Side</option>
                            </select>
                            <button
                              type="button"
                              onClick={() => removeComponent(comp.sku)}
                              className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-700"
                              aria-label={`Remove ${comp.sku}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Pricing + Standalone Controls */}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
              <h3 className="text-[11px] font-bold uppercase tracking-wide text-slate-700">
                3. Set Pricing
              </h3>
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="radio"
                  name="sectional-pricing-mode"
                  checked={pricingMode === "sum_pieces"}
                  onChange={() => setPricingMode("sum_pieces")}
                  className="mt-0.5"
                />
                <span>
                  <span className="font-semibold text-slate-900">
                    Auto-sum included pieces
                  </span>
                  <span className="block text-[10px] text-slate-600">
                    {pricePreview.summedPiecesMsrp != null
                      ? `Combined Aluminum price: $${pricePreview.summedPiecesMsrp.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                      : "Add priced pieces to preview total"}
                  </span>
                </span>
              </label>
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="radio"
                  name="sectional-pricing-mode"
                  checked={pricingMode === "custom_set_price"}
                  onChange={() => setPricingMode("custom_set_price")}
                  className="mt-0.5"
                />
                <span className="flex-1">
                  <span className="font-semibold text-slate-900">
                    Custom set price
                  </span>
                  {pricingMode === "custom_set_price" ? (
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={customPriceText}
                      onChange={(e) => setCustomPriceText(e.target.value)}
                      placeholder="e.g. 9450.00"
                      data-testid="sectional-custom-price-input"
                      className="mt-1 h-8 w-full rounded border border-slate-300 bg-white px-2 text-xs text-slate-900"
                    />
                  ) : null}
                </span>
              </label>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
              <h3 className="text-[11px] font-bold uppercase tracking-wide text-slate-700">
                4. Individual Piece Website Visibility
              </h3>
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="radio"
                  name="sectional-standalone-mode"
                  checked={standaloneMode === "also_sold_individually"}
                  onChange={() => setStandaloneMode("also_sold_individually")}
                  className="mt-0.5"
                />
                <span>
                  <span className="font-semibold text-slate-900">
                    Also sold individually on website
                  </span>
                  <span className="block text-[10px] text-slate-600">
                    Each piece can still appear as its own website product.
                  </span>
                </span>
              </label>
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="radio"
                  name="sectional-standalone-mode"
                  checked={standaloneMode === "set_only_hide_standalone"}
                  onChange={() => setStandaloneMode("set_only_hide_standalone")}
                  data-testid="sectional-hide-standalone-radio"
                  className="mt-0.5"
                />
                <span>
                  <span className="font-semibold text-slate-900">
                    Set only — hide individual pieces on website
                  </span>
                  <span className="block text-[10px] text-slate-600">
                    Drafts standalone piece listings during website pushes while keeping Hub and factory build records active.
                  </span>
                </span>
              </label>
            </div>
          </div>

          {/* Combined Dimensions & Freight Preview */}
          {components.length >= 2 ? (
            <div
              className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-3"
              data-testid="sectional-preview-summary"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-indigo-950">
                  Included Pieces &amp; Dimensions Preview ({draftConfig.setPieceCountLabel})
                </span>
                <span className="text-xs font-bold text-emerald-800">
                  {pricePreview.effectiveMsrp != null
                    ? `$${pricePreview.effectiveMsrp.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                    : "Price pending"}
                </span>
              </div>
              <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[11px] text-indigo-950">
                {dimPreview.pieceLines.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
              {dimPreview.totalWeightLb != null ? (
                <p className="mt-1.5 text-[10px] font-medium text-indigo-900">
                  Combined piece weight for freight quotes: {dimPreview.totalWeightLb} lb (all pieces are automatically expanded for crate packing and shipping quotes).
                </p>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
          <div>
            {targetListing?.sectionalBundle?.isMultiPieceSet ? (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSave(true)}
                className="rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
              >
                Remove Set Grouping
              </button>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={saving || components.length < 2}
              onClick={() => void handleSave(false)}
              data-testid="sectional-save-btn"
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              Save Sectional Set in Hub
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Plus, Search, Sparkles, X } from "lucide-react";
import {
  createCatalogAddonFromModalAction,
  loadProductHubAddonsForModalAction,
  saveProductHubAddonsFromModalAction,
  type ModalHubAddonChecklistItem,
} from "@/app/embed/admin/master-catalog/ecommerce/actions";
import type {
  WooHubRowDiscrepancy,
  WooProductSnapshot,
} from "@/server/ecommerce/woo-row-discrepancy";
import type { AssignedAddonEntry } from "@/server/ecommerce/storefront-addons";

export type HubWooInlineAddonsModalPanelProps = {
  globalSku: string;
  embedToken?: string | null;
  websiteExtraFields?: string | null;
  cachedWoo?: WooProductSnapshot | null;
  hasMissingWebsiteUpgrades?: boolean;
  importingWebsiteUpgrades?: boolean;
  onQuickImportWebsiteUpgrades?: () => Promise<void> | void;
  onDiscrepancyUpdated: (
    nextDiscrepancy: WooHubRowDiscrepancy,
    confirmationMessage: string,
  ) => void;
  onClose: () => void;
  onToast?: (msg: string) => void;
};

type DraftRowState = {
  enabled: boolean;
  priceText: string;
};

export default function HubWooInlineAddonsModalPanel({
  globalSku,
  embedToken,
  websiteExtraFields,
  cachedWoo,
  hasMissingWebsiteUpgrades = false,
  importingWebsiteUpgrades = false,
  onQuickImportWebsiteUpgrades,
  onDiscrepancyUpdated,
  onClose,
  onToast,
}: HubWooInlineAddonsModalPanelProps) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedBanner, setSavedBanner] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [items, setItems] = useState<ModalHubAddonChecklistItem[]>([]);
  const [drafts, setDrafts] = useState<Record<string, DraftRowState>>({});
  const [familySiblingCount, setFamilySiblingCount] = useState(0);
  const [applyToFamily, setApplyToFamily] = useState(false);

  const panelRef = useRef<HTMLDivElement | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [newLabel, setNewLabel] = useState("");
  const [newPrice, setNewPrice] = useState("");
  const [newDescription, setNewDescription] = useState("");

  useEffect(() => {
    panelRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const hydrateDrafts = useCallback((loaded: ModalHubAddonChecklistItem[]) => {
    const nextDrafts: Record<string, DraftRowState> = {};
    for (const item of loaded) {
      const displayPrice =
        item.priceOverride != null ? item.priceOverride : item.catalogPrice;
      nextDrafts[item.addonSku] = {
        enabled: item.enabled,
        priceText: displayPrice.toFixed(2),
      };
    }
    setDrafts(nextDrafts);
  }, []);

  const reloadItems = useCallback(async () => {
    setLoading(true);
    setError(null);
    const res = await loadProductHubAddonsForModalAction({
      sku: globalSku,
      embedToken,
      websiteExtraFields,
    }).catch(() => null);
    setLoading(false);
    if (!res?.ok) {
      setError(
        res && "error" in res
          ? res.error
          : "Could not load Hub add-ons right now.",
      );
      return;
    }
    setItems(res.items);
    hydrateDrafts(res.items);
    setFamilySiblingCount(res.familySiblingCount);
  }, [embedToken, globalSku, hydrateDrafts, websiteExtraFields]);

  useEffect(() => {
    void reloadItems();
  }, [reloadItems]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        item.displayName.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.addonSku.toLowerCase().includes(q) ||
        (item.websiteUpgradeLabel ?? "").toLowerCase().includes(q),
    );
  }, [items, search]);

  const enabledCount = useMemo(
    () =>
      items.filter((item) => drafts[item.addonSku]?.enabled ?? item.enabled)
        .length,
    [drafts, items],
  );

  const handleSave = useCallback(async () => {
    setSaving(true);
    setError(null);
    setSavedBanner(null);

    const assignments: AssignedAddonEntry[] = items.map((item) => {
      const draft = drafts[item.addonSku];
      const enabled = draft ? draft.enabled : item.enabled;
      const parsedPrice = Number(draft?.priceText ?? item.catalogPrice);
      const validPrice =
        Number.isFinite(parsedPrice) && parsedPrice >= 0
          ? Math.round(parsedPrice * 100) / 100
          : item.catalogPrice;
      const priceOverride =
        Math.abs(validPrice - item.catalogPrice) < 0.01 ? null : validPrice;
      return {
        addonSku: item.addonSku,
        enabled,
        priceOverride,
      };
    });

    const res = await saveProductHubAddonsFromModalAction({
      sku: globalSku,
      assignments,
      applyToWebsiteFamily: familySiblingCount > 0 && applyToFamily,
      embedToken,
      cachedWoo,
    }).catch(() => null);

    setSaving(false);
    if (!res?.ok) {
      const msg =
        res && "error" in res
          ? res.error
          : "Could not save Hub add-ons right now.";
      setError(msg);
      onToast?.(msg);
      return;
    }

    const familyNote =
      res.updatedSiblingSkus.length > 0
        ? ` (also updated ${res.updatedSiblingSkus.length} other size${res.updatedSiblingSkus.length === 1 ? "" : "s"} in this family)`
        : "";
    const banner = `Saved in Hub — ready to sync to website${familyNote}`;
    setSavedBanner(banner);
    onToast?.(banner);
    if (res.discrepancy) {
      onDiscrepancyUpdated(res.discrepancy, banner);
    }
  }, [
    applyToFamily,
    cachedWoo,
    drafts,
    embedToken,
    familySiblingCount,
    globalSku,
    items,
    onDiscrepancyUpdated,
    onToast,
  ]);

  const handleCreateNew = useCallback(async () => {
    const label = newLabel.trim();
    const price = Number(newPrice);
    if (!label) {
      setError("Enter a name for the new upgrade option.");
      return;
    }
    if (!Number.isFinite(price) || price < 0) {
      setError("Enter a valid dollar price (0 or higher).");
      return;
    }

    setCreating(true);
    setError(null);
    setSavedBanner(null);

    const res = await createCatalogAddonFromModalAction({
      label,
      defaultPriceDollars: price,
      description: newDescription.trim() || undefined,
      sku: globalSku,
      applyToWebsiteFamily: familySiblingCount > 0 && applyToFamily,
      embedToken,
      cachedWoo,
    }).catch(() => null);

    setCreating(false);
    if (!res?.ok) {
      const msg =
        res && "error" in res
          ? res.error
          : "Could not create the new upgrade option.";
      setError(msg);
      return;
    }

    setNewLabel("");
    setNewPrice("");
    setNewDescription("");
    setNewOpen(false);
    const banner = `Added "${res.addon.displayName}" ($${res.addon.priceDelta.toFixed(2)}) and saved in Hub — ready to sync to website`;
    setSavedBanner(banner);
    onToast?.(banner);
    if (res.discrepancy) {
      onDiscrepancyUpdated(res.discrepancy, banner);
    }
    await reloadItems();
  }, [
    applyToFamily,
    cachedWoo,
    embedToken,
    familySiblingCount,
    globalSku,
    newDescription,
    newLabel,
    newPrice,
    onDiscrepancyUpdated,
    onToast,
    reloadItems,
  ]);

  const handleQuickImport = useCallback(async () => {
    if (!onQuickImportWebsiteUpgrades) return;
    await onQuickImportWebsiteUpgrades();
    await reloadItems();
  }, [onQuickImportWebsiteUpgrades, reloadItems]);

  return (
    <div
      data-testid={`hub-woo-inline-addons-overlay-${globalSku}`}
      role="dialog"
      aria-modal="true"
      aria-label={`Edit Hub Add-Ons for ${globalSku}`}
      className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/45 p-4"
      onClick={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        data-testid={`hub-woo-inline-addons-panel-${globalSku}`}
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-indigo-200 bg-white shadow-2xl outline-none"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-100 bg-indigo-50/60 px-4 py-3">
          <div>
            <h3 className="text-[14px] font-semibold text-slate-900">
              Edit Hub Add-Ons — {globalSku}
            </h3>
            <p className="text-[11.5px] text-slate-600">
              Turn upgrades and add-ons on or off and adjust Hub prices right here.{" "}
              <span className="font-semibold text-indigo-900">
                {enabledCount} selected
              </span>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {hasMissingWebsiteUpgrades && onQuickImportWebsiteUpgrades ? (
              <button
                type="button"
                data-testid={`hub-woo-panel-import-upgrades-${globalSku}`}
                disabled={importingWebsiteUpgrades || saving}
                onClick={() => void handleQuickImport()}
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-900 hover:bg-emerald-100 disabled:opacity-50"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {importingWebsiteUpgrades
                  ? "Adding Upgrades…"
                  : "Add Website Upgrades to Hub"}
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setNewOpen((prev) => !prev)}
              data-testid={`hub-woo-toggle-new-addon-${globalSku}`}
              className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-indigo-900 hover:bg-indigo-50"
            >
              <Plus className="h-3.5 w-3.5" />
              New Upgrade Option
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close inline add-on editor"
              data-testid={`hub-woo-close-inline-addons-${globalSku}`}
              className="rounded-lg border border-slate-200 bg-white p-1 text-slate-500 hover:bg-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {savedBanner ? (
            <div
              data-testid={`hub-woo-inline-addons-saved-${globalSku}`}
              role="status"
              className="mb-2.5 flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11.5px] font-medium text-emerald-950"
            >
              <Check className="h-3.5 w-3.5 shrink-0 text-emerald-700" />
              <span>{savedBanner}</span>
            </div>
          ) : null}

          {error ? (
            <div
              role="alert"
              className="mb-2.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11.5px] font-medium text-rose-900"
            >
              {error}
            </div>
          ) : null}

          {newOpen ? (
            <div
              data-testid={`hub-woo-new-addon-form-${globalSku}`}
              className="mb-2.5 rounded-lg border border-indigo-200 bg-indigo-50/30 p-2.5"
            >
              <p className="mb-2 text-[11px] font-semibold text-slate-800">
                + New Upgrade Option (adds to Hub master list &amp; turns on for{" "}
                {globalSku})
              </p>
              <div className="grid gap-2 sm:grid-cols-12">
                <input
                  type="text"
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                  placeholder="Upgrade name (e.g. Quick-Dry Foam)"
                  data-testid={`hub-woo-new-addon-name-${globalSku}`}
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-[12px] text-slate-900 sm:col-span-5"
                />
                <div className="flex items-center rounded-md border border-slate-300 bg-white px-2 sm:col-span-2">
                  <span className="text-[11px] text-slate-400">$</span>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={newPrice}
                    onChange={(e) => setNewPrice(e.target.value)}
                    placeholder="200"
                    data-testid={`hub-woo-new-addon-price-${globalSku}`}
                    className="w-full py-1.5 pl-1 text-[12px] text-slate-900 outline-none"
                  />
                </div>
                <input
                  type="text"
                  value={newDescription}
                  onChange={(e) => setNewDescription(e.target.value)}
                  placeholder="Short note (optional)"
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-[12px] text-slate-900 sm:col-span-3"
                />
                <button
                  type="button"
                  disabled={creating}
                  onClick={() => void handleCreateNew()}
                  data-testid={`hub-woo-new-addon-submit-${globalSku}`}
                  className="rounded-md bg-indigo-700 px-2.5 py-1.5 text-[11.5px] font-semibold text-white hover:bg-indigo-800 disabled:opacity-50 sm:col-span-2"
                >
                  {creating ? "Adding…" : "Add & Assign"}
                </button>
              </div>
            </div>
          ) : null}

          <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-1.5">
            <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search add-ons and upgrades (Ironwood, Dekton Sidearm, Arms, Casters, Fly Table, pillows, covers…)"
              data-testid={`hub-woo-inline-addons-search-${globalSku}`}
              className="w-full bg-transparent text-[12px] text-slate-800 outline-none placeholder:text-slate-400"
            />
          </div>

          {loading ? (
            <p className="py-6 text-center text-[12px] text-slate-500">
              Loading Hub add-ons…
            </p>
          ) : (
            <ul className="mt-2.5 space-y-1.5 pr-1">
              {filteredItems.map((item) => {
                const draft = drafts[item.addonSku] ?? {
                  enabled: item.enabled,
                  priceText: (item.priceOverride ?? item.catalogPrice).toFixed(2),
                };
                return (
                  <li
                    key={item.addonSku}
                    data-testid={`hub-woo-addon-row-${globalSku}-${item.addonSku}`}
                    className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-2.5 py-2 ${
                      draft.enabled
                        ? "border-indigo-300 bg-indigo-50/30"
                        : "border-slate-200/80 bg-white"
                    }`}
                  >
                    <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2">
                      <input
                        type="checkbox"
                        checked={draft.enabled}
                        onChange={(e) =>
                          setDrafts((prev) => ({
                            ...prev,
                            [item.addonSku]: {
                              ...draft,
                              enabled: e.target.checked,
                            },
                          }))
                        }
                        className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-indigo-700"
                      />
                      <span className="min-w-0">
                        <span className="flex flex-wrap items-center gap-1.5 text-[12px] font-semibold text-slate-900">
                          <span>{item.displayName}</span>
                          {item.pricingMode === "per_arm" ? (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[9.5px] font-medium text-slate-600">
                              per arm
                            </span>
                          ) : null}
                          {item.websiteUpgradePrice != null ? (
                            <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[9.5px] font-semibold text-amber-900">
                              Website: ${item.websiteUpgradePrice.toFixed(2)}
                            </span>
                          ) : null}
                        </span>
                        {item.description ? (
                          <span className="block truncate text-[10.5px] text-slate-500">
                            {item.description}
                          </span>
                        ) : null}
                      </span>
                    </label>

                    <div className="flex items-center gap-1">
                      <span className="text-[11px] font-medium text-slate-500">
                        Hub $
                      </span>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={draft.priceText}
                        aria-label={`Hub price for ${item.displayName}`}
                        data-testid={`hub-woo-addon-price-${globalSku}-${item.addonSku}`}
                        onChange={(e) =>
                          setDrafts((prev) => ({
                            ...prev,
                            [item.addonSku]: {
                              ...draft,
                              priceText: e.target.value,
                            },
                          }))
                        }
                        className="w-24 rounded-md border border-slate-300 bg-white px-2 py-1 text-right font-mono text-[11.5px] font-semibold text-slate-900"
                      />
                    </div>
                  </li>
                );
              })}
              {filteredItems.length === 0 ? (
                <li className="rounded-lg border border-dashed border-slate-200 bg-white px-3 py-4 text-center text-[11.5px] text-slate-500">
                  No matching add-ons found. Click &ldquo;+ New Upgrade Option&rdquo; above to add one.
                </li>
              ) : null}
            </ul>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-indigo-100 bg-slate-50/80 px-4 py-3">
          {familySiblingCount > 0 ? (
            <label className="flex cursor-pointer items-center gap-1.5 text-[11.5px] font-medium text-slate-700">
              <input
                type="checkbox"
                checked={applyToFamily}
                onChange={(e) => setApplyToFamily(e.target.checked)}
                data-testid={`hub-woo-inline-addons-family-${globalSku}`}
                className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-700"
              />
              Also apply these add-on selections to all sizes in this product
              family ({familySiblingCount} other size
              {familySiblingCount === 1 ? "" : "s"})
            </label>
          ) : (
            <span className="text-[11px] text-slate-500">
              Changes update Hub immediately — Hub vs Woo stays open underneath.
            </span>
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              Close
            </button>
            <button
              type="button"
              disabled={loading || saving}
              onClick={() => void handleSave()}
              data-testid={`hub-woo-save-inline-addons-${globalSku}`}
              className="rounded-xl bg-indigo-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-800 disabled:opacity-50"
            >
              {saving ? "Saving in Hub…" : "Save Add-Ons in Hub"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

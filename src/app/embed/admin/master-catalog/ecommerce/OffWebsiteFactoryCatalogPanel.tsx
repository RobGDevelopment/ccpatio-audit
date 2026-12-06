"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Pencil, Search } from "lucide-react";
import { useEmbedSession } from "@/components/embed/EmbedSessionProvider";
import {
  listOffWebsiteFactoryCatalogAction,
  stageFactoryItemToDraftAction,
  toggleFactoryItemOnWebsiteAction,
  type StagedDraftListingPayload,
} from "./actions";
import type { OffWebsiteFactoryCatalogRow } from "@/server/ecommerce/three-way-harvest-store";

function formatCalmPrice(priceUsd: number | null): string {
  if (priceUsd == null || !Number.isFinite(priceUsd)) return "Needs Admin Price";
  return `Hub Price: $${priceUsd.toLocaleString("en-US", {
    minimumFractionDigits: priceUsd % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })} (Admin Only)`;
}

export default function OffWebsiteFactoryCatalogPanel({
  searchQuery,
  onSearchQueryChange,
  onToast,
  onStagedAndOpenEdit,
  onTotalCountChange,
}: {
  searchQuery: string;
  onSearchQueryChange: (next: string) => void;
  onToast: (msg: string) => void;
  onStagedAndOpenEdit: (globalSku: string, stagedListing?: StagedDraftListingPayload) => void;
  onTotalCountChange?: (count: number) => void;
}) {
  const { embedToken } = useEmbedSession();
  const [loading, setLoading] = useState(true);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [rows, setRows] = useState<OffWebsiteFactoryCatalogRow[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [offset, setOffset] = useState(0);
  const [busySku, setBusySku] = useState<string | null>(null);
  const requestSeqRef = useRef(0);
  const onToastRef = useRef(onToast);
  const onTotalCountChangeRef = useRef(onTotalCountChange);
  onToastRef.current = onToast;
  onTotalCountChangeRef.current = onTotalCountChange;
  const limit = 50;

  const loadRows = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    try {
      const res = await listOffWebsiteFactoryCatalogAction({
        q: searchQuery,
        limit,
        offset,
        embedToken,
      }).catch(() => null);
      if (seq !== requestSeqRef.current) return;
      if (!res?.ok) {
        onToastRef.current(
          res && "error" in res
            ? res.error
            : "Could not load Off Website / Factory Catalog.",
        );
        return;
      }
      setRows(res.rows);
      setTotalCount(res.totalCount);
      setHasLoadedOnce(true);
      if (!searchQuery.trim()) {
        onTotalCountChangeRef.current?.(res.totalCount);
      }
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [embedToken, offset, searchQuery]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadRows();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadRows]);

  async function handleOpenEditDetails(row: OffWebsiteFactoryCatalogRow) {
    setBusySku(row.globalSku);
    const res = await stageFactoryItemToDraftAction({
      globalSku: row.globalSku,
      embedToken,
    }).catch(() => null);
    setBusySku(null);
    if (!res?.ok) {
      onToast(
        res && "error" in res ? res.error : "Could not open item for editing.",
      );
      return;
    }
    onToast(`Opened ${row.friendlyName} in Edit Details.`);
    onStagedAndOpenEdit(row.globalSku, res.listing);
  }

  async function handleToggleWebsite(
    row: OffWebsiteFactoryCatalogRow,
    showOnWebsite: boolean,
  ) {
    setBusySku(row.globalSku);
    const res = await toggleFactoryItemOnWebsiteAction({
      globalSku: row.globalSku,
      showOnWebsite,
      embedToken,
    }).catch(() => null);
    setBusySku(null);
    if (!res?.ok) {
      onToast(
        res && "error" in res ? res.error : "Could not update website visibility.",
      );
      return;
    }
    setRows((prev) =>
      prev.map((r) =>
        r.globalSku === row.globalSku
          ? { ...r, syncToWoo: showOnWebsite }
          : r,
      ),
    );
    onToast(
      showOnWebsite
        ? `${row.friendlyName} is now set to Show on Website.`
        : `${row.friendlyName} hidden from Website.`,
    );
  }

  return (
    <section
      data-testid="off-website-factory-catalog-panel"
      className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            Off Website / Factory Catalog ({totalCount.toLocaleString()})
          </h2>
          <p className="mt-0.5 text-xs text-slate-600">
            Finished goods in Katana not yet on the website. Open <strong>Edit Details</strong> to
            add photos and copy, then switch <strong>Show on Website</strong> on once ready.
          </p>
        </div>
        <div className="relative w-72">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            data-testid="off-website-search-input"
            value={searchQuery}
            onChange={(e) => {
              setOffset(0);
              onSearchQueryChange(e.target.value);
            }}
            placeholder="Search factory product or code…"
            className="h-8 w-full rounded-lg border border-slate-300 bg-white pl-8 pr-3 text-xs text-slate-800 placeholder:text-slate-400"
          />
        </div>
      </div>

      {loading && !hasLoadedOnce ? (
        <div
          data-testid="off-website-loading-banner"
          className="flex items-center gap-2 px-4 py-10 text-xs text-slate-600"
        >
          <Loader2 className="h-4 w-4 animate-spin" /> Loading Factory Catalog…
        </div>
      ) : rows.length === 0 && !loading ? (
        <div className="px-4 py-10 text-center text-xs text-slate-500">
          No matching factory products found.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full text-left text-xs">
            <thead className="bg-slate-50 text-[10.5px] font-semibold uppercase tracking-wide text-slate-600">
              <tr>
                <th className="px-4 py-2.5">Product</th>
                <th className="px-3 py-2.5">Readiness</th>
                <th className="px-3 py-2.5">Hub Price</th>
                <th className="px-3 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((row) => (
                <tr
                  key={row.globalSku}
                  data-testid={`factory-catalog-row-${row.globalSku}`}
                  className="hover:bg-slate-50/70"
                >
                  <td className="px-4 py-2.5">
                    <div className="flex items-center gap-2.5">
                      {row.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={row.imageUrl}
                          alt={row.friendlyName}
                          className="h-10 w-10 rounded-lg border border-slate-200 object-cover"
                        />
                      ) : (
                        <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50 text-[10px] text-slate-400">
                          No photo
                        </div>
                      )}
                      <div>
                        <p className="font-semibold text-slate-900">
                          {row.needsFriendlyName ? (
                            <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10.5px] font-semibold text-amber-900">
                              Needs Friendly Name
                            </span>
                          ) : (
                            row.friendlyName
                          )}
                        </p>
                        <p className="font-mono text-[10.5px] text-slate-500">
                          {row.globalSku} · {row.category}
                        </p>
                      </div>
                    </div>
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="flex flex-wrap gap-1.5">
                      {row.readinessPills.map((pill) => (
                        <span
                          key={pill}
                          className={`rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${
                            pill === "Ready for Website"
                              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                              : "border-amber-200 bg-amber-50 text-amber-950"
                          }`}
                        >
                          {pill}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-[11.5px] text-slate-700">
                    {formatCalmPrice(row.hubPriceUsd)}
                  </td>
                  <td className="px-3 py-2.5">
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        data-testid={`factory-edit-${row.globalSku}`}
                        disabled={busySku === row.globalSku}
                        onClick={() => void handleOpenEditDetails(row)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                      >
                        {busySku === row.globalSku ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Pencil className="h-3 w-3" />
                        )}
                        Edit Details
                      </button>
                      <button
                        type="button"
                        data-testid={`factory-show-website-${row.globalSku}`}
                        disabled={
                          busySku === row.globalSku ||
                          (!row.syncToWoo && !row.readyForWebsite)
                        }
                        onClick={() =>
                          void handleToggleWebsite(row, !row.syncToWoo)
                        }
                        className={`rounded-lg px-2.5 py-1.5 text-[11px] font-semibold disabled:cursor-not-allowed disabled:opacity-45 ${
                          row.syncToWoo
                            ? "border border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
                            : "bg-slate-900 text-white hover:bg-slate-800"
                        }`}
                      >
                        {row.syncToWoo ? "Shown on Website" : "Show on Website"}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {totalCount > limit ? (
        <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50 px-4 py-2.5 text-xs text-slate-600">
          <span>
            Showing {offset + 1}–{Math.min(offset + limit, totalCount)} of{" "}
            {totalCount.toLocaleString()}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={offset === 0}
              onClick={() => setOffset((v) => Math.max(0, v - limit))}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 disabled:opacity-40"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={offset + limit >= totalCount}
              onClick={() => setOffset((v) => v + limit)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

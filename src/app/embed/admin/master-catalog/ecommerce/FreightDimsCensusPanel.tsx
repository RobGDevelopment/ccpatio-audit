"use client";

import { X } from "lucide-react";

type Props = {
  open: boolean;
  onClose: () => void;
  storefrontMissingSkus: string[];
  rawSnapshotMissingCount: number;
  onOpenSku?: (sku: string) => void;
};

/**
 * Actionable breakdown of the FedEx/Freight health census — exact storefront
 * SKUs counted by the primary badge, plus raw Katana/snapshot secondary total.
 */
export default function FreightDimsCensusPanel({
  open,
  onClose,
  storefrontMissingSkus,
  rawSnapshotMissingCount,
  onOpenSku,
}: Props) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      data-testid="freight-dims-census-panel"
    >
      <div className="flex max-h-[80vh] w-full max-w-lg flex-col rounded-2xl border border-slate-200 bg-white shadow-xl">
        <header className="flex items-center justify-between border-b border-slate-200 px-5 py-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Freight Dims Census Breakdown
            </h2>
            <p className="mt-0.5 text-[11px] text-slate-600">
              Storefront missing: {storefrontMissingSkus.length} · Raw
              Katana/snapshot: {rawSnapshotMissingCount}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-slate-400 hover:text-slate-600"
            aria-label="Close census breakdown"
            data-testid="freight-dims-census-close"
          >
            <X className="h-5 w-5" />
          </button>
        </header>
        <div className="flex-1 overflow-y-auto px-5 py-3">
          {storefrontMissingSkus.length === 0 ? (
            <p
              className="py-8 text-center text-xs text-slate-500"
              data-testid="freight-dims-census-empty"
            >
              No active storefront SKUs are missing build/crate dims. Secondary
              raw/snapshot count ({rawSnapshotMissingCount}) covers unmapped
              catalog rows outside the storefront filter.
            </p>
          ) : (
            <ul className="divide-y divide-slate-100" data-testid="freight-dims-census-list">
              {storefrontMissingSkus.map((sku) => (
                <li key={sku} className="flex items-center justify-between gap-2 py-2">
                  <span className="font-mono text-xs text-slate-900">{sku}</span>
                  {onOpenSku ? (
                    <button
                      type="button"
                      data-testid={`freight-dims-census-open-${sku}`}
                      onClick={() => onOpenSku(sku)}
                      className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-[10px] font-semibold text-slate-800 hover:bg-slate-50"
                    >
                      Open
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

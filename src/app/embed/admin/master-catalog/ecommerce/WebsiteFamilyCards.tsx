"use client";

import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Lock } from "lucide-react";
import {
  assertHandednessSafety,
  buildWebsiteFamilyCards,
  type WebsiteFamilyCard,
  type WebsiteFamilySourceRow,
} from "@/server/ecommerce/website-families";

type Props = {
  rows: WebsiteFamilySourceRow[];
  loading?: boolean;
  onOpenChild?: (globalSku: string, listingId?: string | null) => void;
  onSyncFamily?: (family: WebsiteFamilyCard) => void;
  testIdPrefix?: string;
};

export default function WebsiteFamilyCards({
  rows,
  loading = false,
  onOpenChild,
  onSyncFamily,
  testIdPrefix = "website-family",
}: Props) {
  const cards = useMemo(() => buildWebsiteFamilyCards(rows), [rows]);
  const [openKeys, setOpenKeys] = useState<Record<string, boolean>>({});
  const [previewSize, setPreviewSize] = useState<Record<string, string>>({});
  const [previewConfig, setPreviewConfig] = useState<Record<string, string>>({});

  if (loading && rows.length === 0) {
    return (
      <div
        className="rounded-2xl border border-slate-200 bg-white px-6 py-12 text-center text-sm text-slate-700"
        data-testid={`${testIdPrefix}-loading`}
      >
        Loading certified catalog…
      </div>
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
      {cards.map((card) => {
        const open = openKeys[card.familyKey] ?? false;
        const sizeVal = previewSize[card.familyKey] ?? card.sizeOptions[0] ?? "";
        const configVal =
          previewConfig[card.familyKey] ?? card.configurationOptions[0] ?? "";
        const handedOk = assertHandednessSafety(card);
        return (
          <section
            key={card.familyKey}
            className="overflow-hidden rounded-2xl border border-slate-200 bg-white"
            data-testid={`${testIdPrefix}-card-${card.familyKey.replace(/\s+/g, "-")}`}
            data-handedness-safe={handedOk ? "true" : "false"}
          >
            <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 bg-slate-50 px-4 py-3">
              <div className="min-w-0 flex-1">
                <button
                  type="button"
                  className="flex items-center gap-2 text-left"
                  data-testid={`${testIdPrefix}-toggle-${card.familyKey.replace(/\s+/g, "-")}`}
                  onClick={() =>
                    setOpenKeys((prev) => ({
                      ...prev,
                      [card.familyKey]: !open,
                    }))
                  }
                >
                  {open ? (
                    <ChevronDown className="h-4 w-4 text-slate-900" />
                  ) : (
                    <ChevronRight className="h-4 w-4 text-slate-700" />
                  )}
                  <span className="text-sm font-semibold text-slate-900">{card.familyTitle}</span>
                </button>
                <p className="mt-1 pl-6 text-[11px] text-slate-700">
                  {card.variationSummary} · {card.childCount} SKU
                  {card.childCount === 1 ? "" : "s"} · {card.readinessLabel}
                </p>
                <div className="mt-2 flex flex-wrap gap-2 pl-6">
                  {card.sizeOptions.length > 0 ? (
                    <label className="text-[10px] font-semibold uppercase tracking-wide text-slate-700">
                      Size
                      <select
                        data-testid={`${testIdPrefix}-size-${card.familyKey.replace(/\s+/g, "-")}`}
                        value={sizeVal}
                        onChange={(e) =>
                          setPreviewSize((p) => ({
                            ...p,
                            [card.familyKey]: e.target.value,
                          }))
                        }
                        className="ml-1 h-8 rounded border border-slate-300 bg-white px-2 text-xs text-slate-900"
                      >
                        {card.sizeOptions.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                  {card.configurationOptions.length > 0 ? (
                    <label className="text-[10px] font-semibold uppercase tracking-wide text-slate-700">
                      Configuration
                      <select
                        data-testid={`${testIdPrefix}-config-${card.familyKey.replace(/\s+/g, "-")}`}
                        value={configVal}
                        onChange={(e) =>
                          setPreviewConfig((p) => ({
                            ...p,
                            [card.familyKey]: e.target.value,
                          }))
                        }
                        className="ml-1 h-8 rounded border border-slate-300 bg-white px-2 text-xs text-slate-900"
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
              </div>
              {onSyncFamily ? (
                <button
                  type="button"
                  data-testid={`${testIdPrefix}-sync-${card.familyKey.replace(/\s+/g, "-")}`}
                  onClick={() => onSyncFamily(card)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-800 hover:bg-slate-50"
                >
                  Sync Family to WooCommerce
                </button>
              ) : null}
            </header>
            {open ? (
              <div className="overflow-x-auto">
                <table className="min-w-full text-left text-xs">
                  <thead className="bg-slate-100 text-[10px] font-semibold uppercase tracking-wide text-slate-700">
                    <tr>
                      <th className="px-3 py-2">FIN-* SKU</th>
                      <th className="px-3 py-2">Config</th>
                      <th className="px-3 py-2">MSRP</th>
                      <th className="px-3 py-2">Katana Variant</th>
                      <th className="px-3 py-2">Build Dims</th>
                      <th className="px-3 py-2">Crate Dims</th>
                      <th className="px-3 py-2">Media</th>
                      <th className="px-3 py-2">Mia</th>
                    </tr>
                  </thead>
                  <tbody>
                    {card.children.map((child) => (
                      <tr
                        key={child.globalSku}
                        className="cursor-pointer border-t border-slate-200 text-slate-900 hover:bg-slate-50"
                        data-testid={`${testIdPrefix}-child-${child.globalSku}`}
                        onClick={() => onOpenChild?.(child.globalSku, child.listingId)}
                      >
                        <td className="px-3 py-2">
                          <span className="inline-flex items-center gap-1 font-mono text-slate-900">
                            <Lock className="h-3 w-3 text-slate-700" />
                            {child.globalSku}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-slate-700">
                          {child.configPill || child.sizeLabel || child.facingLabel || "—"}
                        </td>
                        <td className="px-3 py-2 tabular-nums">
                          {child.aluminumMsrpLabel ||
                            (child.aluminumMsrp != null
                              ? `$${child.aluminumMsrp.toLocaleString()}`
                              : "—")}
                        </td>
                        <td className="px-3 py-2 font-mono text-[10px] text-slate-700">
                          {child.katanaVariantId || "—"}
                        </td>
                        <td className="px-3 py-2 text-slate-700">
                          {child.buildDimsLabel || "—"}
                        </td>
                        <td className="px-3 py-2 text-slate-700">
                          {child.crateDimsLabel || "—"}
                        </td>
                        <td className="px-3 py-2">
                          {child.hasMedia ? (
                            <span className="rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-800">
                              Media
                            </span>
                          ) : (
                            <span className="text-slate-700">—</span>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                              child.miaApproved
                                ? "bg-emerald-50 text-emerald-900 border border-emerald-300"
                                : "bg-amber-50 text-amber-950 border border-amber-300"
                            }`}
                          >
                            {child.miaApproved ? "Mia Approved" : "Pending"}
                          </span>
                        </td>
                      </tr>
                    ))}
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

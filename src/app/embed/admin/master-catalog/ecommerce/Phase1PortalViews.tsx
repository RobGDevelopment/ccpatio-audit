"use client";

import { useMemo, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import {
  PHASE1_LAUNCH_BANNER,
  PHASE1_VIEW_LABELS,
  shippingClassFromLb,
  type Phase1PortalView,
} from "@/server/ecommerce/phase1-portal";
import {
  classifyFramePolicy,
  framePolicyBadge,
} from "@/server/ecommerce/alu10-pricing";
import {
  needsMiaSpotCheck,
  readPriceReviewFlag,
  suggestedNearest5,
  PRICE_REVIEW_MISSING,
  PRICE_REVIEW_ODD,
  viewer3dHref,
} from "@/server/ecommerce/two-tab-portal";
import { useEmbedSession } from "@/components/embed/EmbedSessionProvider";
import type { EcommerceListing } from "../actions";
import type { WooSyncStatus } from "@/server/woocommerce/woo-catalog-sync";
import { uploadEmbedAsset } from "./SwatchesFinishesDrawer";

/** Compact 3D status: Preview 3D / AR when a .glb is stored, else Attach / Stage Media. */
export function Model3dCell({
  glbUrl,
  sku,
  onOpen,
  onAttached,
  onToast,
}: {
  glbUrl?: string | null;
  sku: string;
  onOpen?: () => void;
  /** Fired after a successful one-click .glb attach (SKU pre-filled from the row). */
  onAttached?: (sku: string) => void;
  onToast?: (msg: string) => void;
}) {
  const { embedToken } = useEmbedSession();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);

  async function attachGlb(file: File) {
    const lower = file.name.toLowerCase();
    if (!/\.glb$/.test(lower) && !lower.endsWith(".gltf")) {
      onToast?.("Choose a .glb file.");
      return;
    }
    if (lower.endsWith(".gltf")) {
      onToast?.("Upload a binary .glb (not .gltf).");
      return;
    }
    setUploading(true);
    const res = await uploadEmbedAsset({
      embedToken,
      kind: "product_3d",
      slot: "glb",
      sku,
      file,
    });
    setUploading(false);
    if (!res.ok) {
      onToast?.(res.error);
      return;
    }
    onToast?.(`${sku}: .glb attached`);
    onAttached?.(sku);
  }

  const attachControl = (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          inputRef.current?.click();
        }}
        disabled={uploading}
        title={`Attach / Upload .GLB for ${sku}`}
        data-testid={`model-3d-attach-glb-${sku}`}
        className="inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-full border border-sky-500 bg-white px-2.5 py-1 text-[10px] font-bold text-sky-900 hover:bg-sky-50 disabled:opacity-50"
      >
        {uploading ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
        Attach / Upload .GLB
      </button>
      <input
        ref={inputRef}
        type="file"
        accept=".glb,model/gltf-binary"
        className="hidden"
        data-testid={`model-3d-attach-input-${sku}`}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void attachGlb(f);
        }}
      />
    </>
  );

  if (glbUrl) {
    return (
      <div className="flex flex-col items-start gap-1" data-testid={`model-3d-cell-${sku}`}>
        <a
          href={viewer3dHref(sku)}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          data-testid={`preview-3d-ar-${sku}`}
          className="whitespace-nowrap rounded-full border border-sky-400 bg-sky-50 px-2.5 py-1 text-[10px] font-bold text-sky-900 hover:bg-sky-100"
          title="Open photoreal 3D / AR viewer"
        >
          Preview 3D / AR
        </a>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onOpen?.();
          }}
          disabled={!onOpen}
          title="3D model uploaded — click to manage files"
          data-testid={`model-3d-ready-${sku}`}
          className="cursor-pointer whitespace-nowrap rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-[10px] font-bold text-emerald-800 hover:bg-emerald-100"
        >
          3D .GLB Ready
        </button>
        {attachControl}
      </div>
    );
  }
  return (
    <div className="flex flex-col items-start gap-1" data-testid={`model-3d-cell-${sku}`}>
      {attachControl}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onOpen?.();
        }}
        disabled={!onOpen}
        title="Open 3D & Gallery Studio for this product"
        data-testid={`model-3d-add-${sku}`}
        className="cursor-pointer whitespace-nowrap rounded-full border border-dashed border-slate-400 bg-white px-2.5 py-1 text-[10px] font-semibold text-slate-700 hover:border-slate-900 hover:bg-slate-50 hover:text-slate-900"
      >
        + Stage Media / 3D
      </button>
    </div>
  );
}

export type Phase1Listing = EcommerceListing & {
  miaApproved?: boolean;
  miaApprovedAt?: string | null;
  wooSyncStatus?: WooSyncStatus;
  attributes?: Record<string, unknown> | null;
};

const VIEW_KEYS: Phase1PortalView[] = [
  "phase1_parents",
  "phase1_flat",
  "finishes_addons",
  "all_hub",
];

function wooDotClass(status: WooSyncStatus | undefined): string {
  switch (status) {
    case "synced":
      return "bg-emerald-500";
    case "dirty":
      return "bg-amber-400";
    case "error":
      return "bg-rose-500";
    default:
      return "bg-slate-300";
  }
}

function wooTitle(status: WooSyncStatus | undefined): string {
  switch (status) {
    case "synced":
      return "Synced to Woo";
    case "dirty":
      return "Modified in Hub — Needs Push";
    case "error":
      return "Last Sync Error";
    default:
      return "Not Pushed Yet";
  }
}

export function Phase1ViewSwitcher({
  view,
  onChange,
  approvedCount,
  totalSow,
}: {
  view: Phase1PortalView;
  onChange: (view: Phase1PortalView) => void;
  approvedCount: number;
  totalSow: number;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
        {PHASE1_LAUNCH_BANNER}
      </span>
      <span className="ml-auto rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800">
        Approved: {approvedCount} / {totalSow || 102}
      </span>
      <div className="flex w-full flex-wrap gap-2">
        {VIEW_KEYS.map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => onChange(key)}
            className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition-all ${
              view === key
                ? "border-sky-600 bg-sky-600 text-white"
                : "border-slate-200 bg-white text-slate-600 hover:border-sky-300"
            }`}
          >
            {PHASE1_VIEW_LABELS[key]}
          </button>
        ))}
      </div>
    </div>
  );
}

export function Phase1FlatGrid({
  listings,
  onToggleMia,
  onPush,
  onSaveAluPrice,
  onRoundNearest5,
  onOpen3d,
  spotCheckOnly = false,
}: {
  listings: Phase1Listing[];
  onToggleMia: (sku: string, approved: boolean) => void;
  onPush: (sku: string) => void;
  onSaveAluPrice?: (listingId: string, price: string) => void;
  onRoundNearest5?: (listingId: string) => void;
  onOpen3d?: (sku: string, productName: string) => void;
  spotCheckOnly?: boolean;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [draftPrices, setDraftPrices] = useState<Record<string, string>>({});
  const sorted = useMemo(() => {
    const filtered = spotCheckOnly
      ? listings.filter((l) =>
          needsMiaSpotCheck({
            globalSku: l.globalSku,
            attributes: l.attributes,
            wooSku: l.wooSku,
          }),
        )
      : listings;
    return [...filtered].sort(
      (a, b) => a.sheetOrder - b.sheetOrder || a.globalSku.localeCompare(b.globalSku),
    );
  }, [listings, spotCheckOnly]);

  if (sorted.length === 0) {
    return (
      <div
        data-testid="phase1-flat-empty"
        className="rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-10 text-center"
      >
        <p className="text-sm font-semibold text-slate-900">
          {spotCheckOnly ? "No Mia spot-check rows in this view" : "No catalog rows to show"}
        </p>
        <p className="mt-2 text-xs text-slate-600">
          {spotCheckOnly
            ? "Clear the Mia spot-check filter or open Edit Details on a parent SKU to review family, size, arm, and L/R pricing."
            : "Switch Phase 1 views, clear filters, or open Edit Details to confirm variation and aluminum website pricing."}
        </p>
      </div>
    );
  }

  return (
    <div className="overflow-auto rounded-2xl border border-slate-200 bg-white">
      <table className="min-w-full text-left text-xs">
        <thead className="sticky top-0 bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500">
          <tr>
            <th className="px-2 py-2">#</th>
            <th className="px-2 py-2">Collection</th>
            <th className="px-2 py-2">Product & Size</th>
            <th className="px-2 py-2">Woo SKU</th>
            <th className="px-2 py-2">Frame / Pricing Rule</th>
            <th className="px-2 py-2">Website Price (Aluminum)</th>
            <th className="px-2 py-2">Sale</th>
            <th className="px-2 py-2">Dims</th>
            <th className="px-2 py-2">Weight</th>
            <th className="px-2 py-2">Mia</th>
            <th className="px-2 py-2">Woo</th>
            <th className="px-2 py-2">3D</th>
            <th className="px-2 py-2" />
          </tr>
        </thead>
        <tbody>
          {sorted.map((row, idx) => {
            const weight = row.hubWeight ? Number(row.hubWeight) : 0;
            const ship = shippingClassFromLb(Number.isFinite(weight) ? weight : 0);
            const dims = [row.hubLength, row.hubDepth, row.hubHeight]
              .filter(Boolean)
              .join(" × ");
            const policy = classifyFramePolicy({
              globalSku: row.globalSku,
              isThirdParty: Boolean(row.thirdParty),
              attributes: row.attributes,
            });
            const aluVal = row.aluminumMsrpValue ?? row.msrpValue;
            const flag = readPriceReviewFlag(row.attributes);
            const needsCheck = needsMiaSpotCheck({
              globalSku: row.globalSku,
              attributes: row.attributes,
              wooSku: row.wooSku,
            });
            const draft =
              draftPrices[row.id] ??
              (aluVal != null ? aluVal.toFixed(2) : "");
            const steelTip =
              row.msrpValue != null
                ? `Steel MSRP (reference only): $${row.msrpValue.toFixed(2)} — disregard for website`
                : "Steel MSRP unavailable";
            return (
              <tr
                key={row.id}
                className={`border-t border-slate-100 hover:bg-slate-50/80 ${
                  needsCheck ? "bg-amber-50/70" : ""
                }`}
                data-testid={`live-row-${row.globalSku}`}
                data-price-review={flag ?? undefined}
              >
                <td className="px-2 py-2 tabular-nums text-slate-400">{idx + 1}</td>
                <td className="px-2 py-2 text-slate-600">{row.collectionLabel}</td>
                <td className="px-2 py-2 font-medium text-slate-800">
                  <button
                    type="button"
                    className="text-left hover:underline"
                    onClick={() => setExpanded(expanded === row.id ? null : row.id)}
                    title={steelTip}
                  >
                    {row.productName}
                  </button>
                  {flag === PRICE_REVIEW_MISSING ? (
                    <span className="ml-2 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold text-rose-800">
                      Missing from Mia PDF
                    </span>
                  ) : null}
                  {flag === PRICE_REVIEW_ODD ? (
                    <span
                      className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900"
                      title="Mia PDF raw price vs rounded $0/$5 website figure"
                    >
                      {(() => {
                        const raw =
                          typeof row.attributes?.mia_pdf_raw_price === "number"
                            ? row.attributes.mia_pdf_raw_price
                            : typeof row.attributes?.mia_pdf_price === "number"
                              ? row.attributes.mia_pdf_price
                              : null;
                        // Prefer Mia's manual $0/$5 target when stamped; else nearest-$5 of raw.
                        const stamped =
                          typeof row.attributes?.mia_pdf_suggested_price === "number"
                            ? row.attributes.mia_pdf_suggested_price
                            : null;
                        const rounded =
                          stamped ??
                          (raw != null ? suggestedNearest5(Number(raw)) : null) ??
                          (aluVal != null ? suggestedNearest5(aluVal) : null);
                        if (raw != null && rounded != null) {
                          return `Odd $ in PDF — raw $${Number(raw).toLocaleString("en-US")} → round $${Number(rounded).toLocaleString("en-US")}`;
                        }
                        return "Odd $ in PDF — Needs Mia Spot-Check";
                      })()}
                    </span>
                  ) : null}
                  {expanded === row.id ? (
                    <p
                      className="mt-1 text-[10px] text-slate-500"
                      title={steelTip}
                      data-testid={`phase1-variation-clarity-${row.globalSku}`}
                    >
                      {row.thirdParty ? "Resale" : "Make"} · ship {ship}
                      {row.collectionLabel ? ` · Family ${row.collectionLabel}` : ""}
                      {row.hubArmHeight ? ` · Arm ${row.hubArmHeight}` : ""}
                      {row.hubSitHeight ? ` · Seat ${row.hubSitHeight}` : ""}
                      {aluVal != null
                        ? ` · Aluminum website $${aluVal.toFixed(2)}`
                        : " · Aluminum website price missing"}
                      {row.msrpValue != null
                        ? ` · Steel ref $${row.msrpValue.toFixed(2)}`
                        : ""}
                    </p>
                  ) : null}
                </td>
                <td className="px-2 py-2 font-mono text-[11px]">{row.globalSku}</td>
                <td className="px-2 py-2">
                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-700">
                    {framePolicyBadge(policy)}
                  </span>
                </td>
                <td className="px-2 py-2">
                  <div className="flex items-center gap-1">
                    {onSaveAluPrice ? (
                      <input
                        className={`w-28 rounded border px-1.5 py-1 font-mono text-[12px] font-semibold text-slate-900 ${
                          needsCheck ? "border-amber-400 bg-amber-50" : "border-slate-300"
                        }`}
                        value={draft}
                        onChange={(e) =>
                          setDraftPrices((prev) => ({ ...prev, [row.id]: e.target.value }))
                        }
                        onBlur={() => {
                          if (draft && draft !== (aluVal != null ? aluVal.toFixed(2) : "")) {
                            onSaveAluPrice(row.id, draft);
                          }
                        }}
                        aria-label={`Website Price (Aluminum) for ${row.globalSku}`}
                        title={steelTip}
                        data-testid={`website-price-${row.globalSku}`}
                      />
                    ) : (
                      <span
                        className="font-semibold tabular-nums text-slate-900"
                        title={steelTip}
                      >
                        {row.aluminumMsrp ?? row.msrp}
                      </span>
                    )}
                    {flag === PRICE_REVIEW_ODD && onRoundNearest5 && aluVal != null ? (
                      <button
                        type="button"
                        data-testid={`round-nearest5-${row.globalSku}`}
                        onClick={() => onRoundNearest5(row.id)}
                        className="rounded border border-amber-400 bg-white px-1.5 py-1 text-[10px] font-semibold text-amber-900 hover:bg-amber-100"
                        title={`Round to $${suggestedNearest5(aluVal).toFixed(0)}`}
                      >
                        Round to Nearest $5
                      </button>
                    ) : null}
                  </div>
                </td>
                <td className="px-2 py-2">{row.salePrice ?? "—"}</td>
                <td className="px-2 py-2">{dims || "—"}</td>
                <td className="px-2 py-2">{row.hubWeight ? `${row.hubWeight} lb` : "—"}</td>
                <td className="px-2 py-2">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(row.miaApproved)}
                    onClick={() => onToggleMia(row.globalSku, !row.miaApproved)}
                    className={`h-5 w-9 rounded-full p-0.5 ${
                      row.miaApproved ? "bg-emerald-600" : "bg-slate-200"
                    }`}
                    title="Mia Approved"
                  >
                    <span
                      className={`block h-4 w-4 rounded-full bg-white transition ${
                        row.miaApproved ? "translate-x-4" : ""
                      }`}
                    />
                  </button>
                </td>
                <td className="px-2 py-2">
                  <span
                    title={wooTitle(row.wooSyncStatus)}
                    className={`inline-block h-3 w-3 rounded-full ${wooDotClass(row.wooSyncStatus)}`}
                  />
                </td>
                <td className="px-2 py-2">
                  <Model3dCell
                    glbUrl={row.model3dGlbUrl}
                    sku={row.wooSku}
                    onOpen={onOpen3d ? () => onOpen3d(row.wooSku, row.productName) : undefined}
                  />
                </td>
                <td className="px-2 py-2">
                  <button
                    type="button"
                    onClick={() => onPush(row.globalSku)}
                    className="rounded-lg bg-slate-900 px-2 py-1 text-[10px] font-semibold text-white"
                  >
                    Push to Woo
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export { wooDotClass, wooTitle };

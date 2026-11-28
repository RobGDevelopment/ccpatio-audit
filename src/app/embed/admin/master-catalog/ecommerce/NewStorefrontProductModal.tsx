"use client";

import { useMemo, useState, useTransition } from "react";
import { Loader2, Plus, X } from "lucide-react";
import { useEmbedSession } from "@/components/embed/EmbedSessionProvider";
import type { ProductArchetype } from "@/server/ecommerce/build-dims";
import {
  ARCHETYPE_TYPE_CODES,
  STOREFRONT_COLLECTIONS,
  previewMintSkuPure,
  type MintVariationInput,
} from "@/server/ecommerce/storefront-product-mint-pure";
import {
  SURFACE_PROFILE_OPTIONS,
  type SurfaceProfile,
} from "@/server/ecommerce/portal-readiness";
import { mintStorefrontProductAction } from "../actions";

type Props = {
  open: boolean;
  onClose: () => void;
  onToast: (msg: string) => void;
  onCreated: () => void;
};

type DraftVariation = MintVariationInput & { id: string };

const ARCHETYPES = Object.keys(ARCHETYPE_TYPE_CODES) as ProductArchetype[];

export default function NewStorefrontProductModal({
  open,
  onClose,
  onToast,
  onCreated,
}: Props) {
  const { embedToken } = useEmbedSession();
  const [collectionCode, setCollectionCode] = useState("BRV");
  const [customCollection, setCustomCollection] = useState("");
  const [archetype, setArchetype] = useState<ProductArchetype>("seating");
  const [familyTitle, setFamilyTitle] = useState("");
  const [surfaceProfile, setSurfaceProfile] =
    useState<SurfaceProfile>("Cushion + Frame");
  const [description, setDescription] = useState("");
  const [variations, setVariations] = useState<DraftVariation[]>([
    {
      id: "v1",
      kind: "size",
      lengthIn: 22,
      depthIn: 42,
      heightIn: 16,
      netWeightLbs: 35,
      aluminumMsrp: 1295,
      furnitureTypeCode: "OTT",
      furnitureTypeLabel: "Ottoman",
    },
  ]);
  const [busy, start] = useTransition();

  const collectionLabel =
    STOREFRONT_COLLECTIONS.find((c) => c.code === collectionCode)?.label ||
    customCollection ||
    collectionCode;

  const liveSkus = useMemo(() => {
    return variations.map((v) =>
      previewMintSkuPure({
        collectionCode: collectionCode === "CUS" ? customCollection || "CUS" : collectionCode,
        furnitureTypeCode: v.furnitureTypeCode || ARCHETYPE_TYPE_CODES[archetype].code,
        lengthIn: v.lengthIn,
        depthIn: v.depthIn,
        facing: v.facing,
        collectionLabel,
        furnitureTypeLabel: v.furnitureTypeLabel || ARCHETYPE_TYPE_CODES[archetype].label,
      }),
    );
  }, [variations, collectionCode, customCollection, archetype, collectionLabel]);

  if (!open) return null;

  function addVariation(kind: DraftVariation["kind"]) {
    setVariations((prev) => [
      ...prev,
      {
        id: `v${Date.now()}`,
        kind,
        lengthIn: 72,
        depthIn: 36,
        heightIn: 30,
        netWeightLbs: 80,
        aluminumMsrp: 2495,
        facing: kind === "handed" ? "LS" : "standard",
        furnitureTypeCode: ARCHETYPE_TYPE_CODES[archetype].code,
        furnitureTypeLabel: ARCHETYPE_TYPE_CODES[archetype].label,
      },
    ]);
  }

  function save() {
    start(async () => {
      const res = await mintStorefrontProductAction({
        collectionCode:
          collectionCode === "CUS" ? customCollection || "CUS" : collectionCode,
        collectionLabel,
        archetype,
        familyTitle,
        surfaceProfile,
        description,
        variations: variations.map(({ id: _id, ...rest }) => rest),
        embedToken,
      });
      if (!res.ok) {
        onToast(res.error);
        return;
      }
      onToast(
        `Minted ${res.minted.length} FIN-* SKU${res.minted.length === 1 ? "" : "s"}: ${res.minted
          .map((m) => m.globalSku)
          .join(", ")}`,
      );
      onCreated();
      onClose();
    });
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      data-testid="new-storefront-product-modal"
      role="dialog"
      aria-modal="true"
    >
      <div className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <header className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-700">
              New Storefront Product · FIN-* Mint
            </h2>
            <p className="mt-1 text-xs text-slate-700">
              Deterministic SKU minting into finished_goods_catalog, ecommerce_listings, and
              catalog_ship_profiles.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-slate-300 p-1.5 text-slate-700 hover:bg-slate-100 hover:text-slate-900"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="space-y-4 px-5 py-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-[10px] font-semibold uppercase tracking-wide text-slate-700">
              Collection
              <select
                data-testid="mint-collection"
                value={collectionCode}
                onChange={(e) => setCollectionCode(e.target.value)}
                className="mt-0.5 h-9 w-full rounded border border-slate-300 bg-white px-2 text-xs text-slate-900"
              >
                {STOREFRONT_COLLECTIONS.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.label}
                  </option>
                ))}
                <option value="CUS">Custom code…</option>
              </select>
            </label>
            {collectionCode === "CUS" ? (
              <label className="text-[10px] font-semibold uppercase tracking-wide text-slate-700">
                Custom collection code
                <input
                  data-testid="mint-custom-collection"
                  value={customCollection}
                  onChange={(e) => setCustomCollection(e.target.value.toUpperCase())}
                  className="mt-0.5 h-9 w-full rounded border border-slate-300 bg-white px-2 font-mono text-xs text-slate-900"
                />
              </label>
            ) : null}
            <label className="text-[10px] font-semibold uppercase tracking-wide text-slate-700">
              Archetype
              <select
                data-testid="mint-archetype"
                value={archetype}
                onChange={(e) => setArchetype(e.target.value as ProductArchetype)}
                className="mt-0.5 h-9 w-full rounded border border-slate-300 bg-white px-2 text-xs text-slate-900"
              >
                {ARCHETYPES.map((a) => (
                  <option key={a} value={a}>
                    {ARCHETYPE_TYPE_CODES[a].label} ({a})
                  </option>
                ))}
              </select>
            </label>
            <label className="text-[10px] font-semibold uppercase tracking-wide text-slate-700 sm:col-span-2">
              Clean Storefront Family Title
              <input
                data-testid="mint-family-title"
                value={familyTitle}
                onChange={(e) => setFamilyTitle(e.target.value)}
                placeholder="e.g. Bravada Ottoman"
                className="mt-0.5 h-9 w-full max-w-md rounded border border-slate-300 bg-white px-2 text-xs text-slate-900"
              />
            </label>
            <label className="text-[10px] font-semibold uppercase tracking-wide text-slate-700 sm:col-span-2">
              Surface Profile
              <select
                data-testid="mint-surface-profile"
                value={surfaceProfile}
                onChange={(e) => setSurfaceProfile(e.target.value as SurfaceProfile)}
                className="mt-0.5 h-9 w-full max-w-md rounded border border-slate-300 bg-white px-2 text-xs text-slate-900"
              >
                {SURFACE_PROFILE_OPTIONS.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-[10px] font-semibold uppercase tracking-wide text-slate-700 sm:col-span-2">
              Customer Description
              <textarea
                data-testid="mint-description"
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="mt-0.5 max-h-24 w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900"
              />
            </label>
          </div>

          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
                Size / Orientation Variations
              </h3>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  data-testid="mint-add-simple"
                  onClick={() => addVariation("simple")}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2 py-1 text-[10px] font-semibold text-slate-800"
                >
                  <Plus className="h-3 w-3" /> Simple
                </button>
                <button
                  type="button"
                  data-testid="mint-add-size"
                  onClick={() => addVariation("size")}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2 py-1 text-[10px] font-semibold text-slate-800"
                >
                  <Plus className="h-3 w-3" /> Size
                </button>
                <button
                  type="button"
                  data-testid="mint-add-handed"
                  onClick={() => addVariation("handed")}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-900 px-2 py-1 text-[10px] font-semibold text-slate-900"
                >
                  <Plus className="h-3 w-3" /> Left / Right
                </button>
              </div>
            </div>
            <div className="mt-2 space-y-2">
              {variations.map((v, idx) => (
                <div
                  key={v.id}
                  className="rounded-xl border border-slate-200 bg-slate-50 p-3"
                  data-testid={`mint-variation-${idx}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-mono text-[11px] text-slate-700">{liveSkus[idx]}</p>
                    {v.kind === "handed" ? (
                      <select
                        value={v.facing ?? "LS"}
                        onChange={(e) =>
                          setVariations((prev) =>
                            prev.map((row) =>
                              row.id === v.id
                                ? {
                                    ...row,
                                    facing: e.target.value as "LS" | "RS",
                                  }
                                : row,
                            ),
                          )
                        }
                        className="h-8 rounded border border-slate-300 bg-white px-2 text-[11px] text-slate-900"
                      >
                        <option value="LS">Left-Side (-LS)</option>
                        <option value="RS">Right-Side (-RS)</option>
                      </select>
                    ) : null}
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {(
                      [
                        ["lengthIn", "W"],
                        ["depthIn", "D"],
                        ["heightIn", "H"],
                        ["netWeightLbs", "lbs"],
                        ["aluminumMsrp", "MSRP"],
                      ] as const
                    ).map(([key, label]) => (
                      <label
                        key={key}
                        className="text-[9px] font-semibold uppercase tracking-wide text-slate-700"
                      >
                        {label}
                        <input
                          inputMode="decimal"
                          value={v[key] ?? ""}
                          onChange={(e) => {
                            const n = Number(e.target.value);
                            setVariations((prev) =>
                              prev.map((row) =>
                                row.id === v.id
                                  ? {
                                      ...row,
                                      [key]: Number.isFinite(n) ? n : null,
                                    }
                                  : row,
                              ),
                            );
                          }}
                          className="mt-0.5 block h-8 w-16 rounded border border-slate-300 bg-white px-1 text-center font-mono text-[11px] text-slate-900 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                        />
                      </label>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        <footer className="flex items-center justify-end gap-2 border-t border-slate-200 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="mint-save"
            disabled={busy || !familyTitle.trim()}
            onClick={save}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            Mint FIN-* &amp; Save
          </button>
        </footer>
      </div>
    </div>
  );
}

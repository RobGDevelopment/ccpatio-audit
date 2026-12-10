"use client";

import { useMemo, useState, useTransition } from "react";
import { Loader2, Plus, Trash2, X } from "lucide-react";
import { useEmbedSession } from "@/components/embed/EmbedSessionProvider";
import type { ProductArchetype } from "@/server/ecommerce/build-dims";
import {
  ARCHETYPE_TYPE_CODES,
  STOREFRONT_COLLECTIONS,
  VARIATION_KIND_LABELS,
  appendVariation,
  createDraftVariation,
  isSingleOnlyDraft,
  normalizeMintVariationKind,
  previewMintSkuPure,
  removeVariation,
  resetVariationsToSingle,
  toMintVariations,
  type DraftVariation,
  type MintArmStyle,
  type MintVariationKind,
} from "@/server/ecommerce/storefront-product-mint-pure";
import {
  SURFACE_PROFILE_OPTIONS,
  type SurfaceProfile,
} from "@/server/ecommerce/portal-readiness";
import {
  CUSTOM_PIECE_CODE_OPTION,
  FILENAME_HELPER_PRODUCT_TYPES,
  defaultSurfaceForPiece,
  resolvePieceArchetype,
  validateCustomPieceCode,
} from "@/server/ecommerce/sketchup-filename-minter";
import { mintStorefrontProductAction } from "../actions";

type Props = {
  open: boolean;
  onClose: () => void;
  onToast: (msg: string) => void;
  onCreated: () => void;
};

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
  const [pieceSelect, setPieceSelect] = useState("OTT");
  const [customPieceCode, setCustomPieceCode] = useState("");
  const [familyTitle, setFamilyTitle] = useState("");
  const [surfaceProfile, setSurfaceProfile] =
    useState<SurfaceProfile>("Cushion + Frame");
  const [description, setDescription] = useState("");
  const [variations, setVariations] = useState<DraftVariation[]>(() => [
    createDraftVariation("single", "seating", {
      lengthIn: 22,
      depthIn: 42,
      heightIn: 16,
      netWeightLbs: 35,
      aluminumMsrp: 1295,
      furnitureTypeCode: "OTT",
      furnitureTypeLabel: "Ottoman",
    }),
  ]);
  const [busy, start] = useTransition();

  const resolvedPieceCode =
    pieceSelect === CUSTOM_PIECE_CODE_OPTION
      ? validateCustomPieceCode(customPieceCode).ok
        ? customPieceCode.trim().toUpperCase()
        : ""
      : pieceSelect;

  const resolvedPieceLabel =
    FILENAME_HELPER_PRODUCT_TYPES.find((t) => t.code === resolvedPieceCode)
      ?.label ?? (resolvedPieceCode || "Custom");

  function applyPieceType(code: string, label: string) {
    const arch = resolvePieceArchetype(code);
    setArchetype(arch);
    setSurfaceProfile(defaultSurfaceForPiece(code));
    setVariations((prev) =>
      prev.map((v, i) =>
        i === 0
          ? { ...v, furnitureTypeCode: code, furnitureTypeLabel: label }
          : v,
      ),
    );
  }

  const collectionLabel =
    STOREFRONT_COLLECTIONS.find((c) => c.code === collectionCode)?.label ||
    customCollection ||
    collectionCode;

  const liveSkus = useMemo(() => {
    return variations.map((v) =>
      previewMintSkuPure({
        collectionCode: collectionCode === "CUS" ? customCollection || "CUS" : collectionCode,
        furnitureTypeCode:
          v.furnitureTypeCode ||
          resolvedPieceCode ||
          ARCHETYPE_TYPE_CODES[archetype].code,
        lengthIn: v.lengthIn,
        depthIn: v.depthIn,
        facing: v.facing,
        collectionLabel,
        furnitureTypeLabel:
          v.furnitureTypeLabel ||
          resolvedPieceLabel ||
          ARCHETYPE_TYPE_CODES[archetype].label,
      }),
    );
  }, [
    variations,
    collectionCode,
    customCollection,
    archetype,
    collectionLabel,
    resolvedPieceCode,
    resolvedPieceLabel,
  ]);

  if (!open) return null;

  function setToSingle() {
    setVariations((prev) => {
      const seed = prev[0];
      return resetVariationsToSingle(archetype, seed
        ? {
            lengthIn: seed.lengthIn,
            depthIn: seed.depthIn,
            heightIn: seed.heightIn,
            netWeightLbs: seed.netWeightLbs,
            aluminumMsrp: seed.aluminumMsrp,
            furnitureTypeCode: seed.furnitureTypeCode,
            furnitureTypeLabel: seed.furnitureTypeLabel,
          }
        : undefined);
    });
  }

  function addAxis(kind: Exclude<MintVariationKind, "single">) {
    setVariations((prev) => {
      // Leaving Single: promote the lone row into the first axis entry (no duplicate).
      if (isSingleOnlyDraft(prev)) {
        const seed = prev[0]!;
        return [
          {
            ...seed,
            kind,
            facing: kind === "handed" ? "LS" : "standard",
            armStyle: kind === "arm" ? "armless" : null,
          },
        ];
      }
      return appendVariation(prev, kind, archetype);
    });
  }

  function removeRow(id: string) {
    setVariations((prev) => removeVariation(prev, id, archetype));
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
        variations: toMintVariations(variations),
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

  const singleMode = isSingleOnlyDraft(variations);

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
              catalog_ship_profiles. Each variation row becomes one FIN-* listing.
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
              Piece Type
              <select
                data-testid="mint-piece-type"
                value={pieceSelect}
                onChange={(e) => {
                  const v = e.target.value;
                  setPieceSelect(v);
                  if (v === CUSTOM_PIECE_CODE_OPTION) return;
                  const label =
                    FILENAME_HELPER_PRODUCT_TYPES.find((t) => t.code === v)
                      ?.label ?? v;
                  applyPieceType(v, label);
                }}
                className="mt-0.5 h-9 w-full rounded border border-slate-300 bg-white px-2 text-xs text-slate-900"
              >
                {FILENAME_HELPER_PRODUCT_TYPES.map((t) => (
                  <option key={t.code} value={t.code}>
                    {t.code} — {t.label}
                  </option>
                ))}
                <option value={CUSTOM_PIECE_CODE_OPTION}>
                  + Custom Piece Code…
                </option>
              </select>
            </label>
            {pieceSelect === CUSTOM_PIECE_CODE_OPTION ? (
              <label className="text-[10px] font-semibold uppercase tracking-wide text-slate-700">
                Custom piece code (AAA or AAA-BBB)
                <input
                  data-testid="mint-custom-piece-code"
                  value={customPieceCode}
                  onChange={(e) => {
                    const raw = e.target.value
                      .toUpperCase()
                      .replace(/[^A-Z-]/g, "");
                    setCustomPieceCode(raw);
                    const v = validateCustomPieceCode(raw);
                    if (v.ok) applyPieceType(v.code, v.code);
                  }}
                  placeholder="DIN-BTH"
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
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
                  Size / Orientation Variations
                </h3>
                <p className="mt-0.5 text-[11px] text-slate-600" data-testid="mint-variation-hint">
                  {singleMode
                    ? "Single = one FIN-* SKU. Add Size, Arm, or Left/Right to mint sibling variations."
                    : "Each row below mints its own FIN-* listing. Remove extras anytime — last row collapses back to Single."}
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  data-testid="mint-add-single"
                  onClick={setToSingle}
                  aria-pressed={singleMode}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-semibold ${
                    singleMode
                      ? "border-slate-900 bg-slate-900 text-white"
                      : "border-slate-300 text-slate-800"
                  }`}
                >
                  Single
                </button>
                <button
                  type="button"
                  data-testid="mint-add-size"
                  onClick={() => addAxis("size")}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2 py-1 text-[10px] font-semibold text-slate-800"
                >
                  <Plus className="h-3 w-3" /> Size
                </button>
                <button
                  type="button"
                  data-testid="mint-add-arm"
                  onClick={() => addAxis("arm")}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2 py-1 text-[10px] font-semibold text-slate-800"
                >
                  <Plus className="h-3 w-3" /> Arm
                </button>
                <button
                  type="button"
                  data-testid="mint-add-handed"
                  onClick={() => addAxis("handed")}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-900 px-2 py-1 text-[10px] font-semibold text-slate-900"
                >
                  <Plus className="h-3 w-3" /> Left / Right
                </button>
              </div>
            </div>
            <div className="mt-2 space-y-2">
              {variations.map((v, idx) => {
                const kind = normalizeMintVariationKind(v.kind);
                return (
                  <div
                    key={v.id}
                    className="rounded-xl border border-slate-200 bg-slate-50 p-3"
                    data-testid={`mint-variation-${idx}`}
                    data-variation-kind={kind}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-700">
                          {VARIATION_KIND_LABELS[kind]}
                        </span>
                        <p className="font-mono text-[11px] text-slate-700">{liveSkus[idx]}</p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {kind === "handed" ? (
                          <select
                            data-testid={`mint-variation-facing-${idx}`}
                            value={v.facing ?? "LS"}
                            onChange={(e) =>
                              setVariations((prev) =>
                                prev.map((row) =>
                                  row.id === v.id
                                    ? {
                                        ...row,
                                        facing:
                                          e.target.value === "N/A"
                                            ? "standard"
                                            : (e.target.value as "LS" | "RS"),
                                      }
                                    : row,
                                ),
                              )
                            }
                            className="h-8 rounded border border-slate-300 bg-white px-2 text-[11px] text-slate-900"
                          >
                            <option value="N/A">N/A — not handed</option>
                            <option value="LS">Left-Side (-LS)</option>
                            <option value="RS">Right-Side (-RS)</option>
                          </select>
                        ) : null}
                        {kind === "arm" ? (
                          <select
                            data-testid={`mint-variation-arm-${idx}`}
                            value={v.armStyle ?? "armless"}
                            onChange={(e) =>
                              setVariations((prev) =>
                                prev.map((row) =>
                                  row.id === v.id
                                    ? {
                                        ...row,
                                        armStyle:
                                          e.target.value === "N/A"
                                            ? null
                                            : (e.target.value as MintArmStyle),
                                      }
                                    : row,
                                ),
                              )
                            }
                            className="h-8 rounded border border-slate-300 bg-white px-2 text-[11px] text-slate-900"
                          >
                            <option value="N/A">N/A — no arm / add-on</option>
                            <option value="armless">Armless</option>
                            <option value="with_arms">With Arms</option>
                          </select>
                        ) : null}
                        <button
                          type="button"
                          data-testid={`mint-remove-variation-${idx}`}
                          onClick={() => removeRow(v.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2 py-1 text-[10px] font-semibold text-rose-700 hover:bg-rose-50"
                          aria-label={`Remove ${VARIATION_KIND_LABELS[kind]} variation`}
                        >
                          <Trash2 className="h-3 w-3" />
                          Remove
                        </button>
                      </div>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {(
                        [
                          ["lengthIn", "W"],
                          ["depthIn", "D"],
                          ["heightIn", "H"],
                          ["seatHeightIn", "SH"],
                          ["backHeightIn", "BH"],
                          ["netWeightLbs", "lbs"],
                          ["aluminumMsrp", "MSRP"],
                        ] as const
                      ).map(([key, label]) => {
                        const isHeightSpec = key === "seatHeightIn" || key === "backHeightIn";
                        const raw = v[key];
                        const isNa = isHeightSpec && (raw == null || Number(raw) <= 0);
                        return (
                          <label
                            key={key}
                            className="text-[9px] font-semibold uppercase tracking-wide text-slate-700"
                            data-testid={
                              isHeightSpec ? `mint-variation-${label.toLowerCase()}-${idx}` : undefined
                            }
                          >
                            {label}
                            {isHeightSpec ? (
                              <select
                                value={isNa ? "N/A" : String(raw)}
                                onChange={(e) => {
                                  const next =
                                    e.target.value === "N/A"
                                      ? null
                                      : Number(e.target.value);
                                  setVariations((prev) =>
                                    prev.map((row) =>
                                      row.id === v.id
                                        ? {
                                            ...row,
                                            [key]:
                                              next != null && Number.isFinite(next)
                                                ? next
                                                : null,
                                          }
                                        : row,
                                    ),
                                  );
                                }}
                                className="mt-0.5 block h-8 w-[4.5rem] rounded border border-slate-300 bg-white px-1 text-center font-mono text-[11px] text-slate-900"
                              >
                                <option value="N/A">N/A</option>
                                {(key === "seatHeightIn"
                                  ? [16, 17, 18, 24, 30]
                                  : [12, 24, 27, 31, 34]
                                ).map((n) => (
                                  <option key={n} value={String(n)}>
                                    {n}&quot;
                                  </option>
                                ))}
                              </select>
                            ) : (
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
                            )}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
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

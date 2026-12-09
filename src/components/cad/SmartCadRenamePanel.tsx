"use client";

/**
 * Map & Auto-Rename panel for human-readable .glb / .skp drops.
 * Standalone — CadIntakeStudio / Model3dCell mount surgically.
 */

import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import {
  CUSTOM_PIECE_CODE_OPTION,
  FILENAME_HELPER_COLLECTIONS,
  FILENAME_HELPER_PRODUCT_TYPES,
  validateCustomPieceCode,
} from "@/server/ecommerce/sketchup-filename-minter";
import {
  buildFinSkuFilename,
  inferHumanCadFilename,
} from "@/lib/cad/human-cad-filename";
import { computeGlbBoundingBoxFromBlob } from "@/lib/cad/glb-bounding-box";
import {
  defaultSurfaceForPiece,
  resolvePieceArchetype,
} from "@/server/ecommerce/piece-type-registry";

export type SmartCadRenameResult = {
  renamedFile: File;
  canonicalFilename: string;
  collectionCode: string;
  pieceTypeCode: string;
  pieceTypeLabel: string;
  widthIn: number;
  depthIn: number;
  heightIn: number | null;
  cleanStorefrontTitle: string;
  mode: "attach_existing" | "mint_new";
  targetSku?: string;
};

type Props = {
  file: File;
  onCancel: () => void;
  onConfirm: (result: SmartCadRenameResult) => void | Promise<void>;
  busy?: boolean;
};

export default function SmartCadRenamePanel({
  file,
  onCancel,
  onConfirm,
  busy = false,
}: Props) {
  const inference = useMemo(
    () => inferHumanCadFilename(file.name),
    [file.name],
  );
  const [collection, setCollection] = useState(inference.collectionCode ?? "");
  const [typeSelect, setTypeSelect] = useState(
    inference.pieceTypeCode ?? "",
  );
  const [customType, setCustomType] = useState("");
  const [title, setTitle] = useState(inference.cleanStorefrontTitle);
  const [widthIn, setWidthIn] = useState<number | "">("");
  const [depthIn, setDepthIn] = useState<number | "">("");
  const [heightIn, setHeightIn] = useState<number | "">("");
  const [mode, setMode] = useState<"attach_existing" | "mint_new">(
    "mint_new",
  );
  const [targetSku, setTargetSku] = useState("");
  const [bboxStatus, setBboxStatus] = useState<string | null>(null);
  const [bboxError, setBboxError] = useState<string | null>(null);
  const [localBusy, setLocalBusy] = useState(false);

  const resolvedType =
    typeSelect === CUSTOM_PIECE_CODE_OPTION
      ? customType.trim().toUpperCase()
      : typeSelect;

  const typeLabel =
    FILENAME_HELPER_PRODUCT_TYPES.find((t) => t.code === resolvedType)?.label ??
    (resolvedType || "Custom");

  const dimsReady =
    typeof widthIn === "number" &&
    widthIn > 0 &&
    typeof depthIn === "number" &&
    depthIn > 0;

  const customOk =
    typeSelect !== CUSTOM_PIECE_CODE_OPTION ||
    validateCustomPieceCode(customType).ok;

  const previewName =
    collection && resolvedType && dimsReady && customOk
      ? buildFinSkuFilename({
          collectionCode: collection,
          pieceTypeCode: resolvedType,
          widthIn,
          depthIn,
          extension:
            inference.extension === "skp"
              ? "skp"
              : inference.extension === "dae"
                ? "dae"
                : "glb",
        })
      : "FIN-…";

  useEffect(() => {
    let cancelled = false;
    async function run() {
      const lower = file.name.toLowerCase();
      if (!lower.endsWith(".glb")) {
        setBboxStatus(
          lower.endsWith(".skp")
            ? "SketchUp .skp — enter Width × Depth manually (bbox is .glb-only)."
            : null,
        );
        return;
      }
      setBboxStatus("Reading .glb bounding box…");
      setBboxError(null);
      try {
        const box = await computeGlbBoundingBoxFromBlob(file);
        if (cancelled) return;
        setWidthIn(box.widthIn);
        setDepthIn(box.depthIn);
        setHeightIn(box.heightIn);
        setBboxStatus(
          `Auto W×D×H = ${box.widthIn}" × ${box.depthIn}" × ${box.heightIn}" (editable)`,
        );
      } catch (err: unknown) {
        if (cancelled) return;
        setBboxError(
          err instanceof Error ? err.message : "Could not parse .glb bounds",
        );
        setBboxStatus(null);
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [file]);

  async function submit() {
    if (!collection || !resolvedType || !dimsReady || !customOk) return;
    if (mode === "attach_existing" && !targetSku.trim()) return;
    const ext =
      inference.extension === "skp"
        ? "skp"
        : inference.extension === "dae"
          ? "dae"
          : "glb";
    const canonicalFilename = buildFinSkuFilename({
      collectionCode: collection,
      pieceTypeCode: resolvedType,
      widthIn: widthIn as number,
      depthIn: depthIn as number,
      extension: ext,
    });
    const mime =
      ext === "glb"
        ? "model/gltf-binary"
        : file.type || "application/octet-stream";
    const renamedFile = new File([file], canonicalFilename, { type: mime });
    setLocalBusy(true);
    try {
      await onConfirm({
        renamedFile,
        canonicalFilename,
        collectionCode: collection,
        pieceTypeCode: resolvedType,
        pieceTypeLabel: typeLabel,
        widthIn: widthIn as number,
        depthIn: depthIn as number,
        heightIn: typeof heightIn === "number" ? heightIn : null,
        cleanStorefrontTitle: title.trim() || inference.cleanStorefrontTitle,
        mode,
        targetSku:
          mode === "attach_existing"
            ? targetSku.trim().toUpperCase()
            : canonicalFilename.replace(/\.(glb|skp|dae)$/i, ""),
      });
    } finally {
      setLocalBusy(false);
    }
  }

  const disabled =
    busy ||
    localBusy ||
    !collection ||
    !resolvedType ||
    !dimsReady ||
    !customOk ||
    (mode === "attach_existing" && !/^FIN-[A-Z0-9-]+$/i.test(targetSku.trim()));

  return (
    <section
      className="mt-4 rounded-xl border border-amber-300 bg-amber-50/60 p-4 text-left shadow-sm"
      data-testid="smart-cad-rename-panel"
    >
      <h4 className="text-sm font-semibold text-slate-900">
        Map &amp; Auto-Rename File
      </h4>
      <p className="mt-1 text-[11px] text-slate-700">
        Kept <code className="font-semibold">{file.name}</code> in memory — no
        discard. Map collection / piece / dims, then attach or mint.
      </p>
      <p className="mt-1 text-[11px] text-slate-600">
        Inferred: {inference.collectionCode ?? "—"} /{" "}
        {inference.pieceTypeCode ?? "—"} · confidence {inference.confidence}
      </p>

      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <label className="text-[11px] font-medium text-slate-700">
          Collection
          <select
            data-testid="smart-rename-collection"
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs"
            value={collection}
            onChange={(e) => setCollection(e.target.value)}
          >
            <option value="">Select…</option>
            {FILENAME_HELPER_COLLECTIONS.filter((c) => c.code !== "ALL").map(
              (c) => (
                <option key={c.code} value={c.code}>
                  {c.code} — {c.label}
                </option>
              ),
            )}
          </select>
        </label>

        <label className="text-[11px] font-medium text-slate-700">
          Piece Type
          <select
            data-testid="smart-rename-type"
            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs"
            value={
              typeSelect === CUSTOM_PIECE_CODE_OPTION ||
              FILENAME_HELPER_PRODUCT_TYPES.some((t) => t.code === typeSelect)
                ? typeSelect
                : typeSelect
                  ? CUSTOM_PIECE_CODE_OPTION
                  : ""
            }
            onChange={(e) => {
              const v = e.target.value;
              setTypeSelect(v);
              if (v !== CUSTOM_PIECE_CODE_OPTION) setCustomType("");
            }}
          >
            <option value="">Select…</option>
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

        {typeSelect === CUSTOM_PIECE_CODE_OPTION ? (
          <label className="text-[11px] font-medium text-slate-700">
            Custom code (AAA or AAA-BBB)
            <input
              data-testid="smart-rename-custom-type"
              className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-2 font-mono text-xs uppercase"
              value={customType}
              onChange={(e) =>
                setCustomType(e.target.value.toUpperCase().replace(/[^A-Z-]/g, ""))
              }
              placeholder="DIN-BTH"
            />
          </label>
        ) : null}

        <label className="text-[11px] font-medium text-slate-700 sm:col-span-2 lg:col-span-3">
          Clean Storefront Title
          <input
            data-testid="smart-rename-title"
            className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-2 text-xs"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>

        <label
          className={`text-[11px] font-medium ${
            collection && resolvedType && !dimsReady
              ? "text-amber-900"
              : "text-slate-700"
          }`}
        >
          Width (in)
          <input
            data-testid="smart-rename-width"
            type="number"
            min={1}
            className={`mt-1 w-full rounded-lg border px-2 py-2 text-xs ${
              collection && resolvedType && widthIn === ""
                ? "border-amber-500 bg-amber-50 ring-2 ring-amber-300"
                : "border-slate-300"
            }`}
            value={widthIn}
            onChange={(e) => {
              const n = Number(e.target.value);
              setWidthIn(
                e.target.value === "" || !Number.isFinite(n) || n < 1 ? "" : n,
              );
            }}
          />
        </label>
        <label
          className={`text-[11px] font-medium ${
            collection && resolvedType && !dimsReady
              ? "text-amber-900"
              : "text-slate-700"
          }`}
        >
          Depth (in)
          <input
            data-testid="smart-rename-depth"
            type="number"
            min={1}
            className={`mt-1 w-full rounded-lg border px-2 py-2 text-xs ${
              collection && resolvedType && depthIn === ""
                ? "border-amber-500 bg-amber-50 ring-2 ring-amber-300"
                : "border-slate-300"
            }`}
            value={depthIn}
            onChange={(e) => {
              const n = Number(e.target.value);
              setDepthIn(
                e.target.value === "" || !Number.isFinite(n) || n < 1 ? "" : n,
              );
            }}
          />
        </label>
        <label className="text-[11px] font-medium text-slate-700">
          Height (in)
          <input
            data-testid="smart-rename-height"
            type="number"
            min={1}
            className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-2 text-xs"
            value={heightIn}
            onChange={(e) => {
              const n = Number(e.target.value);
              setHeightIn(
                e.target.value === "" || !Number.isFinite(n) || n < 1 ? "" : n,
              );
            }}
          />
        </label>
      </div>

      {bboxStatus ? (
        <p className="mt-2 text-[11px] text-emerald-800" data-testid="smart-rename-bbox-status">
          {bboxStatus}
        </p>
      ) : null}
      {bboxError ? (
        <p className="mt-2 text-[11px] text-rose-800" data-testid="smart-rename-bbox-error">
          {bboxError}
        </p>
      ) : null}

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          data-testid="smart-rename-mode-mint"
          onClick={() => setMode("mint_new")}
          className={`rounded-lg border px-3 py-1.5 text-[11px] font-semibold ${
            mode === "mint_new"
              ? "border-slate-900 bg-slate-900 text-white"
              : "border-slate-300 bg-white text-slate-700"
          }`}
        >
          Mode B — Mint New Product &amp; Stage 3D
        </button>
        <button
          type="button"
          data-testid="smart-rename-mode-attach"
          onClick={() => setMode("attach_existing")}
          className={`rounded-lg border px-3 py-1.5 text-[11px] font-semibold ${
            mode === "attach_existing"
              ? "border-slate-900 bg-slate-900 text-white"
              : "border-slate-300 bg-white text-slate-700"
          }`}
        >
          Mode A — Attach to Existing SKU
        </button>
      </div>

      {mode === "attach_existing" ? (
        <label className="mt-3 block text-[11px] font-medium text-slate-700">
          Existing Hub FIN-* SKU
          <input
            data-testid="smart-rename-target-sku"
            className="mt-1 w-full max-w-md rounded-lg border border-slate-300 px-2 py-2 font-mono text-xs uppercase"
            value={targetSku}
            placeholder="FIN-BRV-DIN-BTH-72X28"
            onChange={(e) => setTargetSku(e.target.value.toUpperCase())}
          />
        </label>
      ) : (
        <p className="mt-2 text-[11px] text-slate-600">
          Will mint {resolvedType || "…"} as{" "}
          {resolvePieceArchetype(resolvedType || "OTT")} /{" "}
          {defaultSurfaceForPiece(resolvedType || "OTT")} then upload{" "}
          <code>{previewName}</code>.
        </p>
      )}

      <p className="mt-2 text-[11px] text-slate-800">
        Renamed file:{" "}
        <code data-testid="smart-rename-preview" className="font-semibold">
          {mode === "attach_existing" && targetSku.trim()
            ? `${targetSku.trim().replace(/\.(glb|skp|dae)$/i, "")}.${
                inference.extension === "skp" ? "skp" : "glb"
              }`
            : previewName}
        </code>
      </p>

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          data-testid="smart-rename-confirm"
          disabled={disabled}
          onClick={() => void submit()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-900 bg-slate-900 px-3 py-2 text-[11px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy || localBusy ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : null}
          {mode === "mint_new" ? "Mint & Upload Renamed File" : "Attach Renamed File"}
        </button>
        <button
          type="button"
          data-testid="smart-rename-cancel"
          onClick={onCancel}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-[11px] font-semibold text-slate-700"
        >
          Cancel
        </button>
      </div>
    </section>
  );
}

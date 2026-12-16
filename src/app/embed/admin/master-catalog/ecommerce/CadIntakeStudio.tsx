"use client";

/**
 * 3D & CAD Intake — Filename Helper/Builder + drag-drop .dae/.glb uploader
 * + Staged 3D & BOM Review dual approval queue.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, Copy, Loader2, UploadCloud } from "lucide-react";
import { useEmbedSession } from "@/components/embed/EmbedSessionProvider";
import { uploadEmbedAsset } from "./SwatchesFinishesDrawer";
import { sha256Hex } from "./IntakeMediaStudio";
import {
  approveCadBomAction,
  approveCadVisualsAction,
  listCadAssetRevisionsAction,
  stageCadAssetRevisionAction,
  type CadRevisionView,
} from "./cad-intake-actions";
import {
  CUSTOM_PIECE_CODE_OPTION,
  FILENAME_HELPER_ADDON_CATS,
  FILENAME_HELPER_BACK_HEIGHTS,
  FILENAME_HELPER_COLLECTIONS,
  FILENAME_HELPER_PRODUCT_TYPES,
  FILENAME_HELPER_SEAT_HEIGHTS,
  FILENAME_HELPER_SPECS,
  VALID_FILENAME_EXAMPLES,
  buildHelperFilename,
  defaultSurfaceForPiece,
  helperBuildSpecsSummary,
  parseSketchUpFilename,
  resolvePieceArchetype,
  validateCustomPieceCode,
  type SketchUpAssetKind,
  type SketchUpCadExtension,
} from "@/server/ecommerce/sketchup-filename-minter";
import {
  ADDON_WORKFLOW_LABEL,
  PILLOW_OPTIONS,
  PRODUCT_WORKFLOW_LABEL,
} from "@/server/ecommerce/portal-build-specs";
import SmartCadRenamePanel, {
  type SmartCadRenameResult,
} from "@/components/cad/SmartCadRenamePanel";
import { mintStorefrontProductAction } from "../actions";

type Props = {
  onToast?: (msg: string, tone?: "ok" | "err") => void;
  /** Step 1 shell can force FIN- vs ADDON- mode. */
  initialAssetKind?: SketchUpAssetKind;
  /** When true, hide the product/addon kind toggle (shell owns Step 1). */
  lockAssetKind?: boolean;
  /** `dropzone_first` puts the .dae/.glb dropzone above the filename helper. */
  layout?: "standard" | "dropzone_first";
};

export default function CadIntakeStudio({
  onToast,
  initialAssetKind = "product",
  lockAssetKind = false,
  layout = "standard",
}: Props) {
  const { embedToken } = useEmbedSession();
  const [assetKind, setAssetKind] = useState<SketchUpAssetKind>(initialAssetKind);
  const [collection, setCollection] = useState("");
  const [typeCode, setTypeCode] = useState("");
  const [addonCat, setAddonCat] = useState("");
  const [addonName, setAddonName] = useState("");
  const [widthIn, setWidthIn] = useState<number | "">("");
  const [depthIn, setDepthIn] = useState<number | "">("");
  const [spec, setSpec] = useState("N/A");
  const [seatHeightCode, setSeatHeightCode] = useState("N/A");
  const [backHeightCode, setBackHeightCode] = useState("N/A");
  const [pillowCode, setPillowCode] = useState("N/A");
  const [orientationCode, setOrientationCode] = useState("N/A");
  const [extension, setExtension] = useState<SketchUpCadExtension>("glb");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [examples, setExamples] = useState<string[] | null>(null);
  const [revisions, setRevisions] = useState<CadRevisionView[]>([]);
  const [initialLoading, setInitialLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [optionalSpecsOpen, setOptionalSpecsOpen] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [pendingSmartFile, setPendingSmartFile] = useState<File | null>(null);
  const [customTypeCode, setCustomTypeCode] = useState("");
  const [typeSelect, setTypeSelect] = useState("");
  const uploadAbortRef = useRef<AbortController | null>(null);
  const queueHydratedRef = useRef(false);

  const resolvedTypeCode = useMemo(() => {
    if (typeSelect === CUSTOM_PIECE_CODE_OPTION) {
      const v = validateCustomPieceCode(customTypeCode);
      return v.ok ? v.code : "";
    }
    return typeSelect || typeCode;
  }, [typeSelect, customTypeCode, typeCode]);

  useEffect(() => {
    setTypeCode(resolvedTypeCode);
  }, [resolvedTypeCode]);

  const dimsMissingHighlight =
    Boolean(collection) &&
    Boolean(resolvedTypeCode) &&
    (widthIn === "" || depthIn === "");

  const helperComplete = useMemo(() => {
    const dimsOk =
      typeof widthIn === "number" &&
      widthIn > 0 &&
      typeof depthIn === "number" &&
      depthIn > 0;
    if (!dimsOk || !collection) return false;
    return assetKind === "product"
      ? Boolean(resolvedTypeCode)
      : Boolean(addonCat) && Boolean(addonName.trim());
  }, [
    assetKind,
    collection,
    resolvedTypeCode,
    addonCat,
    addonName,
    widthIn,
    depthIn,
  ]);

  const suggestedFilename = useMemo(() => {
    if (!helperComplete || widthIn === "" || depthIn === "") {
      return assetKind === "product"
        ? `FIN-…choose-collection-type-dims.${extension}`
        : `ADDON-…choose-collection-category-name-dims.${extension}`;
    }
    return buildHelperFilename({
      assetKind,
      collectionCode: collection,
      typeOrCatCode: assetKind === "product" ? resolvedTypeCode : addonCat,
      nameToken: addonName,
      widthIn,
      depthIn,
      spec,
      extension,
    });
  }, [
    helperComplete,
    assetKind,
    collection,
    resolvedTypeCode,
    addonCat,
    addonName,
    widthIn,
    depthIn,
    spec,
    extension,
  ]);

  const previewParse = useMemo(
    () => parseSketchUpFilename(suggestedFilename),
    [suggestedFilename],
  );

  const refreshQueue = useCallback(async () => {
    const first = !queueHydratedRef.current;
    if (first) setInitialLoading(true);
    else setIsRefreshing(true);
    const res = await listCadAssetRevisionsAction({ embedToken });
    if (res.ok) {
      // Action returns all kinds — keep product vs add-on panels separate.
      setRevisions(res.revisions.filter((r) => r.assetKind === assetKind));
    } else setError(res.error);
    queueHydratedRef.current = true;
    setInitialLoading(false);
    setIsRefreshing(false);
  }, [embedToken, assetKind]);

  useEffect(() => {
    void refreshQueue();
  }, [refreshQueue]);

  useEffect(() => {
    setAssetKind(initialAssetKind);
  }, [initialAssetKind]);

  useEffect(() => {
    return () => {
      uploadAbortRef.current?.abort();
    };
  }, []);

  function cancelUpload() {
    uploadAbortRef.current?.abort();
  }

  async function copyFilename() {
    if (!helperComplete) return;
    try {
      await navigator.clipboard.writeText(suggestedFilename);
      setCopied(true);
      onToast?.(`Copied ${suggestedFilename}`, "ok");
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      onToast?.("Clipboard copy failed — select and copy manually.", "err");
    }
  }

  async function uploadCanonicalCadFile(file: File) {
    uploadAbortRef.current?.abort();
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    const { signal } = controller;
    const cancelled = () => setUploadStatus("Upload cancelled");
    setError(null);
    setExamples(null);
    setBusy(true);
    setProgress(0);
    setUploadStatus(`Selected ${file.name} — parsing filename…`);
    try {
      const parsed = parseSketchUpFilename(file.name);
      if (!parsed.ok) {
        const lower = file.name.toLowerCase();
        if (/\.(glb|skp)$/.test(lower)) {
          setPendingSmartFile(file);
          setUploadStatus(
            `Held ${file.name} — map & auto-rename instead of discarding`,
          );
          setError(null);
          setExamples(null);
          onToast?.(
            "Human-readable filename detected — use Map & Auto-Rename below.",
            "ok",
          );
          return;
        }
        setError(parsed.error);
        setExamples(parsed.examples);
        setUploadStatus(`Filename rejected for ${file.name}`);
        onToast?.(parsed.error, "err");
        return;
      }
      setPendingSmartFile(null);

      setUploadStatus(`Hashing ${parsed.canonicalSku} (${parsed.extension})…`);
      const sha = await sha256Hex(file);
      if (signal.aborted) {
        cancelled();
        return;
      }
      let glbUrl: string | null = null;
      let daeUrl: string | null = null;

      if (parsed.extension === "glb") {
        setUploadStatus(`Uploading ${file.name}…`);
        const upload = await uploadEmbedAsset({
          embedToken,
          kind: "product_3d",
          slot: "glb",
          sku: parsed.canonicalSku,
          file,
          onProgress: setProgress,
          signal,
          // Phase 0 P0.4: stageCadAssetRevisionAction below owns the revision row;
          // commit must not also write live or insert a duplicate (sku, sha256) row.
          stageOnly: true,
        });
        if (signal.aborted) {
          cancelled();
          return;
        }
        if (!upload.ok) {
          setError(upload.error);
          setUploadStatus(`Upload failed for ${file.name}`);
          onToast?.(upload.error, "err");
          return;
        }
        glbUrl = upload.publicUrl;
      } else {
        // .dae is factory cut-list source — real bytes go to the cad-models vault.
        // Visuals still need a .glb.
        setUploadStatus("Uploading .dae cut-list source to vault…");
        const upload = await uploadEmbedAsset({
          embedToken,
          kind: "product_3d",
          slot: "dae",
          sku: parsed.canonicalSku,
          file,
          onProgress: setProgress,
          signal,
        });
        if (signal.aborted) {
          cancelled();
          return;
        }
        if (!upload.ok) {
          setError(upload.error);
          setUploadStatus(`Upload failed for ${file.name}`);
          onToast?.(upload.error, "err");
          return;
        }
        daeUrl = upload.publicUrl;
        setUploadStatus("Staged .dae bytes in cad-models");
      }

      if (signal.aborted) {
        cancelled();
        return;
      }

      setUploadStatus(`Writing staged revision for ${parsed.canonicalSku}…`);
      const staged = await stageCadAssetRevisionAction({
        filename: file.name,
        fileSha256: sha,
        glbUrl,
        daeUrl,
        // Starter BOM envelope so dual-approval can run after staging; cut_list
        // fills in when the factory extract job lands.
        extractedBomJson:
          parsed.assetKind === "product"
            ? {
                source: "filename_staged",
                canonical_sku: parsed.canonicalSku,
                dims: parsed.dims,
                cut_list: [],
                build_specs: {
                  seat_height: seatHeightCode,
                  back_height: backHeightCode,
                  pillow: pillowCode,
                  orientation:
                    orientationCode !== "N/A"
                      ? orientationCode
                      : spec === "LS" || spec === "RS"
                        ? spec
                        : "N/A",
                  filename_spec: spec,
                },
              }
            : null,
        embedToken,
      });

      if (!staged.ok) {
        setError(staged.error);
        setExamples(staged.examples ?? null);
        setUploadStatus(`Staging failed for ${file.name}`);
        onToast?.(staged.error, "err");
        return;
      }

      setUploadStatus(
        `Staged ${staged.revision.canonicalSku} v${staged.revision.revision} — approve Visuals and Cut List / BOM below`,
      );
      if (staged.dimMismatchSummary) {
        onToast?.(staged.dimMismatchSummary, "err");
      } else {
        onToast?.(
          `Staged ${staged.revision.canonicalSku} v${staged.revision.revision}`,
          "ok",
        );
      }
      await refreshQueue();
    } catch (err: unknown) {
      if (signal.aborted || (err instanceof Error && err.name === "AbortError")) {
        setUploadStatus("Upload cancelled");
        return;
      }
      const msg = err instanceof Error ? err.message : "CAD upload failed";
      setError(msg);
      setUploadStatus(msg);
      onToast?.(msg, "err");
    } finally {
      if (uploadAbortRef.current === controller) {
        uploadAbortRef.current = null;
        setBusy(false);
        setProgress(null);
      }
    }
  }

  async function handleFiles(fileList: FileList | null) {
    if (!fileList?.length) return;
    await uploadCanonicalCadFile(fileList[0]!);
  }

  async function onSmartRenameConfirm(result: SmartCadRenameResult) {
    setBusy(true);
    try {
      if (result.mode === "mint_new") {
        const mint = await mintStorefrontProductAction({
          collectionCode: result.collectionCode,
          collectionLabel:
            FILENAME_HELPER_COLLECTIONS.find(
              (c) => c.code === result.collectionCode,
            )?.label?.split(" / ")[0] ?? result.collectionCode,
          archetype: resolvePieceArchetype(result.pieceTypeCode),
          familyTitle: result.cleanStorefrontTitle,
          surfaceProfile: defaultSurfaceForPiece(result.pieceTypeCode),
          variations: [
            {
              kind: "single",
              lengthIn: result.widthIn,
              depthIn: result.depthIn,
              heightIn: result.heightIn,
              furnitureTypeCode: result.pieceTypeCode,
              furnitureTypeLabel: result.pieceTypeLabel,
            },
          ],
          embedToken,
        });
        if (!mint.ok) {
          onToast?.(mint.error, "err");
          setError(mint.error);
          return;
        }
        onToast?.(
          `Minted ${result.cleanStorefrontTitle} — staging renamed 3D…`,
          "ok",
        );
      } else if (result.targetSku) {
        // Mode A: wrap bytes as target SKU filename for existing product attach.
        const ext = result.renamedFile.name.split(".").pop() || "glb";
        const attached = new File(
          [result.renamedFile],
          `${result.targetSku}.${ext}`,
          { type: result.renamedFile.type },
        );
        setPendingSmartFile(null);
        await uploadCanonicalCadFile(attached);
        return;
      }
      setPendingSmartFile(null);
      await uploadCanonicalCadFile(result.renamedFile);
    } finally {
      setBusy(false);
    }
  }

  async function onApproveVisuals(id: string) {
    setBusy(true);
    const res = await approveCadVisualsAction({ revisionId: id, embedToken });
    if (!res.ok) onToast?.(res.error, "err");
    else onToast?.(`Visuals approved — ready for Sync This Item`, "ok");
    await refreshQueue();
    setBusy(false);
  }

  async function onApproveBom(id: string, bomDigest: string | null | undefined) {
    if (!bomDigest?.trim()) {
      onToast?.(
        "Cannot approve BOM — missing bom_digest. Re-stage the CAD cut list.",
        "err",
      );
      return;
    }
    setBusy(true);
    const res = await approveCadBomAction({
      revisionId: id,
      bomDigest,
      embedToken,
    });
    if (!res.ok) onToast?.(res.error, "err");
    else onToast?.(`Cut list / BOM approved for Katana MRP`, "ok");
    await refreshQueue();
    setBusy(false);
  }

  const filenameHelper = (
      <section
        className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
        data-testid="cad-filename-helper"
      >
        <h3 className="text-sm font-semibold text-slate-900">Filename Helper / Builder</h3>
        <p className="mt-1 text-[11px] text-slate-600">
          Core naming first — Collection → Piece Type → Width × Depth — then optional
          build specs. Finish materials stay on Swatch; do not mix FAB/PWD/DKT
          with ADDON- names.
        </p>

        {lockAssetKind ? (
          <p
            className="mt-3 inline-flex rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700"
            data-testid="cad-helper-kind-locked"
          >
            {assetKind === "addon"
              ? `${ADDON_WORKFLOW_LABEL} (ADDON-)`
              : PRODUCT_WORKFLOW_LABEL}
          </p>
        ) : (
          <div className="mt-3 flex flex-wrap gap-2" data-testid="cad-helper-kind-toggle">
            <button
              type="button"
              data-testid="cad-helper-kind-product"
              onClick={() => setAssetKind("product")}
              className={`rounded-lg border px-3 py-1.5 text-[11px] font-semibold ${
                assetKind === "product"
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-300 bg-white text-slate-700"
              }`}
            >
              {PRODUCT_WORKFLOW_LABEL}
            </button>
            <button
              type="button"
              data-testid="cad-helper-kind-addon"
              onClick={() => setAssetKind("addon")}
              className={`rounded-lg border px-3 py-1.5 text-[11px] font-semibold ${
                assetKind === "addon"
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-300 bg-white text-slate-700"
              }`}
            >
              {ADDON_WORKFLOW_LABEL} (ADDON-)
            </button>
          </div>
        )}

        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="text-[11px] font-medium text-slate-700">
            Collection
            <select
              data-testid="cad-helper-collection"
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs"
              value={collection}
              onChange={(e) => setCollection(e.target.value)}
            >
              <option value="">Select collection…</option>
              {FILENAME_HELPER_COLLECTIONS.filter((c) =>
                assetKind === "product" ? c.code !== "ALL" : true,
              ).map((c) => (
                <option key={c.code} value={c.code}>
                  {c.code} — {c.label}
                </option>
              ))}
            </select>
          </label>

          {assetKind === "product" ? (
            <>
              <label className="text-[11px] font-medium text-slate-700">
                Piece Type
                <select
                  data-testid="cad-helper-type"
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs"
                  value={typeSelect}
                  onChange={(e) => {
                    setTypeSelect(e.target.value);
                    if (e.target.value !== CUSTOM_PIECE_CODE_OPTION) {
                      setCustomTypeCode("");
                    }
                  }}
                >
                  <option value="">Select piece type…</option>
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
                    data-testid="cad-helper-custom-type"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-2 font-mono text-xs uppercase"
                    value={customTypeCode}
                    placeholder="DIN-BTH"
                    onChange={(e) =>
                      setCustomTypeCode(
                        e.target.value.toUpperCase().replace(/[^A-Z-]/g, ""),
                      )
                    }
                  />
                </label>
              ) : null}
            </>
          ) : (
            <>
              <label className="text-[11px] font-medium text-slate-700">
                Add-on category
                <select
                  data-testid="cad-helper-addon-cat"
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs"
                  value={addonCat}
                  onChange={(e) => setAddonCat(e.target.value)}
                >
                  <option value="">Select category…</option>
                  {FILENAME_HELPER_ADDON_CATS.map((t) => (
                    <option key={t.code} value={t.code}>
                      {t.code} — {t.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-[11px] font-medium text-slate-700">
                Name token
                <input
                  data-testid="cad-helper-addon-name"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-2 text-xs uppercase"
                  value={addonName}
                  placeholder="e.g. SQB"
                  onChange={(e) =>
                    setAddonName(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))
                  }
                />
              </label>
            </>
          )}

          <label
            className={`text-[11px] font-medium ${
              dimsMissingHighlight ? "text-amber-900" : "text-slate-700"
            }`}
          >
            Width (in)
            {dimsMissingHighlight ? (
              <span className="ml-1 font-semibold text-amber-700">
                required for Copy
              </span>
            ) : null}
            <input
              data-testid="cad-helper-width"
              type="number"
              min={1}
              className={`mt-1 w-full rounded-lg border px-2 py-2 text-xs ${
                dimsMissingHighlight && widthIn === ""
                  ? "border-amber-500 bg-amber-50 ring-2 ring-amber-300"
                  : "border-slate-300"
              }`}
              value={widthIn}
              onChange={(e) => {
                const n = Number(e.target.value);
                setWidthIn(e.target.value === "" || !Number.isFinite(n) || n < 1 ? "" : n);
              }}
            />
          </label>
          <label
            className={`text-[11px] font-medium ${
              dimsMissingHighlight ? "text-amber-900" : "text-slate-700"
            }`}
          >
            Depth (in)
            {dimsMissingHighlight ? (
              <span className="ml-1 font-semibold text-amber-700">
                required for Copy
              </span>
            ) : null}
            <input
              data-testid="cad-helper-depth"
              type="number"
              min={1}
              className={`mt-1 w-full rounded-lg border px-2 py-2 text-xs ${
                dimsMissingHighlight && depthIn === ""
                  ? "border-amber-500 bg-amber-50 ring-2 ring-amber-300"
                  : "border-slate-300"
              }`}
              value={depthIn}
              onChange={(e) => {
                const n = Number(e.target.value);
                setDepthIn(e.target.value === "" || !Number.isFinite(n) || n < 1 ? "" : n);
              }}
            />
          </label>
          <label className="text-[11px] font-medium text-slate-700">
            Extension
            <select
              data-testid="cad-helper-ext"
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs"
              value={extension}
              onChange={(e) => setExtension(e.target.value as SketchUpCadExtension)}
            >
              <option value="glb">.glb (storefront / AR)</option>
              <option value="dae">.dae (factory cut list)</option>
            </select>
          </label>
        </div>

        <div className="mt-4">
          <button
            type="button"
            data-testid="cad-optional-specs-toggle"
            aria-expanded={optionalSpecsOpen}
            onClick={() => setOptionalSpecsOpen((open) => !open)}
            className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-[11px] font-semibold text-slate-800 hover:bg-slate-100"
          >
            {optionalSpecsOpen ? "Hide Optional Specs" : "Optional Specs"}{" "}
            <span className="font-normal text-slate-500">(SH · BH · Pillow · Orientation · N/A)</span>
          </button>
          <p className="mt-2 text-[11px] text-slate-600" data-testid="cad-optional-specs-note">
            LS/RS enters the filename stem; SH · BH · Pillow persist as Katana build specs
            when you stage.
          </p>
          {optionalSpecsOpen ? (
            <div
              className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
              data-testid="cad-optional-specs-panel"
            >
              <label className="text-[11px] font-medium text-slate-700">
                Orientation / height tier
                <select
                  data-testid="cad-helper-spec"
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs"
                  value={spec}
                  onChange={(e) => {
                    setSpec(e.target.value);
                    setOrientationCode(
                      e.target.value === "LS" || e.target.value === "RS"
                        ? e.target.value
                        : "N/A",
                    );
                  }}
                >
                  {FILENAME_HELPER_SPECS.map((s) => (
                    <option key={s.code || "na"} value={s.code}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </label>
              {assetKind === "product" ? (
                <>
                  <label className="text-[11px] font-medium text-slate-700">
                    Seat Height (SH)
                    <select
                      data-testid="cad-helper-seat-height"
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs"
                      value={seatHeightCode}
                      onChange={(e) => setSeatHeightCode(e.target.value)}
                    >
                      {FILENAME_HELPER_SEAT_HEIGHTS.map((s) => (
                        <option key={s.code} value={s.code}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="text-[11px] font-medium text-slate-700">
                    Back Height (BH)
                    <select
                      data-testid="cad-helper-back-height"
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs"
                      value={backHeightCode}
                      onChange={(e) => setBackHeightCode(e.target.value)}
                    >
                      {FILENAME_HELPER_BACK_HEIGHTS.map((s) => (
                        <option key={s.code} value={s.code}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="text-[11px] font-medium text-slate-700">
                    Pillow
                    <select
                      data-testid="cad-helper-pillow"
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs"
                      value={pillowCode}
                      onChange={(e) => setPillowCode(e.target.value)}
                    >
                      {PILLOW_OPTIONS.map((s) => (
                        <option key={s.value} value={s.value}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              ) : null}
            </div>
          ) : null}
        </div>

        <p
          className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-700"
          data-testid="cad-helper-build-specs"
        >
          Katana build specs:{" "}
          <span className="font-semibold text-slate-900">
            {helperBuildSpecsSummary({
              seatHeightCode,
              backHeightCode,
              widthIn: widthIn === "" ? null : widthIn,
              depthIn: depthIn === "" ? null : depthIn,
            })}
          </span>
          {orientationCode !== "N/A" ? (
            <span className="ml-2">· Orient {orientationCode}</span>
          ) : (
            <span className="ml-2">· Orient N/A</span>
          )}
          {assetKind === "product" ? (
            <span className="ml-2">· Pillow {pillowCode}</span>
          ) : null}
        </p>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <code
            data-testid="cad-helper-preview"
            className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-900"
          >
            {suggestedFilename}
          </code>
          <button
            type="button"
            data-testid="cad-helper-copy"
            disabled={!helperComplete}
            onClick={() => void copyFilename()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-[11px] font-semibold text-slate-800 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {copied ? <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? "Copied" : "1-click copy"}
          </button>
          {previewParse.ok ? (
            <span className="text-[11px] text-emerald-700">Valid filename</span>
          ) : (
            <span className="text-[11px] text-rose-700">{previewParse.error}</span>
          )}
        </div>
      </section>
  );

  const dropzone = (
      <section
        className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center"
        data-testid="cad-dropzone"
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          void handleFiles(e.dataTransfer.files);
        }}
      >
        <UploadCloud className="mx-auto h-8 w-8 text-slate-500" />
        <p className="mt-2 text-sm font-semibold text-slate-900">
          Drop SketchUp <code>.dae</code>, <code>.glb</code>, or <code>.skp</code>{" "}
          here
        </p>
        <p className="mt-1 text-[11px] text-slate-600">
          Prefer FIN-… / ADDON-… names (helper
          {layout === "dropzone_first" ? " below" : " above"}). Human-readable
          names (e.g. &quot;Bravada Dining Booth.glb&quot;) open Map &amp;
          Auto-Rename — the file is never discarded. Identical byte re-uploads
          are blocked; a changed model becomes the next revision (v2, v3…).
        </p>
        <label className="mt-4 inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-slate-50 px-4 py-2 text-[11px] font-semibold text-slate-800 hover:bg-slate-100">
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
          Choose file
          <input
            type="file"
            accept=".dae,.glb,.skp,model/gltf-binary,model/vnd.collada+xml"
            className="hidden"
            data-testid="cad-file-input"
            disabled={busy}
            onChange={(e) => void handleFiles(e.target.files)}
          />
        </label>
        {busy ? (
          <button
            type="button"
            data-testid="cad-upload-cancel"
            onClick={cancelUpload}
            className="ml-2 mt-4 inline-flex items-center gap-2 rounded-lg border border-rose-300 bg-rose-50 px-4 py-2 text-[11px] font-semibold text-rose-900 hover:bg-rose-100"
          >
            Cancel Upload
          </button>
        ) : null}
        {uploadStatus ? (
          <p
            className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-left text-[11px] text-slate-800"
            data-testid="cad-upload-status"
            role="status"
            aria-live="polite"
          >
            {uploadStatus}
            {progress != null ? ` · ${progress}%` : ""}
          </p>
        ) : progress != null ? (
          <p className="mt-2 text-[11px] text-slate-600">Uploading… {progress}%</p>
        ) : (
          <p
            className="mt-3 text-[11px] text-slate-500"
            data-testid="cad-upload-status-idle"
          >
            No file selected yet — drop or choose a .dae / .glb to see parsing &amp; staging status here.
          </p>
        )}
        {error && !pendingSmartFile ? (
          <div
            className="mx-auto mt-3 max-w-xl rounded-lg border border-rose-200 bg-rose-50 p-3 text-left text-[11px] text-rose-900"
            data-testid="cad-upload-error"
          >
            <p className="font-semibold">{error}</p>
            {examples?.length ? (
              <ul className="mt-2 list-disc space-y-0.5 pl-4">
                {examples.map((ex) => (
                  <li key={ex}>
                    <code>{ex}</code>
                  </li>
                ))}
              </ul>
            ) : (
              <ul className="mt-2 list-disc space-y-0.5 pl-4 text-rose-800">
                {VALID_FILENAME_EXAMPLES.slice(0, 3).map((ex) => (
                  <li key={ex}>
                    <code>{ex}</code>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
        {pendingSmartFile ? (
          <SmartCadRenamePanel
            file={pendingSmartFile}
            busy={busy}
            onCancel={() => {
              setPendingSmartFile(null);
              setUploadStatus("Smart rename cancelled — file released");
            }}
            onConfirm={onSmartRenameConfirm}
          />
        ) : null}
      </section>
  );

  const reviewQueue = (
      <section
        className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
        data-testid="cad-staged-review-queue"
      >
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Staged 3D &amp; BOM Review
            </h3>
            <p className="text-[11px] text-slate-600">
              Approve Visuals promotes .glb / .usdz / renders for Sync This Item.
              Approve Cut List / BOM unlocks the aluminum tube recipe for Katana
              MRP. Each action is undoable in Activity Log.
            </p>
          </div>
          <button
            type="button"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
            onClick={() => void refreshQueue()}
            data-testid="cad-queue-refresh"
          >
            {isRefreshing ? (
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
            ) : null}
            Refresh
          </button>
        </div>

        {initialLoading ? (
          <p className="mt-4 flex items-center gap-2 text-xs text-slate-600">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading staged revisions…
          </p>
        ) : revisions.length === 0 ? (
          <p
            className="mt-4 rounded-lg border border-slate-200 bg-slate-50 px-3 py-4 text-xs text-slate-600"
            data-testid="cad-queue-empty"
          >
            No staged CAD revisions yet. Drop a correctly named .dae / .glb to begin.
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-slate-100">
            {revisions.map((rev) => (
              <li
                key={rev.id}
                className="flex flex-wrap items-start justify-between gap-3 py-3"
                data-testid={`cad-revision-row-${rev.canonicalSku}-v${rev.revision}`}
              >
                <div className="min-w-0 space-y-1">
                  <p className="text-xs font-semibold text-slate-900">
                    {rev.canonicalSku}{" "}
                    <span className="font-medium text-slate-500">v{rev.revision}</span>
                    <span className="ml-2 rounded border border-slate-200 px-1.5 py-px text-[10px] uppercase text-slate-600">
                      {rev.assetKind}
                    </span>
                  </p>
                  <p className="truncate text-[11px] text-slate-600">{rev.sourceFilename}</p>
                  <p className="text-[10px] text-slate-500">
                    Visuals: {rev.visualStatus}
                    {rev.approvedVisualsBy ? ` · ${rev.approvedVisualsBy}` : ""} · BOM:{" "}
                    {rev.bomStatus}
                    {rev.approvedBomBy ? ` · ${rev.approvedBomBy}` : ""}
                  </p>
                  {rev.bomStale ? (
                    <p
                      className="inline-flex items-center gap-1.5 text-[11px] font-medium text-rose-800"
                      data-testid={`cad-bom-stale-${rev.id}`}
                    >
                      <span className="rounded border border-rose-300 bg-rose-50 px-1.5 py-px text-[10px] font-bold uppercase tracking-wide text-rose-950">
                        bom_stale
                      </span>
                      Stale BOM
                      {rev.bomStaleReason ? ` — ${rev.bomStaleReason}` : ""}
                      . Re-verify CAD geometry after dimension change.
                    </p>
                  ) : null}
                  {rev.bomDigest ? (
                    <p className="truncate font-mono text-[10px] text-slate-400">
                      bom_digest {rev.bomDigest.slice(0, 12)}…
                    </p>
                  ) : null}
                  {rev.dimMismatchSummary ? (
                    <p className="text-[11px] text-amber-800">{rev.dimMismatchSummary}</p>
                  ) : null}
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    data-testid={`cad-approve-visuals-${rev.id}`}
                    disabled={busy || rev.visualStatus !== "pending" || !rev.glbUrl}
                    onClick={() => void onApproveVisuals(rev.id)}
                    className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-[11px] font-semibold text-emerald-900 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Approve Visuals
                  </button>
                  {!rev.glbUrl ? (
                    <span
                      className="self-center text-[10px] text-amber-800"
                      data-testid={`cad-needs-glb-${rev.id}`}
                    >
                      Needs .glb for visuals
                    </span>
                  ) : null}
                  <button
                    type="button"
                    data-testid={`cad-approve-bom-${rev.id}`}
                    disabled={
                      busy ||
                      rev.bomStatus !== "pending" ||
                      !rev.bomDigest ||
                      !rev.extractedBomJson ||
                      Object.keys(rev.extractedBomJson).length === 0
                    }
                    onClick={() => void onApproveBom(rev.id, rev.bomDigest)}
                    className="rounded-lg border border-sky-300 bg-sky-50 px-3 py-1.5 text-[11px] font-semibold text-sky-900 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Approve Cut List / BOM
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
  );

  return (
    <div
      className="space-y-6"
      data-testid="cad-intake-studio"
      data-layout={layout}
    >
      <header className="space-y-1">
        <h2 className="text-base font-semibold text-slate-900">SketchUp Upload &amp; BOM</h2>
        <p className="max-w-3xl text-xs text-slate-600">
          {layout === "dropzone_first"
            ? "Drop the .dae / .glb first when the filename is already correct, then confirm naming and approve Visuals and Cut List / BOM independently."
            : "Set Collection, Piece Type, and Width × Depth, drop the .dae / .glb, then approve Visuals and Cut List / BOM independently."}{" "}
          Hub prices are never changed by CAD upload or approval.
        </p>
      </header>

      {layout === "dropzone_first" ? (
        <>
          {dropzone}
          {filenameHelper}
        </>
      ) : (
        <>
          {filenameHelper}
          {dropzone}
        </>
      )}
      {reviewQueue}
    </div>
  );
}

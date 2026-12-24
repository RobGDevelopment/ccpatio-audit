"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Box,
  CheckCircle2,
  FileText,
  Image as ImageIcon,
  Layers,
  Loader2,
  Smartphone,
  Sparkles,
  UploadCloud,
  X,
} from "lucide-react";
import {
  classifyObjBundleFiles,
  convertSizeToInches,
  getFileAcceptFilter,
  getUnitScaleToMeters,
  inspectObjAndMtlText,
  validateFileAgainstSelection,
  validateReadinessChecklist,
  type CatalogDimensionHint,
  type ImageFormatChoice,
  type InferredLengthUnit,
  type Model3DFormatChoice,
  type ObjInspectionReport,
  type SignatureCheckResult,
  type UploadAssetCategory,
} from "@/lib/upload-intake/intake-inspector-pure";
import {
  compileObjBundleOnWorkstation,
  inspectImageOnWorkstation,
  optimizeImageOnWorkstation,
  type WorkstationImageReport,
} from "@/lib/upload-intake/workstation-asset-optimizer";

export interface GuidedUploadResult {
  category: UploadAssetCategory;
  primaryFile: File;
  sourceFiles?: File[];
  imageFormat?: ImageFormatChoice;
  model3dFormat?: Model3DFormatChoice;
  objReport?: ObjInspectionReport | null;
  imageReport?: WorkstationImageReport | null;
}

export interface GuidedAssetUploadModalProps {
  open: boolean;
  onClose: () => void;
  productLabel?: string;
  productCode?: string;
  catalogDimensions?: CatalogDimensionHint;
  initialCategory?: UploadAssetCategory;
  initialModel3dFormat?: Model3DFormatChoice;
  initialImageFormat?: ImageFormatChoice;
  onConfirmUpload: (result: GuidedUploadResult) => Promise<void> | void;
}

type WizardStep = 1 | 2 | 3;

const categoryCards: Array<{
  id: UploadAssetCategory;
  title: string;
  subtitle: string;
  icon: "image" | "model3d" | "phoneAr" | "specDoc";
}> = [
  {
    id: "product_image",
    title: "Product or Lifestyle Image",
    subtitle: "High-resolution showroom photo, transparent cutout, or web-optimized image.",
    icon: "image",
  },
  {
    id: "studio_3d_model",
    title: "3D Studio Model (.obj or Interactive 3D)",
    subtitle: "Source .obj mesh bundle with .mtl and textures, or a pre-packaged Interactive 3D Model.",
    icon: "model3d",
  },
  {
    id: "phone_ar_preview",
    title: "Phone AR Preview File",
    subtitle: "Mobile augmented reality preview package for viewing furniture at true scale on phones.",
    icon: "phoneAr",
  },
  {
    id: "spec_document",
    title: "Product Spec / Care Sheet",
    subtitle: "Customer-ready PDF specification sheet, dimension drawing, or care guide.",
    icon: "specDoc",
  },
];

const imageFormatCards: Array<{
  id: ImageFormatChoice;
  title: string;
  subtitle: string;
}> = [
  {
    id: "jpeg_photo",
    title: "Lifestyle / Studio Photo (JPEG)",
    subtitle: "Best for full-scene showroom shots and studio photography with solid backgrounds.",
  },
  {
    id: "transparent_png",
    title: "Transparent Cutout (PNG)",
    subtitle: "Best for isolated furniture silhouettes with real transparent backgrounds.",
  },
  {
    id: "webp_optimized",
    title: "Web-Optimized Image (WebP)",
    subtitle: "Modern lightweight web image supporting both photos and transparent cutouts.",
  },
];

const modelFormatCards: Array<{
  id: Model3DFormatChoice;
  title: string;
  subtitle: string;
}> = [
  {
    id: "obj_source_bundle",
    title: "Source 3D Mesh (.obj + optional .mtl & texture maps)",
    subtitle: "Drop .obj, .mtl, and texture image maps together — normalized on this machine before upload.",
  },
  {
    id: "ready_3d_model",
    title: "Pre-Packaged Interactive 3D Model",
    subtitle: "Upload an already packaged, web-ready binary Interactive 3D Model directly.",
  },
];

const unitOptions: Array<{ value: InferredLengthUnit; label: string }> = [
  { value: "inches", label: "Inches (in)" },
  { value: "millimeters", label: "Millimeters (mm)" },
  { value: "centimeters", label: "Centimeters (cm)" },
  { value: "meters", label: "Meters (m)" },
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function renderCategoryIcon(icon: "image" | "model3d" | "phoneAr" | "specDoc") {
  if (icon === "image") return <ImageIcon className="h-5 w-5" />;
  if (icon === "model3d") return <Box className="h-5 w-5" />;
  if (icon === "phoneAr") return <Smartphone className="h-5 w-5" />;
  return <FileText className="h-5 w-5" />;
}

export default function GuidedAssetUploadModal({
  open,
  onClose,
  productLabel,
  productCode,
  catalogDimensions,
  initialCategory,
  initialModel3dFormat = "obj_source_bundle",
  initialImageFormat = "jpeg_photo",
  onConfirmUpload,
}: GuidedAssetUploadModalProps) {
  const [step, setStep] = useState<WizardStep>(initialCategory ? 2 : 1);
  const [category, setCategory] = useState<UploadAssetCategory>(
    initialCategory ?? "studio_3d_model",
  );
  const [imageFormat, setImageFormat] = useState<ImageFormatChoice>(initialImageFormat);
  const [model3dFormat, setModel3dFormat] =
    useState<Model3DFormatChoice>(initialModel3dFormat);

  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [signatureCheck, setSignatureCheck] = useState<SignatureCheckResult | null>(null);
  const [objReport, setObjReport] = useState<ObjInspectionReport | null>(null);
  const [imageReport, setImageReport] = useState<WorkstationImageReport | null>(null);

  // Workstation normalization controls for .obj bundles
  const [selectedUnit, setSelectedUnit] = useState<InferredLengthUnit>("inches");
  const [convertZUpToYUp, setConvertZUpToYUp] = useState(false);
  const [centerAndGround, setCenterAndGround] = useState(true);

  const [confirmations, setConfirmations] = useState<Record<string, boolean>>({});
  const [scanning, setScanning] = useState(false);
  const [optimizingImage, setOptimizingImage] = useState(false);
  const [optimizationNote, setOptimizationNote] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [progressStage, setProgressStage] = useState<string>("");
  const [progressPct, setProgressPct] = useState<number>(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Reset wizard state whenever modal opens
  useEffect(() => {
    if (!open) return;
    setCategory(initialCategory ?? "studio_3d_model");
    setStep(initialCategory ? 2 : 1);
    setImageFormat(initialImageFormat);
    setModel3dFormat(initialModel3dFormat);
    setSelectedFiles([]);
    setSignatureCheck(null);
    setObjReport(null);
    setImageReport(null);
    setSelectedUnit("inches");
    setConvertZUpToYUp(false);
    setCenterAndGround(true);
    setConfirmations({});
    setScanning(false);
    setOptimizingImage(false);
    setOptimizationNote(null);
    setSubmitting(false);
    setProgressStage("");
    setProgressPct(0);
    setErrorMessage(null);
  }, [open, initialCategory, initialImageFormat, initialModel3dFormat]);

  // Close on Escape when idle
  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !submitting) {
        onClose();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, submitting, onClose]);

  const objBundle = useMemo(() => classifyObjBundleFiles(selectedFiles), [selectedFiles]);

  const checklist = useMemo(
    () =>
      validateReadinessChecklist({
        category,
        imageFormat,
        model3dFormat,
        signatureCheck,
        objReport,
        imageReport,
        confirmations,
      }),
    [
      category,
      imageFormat,
      model3dFormat,
      signatureCheck,
      objReport,
      imageReport,
      confirmations,
    ],
  );

  const liveObjInches = useMemo(() => {
    if (!objReport) return null;
    return convertSizeToInches(
      objReport.boundingBox.size,
      getUnitScaleToMeters(selectedUnit),
      convertZUpToYUp,
    );
  }, [objReport, selectedUnit, convertZUpToYUp]);

  if (!open) return null;

  async function inspectFiles(
    files: File[],
    activeCategory: UploadAssetCategory,
    activeImageFormat: ImageFormatChoice,
    activeModel3dFormat: Model3DFormatChoice,
    advanceOnSuccess: boolean,
  ) {
    setErrorMessage(null);
    setOptimizationNote(null);
    setConfirmations({});

    if (files.length === 0) {
      setSelectedFiles([]);
      setSignatureCheck(null);
      setObjReport(null);
      setImageReport(null);
      return;
    }

    setScanning(true);
    try {
      if (activeCategory === "studio_3d_model" && activeModel3dFormat === "obj_source_bundle") {
        const bundle = classifyObjBundleFiles(files);
        setSelectedFiles(files);
        setImageReport(null);

        if (!bundle.objFile) {
          // Check if user dropped a pre-packaged binary 3D file directly
          const probeFile = files[0]!;
          const header = new Uint8Array(await probeFile.slice(0, 65536).arrayBuffer());
          const sig = validateFileAgainstSelection({
            filename: probeFile.name,
            bytes: header,
            category: activeCategory,
            model3dFormat: activeModel3dFormat,
          });
          setSignatureCheck(sig);
          setObjReport(null);
          return;
        }

        const headerBytes = new Uint8Array(
          await bundle.objFile.slice(0, 65536).arrayBuffer(),
        );
        const sig = validateFileAgainstSelection({
          filename: bundle.objFile.name,
          bytes: headerBytes,
          category: activeCategory,
          model3dFormat: activeModel3dFormat,
        });
        setSignatureCheck(sig);

        if (!sig.matchesSelection) {
          setObjReport(null);
          return;
        }

        const objText = await bundle.objFile.text();
        const mtlTexts: Record<string, string> = {};
        for (const mtl of bundle.mtlFiles) {
          mtlTexts[mtl.name] = await mtl.text();
        }
        const report = inspectObjAndMtlText({
          objText,
          mtlTexts,
          providedFileNames: files.map((f) => f.name),
          catalogHint: catalogDimensions,
        });
        setObjReport(report);
        setSelectedUnit(report.inferredUnit === "unknown" ? "inches" : report.inferredUnit);
        setConvertZUpToYUp(report.inferredUpAxis === "Z-up");
        setCenterAndGround(true);
        if (advanceOnSuccess) setStep(3);
        return;
      }

      // Single-file paths (image, pre-packaged 3D, Phone AR, PDF spec)
      const primary = files[0]!;
      setSelectedFiles([primary]);
      setObjReport(null);

      const headerBytes = new Uint8Array(await primary.slice(0, 65536).arrayBuffer());
      const sig = validateFileAgainstSelection({
        filename: primary.name,
        bytes: headerBytes,
        category: activeCategory,
        imageFormat: activeImageFormat,
        model3dFormat: activeModel3dFormat,
      });
      setSignatureCheck(sig);

      if (!sig.matchesSelection) {
        setImageReport(null);
        return;
      }

      if (activeCategory === "product_image") {
        const imgRep = await inspectImageOnWorkstation(primary, {
          checkTransparency: activeImageFormat === "transparent_png",
        });
        setImageReport(imgRep);
      } else {
        setImageReport(null);
      }

      if (advanceOnSuccess) setStep(3);
    } catch (err: unknown) {
      setErrorMessage(
        err instanceof Error ? err.message : "Could not inspect the selected file.",
      );
    } finally {
      setScanning(false);
    }
  }

  function handleIncomingFileList(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    const incoming = Array.from(fileList);
    if (category === "studio_3d_model" && model3dFormat === "obj_source_bundle") {
      // Merge companion files by lowercase filename so operators can drop .obj first, then .mtl + textures
      const merged = new Map<string, File>();
      for (const existing of selectedFiles) {
        merged.set(existing.name.toLowerCase(), existing);
      }
      for (const next of incoming) {
        merged.set(next.name.toLowerCase(), next);
      }
      void inspectFiles(
        Array.from(merged.values()),
        category,
        imageFormat,
        model3dFormat,
        true,
      );
    } else {
      void inspectFiles([incoming[0]!], category, imageFormat, model3dFormat, true);
    }
  }

  async function handleOptimizeOversizedImage() {
    const primary = selectedFiles[0];
    if (!primary || category !== "product_image") return;
    setOptimizingImage(true);
    setErrorMessage(null);
    try {
      // Phase 0b: keep full resolution; only shrink to the 52 MP server limit (no 3200 px cap).
      const optimized = await optimizeImageOnWorkstation(primary, {
        format: imageFormat,
        quality: 0.92,
      });
      setSelectedFiles([optimized.file]);
      const refreshed = await inspectImageOnWorkstation(optimized.file, {
        checkTransparency: imageFormat === "transparent_png",
      });
      setImageReport(refreshed);
      setOptimizationNote(
        `Optimized on this machine: ${formatBytes(optimized.originalBytes)} → ${formatBytes(optimized.optimizedBytes)} (${optimized.width} × ${optimized.height} px).`,
      );
    } catch (err: unknown) {
      setErrorMessage(
        err instanceof Error ? err.message : "Could not optimize image on this machine.",
      );
    } finally {
      setOptimizingImage(false);
    }
  }

  async function handleFinalConfirm() {
    if (!checklist.canProceed || submitting || selectedFiles.length === 0) return;
    setSubmitting(true);
    setErrorMessage(null);
    setProgressStage("Preparing upload…");
    setProgressPct(10);

    try {
      if (category === "studio_3d_model" && model3dFormat === "obj_source_bundle") {
        if (!objBundle.objFile) {
          throw new Error("Please select a .obj source mesh file before uploading.");
        }
        const compiled = await compileObjBundleOnWorkstation({
          objFile: objBundle.objFile,
          mtlFiles: objBundle.mtlFiles,
          textureFiles: objBundle.textureFiles,
          scaleFactor: getUnitScaleToMeters(selectedUnit),
          applyZUpToYUp: convertZUpToYUp,
          centerAndGround,
          outputBasename: productCode || objBundle.objFile.name,
          onProgress: (stage, pct) => {
            setProgressStage(stage);
            setProgressPct(Math.min(80, Math.round(pct * 0.8)));
          },
        });

        setProgressStage("Uploading Interactive 3D Model & archiving source files…");
        setProgressPct(90);

        await onConfirmUpload({
          category,
          primaryFile: compiled.compiledFile,
          sourceFiles: compiled.sourceFiles,
          model3dFormat,
          objReport,
        });

        setProgressStage("Upload complete");
        setProgressPct(100);
        onClose();
        return;
      }

      setProgressStage("Uploading file…");
      setProgressPct(65);
      await onConfirmUpload({
        category,
        primaryFile: selectedFiles[0]!,
        imageFormat: category === "product_image" ? imageFormat : undefined,
        model3dFormat: category === "studio_3d_model" ? model3dFormat : undefined,
        imageReport,
      });
      setProgressStage("Upload complete");
      setProgressPct(100);
      onClose();
    } catch (err: unknown) {
      setErrorMessage(
        err instanceof Error ? err.message : "Upload could not be completed.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  const acceptFilter = getFileAcceptFilter(category, imageFormat, model3dFormat);
  const allowMultiple =
    category === "studio_3d_model" && model3dFormat === "obj_source_bundle";

  const hasCatalogDims = Boolean(
    catalogDimensions &&
      (catalogDimensions.widthInches ||
        catalogDimensions.depthInches ||
        catalogDimensions.heightInches),
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="Guided Asset Upload Wizard"
      data-testid="guided-asset-upload-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 bg-slate-50/80 px-5 py-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50 px-2.5 py-0.5 text-[10px] font-semibold text-sky-900">
                <Sparkles className="h-3 w-3" />
                Guided Upload &amp; Workstation Check
              </span>
              {productCode ? (
                <span className="rounded-md bg-slate-200/80 px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-800">
                  {productCode}
                </span>
              ) : null}
            </div>
            <h2 className="mt-1.5 text-base font-semibold text-slate-900">
              {productLabel ? `Upload Asset for ${productLabel}` : "Guided Asset Upload"}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label="Close upload wizard"
            data-testid="guided-upload-close"
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Stepper */}
        <div className="flex items-center gap-2 border-b border-slate-100 bg-white px-5 py-2.5 text-[11px]">
          {[
            { num: 1 as WizardStep, label: "1. Upload Type" },
            { num: 2 as WizardStep, label: "2. Format & Files" },
            { num: 3 as WizardStep, label: "3. Health Check & Confirm" },
          ].map((s) => {
            const active = step === s.num;
            const completed = step > s.num;
            const clickable =
              !submitting &&
              (s.num === 1 ||
                s.num === 2 ||
                (s.num === 3 &&
                  selectedFiles.length > 0 &&
                  signatureCheck?.matchesSelection));
            return (
              <button
                key={s.num}
                type="button"
                disabled={!clickable}
                onClick={() => clickable && setStep(s.num)}
                data-testid={`guided-upload-step-${s.num}`}
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-semibold transition-colors ${
                  active
                    ? "bg-slate-900 text-white"
                    : completed
                      ? "bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
                      : "bg-slate-100 text-slate-500"
                }`}
              >
                {completed ? <CheckCircle2 className="h-3.5 w-3.5" /> : null}
                {s.label}
              </button>
            );
          })}
        </div>

        {/* Scrollable body */}
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {errorMessage ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
              <span>{errorMessage}</span>
            </div>
          ) : null}

          {/* STEP 1 */}
          {step === 1 ? (
            <div className="space-y-3" data-testid="guided-upload-step1">
              <p className="text-xs text-slate-600">
                Choose the type of asset you are adding so this workstation runs the right
                checks before uploading.
              </p>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {categoryCards.map((card) => {
                  const selected = category === card.id;
                  return (
                    <button
                      key={card.id}
                      type="button"
                      data-testid={`guided-category-${card.id}`}
                      onClick={() => {
                        setCategory(card.id);
                        setSelectedFiles([]);
                        setSignatureCheck(null);
                        setObjReport(null);
                        setImageReport(null);
                        setStep(2);
                      }}
                      className={`flex items-start gap-3 rounded-xl border p-3.5 text-left transition-all ${
                        selected
                          ? "border-slate-900 bg-slate-900 text-white shadow-sm"
                          : "border-slate-200 bg-white text-slate-900 hover:border-slate-400 hover:bg-slate-50"
                      }`}
                    >
                      <span
                        className={`mt-0.5 rounded-lg p-2 ${
                          selected
                            ? "bg-white/15 text-white"
                            : "bg-slate-100 text-slate-700"
                        }`}
                      >
                        {renderCategoryIcon(card.icon)}
                      </span>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold">{card.title}</p>
                        <p
                          className={`mt-1 text-[11px] leading-snug ${
                            selected ? "text-slate-200" : "text-slate-600"
                          }`}
                        >
                          {card.subtitle}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {/* STEP 2 */}
          {step === 2 ? (
            <div className="space-y-4" data-testid="guided-upload-step2">
              {category === "product_image" ? (
                <div className="space-y-2">
                  <p className="text-xs font-semibold text-slate-800">
                    Choose Exact Image Format
                  </p>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {imageFormatCards.map((opt) => {
                      const active = imageFormat === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          data-testid={`guided-image-format-${opt.id}`}
                          onClick={() => {
                            setImageFormat(opt.id);
                            if (selectedFiles.length > 0) {
                              void inspectFiles(
                                selectedFiles,
                                category,
                                opt.id,
                                model3dFormat,
                                false,
                              );
                            }
                          }}
                          className={`rounded-xl border p-3 text-left transition-colors ${
                            active
                              ? "border-slate-900 bg-slate-900 text-white"
                              : "border-slate-200 bg-white text-slate-800 hover:border-slate-400"
                          }`}
                        >
                          <p className="text-xs font-semibold">{opt.title}</p>
                          <p
                            className={`mt-1 text-[10px] leading-snug ${
                              active ? "text-slate-200" : "text-slate-600"
                            }`}
                          >
                            {opt.subtitle}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {category === "studio_3d_model" ? (
                <div className="space-y-2">
                  <p className="text-xs font-semibold text-slate-800">
                    Choose 3D Model Format
                  </p>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {modelFormatCards.map((opt) => {
                      const active = model3dFormat === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          data-testid={`guided-model-format-${opt.id}`}
                          onClick={() => {
                            setModel3dFormat(opt.id);
                            setSelectedFiles([]);
                            setSignatureCheck(null);
                            setObjReport(null);
                          }}
                          className={`rounded-xl border p-3 text-left transition-colors ${
                            active
                              ? "border-slate-900 bg-slate-900 text-white"
                              : "border-slate-200 bg-white text-slate-800 hover:border-slate-400"
                          }`}
                        >
                          <p className="text-xs font-semibold">{opt.title}</p>
                          <p
                            className={`mt-1 text-[10px] leading-snug ${
                              active ? "text-slate-200" : "text-slate-600"
                            }`}
                          >
                            {opt.subtitle}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {/* Dropzone */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragActive(false);
                  handleIncomingFileList(e.dataTransfer.files);
                }}
                onClick={() => fileInputRef.current?.click()}
                data-testid="guided-upload-dropzone"
                className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-8 text-center transition-colors ${
                  dragActive
                    ? "border-sky-500 bg-sky-50/70"
                    : "border-slate-300 bg-slate-50/60 hover:border-slate-500 hover:bg-slate-50"
                }`}
              >
                {scanning ? (
                  <Loader2 className="h-7 w-7 animate-spin text-slate-700" />
                ) : (
                  <UploadCloud className="h-7 w-7 text-slate-700" />
                )}
                <p className="mt-2 text-xs font-semibold text-slate-900">
                  {allowMultiple
                    ? "Drag & drop .obj + .mtl + texture image maps together, or click to browse"
                    : "Drag & drop your file here, or click to browse"}
                </p>
                <p className="mt-1 text-[11px] text-slate-600">
                  {category === "studio_3d_model" && model3dFormat === "obj_source_bundle"
                    ? "Your machine inspects scale, up-axis, materials, and packages an Interactive 3D Model locally."
                    : category === "studio_3d_model"
                      ? "Accepts a pre-packaged Interactive 3D Model."
                      : category === "phone_ar_preview"
                        ? "Accepts a Phone AR Preview File package."
                        : category === "spec_document"
                          ? "Accepts a customer-ready PDF document."
                          : "Magic-byte format check and transparency check run right on this machine."}
                </p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={acceptFilter}
                  multiple={allowMultiple}
                  className="hidden"
                  data-testid="guided-upload-file-input"
                  onChange={(e) => {
                    handleIncomingFileList(e.target.files);
                    e.target.value = "";
                  }}
                />
              </div>

              {/* Signature mismatch alert */}
              {signatureCheck && !signatureCheck.matchesSelection ? (
                <div
                  role="alert"
                  data-testid="guided-upload-mismatch-alert"
                  className="space-y-2 rounded-xl border border-rose-300 bg-rose-50 p-3.5 text-xs text-rose-900"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                    <p className="font-medium">{signatureCheck.mismatchReason}</p>
                  </div>
                  {signatureCheck.suggestedAction ? (
                    <button
                      type="button"
                      onClick={() => {
                        const act = signatureCheck.suggestedAction!;
                        const nextImgFmt = act.imageFormat ?? imageFormat;
                        const nextModelFmt = act.model3dFormat ?? model3dFormat;
                        if (act.imageFormat) setImageFormat(act.imageFormat);
                        if (act.model3dFormat) setModel3dFormat(act.model3dFormat);
                        void inspectFiles(
                          selectedFiles,
                          category,
                          nextImgFmt,
                          nextModelFmt,
                          true,
                        );
                      }}
                      className="rounded-lg bg-rose-900 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-rose-800"
                    >
                      {signatureCheck.suggestedAction.label}
                    </button>
                  ) : null}
                </div>
              ) : null}

              {/* Selected multi-file summary */}
              {selectedFiles.length > 0 ? (
                <div className="rounded-xl border border-slate-200 bg-white p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-800">
                      Selected Files ({selectedFiles.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedFiles([]);
                        setSignatureCheck(null);
                        setObjReport(null);
                        setImageReport(null);
                      }}
                      className="text-[11px] font-semibold text-slate-500 hover:text-slate-900"
                    >
                      Clear
                    </button>
                  </div>
                  <ul className="mt-2 space-y-1 text-[11px] text-slate-700">
                    {selectedFiles.map((f) => (
                      <li
                        key={`${f.name}-${f.size}`}
                        className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-2.5 py-1"
                      >
                        <span className="truncate font-medium">{f.name}</span>
                        <span className="shrink-0 text-slate-500">
                          {formatBytes(f.size)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* STEP 3 */}
          {step === 3 ? (
            <div className="space-y-4" data-testid="guided-upload-step3">
              {/* File Health & Scale Card */}
              <div
                className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4"
                data-testid="guided-upload-health-card"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Layers className="h-4 w-4 text-slate-700" />
                    <h3 className="text-xs font-semibold text-slate-900">
                      Workstation File Health &amp; Scale Scan
                    </h3>
                  </div>
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                    <CheckCircle2 className="h-3 w-3" />
                    Format verified
                  </span>
                </div>

                {/* .obj Telemetry + Auto-Normalize Controls */}
                {category === "studio_3d_model" &&
                model3dFormat === "obj_source_bundle" &&
                objReport ? (
                  <div className="mt-3 space-y-3">
                    <div className="grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
                      <div className="rounded-xl border border-slate-200 bg-white p-2.5">
                        <p className="text-[10px] font-medium text-slate-500">
                          Scaled Size (in)
                        </p>
                        <p className="mt-0.5 font-semibold text-slate-900">
                          {liveObjInches
                            ? `${liveObjInches[0]}" × ${liveObjInches[2]}" × ${liveObjInches[1]}"`
                            : "—"}
                        </p>
                        {hasCatalogDims ? (
                          <p className="mt-0.5 text-[10px] text-slate-500">
                            Catalog: {catalogDimensions?.widthInches ?? "–"}&quot; ×{" "}
                            {catalogDimensions?.depthInches ?? "–"}&quot; ×{" "}
                            {catalogDimensions?.heightInches ?? "–"}&quot;
                          </p>
                        ) : null}
                      </div>
                      <div className="rounded-xl border border-slate-200 bg-white p-2.5">
                        <p className="text-[10px] font-medium text-slate-500">
                          Triangles / Verts
                        </p>
                        <p className="mt-0.5 font-semibold text-slate-900">
                          {objReport.triangleCount.toLocaleString()} tris
                        </p>
                        <p className="mt-0.5 text-[10px] text-slate-500">
                          {objReport.vertexCount.toLocaleString()} verts ·{" "}
                          {objReport.polyBudgetStatus === "optimal"
                            ? "Optimal"
                            : objReport.polyBudgetStatus === "heavy_warning"
                              ? "Heavy"
                              : "Very Heavy"}
                        </p>
                      </div>
                      <div className="rounded-xl border border-slate-200 bg-white p-2.5">
                        <p className="text-[10px] font-medium text-slate-500">
                          UVs &amp; Normals
                        </p>
                        <p className="mt-0.5 font-semibold text-slate-900">
                          {objReport.hasUVs ? "UVs Ready" : "No UVs"}
                        </p>
                        <p className="mt-0.5 text-[10px] text-slate-500">
                          {objReport.hasNormals
                            ? "Normals included"
                            : "Normals auto-generated"}
                        </p>
                      </div>
                      <div className="rounded-xl border border-slate-200 bg-white p-2.5">
                        <p className="text-[10px] font-medium text-slate-500">
                          .mtl &amp; Textures
                        </p>
                        <p className="mt-0.5 font-semibold text-slate-900">
                          {objReport.declaredMtlLibraries.length === 0
                            ? "Untextured mesh"
                            : objReport.missingMtlFiles.length === 0 &&
                                objReport.missingTextureFiles.length === 0
                              ? "All matched"
                              : "Missing files"}
                        </p>
                        <p className="mt-0.5 text-[10px] text-slate-500">
                          {objReport.matchedMtlFiles.length} .mtl ·{" "}
                          {objReport.matchedTextureFiles.length}/
                          {objReport.referencedTextureFiles.length} maps
                        </p>
                      </div>
                    </div>

                    {/* Auto-Normalize Controls */}
                    <div className="rounded-xl border border-slate-200 bg-white p-3">
                      <p className="text-[11px] font-semibold text-slate-900">
                        Workstation Auto-Normalize Controls
                      </p>
                      <div className="mt-2.5 grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <label className="block text-[11px] text-slate-700">
                          <span className="font-medium">Detected Source Unit</span>
                          <select
                            value={selectedUnit}
                            onChange={(e) =>
                              setSelectedUnit(e.target.value as InferredLengthUnit)
                            }
                            data-testid="guided-obj-unit-select"
                            className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-900"
                          >
                            {unitOptions.map((u) => (
                              <option key={u.value} value={u.value}>
                                {u.label}
                              </option>
                            ))}
                          </select>
                        </label>

                        <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2 text-[11px] text-slate-800">
                          <input
                            type="checkbox"
                            checked={convertZUpToYUp}
                            onChange={(e) => setConvertZUpToYUp(e.target.checked)}
                            data-testid="guided-obj-zup-toggle"
                            className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300"
                          />
                          <span>
                            <strong className="block font-semibold">
                              Convert CAD Z-up to Web Y-up
                            </strong>
                            <span className="text-[10px] text-slate-500">
                              Detected: {objReport.inferredUpAxis}
                            </span>
                          </span>
                        </label>

                        <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2 text-[11px] text-slate-800">
                          <input
                            type="checkbox"
                            checked={centerAndGround}
                            onChange={(e) => setCenterAndGround(e.target.checked)}
                            data-testid="guided-obj-ground-toggle"
                            className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300"
                          />
                          <span>
                            <strong className="block font-semibold">
                              Center &amp; Ground on Floor
                            </strong>
                            <span className="text-[10px] text-slate-500">
                              Seats legs cleanly on floor shadow
                            </span>
                          </span>
                        </label>
                      </div>
                    </div>
                  </div>
                ) : null}

                {/* Image Health Summary */}
                {category === "product_image" && imageReport ? (
                  <div className="mt-3 space-y-2.5">
                    <div className="grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
                      <div className="rounded-xl border border-slate-200 bg-white p-2.5">
                        <p className="text-[10px] font-medium text-slate-500">
                          Resolution
                        </p>
                        <p className="mt-0.5 font-semibold text-slate-900">
                          {imageReport.width} × {imageReport.height} px
                        </p>
                        <p className="mt-0.5 text-[10px] text-slate-500">
                          {imageReport.megapixels} MP
                        </p>
                      </div>
                      <div className="rounded-xl border border-slate-200 bg-white p-2.5">
                        <p className="text-[10px] font-medium text-slate-500">File Size</p>
                        <p className="mt-0.5 font-semibold text-slate-900">
                          {formatBytes(imageReport.byteSize)}
                        </p>
                        <p className="mt-0.5 text-[10px] text-slate-500">
                          {imageReport.isOversized ? "Oversized" : "Web friendly"}
                        </p>
                      </div>
                      <div className="rounded-xl border border-slate-200 bg-white p-2.5 sm:col-span-2">
                        <p className="text-[10px] font-medium text-slate-500">
                          Transparency Check
                        </p>
                        <p className="mt-0.5 font-semibold text-slate-900">
                          {imageFormat !== "transparent_png"
                            ? "Not required for this photo format"
                            : imageReport.hasTransparency
                              ? "True transparent cutout verified"
                              : "No transparent pixels detected"}
                        </p>
                        {imageFormat === "transparent_png" &&
                        imageReport.hasTransparency === false ? (
                          <button
                            type="button"
                            onClick={() => setImageFormat("jpeg_photo")}
                            className="mt-1 text-[10px] font-semibold text-sky-800 underline hover:text-sky-950"
                          >
                            Switch to Lifestyle / Studio Photo (JPEG)
                          </button>
                        ) : null}
                      </div>
                    </div>

                    {imageReport.isOversized ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-950">
                        <span>
                          This photo is over the 52 MP / 50 MB upload limit. Shrink it on
                          this machine to fit; smaller photos upload at full resolution.
                        </span>
                        <button
                          type="button"
                          disabled={optimizingImage}
                          onClick={() => void handleOptimizeOversizedImage()}
                          data-testid="guided-optimize-image-btn"
                          className="inline-flex items-center gap-1.5 rounded-lg bg-sky-900 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-sky-800 disabled:opacity-50"
                        >
                          {optimizingImage ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Sparkles className="h-3.5 w-3.5" />
                          )}
                          Optimize oversized image on this machine
                        </button>
                      </div>
                    ) : null}

                    {optimizationNote ? (
                      <p className="text-[11px] font-medium text-emerald-800">
                        {optimizationNote}
                      </p>
                    ) : null}
                  </div>
                ) : null}

                {/* Single-file summary for pre-packaged 3D / Phone AR / Spec PDF */}
                {(category === "phone_ar_preview" ||
                  category === "spec_document" ||
                  (category === "studio_3d_model" &&
                    model3dFormat === "ready_3d_model")) &&
                selectedFiles[0] ? (
                  <div className="mt-3 flex items-center justify-between rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs">
                    <span className="truncate font-semibold text-slate-900">
                      {selectedFiles[0].name}
                    </span>
                    <span className="shrink-0 text-slate-600">
                      {formatBytes(selectedFiles[0].size)}
                    </span>
                  </div>
                ) : null}
              </div>

              {/* Warnings */}
              {checklist.warnings.length > 0 ? (
                <div
                  className="space-y-1.5 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950"
                  data-testid="guided-upload-warnings"
                >
                  {checklist.warnings.map((w) => (
                    <div key={w} className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              ) : null}

              {/* Readiness Confirmations */}
              <div className="space-y-2 rounded-2xl border border-slate-200 bg-white p-4">
                <p className="text-xs font-semibold text-slate-900">
                  Required Readiness Confirmations
                </p>
                <p className="text-[11px] text-slate-600">
                  Check each item below to unlock the upload button.
                </p>
                <div className="mt-2 space-y-2">
                  {checklist.items.map((item) => (
                    <label
                      key={item.id}
                      className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 text-xs text-slate-800 hover:bg-slate-100/70"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(confirmations[item.id])}
                        onChange={(e) =>
                          setConfirmations((prev) => ({
                            ...prev,
                            [item.id]: e.target.checked,
                          }))
                        }
                        data-testid={`guided-check-${item.id}`}
                        className="mt-0.5 h-4 w-4 rounded border-slate-300"
                      />
                      <span className="leading-snug">{item.label}</span>
                    </label>
                  ))}
                </div>
              </div>

              {/* Progress bar when compiling / uploading */}
              {submitting ? (
                <div className="space-y-1.5 rounded-xl border border-sky-200 bg-sky-50 p-3">
                  <div className="flex items-center justify-between text-xs font-semibold text-sky-950">
                    <span className="inline-flex items-center gap-1.5">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      {progressStage || "Processing on this machine…"}
                    </span>
                    <span>{progressPct}%</span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-sky-200">
                    <div
                      className="h-full rounded-full bg-sky-700 transition-all duration-200"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50/80 px-5 py-3">
          <div className="flex items-center gap-2">
            {step > 1 ? (
              <button
                type="button"
                disabled={submitting}
                onClick={() => setStep((prev) => (prev === 3 ? 2 : 1))}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
              >
                Back
              </button>
            ) : null}
            <button
              type="button"
              disabled={submitting}
              onClick={onClose}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
            >
              Cancel
            </button>
          </div>

          <div className="flex items-center gap-2">
            {step === 2 ? (
              <button
                type="button"
                disabled={
                  scanning ||
                  selectedFiles.length === 0 ||
                  !signatureCheck?.matchesSelection
                }
                onClick={() => setStep(3)}
                data-testid="guided-upload-continue"
                className="rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Continue to Health Check
              </button>
            ) : null}

            {step === 3 ? (
              <button
                type="button"
                disabled={!checklist.canProceed || submitting}
                onClick={() => void handleFinalConfirm()}
                data-testid="guided-upload-confirm"
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {submitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <UploadCloud className="h-3.5 w-3.5" />
                )}
                {submitting ? "Processing…" : "Confirm & Upload"}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

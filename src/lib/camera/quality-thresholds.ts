/**
 * Phase 3 camera quality gates, ISO-BMFF HEIC brand sniff, and swatch spec validator.
 * Pure leaf module: safe to import from both client components and server routes.
 */

export type CaptureTarget = "floor_stock" | "gallery_slot" | "swatch";
export type AngleSlot = "front" | "three_quarter" | "detail" | "lifestyle";
export type QualityGateMode = "advisory_only" | "enforce";

export const ANGLE_SLOTS = ["front", "three_quarter", "detail", "lifestyle"] as const;

export const VALID_MATERIAL_CLASSES = [
  "sunbrella",
  "ultraleather",
  "dekton",
  "powder",
  "addon",
] as const;
export type SwatchMaterialClass = (typeof VALID_MATERIAL_CLASSES)[number];

export const PRODUCT_WARN_PIXELS = 12_000_000; // 4032 x 3024 = 12,192,768
export const PRODUCT_FLOOR_ADVISORY = 6_000_000; // "< 6 MP blocks"
export const SWATCH_MACRO_FLOOR = 2_250_000; // 1500 x 1500

const HEIC_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "mif1", "msf1"]);

export interface MobileSwatchSpec {
  displayName: string;
  materialClass: SwatchMaterialClass;
  vendorSku: string | null;
  sampleWidthIn: number;
  sampleHeightIn: number;
  patternMode: "solid" | "repeat";
  repeatWIn: number | null;
  repeatHIn: number | null;
}

export interface QualityEvaluationInput {
  width: number;
  height: number;
  rgba: Uint8ClampedArray | Uint8Array;
  nativeWidth?: number;
  nativeHeight?: number;
  target?: CaptureTarget;
  mode?: QualityGateMode;
}

export interface QualityEvaluationResult {
  laplacianVariance: number;
  p99Edge: number;
  glareRatio: number;
  meanLuma: number;
  nativePixels: number | null;
  belowFloor: boolean;
  belowWarn: boolean;
  warnings: string[];
  elapsedMs: number;
}

export function qualityGateMode(
  env?: Record<string, string | undefined>,
): QualityGateMode {
  const source =
    env ?? (typeof process !== "undefined" && process.env ? process.env : {});
  return source.CAMERA_QUALITY_GATE_MODE?.trim() === "enforce" ? "enforce" : "advisory_only";
}

export function minPixelsFor(target: CaptureTarget, mode: QualityGateMode): number {
  if (target === "swatch") return SWATCH_MACRO_FLOOR;
  return mode === "enforce" ? PRODUCT_WARN_PIXELS : PRODUCT_FLOOR_ADVISORY;
}

/** ISO-BMFF HEIC/HEIF brand sniff (bytes 4..11). */
export function detectHeicBrand(header: Uint8Array): boolean {
  if (header.byteLength < 12) return false;
  const box = String.fromCharCode(header[4], header[5], header[6], header[7]);
  if (box !== "ftyp") return false;
  const brand = String.fromCharCode(header[8], header[9], header[10], header[11]).toLowerCase();
  return HEIC_BRANDS.has(brand);
}

/**
 * Single-pass downsample image quality check (blur, glare, exposure, resolution advisory).
 * Uses a 256-bin histogram for O(N) p99 edge calculation so 512 px frames run well under 150 ms.
 */
export function evaluateDownsampledQuality(
  input: QualityEvaluationInput,
): QualityEvaluationResult {
  const start = typeof performance !== "undefined" ? performance.now() : Date.now();
  const width = Math.max(0, Math.floor(input.width));
  const height = Math.max(0, Math.floor(input.height));
  const pixelCount = width * height;
  const luma = new Float32Array(pixelCount);

  let sumLuma = 0;
  let glareCount = 0;

  for (let i = 0; i < pixelCount; i += 1) {
    const o = i * 4;
    const r = input.rgba[o] ?? 0;
    const g = input.rgba[o + 1] ?? 0;
    const b = input.rgba[o + 2] ?? 0;
    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    luma[i] = y;
    sumLuma += y;
    if (y >= 248) glareCount += 1;
  }

  const meanLuma = pixelCount > 0 ? sumLuma / pixelCount : 0;
  const glareRatio = pixelCount > 0 ? glareCount / pixelCount : 0;

  // 4-neighbor Laplacian variance + O(N) 256-bin histogram for p99 edge magnitude
  const edgeHist = new Uint32Array(256);
  let lapSum = 0;
  let lapSqSum = 0;
  let interiorCount = 0;

  if (width >= 3 && height >= 3) {
    for (let y = 1; y < height - 1; y += 1) {
      const row = y * width;
      for (let x = 1; x < width - 1; x += 1) {
        const idx = row + x;
        const lap =
          luma[idx - 1] + luma[idx + 1] + luma[idx - width] + luma[idx + width] - 4 * luma[idx];
        lapSum += lap;
        lapSqSum += lap * lap;
        const absClamped = Math.min(255, Math.max(0, Math.round(Math.abs(lap))));
        edgeHist[absClamped] += 1;
        interiorCount += 1;
      }
    }
  }

  const lapMean = interiorCount > 0 ? lapSum / interiorCount : 0;
  const laplacianVariance =
    interiorCount > 0 ? Math.max(0, lapSqSum / interiorCount - lapMean * lapMean) : 0;

  let p99Edge = 0;
  if (interiorCount > 0) {
    const thresholdRank = Math.floor(interiorCount * 0.99);
    let cumulative = 0;
    for (let bin = 0; bin < 256; bin += 1) {
      cumulative += edgeHist[bin];
      if (cumulative >= thresholdRank) {
        p99Edge = bin;
        break;
      }
    }
  }

  const nativePixels =
    typeof input.nativeWidth === "number" &&
    typeof input.nativeHeight === "number" &&
    input.nativeWidth > 0 &&
    input.nativeHeight > 0
      ? Math.floor(input.nativeWidth) * Math.floor(input.nativeHeight)
      : null;

  const target = input.target ?? "gallery_slot";
  const mode = input.mode ?? "advisory_only";
  const floor = minPixelsFor(target, mode);
  const belowFloor = nativePixels !== null ? nativePixels < floor : false;
  const belowWarn =
    nativePixels !== null && target !== "swatch" && nativePixels < PRODUCT_WARN_PIXELS;

  const warnings: string[] = [];
  if (belowFloor && nativePixels !== null) {
    warnings.push(
      `This photo is ${(nativePixels / 1_000_000).toFixed(1)} MP, below the ${(floor / 1_000_000).toFixed(1)} MP minimum. Take a higher-resolution photo.`,
    );
  } else if (belowWarn && nativePixels !== null) {
    warnings.push(
      `This photo is ${(nativePixels / 1_000_000).toFixed(1)} MP, below the recommended 12 MP. You can still upload it, or reshoot closer for sharper detail.`,
    );
  }
  if (interiorCount > 0 && laplacianVariance < 65) {
    warnings.push("This photo may be slightly blurry. Hold steady and tap to focus before shooting.");
  }
  if (glareRatio > 0.08) {
    warnings.push("Strong glare detected. Step slightly aside or soften the direct light.");
  }
  if (pixelCount > 0 && meanLuma < 45) {
    warnings.push("This photo looks dark. Move to brighter light or avoid deep shadows.");
  } else if (pixelCount > 0 && meanLuma > 220) {
    warnings.push("This photo looks overexposed. Shade the piece or step back from direct sun.");
  }

  const end = typeof performance !== "undefined" ? performance.now() : Date.now();
  return {
    laplacianVariance,
    p99Edge,
    glareRatio,
    meanLuma,
    nativePixels,
    belowFloor,
    belowWarn,
    warnings,
    elapsedMs: Math.max(0, end - start),
  };
}

export function validateSwatchSpec(
  raw: Record<string, unknown> | Partial<MobileSwatchSpec> | null | undefined,
): { ok: true; value: MobileSwatchSpec } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "Enter the swatch details before uploading." };
  }

  const displayName = typeof raw.displayName === "string" ? raw.displayName.trim() : "";
  if (displayName.length < 1 || displayName.length > 120) {
    return { ok: false, error: "Enter a display name between 1 and 120 characters." };
  }

  const materialClass = typeof raw.materialClass === "string" ? raw.materialClass.trim() : "";
  if (!(VALID_MATERIAL_CLASSES as readonly string[]).includes(materialClass)) {
    return { ok: false, error: "Choose a valid material type." };
  }

  const rawVendorSku =
    typeof raw.vendorSku === "string" ? raw.vendorSku.trim() : raw.vendorSku == null ? "" : null;
  if (rawVendorSku === null || rawVendorSku.length > 64) {
    return { ok: false, error: "Vendor code must be 64 characters or fewer." };
  }
  const vendorSku = rawVendorSku.length > 0 ? rawVendorSku : null;

  const sampleWidthIn = Number(raw.sampleWidthIn);
  const sampleHeightIn = Number(raw.sampleHeightIn);
  if (
    !Number.isFinite(sampleWidthIn) ||
    sampleWidthIn <= 0 ||
    sampleWidthIn > 120 ||
    !Number.isFinite(sampleHeightIn) ||
    sampleHeightIn <= 0 ||
    sampleHeightIn > 120
  ) {
    return { ok: false, error: "Enter sample width and height between 0.1 and 120 inches." };
  }

  const patternMode = raw.patternMode === "repeat" ? "repeat" : raw.patternMode === "solid" ? "solid" : null;
  if (!patternMode) {
    return { ok: false, error: "Choose solid color or repeating pattern." };
  }

  let repeatWIn: number | null = null;
  let repeatHIn: number | null = null;
  if (patternMode === "repeat") {
    const rw = Number(raw.repeatWIn);
    const rh = Number(raw.repeatHIn);
    if (!Number.isFinite(rw) || rw <= 0 || rw > 120 || !Number.isFinite(rh) || rh <= 0 || rh > 120) {
      return {
        ok: false,
        error: "Enter repeat width and height between 0.1 and 120 inches for repeating patterns.",
      };
    }
    repeatWIn = rw;
    repeatHIn = rh;
  }

  return {
    ok: true,
    value: {
      displayName,
      materialClass: materialClass as SwatchMaterialClass,
      vendorSku,
      sampleWidthIn,
      sampleHeightIn,
      patternMode,
      repeatWIn,
      repeatHIn,
    },
  };
}

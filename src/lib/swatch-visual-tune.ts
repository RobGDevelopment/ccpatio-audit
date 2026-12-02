/**
 * Pure helpers for right-panel swatch visual fine-tuning.
 * Canvas bake lives in the client panel; this module stays DOM-free for Vitest.
 */

export type SwatchTuneAdjustments = {
  /** Exposure / brightness offset. Range −100…100; 0 = unchanged. */
  brightness: number;
  /** Contrast offset. Range −100…100; 0 = unchanged. */
  contrast: number;
  /** Saturation offset. Range −100…100; 0 = unchanged. */
  saturation: number;
  /** Warmth / white-balance. Range −100…100; positive = warmer. */
  warmth: number;
  /** Subtle texture clarity / sharpen amount. Range 0…100. */
  clarity: number;
  /** Coarse rotation in 90° steps (0 | 90 | 180 | 270). */
  rotation90: 0 | 90 | 180 | 270;
  /** Fine leveling angle in degrees. Range −15…15. */
  fineAngleDeg: number;
};

export const DEFAULT_SWATCH_TUNE: SwatchTuneAdjustments = {
  brightness: 0,
  contrast: 0,
  saturation: 0,
  warmth: 0,
  clarity: 0,
  rotation90: 0,
  fineAngleDeg: 0,
};

export const SWATCH_TUNE_LIMITS = {
  brightness: { min: -100, max: 100 },
  contrast: { min: -100, max: 100 },
  saturation: { min: -100, max: 100 },
  warmth: { min: -100, max: 100 },
  clarity: { min: 0, max: 100 },
  fineAngleDeg: { min: -15, max: 15 },
} as const;

export function clampTuneValue(
  key: keyof typeof SWATCH_TUNE_LIMITS,
  value: number,
): number {
  const { min, max } = SWATCH_TUNE_LIMITS[key];
  if (!Number.isFinite(value)) return 0;
  return Math.max(min, Math.min(max, value));
}

export function normalizeSwatchTune(
  partial: Partial<SwatchTuneAdjustments> | null | undefined,
): SwatchTuneAdjustments {
  const base = { ...DEFAULT_SWATCH_TUNE, ...(partial ?? {}) };
  const rot = ((Math.round(Number(base.rotation90) / 90) % 4) + 4) % 4;
  return {
    brightness: clampTuneValue("brightness", Number(base.brightness)),
    contrast: clampTuneValue("contrast", Number(base.contrast)),
    saturation: clampTuneValue("saturation", Number(base.saturation)),
    warmth: clampTuneValue("warmth", Number(base.warmth)),
    clarity: clampTuneValue("clarity", Number(base.clarity)),
    rotation90: (rot * 90) as 0 | 90 | 180 | 270,
    fineAngleDeg: clampTuneValue("fineAngleDeg", Number(base.fineAngleDeg)),
  };
}

export function resetSwatchTune(): SwatchTuneAdjustments {
  return { ...DEFAULT_SWATCH_TUNE };
}

export function hasSwatchTuneAdjustments(tune: SwatchTuneAdjustments): boolean {
  const n = normalizeSwatchTune(tune);
  return (
    n.brightness !== 0 ||
    n.contrast !== 0 ||
    n.saturation !== 0 ||
    n.warmth !== 0 ||
    n.clarity !== 0 ||
    n.rotation90 !== 0 ||
    n.fineAngleDeg !== 0
  );
}

/** Total rotation applied when baking (90° steps + fine level). */
export function totalRotationDeg(tune: SwatchTuneAdjustments): number {
  const n = normalizeSwatchTune(tune);
  return n.rotation90 + n.fineAngleDeg;
}

/**
 * CSS `filter` string for live preview. Clarity/sharpen is approximated with
 * contrast bump — the baked canvas path applies a real unsharp-mask pass.
 */
export function swatchTuneCssFilter(tune: SwatchTuneAdjustments): string {
  const n = normalizeSwatchTune(tune);
  const brightness = 1 + n.brightness / 100;
  const contrast = 1 + n.contrast / 100 + n.clarity / 400;
  const satur = 1 + n.saturation / 100;
  // Warmth approximated via sepia + hue-rotate (subtle).
  const sepia = Math.max(0, n.warmth) / 400;
  const hue = n.warmth < 0 ? n.warmth * 0.15 : n.warmth * 0.08;
  return [
    `brightness(${brightness.toFixed(3)})`,
    `contrast(${contrast.toFixed(3)})`,
    `saturate(${satur.toFixed(3)})`,
    `sepia(${sepia.toFixed(3)})`,
    `hue-rotate(${hue.toFixed(2)}deg)`,
  ].join(" ");
}

export function nextRotation90(
  current: 0 | 90 | 180 | 270,
): 0 | 90 | 180 | 270 {
  return (((current / 90 + 1) % 4) * 90) as 0 | 90 | 180 | 270;
}

/** Supported operator upload types for Update Swatch Image. */
export const SWATCH_IMAGE_ACCEPT =
  "image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp";

export const SWATCH_SUPPORTED_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

export const SWATCH_SUPPORTED_EXT = /\.(jpe?g|png|webp)$/i;

export function isSupportedSwatchImageFile(file: File | null | undefined): boolean {
  if (!file || !file.size || file.size <= 0) return false;
  if (SWATCH_SUPPORTED_MIME.has(file.type)) return true;
  return SWATCH_SUPPORTED_EXT.test(file.name);
}

/**
 * Stack-wide replace summary shown on the fail-safe "Are you sure?" step.
 * Pure copy helper — no mode/ledger flips implied.
 */
export function swatchReplacePropagationSummary(input: {
  sku: string;
  slot: "thumb" | "texture_2k" | "poster";
  kind: "finish_swatch" | "product_3d";
}): string[] {
  if (input.kind === "product_3d" || input.slot === "poster") {
    return [
      `Hub listing poster for ${input.sku}`,
      "3D / catalog studio product previews (cache revalidated)",
      "Linked WooCommerce listing image uses cache-busted URL on next sync/push (no ledger/mode flips)",
    ];
  }
  const slotLabel = input.slot === "thumb" ? "swatch_thumb_url" : "texture_2k_url";
  return [
    `Hub SSOT finish assets for ${input.sku} (${slotLabel} + companion swatch_url audit fields)`,
    "3D / catalog / studio finish previews referencing this finish (showroom media revalidated)",
    "Linked WooCommerce swatch/listing assets pick up cache-busted URLs on next push/pull (no DOWNSTREAM_MUTATIONS / ledger mode flips)",
  ];
}

export type SwatchImageDataLike = {
  data: Uint8ClampedArray;
  width: number;
  height: number;
};

/**
 * Apply pixel-level adjustments to ImageData-like buffers (brightness/contrast/sat/warmth).
 * Clarity is a light midtone contrast push. DOM-free so Vitest (node) can exercise it.
 */
export function applyTuneToImageData(
  data: SwatchImageDataLike,
  tune: SwatchTuneAdjustments,
): SwatchImageDataLike {
  const n = normalizeSwatchTune(tune);
  const out: SwatchImageDataLike = {
    data: new Uint8ClampedArray(data.data),
    width: data.width,
    height: data.height,
  };
  const px = out.data;
  const bOff = n.brightness * 2.55;
  const cFactor = (259 * (n.contrast + 255)) / (255 * (259 - n.contrast));
  const sFactor = 1 + n.saturation / 100;
  const warm = n.warmth / 100;

  for (let i = 0; i < px.length; i += 4) {
    let r = px[i]!;
    let g = px[i + 1]!;
    let b = px[i + 2]!;

    // Brightness
    r += bOff;
    g += bOff;
    b += bOff;

    // Contrast
    r = cFactor * (r - 128) + 128;
    g = cFactor * (g - 128) + 128;
    b = cFactor * (b - 128) + 128;

    // Saturation (luma-preserving)
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    r = luma + (r - luma) * sFactor;
    g = luma + (g - luma) * sFactor;
    b = luma + (b - luma) * sFactor;

    // Warmth: push R/B oppositely
    r += warm * 25;
    b -= warm * 25;

    // Clarity: mild midtone contrast
    if (n.clarity > 0) {
      const mid = (r + g + b) / 3;
      const push = ((mid - 128) * n.clarity) / 400;
      r += push;
      g += push;
      b += push;
    }

    px[i] = Math.max(0, Math.min(255, Math.round(r)));
    px[i + 1] = Math.max(0, Math.min(255, Math.round(g)));
    px[i + 2] = Math.max(0, Math.min(255, Math.round(b)));
  }
  return out;
}

/** MIME + extension for baked output — prefer JPEG for photo swatches, keep PNG when source is PNG. */
export function bakeOutputMime(sourceName: string, sourceType?: string): {
  mime: "image/jpeg" | "image/png" | "image/webp";
  ext: "jpg" | "png" | "webp";
  quality: number;
} {
  const lower = (sourceType || sourceName).toLowerCase();
  if (lower.includes("png") || lower.endsWith(".png")) {
    return { mime: "image/png", ext: "png", quality: 0.92 };
  }
  if (lower.includes("webp") || lower.endsWith(".webp")) {
    return { mime: "image/webp", ext: "webp", quality: 0.92 };
  }
  return { mime: "image/jpeg", ext: "jpg", quality: 0.92 };
}

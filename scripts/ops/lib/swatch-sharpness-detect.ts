/**
 * Strike J â€” high-frequency sharpness / anti-synthetic-wave detector for finish swatches.
 *
 * Real studio photos always carry a sensor/texture noise floor in their *smooth* regions.
 * Procedural placeholders (diagonal sine waves, stripe overlays with vignette glow, radial
 * gradients) are noise-free: their per-block Laplacian energy collapses toward zero while the
 * 32Ã—32 block-mean luminance still varies smoothly (low-frequency structure).
 *
 * Input is a tightly packed 3-channel RGB buffer (`rgb.length >= w * h * 3`).
 * Pure CPU, no I/O â€” safe to unit test with synthetic buffers.
 */

export type SwatchSharpnessMetrics = {
  /** Mean |Laplacian| over the whole frame (luma, 0-255 scale). */
  lapMean: number;
  /** 10th percentile of per-block mean |Laplacian| â€” the noise floor of the smoothest areas. */
  noiseFloorP10: number;
  /** Median of per-block mean |Laplacian|. */
  noiseFloorP50: number;
  /** Std-dev of the 24Ã—24 block-mean luma grid (low-frequency structure). */
  lowFreqStd: number;
  /** Ratio of mean |gradient| to mean |Laplacian| (â‰ˆ1 for smooth ramps, â‰¥2 for noisy photos). */
  gradToLapRatio: number;
  /** Strength of a single dominant diagonal/axial sinusoid in the block-mean grid (0..1). */
  waveDominance: number;
  /** max/min directional gradient energy over 0/45/90/135 degrees (stripes >> 2, grain ~1). */
  anisotropy: number;
};

export type SwatchSharpnessKind =
  | "synthetic_wave"
  | "synthetic_gradient"
  | "noise_free_pattern";

export type SwatchSharpnessResult = {
  flagged: boolean;
  kind?: SwatchSharpnessKind;
  reason?: string;
  /** True when the frame is a genuinely flat solid (no structure, no noise) â€” placeholder only. */
  flatSolid: boolean;
  metrics: SwatchSharpnessMetrics;
};

const BLOCK = 16;
const GRID = 24;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(p * (sorted.length - 1))));
  return sorted[idx]!;
}

function toLuma(rgb: Buffer, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  for (let i = 0, j = 0; i < w * h; i++, j += 3) {
    out[i] = 0.2126 * rgb[j]! + 0.7152 * rgb[j + 1]! + 0.0722 * rgb[j + 2]!;
  }
  return out;
}

/** Strength (0..1) of the strongest single 2-D Fourier component of the block-mean grid. */
function dominantWaveStrength(grid: Float64Array, n: number): number {
  let mean = 0;
  for (const v of grid) mean += v;
  mean /= grid.length;
  let total = 0;
  for (const v of grid) total += (v - mean) ** 2;
  if (total < 1e-6) return 0;
  let best = 0;
  // Low spatial frequencies only (1..5 cycles per frame) â€” a procedural wave or ramp.
  for (let ky = 0; ky <= 5; ky++) {
    for (let kx = -5; kx <= 5; kx++) {
      if (ky === 0 && kx <= 0) continue;
      let re = 0;
      let im = 0;
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          const ang = (2 * Math.PI * (kx * x + ky * y)) / n;
          const v = grid[y * n + x]! - mean;
          re += v * Math.cos(ang);
          im -= v * Math.sin(ang);
        }
      }
      // Parseval share of this conjugate pair.
      const energy = (2 * (re * re + im * im)) / (n * n);
      if (energy > best) best = energy;
    }
  }
  return Math.min(1, best / total);
}

export function measureSwatchSharpness(
  rgb: Buffer,
  w: number,
  h: number,
): SwatchSharpnessMetrics {
  const luma = toLuma(rgb, w, h);
  const blocksX = Math.max(1, Math.floor(w / BLOCK));
  const blocksY = Math.max(1, Math.floor(h / BLOCK));
  const blockLap: number[] = [];
  let lapSum = 0;
  let gradSum = 0;
  let count = 0;
  let gx = 0;
  let gy = 0;
  let gd1 = 0;
  let gd2 = 0;

  for (let by = 0; by < blocksY; by++) {
    for (let bx = 0; bx < blocksX; bx++) {
      let bl = 0;
      let bc = 0;
      const y0 = Math.max(1, by * BLOCK);
      const y1 = Math.min(h - 1, (by + 1) * BLOCK);
      const x0 = Math.max(1, bx * BLOCK);
      const x1 = Math.min(w - 1, (bx + 1) * BLOCK);
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = y * w + x;
          const lap = Math.abs(
            4 * luma[i]! - luma[i - 1]! - luma[i + 1]! - luma[i - w]! - luma[i + w]!,
          );
          const grad =
            Math.abs(luma[i + 1]! - luma[i - 1]!) + Math.abs(luma[i + w]! - luma[i - w]!);
          gx += Math.abs(luma[i + 1]! - luma[i - 1]!);
          gy += Math.abs(luma[i + w]! - luma[i - w]!);
          gd1 += Math.abs(luma[i + w + 1]! - luma[i - w - 1]!);
          gd2 += Math.abs(luma[i + w - 1]! - luma[i - w + 1]!);
          bl += lap;
          bc++;
          lapSum += lap;
          gradSum += grad;
          count++;
        }
      }
      if (bc > 0) blockLap.push(bl / bc);
    }
  }
  blockLap.sort((a, b) => a - b);

  const grid = new Float64Array(GRID * GRID);
  for (let gy = 0; gy < GRID; gy++) {
    for (let gx = 0; gx < GRID; gx++) {
      const ya = Math.floor((gy * h) / GRID);
      const yb = Math.max(ya + 1, Math.floor(((gy + 1) * h) / GRID));
      const xa = Math.floor((gx * w) / GRID);
      const xb = Math.max(xa + 1, Math.floor(((gx + 1) * w) / GRID));
      let s = 0;
      let c = 0;
      for (let y = ya; y < yb; y += 2) {
        for (let x = xa; x < xb; x += 2) {
          s += luma[y * w + x]!;
          c++;
        }
      }
      grid[gy * GRID + gx] = c ? s / c : 0;
    }
  }
  let m = 0;
  for (const v of grid) m += v;
  m /= grid.length;
  let v2 = 0;
  for (const v of grid) v2 += (v - m) ** 2;

  const lapMean = count ? lapSum / count : 0;
  return {
    lapMean,
    noiseFloorP10: percentile(blockLap, 0.1),
    noiseFloorP50: percentile(blockLap, 0.5),
    lowFreqStd: Math.sqrt(v2 / grid.length),
    gradToLapRatio: count && lapMean > 1e-6 ? gradSum / count / lapMean : 0,
    waveDominance: dominantWaveStrength(grid, GRID),
    anisotropy: count
      ? Math.max(gx, gy, gd1 / Math.SQRT2, gd2 / Math.SQRT2) /
        Math.max(1e-6, Math.min(gx, gy, gd1 / Math.SQRT2, gd2 / Math.SQRT2))
      : 0,
  };
}

/** Noise-floor ceiling below which a swatch has no photographic grain at all. */
export const SYNTHETIC_NOISE_FLOOR_P10_MAX = 0.35;
/** Block-mean std-dev above which smooth luminance structure counts as a wave / gradient. */
export const SYNTHETIC_LOW_FREQ_STD_MIN = 2.5;
/**
 * Grain-poor ceiling for the vignette / stripe-overlay rule. Calibrated on the live 32-finish set:
 * synthetic Ultraleather overlays sit at lapMean 1.15-1.29 while the faintest real photo with a
 * dominant low-frequency component (Kindle Silk) is 2.18.
 */
export const SMOOTH_PATTERN_LAP_MAX = 1.8;
export const SMOOTH_PATTERN_WAVE_MIN = 0.4;
export const SMOOTH_PATTERN_LOW_STD_MIN = 3;

/**
 * Flags blurry / procedural swatches:
 *  - `synthetic_wave`: noise-free frame with smooth structure dominated by a periodic component.
 *  - `synthetic_gradient`: noise-free frame with a smooth ramp / vignette (radial glow).
 *  - `noise_free_pattern`: structured frame whose Laplacian energy is wave-like (â‰ˆgradient energy)
 *    with no photographic noise (stripe overlays with baked vignette).
 * Genuine flat solids (no structure and no noise) are reported as `flatSolid` but not flagged.
 */
export function detectSyntheticWaveOrGradient(
  rgb: Buffer,
  w: number,
  h: number,
): SwatchSharpnessResult {
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 64 || h < 64 || rgb.length < w * h * 3) {
    const empty: SwatchSharpnessMetrics = {
      lapMean: 0,
      noiseFloorP10: 0,
      noiseFloorP50: 0,
      lowFreqStd: 0,
      gradToLapRatio: 0,
      waveDominance: 0,
      anisotropy: 0,
    };
    return { flagged: false, flatSolid: false, metrics: empty };
  }
  const metrics = measureSwatchSharpness(rgb, w, h);
  const noiseFree = metrics.noiseFloorP10 <= SYNTHETIC_NOISE_FLOOR_P10_MAX;
  const structured = metrics.lowFreqStd >= SYNTHETIC_LOW_FREQ_STD_MIN;
  const flatSolid = noiseFree && !structured && metrics.lapMean < 0.35;

  if (noiseFree && structured) {
    if (metrics.waveDominance >= 0.35) {
      return {
        flagged: true,
        kind: "synthetic_wave",
        flatSolid: false,
        metrics,
        reason: `noise-free wave (noiseP10=${metrics.noiseFloorP10.toFixed(2)}, lowStd=${metrics.lowFreqStd.toFixed(1)}, wave=${metrics.waveDominance.toFixed(2)})`,
      };
    }
    return {
      flagged: true,
      kind: "synthetic_gradient",
      flatSolid: false,
      metrics,
      reason: `noise-free gradient/vignette (noiseP10=${metrics.noiseFloorP10.toFixed(2)}, lowStd=${metrics.lowFreqStd.toFixed(1)})`,
    };
  }
  if (
    metrics.lapMean <= SMOOTH_PATTERN_LAP_MAX &&
    metrics.waveDominance >= SMOOTH_PATTERN_WAVE_MIN &&
    metrics.lowFreqStd >= SMOOTH_PATTERN_LOW_STD_MIN
  ) {
    return {
      flagged: true,
      kind: "noise_free_pattern",
      flatSolid: false,
      metrics,
      reason: `grain-poor vignette/stripe overlay (lap=${metrics.lapMean.toFixed(2)}, wave=${metrics.waveDominance.toFixed(2)}, lowStd=${metrics.lowFreqStd.toFixed(1)})`,
    };
  }
  return { flagged: false, flatSolid, metrics };
}



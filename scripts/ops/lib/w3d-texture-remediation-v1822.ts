/**
 * v1.8.22 texture remediation helpers — bronze luminance lift + Cabana Classic 2D weave synthesis.
 * Pure image math; no network / env / Supabase side effects.
 *
 * Cabana Classic (FAB-CAB-CLA) is rebuilt, not warped:
 *  - 2D weave detail maps (luma ÷ σ≈28px Gaussian lowpass) are cut from clean black and
 *    white interiors of the real Sunbrella source photo — macro lighting divided out in X and Y.
 *  - Each detail map is made toroidally seamless with a phase-aligned minimum-error boundary
 *    cut inside one homogeneous bar (never across a black/white edge).
 *  - Bars are composed at an exact 25% black | 50% white | 25% black duty with ~2px yarn edges.
 *  - No 1D row/column replication, no deskew shears (which zero-fill → black grid lines).
 */
import sharp from "sharp";

export type EdgeMae = { lr: number; tb: number };

export type RgbStats = {
  avgRgb: [number, number, number];
  hsl: { h: number; s: number; l: number };
  edgeMae: EdgeMae;
  width: number;
  height: number;
};

export type StripeMetrics = {
  dutyBlackPct: number;
  phaseDriftPx: number;
  rowLumaVarPct: number;
  periodPx: number;
  skewDeg: number;
};

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const R = r / 255;
  const G = g / 255;
  const B = b / 255;
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case R:
        h = ((G - B) / d + (G < B ? 6 : 0)) / 6;
        break;
      case G:
        h = ((B - R) / d + 2) / 6;
        break;
      default:
        h = ((R - G) / d + 4) / 6;
        break;
    }
  }
  return { h: h * 360, s: s * 100, l: l * 100 };
}

function hue2rgb(p: number, q: number, t: number): number {
  let T = t;
  if (T < 0) T += 1;
  if (T > 1) T -= 1;
  if (T < 1 / 6) return p + (q - p) * 6 * T;
  if (T < 1 / 2) return q;
  if (T < 2 / 3) return p + (q - p) * (2 / 3 - T) * 6;
  return p;
}

export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const H = (((h % 360) + 360) % 360) / 360;
  const S = clamp(s / 100, 0, 1);
  const L = clamp(l / 100, 0, 1);
  if (S === 0) {
    const v = Math.round(L * 255);
    return [v, v, v];
  }
  const q = L < 0.5 ? L * (1 + S) : L + S - L * S;
  const p = 2 * L - q;
  return [
    Math.round(hue2rgb(p, q, H + 1 / 3) * 255),
    Math.round(hue2rgb(p, q, H) * 255),
    Math.round(hue2rgb(p, q, H - 1 / 3) * 255),
  ];
}

export function lumaAt(data: Buffer, i: number): number {
  return 0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!;
}

export function edgeMae(data: Buffer, w: number, h: number): EdgeMae {
  let lr = 0;
  let tb = 0;
  for (let y = 0; y < h; y++) {
    const li = y * w * 3;
    const ri = (y * w + (w - 1)) * 3;
    lr +=
      (Math.abs(data[li]! - data[ri]!) +
        Math.abs(data[li + 1]! - data[ri + 1]!) +
        Math.abs(data[li + 2]! - data[ri + 2]!)) /
      3;
  }
  for (let x = 0; x < w; x++) {
    const ti = x * 3;
    const bi = ((h - 1) * w + x) * 3;
    tb +=
      (Math.abs(data[ti]! - data[bi]!) +
        Math.abs(data[ti + 1]! - data[bi + 1]!) +
        Math.abs(data[ti + 2]! - data[bi + 2]!)) /
      3;
  }
  return { lr: lr / h, tb: tb / w };
}

export function measureRgbStats(data: Buffer, w: number, h: number): RgbStats {
  let sr = 0;
  let sg = 0;
  let sb = 0;
  let n = 0;
  const step = Math.max(1, Math.floor((w * h) / 80_000));
  for (let i = 0; i < w * h; i += step) {
    const o = i * 3;
    sr += data[o]!;
    sg += data[o + 1]!;
    sb += data[o + 2]!;
    n++;
  }
  const avgRgb: [number, number, number] = [sr / n, sg / n, sb / n];
  return {
    avgRgb,
    hsl: rgbToHsl(avgRgb[0], avgRgb[1], avgRgb[2]),
    edgeMae: edgeMae(data, w, h),
    width: w,
    height: h,
  };
}

export async function decodeRgb(buf: Buffer): Promise<{ data: Buffer; w: number; h: number }> {
  const { data, info } = await sharp(buf, { limitInputPixels: false })
    .rotate()
    .removeAlpha()
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, w: info.width, h: info.height };
}

export async function encodeJpegSquare(data: Buffer, size: number, quality = 92): Promise<Buffer> {
  return sharp(data, { raw: { width: size, height: size, channels: 3 } })
    .jpeg({ quality, chromaSubsampling: "4:4:4", mozjpeg: true })
    .toBuffer();
}

/** Soft raised-cosine toroidal wrap that preserves weave grain (narrow band). */
export function softToroidalWrap(rgb: Buffer, size: number, bandFrac = 0.045): Buffer {
  const band = Math.max(4, Math.round(size * bandFrac));
  const f = new Float32Array(size * size * 3);
  for (let i = 0; i < f.length; i++) f[i] = rgb[i]!;
  const raised = (t: number) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(t, 0, 1));

  for (let y = 0; y < size; y++) {
    for (let i = 0; i < band; i++) {
      const keep = raised((i + 0.5) / band);
      for (let c = 0; c < 3; c++) {
        const iL = (y * size + i) * 3 + c;
        const iR = (y * size + (size - 1 - i)) * 3 + c;
        const L = f[iL]!;
        const R = f[iR]!;
        const mean = (L + R) / 2;
        f[iL] = L * keep + mean * (1 - keep);
        f[iR] = R * keep + mean * (1 - keep);
      }
    }
  }
  for (let x = 0; x < size; x++) {
    for (let i = 0; i < band; i++) {
      const keep = raised((i + 0.5) / band);
      for (let c = 0; c < 3; c++) {
        const iT = (i * size + x) * 3 + c;
        const iB = ((size - 1 - i) * size + x) * 3 + c;
        const T = f[iT]!;
        const B = f[iB]!;
        const mean = (T + B) / 2;
        f[iT] = T * keep + mean * (1 - keep);
        f[iB] = B * keep + mean * (1 - keep);
      }
    }
  }
  // Hard lock opposite edges (1px) so MAE collapses without a wide smear.
  for (let y = 0; y < size; y++) {
    for (let c = 0; c < 3; c++) {
      const avg = (f[y * size * 3 + c]! + f[(y * size + size - 1) * 3 + c]!) / 2;
      f[y * size * 3 + c] = avg;
      f[(y * size + size - 1) * 3 + c] = avg;
    }
  }
  for (let x = 0; x < size; x++) {
    for (let c = 0; c < 3; c++) {
      const avg = (f[x * 3 + c]! + f[((size - 1) * size + x) * 3 + c]!) / 2;
      f[x * 3 + c] = avg;
      f[((size - 1) * size + x) * 3 + c] = avg;
    }
  }

  const out = Buffer.alloc(size * size * 3);
  for (let i = 0; i < f.length; i++) out[i] = clamp(Math.round(f[i]!), 0, 255);
  return out;
}

/**
 * Seam-safe periodic wrap for vertical-stripe tiles: 1px hard edge lock only.
 * Wide T↔B cross-fades create horizontal dark bands on white bars — never use them here.
 */
export function seamSafePeriodicWrap(rgb: Buffer, size: number): Buffer {
  const out = Buffer.from(rgb);
  for (let y = 0; y < size; y++) {
    for (let c = 0; c < 3; c++) {
      const avg = Math.round((out[y * size * 3 + c]! + out[(y * size + size - 1) * 3 + c]!) / 2);
      out[y * size * 3 + c] = avg;
      out[(y * size + size - 1) * 3 + c] = avg;
    }
  }
  for (let x = 0; x < size; x++) {
    for (let c = 0; c < 3; c++) {
      const avg = Math.round((out[x * 3 + c]! + out[((size - 1) * size + x) * 3 + c]!) / 2);
      out[x * 3 + c] = avg;
      out[((size - 1) * size + x) * 3 + c] = avg;
    }
  }
  return out;
}

/**
 * Lift oil-rubbed bronze texture-2048 into HSL L≈18–21% while preserving warm H≈28–32°
 * and metallic micro-flake contrast. Target avg RGB roughly 62–70 / 45–52 / 29–35.
 */
export function liftOilRubBronzeLuminance(rgb: Buffer, w: number, h: number): Buffer {
  const before = measureRgbStats(rgb, w, h);
  const targetL = 19.5; // mid of 18–21
  const deltaL = targetL - before.hsl.l;
  const out = Buffer.alloc(rgb.length);

  for (let i = 0; i < w * h; i++) {
    const o = i * 3;
    const hsl = rgbToHsl(rgb[o]!, rgb[o + 1]!, rgb[o + 2]!);
    let hDeg = hsl.h;
    if (hDeg < 20 || hDeg > 45) hDeg = 30;
    else hDeg = hDeg * 0.85 + 30 * 0.15;
    const s = clamp(hsl.s, 18, 42);
    const l = clamp(hsl.l + deltaL, 2, 55);
    const [r, g, b] = hslToRgb(hDeg, s, l);
    out[o] = r;
    out[o + 1] = g;
    out[o + 2] = b;
  }

  const mid = measureRgbStats(out, w, h);
  const target: [number, number, number] = [66, 48.5, 32];
  const gain: [number, number, number] = [
    target[0] / Math.max(1, mid.avgRgb[0]),
    target[1] / Math.max(1, mid.avgRgb[1]),
    target[2] / Math.max(1, mid.avgRgb[2]),
  ];
  for (let i = 0; i < w * h; i++) {
    const o = i * 3;
    out[o] = clamp(Math.round(out[o]! * gain[0]), 0, 255);
    out[o + 1] = clamp(Math.round(out[o + 1]! * gain[1]), 0, 255);
    out[o + 2] = clamp(Math.round(out[o + 2]! * gain[2]), 0, 255);
  }
  if (w === h) return softToroidalWrap(out, w, 0.02);
  return out;
}

export function columnLuma(data: Buffer, w: number, h: number): Float64Array {
  const col = new Float64Array(w);
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let y = 0; y < h; y++) {
      s += lumaAt(data, (y * w + x) * 3);
    }
    col[x] = s / h;
  }
  return col;
}

export function rowMeanLuma(data: Buffer, w: number, h: number): Float64Array {
  const row = new Float64Array(h);
  for (let y = 0; y < h; y++) {
    let s = 0;
    for (let x = 0; x < w; x++) {
      s += lumaAt(data, (y * w + x) * 3);
    }
    row[y] = s / w;
  }
  return row;
}

/** Percent variance of row-mean luminance vs global mean (relative %). */
export function rowLumaVariancePct(data: Buffer, w: number, h: number): number {
  const row = rowMeanLuma(data, w, h);
  let mean = 0;
  for (let i = 0; i < h; i++) mean += row[i]!;
  mean /= h;
  if (mean < 1e-6) return 0;
  let varSum = 0;
  for (let i = 0; i < h; i++) {
    const d = row[i]! - mean;
    varSum += d * d;
  }
  const std = Math.sqrt(varSum / h);
  return (std / mean) * 100;
}

/**
 * Divide out vertical illumination so top/mid/bottom row means converge.
 * Pass 1: wide smooth curve (preserve weave). Pass 2: exact row-mean equalization
 * for residual vignette (safe for vertical stripes — row mean is phase-invariant).
 */
export function flattenVerticalIllumination(data: Buffer, w: number, h: number, smoothRadius = 64): Buffer {
  const applyGainCurve = (src: Buffer, curve: Float64Array): Buffer => {
    let target = 0;
    for (let y = 0; y < h; y++) target += curve[y]!;
    target /= h;
    const out = Buffer.alloc(src.length);
    for (let y = 0; y < h; y++) {
      const gain = target / Math.max(1e-3, curve[y]!);
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 3;
        out[i] = clamp(Math.round(src[i]! * gain), 0, 255);
        out[i + 1] = clamp(Math.round(src[i + 1]! * gain), 0, 255);
        out[i + 2] = clamp(Math.round(src[i + 2]! * gain), 0, 255);
      }
    }
    return out;
  };

  const row = rowMeanLuma(data, w, h);
  const smooth = new Float64Array(h);
  const r = Math.max(8, smoothRadius);
  for (let y = 0; y < h; y++) {
    let s = 0;
    let n = 0;
    for (let k = -r; k <= r; k++) {
      const yy = clamp(y + k, 0, h - 1);
      s += row[yy]!;
      n++;
    }
    smooth[y] = s / n;
  }
  let out = applyGainCurve(data, smooth);
  if (rowLumaVariancePct(out, w, h) > 0.45) {
    out = applyGainCurve(out, rowMeanLuma(out, w, h));
  }
  return out;
}

/** Vertical stripe skew in degrees (positive = clockwise lean of dark/light boundaries). */
export function estimateVerticalStripeSkewDeg(data: Buffer, w: number, h: number): number {
  const gradAt = (x: number, y: number): number =>
    Math.abs(lumaAt(data, (y * w + Math.min(w - 1, x + 1)) * 3) - lumaAt(data, (y * w + Math.max(0, x - 1)) * 3));

  const yMid = Math.floor(h / 2);
  let seedX = Math.floor(w / 2);
  let bestG = -1;
  for (let x = 2; x < w - 2; x++) {
    const g = gradAt(x, yMid);
    if (g > bestG) {
      bestG = g;
      seedX = x;
    }
  }
  if (bestG < 8) return 0;

  const stepY = Math.max(1, Math.floor(h / 96));
  const edges: Array<{ x: number; y: number }> = [{ x: seedX, y: yMid }];
  // Track one edge upward.
  let x = seedX;
  for (let y = yMid - stepY; y >= stepY; y -= stepY) {
    let localBest = x;
    let localG = -1;
    const lo = Math.max(2, x - 16);
    const hi = Math.min(w - 3, x + 16);
    for (let xx = lo; xx <= hi; xx++) {
      const g = gradAt(xx, y);
      if (g > localG) {
        localG = g;
        localBest = xx;
      }
    }
    x = localBest;
    edges.push({ x, y });
  }
  // Track one edge downward.
  x = seedX;
  for (let y = yMid + stepY; y < h - stepY; y += stepY) {
    let localBest = x;
    let localG = -1;
    const lo = Math.max(2, x - 16);
    const hi = Math.min(w - 3, x + 16);
    for (let xx = lo; xx <= hi; xx++) {
      const g = gradAt(xx, y);
      if (g > localG) {
        localG = g;
        localBest = xx;
      }
    }
    x = localBest;
    edges.push({ x, y });
  }

  if (edges.length < 8) return 0;
  const yMean = edges.reduce((s, e) => s + e.y, 0) / edges.length;
  const xMean = edges.reduce((s, e) => s + e.x, 0) / edges.length;
  let num = 0;
  let den = 0;
  for (const e of edges) {
    num += (e.y - yMean) * (e.x - xMean);
    den += (e.y - yMean) * (e.y - yMean);
  }
  if (den < 1e-6) return 0;
  const dxdy = num / den;
  return (Math.atan(dxdy) * 180) / Math.PI;
}

/**
 * Absolute horizontal drift of ONE tracked stripe edge from y≈top to y≈bottom (px).
 * Seeds at mid-image strongest edge, then walks up/down with a local search window
 * so we never jump to a neighboring stripe boundary.
 */
/** Signed horizontal drift of ONE tracked stripe edge (bot − top), px. */
export function measureStripePhaseDriftSignedPx(data: Buffer, w: number, h: number): number {
  const gradAt = (x: number, y: number): number =>
    Math.abs(lumaAt(data, (y * w + Math.min(w - 1, x + 1)) * 3) - lumaAt(data, (y * w + Math.max(0, x - 1)) * 3));

  const yMid = Math.floor(h / 2);
  let seedX = Math.floor(w / 2);
  let bestG = -1;
  for (let x = 2; x < w - 2; x++) {
    const g = gradAt(x, yMid);
    if (g > bestG) {
      bestG = g;
      seedX = x;
    }
  }

  const track = (yStart: number, yEnd: number, step: number): number => {
    let x = seedX;
    for (let y = yStart; step > 0 ? y <= yEnd : y >= yEnd; y += step) {
      let localBest = x;
      let localG = -1;
      const lo = Math.max(2, x - 12);
      const hi = Math.min(w - 3, x + 12);
      for (let xx = lo; xx <= hi; xx++) {
        const g = gradAt(xx, y);
        if (g > localG) {
          localG = g;
          localBest = xx;
        }
      }
      x = localBest;
    }
    return x;
  };

  const yTop = Math.max(1, Math.floor(h * 0.05));
  const yBot = Math.min(h - 2, Math.floor(h * 0.95));
  const topX = track(yMid, yTop, -1);
  const botX = track(yMid, yBot, 1);
  return botX - topX;
}

/** Absolute horizontal drift of ONE tracked stripe edge from y≈top to y≈bottom (px). */
export function measureStripePhaseDriftPx(data: Buffer, w: number, h: number): number {
  return Math.abs(measureStripePhaseDriftSignedPx(data, w, h));
}

function sampleBilinear(data: Buffer, w: number, h: number, x: number, y: number, c: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(w - 1, x0 + 1);
  const y1 = Math.min(h - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  const xa = clamp(x0, 0, w - 1);
  const ya = clamp(y0, 0, h - 1);
  const v00 = data[(ya * w + xa) * 3 + c]!;
  const v10 = data[(ya * w + x1) * 3 + c]!;
  const v01 = data[(y1 * w + xa) * 3 + c]!;
  const v11 = data[(y1 * w + x1) * 3 + c]!;
  return v00 * (1 - fx) * (1 - fy) + v10 * fx * (1 - fy) + v01 * (1 - fx) * fy + v11 * fx * fy;
}

/**
 * Horizontal shear that UNDOES estimateVerticalStripeSkewDeg (pass the measured skew).
 * If edges lean +dx/dy (clockwise), sample from x+tan(skew)·(y−yMid) to straighten.
 */
export function deskewVerticalStripes(data: Buffer, w: number, h: number, skewDeg: number): Buffer {
  if (Math.abs(skewDeg) < 0.05) return Buffer.from(data);
  const dxdy = Math.tan((skewDeg * Math.PI) / 180);
  const out = Buffer.alloc(w * h * 3);
  const yMid = (h - 1) / 2;
  for (let y = 0; y < h; y++) {
    const shift = dxdy * (y - yMid);
    for (let x = 0; x < w; x++) {
      const sx = x + shift;
      const di = (y * w + x) * 3;
      if (sx < 0 || sx > w - 1) {
        out[di] = 0;
        out[di + 1] = 0;
        out[di + 2] = 0;
        continue;
      }
      out[di] = clamp(Math.round(sampleBilinear(data, w, h, sx, y, 0)), 0, 255);
      out[di + 1] = clamp(Math.round(sampleBilinear(data, w, h, sx, y, 1)), 0, 255);
      out[di + 2] = clamp(Math.round(sampleBilinear(data, w, h, sx, y, 2)), 0, 255);
    }
  }
  return out;
}

/** Dual-mode midpoint threshold for bimodal stripe column luma (more stable than Otsu on woven grain). */
export function stripeLumaThreshold(col: Float64Array): number {
  const hist = new Float64Array(256);
  for (let i = 0; i < col.length; i++) {
    hist[clamp(Math.round(col[i]!), 0, 255)]!++;
  }
  // Smooth histogram lightly, then find two strongest peaks in low/high halves.
  const sm = new Float64Array(256);
  for (let i = 0; i < 256; i++) {
    sm[i] =
      (hist[Math.max(0, i - 1)]! + hist[i]! * 2 + hist[Math.min(255, i + 1)]!) / 4;
  }
  let peakLo = 0;
  let peakHi = 255;
  let bestLo = -1;
  let bestHi = -1;
  for (let i = 0; i < 128; i++) {
    if (sm[i]! > bestLo) {
      bestLo = sm[i]!;
      peakLo = i;
    }
  }
  for (let i = 128; i < 256; i++) {
    if (sm[i]! > bestHi) {
      bestHi = sm[i]!;
      peakHi = i;
    }
  }
  if (bestLo < 1 || bestHi < 1) {
    // Fallback: median.
    const sorted = Array.from(col).sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)]!;
  }
  return (peakLo + peakHi) / 2;
}

/** Black bar duty cycle % across one period (or whole width). Target 50 ± 1. */
export function measureDutyBlackPct(data: Buffer, w: number, h: number): number {
  const col = columnLuma(data, w, h);
  const thr = stripeLumaThreshold(col);
  let dark = 0;
  for (let x = 0; x < w; x++) {
    if (col[x]! < thr) dark++;
  }
  return (dark / w) * 100;
}

/** Pass-through resize to 2048² JPEG (no remediation). */
export async function normalizeTexture2048(jpeg: Buffer): Promise<{ jpeg: Buffer; stats: RgbStats }> {
  const { data, w, h } = await decodeRgb(jpeg);
  const stats = measureRgbStats(data, w, h);
  if (w === 2048 && h === 2048) {
    return { jpeg, stats };
  }
  const side = Math.min(w, h);
  const xOff = Math.floor((w - side) / 2);
  const yOff = Math.floor((h - side) / 2);
  const resized = await sharp(jpeg, { limitInputPixels: false })
    .extract({ left: xOff, top: yOff, width: side, height: side })
    .resize(2048, 2048, { kernel: "lanczos3" })
    .jpeg({ quality: 92, chromaSubsampling: "4:4:4", mozjpeg: true })
    .toBuffer();
  const dec = await decodeRgb(resized);
  return { jpeg: resized, stats: measureRgbStats(dec.data, dec.w, dec.h) };
}

/** Render an N×N tiled contact sheet (default 4×4) as JPEG. */
export async function renderNxNTiledContactSheet(
  jpegOrRgb: Buffer,
  opts: { n?: number; cellSize?: number; quality?: number } = {},
): Promise<{ jpeg: Buffer; rgb: Buffer; size: number; rowLumaVarPct: number }> {
  const n = opts.n ?? 4;
  const cell = opts.cellSize ?? 512;
  let rgb: Buffer;
  let srcW: number;
  let srcH: number;
  // Accept either JPEG or raw 2048².
  if (jpegOrRgb.length === 2048 * 2048 * 3) {
    rgb = jpegOrRgb;
    srcW = 2048;
    srcH = 2048;
  } else {
    const dec = await decodeRgb(jpegOrRgb);
    rgb = dec.data;
    srcW = dec.w;
    srcH = dec.h;
  }
  const cellRgb =
    srcW === cell && srcH === cell
      ? rgb
      : await sharp(rgb, { raw: { width: srcW, height: srcH, channels: 3 } })
          .resize(cell, cell, { kernel: "lanczos3" })
          .raw()
          .toBuffer();

  const size = cell * n;
  const out = Buffer.alloc(size * size * 3);
  for (let ty = 0; ty < n; ty++) {
    for (let tx = 0; tx < n; tx++) {
      for (let y = 0; y < cell; y++) {
        for (let x = 0; x < cell; x++) {
          const si = (y * cell + x) * 3;
          const di = ((ty * cell + y) * size + (tx * cell + x)) * 3;
          out[di] = cellRgb[si]!;
          out[di + 1] = cellRgb[si + 1]!;
          out[di + 2] = cellRgb[si + 2]!;
        }
      }
    }
  }
  const rowVar = rowLumaVariancePct(out, size, size);
  const jpeg = await sharp(out, { raw: { width: size, height: size, channels: 3 } })
    .jpeg({ quality: opts.quality ?? 90, chromaSubsampling: "4:4:4", mozjpeg: true })
    .toBuffer();
  return { jpeg, rgb: out, size, rowLumaVarPct: rowVar };
}

/** Assert gates used by dry-run / unit tests for striped fabrics. */
export function assertStripeGates(
  stripe: StripeMetrics,
  opts: { requireDuty50?: boolean; maxRowVarPct?: number; maxDriftPx?: number } = {},
): { ok: boolean; failures: string[] } {
  const failures: string[] = [];
  const maxRow = opts.maxRowVarPct ?? 0.5;
  const maxDrift = opts.maxDriftPx ?? 0.5;
  if (stripe.rowLumaVarPct > maxRow) {
    failures.push(`rowLumaVarPct ${stripe.rowLumaVarPct.toFixed(3)}% > ${maxRow}%`);
  }
  if (stripe.phaseDriftPx > maxDrift) {
    failures.push(`phaseDriftPx ${stripe.phaseDriftPx.toFixed(3)} > ${maxDrift}`);
  }
  if (opts.requireDuty50) {
    if (Math.abs(stripe.dutyBlackPct - 50) > 1.0) {
      failures.push(`dutyBlackPct ${stripe.dutyBlackPct.toFixed(2)}% not within 50±1`);
    }
  }
  return { ok: failures.length === 0, failures };
}

// ---------------------------------------------------------------------------
// Cabana Classic — 2D woven-canvas synthesis
// ---------------------------------------------------------------------------

/** Single-channel float image (row-major). */
export type Plane = { w: number; h: number; data: Float32Array };

export type Rect = { x: number; y: number; w: number; h: number };

function reflectIndex(i: number, n: number): number {
  if (n <= 1) return 0;
  let k = i;
  while (k < 0 || k >= n) {
    if (k < 0) k = -k - 1;
    if (k >= n) k = 2 * n - k - 1;
  }
  return k;
}

function boxesForGauss(sigma: number, n: number): number[] {
  const wIdeal = Math.sqrt((12 * sigma * sigma) / n + 1);
  let wl = Math.floor(wIdeal);
  if (wl % 2 === 0) wl--;
  const wu = wl + 2;
  const mIdeal = (12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4);
  const m = Math.round(mIdeal);
  const sizes: number[] = [];
  for (let i = 0; i < n; i++) sizes.push(i < m ? wl : wu);
  return sizes;
}

function boxBlurH(src: Float32Array, dst: Float32Array, w: number, h: number, r: number): void {
  const norm = 1 / (2 * r + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let acc = 0;
    for (let k = -r; k <= r; k++) acc += src[row + reflectIndex(k, w)]!;
    for (let x = 0; x < w; x++) {
      dst[row + x] = acc * norm;
      acc += src[row + reflectIndex(x + r + 1, w)]! - src[row + reflectIndex(x - r, w)]!;
    }
  }
}

function boxBlurV(src: Float32Array, dst: Float32Array, w: number, h: number, r: number): void {
  const norm = 1 / (2 * r + 1);
  for (let x = 0; x < w; x++) {
    let acc = 0;
    for (let k = -r; k <= r; k++) acc += src[reflectIndex(k, h) * w + x]!;
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = acc * norm;
      acc += src[reflectIndex(y + r + 1, h) * w + x]! - src[reflectIndex(y - r, h) * w + x]!;
    }
  }
}

/** 2D Gaussian (3-pass box approximation, reflected edges). O(n) regardless of sigma. */
export function gaussianBlurPlane(p: Plane, sigma: number): Plane {
  const boxes = boxesForGauss(sigma, 3);
  let a = Float32Array.from(p.data);
  let b = new Float32Array(a.length);
  for (const size of boxes) {
    boxBlurH(a, b, p.w, p.h, (size - 1) / 2);
    [a, b] = [b, a];
  }
  for (const size of boxes) {
    boxBlurV(a, b, p.w, p.h, (size - 1) / 2);
    [a, b] = [b, a];
  }
  return { w: p.w, h: p.h, data: a };
}

function planeMean(p: Plane): number {
  let s = 0;
  for (let i = 0; i < p.data.length; i++) s += p.data[i]!;
  return s / p.data.length;
}

function planeStd(p: Plane): number {
  const m = planeMean(p);
  let s = 0;
  for (let i = 0; i < p.data.length; i++) {
    const d = p.data[i]! - m;
    s += d * d;
  }
  return Math.sqrt(s / p.data.length);
}

/**
 * Illumination-flattened 2D weave detail map: luma ÷ Gaussian lowpass (σ px).
 * Result has mean 1 and is flat in X and Y at macro scale; only yarn structure remains.
 */
export function extractWeaveDetail(rgb: Buffer, imgW: number, rect: Rect, sigma = 28): Plane {
  const L = new Float32Array(rect.w * rect.h);
  for (let y = 0; y < rect.h; y++) {
    for (let x = 0; x < rect.w; x++) {
      L[y * rect.w + x] = lumaAt(rgb, ((rect.y + y) * imgW + (rect.x + x)) * 3);
    }
  }
  const low = gaussianBlurPlane({ w: rect.w, h: rect.h, data: L }, sigma);
  const D = new Float32Array(L.length);
  for (let i = 0; i < L.length; i++) D[i] = clamp(L[i]! / Math.max(1, low.data[i]!), 0.2, 3);
  const out: Plane = { w: rect.w, h: rect.h, data: D };
  const m = planeMean(out);
  for (let i = 0; i < D.length; i++) D[i] = D[i]! / m;
  return out;
}

function transposePlane(p: Plane): Plane {
  const d = new Float32Array(p.data.length);
  for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) d[x * p.h + y] = p.data[y * p.w + x]!;
  return { w: p.h, h: p.w, data: d };
}

/**
 * Make the plane periodic in X with period P using a DP minimum-error boundary cut
 * through the overlap [0,B) vs its continuation [P,P+B), with a 2px feather.
 * Output width = P. out(P-1)→out(0) continues the source pixel-for-pixel.
 */
function seamX(p: Plane, P: number, band: number): Plane {
  const { w, h } = p;
  if (P + band > w) throw new Error(`seamX: need width ${P + band}, have ${w}`);
  const lo = 1;
  const hi = band - 2;
  const cols = hi - lo + 1;
  const E = new Float64Array(h * cols);
  const err = (y: number, i: number): number => {
    const a = p.data[y * w + i]!;
    const c = p.data[y * w + P + i]!;
    // 3-tap vertical error window for a smoother cut.
    let s = (a - c) * (a - c);
    if (y > 0) {
      const a2 = p.data[(y - 1) * w + i]!;
      const c2 = p.data[(y - 1) * w + P + i]!;
      s += 0.5 * (a2 - c2) * (a2 - c2);
    }
    return s;
  };
  for (let y = 0; y < h; y++) {
    for (let k = 0; k < cols; k++) {
      const e = err(y, lo + k);
      if (y === 0) {
        E[k] = e;
        continue;
      }
      let m = E[(y - 1) * cols + k]!;
      if (k > 0) m = Math.min(m, E[(y - 1) * cols + k - 1]!);
      if (k < cols - 1) m = Math.min(m, E[(y - 1) * cols + k + 1]!);
      E[y * cols + k] = e + m;
    }
  }
  const cut = new Int32Array(h);
  let kBest = 0;
  for (let k = 1; k < cols; k++) if (E[(h - 1) * cols + k]! < E[(h - 1) * cols + kBest]!) kBest = k;
  cut[h - 1] = lo + kBest;
  for (let y = h - 2; y >= 0; y--) {
    const kPrev = cut[y + 1]! - lo;
    let kb = kPrev;
    for (const k of [kPrev - 1, kPrev + 1]) {
      if (k >= 0 && k < cols && E[y * cols + k]! < E[y * cols + kb]!) kb = k;
    }
    cut[y] = lo + kb;
  }
  const out = new Float32Array(P * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < P; x++) {
      const a = p.data[y * w + x]!;
      if (x >= band) {
        out[y * P + x] = a;
        continue;
      }
      const c = p.data[y * w + P + x]!;
      const wA = clamp((x - (cut[y]! - 1)) / 2, 0, 1);
      out[y * P + x] = wA * a + (1 - wA) * c;
    }
  }
  return { w: P, h, data: out };
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  return (
    0.5 *
    (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t)
  );
}


type Vec2 = { x: number; y: number };

/**
 * Weave lattice basis from the 2D autocorrelation of a detail map: a1 ≈ the horizontal
 * thread repeat, a2 ≈ the staggered/vertical repeat. Sub-pixel by parabolic peak fit.
 */
export function estimateWeaveLattice(p: Plane): { a1: Vec2; a2: Vec2 } {
  const { w, h } = p;
  const m = planeMean(p);
  const mg = 24;
  const ac = (dx: number, dy: number): number => {
    let s = 0;
    let n = 0;
    for (let y = mg; y < h - mg; y += 3) {
      for (let x = mg; x < w - mg; x += 3) {
        s += (p.data[y * w + x]! - m) * (p.data[(y + dy) * w + x + dx]! - m);
        n++;
      }
    }
    return s / n;
  };
  const peak = (xs: [number, number], ys: [number, number], exclude?: Vec2): Vec2 => {
    let bx = xs[0];
    let by = ys[0];
    let bv = -Infinity;
    for (let dy = ys[0]; dy <= ys[1]; dy++) {
      for (let dx = xs[0]; dx <= xs[1]; dx++) {
        if (dx * dx + dy * dy < 16) continue; // skip the zero-lag lobe (adjacent-pixel smoothness)
        if (exclude && Math.abs(dx - exclude.x) <= 2 && Math.abs(dy - exclude.y) <= 2) continue;
        const v = ac(dx, dy);
        if (v > bv) {
          bv = v;
          bx = dx;
          by = dy;
        }
      }
    }
    const sub = (vm: number, v0: number, vp: number) => {
      const den = vm - 2 * v0 + vp;
      return Math.abs(den) > 1e-12 ? clamp((0.5 * (vm - vp)) / den, -0.5, 0.5) : 0;
    };
    return { x: bx + sub(ac(bx - 1, by), bv, ac(bx + 1, by)), y: by + sub(ac(bx, by - 1), bv, ac(bx, by + 1)) };
  };
  // Shortest repeat first, then the shortest one not parallel to it.
  const a1 = peak([-14, 14], [0, 14]);
  let a2 = peak([-14, 14], [0, 22], a1);
  const cross = Math.abs(a1.x * a2.y - a1.y * a2.x);
  if (cross < 20) a2 = peak([-14, 14], [4, 22], a1);
  // Centred-lattice reduction: if (a2 ± a1)/2 is itself a strong repeat, the cell is half as big.
  const acAt = (v: Vec2) => ac(Math.round(v.x), Math.round(v.y));
  const v2 = acAt(a2);
  for (const sgn of [1, -1]) {
    const hv = { x: (a2.x + sgn * a1.x) / 2, y: (a2.y + sgn * a1.y) / 2 };
    if (Math.abs(hv.x) < 1 && Math.abs(hv.y) < 1) continue;
    const r = peak([Math.round(hv.x) - 1, Math.round(hv.x) + 1], [Math.round(hv.y) - 1, Math.round(hv.y) + 1]);
    if (acAt(r) > 0.6 * v2 && Math.abs(a1.x * r.y - a1.y * r.x) > 20) {
      a2 = r.y < 0 ? { x: -r.x, y: -r.y } : r;
      break;
    }
  }
  return { a1, a2 };
}

function sampleBicubic(p: Plane, y: number, x: number, periodicRows: boolean): number {
  const { w, h } = p;
  const x1 = Math.floor(x);
  const y1 = Math.floor(y);
  const tx = x - x1;
  const ty = y - y1;
  const row = (yy: number) => (periodicRows ? ((yy % h) + h) % h : clamp(yy, 0, h - 1));
  const col = (xx: number) => clamp(xx, 0, w - 1);
  const r: number[] = [];
  for (let k = -1; k <= 2; k++) {
    const ro = row(y1 + k) * w;
    r.push(
      catmullRom(p.data[ro + col(x1 - 1)]!, p.data[ro + col(x1)]!, p.data[ro + col(x1 + 1)]!, p.data[ro + col(x1 + 2)]!, tx),
    );
  }
  return catmullRom(r[0]!, r[1]!, r[2]!, r[3]!, ty);
}

/** Robust matching plane: log detail (bright fleck outliers compressed), lightly blurred. */
function matchPlane(p: Plane): Plane {
  const d = new Float32Array(p.data.length);
  for (let i = 0; i < d.length; i++) d[i] = Math.log(clamp(p.data[i]!, 0.3, 3));
  return gaussianBlurPlane({ w: p.w, h: p.h, data: d }, 0.8);
}

/** |Σ (v−mean)·e^{−2πi f·r}| over a subsampled grid (single DFT bin at an arbitrary frequency). */
function dftMag(p: Plane, fx: number, fy: number, mean: number, stride = 2): number {
  let re = 0;
  let im = 0;
  for (let y = 0; y < p.h; y += stride) {
    for (let x = 0; x < p.w; x += stride) {
      const v = p.data[y * p.w + x]! - mean;
      const a = -2 * Math.PI * (fx * x + fy * y);
      re += v * Math.cos(a);
      im += v * Math.sin(a);
    }
  }
  return Math.hypot(re, im);
}

/** Refine a spectral peak near (fx, fy) by local search then parabolic fit. */
function refinePeak(p: Plane, f0: Vec2, mean: number): { f: Vec2; mag: number } {
  let best = { f: f0, mag: dftMag(p, f0.x, f0.y, mean) };
  for (const step of [0.002, 0.0005, 0.000125]) {
    let improved = true;
    while (improved) {
      improved = false;
      for (const [dx, dy] of [[step, 0], [-step, 0], [0, step], [0, -step]] as const) {
        const c = { x: best.f.x + dx, y: best.f.y + dy };
        const m = dftMag(p, c.x, c.y, mean);
        if (m > best.mag) {
          best = { f: c, mag: m };
          improved = true;
        }
      }
    }
  }
  return best;
}

/**
 * Two strongest weave frequencies forming a unimodular basis of the reciprocal lattice
 * (so every harmonic of the weave is an integer combination of them).
 */
export function dominantWeaveFrequencies(p: Plane): { f1: Vec2; f2: Vec2; mags: [number, number] } {
  const { a1, a2 } = estimateWeaveLattice(p);
  const det = a1.x * a2.y - a1.y * a2.x;
  const b1 = { x: a2.y / det, y: -a2.x / det };
  const b2 = { x: -a1.y / det, y: a1.x / det };
  const mean = planeMean(p);
  const cands: Array<{ k: [number, number]; f: Vec2; mag: number }> = (
    [
      [1, 0],
      [0, 1],
      [1, 1],
      [1, -1],
    ] as Array<[number, number]>
  ).map((k) => {
    const f0 = { x: k[0] * b1.x + k[1] * b2.x, y: k[0] * b1.y + k[1] * b2.y };
    const r = refinePeak(p, f0, mean);
    return { k, f: r.f, mag: r.mag };
  });
  let best: { i: number; j: number; score: number } = { i: 0, j: 1, score: -1 };
  for (let i = 0; i < cands.length; i++) {
    for (let j = i + 1; j < cands.length; j++) {
      const d = cands[i]!.k[0] * cands[j]!.k[1] - cands[i]!.k[1] * cands[j]!.k[0];
      if (Math.abs(d) !== 1) continue;
      const score = Math.min(cands[i]!.mag, cands[j]!.mag);
      if (score > best.score) best = { i, j, score };
    }
  }
  return { f1: cands[best.i]!.f, f2: cands[best.j]!.f, mags: [cands[best.i]!.mag, cands[best.j]!.mag] };
}

/**
 * Lattice rectification: demodulate the two weave frequencies at commensurate TARGET
 * frequencies (an integer number of cycles per tile period in X and Y), read the local
 * thread phase (Gaussian σ px), unwrap it, solve the 2×2 system for the displacement u(r)
 * from the ideal lattice, and resample D(r + u(r)). Output: crop of size outW × outH whose
 * weave is phase-locked to the tile periods — so repeats meet thread-for-thread.
 */
export function rectifyWeaveLattice(
  p: Plane,
  period: { x: number; y: number },
  outW: number,
  outH: number,
  sigma = 12,
): { plane: Plane; maxShift: number; f1: Vec2; f2: Vec2; t1: Vec2; t2: Vec2 } {
  const mp = matchPlane(p);
  const { f1, f2 } = dominantWeaveFrequencies(mp);
  const tgt = (f: Vec2): Vec2 => ({ x: Math.round(f.x * period.x) / period.x, y: Math.round(f.y * period.y) / period.y });
  const t1 = tgt(f1);
  const t2 = tgt(f2);
  const { w, h } = mp;
  const mean = planeMean(mp);
  const phaseOf = (t: Vec2): Float32Array => {
    const re = new Float32Array(w * h);
    const im = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const v = mp.data[y * w + x]! - mean;
        const a = -2 * Math.PI * (t.x * x + t.y * y);
        re[y * w + x] = v * Math.cos(a);
        im[y * w + x] = v * Math.sin(a);
      }
    }
    const wrap = (d: number) => d - 2 * Math.PI * Math.round(d / (2 * Math.PI));
    const phaseAt = (sg: number): Float32Array => {
      const R = gaussianBlurPlane({ w, h, data: re }, sg).data;
      const I = gaussianBlurPlane({ w, h, data: im }, sg).data;
      const ph = new Float32Array(w * h);
      for (let i = 0; i < ph.length; i++) ph[i] = Math.atan2(I[i]!, R[i]!);
      return ph;
    };
    // Coarse (σ = 3·sigma) phase is very smooth: unwrap it (centre column, then rows outward).
    const pc = phaseAt(sigma * 3);
    const cu = new Float32Array(w * h);
    const cx = w >> 1;
    const cy = h >> 1;
    cu[cy * w + cx] = pc[cy * w + cx]!;
    for (let y = cy + 1; y < h; y++) cu[y * w + cx] = cu[(y - 1) * w + cx]! + wrap(pc[y * w + cx]! - pc[(y - 1) * w + cx]!);
    for (let y = cy - 1; y >= 0; y--) cu[y * w + cx] = cu[(y + 1) * w + cx]! + wrap(pc[y * w + cx]! - pc[(y + 1) * w + cx]!);
    for (let y = 0; y < h; y++) {
      for (let x = cx + 1; x < w; x++) cu[y * w + x] = cu[y * w + x - 1]! + wrap(pc[y * w + x]! - pc[y * w + x - 1]!);
      for (let x = cx - 1; x >= 0; x--) cu[y * w + x] = cu[y * w + x + 1]! + wrap(pc[y * w + x]! - pc[y * w + x + 1]!);
    }
    // Fine phase = unwrapped coarse + wrapped fine residual (cannot slip a cycle).
    const pf = phaseAt(sigma);
    const out = new Float32Array(w * h);
    for (let i = 0; i < out.length; i++) out[i] = cu[i]! + wrap(pf[i]! - cu[i]!);
    return out;
  };
  const p1 = phaseOf(t1);
  const p2 = phaseOf(t2);
  const ci = (h >> 1) * w + (w >> 1);
  const det = t1.x * t2.y - t1.y * t2.x;
  const ux = new Float32Array(w * h);
  const uy = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const r1 = -(p1[i]! - p1[ci]!) / (2 * Math.PI);
    const r2 = -(p2[i]! - p2[ci]!) / (2 * Math.PI);
    ux[i] = (r1 * t2.y - t1.y * r2) / det;
    uy[i] = (t1.x * r2 - r1 * t2.x) / det;
  }
  // Centre the output crop; sample D(s + u(s)).
  const ox = Math.floor((w - outW) / 2);
  const oy = Math.floor((h - outH) / 2);
  if (ox < 0 || oy < 0) throw new Error(`rectify: patch ${w}x${h} smaller than ${outW}x${outH}`);
  const data = new Float32Array(outW * outH);
  let maxShift = 0;
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const i = (y + oy) * w + (x + ox);
      maxShift = Math.max(maxShift, Math.hypot(ux[i]!, uy[i]!));
      data[y * outW + x] = sampleBicubic(p, y + oy + uy[i]!, x + ox + ux[i]!, false);
    }
  }
  return { plane: { w: outW, h: outH, data }, maxShift, f1, f2, t1, t2 };
}

/**
 * Toroidally seamless detail tile from a homogeneous weave patch, thread-aligned in 2D.
 *  1. Rectify the weave onto an ideal lattice commensurate with (Px, outH) — repeats then
 *     meet thread-for-thread in X and Y.
 *  2. X: DP min-error cut over the overlap band at Px (absorbs yarn-level irregularity).
 *  3. Y: same on the transposed X-periodic tile (periodic rows keep X seamless).
 */
export function makeSeamlessTile(
  p: Plane,
  opts: { band?: number; outH: number; edge?: number },
): {
  tile: Plane;
  periodX: number;
  periodY: number;
  maxShift: number;
  freqs: { f1: Vec2; f2: Vec2; t1: Vec2; t2: Vec2 };
} {
  const band = opts.band ?? 32;
  const edge = opts.edge ?? 24; // rectification margin each side (|u| + LPF edge effects)
  const Px = p.w - 2 * edge - band;
  const Py = opts.outH;
  if (p.h - 2 * edge < Py + band) throw new Error(`patch too short for Py=${Py}`);
  const rect = rectifyWeaveLattice(p, { x: Px, y: Py }, Px + band, Py + band);
  if (rect.maxShift > edge - 4) throw new Error(`rectify shift ${rect.maxShift.toFixed(1)}px exceeds margin`);
  const tx = seamX(rect.plane, Px, band);
  const tT = transposePlane(tx);
  const ty = transposePlane(seamX(tT, Py, band));
  const tile = ty;
  const m = planeMean(tile);
  for (let i = 0; i < tile.data.length; i++) tile.data[i] = tile.data[i]! / m;
  return { tile, periodX: Px, periodY: Py, maxShift: rect.maxShift, freqs: { f1: rect.f1, f2: rect.f2, t1: rect.t1, t2: rect.t2 } };
}

/** Longest dark and light column runs (stripe bars) in a source photo. */
export function findStripeBars(rgb: Buffer, w: number, h: number): { dark: { start: number; len: number }; light: { start: number; len: number } } {
  const col = columnLuma(rgb, w, h);
  const thr = stripeLumaThreshold(col);
  let dark = { start: 0, len: 0 };
  let light = { start: 0, len: 0 };
  let x = 0;
  while (x < w) {
    const isDark = col[x]! < thr;
    let len = 1;
    while (x + len < w && col[x + len]! < thr === isDark) len++;
    if (isDark && len > dark.len) dark = { start: x, len };
    if (!isDark && len > light.len) light = { start: x, len };
    x += len;
  }
  return { dark, light };
}

export const CABANA_SIZE = 2048;
export const CABANA_BLACK_RGB: readonly [number, number, number] = [34, 36, 38];
export const CABANA_WHITE_RGB: readonly [number, number, number] = [233, 235, 237];
/** White bar occupies [512, 1536); black is [0,512) ∪ [1536,2048) (one bar across the wrap). */
export const CABANA_EDGE_1 = 512;
export const CABANA_EDGE_2 = 1536;

function solveGain(tile: Plane, base: readonly [number, number, number]): [number, number, number] {
  const gain: [number, number, number] = [1, 1, 1];
  for (let c = 0; c < 3; c++) {
    for (let it = 0; it < 8; it++) {
      let s = 0;
      for (let i = 0; i < tile.data.length; i++) s += clamp(base[c]! * gain[c] * tile.data[i]!, 0, 255);
      const mean = s / tile.data.length;
      gain[c] *= base[c]! / Math.max(1e-3, mean);
    }
  }
  return gain;
}

/** Ternary weft-row phase (−1/0/+1) for ±1px yarn interlock at the stripe edges. */
function weftJitter(tile: Plane, rowOffset: number, x0: number, span: number): Int8Array {
  const r = new Float64Array(tile.h);
  for (let y = 0; y < tile.h; y++) {
    let s = 0;
    for (let k = 0; k < span; k++) s += tile.data[y * tile.w + ((x0 + k) % tile.w)]!;
    r[y] = s / span - 1;
  }
  let m = 0;
  for (let y = 0; y < tile.h; y++) m += r[y]! * r[y]!;
  const t = 0.7 * Math.sqrt(m / tile.h);
  const j = new Int8Array(tile.h);
  for (let y = 0; y < tile.h; y++) {
    const v = r[(y + rowOffset) % tile.h]!;
    j[y] = v > t ? 1 : v < -t ? -1 : 0;
  }
  return j;
}

function boxSmooth1D(v: ArrayLike<number>, r: number, periodic: boolean): number[] {
  const n = v.length;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    let s = 0;
    let c = 0;
    for (let k = -r; k <= r; k++) {
      let j = i + k;
      if (periodic) j = ((j % n) + n) % n;
      else if (j < 0 || j >= n) continue;
      s += v[j]!;
      c++;
    }
    out.push(s / c);
  }
  return out;
}

function relStdPct(vals: number[]): number {
  const mu = vals.reduce((a, b) => a + b, 0) / vals.length;
  const v = vals.reduce((a, b) => a + (b - mu) * (b - mu), 0) / vals.length;
  return (Math.sqrt(v) / Math.max(1e-6, mu)) * 100;
}

/**
 * Macro (band-limited) row-mean luminance variance %: row means are box-smoothed
 * (periodic, radius r) so individual weft yarn rows do not count — only shadow bands do.
 */
export function macroRowBandVarPct(rgb: Buffer, w: number, h: number, radius: number): number {
  return relStdPct(boxSmooth1D(rowMeanLuma(rgb, w, h), radius, true));
}

export type CabanaLayoutMetrics = {
  dutyBlackPct: number;
  blackMeanRgb: [number, number, number];
  whiteMeanRgb: [number, number, number];
  /** Relative std (%) of 16px-smoothed column-mean luma inside each bar (macro flatness L→R). */
  blackColumnFlatPct: number;
  whiteColumnFlatPct: number;
  /** Relative std (%) of 32px-smoothed row-mean luma inside the white bar (macro flatness T→B). */
  whiteRowFlatPct: number;
  /** Macro horizontal-band variance % over the full tile (32px-smoothed row means). */
  macroRowBandPct: number;
  /** Wrap-seam neighbour MAE ÷ p95 of interior neighbour MAE (≤ 1 = not an outlier). */
  wrapLrRatio: number;
  wrapTbRatio: number;
  /** min(Gh,Gv)/max(Gh,Gv) of neighbour gradients in the white bar — 0 = 1D barcode. */
  weave2dRatio: number;
  /** Fraction of adjacent white-bar rows that are byte-identical (row replication). */
  identicalRowFrac: number;
  /**
   * Grid-line detector: each outer 2px frame line's mean luma ÷ its neighbouring lines,
   * compared to the same ratio over interior lines (natural yarn variation). A drawn or
   * zero-filled seam line shows up as a border ratio below every interior line.
   */
  borderColRatioMin: number;
  interiorColRatioMin: number;
  borderRowRatioMin: number;
  interiorRowRatioMin: number;
};

/** Layout / seam / weave gates for a synthesized 2048² Cabana tile. */
export function measureCabanaLayout(rgb: Buffer, size = CABANA_SIZE): CabanaLayoutMetrics {
  const s = size / CABANA_SIZE;
  const e1 = Math.round(CABANA_EDGE_1 * s);
  const e2 = Math.round(CABANA_EDGE_2 * s);
  const m = Math.max(4, Math.round(16 * s));
  const col = columnLuma(rgb, size, size);
  const meanRgb = (xs: Array<[number, number]>): [number, number, number] => {
    const acc = [0, 0, 0];
    let n = 0;
    for (const [a, b] of xs) {
      for (let y = 0; y < size; y++) {
        for (let x = a; x < b; x++) {
          const i = (y * size + x) * 3;
          acc[0] += rgb[i]!;
          acc[1] += rgb[i + 1]!;
          acc[2] += rgb[i + 2]!;
          n++;
        }
      }
    }
    return [acc[0]! / n, acc[1]! / n, acc[2]! / n];
  };
  const blackRanges: Array<[number, number]> = [
    [m, e1 - m],
    [e2 + m, size - m],
  ];
  const whiteRange: [number, number] = [e1 + m, e2 - m];
  const blackCols: number[] = [];
  const colSm = boxSmooth1D(col, Math.round(8 * s), true);
  for (const [a, b] of blackRanges) for (let x = a + 8; x < b - 8; x++) blackCols.push(colSm[x]!);
  const whiteCols: number[] = [];
  for (let x = whiteRange[0] + 8; x < whiteRange[1] - 8; x++) whiteCols.push(colSm[x]!);
  const whiteRows: number[] = [];
  for (let y = 0; y < size; y++) {
    let acc = 0;
    for (let x = whiteRange[0]; x < whiteRange[1]; x++) acc += lumaAt(rgb, (y * size + x) * 3);
    whiteRows.push(acc / (whiteRange[1] - whiteRange[0]));
  }

  const L = (x: number, y: number) => lumaAt(rgb, (y * size + x) * 3);
  // Wrap seams vs the INTERIOR DISTRIBUTION of the same statistic (p95), not its mean: a
  // grid-aligned weave legitimately cycles row/column MAE with the thread pitch.
  const p95 = (v: number[]) => [...v].sort((x, y) => x - y)[Math.floor(0.95 * (v.length - 1))]!;
  const colMae = (x: number): number => {
    let s2 = 0;
    for (let y = 0; y < size; y++) s2 += Math.abs(L((x + 1) % size, y) - L(x, y));
    return s2 / size;
  };
  const wrapLr = colMae(size - 1);
  const intLrAll: number[] = [];
  for (const [a2, b2] of blackRanges) for (let x = a2; x < b2 - 1; x++) intLrAll.push(colMae(x));
  const intLr = p95(intLrAll);
  const rowMae = (y: number): number => {
    let s2 = 0;
    for (let x = 0; x < size; x++) s2 += Math.abs(L(x, (y + 1) % size) - L(x, y));
    return s2 / size;
  };
  const wrapTb = rowMae(size - 1);
  const intTbAll: number[] = [];
  for (let y = 0; y < size - 1; y++) intTbAll.push(rowMae(y));
  const intTb = p95(intTbAll);

  let gh = 0;
  let gv = 0;
  let ident = 0;
  let rows = 0;
  for (let y = 0; y < size - 1; y++) {
    let same = true;
    for (let x = whiteRange[0]; x < whiteRange[1] - 1; x++) {
      const v = L(x, y);
      gh += Math.abs(L(x + 1, y) - v);
      const vd = L(x, y + 1);
      gv += Math.abs(vd - v);
      if (same && vd !== v) same = false;
    }
    if (same) ident++;
    rows++;
  }

  const rowM = rowMeanLuma(rgb, size, size);
  const lineRatio = (arr: ArrayLike<number>, k: number): number => {
    let acc = 0;
    let n = 0;
    for (const d of [3, 4, 5, 6, 7, 8, -3, -4, -5, -6, -7, -8]) {
      acc += arr[(((k + d) % size) + size) % size]!;
      n++;
    }
    return arr[k]! / Math.max(1e-6, acc / n);
  };
  const border = [0, 1, size - 2, size - 1];
  const borderColRatioMin = Math.min(...border.map((k) => lineRatio(col, k)));
  const borderRowRatioMin = Math.min(...border.map((k) => lineRatio(rowM, k)));
  let interiorColRatioMin = Infinity;
  for (const [a, b] of blackRanges) for (let x = a; x < b; x++) interiorColRatioMin = Math.min(interiorColRatioMin, lineRatio(col, x));
  let interiorRowRatioMin = Infinity;
  for (let y = m; y < size - m; y++) interiorRowRatioMin = Math.min(interiorRowRatioMin, lineRatio(rowM, y));

  return {
    dutyBlackPct: measureDutyBlackPct(rgb, size, size),
    blackMeanRgb: meanRgb(blackRanges),
    whiteMeanRgb: meanRgb([whiteRange]),
    blackColumnFlatPct: relStdPct(blackCols),
    whiteColumnFlatPct: relStdPct(whiteCols),
    whiteRowFlatPct: relStdPct(boxSmooth1D(whiteRows, Math.round(16 * s), true)),
    macroRowBandPct: macroRowBandVarPct(rgb, size, size, Math.round(16 * s)),
    wrapLrRatio: wrapLr / Math.max(1e-6, intLr),
    wrapTbRatio: wrapTb / Math.max(1e-6, intTb),
    weave2dRatio: Math.min(gh, gv) / Math.max(1e-6, Math.max(gh, gv)),
    identicalRowFrac: ident / rows,
    borderColRatioMin,
    interiorColRatioMin,
    borderRowRatioMin,
    interiorRowRatioMin,
  };
}

/** Gate thresholds for the synthesized Cabana tile. */
export function assertCabanaLayoutGates(m: CabanaLayoutMetrics): { ok: boolean; failures: string[] } {
  const f: string[] = [];
  if (Math.abs(m.dutyBlackPct - 50) > 0.5) f.push(`duty ${m.dutyBlackPct.toFixed(2)}% not 50±0.5`);
  for (let c = 0; c < 3; c++) {
    if (Math.abs(m.blackMeanRgb[c]! - CABANA_BLACK_RGB[c]!) > 3) f.push(`black mean ch${c} ${m.blackMeanRgb[c]!.toFixed(1)}`);
    if (Math.abs(m.whiteMeanRgb[c]! - CABANA_WHITE_RGB[c]!) > 3) f.push(`white mean ch${c} ${m.whiteMeanRgb[c]!.toFixed(1)}`);
  }
  if (m.whiteColumnFlatPct > 1) f.push(`white column flatness ${m.whiteColumnFlatPct.toFixed(2)}% > 1%`);
  if (m.whiteRowFlatPct > 1) f.push(`white row flatness ${m.whiteRowFlatPct.toFixed(2)}% > 1%`);
  if (m.blackColumnFlatPct > 2.5) f.push(`black column flatness ${m.blackColumnFlatPct.toFixed(2)}% > 2.5%`);
  if (m.macroRowBandPct > 0.5) f.push(`macro row band ${m.macroRowBandPct.toFixed(3)}% > 0.5%`);
  if (m.wrapLrRatio > 1.25) f.push(`wrap L↔R ratio ${m.wrapLrRatio.toFixed(2)} > 1.25`);
  if (m.wrapTbRatio > 1.25) f.push(`wrap T↔B ratio ${m.wrapTbRatio.toFixed(2)} > 1.25`);
  if (m.weave2dRatio < 0.4) f.push(`weave2d ratio ${m.weave2dRatio.toFixed(2)} < 0.4 (1D streaks)`);
  if (m.identicalRowFrac > 0.01) f.push(`identical adjacent rows ${(m.identicalRowFrac * 100).toFixed(1)}%`);
  if (m.borderColRatioMin < m.interiorColRatioMin - 0.02) {
    f.push(`border column ratio ${m.borderColRatioMin.toFixed(3)} < interior min ${m.interiorColRatioMin.toFixed(3)} (vertical grid line)`);
  }
  if (m.borderRowRatioMin < m.interiorRowRatioMin - 0.02) {
    f.push(`border row ratio ${m.borderRowRatioMin.toFixed(3)} < interior min ${m.interiorRowRatioMin.toFixed(3)} (horizontal grid line)`);
  }
  return { ok: f.length === 0, failures: f };
}

/**
 * Every internal patch-repeat join in the composed Cabana tile (excluding the joins that sit
 * on a stripe edge, where the bar itself starts). X joins: white tile restarts at
 * 512 + k·Pw; black tile restarts at (1536 + k·Pb) mod 2048. Y joins: every tile height.
 */
export function cabanaWeaveJoins(
  pw: number,
  pb: number,
  tileH: number,
  band: number,
  freqs?: { white: [Vec2, Vec2]; black: [Vec2, Vec2] },
): WeaveJoin[] {
  const N = CABANA_SIZE;
  const joins: WeaveJoin[] = [];
  for (let x = CABANA_EDGE_1 + pw; x + band <= CABANA_EDGE_2 - 16; x += pw) {
    joins.push({ axis: "x", pos: x, band, span: [16, N - 16], region: [CABANA_EDGE_1 + 16, CABANA_EDGE_2 - 16], label: "white-X", freqs: freqs?.white });
  }
  for (let u = pb; u + band <= 1024 - 16; u += pb) {
    const x = (CABANA_EDGE_2 + u) % N;
    // Black bar spans [1536,2048) ∪ [0,512); baseline region = the side of the wrap the join is on.
    const region: [number, number] = x < CABANA_EDGE_1 ? [16, CABANA_EDGE_1 - 16] : [CABANA_EDGE_2 + 16, N - 16];
    joins.push({ axis: "x", pos: x, band, span: [16, N - 16], region, label: "black-X", freqs: freqs?.black });
  }
  for (let y = 0; y < N; y += tileH) {
    joins.push({ axis: "y", pos: y, band, span: [CABANA_EDGE_1 + 48, CABANA_EDGE_2 - 48], region: [0, N], label: "white-Y", freqs: freqs?.white });
    joins.push({ axis: "y", pos: y, band, span: [48, CABANA_EDGE_1 - 48], region: [0, N], label: "black-Y", freqs: freqs?.black });
  }
  return joins;
}

/**
 * Cabana Classic rebuild: real 2D Sunbrella weave (from the source photo's clean black and
 * white interiors) modulating exact Jet Black / White bars at a 25|50|25 duty, 2048².
 */
export async function synthesizeCabanaClassic(
  jpeg: Buffer,
  opts: { sigma?: number; band?: number; tileH?: number; margin?: number; blackTopGuard?: number } = {},
): Promise<{
  jpeg: Buffer;
  rgb: Buffer;
  before: RgbStats;
  after: RgbStats;
  stripe: StripeMetrics;
  layout: CabanaLayoutMetrics;
  detailRects: { black: Rect; white: Rect };
  tiles: {
    black: { periodX: number; periodY: number; maxShiftPx: number; std: number };
    white: { periodX: number; periodY: number; maxShiftPx: number; std: number };
  };
  joins: WeaveJoin[];
  joinMetrics: WeaveJoinMetric[];
}> {
  const sigma = opts.sigma ?? 28;
  const band = opts.band ?? 32;
  const tileH = opts.tileH ?? 1024;
  let { data, w, h } = await decodeRgb(jpeg);
  const before = measureRgbStats(data, w, h);
  const scale = Math.min(w, h) / CABANA_SIZE;
  const margin = opts.margin ?? Math.max(8, Math.round(40 * scale));
  const blackTopGuard = opts.blackTopGuard ?? Math.max(margin, Math.round(160 * scale));

  const bars = findStripeBars(data, w, h);
  const white: Rect = {
    x: bars.light.start + margin,
    y: margin,
    w: bars.light.len - 2 * margin,
    h: h - 2 * margin,
  };
  const black: Rect = {
    x: bars.dark.start + margin,
    y: blackTopGuard,
    w: bars.dark.len - 2 * margin,
    h: h - blackTopGuard - margin,
  };
  if (white.w < band * 4 || black.w < band * 4) {
    throw new Error(`Cabana source bars too narrow (white ${white.w}px, black ${black.w}px)`);
  }
  const tileHeight = Math.min(tileH, Math.floor(Math.min(white.h, black.h) - band - 32));
  const Dw = extractWeaveDetail(data, w, white, sigma * scale);
  const Db = extractWeaveDetail(data, w, black, sigma * scale);
  const tw = makeSeamlessTile(Dw, { band, outH: tileHeight });
  const tb = makeSeamlessTile(Db, { band, outH: tileHeight });
  const Tw = tw.tile;
  const Tb = tb.tile;
  data = Buffer.alloc(0); // release source

  const N = CABANA_SIZE;
  const gW = solveGain(Tw, CABANA_WHITE_RGB);
  const gB = solveGain(Tb, CABANA_BLACK_RGB);
  const j1 = weftJitter(Tw, 0, 0, 8);
  const j2 = weftJitter(Tw, Math.floor(Tw.h / 2), Math.floor(Tw.w / 2), 8);

  const out = Buffer.alloc(N * N * 3);
  for (let y = 0; y < N; y++) {
    const ty = y % Tw.h;
    const tyB = y % Tb.h;
    const e1 = CABANA_EDGE_1 + j1[ty]!;
    const e2 = CABANA_EDGE_2 + j2[ty]!;
    const rowW = ty * Tw.w;
    const rowB = tyB * Tb.w;
    for (let x = 0; x < N; x++) {
      const wWhite = clamp((x - (e1 - 1)) / 2, 0, 1) * (1 - clamp((x - (e2 - 1)) / 2, 0, 1));
      const di = (y * N + x) * 3;
      // Black bar is one continuous bar across the x wrap: u = (x + 512) mod 2048.
      const dB = Tb.data[rowB + (((x + N - CABANA_EDGE_2) % N) % Tb.w)]!;
      const dW = Tw.data[rowW + (((x - CABANA_EDGE_1 + N) % N) % Tw.w)]!;
      for (let c = 0; c < 3; c++) {
        const vB = clamp(CABANA_BLACK_RGB[c]! * gB[c] * dB, 0, 255);
        const vW = clamp(CABANA_WHITE_RGB[c]! * gW[c] * dW, 0, 255);
        out[di + c] = clamp(Math.round(vB * (1 - wWhite) + vW * wWhite), 0, 255);
      }
    }
  }

  const after = measureRgbStats(out, N, N);
  const layout = measureCabanaLayout(out, N);
  // Each tile's weave is locked to its target lattice (t1, t2) — exact frequencies to test.
  const joins = cabanaWeaveJoins(tw.periodX, tb.periodX, Tw.h, band, {
    white: [tw.freqs.t1, tw.freqs.t2],
    black: [tb.freqs.t1, tb.freqs.t2],
  });
  const joinMetrics = measureWeaveJoins(out, N, joins);
  const stripe: StripeMetrics = {
    dutyBlackPct: layout.dutyBlackPct,
    phaseDriftPx: measureStripePhaseDriftPx(out, N, N),
    rowLumaVarPct: rowLumaVariancePct(out, N, N),
    periodPx: N,
    skewDeg: 0,
  };
  return {
    jpeg: await encodeJpegSquare(out, N, 92),
    rgb: out,
    before,
    after,
    stripe,
    layout,
    detailRects: { black, white },
    tiles: {
      black: { periodX: tb.periodX, periodY: tb.periodY, maxShiftPx: tb.maxShift, std: planeStd(Tb) },
      white: { periodX: tw.periodX, periodY: tw.periodY, maxShiftPx: tw.maxShift, std: planeStd(Tw) },
    },
    joins,
    joinMetrics,
  };
}

/** Full-resolution crop with toroidal (wrap-around) indexing — straddles tile seams. */
export async function renderWrapCrop(
  jpegOrRgb: Buffer,
  x0: number,
  y0: number,
  size = 512,
  quality = 95,
): Promise<Buffer> {
  let rgb: Buffer;
  let w: number;
  let h: number;
  if (jpegOrRgb.length === CABANA_SIZE * CABANA_SIZE * 3) {
    rgb = jpegOrRgb;
    w = CABANA_SIZE;
    h = CABANA_SIZE;
  } else {
    const d = await decodeRgb(jpegOrRgb);
    rgb = d.data;
    w = d.w;
    h = d.h;
  }
  const out = Buffer.alloc(size * size * 3);
  for (let y = 0; y < size; y++) {
    const sy = (((y0 + y) % h) + h) % h;
    for (let x = 0; x < size; x++) {
      const sx = (((x0 + x) % w) + w) % w;
      const si = (sy * w + sx) * 3;
      const di = (y * size + x) * 3;
      out[di] = rgb[si]!;
      out[di + 1] = rgb[si + 1]!;
      out[di + 2] = rgb[si + 2]!;
    }
  }
  return sharp(out, { raw: { width: size, height: size, channels: 3 } })
    .jpeg({ quality, chromaSubsampling: "4:4:4", mozjpeg: true })
    .toBuffer();
}

// ---------------------------------------------------------------------------
// Internal patch-repeat join gate
// ---------------------------------------------------------------------------

export type WeaveJoin = {
  /** "x": vertical join line at column `pos` (cut band [pos, pos+band)); "y": horizontal join at row `pos`. */
  axis: "x" | "y";
  pos: number;
  band: number;
  /** Perpendicular extent to sample: columns for a y-join, rows for an x-join. [a, b). */
  span: [number, number];
  /** Region along the join axis that baseline pairs may come from (same bar), [a, b). */
  region: [number, number];
  label: string;
  /** Known weave frequencies of this bar (cycles/px, output coords); estimated when absent. */
  freqs?: [Vec2, Vec2];
};

export type WeaveJoinMetric = {
  label: string;
  axis: "x" | "y";
  pos: number;
  /** Weave frequencies (cycles/px) measured on this bar's interior. */
  freqs: [Vec2, Vec2];
  /** Thread-phase error across the join, per weave frequency, in cycles (0.5 = half a thread). */
  phaseErrCycles: [number, number];
  /** p95 of the same error at interior (non-join) positions — the measurement's own noise. */
  interiorP95Cycles: [number, number];
  /** Worst-frequency join error ÷ max(interior p95, 0.05): ≤ 1 is indistinguishable from interior. */
  ratio: number;
};

/** Gate: a join is a thread-phase break if its error exceeds this many cycles (≈ ¼ thread pitch). */
export const WEAVE_JOIN_MAX_PHASE_ERR = 0.25;

/**
 * Thread-phase continuity across internal patch-repeat joins (phase-invariant).
 * For each bar, the two dominant weave frequencies are measured on its interior. At a join the
 * complex weave amplitude is demodulated in absolute coordinates on a window just before the
 * join's blend band and a window just after it; on a continuous lattice the two phases agree,
 * whatever the join's position relative to the threads. The error is reported in cycles per
 * frequency and compared with the same measurement at interior (non-join) positions.
 */
export function measureWeaveJoins(rgb: Buffer, size: number, joins: WeaveJoin[]): WeaveJoinMetric[] {
  const win = 32;
  const L = (x: number, y: number) =>
    Math.log(Math.max(1, lumaAt(rgb, ((((y % size) + size) % size) * size + (((x % size) + size) % size)) * 3)));
  const freqCache = new Map<string, [Vec2, Vec2]>();
  const barFreqs = (j: WeaveJoin): [Vec2, Vec2] => {
    if (j.freqs) return j.freqs;
    const key = `${j.axis}:${j.span[0]}:${j.span[1]}:${j.region[0]}:${j.region[1]}`;
    const hit = freqCache.get(key);
    if (hit) return hit;
    // Interior block of this bar: the join's span × a 512px stretch half a tile away from y joins.
    const [c0, c1] = j.axis === "y" ? j.span : [j.region[0], j.region[1]];
    const [r0, r1] = j.axis === "y" ? [256, 768] : j.span;
    const w = c1 - c0;
    const h = r1 - r0;
    const data = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[y * w + x] = L(c0 + x, r0 + y);
    const { f1, f2 } = dominantWeaveFrequencies({ w, h, data });
    const fr: [Vec2, Vec2] = [f1, f2];
    freqCache.set(key, fr);
    return fr;
  };
  // Phase (cycles) of frequency f over the window [a, a+win) across the join axis × span.
  const phase = (j: WeaveJoin, f: Vec2, a: number): number => {
    let re = 0;
    let im = 0;
    let mean = 0;
    let n = 0;
    for (let t = a; t < a + win; t++) {
      for (let u = j.span[0]; u < j.span[1]; u++) {
        mean += j.axis === "y" ? L(u, t) : L(t, u);
        n++;
      }
    }
    mean /= n;
    for (let t = a; t < a + win; t++) {
      for (let u = j.span[0]; u < j.span[1]; u++) {
        const x = j.axis === "y" ? u : t;
        const y = j.axis === "y" ? t : u;
        const v = (j.axis === "y" ? L(u, t) : L(t, u)) - mean;
        const ang = -2 * Math.PI * (f.x * x + f.y * y);
        re += v * Math.cos(ang);
        im += v * Math.sin(ang);
      }
    }
    return Math.atan2(im, re) / (2 * Math.PI);
  };
  const wrapC = (d: number) => d - Math.round(d);
  const errAt = (j: WeaveJoin, f: Vec2, p: number): number =>
    Math.abs(wrapC(phase(j, f, p + j.band) - phase(j, f, p - win)));
  return joins.map((j) => {
    const fr = barFreqs(j);
    const guard = j.band + 2 * win + 8;
    const positions: number[] = [];
    for (let p = j.region[0] + win; p + j.band + win <= j.region[1]; p += 37) {
      let near = false;
      for (const o of joins) if (o.axis === j.axis && Math.abs(p - o.pos) < guard) near = true;
      if (!near) positions.push(p);
    }
    const p95 = (k: 0 | 1): number => {
      const v = positions.map((p) => errAt(j, fr[k], p)).sort((x, y) => x - y);
      return v.length ? v[Math.floor(0.95 * (v.length - 1))]! : 0;
    };
    const e: [number, number] = [errAt(j, fr[0], j.pos), errAt(j, fr[1], j.pos)];
    const n95: [number, number] = [p95(0), p95(1)];
    const ratio = Math.max(e[0] / Math.max(n95[0], 0.05), e[1] / Math.max(n95[1], 0.05));
    return { label: j.label, axis: j.axis, pos: j.pos, freqs: fr, phaseErrCycles: e, interiorP95Cycles: n95, ratio };
  });
}

/**
 * Fails a join whose thread-phase error exceeds WEAVE_JOIN_MAX_PHASE_ERR cycles on either weave
 * frequency, or is an outlier (> 1.5×) against the interior p95 of the same measurement.
 */
export function assertWeaveJoinGates(
  m: WeaveJoinMetric[],
  maxErr = WEAVE_JOIN_MAX_PHASE_ERR,
): { ok: boolean; failures: string[] } {
  const f: string[] = [];
  for (const j of m) {
    const worst = Math.max(...j.phaseErrCycles);
    if (worst > maxErr || j.ratio > 1.5) {
      f.push(
        `${j.label} join @${j.axis}=${j.pos} thread-phase error ${j.phaseErrCycles.map((v) => v.toFixed(3)).join("/")} cycles ` +
          `(interior p95 ${j.interiorP95Cycles.map((v) => v.toFixed(3)).join("/")}, ratio ${j.ratio.toFixed(2)})`,
      );
    }
  }
  return { ok: f.length === 0, failures: f };
}

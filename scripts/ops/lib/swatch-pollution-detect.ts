/**
 * Pure (no network / no fs) detector for swatches that had the Intake crop-overlay chrome
 * BAKED INTO the pixels (canvas.toBlob of the overlay instead of a server-side sharp crop):
 *
 *   1. darkened outer perimeter   — a semi-transparent black mask outside the crop box
 *   2. bright glowing ring        — the crop-box outline, just inside the dark mask
 *      (Rec.709 luma OR RGB chroma / max-channel ridge for dark fabrics)
 *   3. corner handle blocks       — bright square-ish grips on the crop-box corners
 *
 * Input is a tightly packed 3-channel (RGB, no alpha) buffer: `rgb.length >= w * h * 3`.
 * The signal is geometric: a *sharp, consistent* luminance step (or thin bright ridge) at the
 * same inset on at least three of the four sides. Natural vignetting is gradual and stripes /
 * weaves do not line up on all sides, so clean swatches (dark solids, Cabana stripes) pass.
 */

export type SwatchPollutionResult = {
  polluted: boolean;
  reason?: string;
  /** Per-side inset (fraction of the edge) to crop away so the overlay chrome is fully removed. */
  cropInsetFrac?: number;
};

type Side = "top" | "bottom" | "left" | "right";
const SIDES: readonly Side[] = ["top", "bottom", "left", "right"];

/** Default crop-box inset when chrome is detected but its location is ambiguous (~70% interior). */
export const DEFAULT_POLLUTION_INSET_FRAC = 0.15;
const INSET_MIN = 0.14;
const INSET_MAX = 0.2;
const GRID = 512;

type ChannelGrids = {
  luma: Float32Array;
  chroma: Float32Array;
  maxCh: Float32Array;
  n: number;
};

/** Box-average Rec.709 luma + RGB chroma + max-channel onto an n×n grid. */
function toGrids(rgb: Buffer, w: number, h: number): ChannelGrids {
  const n = Math.max(8, Math.min(GRID, w, h));
  const luma = new Float32Array(n * n);
  const chroma = new Float32Array(n * n);
  const maxCh = new Float32Array(n * n);
  for (let gy = 0; gy < n; gy++) {
    const y0 = Math.floor((gy * h) / n);
    const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * h) / n));
    for (let gx = 0; gx < n; gx++) {
      const x0 = Math.floor((gx * w) / n);
      const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * w) / n));
      let sl = 0;
      let sc = 0;
      let sm = 0;
      let c = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * w + x) * 3;
          const r = rgb[i]!;
          const gg = rgb[i + 1]!;
          const b = rgb[i + 2]!;
          sl += 0.2126 * r + 0.7152 * gg + 0.0722 * b;
          sc += Math.max(Math.abs(r - gg), Math.abs(gg - b), Math.abs(r - b));
          sm += Math.max(r, gg, b);
          c++;
        }
      }
      const idx = gy * n + gx;
      luma[idx] = sl / c;
      chroma[idx] = sc / c;
      maxCh[idx] = sm / c;
    }
  }
  return { luma, chroma, maxCh, n };
}

type LumaGrid = { g: Float32Array; n: number };

function asLumaGrid(ch: Float32Array, n: number): LumaGrid {
  return { g: ch, n };
}

/** Mean of the 1-cell-wide line at `inset` cells from `side`, over the middle span (no corners). */
function sideLine(grid: LumaGrid, side: Side, inset: number): number {
  const { g, n } = grid;
  const a = Math.floor(n * 0.25);
  const b = Math.ceil(n * 0.75);
  let s = 0;
  let c = 0;
  for (let t = a; t < b; t++) {
    const x = side === "top" || side === "bottom" ? t : side === "left" ? inset : n - 1 - inset;
    const y = side === "left" || side === "right" ? t : side === "top" ? inset : n - 1 - inset;
    s += g[y * n + x]!;
    c++;
  }
  return c ? s / c : 0;
}

function sideProfile(grid: LumaGrid, side: Side, maxInset: number): number[] {
  const out: number[] = [];
  for (let k = 0; k <= maxInset; k++) out.push(sideLine(grid, side, k));
  return out;
}

function mean(p: number[], from: number, to: number): number {
  const lo = Math.max(0, from);
  const hi = Math.min(p.length - 1, to);
  if (hi < lo) return 0;
  let s = 0;
  for (let i = lo; i <= hi; i++) s += p[i]!;
  return s / (hi - lo + 1);
}

type Edge = { k: number; outside: number; inside: number; jump?: number };

/**
 * Largest outside-darker→inside-brighter step in the profile.
 * `win` cells are averaged on each side of the candidate edge.
 */
function findDarkStep(p: number[], kMin: number, kMax: number, win: number): Edge | null {
  let best: Edge | null = null;
  let bestDiff = 0;
  for (let k = kMin; k <= kMax; k++) {
    const outside = mean(p, k - win, k - 1);
    // Dimmer of two consecutive inside windows: a thin glow ring hugging the edge lifts only the
    // first one, so a bright outline alone is not mistaken for a dark-mask step.
    const inside = Math.min(mean(p, k + 1, k + win), mean(p, k + win + 1, k + 2 * win));
    const diff = inside - outside;
    // Sharpness: the 3-cell jump straight across the edge. A mask edge concentrates (nearly) the
    // whole step here; a natural vignette spreads the same delta over dozens of cells.
    // Among sharp candidates the biggest step wins.
    const jump = mean(p, k + 1, k + 3) - mean(p, k - 3, k - 1);
    if (diff > 0 && jump >= 0.6 * diff && diff > bestDiff) {
      bestDiff = diff;
      best = { k, outside, inside, jump };
    }
  }
  return best;
}

/** Thin bright ridge: line brighter than BOTH neighbouring plateaus. */
function findRidge(p: number[], kMin: number, kMax: number, win: number): (Edge & { peak: number }) | null {
  let best: (Edge & { peak: number }) | null = null;
  let bestLift = 0;
  for (let k = kMin; k <= kMax; k++) {
    const peak = Math.max(p[k]!, p[k + 1] ?? 0);
    const outside = mean(p, k - win - 1, k - 2);
    const inside = mean(p, k + 3, k + win + 2);
    const lift = peak - Math.max(outside, inside);
    if (lift > bestLift) {
      bestLift = lift;
      best = { k, outside, inside, peak };
    }
  }
  return best;
}

function clampInset(frac: number): number {
  return Math.min(INSET_MAX, Math.max(INSET_MIN, frac));
}

function medianOf(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
}

/** Corner grips: small bright patches ON the crop-box corners vs their surroundings. */
function countCornerHandles(grid: LumaGrid, k: number): number {
  const { g, n } = grid;
  const patch = Math.max(2, Math.round(n * 0.015));
  const ring = patch * 3;
  const corners: Array<[number, number]> = [
    [k, k],
    [n - 1 - k, k],
    [k, n - 1 - k],
    [n - 1 - k, n - 1 - k],
  ];
  let hits = 0;
  for (const [cx, cy] of corners) {
    let inner = 0;
    let ic = 0;
    let outer = 0;
    let oc = 0;
    for (let y = cy - ring; y <= cy + ring; y++) {
      for (let x = cx - ring; x <= cx + ring; x++) {
        if (x < 0 || y < 0 || x >= n || y >= n) continue;
        const v = g[y * n + x]!;
        if (Math.abs(x - cx) <= patch && Math.abs(y - cy) <= patch) {
          inner += v;
          ic++;
        } else {
          outer += v;
          oc++;
        }
      }
    }
    if (ic && oc && inner / ic - outer / oc >= 30) hits++;
  }
  return hits;
}

/**
 * True when the 3 horizontal bands (±) of the synthetic Metamorphic Cloud placeholder are present:
 * every row is near-uniform across X while the three vertical thirds differ in lightness.
 */
export function detectSyntheticThreeBandStripe(rgb: Buffer, w: number, h: number): boolean {
  const grids = toGrids(rgb, w, h);
  const { luma: g, n } = grids;
  const rowMean: number[] = [];
  let rowStd = 0;
  for (let y = 0; y < n; y++) {
    let s = 0;
    for (let x = 0; x < n; x++) s += g[y * n + x]!;
    const m = s / n;
    let v = 0;
    for (let x = 0; x < n; x++) v += (g[y * n + x]! - m) ** 2;
    rowStd += Math.sqrt(v / n);
    rowMean.push(m);
  }
  rowStd /= n;
  const third = Math.floor(n / 3);
  const band = [
    mean(rowMean, 0, third - 1),
    mean(rowMean, third, 2 * third - 1),
    mean(rowMean, 2 * third, n - 1),
  ];
  let resid = 0;
  for (let y = 0; y < n; y++) {
    const b = band[Math.min(2, Math.floor(y / third))]!;
    resid += Math.abs(rowMean[y]! - b);
  }
  resid /= n;
  const spread = Math.max(...band) - Math.min(...band);
  // Adjacent bands must each differ (a plain gradient has spread but no plateaus: resid is high).
  const adjacent = Math.abs(band[0]! - band[1]!) >= 6 && Math.abs(band[1]! - band[2]!) >= 6;
  return rowStd <= 6 && spread >= 14 && resid <= 3.5 && adjacent;
}

export type SwatchPollutionOptions = {
  /** Deepest inset (fraction of the edge) at which chrome is searched. Default 0.34. */
  maxInsetFrac?: number;
  /** Smallest outside→inside luma step (0-255) counted as a mask edge. Default 4 (catches L255→245 rims). */
  minStepLuma?: number;
};

export function detectPollutedSwatchFrame(
  rgb: Buffer,
  w: number,
  h: number,
  opts: SwatchPollutionOptions = {},
): SwatchPollutionResult {
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 16 || h < 16 || rgb.length < w * h * 3) {
    return { polluted: false };
  }
  const grids = toGrids(rgb, w, h);
  const n = grids.n;
  const lumaGrid = asLumaGrid(grids.luma, n);
  const win = Math.max(2, Math.round(n * 0.012));
  const kMin = Math.max(win + 1, Math.round(n * 0.015));
  const minStep = opts.minStepLuma ?? 4;
  const kMax = Math.max(kMin + 1, Math.round(n * (opts.maxInsetFrac ?? 0.34)));
  const profiles = SIDES.map((s) => sideProfile(lumaGrid, s, kMax + 2 * win + 4));
  const maxChProfiles = SIDES.map((s) =>
    sideProfile(asLumaGrid(grids.maxCh, n), s, kMax + 2 * win + 4),
  );
  const chromaProfiles = SIDES.map((s) =>
    sideProfile(asLumaGrid(grids.chroma, n), s, kMax + 2 * win + 4),
  );

  // ── 1. dark mask step ─────────────────────────────────────────────────────────────────────
  const darkEdges = profiles.map((p) => findDarkStep(p, kMin, kMax, win));
  const darkOk = darkEdges.filter(
    (e): e is Edge =>
      e !== null &&
      e.inside - e.outside >= minStep &&
      e.outside <= e.inside * 0.985 &&
      (e.jump ?? 0) >= 0.6 * (e.inside - e.outside) &&
      (e.jump ?? 0) >= minStep,
  );

  let boxK: number | null = null;
  const reasons: string[] = [];

  if (darkOk.length >= 3) {
    const med = medianOf(darkOk.map((e) => e.k));
    const consistent = darkOk.filter((e) => Math.abs(e.k - med) <= Math.max(3, Math.round(n * 0.01)));
    if (consistent.length >= 3) {
      boxK = med;
      const avgOut = consistent.reduce((a, e) => a + e.outside, 0) / consistent.length;
      const avgIn = consistent.reduce((a, e) => a + e.inside, 0) / consistent.length;
      reasons.push(
        `dark_perimeter: outer band L=${avgOut.toFixed(0)} vs interior L=${avgIn.toFixed(0)} ` +
          `(${consistent.length}/4 sides, step at ${((med / n) * 100).toFixed(1)}% inset)`,
      );
    }
  }

  // ── 2. glowing ring (luma) ────────────────────────────────────────────────────────────────
  const ridges = profiles.map((p) =>
    boxK != null
      ? findRidge(p, Math.max(kMin - 2, boxK - win - 2), boxK + win * 3, win)
      : findRidge(p, kMin, kMax, win),
  );
  const ridgeOk = ridges.filter(
    (r): r is Edge & { peak: number } =>
      r !== null && r.peak - Math.max(r.outside, r.inside) >= 28 && r.peak >= 150,
  );
  let ringK: number | null = null;
  if (ridgeOk.length >= 3) {
    const med = medianOf(ridgeOk.map((r) => r.k));
    const consistent = ridgeOk.filter((r) => Math.abs(r.k - med) <= Math.max(3, Math.round(n * 0.01)));
    if (consistent.length >= 3) {
      ringK = med;
      const lift =
        consistent.reduce((a, r) => a + (r.peak - Math.max(r.outside, r.inside)), 0) / consistent.length;
      reasons.push(
        `glow_ring: bright ring +${lift.toFixed(0)} L over neighbours ` +
          `(${consistent.length}/4 sides, ${((med / n) * 100).toFixed(1)}% inset)`,
      );
    }
  }

  // ── 2b. RGB max-channel / chroma ridge (dark fabric colored crop borders) ─────────────────
  // Amber/cyan/emerald crop-box outlines on Canvas Black can have luma peak < 150 after grid
  // averaging; max-channel ≥ 75 with lift ≥ 18, or chroma jump ≥ 18 on 3+ sides, still catches them.
  if (ringK == null) {
    const maxRidges = maxChProfiles.map((p) =>
      boxK != null
        ? findRidge(p, Math.max(kMin - 2, boxK - win - 2), boxK + win * 3, win)
        : findRidge(p, kMin, kMax, win),
    );
    const maxOk = maxRidges.filter(
      (r): r is Edge & { peak: number } =>
        r !== null &&
        r.peak >= 75 &&
        r.peak - Math.max(r.outside, r.inside) >= 18,
    );
    if (maxOk.length >= 3) {
      const med = medianOf(maxOk.map((r) => r.k));
      const consistent = maxOk.filter((r) => Math.abs(r.k - med) <= Math.max(3, Math.round(n * 0.01)));
      if (consistent.length >= 3) {
        ringK = med;
        const lift =
          consistent.reduce((a, r) => a + (r.peak - Math.max(r.outside, r.inside)), 0) /
          consistent.length;
        reasons.push(
          `glow_ring: max-channel ring +${lift.toFixed(0)} (peak ${consistent[0]!.peak.toFixed(0)}) ` +
            `(${consistent.length}/4 sides, ${((med / n) * 100).toFixed(1)}% inset)`,
        );
      }
    }
  }
  if (ringK == null) {
    const chromaRidges = chromaProfiles.map((p) =>
      boxK != null
        ? findRidge(p, Math.max(kMin - 2, boxK - win - 2), boxK + win * 3, win)
        : findRidge(p, kMin, kMax, win),
    );
    const chromaOk = chromaRidges.filter(
      (r): r is Edge & { peak: number } =>
        r !== null && r.peak - Math.max(r.outside, r.inside) >= 18,
    );
    if (chromaOk.length >= 3) {
      const med = medianOf(chromaOk.map((r) => r.k));
      const consistent = chromaOk.filter(
        (r) => Math.abs(r.k - med) <= Math.max(3, Math.round(n * 0.01)),
      );
      if (consistent.length >= 3) {
        ringK = med;
        const lift =
          consistent.reduce((a, r) => a + (r.peak - Math.max(r.outside, r.inside)), 0) /
          consistent.length;
        reasons.push(
          `glow_ring: chroma ridge +${lift.toFixed(0)} ` +
            `(${consistent.length}/4 sides, ${((med / n) * 100).toFixed(1)}% inset)`,
        );
      }
    }
  }

  // ── 3. corner handles (only meaningful once a crop box has been located) ───────────────────
  const locK = boxK ?? ringK;
  let handles = 0;
  if (locK != null) {
    handles = countCornerHandles(lumaGrid, locK);
    if (handles >= 3) reasons.push(`corner_handles: ${handles}/4 bright grip blocks on crop-box corners`);
  }

  // Glow ring alone is conclusive (real fabric never has a thin bright outline on 3+ edges).
  // Dark perimeter alone must be a *strong* mask (ΔL ≥ 20) — dark powders like bronze can
  // show a gentle L~9 vignette that is NOT baked crop chrome.
  // Dark interiors (inL < 60): lower threshold (delta ≥ 8 && outL ≤ inL * 0.72).
  let strongDark = false;
  if (boxK != null && reasons.some((r) => r.startsWith("dark_perimeter:"))) {
    const m = /outer band L=([\d.]+) vs interior L=([\d.]+)/.exec(
      reasons.find((r) => r.startsWith("dark_perimeter:"))!,
    );
    const outL = m ? Number(m[1]) : 0;
    const inL = m ? Number(m[2]) : 0;
    const delta = inL - outL;
    // Near-white masks are subtle (L255→245); mid/dark need a stronger step so bronze vignettes pass.
    // Dark interiors (Canvas Black etc.): accept a milder but still sharp mask step.
    strongDark =
      delta >= 20 ||
      (inL >= 200 && delta >= 8) ||
      (inL < 60 && delta >= 8 && outL <= inL * 0.72);
    if (!strongDark && ringK == null && handles < 3) {
      // Drop weak vignette-only hits.
      const idx = reasons.findIndex((r) => r.startsWith("dark_perimeter:"));
      if (idx >= 0) reasons.splice(idx, 1);
    }
  } else if (boxK != null) {
    strongDark = true;
  }
  const polluted = ringK != null || (boxK != null && (strongDark || handles >= 3));
  if (!polluted) return { polluted: false };

  const insetBase = (locK ?? n * DEFAULT_POLLUTION_INSET_FRAC) / n;
  // +1% so the glow's own thickness is cropped away too.
  return {
    polluted: true,
    reason: reasons.join("; "),
    cropInsetFrac: clampInset(insetBase + 0.01),
  };
}

export type SwatchEdgeBorderResult = {
  flagged: boolean;
  reason?: string;
  insetRingDelta?: number;
  edgeSliverSide?: Side;
  edgeSliverLuma?: number;
};

/**
 * 4-edge border/frame & background-sliver detector complementing `detectPollutedSwatchFrame`:
 *   A. Dark/mid-fabric inset glow ring (peak in 1.5..10% inset exceeding both 0..1% outer edge
 *      by >= 10 L and 10..20% inner plateau by >= 12 L on >= 3/4 sides — catches dark fabrics
 *      whose baked glow peak is < 150 L, e.g. Canvas Black and Canvas Navy).
 *   B. Outer 0..1.5% studio-paper sliver along any single edge (e.g. Cabana Classic right edge
 *      white margin L=234 vs adjacent fabric L<=130 or other 3 edges L~105).
 */
export function detectSwatchEdgeBorderOrSliver(
  rgb: Buffer,
  w: number,
  h: number,
): SwatchEdgeBorderResult {
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 32 || h < 32 || rgb.length < w * h * 3) {
    return { flagged: false };
  }
  const grids = toGrids(rgb, w, h);
  const n = grids.n;
  const lumaGrid = asLumaGrid(grids.luma, n);

  // Core 30..70% mean luma
  let coreSum = 0;
  let coreCount = 0;
  const c0 = Math.floor(n * 0.3);
  const c1 = Math.ceil(n * 0.7);
  for (let y = c0; y < c1; y++) {
    for (let x = c0; x < c1; x++) {
      coreSum += grids.luma[y * n + x]!;
      coreCount++;
    }
  }
  const coreLuma = coreCount ? coreSum / coreCount : 0;

  // Check A: dark/mid-fabric inset glow ring (1.5..10% inset at a CONSISTENT inset across >=3 sides)
  const kMax = Math.max(4, Math.round(n * 0.2));
  const kOuterEnd = Math.max(1, Math.round(n * 0.01));
  const kPeakStart = Math.max(kOuterEnd + 1, Math.round(n * 0.015));
  const kPeakEnd = Math.max(kPeakStart + 1, Math.round(n * 0.1));
  const kInnerStart = Math.max(kPeakEnd + 1, Math.round(n * 0.11));

  const ringCandidates: Array<{ side: Side; k: number; delta: number }> = [];
  for (const side of SIDES) {
    const prof = sideProfile(lumaGrid, side, kMax);
    const outerL = mean(prof, 0, kOuterEnd);
    const innerL = mean(prof, kInnerStart, kMax);
    let peak = -1;
    let peakK = kPeakStart;
    for (let k = kPeakStart; k <= kPeakEnd; k++) {
      if ((prof[k] ?? 0) > peak) {
        peak = prof[k]!;
        peakK = k;
      }
    }
    const liftOverOuter = peak - outerL;
    const liftOverInner = peak - innerL;
    if (liftOverOuter >= 10 && liftOverInner >= 12) {
      ringCandidates.push({
        side,
        k: peakK,
        delta: Math.min(liftOverOuter, liftOverInner),
      });
    }
  }
  if (ringCandidates.length >= 3) {
    const medK = medianOf(ringCandidates.map((c) => c.k));
    const consistent = ringCandidates.filter(
      (c) => Math.abs(c.k - medK) <= Math.max(3, Math.round(n * 0.02)),
    );
    if (consistent.length >= 3) {
      const maxRingDelta = Math.max(...consistent.map((c) => c.delta));
      return {
        flagged: true,
        reason: `inset_glow_ring: ${consistent.length}/4 sides (+${maxRingDelta.toFixed(0)} L, ${((medK / n) * 100).toFixed(1)}% inset)`,
        insetRingDelta: Math.round(maxRingDelta),
      };
    }
  }

  // Check B: 4-edge studio-paper sliver along outer ~1.5% strip (10..90% span)
  const edgeDepth = Math.max(2, Math.round(n * 0.015));
  const adjStart = Math.max(edgeDepth + 1, Math.round(n * 0.03));
  const adjEnd = Math.max(adjStart + 1, Math.round(n * 0.08));
  const spanA = Math.floor(n * 0.1);
  const spanB = Math.ceil(n * 0.9);

  const edgeMeans: Array<{ side: Side; edgeL: number; adjL: number }> = [];
  for (const side of SIDES) {
    let eSum = 0;
    let eN = 0;
    let aSum = 0;
    let aN = 0;
    for (let t = spanA; t < spanB; t++) {
      for (let k = 0; k < edgeDepth; k++) {
        const x = side === "top" || side === "bottom" ? t : side === "left" ? k : n - 1 - k;
        const y = side === "left" || side === "right" ? t : side === "top" ? k : n - 1 - k;
        eSum += grids.luma[y * n + x]!;
        eN++;
      }
      for (let k = adjStart; k <= adjEnd; k++) {
        const x = side === "top" || side === "bottom" ? t : side === "left" ? k : n - 1 - k;
        const y = side === "left" || side === "right" ? t : side === "top" ? k : n - 1 - k;
        aSum += grids.luma[y * n + x]!;
        aN++;
      }
    }
    edgeMeans.push({
      side,
      edgeL: eN ? eSum / eN : 0,
      adjL: aN ? aSum / aN : 0,
    });
  }

  for (const entry of edgeMeans) {
    const others = edgeMeans.filter((o) => o.side !== entry.side).map((o) => o.edgeL);
    const minOther = Math.min(...others);
    if (
      entry.edgeL >= 220 &&
      coreLuma < 205 &&
      (entry.edgeL - entry.adjL >= 40 || entry.edgeL - minOther >= 80)
    ) {
      return {
        flagged: true,
        reason: `edge_sliver: ${entry.side} outer strip L=${entry.edgeL.toFixed(0)} vs adj L=${entry.adjL.toFixed(0)}, core L=${coreLuma.toFixed(0)}`,
        edgeSliverSide: entry.side,
        edgeSliverLuma: Math.round(entry.edgeL),
      };
    }
  }

  return { flagged: false };
}

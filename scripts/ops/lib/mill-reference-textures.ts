/**
 * Strike K â€” deterministic "Mill Reference" micro-texture renderers.
 *
 * Used ONLY where no studio DSLR frame exists for a roster finish:
 *   - 4 Ultraleathers (Beacon / Snowcap / Black Moor / Savanna)  -> isotropic pebble-grain leather
 *   - PWD-FANUC-GRAY                                            -> fine matte powder-coat speckle
 *   - FAB-CAN-HEN / FAB-PRE-FAW (their DSLR frame belongs to a sibling) -> flat Sunbrella canvas weave
 *
 * Every renderer is a pure CPU function (seeded PRNG, no I/O) returning a tightly-packed
 * 3-channel RGB buffer whose MEAN colour equals the roster hex (Â±~3 levels). The textures are
 * high-frequency and isotropic: no stripes, waves, gradients, vignettes or borders, so they pass
 * `detectPollutedSwatchFrame`, `detectSwatchEdgeBorderOrSliver` and
 * `detectSyntheticWaveOrGradient` (verified by the remediation script and the unit tests).
 */

export type Rgb = [number, number, number];

export function hexToRgb(hex: string): Rgb {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`Invalid hex colour: ${hex}`);
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard-normal sampler (Boxâ€“Muller) over a uniform PRNG. */
function gaussian(rand: () => number): () => number {
  let spare: number | null = null;
  return () => {
    if (spare !== null) {
      const s = spare;
      spare = null;
      return s;
    }
    let u = 0;
    while (u < 1e-9) u = rand();
    const v = rand();
    const r = Math.sqrt(-2 * Math.log(u));
    spare = r * Math.sin(2 * Math.PI * v);
    return r * Math.cos(2 * Math.PI * v);
  };
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function toByte(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

/** Normalise `src` in place to zero mean / unit std. */
function zNormalise(src: Float32Array): void {
  let mean = 0;
  for (let i = 0; i < src.length; i++) mean += src[i]!;
  mean /= src.length;
  let v = 0;
  for (let i = 0; i < src.length; i++) v += (src[i]! - mean) ** 2;
  const std = Math.sqrt(v / src.length) || 1;
  for (let i = 0; i < src.length; i++) src[i] = (src[i]! - mean) / std;
}

/** Per-channel amplitude (levels) that never clips the highlights of a near-white base. */
function safeAmp(base: Rgb, wantRel: number, minAbs: number, sigmas = 2.6): Rgb {
  const lum = 0.2126 * base[0] + 0.7152 * base[1] + 0.0722 * base[2];
  const amp = Math.max(wantRel * lum, minAbs);
  return base.map((b) => Math.max(1.4, Math.min(amp, (254 - b) / sigmas, b / sigmas + 2))) as Rgb;
}

function pack(
  size: number,
  base: Rgb,
  field: Float32Array,
  amp: Rgb,
  grain: Float32Array | null,
  grainAmp: number,
): Buffer {
  const out = Buffer.allocUnsafe(size * size * 3);
  for (let i = 0, o = 0; i < size * size; i++, o += 3) {
    const f = field[i]!;
    const g = grain ? grain[i]! * grainAmp : 0;
    out[o] = toByte(base[0] + f * amp[0] + g);
    out[o + 1] = toByte(base[1] + f * amp[1] + g);
    out[o + 2] = toByte(base[2] + f * amp[2] + g);
  }
  return out;
}

function grainField(size: number, rand: () => number): Float32Array {
  const g = gaussian(rand);
  const f = new Float32Array(size * size);
  for (let i = 0; i < f.length; i++) f[i] = g();
  return f;
}

/**
 * Isotropic pebble-grain leather (Ultraleather / Ultrafabrics look): a jittered-grid Voronoi
 * relief (domed pebbles separated by fine creases), lit from the upper-left, with a per-pebble
 * tone shift and a photographic grain floor. Mean colour == `hex`.
 */
export function renderUltraleatherPebble(hex: string, size = 2048, seed = 1): Buffer {
  const base = hexToRgb(hex);
  const rand = mulberry32(seed ^ 0x9e3779b9);
  const cell = Math.max(6, Math.round((12 * size) / 2048));
  const n = Math.ceil(size / cell) + 3;
  const px = new Float32Array(n * n);
  const py = new Float32Array(n * n);
  const tone = new Float32Array(n * n);
  const gauss = gaussian(rand);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      px[k] = (i - 1 + 0.12 + rand() * 0.76) * cell;
      py[k] = (j - 1 + 0.12 + rand() * 0.76) * cell;
      tone[k] = gauss();
    }
  }
  const height = new Float32Array(size * size);
  const pebbleTone = new Float32Array(size * size);
  const crease = 0.38 * cell;
  const domeR = 0.72 * cell;
  for (let y = 0; y < size; y++) {
    const cy = Math.floor(y / cell);
    for (let x = 0; x < size; x++) {
      const cx = Math.floor(x / cell);
      let f1 = 1e9;
      let f2 = 1e9;
      let id = 0;
      for (let j = -1; j <= 1; j++) {
        for (let i = -1; i <= 1; i++) {
          const k = (cy + j + 1) * n + (cx + i + 1);
          const dx = px[k]! - x;
          const dy = py[k]! - y;
          const d = Math.sqrt(dx * dx + dy * dy);
          if (d < f1) {
            f2 = f1;
            f1 = d;
            id = k;
          } else if (d < f2) {
            f2 = d;
          }
        }
      }
      const edge = clamp01((f2 - f1) / crease);
      const dome = 1 - clamp01(f1 / domeR) ** 2;
      height[y * size + x] = Math.pow(edge, 0.8) * (0.55 + 0.45 * dome);
      pebbleTone[y * size + x] = tone[id]!;
    }
  }
  const shade = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const y0 = y > 0 ? y - 1 : y;
    const y1 = y < size - 1 ? y + 1 : y;
    for (let x = 0; x < size; x++) {
      const x0 = x > 0 ? x - 1 : x;
      const x1 = x < size - 1 ? x + 1 : x;
      const slope = height[y1 * size + x1]! - height[y0 * size + x0]!;
      shade[y * size + x] = 1.1 * slope + 0.7 * (height[y * size + x]! - 0.5);
    }
  }
  zNormalise(shade);
  zNormalise(pebbleTone);
  const field = new Float32Array(size * size);
  for (let i = 0; i < field.length; i++) field[i] = shade[i]! + 0.22 * pebbleTone[i]!;
  zNormalise(field);
  const amp = safeAmp(base, 0.062, 4.5);
  return pack(size, base, field, amp, grainField(size, mulberry32(seed ^ 0x51ed270b)), 1.1);
}

/** 3-pass box blur (â‰ˆ gaussian) of a sizeÃ—size field, radius `r`. */
function boxBlur(src: Float32Array, size: number, r: number): Float32Array {
  let a = src;
  let b = new Float32Array(src.length);
  for (let pass = 0; pass < 3; pass++) {
    // horizontal
    for (let y = 0; y < size; y++) {
      let acc = 0;
      const row = y * size;
      for (let x = -r; x <= r; x++) acc += a[row + Math.min(size - 1, Math.max(0, x))]!;
      for (let x = 0; x < size; x++) {
        b[row + x] = acc / (2 * r + 1);
        acc += a[row + Math.min(size - 1, x + r + 1)]!;
        acc -= a[row + Math.max(0, x - r)]!;
      }
    }
    // vertical
    const c = new Float32Array(src.length);
    for (let x = 0; x < size; x++) {
      let acc = 0;
      for (let y = -r; y <= r; y++) acc += b[Math.min(size - 1, Math.max(0, y)) * size + x]!;
      for (let y = 0; y < size; y++) {
        c[y * size + x] = acc / (2 * r + 1);
        acc += b[Math.min(size - 1, y + r + 1) * size + x]!;
        acc -= b[Math.max(0, y - r) * size + x]!;
      }
    }
    a = c;
    b = new Float32Array(src.length);
  }
  return a;
}

/**
 * Fine isotropic matte powder-coat speckle: orange-peel micro relief + photographic grain +
 * sparse 1-2px metallic/dark specks. Mean colour == `hex`.
 */
export function renderPowderCoatSpeckle(hex: string, size = 2048, seed = 7): Buffer {
  const base = hexToRgb(hex);
  const rand = mulberry32(seed ^ 0x2545f491);
  const peel = boxBlur(grainField(size, rand), size, 2);
  zNormalise(peel);
  const specks = new Float32Array(size * size);
  const nSpecks = Math.floor(size * size * 0.0016);
  for (let s = 0; s < nSpecks; s++) {
    const x = Math.floor(rand() * (size - 2));
    const y = Math.floor(rand() * (size - 2));
    const v = (rand() < 0.5 ? -1 : 1) * (1.2 + rand() * 1.3);
    specks[y * size + x] += v;
    if (rand() < 0.5) specks[y * size + x + 1] += v * 0.6;
    if (rand() < 0.3) specks[(y + 1) * size + x] += v * 0.6;
  }
  const field = new Float32Array(size * size);
  for (let i = 0; i < field.length; i++) field[i] = 0.62 * peel[i]! + specks[i]!;
  const amp = safeAmp(base, 0.032, 2.4);
  return pack(size, base, field, amp, grainField(size, mulberry32(seed ^ 0x7f4a7c15)), 1.7);
}

/**
 * Flat Sunbrella-style plain-weave canvas (8px thread pitch at 2048 => exactly 2px at 512, so the
 * thumbnail stays clean): rounded warp/weft threads, crossing shadows, per-thread tone and slub
 * variation, fine fibre grain. Mean colour == `hex`.
 */
export function renderSunbrellaCanvasWeave(hex: string, size = 2048, seed = 3): Buffer {
  const base = hexToRgb(hex);
  const rand = mulberry32(seed ^ 0x85ebca6b);
  const gauss = gaussian(rand);
  const p = Math.max(4, Math.round((8 * size) / 2048));
  const cells = Math.ceil(size / p);
  const warpTone = Float32Array.from({ length: cells }, () => gauss());
  const weftTone = Float32Array.from({ length: cells }, () => gauss());
  const cellTone = Float32Array.from({ length: cells * cells }, () => gauss());
  const field = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const j = Math.floor(y / p);
    const v = ((y % p) + 0.5) / p;
    for (let x = 0; x < size; x++) {
      const i = Math.floor(x / p);
      const u = ((x % p) + 0.5) / p;
      const warpOnTop = ((i + j) & 1) === 0;
      let relief: number;
      let tone: number;
      if (warpOnTop) {
        const cross = Math.pow(Math.sin(Math.PI * u), 0.7);
        const along = 0.86 + 0.14 * Math.pow(Math.sin(Math.PI * v), 0.5);
        relief = cross * along + 0.06;
        tone = warpTone[i]!;
      } else {
        const cross = Math.pow(Math.sin(Math.PI * v), 0.7);
        const along = 0.86 + 0.14 * Math.pow(Math.sin(Math.PI * u), 0.5);
        relief = cross * along;
        tone = weftTone[j]!;
      }
      field[y * size + x] = relief * 1.0 + 0.2 * tone + 0.07 * cellTone[j * cells + i]!;
    }
  }
  zNormalise(field);
  const amp = safeAmp(base, 0.05, 3.6);
  return pack(size, base, field, amp, grainField(size, mulberry32(seed ^ 0x27d4eb2f)), 1.2);
}


// ── Strike K plan data ────────────────────────────────────────────────────────

export type MillReferenceKind = "ultraleather_pebble" | "powder_speckle" | "sunbrella_weave";

export type MillReferencePlanEntry = {
  sku: string;
  kind: MillReferenceKind;
  /** Roster hex the texture mean is centred on. */
  hex: string;
  seed: number;
  /** Lightbox provenance string stored in `ecommerce_finish_assets.source_filename`. */
  sourceFilename: string;
  why: string;
};

export const MILL_PROVENANCE_LABEL = "Mill Reference · Replace w/ Studio Photo";
export const SUNBRELLA_WEAVE_PROVENANCE_LABEL = "Mill Reference · Sunbrella Weave";

/**
 * The 7 finishes that have no UNIQUE studio frame. The 4 Ultraleathers + Fanuc Gray never had a
 * photo; `FAB-CAN-HEN` and `FAB-PRE-FAW` had been cropped from a sibling's DSLR frame
 * (PV205027 = Ritsy Nectar, PV205019 = Heritage Papyrus).
 */
export const MILL_REFERENCE_PLAN: readonly MillReferencePlanEntry[] = [
  { sku: "FAB-BEA-ULT", kind: "ultraleather_pebble", hex: "#E8E4DC", seed: 101, sourceFilename: MILL_PROVENANCE_LABEL, why: "no Ultraleather DSLR frame" },
  { sku: "FAB-SNO-CAP", kind: "ultraleather_pebble", hex: "#F7F5F0", seed: 102, sourceFilename: MILL_PROVENANCE_LABEL, why: "no Ultraleather DSLR frame" },
  { sku: "FAB-BLA-MOO", kind: "ultraleather_pebble", hex: "#1C1C1C", seed: 103, sourceFilename: MILL_PROVENANCE_LABEL, why: "no Ultraleather DSLR frame" },
  { sku: "FAB-SAV-ULT", kind: "ultraleather_pebble", hex: "#C4A882", seed: 104, sourceFilename: MILL_PROVENANCE_LABEL, why: "no Ultraleather DSLR frame" },
  { sku: "PWD-FANUC-GRAY", kind: "powder_speckle", hex: "#7C7F82", seed: 105, sourceFilename: MILL_PROVENANCE_LABEL, why: "no Fanuc Gray powder-coat DSLR frame" },
  { sku: "FAB-CAN-HEN", kind: "sunbrella_weave", hex: "#8B4513", seed: 106, sourceFilename: SUNBRELLA_WEAVE_PROVENANCE_LABEL, why: "PV205027 is the Ritsy chenille weave = Ritsy Nectar, not flat Canvas Henna" },
  { sku: "FAB-PRE-FAW", kind: "sunbrella_weave", hex: "#C9B89A", seed: 107, sourceFilename: SUNBRELLA_WEAVE_PROVENANCE_LABEL, why: "PV205019 is certified Heritage Papyrus; Precise Fawn has no frame of its own" },
];

/** DSLR frames that are shared by two roster SKUs today -> the ONE SKU that truly owns the frame. */
export const DSLR_FRAME_OWNERS: Readonly<Record<string, string>> = {
  "Fabrics/PV205027.JPG": "FAB-RIT-NEC",
  "Fabrics/PV205019.JPG": "FAB-HER-PAP",
};

export function renderMillReference(entry: Pick<MillReferencePlanEntry, "kind" | "hex" | "seed">, size = 2048): Buffer {
  switch (entry.kind) {
    case "ultraleather_pebble":
      return renderUltraleatherPebble(entry.hex, size, entry.seed);
    case "powder_speckle":
      return renderPowderCoatSpeckle(entry.hex, size, entry.seed);
    case "sunbrella_weave":
      return renderSunbrellaCanvasWeave(entry.hex, size, entry.seed);
  }
}

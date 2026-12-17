import { describe, expect, it } from "vitest";
import sharp from "sharp";
import {
  assertCabanaLayoutGates,
  assertWeaveJoinGates,
  deskewVerticalStripes,
  estimateVerticalStripeSkewDeg,
  flattenVerticalIllumination,
  macroRowBandVarPct,
  measureCabanaLayout,
  measureDutyBlackPct,
  measureStripePhaseDriftPx,
  measureWeaveJoins,
  renderNxNTiledContactSheet,
  renderWrapCrop,
  rowLumaVariancePct,
  seamSafePeriodicWrap,
  synthesizeCabanaClassic,
} from "../scripts/ops/lib/w3d-texture-remediation-v1822";

function makeVerticalStripeRgb(
  size: number,
  opts: {
    blackFrac?: number;
    skewDxPerRow?: number;
    topGain?: number;
    bottomGain?: number;
  } = {},
): Buffer {
  const blackFrac = opts.blackFrac ?? 0.5;
  const skew = opts.skewDxPerRow ?? 0;
  const topGain = opts.topGain ?? 1;
  const bottomGain = opts.bottomGain ?? 1;
  const rgb = Buffer.alloc(size * size * 3);
  // Two full periods across the tile.
  const period = Math.floor(size / 2);
  const blackW = Math.max(1, Math.round(period * blackFrac));
  for (let y = 0; y < size; y++) {
    const vGain = topGain + (bottomGain - topGain) * (y / Math.max(1, size - 1));
    const shift = skew * (y - size / 2);
    for (let x = 0; x < size; x++) {
      const phase = ((x - shift) % period + period) % period;
      const dark = phase < blackW;
      const base = dark ? 28 : 235;
      const weave = ((x + y * 2) % 5 === 0 ? 1 : 0) * (dark ? 6 : -5);
      const v = Math.max(0, Math.min(255, Math.round((base + weave) * vGain)));
      const i = (y * size + x) * 3;
      rgb[i] = v;
      rgb[i + 1] = v;
      rgb[i + 2] = v;
    }
  }
  return rgb;
}

async function rgbToJpeg(rgb: Buffer, size: number): Promise<Buffer> {
  return sharp(rgb, { raw: { width: size, height: size, channels: 3 } })
    .jpeg({ quality: 95, chromaSubsampling: "4:4:4" })
    .toBuffer();
}

/**
 * Synthetic Sunbrella-like photo: staggered plain-weave lattice (≈8.6px warp, ≈9.3px weft,
 * half-cell stagger, strong relief on black / subtle on white) with a 0.4° tilt and gentle waviness, uneven stripes
 * (white | black | white), top↔bottom and left↔right studio vignette, mild noise.
 */
function makeWovenCabanaSource(size: number): Buffer {
  const rgb = Buffer.alloc(size * size * 3);
  let seed = 1234567;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  // Lattice a1 = (8.6, 0), a2 = (4.3, 9.3) → reciprocal b1, b2 (cycles/px).
  const det = 8.6 * 9.3;
  const b1 = { x: 9.3 / det, y: -4.3 / det };
  const b2 = { x: 0, y: 8.6 / det };
  const th = (0.4 * Math.PI) / 180;
  const b0 = Math.round(size * 0.32);
  const b1x = Math.round(size * 0.82);
  for (let y = 0; y < size; y++) {
    const vy = 1 - 0.35 * Math.pow((y - size / 2) / (size / 2), 2);
    for (let x = 0; x < size; x++) {
      const vx = 1 - 0.2 * (x / size);
      // Tilt + waviness of the fabric in the photo.
      const xr = x * Math.cos(th) - y * Math.sin(th) + 2.5 * Math.sin((2 * Math.PI * y) / 700);
      const yr = x * Math.sin(th) + y * Math.cos(th) + 2.0 * Math.sin((2 * Math.PI * x) / 900);
      const p1 = Math.cos(2 * Math.PI * (b1.x * xr + b1.y * yr));
      const p2 = Math.cos(2 * Math.PI * (b2.x * xr + b2.y * yr));
      const p3 = Math.cos(2 * Math.PI * ((b1.x + b2.x) * xr + (b1.y + b2.y) * yr));
      const dark = x >= b0 && x < b1x;
      // Contrast like the real photo: black yarn shows strong thread relief, white is subtle.
      const weave = 1 + (dark ? 0.2 : 0.05) * (p1 + p2 + p3) + 0.02 * (rand() - 0.5);
      const base: [number, number, number] = dark ? [40, 42, 44] : [222, 228, 235];
      const i = (y * size + x) * 3;
      for (let c = 0; c < 3; c++) rgb[i + c] = Math.max(0, Math.min(255, Math.round(base[c]! * weave * vx * vy)));
    }
  }
  return rgb;
}

describe("w3d-texture-remediation-v1822 stripe gates", () => {
  it("flattens vertical vignette to < 0.5% row-luma variance", () => {
    const rgb = makeVerticalStripeRgb(512, { topGain: 0.82, bottomGain: 0.82 });
    // deepen mid vs edges
    for (let y = 0; y < 512; y++) {
      const edge = Math.min(y, 511 - y) / 256;
      const gain = 0.75 + 0.35 * Math.min(1, edge);
      for (let x = 0; x < 512; x++) {
        const i = (y * 512 + x) * 3;
        rgb[i] = Math.min(255, Math.round(rgb[i]! * gain));
        rgb[i + 1] = Math.min(255, Math.round(rgb[i + 1]! * gain));
        rgb[i + 2] = Math.min(255, Math.round(rgb[i + 2]! * gain));
      }
    }
    expect(rowLumaVariancePct(rgb, 512, 512)).toBeGreaterThan(0.5);
    const flat = flattenVerticalIllumination(rgb, 512, 512, 40);
    expect(rowLumaVariancePct(flat, 512, 512)).toBeLessThan(0.5);
  });

  it("deskews stripe phase drift below 0.5px", () => {
    const skewed = makeVerticalStripeRgb(512, { skewDxPerRow: 0.02 });
    expect(measureStripePhaseDriftPx(skewed, 512, 512)).toBeGreaterThan(0.5);
    const deg = estimateVerticalStripeSkewDeg(skewed, 512, 512);
    const fixed = deskewVerticalStripes(skewed, 512, 512, deg);
    expect(Math.abs(deg)).toBeGreaterThan(0.5);
    expect(measureStripePhaseDriftPx(fixed, 512, 512)).toBeLessThan(0.5);
  });

  it("seamSafePeriodicWrap does not introduce row-band variance spike", () => {
    const rgb = makeVerticalStripeRgb(256, { blackFrac: 0.5 });
    const flat = flattenVerticalIllumination(rgb, 256, 256, 24);
    const before = rowLumaVariancePct(flat, 256, 256);
    const wrapped = seamSafePeriodicWrap(flat, 256);
    const after = rowLumaVariancePct(wrapped, 256, 256);
    expect(after).toBeLessThanOrEqual(before + 0.15);
  });

  it("synthesizeCabanaClassic builds a 2D-woven 25|50|25 tile with flat bars and invisible wrap seams", async () => {
    const result = await synthesizeCabanaClassic(await rgbToJpeg(makeWovenCabanaSource(2048), 2048));
    const m = result.layout;
    expect(Math.abs(m.dutyBlackPct - 50)).toBeLessThanOrEqual(0.5);
    for (let c = 0; c < 3; c++) {
      expect(Math.abs(m.blackMeanRgb[c]! - [34, 36, 38][c]!)).toBeLessThanOrEqual(3);
      expect(Math.abs(m.whiteMeanRgb[c]! - [233, 235, 237][c]!)).toBeLessThanOrEqual(3);
    }
    // Source vignette (35% top↔bottom, 20% left↔right) must be fully divided out.
    expect(m.whiteColumnFlatPct).toBeLessThan(1);
    expect(m.whiteRowFlatPct).toBeLessThan(1);
    expect(m.wrapLrRatio).toBeLessThanOrEqual(1.25);
    expect(m.wrapTbRatio).toBeLessThanOrEqual(1.25);
    // Anti-barcode: real 2D warp + weft, no replicated rows.
    expect(m.weave2dRatio).toBeGreaterThanOrEqual(0.4);
    expect(m.identicalRowFrac).toBeLessThanOrEqual(0.01);
    expect(assertCabanaLayoutGates(m)).toEqual({ ok: true, failures: [] });
    // Internal patch-repeat joins (white/black X, every Y) meet thread-for-thread.
    expect(result.joins.some((j) => j.label === "white-X")).toBe(true);
    expect(result.joins.some((j) => j.label === "black-X")).toBe(true);
    expect(result.joins.some((j) => j.axis === "y")).toBe(true);
    expect(assertWeaveJoinGates(result.joinMetrics)).toEqual({ ok: true, failures: [] });

    const sheet = await renderNxNTiledContactSheet(result.jpeg, { n: 4, cellSize: 512 });
    expect(macroRowBandVarPct(sheet.rgb, sheet.size, sheet.size, 8)).toBeLessThanOrEqual(0.5);
    // No zero-filled / drawn grid lines on the 4x4 sheet's tile boundaries.
    const sheetLayoutCols = sheet.rgb;
    for (const x of [511, 512, 1023, 1024]) {
      let s = 0;
      for (let y = 0; y < sheet.size; y++) s += sheetLayoutCols[(y * sheet.size + x) * 3]!;
      expect(s / sheet.size).toBeGreaterThan(15);
    }

    const crop = await sharp(await renderWrapCrop(result.jpeg, 256, 1792, 512)).metadata();
    expect([crop.width, crop.height]).toEqual([512, 512]);
  }, 120_000);

  it("Cabana layout gates reject 1D row replication (vertical barcode streaks)", async () => {
    const result = await synthesizeCabanaClassic(await rgbToJpeg(makeWovenCabanaSource(2048), 2048));
    const barcode = Buffer.from(result.rgb);
    const row0 = barcode.subarray(0, 2048 * 3);
    for (let y = 1; y < 2048; y++) row0.copy(barcode, y * 2048 * 3);
    const gate = assertCabanaLayoutGates(measureCabanaLayout(barcode));
    expect(gate.ok).toBe(false);
    expect(gate.failures.join(" ")).toMatch(/weave2d|identical adjacent rows/);
  }, 120_000);

  it("weave join gate rejects a thread-phase break at an internal X join", async () => {
    const result = await synthesizeCabanaClassic(await rgbToJpeg(makeWovenCabanaSource(2048), 2048));
    const wj = result.joins.find((j) => j.label === "white-X")!;
    const broken = Buffer.from(result.rgb);
    // Shift everything right of the join by half a weft repeat vertically (phase break).
    const cut = wj.pos + 16;
    for (let y = 0; y < 2048; y++) {
      const sy = (y + 4) % 2048;
      for (let x = cut; x < 1536 - 16; x++) {
        const di = (y * 2048 + x) * 3;
        const si = (sy * 2048 + x) * 3;
        broken[di] = result.rgb[si]!;
        broken[di + 1] = result.rgb[si + 1]!;
        broken[di + 2] = result.rgb[si + 2]!;
      }
    }
    const gate = assertWeaveJoinGates(measureWeaveJoins(broken, 2048, result.joins));
    expect(gate.ok).toBe(false);
    expect(gate.failures.join(" ")).toMatch(/white-X/);
  }, 120_000);

  it("weave join gate rejects a thread-phase break at an internal Y join", async () => {
    const result = await synthesizeCabanaClassic(await rgbToJpeg(makeWovenCabanaSource(2048), 2048));
    const broken = Buffer.from(result.rgb);
    // Slide the left black bar 4px sideways between the Y joins (rows 32..1023): ~½ thread.
    for (let y = 32; y < 1024; y++) {
      for (let x = 16; x < 496; x++) {
        const di = (y * 2048 + x) * 3;
        const si = (y * 2048 + x + 4) * 3;
        broken[di] = result.rgb[si]!;
        broken[di + 1] = result.rgb[si + 1]!;
        broken[di + 2] = result.rgb[si + 2]!;
      }
    }
    const gate = assertWeaveJoinGates(measureWeaveJoins(broken, 2048, result.joins));
    expect(gate.ok).toBe(false);
    expect(gate.failures.join(" ")).toMatch(/black-Y/);
  }, 120_000);

  it("Cabana layout gates reject a zero-filled seam line", async () => {
    const result = await synthesizeCabanaClassic(await rgbToJpeg(makeWovenCabanaSource(2048), 2048));
    const lined = Buffer.from(result.rgb);
    for (let x = 0; x < 2048; x++) {
      const i = (0 * 2048 + x) * 3;
      lined[i] = 0;
      lined[i + 1] = 0;
      lined[i + 2] = 0;
    }
    const gate = assertCabanaLayoutGates(measureCabanaLayout(lined));
    expect(gate.ok).toBe(false);
    expect(gate.failures.join(" ")).toMatch(/grid line|wrap T↔B/);
  }, 120_000);

  it("measureDutyBlackPct reads ~50 on balanced tile", () => {
    const rgb = makeVerticalStripeRgb(512, { blackFrac: 0.5 });
    const duty = measureDutyBlackPct(rgb, 512, 512);
    expect(Math.abs(duty - 50)).toBeLessThan(3);
  });
});

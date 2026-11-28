import { describe, expect, it } from "vitest";
import {
  detectPollutedSwatchFrame,
  detectSyntheticThreeBandStripe,
} from "../scripts/ops/lib/swatch-pollution-detect";

const W = 640;

/** Deterministic PRNG so the fixtures never flake. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0xffffffff;
  };
}

function make(w: number, h: number, pixel: (x: number, y: number, noise: number) => [number, number, number]): Buffer {
  const rand = rng(42);
  const buf = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = pixel(x, y, rand() - 0.5);
      const i = (y * w + x) * 3;
      buf[i] = Math.max(0, Math.min(255, Math.round(r)));
      buf[i + 1] = Math.max(0, Math.min(255, Math.round(g)));
      buf[i + 2] = Math.max(0, Math.min(255, Math.round(b)));
    }
  }
  return buf;
}

/** Fabric-ish texture: base colour + fine noise. */
function fabric(base: [number, number, number], amp = 14) {
  return (_x: number, _y: number, n: number): [number, number, number] => [
    base[0] + n * amp,
    base[1] + n * amp,
    base[2] + n * amp,
  ];
}

type Chrome = { dark?: boolean; ring?: boolean; handles?: boolean };

/** Bake the Intake overlay (mask + glow ring + corner grips) into a base texture. */
function polluted(base: (x: number, y: number, n: number) => [number, number, number], insetFrac: number, chrome: Chrome) {
  const lo = Math.round(W * insetFrac);
  const hi = W - 1 - lo;
  const ring = 4;
  const grip = 22;
  return make(W, W, (x, y, n) => {
    let [r, g, b] = base(x, y, n);
    const inside = x >= lo && x <= hi && y >= lo && y <= hi;
    if (chrome.dark && !inside) {
      r *= 0.4;
      g *= 0.4;
      b *= 0.4;
    }
    const onRing =
      inside && (x < lo + ring || x > hi - ring || y < lo + ring || y > hi - ring);
    if (chrome.ring && onRing) return [250, 250, 235];
    if (chrome.handles) {
      const nearX = Math.abs(x - lo) <= grip / 2 || Math.abs(x - hi) <= grip / 2;
      const nearY = Math.abs(y - lo) <= grip / 2 || Math.abs(y - hi) <= grip / 2;
      if (nearX && nearY) return [255, 255, 255];
    }
    return [r, g, b];
  });
}

describe("detectPollutedSwatchFrame — clean swatches", () => {
  it("passes a mid-tone fabric", () => {
    const rgb = make(W, W, fabric([150, 140, 120]));
    expect(detectPollutedSwatchFrame(rgb, W, W)).toEqual({ polluted: false });
  });

  it("passes a legitimately dark solid (black canvas / powder)", () => {
    const rgb = make(W, W, fabric([22, 22, 24], 8));
    expect(detectPollutedSwatchFrame(rgb, W, W).polluted).toBe(false);
  });

  it("passes Cabana-style vertical black/white stripes", () => {
    const rgb = make(W, W, (x) => (Math.floor(x / 40) % 2 === 0 ? [240, 240, 240] : [15, 15, 15]));
    expect(detectPollutedSwatchFrame(rgb, W, W).polluted).toBe(false);
  });

  it("passes a gentle radial vignette (gradual, not a sharp mask)", () => {
    const rgb = make(W, W, (x, y, n) => {
      const d = Math.hypot(x - W / 2, y - W / 2) / (W / 2);
      const k = 1 - 0.25 * Math.min(1, d);
      return [150 * k + n * 10, 140 * k + n * 10, 120 * k + n * 10];
    });
    expect(detectPollutedSwatchFrame(rgb, W, W).polluted).toBe(false);
  });

  it("ignores undersized / malformed buffers", () => {
    expect(detectPollutedSwatchFrame(Buffer.alloc(10), 4, 4).polluted).toBe(false);
    expect(detectPollutedSwatchFrame(Buffer.alloc(10), 640, 640).polluted).toBe(false);
  });
});

describe("detectPollutedSwatchFrame — baked overlay chrome", () => {
  const base = fabric([170, 160, 140]);

  it("flags a darkened perimeter and suggests a ~15-17% crop inset", () => {
    const rgb = polluted(base, 0.15, { dark: true });
    const r = detectPollutedSwatchFrame(rgb, W, W);
    expect(r.polluted).toBe(true);
    expect(r.reason).toMatch(/dark_perimeter/);
    expect(r.cropInsetFrac).toBeGreaterThanOrEqual(0.14);
    expect(r.cropInsetFrac).toBeLessThanOrEqual(0.19);
  });

  it("flags mask + glow ring + corner handles, reporting every signal", () => {
    const rgb = polluted(base, 0.15, { dark: true, ring: true, handles: true });
    const r = detectPollutedSwatchFrame(rgb, W, W);
    expect(r.polluted).toBe(true);
    expect(r.reason).toMatch(/dark_perimeter/);
    expect(r.reason).toMatch(/glow_ring/);
    expect(r.reason).toMatch(/corner_handles/);
  });

  it("flags a dark-skinned swatch with the mask baked in", () => {
    const rgb = polluted(fabric([70, 66, 62], 10), 0.15, { dark: true, ring: true });
    expect(detectPollutedSwatchFrame(rgb, W, W).polluted).toBe(true);
  });

  it("flags ring + handles even when the mask was subtle/absent", () => {
    const rgb = polluted(base, 0.16, { ring: true, handles: true });
    const r = detectPollutedSwatchFrame(rgb, W, W);
    expect(r.polluted).toBe(true);
    expect(r.cropInsetFrac).toBeGreaterThanOrEqual(0.14);
    expect(r.cropInsetFrac).toBeLessThanOrEqual(0.2);
  });

  it("flags a lone glow ring (no mask, no handles) at a consistent inset", () => {
    const rgb = polluted(base, 0.16, { ring: true });
    const r = detectPollutedSwatchFrame(rgb, W, W);
    expect(r.polluted).toBe(true);
    expect(r.reason).toMatch(/glow_ring/);
  });

  it("flags a near-white swatch whose mask only dims the rim slightly (L 255 → ~245)", () => {
    const rgb = make(W, W, (x, y, n) => {
      const lo = Math.round(W * 0.05);
      const inside = x >= lo && x < W - lo && y >= lo && y < W - lo;
      const v = 252 + n * 3;
      return inside ? [v, v, v] : [v * 0.955, v * 0.955, v * 0.955];
    });
    expect(detectPollutedSwatchFrame(rgb, W, W).polluted).toBe(true);
  });

  it("works on a 512px thumbnail", () => {
    const small = 512;
    const rgb = make(small, small, (x, y, n) => {
      const lo = Math.round(small * 0.15);
      const inside = x >= lo && x < small - lo && y >= lo && y < small - lo;
      const v = 160 + n * 12;
      return inside ? [v, v, v] : [v * 0.4, v * 0.4, v * 0.4];
    });
    expect(detectPollutedSwatchFrame(rgb, small, small).polluted).toBe(true);
  });
});

describe("detectSyntheticThreeBandStripe", () => {
  it("detects the 3-horizontal-band placeholder", () => {
    const rgb = make(W, W, (_x, y, n) => {
      const v = y < W / 3 ? 215 : y < (2 * W) / 3 ? 185 : 205;
      return [v + n * 2, v + n * 2, v + n * 2];
    });
    expect(detectSyntheticThreeBandStripe(rgb, W, W)).toBe(true);
  });

  it("rejects a real textured fabric", () => {
    const rgb = make(W, W, fabric([200, 200, 205], 30));
    expect(detectSyntheticThreeBandStripe(rgb, W, W)).toBe(false);
  });

  it("rejects vertical stripes (Cabana)", () => {
    const rgb = make(W, W, (x) => (Math.floor(x / 40) % 2 === 0 ? [240, 240, 240] : [15, 15, 15]));
    expect(detectSyntheticThreeBandStripe(rgb, W, W)).toBe(false);
  });
});

/**
 * 64-bit perceptual difference hash via `sharp` (PR #42 Tier-1).
 * Hamming distance ≤ 3 ⇒ near-duplicate photos.
 */

import { createHash } from "node:crypto";

export const DHASH_NEAR_DUP_THRESHOLD = 3;

/** Pure Hamming distance between two hex digests of equal length. */
export function hammingDistanceHex(a: string, b: string): number {
  const left = a.trim().toLowerCase();
  const right = b.trim().toLowerCase();
  if (!left || !right || left.length !== right.length) return Number.POSITIVE_INFINITY;
  let dist = 0;
  for (let i = 0; i < left.length; i += 1) {
    const x = parseInt(left[i]!, 16) ^ parseInt(right[i]!, 16);
    dist += bitCount4(x);
  }
  return dist;
}

function bitCount4(n: number): number {
  let c = 0;
  let v = n & 0xf;
  while (v) {
    c += v & 1;
    v >>= 1;
  }
  return c;
}

export function isNearDuplicateDhash(
  a: string,
  b: string,
  threshold = DHASH_NEAR_DUP_THRESHOLD,
): boolean {
  return hammingDistanceHex(a, b) <= threshold;
}

/**
 * Compute 64-bit dHash hex for an image buffer.
 * Grayscale 9×8 → compare adjacent pixels horizontally → 64 bits.
 */
export async function computeDhash64(imageBytes: Buffer): Promise<string> {
  const sharp = (await import("sharp")).default;
  const { data, info } = await sharp(imageBytes)
    .grayscale()
    .resize(9, 8, { fit: "fill" })
    .raw()
    .toBuffer({ resolveWithObject: true });

  if (info.width !== 9 || info.height !== 8) {
    throw new Error(`dHash resize failed: got ${info.width}×${info.height}`);
  }

  // Build 64-bit hex without BigInt literals (tsconfig target < ES2020).
  const bits: number[] = [];
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      const left = data[y * 9 + x]!;
      const right = data[y * 9 + x + 1]!;
      bits.push(left > right ? 1 : 0);
    }
  }
  let hex = "";
  for (let i = 0; i < 64; i += 4) {
    const nibble =
      (bits[i]! << 3) | (bits[i + 1]! << 2) | (bits[i + 2]! << 1) | bits[i + 3]!;
    hex += nibble.toString(16);
  }
  return hex;
}

/** Fast content fingerprint when dHash is unnecessary (exact byte match). */
export function sha256Hex(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * White / studio backdrop heuristic: corner sample mean luminance ≥ threshold.
 * Used for `#28191` taylor-chair-img-3 and similar cutouts.
 */
export async function isStudioBackdropSuspect(
  imageBytes: Buffer,
  opts?: { luminanceThreshold?: number; cornerSamplePx?: number },
): Promise<{ suspect: boolean; meanCornerLuma: number }> {
  const sharp = (await import("sharp")).default;
  const threshold = opts?.luminanceThreshold ?? 245;
  const sample = opts?.cornerSamplePx ?? 12;
  const { data, info } = await sharp(imageBytes)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const w = info.width;
  const h = info.height;
  const channels = info.channels;
  if (w < sample * 2 || h < sample * 2) {
    return { suspect: false, meanCornerLuma: 0 };
  }

  const corners: Array<[number, number]> = [
    [0, 0],
    [w - sample, 0],
    [0, h - sample],
    [w - sample, h - sample],
  ];

  let sum = 0;
  let count = 0;
  for (const [ox, oy] of corners) {
    for (let y = oy; y < oy + sample; y += 1) {
      for (let x = ox; x < ox + sample; x += 1) {
        const i = (y * w + x) * channels;
        const r = data[i]!;
        const g = data[i + 1]!;
        const b = data[i + 2]!;
        sum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
        count += 1;
      }
    }
  }
  const meanCornerLuma = count ? sum / count : 0;
  return { suspect: meanCornerLuma >= threshold, meanCornerLuma };
}

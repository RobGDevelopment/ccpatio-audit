import sharp from "sharp";

/**
 * Share (0–100) of opaque pixels in a canvas screenshot that read as the gold / yellow frame tint
 * (warm red and green well above blue). Returns -1 when there is no usable image.
 */
export async function yellowPctFromPng(buf: Buffer | null): Promise<number> {
  if (!buf || buf.length < 100) return -1;
  const { data, info } = await sharp(buf)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let yellow = 0;
  let opaque = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    const a = info.channels === 4 ? data[i + 3]! : 255;
    if (a < 20) continue;
    opaque++;
    const r = data[i]!;
    const g = data[i + 1]!;
    const b = data[i + 2]!;
    if (r > 160 && g > 120 && b < 120 && r - b > 40 && g - b > 20) yellow++;
  }
  return opaque ? (100 * yellow) / opaque : 0;
}

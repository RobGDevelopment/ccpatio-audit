/**
 * Phase 5.1 — strip EXIF / XMP / IPTC (incl. camera GPS) from photographer image
 * masters committed to the PUBLIC `cad-models` bucket.
 *
 * - Sniffs real magic bytes (JPEG / PNG / WebP); anything else is left untouched.
 * - Auto-orients (`.rotate()`) so dropping the EXIF Orientation tag never turns a
 *   photo sideways, keeps the ICC colour profile, and never downscales.
 * - Only re-encodes when there is metadata to remove or an orientation to bake;
 *   a clean master is returned byte-for-byte (no generation loss).
 * - Verifies the output carries no EXIF / XMP / IPTC before returning it.
 */
import sharp from "sharp";

export type ImageMasterFormat = "jpeg" | "png" | "webp";

const CONTENT_TYPE: Record<ImageMasterFormat, string> = {
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

/** Hard ceiling on decoded pixels (matches the photo pipeline's 52 MP guard ×4 headroom). */
const STRIP_MAX_PIXELS = 268_402_689;

export function sniffImageMasterFormat(bytes: Uint8Array | null | undefined): ImageMasterFormat | null {
  if (!bytes || bytes.byteLength < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "png";
  }
  if (
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x45 && // E
    bytes[10] === 0x42 && // B
    bytes[11] === 0x50 // P
  ) {
    return "webp";
  }
  return null;
}

export type StripImageMasterResult =
  | { kind: "not_image" }
  | {
      kind: "clean";
      format: ImageMasterFormat;
      contentType: string;
      width: number | null;
      height: number | null;
    }
  | {
      kind: "stripped";
      format: ImageMasterFormat;
      contentType: string;
      bytes: Buffer;
      width: number;
      height: number;
    };

export async function stripImageMasterMetadata(
  input: Uint8Array,
): Promise<StripImageMasterResult> {
  const format = sniffImageMasterFormat(input);
  if (!format) return { kind: "not_image" };

  const meta = await sharp(input, { limitInputPixels: STRIP_MAX_PIXELS }).metadata();
  const orientation = typeof meta.orientation === "number" ? meta.orientation : 1;
  const hasMetadata = Boolean(meta.exif || meta.xmp || meta.iptc);
  if (!hasMetadata && orientation === 1) {
    return {
      kind: "clean",
      format,
      contentType: CONTENT_TYPE[format],
      width: meta.width ?? null,
      height: meta.height ?? null,
    };
  }

  let pipeline = sharp(input, { limitInputPixels: STRIP_MAX_PIXELS }).rotate().keepIccProfile();
  pipeline =
    format === "png"
      ? pipeline.png({ compressionLevel: 9 })
      : format === "webp"
        ? pipeline.webp({ quality: 95 })
        : pipeline.jpeg({ quality: 95, chromaSubsampling: "4:4:4", mozjpeg: true });
  const out = await pipeline.toBuffer({ resolveWithObject: true });

  const check = await sharp(out.data).metadata();
  if (check.exif || check.xmp || check.iptc) {
    throw new Error("Image metadata strip verification failed; nothing was saved.");
  }
  return {
    kind: "stripped",
    format,
    contentType: CONTENT_TYPE[format],
    bytes: out.data,
    width: out.info.width,
    height: out.info.height,
  };
}

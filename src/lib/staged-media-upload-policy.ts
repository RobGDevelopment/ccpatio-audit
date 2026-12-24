/**
 * Phase 5.1 — pure client/server policy for the Desktop Master Catalog staged
 * photo replace (`StagedMediaReplacePanel`). No DOM, no IO.
 */
import { IMAGE_MAX_BYTES } from "@/server/assets/presign-policy";

export const STAGED_IMAGE_MAX_BYTES = IMAGE_MAX_BYTES;

/** Plain-English refusal shown before any presign when a photo is over 50 MiB. */
export function stagedImageTooLargeMessage(byteSize: number): string {
  const mb = Math.max(0, byteSize) / (1024 * 1024);
  return `This photo is ${mb.toFixed(1)} MB. Photos must be 50 MB or smaller — export a smaller original (for example 12 MP JPEG) and try again. Your current image was kept.`;
}

/** Returns the refusal message when the file is over the 50 MiB image cap, else null. */
export function checkStagedImageSize(file: { size: number }): string | null {
  return file.size > STAGED_IMAGE_MAX_BYTES ? stagedImageTooLargeMessage(file.size) : null;
}

/**
 * Product photographer masters (`product_3d` images) with no crop and no visual
 * tune upload the ORIGINAL bytes: the browser `<canvas>` re-encode is lossy and
 * would throw away resolution / quality. Metadata (EXIF / GPS) is stripped
 * server-side at commit instead.
 */
export function shouldSkipBrowserReencode(input: {
  kind: "finish_swatch" | "product_3d";
  needsSquareCrop: boolean;
  hasTuneAdjustments: boolean;
}): boolean {
  return input.kind === "product_3d" && !input.needsSquareCrop && !input.hasTuneAdjustments;
}

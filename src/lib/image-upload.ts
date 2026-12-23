/**
 * Packet F1 — shared presigned image upload policy + browser helpers.
 *
 * Every product-image upload (Dictionary thumbnail, Factory BOM still, Showroom stock photo)
 * goes browser -> signed Supabase PUT -> server "attach" action that only receives the object
 * key. No binary ever crosses a Server Action (1 MB body limit) and nothing is base64-encoded.
 *
 * Pure functions here are shared by the server actions (path minting + validation). The
 * browser-only helpers (`normalizeImageForUpload`, `putFileToSignedUrl`) never touch the DOM
 * at import time, so this module is safe to import from "use server" files and from tests.
 */
import { IMAGE_MAX_BYTES } from "@/server/assets/presign-policy";

export const IMAGE_UPLOAD_BUCKET = "product-images";
/** 50 MiB — the product-images bucket cap from Packet F3. */
export const IMAGE_UPLOAD_MAX_BYTES = IMAGE_MAX_BYTES;
export const IMAGE_UPLOAD_CAP_LABEL = "50 MB";
/** HEIC / HEIF are converted to JPEG at this quality before presign. */
export const HEIC_JPEG_QUALITY = 0.92;
/**
 * iOS Safari refuses canvases above ~16.7 MP; a 48 MP iPhone HEIC must be scaled down to fit
 * or `toBlob` returns null.
 */
export const HEIC_MAX_CANVAS_PIXELS = 16_777_216;

export const IMAGE_UPLOAD_MIME_EXT = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
} as const;
export type ImageUploadMime = keyof typeof IMAGE_UPLOAD_MIME_EXT;

/** File-picker accept list: storage MIME types plus HEIC/HEIF (converted client-side first). */
export const IMAGE_PICKER_ACCEPT =
  "image/jpeg,image/png,image/webp,image/gif,image/avif,image/heic,image/heif,.jpg,.jpeg,.png,.webp,.gif,.avif,.heic,.heif";

export type ImageUploadScope = "dictionary" | "factory-bom" | "showroom";
export const IMAGE_UPLOAD_SCOPES: readonly ImageUploadScope[] = [
  "dictionary",
  "factory-bom",
  "showroom",
];

const SKU_RE = /^[A-Z0-9][A-Z0-9._-]{0,79}$/;
const EXT_FROM_NAME: Record<string, ImageUploadMime> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
};

export function uploadSku(raw: string): string | null {
  const sku = String(raw ?? "").trim().toUpperCase();
  return SKU_RE.test(sku) ? sku : null;
}

function isUploadMime(value: string): value is ImageUploadMime {
  return Object.prototype.hasOwnProperty.call(IMAGE_UPLOAD_MIME_EXT, value);
}

/** Storage content type for a (post-normalization) file, from its MIME or extension. */
export function imageUploadContentType(file: { name: string; type: string }): ImageUploadMime | null {
  const type = (file.type || "").trim().toLowerCase();
  if (isUploadMime(type)) return type;
  const dot = file.name.lastIndexOf(".");
  const ext = dot >= 0 ? file.name.slice(dot + 1).toLowerCase() : "";
  return EXT_FROM_NAME[ext] ?? null;
}

export function validateImageUploadRequest(input: {
  contentType: string;
  byteSize: number;
}): { ok: true; mime: ImageUploadMime; ext: string } | { ok: false; error: string } {
  const mime = String(input.contentType ?? "").trim().toLowerCase();
  if (mime === "image/heic" || mime === "image/heif") {
    return { ok: false, error: "HEIC must be converted to JPEG in the browser before upload." };
  }
  if (!isUploadMime(mime)) {
    return { ok: false, error: "Use a JPG, PNG, WebP, GIF or AVIF image." };
  }
  if (!Number.isFinite(input.byteSize) || input.byteSize <= 0) {
    return { ok: false, error: "Choose an image file." };
  }
  if (input.byteSize > IMAGE_UPLOAD_MAX_BYTES) {
    return { ok: false, error: `Image must be ${IMAGE_UPLOAD_CAP_LABEL} or smaller.` };
  }
  return { ok: true, mime, ext: IMAGE_UPLOAD_MIME_EXT[mime] };
}

function randomSuffix(): string {
  const bytes = new Uint8Array(6);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Server-minted, versioned object key: `<scope>/<SKU>/<epochMs>-<rand>.<ext>`.
 * A new key per upload means no CDN/browser cache ever serves the previous photo, and a
 * signed URL can never overwrite a root `{SKU}.jpg` another surface depends on.
 */
export function buildVersionedImagePath(input: {
  scope: ImageUploadScope;
  sku: string;
  ext: string;
  now?: number;
  rand?: string;
}): string | null {
  const sku = uploadSku(input.sku);
  if (!sku || !IMAGE_UPLOAD_SCOPES.includes(input.scope)) return null;
  const ext = String(input.ext ?? "").toLowerCase();
  if (!Object.values(IMAGE_UPLOAD_MIME_EXT).includes(ext as never)) return null;
  const now = Math.trunc(input.now ?? Date.now());
  const rand = (input.rand ?? randomSuffix()).toLowerCase();
  if (!/^[a-z0-9]{6,16}$/.test(rand)) return null;
  return `${input.scope}/${sku}/${now}-${rand}.${ext}`;
}

function escapeRe(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** True only for a key this module would have minted for exactly this scope + SKU. */
export function isVersionedImagePathFor(scope: ImageUploadScope, rawSku: string, path: string): boolean {
  const sku = uploadSku(rawSku);
  if (!sku || typeof path !== "string") return false;
  const re = new RegExp(
    `^${escapeRe(scope)}/${escapeRe(sku)}/\\d{10,16}-[a-z0-9]{6,16}\\.(jpg|png|webp|gif|avif)$`,
  );
  return re.test(path);
}

/** Post-PUT object check shared by every attach action. */
export function checkUploadedImageObject(
  info: { size: number | null; contentType: string | null } | null,
): { ok: true } | { ok: false; error: string } {
  if (!info) return { ok: false, error: "Uploaded image was not found in storage. Upload again." };
  if (info.size !== null && info.size > IMAGE_UPLOAD_MAX_BYTES) {
    return { ok: false, error: `Image must be ${IMAGE_UPLOAD_CAP_LABEL} or smaller.` };
  }
  const type = (info.contentType ?? "").toLowerCase();
  if (type && !isUploadMime(type)) {
    return { ok: false, error: "Stored object is not a supported image type." };
  }
  return { ok: true };
}

/** `?v=` cache-bust from the key's epoch, so repeat renders of the same upload stay cacheable. */
export function cacheBustedImageUrl(publicUrl: string, path: string): string {
  const stamp = /\/(\d{10,16})-/.exec(path)?.[1];
  if (!stamp) return publicUrl;
  return `${publicUrl}${publicUrl.includes("?") ? "&" : "?"}v=${stamp}`;
}

// ── Browser helpers ──────────────────────────────────────────────────────────

export function isHeicFile(file: { name: string; type: string }): boolean {
  const type = (file.type || "").toLowerCase();
  if (type === "image/heic" || type === "image/heif" || type === "image/heic-sequence") return true;
  return /\.(heic|heif)$/i.test(file.name);
}

export function heicTargetSize(
  width: number,
  height: number,
  maxPixels = HEIC_MAX_CANVAS_PIXELS,
): { width: number; height: number } {
  const area = width * height;
  if (!(width > 0 && height > 0) || area <= maxPixels) {
    return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
  }
  const scale = Math.sqrt(maxPixels / area);
  return {
    width: Math.max(1, Math.floor(width * scale)),
    height: Math.max(1, Math.floor(height * scale)),
  };
}

export const HEIC_UNSUPPORTED_MESSAGE =
  "This browser cannot read HEIC photos. Export the photo as JPEG (iPhone: Settings → Camera → Formats → Most Compatible) and try again.";

type DecodedImage = { source: CanvasImageSource; width: number; height: number; close?: () => void };

async function decodeImage(file: Blob): Promise<DecodedImage> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
    } catch {
      // Safari < 17 decodes HEIC in <img> but not createImageBitmap: fall through.
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("decode failed"));
      img.src = url;
    });
    if (!img.naturalWidth || !img.naturalHeight) throw new Error("decode failed");
    return { source: img, width: img.naturalWidth, height: img.naturalHeight };
  } finally {
    // Safe after onload: the decoded image no longer needs the blob URL.
    URL.revokeObjectURL(url);
  }
}

/**
 * HEIC/HEIF -> JPEG (0.92) in the browser via createImageBitmap / <img> + canvas. Safari/iOS
 * decode HEIC natively; Chrome/Android do not, and get a clear message instead of a silent
 * failure. Never relies on server `sharp` (Vercel's Linux build has no HEVC codec).
 * Non-HEIC files are returned untouched.
 */
export async function normalizeImageForUpload(file: File): Promise<File> {
  if (!isHeicFile(file)) return file;
  let decoded: DecodedImage;
  try {
    decoded = await decodeImage(file);
  } catch {
    throw new Error(HEIC_UNSUPPORTED_MESSAGE);
  }
  try {
    const size = heicTargetSize(decoded.width, decoded.height);
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error(HEIC_UNSUPPORTED_MESSAGE);
    ctx.drawImage(decoded.source, 0, 0, size.width, size.height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", HEIC_JPEG_QUALITY),
    );
    canvas.width = 0;
    canvas.height = 0;
    if (!blob) throw new Error(HEIC_UNSUPPORTED_MESSAGE);
    const base = file.name.replace(/\.[^.]+$/, "") || "photo";
    return new File([blob], `${base}.jpg`, { type: "image/jpeg", lastModified: file.lastModified });
  } finally {
    decoded.close?.();
  }
}

/** PUT the file to a Supabase signed upload URL. Returns a readable error, never throws. */
export async function putFileToSignedUrl(
  signedUrl: string,
  file: Blob,
  contentType: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const res = await fetchImpl(signedUrl, {
      method: "PUT",
      headers: { "Content-Type": contentType },
      body: file,
    });
    if (res.ok) return { ok: true };
    let detail = "";
    try {
      const json = (await res.json()) as { message?: string; error?: string };
      detail = String(json.message ?? json.error ?? "");
    } catch {
      /* non-JSON body */
    }
    if (res.status === 413) {
      return { ok: false, error: `Image must be ${IMAGE_UPLOAD_CAP_LABEL} or smaller.` };
    }
    return {
      ok: false,
      error: `Storage upload failed (HTTP ${res.status})${detail ? `: ${detail.slice(0, 160)}` : ""}`,
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: `Storage upload failed: ${error instanceof Error ? error.message : "network error"}`,
    };
  }
}

/**
 * Full browser flow: normalize HEIC -> resolve content type -> request signed URL -> PUT ->
 * attach. `request` / `attach` are the surface's own server actions.
 */
export async function uploadImageViaSignedUrl<A extends { ok: boolean }>(input: {
  file: File;
  request: (meta: {
    contentType: ImageUploadMime;
    byteSize: number;
  }) => Promise<{ ok: true; path: string; signedUrl: string } | { ok: false; error: string }>;
  attach: (path: string) => Promise<A>;
  fetchImpl?: typeof fetch;
}): Promise<A | { ok: false; error: string }> {
  let file: File;
  try {
    file = await normalizeImageForUpload(input.file);
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : HEIC_UNSUPPORTED_MESSAGE };
  }
  const contentType = imageUploadContentType(file);
  if (!contentType) return { ok: false, error: "Use a JPG, PNG, WebP, GIF, AVIF or HEIC image." };
  if (file.size > IMAGE_UPLOAD_MAX_BYTES) {
    return { ok: false, error: `Image must be ${IMAGE_UPLOAD_CAP_LABEL} or smaller.` };
  }
  const requested = await input.request({ contentType, byteSize: file.size });
  if (!requested.ok) return requested;
  const put = await putFileToSignedUrl(requested.signedUrl, file, contentType, input.fetchImpl);
  if (!put.ok) return put;
  return input.attach(requested.path);
}

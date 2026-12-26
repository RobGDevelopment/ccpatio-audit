/**
 * Pure validators for Tab 1 Intake signed uploads (renders / glb / spec pdf / swatches).
 *
 * Packet F3 (phase 2):
 *   - photos and spec PDFs cap at 50 MiB (52_428_800), 3D at 100 MiB
 *   - MP4 / WebM product video is disabled for Phase 2 (rejected at sign time)
 *   - spec / tear-sheet PDFs route to the PUBLIC `product-specs` bucket; customer order
 *     documents stay on the PRIVATE `product-documents` bucket (never signed from intake)
 */
import {
  FINISH_BUCKET,
  IMAGE_MAX_BYTES,
  MODEL_MAX_BYTES,
  PDF_MAX_BYTES,
  PRODUCT_3D_BUCKET,
  PRODUCT_DOCUMENTS_BUCKET,
  PRODUCT_SPECS_BUCKET,
  isPublicStorageBucket,
} from "@/server/assets/presign-policy";

export const INTAKE_KINDS = [
  "finish_swatch",
  "product_render",
  "product_video",
  "product_3d",
  "product_pdf",
] as const;
export type IntakeKind = (typeof INTAKE_KINDS)[number];

export const INTAKE_IMAGE_MAX = IMAGE_MAX_BYTES;
export const INTAKE_MODEL_MAX = MODEL_MAX_BYTES;
export const INTAKE_PDF_MAX = PDF_MAX_BYTES;
/** Phase 2: product video uploads are disabled (kept as a kind only to return a clear 400). */
export const INTAKE_VIDEO_ENABLED = false;
export const INTAKE_VIDEO_DISABLED_REASON =
  "Product video (.mp4 / .webm) uploads are disabled for Phase 2. Use photos, a .glb model or a spec PDF.";

const IMAGE_EXTS = new Set(["jpg", "jpeg", "png", "webp"]);
const VIDEO_EXTS = new Set(["mp4", "webm", "mov", "m4v"]);
const MODEL_EXTS = new Set(["glb", "usdz"]);
const PDF_EXTS = new Set(["pdf"]);

const DENIED = new Set([
  "svg", "html", "htm", "js", "mjs", "exe", "bat", "cmd", "php", "sh", "ps1",
]);

export type IntakePlan =
  | {
      ok: true;
      kind: IntakeKind;
      bucket: string;
      path: string;
      contentType: string;
      byteSize: number;
      ext: string;
    }
  | { ok: false; status: 400; reason: string };

function extOf(filename: string): string {
  const parts = filename.toLowerCase().split(".");
  return parts.length > 1 ? (parts.pop() ?? "") : "";
}

function randomSuffix(): string {
  return Math.random().toString(36).slice(2, 10);
}

export function intakeSubject(raw: unknown): string {
  return (
    String(raw ?? "intake")
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9._-]+/g, "-")
      .slice(0, 64) || "intake"
  );
}

export function planIntakeUpload(input: {
  kind: unknown;
  filename: unknown;
  contentType?: unknown;
  byteSize: unknown;
  sku?: unknown;
  woo_sku?: unknown;
}): IntakePlan {
  if (typeof input.kind !== "string" || !(INTAKE_KINDS as readonly string[]).includes(input.kind)) {
    return { ok: false, status: 400, reason: "Invalid intake kind" };
  }
  const kind = input.kind as IntakeKind;
  if (typeof input.filename !== "string" || !input.filename.trim()) {
    return { ok: false, status: 400, reason: "filename required" };
  }
  if (typeof input.byteSize !== "number" || !Number.isFinite(input.byteSize) || input.byteSize <= 0) {
    return { ok: false, status: 400, reason: "byteSize required" };
  }
  const filename = input.filename.trim();
  const ext = extOf(filename);
  if (!ext || DENIED.has(ext) || filename.toLowerCase().split(".").some((p) => DENIED.has(p))) {
    return { ok: false, status: 400, reason: `Extension .${ext || "?"} not allowed` };
  }
  if (kind === "product_video" || VIDEO_EXTS.has(ext)) {
    return { ok: false, status: 400, reason: INTAKE_VIDEO_DISABLED_REASON };
  }

  const subject = intakeSubject(input.woo_sku ?? input.sku);

  let bucket: string;
  let max: number;
  let contentType: string;
  let pathPrefix: string;

  if (kind === "finish_swatch" || kind === "product_render") {
    if (!IMAGE_EXTS.has(ext)) {
      return { ok: false, status: 400, reason: "Expected image .jpg/.png/.webp" };
    }
    bucket = FINISH_BUCKET;
    max = INTAKE_IMAGE_MAX;
    contentType = ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg";
    pathPrefix = kind === "finish_swatch" ? `intake/finish/${subject}` : `intake/renders/${subject}`;
  } else if (kind === "product_3d") {
    if (!MODEL_EXTS.has(ext)) {
      return { ok: false, status: 400, reason: "Expected 3D .glb/.usdz" };
    }
    bucket = PRODUCT_3D_BUCKET;
    max = INTAKE_MODEL_MAX;
    contentType = ext === "usdz" ? "model/vnd.usdz+zip" : "model/gltf-binary";
    pathPrefix = `intake/3d/${subject}`;
  } else {
    // product_pdf: public storefront spec / tear sheet. Customer order docs never come through intake.
    if (!PDF_EXTS.has(ext)) {
      return { ok: false, status: 400, reason: "Expected .pdf" };
    }
    bucket = PRODUCT_SPECS_BUCKET;
    max = INTAKE_PDF_MAX;
    contentType = "application/pdf";
    pathPrefix = `intake/specs/${subject}`;
  }

  if (input.byteSize > max) {
    return { ok: false, status: 400, reason: `File exceeds ${Math.round(max / (1024 * 1024))}MB limit` };
  }

  const path = `${pathPrefix}/${Date.now()}-${randomSuffix()}.${ext}`;
  return {
    ok: true,
    kind,
    bucket,
    path,
    contentType,
    byteSize: input.byteSize,
    ext,
  };
}

/** Listing (ecommerce_listings SSOT) column a committed intake object may be persisted into. */
export type IntakeListingField = "gallery_image_urls" | "storefront_install_pdf_url";

export type IntakeCommitTarget =
  | {
      ok: true;
      bucket: string;
      /** Resolved intake folder prefix, e.g. `intake/renders/`. */
      prefix: string;
      /** Public CDN URL may be minted (product-images / product-specs / cad-models only). */
      publicRead: boolean;
      /** Upper-cased subject segment (the Woo SKU the sign route was given). */
      subject: string;
      /** null: storage only (swatches go through crop/approve, 3D through the governed Asset Studio commit). */
      listingField: IntakeListingField | null;
    }
  | { ok: false; status: 400; reason: string };

const INTAKE_PATH_RE =
  /^intake\/(finish|renders|3d|specs|pdf|video)\/([A-Za-z0-9._-]{1,64})\/\d{10,16}-[a-z0-9]{1,16}\.([a-z0-9]{2,5})$/;

/**
 * Commit-time guard: the client-supplied bucket/path must be exactly a shape `planIntakeUpload`
 * issues (or a legacy pre-F3 private PDF). Decides public-URL minting and listing persistence.
 */
export function resolveIntakeCommitTarget(input: { bucket: unknown; path: unknown }): IntakeCommitTarget {
  const bad = (reason: string): IntakeCommitTarget => ({ ok: false, status: 400, reason });
  if (typeof input.bucket !== "string" || typeof input.path !== "string") {
    return bad("bucket and path required");
  }
  const path = input.path;
  if (path.includes("..") || path.includes("\\")) return bad("invalid path");
  const m = INTAKE_PATH_RE.exec(path);
  if (!m) return bad("path does not match a server-issued intake upload key");
  const folder = m[1]!;
  const subject = m[2]!;
  const ext = m[3]!;

  let expected: string;
  let listingField: IntakeListingField | null = null;
  switch (folder) {
    case "video":
      return bad(INTAKE_VIDEO_DISABLED_REASON);
    case "finish":
      if (!IMAGE_EXTS.has(ext)) return bad(`extension .${ext} is not valid for intake/finish`);
      expected = FINISH_BUCKET;
      break;
    case "renders":
      if (!IMAGE_EXTS.has(ext)) return bad(`extension .${ext} is not valid for intake/renders`);
      expected = FINISH_BUCKET;
      listingField = "gallery_image_urls";
      break;
    case "3d":
      if (!MODEL_EXTS.has(ext)) return bad(`extension .${ext} is not valid for intake/3d`);
      expected = PRODUCT_3D_BUCKET;
      break;
    case "specs":
      if (!PDF_EXTS.has(ext)) return bad(`extension .${ext} is not valid for intake/specs`);
      expected = PRODUCT_SPECS_BUCKET;
      listingField = "storefront_install_pdf_url";
      break;
    default:
      // Legacy pre-F3 intake PDFs on the private bucket: verify only, never public, never persisted.
      if (!PDF_EXTS.has(ext)) return bad(`extension .${ext} is not valid for intake/pdf`);
      expected = PRODUCT_DOCUMENTS_BUCKET;
  }
  if (input.bucket !== expected) return bad(`bucket must be ${expected} for this intake path`);
  return {
    ok: true,
    bucket: expected,
    prefix: `intake/${folder}/`,
    publicRead: isPublicStorageBucket(expected),
    subject,
    listingField,
  };
}

/* ───────────── client provenance hash (browser-safe, no IO, no server imports) ───────────── */

/** Whole-file Web Crypto digest only below this size; above it hash in bounded chunks. */
export const INTAKE_HASH_SUBTLE_MAX_BYTES = 8 * 1024 * 1024;
/** Chunk size for incremental hashing: peak extra memory ≈ one chunk, not the whole file. */
export const INTAKE_HASH_CHUNK_BYTES = 4 * 1024 * 1024;

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Incremental SHA-256 (FIPS 180-4). Feeds arbitrary-size chunks; Web Crypto has no streaming digest. */
export function createIncrementalSha256(): {
  update: (data: Uint8Array) => void;
  digestHex: () => string;
} {
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  const buf = new Uint8Array(64);
  let bufLen = 0;
  let total = 0;
  let done = false;

  const block = (p: Uint8Array, off: number) => {
    for (let i = 0; i < 16; i += 1) {
      const j = off + i * 4;
      w[i] = (p[j]! << 24) | (p[j + 1]! << 16) | (p[j + 2]! << 8) | p[j + 3]!;
    }
    for (let i = 16; i < 64; i += 1) {
      const a = w[i - 15]!;
      const b = w[i - 2]!;
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) | 0;
    }
    let a = h[0]!, b = h[1]!, c = h[2]!, d = h[3]!, e = h[4]!, f = h[5]!, g = h[6]!, hh = h[7]!;
    for (let i = 0; i < 64; i += 1) {
      const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + s1 + ch + SHA256_K[i]! + w[i]!) | 0;
      const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) | 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    h[0] = h[0]! + a;
    h[1] = h[1]! + b;
    h[2] = h[2]! + c;
    h[3] = h[3]! + d;
    h[4] = h[4]! + e;
    h[5] = h[5]! + f;
    h[6] = h[6]! + g;
    h[7] = h[7]! + hh;
  };

  const absorb = (data: Uint8Array) => {
    let i = 0;
    if (bufLen > 0) {
      const n = Math.min(64 - bufLen, data.length);
      buf.set(data.subarray(0, n), bufLen);
      bufLen += n;
      i = n;
      if (bufLen === 64) {
        block(buf, 0);
        bufLen = 0;
      }
    }
    for (; i + 64 <= data.length; i += 64) block(data, i);
    if (i < data.length) {
      buf.set(data.subarray(i), 0);
      bufLen = data.length - i;
    }
  };

  return {
    update(data: Uint8Array) {
      if (done) throw new Error("sha256: update after digest");
      total += data.length;
      absorb(data);
    },
    digestHex() {
      if (done) throw new Error("sha256: digest called twice");
      done = true;
      const bitsHi = Math.floor(total / 0x20000000) >>> 0;
      const bitsLo = (total * 8) >>> 0;
      const pad = new Uint8Array((bufLen < 56 ? 56 - bufLen : 120 - bufLen) + 8);
      pad[0] = 0x80;
      const n = pad.length;
      for (let k = 0; k < 4; k += 1) {
        pad[n - 8 + k] = (bitsHi >>> (24 - 8 * k)) & 0xff;
        pad[n - 4 + k] = (bitsLo >>> (24 - 8 * k)) & 0xff;
      }
      absorb(pad);
      return Array.from(h, (x) => x.toString(16).padStart(8, "0")).join("");
    },
  };
}

/**
 * SHA-256 hex of a Blob/File without loading the whole file into memory when it is large
 * (mobile WebViews crash on `await file.arrayBuffer()` for 50-100 MB uploads). Small files use
 * Web Crypto when available; everything else streams `blob.slice()` chunks through the
 * incremental hasher, so it also works in insecure contexts where `crypto.subtle` is missing.
 */
export async function sha256HexOfBlob(
  blob: Blob,
  opts: { chunkBytes?: number; subtleMaxBytes?: number; subtle?: SubtleCrypto | null } = {},
): Promise<string> {
  const subtle =
    opts.subtle !== undefined ? opts.subtle : (globalThis.crypto?.subtle as SubtleCrypto | undefined) ?? null;
  const subtleMax = opts.subtleMaxBytes ?? INTAKE_HASH_SUBTLE_MAX_BYTES;
  if (subtle && blob.size <= subtleMax) {
    const digest = await subtle.digest("SHA-256", await blob.arrayBuffer());
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  }
  const chunk = Math.max(64, opts.chunkBytes ?? INTAKE_HASH_CHUNK_BYTES);
  const hasher = createIncrementalSha256();
  for (let offset = 0; offset < blob.size; offset += chunk) {
    hasher.update(new Uint8Array(await blob.slice(offset, offset + chunk).arrayBuffer()));
  }
  return hasher.digestHex();
}

/** Human cap label for the UI ("50 MB" / "100 MB"), from the same constants the server enforces. */
export function intakeCapLabel(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

/** Max gallery renders kept on one listing via intake attach (never trims existing URLs). */
export const INTAKE_GALLERY_MAX = 24;

function stripQuery(url: string): string {
  const q = url.indexOf("?");
  return q >= 0 ? url.slice(0, q) : url;
}

export type IntakeListingPatch =
  | { changed: true; field: IntakeListingField; value: string[] | string }
  | { changed: false; field: IntakeListingField; reason: string };

/**
 * Pure merge for persisting a committed intake URL onto ecommerce_listings:
 *   - gallery renders append (dedupe by URL path, capped, never removes existing entries)
 *   - spec PDF is fill-only: an existing storefront_install_pdf_url is kept
 *   - operator-locked fields are never touched
 */
export function mergeIntakeListingPatch(input: {
  field: IntakeListingField;
  url: string;
  currentGallery?: unknown;
  currentInstallPdfUrl?: string | null;
  operatorLockedFields?: unknown;
}): IntakeListingPatch {
  const { field } = input;
  const url = stripQuery(input.url.trim());
  if (!/^https:\/\//i.test(url)) return { changed: false, field, reason: "not an https URL" };
  const locked = Array.isArray(input.operatorLockedFields)
    ? (input.operatorLockedFields as unknown[]).map(String)
    : [];
  if (locked.includes(field)) return { changed: false, field, reason: `${field} is operator-locked` };

  if (field === "storefront_install_pdf_url") {
    const current = (input.currentInstallPdfUrl ?? "").trim();
    if (current) return { changed: false, field, reason: "existing spec PDF kept (fill-only)" };
    return { changed: true, field, value: url };
  }

  const gallery = Array.isArray(input.currentGallery)
    ? (input.currentGallery as unknown[]).filter((u): u is string => typeof u === "string")
    : [];
  if (gallery.some((u) => stripQuery(u) === url)) {
    return { changed: false, field, reason: "already in gallery" };
  }
  if (gallery.length >= INTAKE_GALLERY_MAX) {
    return { changed: false, field, reason: `gallery already has ${INTAKE_GALLERY_MAX} images` };
  }
  return { changed: true, field, value: [...gallery, url] };
}

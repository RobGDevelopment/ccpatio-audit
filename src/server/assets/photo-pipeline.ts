/**
 * Phase 0b (R1) — GPS-safe photo pipeline.
 *
 *   browser ──signed PUT──▶ photo-intake (PRIVATE) /staging/<final key>
 *   commit (JSON, server) ─▶ download staged bytes ─▶ refuse > 52 MP ─▶ sharp .rotate().keepIccProfile()
 *                         ─▶ full-resolution master in public product-images/<final key> (no EXIF/XMP/IPTC/GPS)
 *                         ─▶ deterministic <= 2048 px web derivative product-images/woo-web/{sha256}.webp
 *                         ─▶ delete the staged object (the 24 h sweeper removes anything abandoned)
 *
 * Woo pushes resolve each Hub image to its `woo-web/{sha256}` derivative and reuse the WordPress
 * attachment cached in `woo_media_attachment_map` (migration 0094) for that (site, sha256). Before
 * 0094 is applied every map call degrades to "no cache" (sideload `{ src }`), never an error.
 *
 * Flags (fail-safe defaults):
 *   PHOTO_COMMIT_MODE           inline (default) | direct  (emergency rollback: pre-0b direct upload, GPS NOT stripped)
 *                               `async` is reserved for a later Inngest worker and currently runs inline.
 *   CATALOG_DERIVATIVE_PIPELINE hub (default)    | legacy  (Woo gets the Hub URL as { src }; upload strip stays on)
 */
import { createHash } from "node:crypto";
import sharp from "sharp";
import { and, eq, inArray } from "drizzle-orm";
import { getSupabaseUrl } from "@/lib/supabase-env";
import { getDb } from "@/server/db/client";
import { woo_media_attachment_map } from "@/server/db/schema";

export const PHOTO_INTAKE_BUCKET = "photo-intake";
export const PHOTO_MASTER_BUCKET = "product-images";
/** 50 MiB, matching the product-images cap (Packet F3). */
export const PHOTO_MAX_BYTES = 52_428_800;
/** Decompression-bomb guard: refuse anything above 52 megapixels before decoding it. */
export const PHOTO_MAX_PIXELS = 52_000_000;
export const WOO_WEB_MAX_EDGE = 2048;
export const PHOTO_INTAKE_TTL_MS = 24 * 60 * 60 * 1000;
export const PHOTO_STAGING_PREFIX = "staging/";

/** Mirrors supabase/migrations/20261223180000_phase2_0b_photo_intake_bucket.sql. */
export const PHOTO_INTAKE_BUCKET_POLICY = {
  id: PHOTO_INTAKE_BUCKET,
  public: false,
  fileSizeLimit: PHOTO_MAX_BYTES,
  allowedMimeTypes: [
    "image/jpeg", "image/png", "image/webp",
    "image/heic", "image/heif", "image/avif",
  ],
} as const;

export const PHOTO_UNREADABLE_MESSAGE =
  "We couldn't read this photo. Save it as a JPG (iPhone: Settings → Camera → Formats → Most Compatible) and upload it again.";
export const PHOTO_STAGED_MISSING_MESSAGE =
  "We couldn't find the uploaded photo. Please upload it again.";

export function photoTooLargeMessage(megapixels: number): string {
  return `This photo is ${megapixels.toFixed(1)} megapixels, which is over the 52 megapixel limit. Take it at a normal camera setting (12–48 MP) or save a smaller copy, then upload it again.`;
}

// ── Flags ────────────────────────────────────────────────────────────────────

type EnvLike = Record<string, string | undefined>;

export type PhotoCommitMode = "inline" | "direct";

/** `direct` only when explicitly set; anything else (unset, `inline`, `async`) strips GPS inline. */
export function photoCommitMode(env: EnvLike = process.env): PhotoCommitMode {
  return String(env.PHOTO_COMMIT_MODE ?? "").trim().toLowerCase() === "direct" ? "direct" : "inline";
}

export type CatalogDerivativePipeline = "hub" | "legacy";

export function catalogDerivativePipeline(env: EnvLike = process.env): CatalogDerivativePipeline {
  return String(env.CATALOG_DERIVATIVE_PIPELINE ?? "").trim().toLowerCase() === "legacy"
    ? "legacy"
    : "hub";
}

// ── Keys ─────────────────────────────────────────────────────────────────────

/** `photo-intake` key for a final master key. The final key is server-minted, never client input. */
export function stagingKeyFor(finalPath: string): string {
  return `${PHOTO_STAGING_PREFIX}${finalPath}`;
}

export function wooWebPathFor(sha256: string): string {
  return `woo-web/${sha256}.webp`;
}

const WOO_WEB_PATH_RE = /^woo-web\/([0-9a-f]{64})\.webp$/;

/** Storage ext for the master, by the browser's (post-HEIC-conversion) MIME. GIF is not accepted. */
export function masterExtForMime(mime: string): "jpg" | "png" | "webp" | null {
  switch (String(mime ?? "").trim().toLowerCase()) {
    case "image/jpeg":
    case "image/avif":
    case "image/heic":
    case "image/heif":
      return "jpg";
    case "image/png":
      return "png";
    case "image/webp":
      return "webp";
    default:
      return null;
  }
}

// ── Processing (pure, real sharp) ────────────────────────────────────────────

export class PhotoRejectedError extends Error {
  readonly status: 413 | 415 | 422;
  constructor(status: 413 | 415 | 422, message: string) {
    super(message);
    this.name = "PhotoRejectedError";
    this.status = status;
  }
}

export type ProcessedPhoto = {
  master: Buffer;
  masterContentType: "image/jpeg" | "image/png" | "image/webp";
  width: number;
  height: number;
  sha256: string;
  web: Buffer;
  webWidth: number;
  webHeight: number;
  webPath: string;
};

const MASTER_FORMATS = {
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
} as const;

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Header-only dimension check (no pixel decode), oriented the way the photo will display. */
async function readGuardedMetadata(bytes: Uint8Array, maxPixels: number) {
  let meta: sharp.Metadata;
  try {
    meta = await sharp(bytes, { limitInputPixels: false }).metadata();
  } catch {
    throw new PhotoRejectedError(415, PHOTO_UNREADABLE_MESSAGE);
  }
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  if (!(width > 0 && height > 0)) throw new PhotoRejectedError(415, PHOTO_UNREADABLE_MESSAGE);
  if (width * height > maxPixels) {
    throw new PhotoRejectedError(422, photoTooLargeMessage((width * height) / 1_000_000));
  }
  return meta;
}

/** Deterministic <= 2048 px WebP: metadata stripped, upright, never enlarged. */
export async function buildWooWebDerivative(
  source: Uint8Array,
  maxPixels = PHOTO_MAX_PIXELS,
): Promise<{ data: Buffer; width: number; height: number }> {
  await readGuardedMetadata(source, maxPixels);
  const { data, info } = await sharp(source, { limitInputPixels: maxPixels })
    .rotate()
    .resize({
      width: WOO_WEB_MAX_EDGE,
      height: WOO_WEB_MAX_EDGE,
      fit: "inside",
      withoutEnlargement: true,
    })
    .webp({ quality: 82 })
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/**
 * GPS-safe master at FULL native resolution (no downsizing) + its web derivative.
 * `.rotate()` bakes EXIF orientation into the pixels; sharp then writes no EXIF/XMP/IPTC at all,
 * and `.keepIccProfile()` keeps only the colour profile.
 */
export async function processPhotoBytes(
  input: Uint8Array,
  opts: { masterExt?: keyof typeof MASTER_FORMATS; maxPixels?: number } = {},
): Promise<ProcessedPhoto> {
  const maxPixels = opts.maxPixels ?? PHOTO_MAX_PIXELS;
  if (input.byteLength > PHOTO_MAX_BYTES) {
    throw new PhotoRejectedError(413, "Photos must be 50 MB or smaller.");
  }
  const meta = await readGuardedMetadata(input, maxPixels);
  const ext: keyof typeof MASTER_FORMATS =
    opts.masterExt ?? (meta.format === "png" ? "png" : meta.format === "webp" ? "webp" : "jpg");

  let pipeline = sharp(input, { limitInputPixels: maxPixels }).rotate().keepIccProfile();
  pipeline =
    ext === "png"
      ? pipeline.png({ compressionLevel: 9 })
      : ext === "webp"
        ? pipeline.webp({ quality: 92 })
        : pipeline.jpeg({ quality: 92, chromaSubsampling: "4:4:4" });

  let out: { data: Buffer; info: sharp.OutputInfo };
  try {
    out = await pipeline.toBuffer({ resolveWithObject: true });
  } catch {
    throw new PhotoRejectedError(415, PHOTO_UNREADABLE_MESSAGE);
  }

  // Defense in depth: the stored master must carry no EXIF / XMP / IPTC block at all.
  const check = await sharp(out.data).metadata();
  if (check.exif || check.xmp || check.iptc) {
    throw new Error("Photo metadata strip verification failed; nothing was saved.");
  }

  const sha = sha256Hex(out.data);
  const web = await buildWooWebDerivative(out.data, maxPixels);
  return {
    master: out.data,
    masterContentType: MASTER_FORMATS[ext],
    width: out.info.width,
    height: out.info.height,
    sha256: sha,
    web: web.data,
    webWidth: web.width,
    webHeight: web.height,
    webPath: wooWebPathFor(sha),
  };
}

// ── Storage adapter ──────────────────────────────────────────────────────────

export type PhotoStorageEntry = { path: string; createdAt: string | null; isFolder: boolean };

export type PhotoStorage = {
  download(bucket: string, path: string): Promise<Uint8Array | null>;
  upload(bucket: string, path: string, bytes: Buffer, contentType: string): Promise<void>;
  remove(bucket: string, paths: string[]): Promise<void>;
  exists(bucket: string, path: string): Promise<boolean>;
  list(bucket: string, prefix: string): Promise<PhotoStorageEntry[]>;
  publicUrl(bucket: string, path: string): string;
};

function isNotFound(message: string | undefined): boolean {
  return /not.?found|does not exist|404/i.test(String(message ?? ""));
}

/** Service-role Supabase Storage adapter (lazy import keeps tests and builds network-free). */
export function supabasePhotoStorage(): PhotoStorage {
  const admin = async () => (await import("@/lib/supabase-storage")).getSupabaseAdmin();
  return {
    async download(bucket, path) {
      const { data, error } = await (await admin()).storage.from(bucket).download(path);
      if (error) {
        if (isNotFound(error.message)) return null;
        throw new Error(error.message);
      }
      if (!data) return null;
      return new Uint8Array(await data.arrayBuffer());
    },
    async upload(bucket, path, bytes, contentType) {
      const { error } = await (await admin())
        .storage.from(bucket)
        .upload(path, bytes, { upsert: true, contentType, cacheControl: "31536000" });
      if (error) throw new Error(error.message);
    },
    async remove(bucket, paths) {
      if (paths.length === 0) return;
      const { error } = await (await admin()).storage.from(bucket).remove(paths);
      if (error) throw new Error(error.message);
    },
    async exists(bucket, path) {
      const slash = path.lastIndexOf("/");
      const dir = slash >= 0 ? path.slice(0, slash) : "";
      const name = slash >= 0 ? path.slice(slash + 1) : path;
      const { data, error } = await (await admin())
        .storage.from(bucket)
        .list(dir, { limit: 100, search: name });
      if (error) throw new Error(error.message);
      return (data ?? []).some((o) => o.name === name);
    },
    async list(bucket, prefix) {
      const dir = prefix.replace(/\/+$/, "");
      const { data, error } = await (await admin())
        .storage.from(bucket)
        .list(dir, { limit: 1000, sortBy: { column: "created_at", order: "asc" } });
      if (error) throw new Error(error.message);
      return (data ?? []).map((o) => ({
        path: dir ? `${dir}/${o.name}` : o.name,
        createdAt: o.created_at ?? null,
        // Supabase lists virtual folders with a null id and no metadata.
        isFolder: o.id == null,
      }));
    },
    publicUrl(bucket, path) {
      const base = (getSupabaseUrl() ?? "").replace(/\/+$/, "");
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      return `${base}/storage/v1/object/public/${bucket}/${encoded}`;
    },
  };
}

// ── Commit ───────────────────────────────────────────────────────────────────

export type CommittedPhoto = {
  ok: true;
  masterBucket: typeof PHOTO_MASTER_BUCKET;
  masterPath: string;
  masterUrl: string;
  contentType: string;
  byteSize: number;
  width: number;
  height: number;
  sha256: string;
  webPath: string;
  webUrl: string;
  stagedRemoved: boolean;
};

export type PhotoCommitFailure = { ok: false; status: 404 | 413 | 415 | 422 | 502; error: string };

/**
 * Inline commit: staged photo-intake object → GPS-safe full-res master + woo-web derivative in
 * product-images → staged object deleted. `masterPath` is the server-minted final key.
 */
export async function commitStagedPhoto(input: {
  masterPath: string;
  stagingKey?: string;
  storage?: PhotoStorage;
}): Promise<CommittedPhoto | PhotoCommitFailure> {
  const storage = input.storage ?? supabasePhotoStorage();
  const stagingKey = input.stagingKey ?? stagingKeyFor(input.masterPath);
  if (!stagingKey.startsWith(PHOTO_STAGING_PREFIX) || stagingKey.includes("..")) {
    return { ok: false, status: 422, error: "Invalid staged photo key." };
  }
  const ext = input.masterPath.split(".").pop()?.toLowerCase();
  const masterExt = ext === "png" ? "png" : ext === "webp" ? "webp" : ext === "jpg" || ext === "jpeg" ? "jpg" : null;
  if (!masterExt) return { ok: false, status: 415, error: "Photos are saved as JPG, PNG or WebP." };

  let staged: Uint8Array | null;
  try {
    staged = await storage.download(PHOTO_INTAKE_BUCKET, stagingKey);
  } catch (error: unknown) {
    return { ok: false, status: 502, error: `Could not read the uploaded photo: ${error instanceof Error ? error.message : "storage error"}` };
  }
  if (!staged) return { ok: false, status: 404, error: PHOTO_STAGED_MISSING_MESSAGE };

  let processed: ProcessedPhoto;
  try {
    processed = await processPhotoBytes(staged, { masterExt });
  } catch (error: unknown) {
    if (error instanceof PhotoRejectedError) {
      // A rejected photo is never promoted; drop the staged bytes now rather than in 24 h.
      await storage.remove(PHOTO_INTAKE_BUCKET, [stagingKey]).catch(() => undefined);
      return { ok: false, status: error.status, error: error.message };
    }
    throw error;
  }

  try {
    await storage.upload(PHOTO_MASTER_BUCKET, input.masterPath, processed.master, processed.masterContentType);
    await storage.upload(PHOTO_MASTER_BUCKET, processed.webPath, processed.web, "image/webp");
  } catch (error: unknown) {
    return { ok: false, status: 502, error: `Could not save the photo: ${error instanceof Error ? error.message : "storage error"}` };
  }

  let stagedRemoved = true;
  try {
    await storage.remove(PHOTO_INTAKE_BUCKET, [stagingKey]);
  } catch {
    stagedRemoved = false; // the 24 h sweeper deletes it
  }

  return {
    ok: true,
    masterBucket: PHOTO_MASTER_BUCKET,
    masterPath: input.masterPath,
    masterUrl: storage.publicUrl(PHOTO_MASTER_BUCKET, input.masterPath),
    contentType: processed.masterContentType,
    byteSize: processed.master.byteLength,
    width: processed.width,
    height: processed.height,
    sha256: processed.sha256,
    webPath: processed.webPath,
    webUrl: storage.publicUrl(PHOTO_MASTER_BUCKET, processed.webPath),
    stagedRemoved,
  };
}

// ── 24 h abandoned-staging sweeper ───────────────────────────────────────────

/** Pure: photo-intake staging objects strictly older than the TTL. Folders are never selected. */
export function selectExpiredIntakeObjects(
  entries: readonly PhotoStorageEntry[],
  nowMs: number,
  ttlMs = PHOTO_INTAKE_TTL_MS,
): string[] {
  return entries
    .filter((e) => !e.isFolder && e.path.startsWith(PHOTO_STAGING_PREFIX) && !e.path.includes(".."))
    .filter((e) => {
      const created = e.createdAt ? Date.parse(e.createdAt) : Number.NaN;
      return Number.isFinite(created) && nowMs - created > ttlMs;
    })
    .map((e) => e.path);
}

/** Deletes abandoned `photo-intake/staging/**` objects older than 24 h. Never touches another bucket. */
export async function sweepAbandonedPhotoIntake(
  opts: { storage?: PhotoStorage; nowMs?: number; ttlMs?: number; maxDepth?: number } = {},
): Promise<{ scanned: number; removed: string[] }> {
  const storage = opts.storage ?? supabasePhotoStorage();
  const nowMs = opts.nowMs ?? Date.now();
  const files: PhotoStorageEntry[] = [];
  const walk = async (prefix: string, depth: number): Promise<void> => {
    if (depth > (opts.maxDepth ?? 4)) return;
    for (const entry of await storage.list(PHOTO_INTAKE_BUCKET, prefix)) {
      if (entry.isFolder) await walk(entry.path, depth + 1);
      else files.push(entry);
    }
  };
  await walk(PHOTO_STAGING_PREFIX.replace(/\/$/, ""), 0);
  const expired = selectExpiredIntakeObjects(files, nowMs, opts.ttlMs);
  for (let i = 0; i < expired.length; i += 100) {
    await storage.remove(PHOTO_INTAKE_BUCKET, expired.slice(i, i + 100));
  }
  return { scanned: files.length, removed: expired };
}

// ── Woo media attachment map (0094) with a pre-0094 fallback ─────────────────

let mediaMapUnavailable = false;

function isUndefinedTable(error: unknown): boolean {
  let cur: unknown = error;
  for (let depth = 0; depth < 4 && cur && typeof cur === "object"; depth += 1) {
    if ((cur as { code?: unknown }).code === "42P01") return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return /relation "?woo_media_attachment_map"? does not exist/i.test(
    error instanceof Error ? error.message : "",
  );
}

function noteMediaMapUnavailable(error: unknown): boolean {
  if (!isUndefinedTable(error)) return false;
  if (!mediaMapUnavailable) {
    mediaMapUnavailable = true;
    console.warn(
      JSON.stringify({ tag: "woo-media-map-unavailable", detail: "0094 not applied; sideloading { src } without reuse" }),
    );
  }
  return true;
}

export function wooMediaMapAvailable(): boolean {
  return !mediaMapUnavailable;
}

/** Test hook: forget a cached "0094 missing" verdict. */
export function resetWooMediaMapAvailability(): void {
  mediaMapUnavailable = false;
}

export async function lookupWooMediaAttachments(
  host: string,
  shas: readonly string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const wanted = [...new Set(shas.filter((s) => /^[0-9a-f]{64}$/.test(s)))];
  if (mediaMapUnavailable || !host || wanted.length === 0) return out;
  try {
    const rows = await getDb()
      .select({ sha: woo_media_attachment_map.source_sha256, id: woo_media_attachment_map.wp_attachment_id })
      .from(woo_media_attachment_map)
      .where(
        and(
          eq(woo_media_attachment_map.woo_site_host, host),
          inArray(woo_media_attachment_map.source_sha256, wanted),
        ),
      );
    for (const row of rows) if (row.id > 0) out.set(row.sha, row.id);
  } catch (error: unknown) {
    if (!noteMediaMapUnavailable(error)) throw error;
  }
  return out;
}

export async function rememberWooMediaAttachment(row: {
  host: string;
  sha256: string;
  wpAttachmentId: number;
  wooWebPath: string;
}): Promise<boolean> {
  if (mediaMapUnavailable || !row.host || !/^[0-9a-f]{64}$/.test(row.sha256) || !(row.wpAttachmentId > 0)) {
    return false;
  }
  const now = new Date();
  try {
    await getDb()
      .insert(woo_media_attachment_map)
      .values({
        woo_site_host: row.host,
        source_sha256: row.sha256,
        wp_attachment_id: row.wpAttachmentId,
        woo_web_path: row.wooWebPath,
        created_at: now,
        updated_at: now,
      })
      .onConflictDoUpdate({
        target: [woo_media_attachment_map.woo_site_host, woo_media_attachment_map.source_sha256],
        set: { wp_attachment_id: row.wpAttachmentId, woo_web_path: row.wooWebPath, updated_at: now },
      });
    return true;
  } catch (error: unknown) {
    if (noteMediaMapUnavailable(error)) return false;
    throw error;
  }
}

export async function forgetWooMediaAttachment(host: string, sha256: string): Promise<void> {
  if (mediaMapUnavailable) return;
  try {
    await getDb()
      .delete(woo_media_attachment_map)
      .where(
        and(
          eq(woo_media_attachment_map.woo_site_host, host),
          eq(woo_media_attachment_map.source_sha256, sha256),
        ),
      );
  } catch (error: unknown) {
    if (!noteMediaMapUnavailable(error)) throw error;
  }
}

// ── Hub image URL → woo-web derivative ───────────────────────────────────────

const WOO_WEB_SOURCE_BUCKETS = new Set([PHOTO_MASTER_BUCKET, "cad-models"]);

/** Parses a public object URL on THIS project's Supabase only; anything else is left alone. */
export function parseHubPublicObjectUrl(
  raw: string,
  supabaseUrl: string | undefined = getSupabaseUrl(),
): { bucket: string; path: string } | null {
  if (!supabaseUrl) return null;
  let url: URL;
  let base: URL;
  try {
    url = new URL(raw);
    base = new URL(supabaseUrl);
  } catch {
    return null;
  }
  if (url.host !== base.host) return null;
  const m = /^\/storage\/v1\/object\/public\/([^/]+)\/(.+)$/.exec(url.pathname);
  if (!m) return null;
  const bucket = decodeURIComponent(m[1]!);
  let path: string;
  try {
    path = m[2]!.split("/").map(decodeURIComponent).join("/");
  } catch {
    return null;
  }
  if (!WOO_WEB_SOURCE_BUCKETS.has(bucket) || path.includes("..")) return null;
  return { bucket, path };
}

export type WooWebSource = { sha256: string; webPath: string; webUrl: string };

const wooWebSourceCache = new Map<string, WooWebSource>();

/**
 * Hub image URL → `{ sha256, woo-web derivative URL }`. The derivative is built (and stored once)
 * from the Hub object when the commit pipeline did not already create it (pre-0b images).
 * Returns null for non-Hub URLs or unreadable images, so the caller keeps the legacy `{ src }`.
 */
export async function resolveWooWebSource(
  url: string,
  storage: PhotoStorage = supabasePhotoStorage(),
): Promise<WooWebSource | null> {
  const key = url.split("?")[0]!;
  const cached = wooWebSourceCache.get(key);
  if (cached) return cached;
  const target = parseHubPublicObjectUrl(key);
  if (!target) return null;

  let result: WooWebSource | null = null;
  const direct = target.bucket === PHOTO_MASTER_BUCKET ? WOO_WEB_PATH_RE.exec(target.path) : null;
  if (direct) {
    result = { sha256: direct[1]!, webPath: target.path, webUrl: storage.publicUrl(PHOTO_MASTER_BUCKET, target.path) };
  } else {
    try {
      const bytes = await storage.download(target.bucket, target.path);
      if (!bytes || bytes.byteLength > PHOTO_MAX_BYTES) return null;
      const sha = sha256Hex(bytes);
      const webPath = wooWebPathFor(sha);
      if (!(await storage.exists(PHOTO_MASTER_BUCKET, webPath))) {
        const web = await buildWooWebDerivative(bytes);
        await storage.upload(PHOTO_MASTER_BUCKET, webPath, web.data, "image/webp");
      }
      result = { sha256: sha, webPath, webUrl: storage.publicUrl(PHOTO_MASTER_BUCKET, webPath) };
    } catch {
      return null;
    }
  }
  if (wooWebSourceCache.size >= 500) {
    const oldest = wooWebSourceCache.keys().next().value;
    if (oldest !== undefined) wooWebSourceCache.delete(oldest);
  }
  wooWebSourceCache.set(key, result);
  return result;
}

/** Test hook. */
export function clearWooWebSourceCache(): void {
  wooWebSourceCache.clear();
}

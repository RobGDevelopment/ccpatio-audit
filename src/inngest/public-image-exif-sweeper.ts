/**
 * Hourly in-place EXIF / XMP / IPTC / orientation sweeper for public image buckets.
 *
 * Gated behind `PUBLIC_IMAGE_EXIF_SWEEP_MODE=off|log|live` (default `off`).
 * Walks only known public upload prefixes (depth <= 4, max 500 objects/run),
 * skips `.glb`, `.usdz`, `.pdf`, non-images, and objects younger than 1 hour,
 * and upserts stripped JPEG/PNG/WebP bytes in place. Zero deletes.
 */
import { inngest } from "@/inngest/client";
import { getSupabaseAdmin, getVaultStorage } from "@/lib/supabase-storage";
import {
  sniffImageMasterFormat,
  stripImageMasterMetadata,
} from "@/server/assets/image-master-strip";
import { FINISH_BUCKET, PRODUCT_3D_BUCKET } from "@/server/assets/presign-policy";

const PUBLIC_IMAGE_EXIF_SWEEP_CRON = "15 * * * *";
export const PUBLIC_IMAGE_EXIF_SWEEP_MAX_DEPTH = 4;
export const PUBLIC_IMAGE_EXIF_SWEEP_MAX_OBJECTS = 500;
export const PUBLIC_IMAGE_EXIF_SWEEP_MIN_AGE_MS = 60 * 60 * 1000;
const PUBLIC_IMAGE_EXIF_SWEEP_PAGE_SIZE = 100;

export type PublicImageExifSweepMode = "off" | "log" | "live";

export const PUBLIC_IMAGE_SWEEP_TARGETS: ReadonlyArray<{
  bucket: string;
  prefix: string;
}> = [
  { bucket: FINISH_BUCKET, prefix: "finishes" },
  { bucket: FINISH_BUCKET, prefix: "intake/finish" },
  { bucket: FINISH_BUCKET, prefix: "intake/renders" },
  { bucket: FINISH_BUCKET, prefix: "materials" },
  { bucket: FINISH_BUCKET, prefix: "fabrics" },
  { bucket: PRODUCT_3D_BUCKET, prefix: "products" },
];

export type StorageListEntry = {
  id: string | null;
  name: string;
  created_at?: string | null;
  updated_at?: string | null;
};

export type PublicImageExifSweepDeps = {
  env?: Record<string, string | undefined>;
  nowMs?: number;
  list?: (
    bucket: string,
    dir: string,
    opts: { limit: number; offset: number },
  ) => Promise<StorageListEntry[]>;
  download?: (bucket: string, path: string) => Promise<Uint8Array>;
  upsert?: (
    bucket: string,
    path: string,
    bytes: Buffer,
    contentType: string,
  ) => Promise<{ error: { message?: string } | null }>;
};

export type PublicImageExifSweepResult = {
  ok: true;
  mode: PublicImageExifSweepMode;
  scanned: number;
  stripped: number;
  wouldStrip: number;
  clean: number;
  skipped: number;
  errors: number;
};

export function resolvePublicImageExifSweepMode(
  env: Record<string, string | undefined> = process.env,
): PublicImageExifSweepMode {
  const raw = env.PUBLIC_IMAGE_EXIF_SWEEP_MODE?.trim().toLowerCase();
  if (raw === "live") return "live";
  if (raw === "log") return "log";
  return "off";
}

function isSweepableImageFilename(name: string): boolean {
  if (/\.(glb|gltf|usdz|dae|obj|mtl|pdf)$/i.test(name)) return false;
  return /\.(jpe?g|png|webp)$/i.test(name);
}

function isOlderThanSweepMinAge(
  entry: StorageListEntry,
  nowMs: number,
): boolean {
  const stamp = entry.updated_at ?? entry.created_at;
  if (!stamp) return false;
  const ts = new Date(stamp).getTime();
  if (!Number.isFinite(ts)) return false;
  return nowMs - ts >= PUBLIC_IMAGE_EXIF_SWEEP_MIN_AGE_MS;
}

export async function runPublicImageExifSweep(
  deps: PublicImageExifSweepDeps = {},
): Promise<PublicImageExifSweepResult> {
  const env = deps.env ?? process.env;
  const mode = resolvePublicImageExifSweepMode(env);
  if (mode === "off") {
    return {
      ok: true,
      mode,
      scanned: 0,
      stripped: 0,
      wouldStrip: 0,
      clean: 0,
      skipped: 0,
      errors: 0,
    };
  }

  const nowMs = deps.nowMs ?? Date.now();
  const list =
    deps.list ??
    (async (bucket: string, dir: string, opts: { limit: number; offset: number }) => {
      const { data, error } = await getSupabaseAdmin()
        .storage.from(bucket)
        .list(dir, opts);
      if (error) throw new Error(error.message);
      return (data ?? []) as StorageListEntry[];
    });
  const download =
    deps.download ??
    (async (bucket: string, objectPath: string) =>
      (await getVaultStorage().download(bucket, objectPath)).bytes);
  const upsert =
    deps.upsert ??
    (async (bucket: string, objectPath: string, bytes: Buffer, contentType: string) => {
      const { error } = await getSupabaseAdmin()
        .storage.from(bucket)
        .upload(objectPath, bytes, { upsert: true, contentType });
      return { error };
    });

  let scanned = 0;
  let stripped = 0;
  let wouldStrip = 0;
  let clean = 0;
  let skipped = 0;
  let errors = 0;

  async function walk(bucket: string, dir: string, depth: number): Promise<void> {
    if (depth > PUBLIC_IMAGE_EXIF_SWEEP_MAX_DEPTH) return;
    if (scanned >= PUBLIC_IMAGE_EXIF_SWEEP_MAX_OBJECTS) return;

    let offset = 0;
    while (scanned < PUBLIC_IMAGE_EXIF_SWEEP_MAX_OBJECTS) {
      const entries = await list(bucket, dir, {
        limit: PUBLIC_IMAGE_EXIF_SWEEP_PAGE_SIZE,
        offset,
      });
      if (entries.length === 0) break;

      for (const entry of entries) {
        if (scanned >= PUBLIC_IMAGE_EXIF_SWEEP_MAX_OBJECTS) break;
        if (!entry?.name || entry.name === ".emptyFolderPlaceholder") continue;
        const fullPath = dir ? `${dir}/${entry.name}` : entry.name;

        if (entry.id === null) {
          if (depth + 1 <= PUBLIC_IMAGE_EXIF_SWEEP_MAX_DEPTH) {
            await walk(bucket, fullPath, depth + 1);
          }
          continue;
        }

        scanned += 1;

        if (!isSweepableImageFilename(entry.name)) {
          skipped += 1;
          continue;
        }
        if (!isOlderThanSweepMinAge(entry, nowMs)) {
          skipped += 1;
          continue;
        }

        try {
          const bytes = await download(bucket, fullPath);
          if (!sniffImageMasterFormat(bytes)) {
            skipped += 1;
            continue;
          }
          const outcome = await stripImageMasterMetadata(bytes);
          if (outcome.kind === "not_image") {
            skipped += 1;
            continue;
          }
          if (outcome.kind === "clean") {
            clean += 1;
            continue;
          }
          if (mode === "live") {
            const { error } = await upsert(
              bucket,
              fullPath,
              outcome.bytes,
              outcome.contentType,
            );
            if (error) {
              errors += 1;
            } else {
              stripped += 1;
            }
          } else {
            wouldStrip += 1;
          }
        } catch {
          errors += 1;
        }
      }

      if (entries.length < PUBLIC_IMAGE_EXIF_SWEEP_PAGE_SIZE) break;
      offset += entries.length;
    }
  }

  for (const target of PUBLIC_IMAGE_SWEEP_TARGETS) {
    if (scanned >= PUBLIC_IMAGE_EXIF_SWEEP_MAX_OBJECTS) break;
    try {
      const initialDepth = target.prefix.split("/").filter(Boolean).length;
      await walk(target.bucket, target.prefix, initialDepth);
    } catch {
      errors += 1;
    }
  }

  return {
    ok: true,
    mode,
    scanned,
    stripped,
    wouldStrip,
    clean,
    skipped,
    errors,
  };
}

export const publicImageExifSweeper = inngest.createFunction(
  {
    id: "public-image-exif-sweeper",
    name: "Assets · Hourly public image EXIF sweeper",
    triggers: [{ cron: PUBLIC_IMAGE_EXIF_SWEEP_CRON }],
    singleton: { mode: "skip" },
    concurrency: { limit: 1, key: '"public-image-exif-sweeper"' },
    priority: { run: "-60" },
    retries: 1,
  },
  async ({ step }) => step.run("sweep-public-image-exif", () => runPublicImageExifSweep()),
);

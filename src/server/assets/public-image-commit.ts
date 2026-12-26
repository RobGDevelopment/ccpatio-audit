/**
 * Server-side metadata strip helper for image commits into public Storage buckets.
 *
 * Downloads the landed object when bytes are not already in memory, sniffs real
 * magic bytes (JPEG / PNG / WebP), strips EXIF / XMP / IPTC and bakes orientation
 * in place via `upsert: true`, and fails closed (deletes the unverified object)
 * if an image cannot be downloaded, decoded, or rewritten.
 */
import { createHash } from "node:crypto";
import { getSupabaseAdmin, getVaultStorage } from "@/lib/supabase-storage";
import {
  sniffImageMasterFormat,
  stripImageMasterMetadata,
} from "@/server/assets/image-master-strip";

export type StripPublicImageOnCommitInput = {
  bucket: string;
  path: string;
  bytes?: Uint8Array | null;
};

export type StripPublicImageOnCommitResult =
  | {
      ok: true;
      kind: "not_image" | "clean" | "stripped";
      bytes: Uint8Array;
      sha256Hex: string;
      byteSize: number;
      contentType: string | null;
    }
  | {
      ok: false;
      status: 422 | 502;
      reason: string;
    };

export type StripPublicImageOnCommitDeps = {
  download?: (bucket: string, path: string) => Promise<Uint8Array>;
  remove?: (bucket: string, path: string) => Promise<void>;
  upsert?: (
    bucket: string,
    path: string,
    bytes: Buffer,
    contentType: string,
  ) => Promise<{ error: { message?: string } | null }>;
};

function sha256Of(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function stripPublicImageOnCommit(
  input: StripPublicImageOnCommitInput,
  deps: StripPublicImageOnCommitDeps = {},
): Promise<StripPublicImageOnCommitResult> {
  const download =
    deps.download ??
    (async (bucket: string, objectPath: string) =>
      (await getVaultStorage().download(bucket, objectPath)).bytes);
  const remove =
    deps.remove ??
    (async (bucket: string, objectPath: string) =>
      getVaultStorage().remove(bucket, objectPath));
  const upsert =
    deps.upsert ??
    (async (bucket: string, objectPath: string, bytes: Buffer, contentType: string) => {
      const { error } = await getSupabaseAdmin()
        .storage.from(bucket)
        .upload(objectPath, bytes, { upsert: true, contentType });
      return { error };
    });

  let bytes: Uint8Array | null = input.bytes ?? null;
  if (!bytes) {
    try {
      bytes = await download(input.bucket, input.path);
    } catch {
      bytes = null;
    }
  }

  if (!bytes) {
    if (/\.(jpe?g|png|webp)$/i.test(input.path)) {
      await remove(input.bucket, input.path).catch(() => undefined);
    }
    return {
      ok: false,
      status: 502,
      reason:
        "Could not check this photo for camera location data, so it was not saved. Please try again.",
    };
  }

  if (!sniffImageMasterFormat(bytes)) {
    return {
      ok: true,
      kind: "not_image",
      bytes,
      sha256Hex: sha256Of(bytes),
      byteSize: bytes.byteLength,
      contentType: null,
    };
  }

  let stripped: Awaited<ReturnType<typeof stripImageMasterMetadata>>;
  try {
    stripped = await stripImageMasterMetadata(bytes);
  } catch {
    await remove(input.bucket, input.path).catch(() => undefined);
    return {
      ok: false,
      status: 422,
      reason:
        "Could not read this photo to remove its camera location data, so it was not saved. Export a fresh JPEG, PNG or WebP and try again.",
    };
  }

  if (stripped.kind === "not_image") {
    return {
      ok: true,
      kind: "not_image",
      bytes,
      sha256Hex: sha256Of(bytes),
      byteSize: bytes.byteLength,
      contentType: null,
    };
  }

  if (stripped.kind === "stripped") {
    const { error: rewriteError } = await upsert(
      input.bucket,
      input.path,
      stripped.bytes,
      stripped.contentType,
    );
    if (rewriteError) {
      await remove(input.bucket, input.path).catch(() => undefined);
      return {
        ok: false,
        status: 502,
        reason:
          "Could not save the photo after removing its camera location data, so it was not saved. Please try again.",
      };
    }
    const cleanBytes = new Uint8Array(stripped.bytes);
    return {
      ok: true,
      kind: "stripped",
      bytes: cleanBytes,
      sha256Hex: sha256Of(cleanBytes),
      byteSize: stripped.bytes.byteLength,
      contentType: stripped.contentType,
    };
  }

  return {
    ok: true,
    kind: "clean",
    bytes,
    sha256Hex: sha256Of(bytes),
    byteSize: bytes.byteLength,
    contentType: stripped.contentType,
  };
}

import fs from "node:fs";
import path from "node:path";
import postgres from "postgres";

/**
 * Bucket migrations, applied IN ORDER. The Packet F3 file supersedes the 20261120 caps
 * (50 MiB images/PDFs, public product-specs, Collada/OBJ on cad-models), so both run every time:
 * applying only the older file would silently revert the live caps to 25 MiB.
 */
export const ASSET_STUDIO_BUCKETS_SQL_PATHS = [
  "supabase/migrations/20261120000000_asset_studio_buckets.sql",
  "supabase/migrations/20261222160000_phase2_50mb_specs_collada.sql",
] as const;
/** @deprecated single-file path kept for older imports; use ASSET_STUDIO_BUCKETS_SQL_PATHS. */
export const ASSET_STUDIO_BUCKETS_SQL_PATH = ASSET_STUDIO_BUCKETS_SQL_PATHS[0];

export const ASSET_STUDIO_BUCKET_IDS = [
  "cad-models",
  "product-documents",
  "product-images",
  "product-specs",
] as const;

export type AssetStudioBucketState = {
  id: string;
  public: boolean;
  file_size_limit: string | null;
  allowed_mime_types: string[] | null;
};

export type EnsureAssetStudioBucketsResult = {
  buckets: AssetStudioBucketState[];
};

/**
 * Idempotently applies the Asset Studio bucket migrations (product-images 50 MiB public,
 * product-specs 50 MiB public, cad-models 100 MiB public, product-documents private/pdf 50 MiB)
 * via POSTGRES_URL, then reads the resulting bucket config back. Safe to call repeatedly
 * (seed script, ops script). Never grants anon/authenticated writes - uploads are server-signed only.
 */
export async function ensureAssetStudioBuckets(): Promise<EnsureAssetStudioBucketsResult> {
  const url = process.env.POSTGRES_URL;
  if (!url) {
    throw new Error("POSTGRES_URL is not set (cannot ensure asset studio buckets)");
  }
  const ddl = ASSET_STUDIO_BUCKETS_SQL_PATHS.map((rel) =>
    fs.readFileSync(path.resolve(process.cwd(), rel), "utf8"),
  );
  const sql = postgres(url, { prepare: false, max: 1 });
  try {
    for (const file of ddl) await sql.unsafe(file);
    const buckets = await sql<AssetStudioBucketState[]>`
      select id, public, file_size_limit::text, allowed_mime_types
      from storage.buckets
      where id in ${sql([...ASSET_STUDIO_BUCKET_IDS])}
      order by id
    `;
    return { buckets: [...buckets] };
  } finally {
    await sql.end({ timeout: 5 });
  }
}

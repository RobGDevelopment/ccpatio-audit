/**
 * Idempotent setup + verification for the Asset Studio storage buckets.
 * Applies, in order, supabase/migrations/20261120000000_asset_studio_buckets.sql and
 * supabase/migrations/20261222160000_phase2_50mb_specs_collada.sql via POSTGRES_URL, then asserts
 * every bucket matches STORAGE_BUCKET_POLICY (src/server/assets/presign-policy.ts):
 *   - product-images:    public, 50 MiB, images + GLB/glTF/USDZ, no video/*
 *   - product-specs:     public, 50 MiB, application/pdf only (storefront spec / tear sheets)
 *   - cad-models:        public, 100 MiB, GLB/glTF/USDZ + Collada (.dae) + OBJ/MTL
 *   - product-documents: PRIVATE, 50 MiB, application/pdf only, no client policy at all
 *   - NO anon/authenticated INSERT/UPDATE/DELETE/ALL policy touches an asset bucket
 * Exits non-zero if any assertion fails.
 *
 * WRITES LIVE STORAGE CONFIG: run only in an approved deploy window.
 * Usage: npx tsx scripts/ops/ensure-asset-studio-buckets.ts
 */
import { loadEnvConfig } from "@next/env";
import postgres from "postgres";
import path from "node:path";
import { ensureAssetStudioBuckets } from "../../src/server/assets/ensure-buckets";
import { STORAGE_BUCKET_POLICY } from "../../src/server/assets/presign-policy";

loadEnvConfig(path.resolve(process.cwd()));

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
}

async function main(): Promise<void> {
  const { buckets } = await ensureAssetStudioBuckets();
  console.log("buckets:", buckets);

  for (const policy of Object.values(STORAGE_BUCKET_POLICY)) {
    const b = buckets.find((x) => x.id === policy.id);
    assert(!!b, `${policy.id} must exist`);
    assert(b!.public === policy.public, `${policy.id} must be ${policy.public ? "public" : "private"}`);
    assert(
      b!.file_size_limit === String(policy.fileSizeLimit),
      `${policy.id} limit must be ${policy.fileSizeLimit} bytes (got ${b!.file_size_limit})`,
    );
    const mimes = b!.allowed_mime_types ?? [];
    for (const mime of policy.allowedMimeTypes) {
      assert(mimes.includes(mime), `${policy.id} must allow ${mime}`);
    }
    assert(
      mimes.length === policy.allowedMimeTypes.length,
      `${policy.id} must allow exactly ${policy.allowedMimeTypes.length} MIME types (got ${mimes.length})`,
    );
    assert(!mimes.some((m) => m.startsWith("video/")), `${policy.id} must not allow video/*`);
  }

  const url = process.env.POSTGRES_URL!;
  const sql = postgres(url, { prepare: false, max: 1 });
  try {
    const policies = await sql<{ policyname: string; cmd: string; roles: string }[]>`
      select policyname, cmd, roles::text as roles
      from pg_policies
      where schemaname = 'storage' and tablename = 'objects'
        and (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ~ '(product-images|product-specs|cad-models|product-documents)'
      order by policyname
    `;
    console.log("policies:", policies);
    const writes = policies.filter((p) => p.cmd !== "SELECT");
    assert(writes.length === 0, `client write policies remain: ${writes.map((p) => p.policyname).join(", ")}`);
    for (const name of ["Public read cad-models", "Public read product-images", "Public read product-specs"]) {
      assert(policies.some((p) => p.policyname === name), `${name} policy must exist`);
    }
    assert(
      !policies.some((p) => /product-documents/.test(p.policyname)),
      "product-documents must have no client policies at all",
    );
  } finally {
    await sql.end({ timeout: 5 });
  }
  console.log("OK: asset studio buckets configured; client writes remain revoked.");
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

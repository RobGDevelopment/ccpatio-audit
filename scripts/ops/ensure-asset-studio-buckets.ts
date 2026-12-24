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
 * Phase 0b additionally applies supabase/migrations/20261223180000_phase2_0b_photo_intake_bucket.sql
 * in ONE short-timeout transaction and asserts PHOTO_INTAKE_BUCKET_POLICY:
 *   - photo-intake:      PRIVATE, 50 MiB, JPEG/PNG/WebP/HEIC/HEIF/AVIF, ZERO storage.objects policies
 * Exits non-zero if any assertion fails.
 *
 * WRITES LIVE STORAGE CONFIG: run only in an approved deploy window.
 * Usage: npx tsx scripts/ops/ensure-asset-studio-buckets.ts
 *        npx tsx scripts/ops/ensure-asset-studio-buckets.ts --sweep-photo-intake
 *          (24 h abandoned-staging cleanup: deletes photo-intake/staging/** objects older than 24 h only)
 */
import { loadEnvConfig } from "@next/env";
import postgres from "postgres";
import fs from "node:fs";
import path from "node:path";
import { ensureAssetStudioBuckets } from "../../src/server/assets/ensure-buckets";
import { STORAGE_BUCKET_POLICY } from "../../src/server/assets/presign-policy";
import {
  PHOTO_INTAKE_BUCKET_POLICY,
  sweepAbandonedPhotoIntake,
} from "../../src/server/assets/photo-pipeline";

const PHOTO_INTAKE_SQL = "supabase/migrations/20261223180000_phase2_0b_photo_intake_bucket.sql";

loadEnvConfig(path.resolve(process.cwd()));

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
}

async function ensurePhotoIntakeBucket(sql: postgres.Sql): Promise<void> {
  const ddl = fs.readFileSync(path.resolve(process.cwd(), PHOTO_INTAKE_SQL), "utf8");
  await sql.begin(async (tx) => {
    await tx.unsafe("SET LOCAL lock_timeout = '3s'");
    await tx.unsafe("SET LOCAL statement_timeout = '30s'");
    await tx.unsafe(ddl);
  });
  const [b] = await sql<{ id: string; public: boolean; file_size_limit: string | null; allowed_mime_types: string[] | null }[]>`
    select id, public, file_size_limit::text, allowed_mime_types
    from storage.buckets where id = ${PHOTO_INTAKE_BUCKET_POLICY.id}
  `;
  console.log("photo-intake:", b ?? null);
  const policy = PHOTO_INTAKE_BUCKET_POLICY;
  assert(!!b, `${policy.id} must exist`);
  assert(b!.public === false, `${policy.id} must be private`);
  assert(b!.file_size_limit === String(policy.fileSizeLimit), `${policy.id} limit must be ${policy.fileSizeLimit} bytes`);
  const mimes = b!.allowed_mime_types ?? [];
  assert(
    mimes.length === policy.allowedMimeTypes.length && policy.allowedMimeTypes.every((m) => mimes.includes(m)),
    `${policy.id} must allow exactly ${policy.allowedMimeTypes.join(", ")}`,
  );
  const intakePolicies = await sql<{ policyname: string }[]>`
    select policyname from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and (coalesce(qual, '') || ' ' || coalesce(with_check, '') || ' ' || policyname) ~ 'photo-intake'
  `;
  assert(
    intakePolicies.length === 0,
    `photo-intake must have no client policies (found: ${intakePolicies.map((p) => p.policyname).join(", ")})`,
  );
}

async function main(): Promise<void> {
  if (process.argv.includes("--sweep-photo-intake")) {
    const swept = await sweepAbandonedPhotoIntake();
    console.log(`photo-intake sweep: scanned ${swept.scanned}, removed ${swept.removed.length} (> 24 h)`);
    return;
  }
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
    await ensurePhotoIntakeBucket(sql);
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
  console.log("OK: asset studio buckets + private photo-intake configured; client writes remain revoked.");
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

-- 0080_cad_three_hash_lineage_and_bom_lines.sql
-- Additive CAD three-hash lineage + flat BOM lines. Idempotent.
-- No drizzle-kit push. No destructive drops of data/tables.
-- Core catalog / Woo / Clover / QBO / GHL / Katana order flows stay unaffected
-- (CAD lineage FKs remain nullable; this migration never touches pricing columns).

-- Three-hash + stale-BOM columns on staged revisions (file_sha256 == source_sha256).
ALTER TABLE "cad_asset_revisions"
  ADD COLUMN IF NOT EXISTS "geometry_digest" text;

ALTER TABLE "cad_asset_revisions"
  ADD COLUMN IF NOT EXISTS "bom_digest" text;

ALTER TABLE "cad_asset_revisions"
  ADD COLUMN IF NOT EXISTS "extractor_version" text;

ALTER TABLE "cad_asset_revisions"
  ADD COLUMN IF NOT EXISTS "stock_table_version" text;

ALTER TABLE "cad_asset_revisions"
  ADD COLUMN IF NOT EXISTS "approved_bom_digest" text;

ALTER TABLE "cad_asset_revisions"
  ADD COLUMN IF NOT EXISTS "katana_pushed_digest" text;

ALTER TABLE "cad_asset_revisions"
  ADD COLUMN IF NOT EXISTS "katana_readback_digest" text;

ALTER TABLE "cad_asset_revisions"
  ADD COLUMN IF NOT EXISTS "supersedes_revision_id" uuid;

ALTER TABLE "cad_asset_revisions"
  ADD COLUMN IF NOT EXISTS "bom_stale" boolean NOT NULL DEFAULT false;

ALTER TABLE "cad_asset_revisions"
  ADD COLUMN IF NOT EXISTS "bom_stale_reason" text;

DO $$ BEGIN
  ALTER TABLE "cad_asset_revisions"
    ADD CONSTRAINT "cad_asset_revisions_supersedes_revision_id_fkey"
    FOREIGN KEY ("supersedes_revision_id")
    REFERENCES "cad_asset_revisions"("id")
    ON DELETE SET NULL;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS "cad_asset_revisions_supersedes_revision_id_idx"
  ON "cad_asset_revisions" ("supersedes_revision_id");

CREATE INDEX IF NOT EXISTS "cad_asset_revisions_bom_stale_idx"
  ON "cad_asset_revisions" ("bom_stale");

CREATE INDEX IF NOT EXISTS "cad_asset_revisions_geometry_digest_idx"
  ON "cad_asset_revisions" ("geometry_digest");

CREATE INDEX IF NOT EXISTS "cad_asset_revisions_bom_digest_idx"
  ON "cad_asset_revisions" ("bom_digest");

-- Scope identical raw-file blocking to (canonical_sku, file_sha256) so shared
-- geometry may be reused across different SKUs while same-SKU re-uploads stay blocked.
DROP INDEX IF EXISTS "cad_asset_revisions_file_sha256_uidx";

CREATE UNIQUE INDEX IF NOT EXISTS "cad_asset_revisions_sku_file_sha256_uidx"
  ON "cad_asset_revisions" ("canonical_sku", "file_sha256");

-- Flat child table for cut/material rows (no nested JSONB BOM trees).
CREATE TABLE IF NOT EXISTS "cad_bom_lines" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "revision_id" uuid NOT NULL
    REFERENCES "cad_asset_revisions"("id") ON DELETE CASCADE,
  "canonical_sku" text NOT NULL,
  "line_order" integer NOT NULL,
  "part_class" text NOT NULL,
  "stock_code" text,
  "material_name" text,
  "quantity" numeric(12, 4) NOT NULL DEFAULT 1,
  "unit" text NOT NULL DEFAULT 'ea',
  "long_point_in" numeric(12, 4),
  "short_point_in" numeric(12, 4),
  "miter_deg_a" numeric(10, 4),
  "miter_deg_b" numeric(10, 4),
  "miter_face" text,
  "handedness" text,
  "flags_json" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "line_digest" text,
  "notes" text,
  "review_required" boolean NOT NULL DEFAULT false,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "cad_bom_lines_line_order_nonneg" CHECK ("line_order" >= 0),
  CONSTRAINT "cad_bom_lines_quantity_positive" CHECK ("quantity" > 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS "cad_bom_lines_revision_line_order_uidx"
  ON "cad_bom_lines" ("revision_id", "line_order");

CREATE INDEX IF NOT EXISTS "cad_bom_lines_revision_id_idx"
  ON "cad_bom_lines" ("revision_id");

CREATE INDEX IF NOT EXISTS "cad_bom_lines_canonical_sku_idx"
  ON "cad_bom_lines" ("canonical_sku");

COMMENT ON COLUMN "cad_asset_revisions"."file_sha256" IS
  'source_sha256 of raw uploaded bytes (camera-only SketchUp re-exports change this)';

COMMENT ON COLUMN "cad_asset_revisions"."geometry_digest" IS
  'RFC 8785 digest of sorted quantized (1/64 in) per-part measurements — stable across camera-only re-exports';

COMMENT ON COLUMN "cad_asset_revisions"."bom_digest" IS
  'RFC 8785 digest of canonical sorted cad_bom_lines + extractor_version';

COMMENT ON COLUMN "cad_asset_revisions"."bom_stale" IS
  'True when catalog dimensions/SKU remint changed without a matching new CAD geometry_digest';

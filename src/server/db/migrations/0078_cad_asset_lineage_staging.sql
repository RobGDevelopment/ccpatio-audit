-- Additive: staged SketchUp CAD lineage for filename-driven SKU minting + dual approval.
-- Idempotent. Zero drops. Apply via reviewed SQL migrate only (never live schema push).
-- Preserves Hub SSOT pricing — this migration never touches MSRP columns.

CREATE TABLE IF NOT EXISTS "cad_asset_revisions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "canonical_sku" text NOT NULL,
  "asset_kind" text NOT NULL,
  "revision" integer NOT NULL DEFAULT 1,
  "file_sha256" text NOT NULL,
  "source_filename" text NOT NULL,
  "dae_url" text,
  "glb_url" text,
  "usdz_url" text,
  "render_urls" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "extracted_bom_json" jsonb,
  "visual_status" text NOT NULL DEFAULT 'pending',
  "bom_status" text NOT NULL DEFAULT 'pending',
  "uploaded_by_email" text,
  "uploaded_by_name" text,
  "approved_visuals_by" text,
  "approved_bom_by" text,
  "dim_mismatch_summary" text,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "cad_asset_revisions_asset_kind_check"
    CHECK ("asset_kind" IN ('product', 'addon')),
  CONSTRAINT "cad_asset_revisions_visual_status_check"
    CHECK ("visual_status" IN ('pending', 'approved', 'rejected')),
  CONSTRAINT "cad_asset_revisions_bom_status_check"
    CHECK ("bom_status" IN ('pending', 'approved', 'rejected')),
  CONSTRAINT "cad_asset_revisions_revision_positive"
    CHECK ("revision" >= 1)
);

CREATE UNIQUE INDEX IF NOT EXISTS "cad_asset_revisions_sku_revision_uidx"
  ON "cad_asset_revisions" ("canonical_sku", "revision");

CREATE UNIQUE INDEX IF NOT EXISTS "cad_asset_revisions_file_sha256_uidx"
  ON "cad_asset_revisions" ("file_sha256");

CREATE INDEX IF NOT EXISTS "cad_asset_revisions_canonical_sku_idx"
  ON "cad_asset_revisions" ("canonical_sku");

CREATE INDEX IF NOT EXISTS "cad_asset_revisions_visual_status_idx"
  ON "cad_asset_revisions" ("visual_status");

CREATE INDEX IF NOT EXISTS "cad_asset_revisions_bom_status_idx"
  ON "cad_asset_revisions" ("bom_status");

ALTER TABLE "ecommerce_listings"
  ADD COLUMN IF NOT EXISTS "cad_asset_lineage_id" uuid;

ALTER TABLE "ecommerce_storefront_addons"
  ADD COLUMN IF NOT EXISTS "cad_asset_lineage_id" uuid;

DO $$ BEGIN
  ALTER TABLE "ecommerce_listings"
    ADD CONSTRAINT "ecommerce_listings_cad_asset_lineage_id_fkey"
    FOREIGN KEY ("cad_asset_lineage_id")
    REFERENCES "cad_asset_revisions"("id")
    ON DELETE SET NULL;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "ecommerce_storefront_addons"
    ADD CONSTRAINT "ecommerce_storefront_addons_cad_asset_lineage_id_fkey"
    FOREIGN KEY ("cad_asset_lineage_id")
    REFERENCES "cad_asset_revisions"("id")
    ON DELETE SET NULL;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS "ecommerce_listings_cad_asset_lineage_id_idx"
  ON "ecommerce_listings" ("cad_asset_lineage_id");

CREATE INDEX IF NOT EXISTS "ecommerce_storefront_addons_cad_asset_lineage_id_idx"
  ON "ecommerce_storefront_addons" ("cad_asset_lineage_id");

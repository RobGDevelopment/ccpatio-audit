-- PR #45: isolated v2.1 candidate governance on ecommerce_listings.
-- Additive only. Never mutates live model_3d_* publish URLs.

ALTER TABLE ecommerce_listings
  ADD COLUMN IF NOT EXISTS viewer_3d_engine text NOT NULL DEFAULT 'legacy_obj',
  ADD COLUMN IF NOT EXISTS v2_candidate_glb_url text,
  ADD COLUMN IF NOT EXISTS v2_candidate_ao_ktx2_url text,
  ADD COLUMN IF NOT EXISTS v2_candidate_poster_webp_url text,
  ADD COLUMN IF NOT EXISTS v2_candidate_sha8 text,
  ADD COLUMN IF NOT EXISTS v2_candidate_status text NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS v2_gate_a_report_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS v2_gate_b_report_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS v2_gate_c_report_json jsonb NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ecommerce_listings_viewer_3d_engine_chk'
  ) THEN
    ALTER TABLE ecommerce_listings
      ADD CONSTRAINT ecommerce_listings_viewer_3d_engine_chk
      CHECK (viewer_3d_engine IN ('legacy_obj', 'hub_glb_v2'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ecommerce_listings_v2_candidate_status_chk'
  ) THEN
    ALTER TABLE ecommerce_listings
      ADD CONSTRAINT ecommerce_listings_v2_candidate_status_chk
      CHECK (
        v2_candidate_status IN (
          'none',
          'compiling',
          'candidate_ready',
          'gate_a_failed',
          'approved',
          'rejected'
        )
      );
  END IF;
END $$;

COMMENT ON COLUMN ecommerce_listings.viewer_3d_engine IS
  'PR #45: live viewer engine selector. Default legacy_obj until Approve Studio promotes hub_glb_v2.';
COMMENT ON COLUMN ecommerce_listings.v2_candidate_glb_url IS
  'PR #45: cad-models/v2-candidates/<SKU>/<SKU>.<sha8>.glb — never overwrites live .obj.';
COMMENT ON COLUMN ecommerce_listings.v2_candidate_ao_ktx2_url IS
  'PR #45: UV1 RGB AO KTX2 (R=base, G=pillow contact, B=arm contact).';
COMMENT ON COLUMN ecommerce_listings.v2_candidate_poster_webp_url IS
  'PR #45: OptiX Cycles hero poster webp under v2-candidates/.';

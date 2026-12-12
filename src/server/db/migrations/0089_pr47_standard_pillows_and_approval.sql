-- PR #47: standard pillows confirmation + approval studio status + contact sheet URL.
-- Additive only. Zero Woo writes. Never mutates live model_3d_* publish URLs.

ALTER TABLE ecommerce_listings
  ADD COLUMN IF NOT EXISTS includes_standard_pillows boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS standard_pillows_count integer,
  ADD COLUMN IF NOT EXISTS standard_pillows_confirmation_status text NOT NULL DEFAULT 'needs_confirmation',
  ADD COLUMN IF NOT EXISTS standard_pillows_confirmed_by text,
  ADD COLUMN IF NOT EXISTS standard_pillows_confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS v2_candidate_contact2x2_webp_url text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'ecommerce_listings_standard_pillows_confirmation_status_chk'
  ) THEN
    ALTER TABLE ecommerce_listings
      ADD CONSTRAINT ecommerce_listings_standard_pillows_confirmation_status_chk
      CHECK (
        standard_pillows_confirmation_status IN (
          'needs_confirmation',
          'confirmed'
        )
      );
  END IF;
END $$;

-- Expand v2_candidate_status to include approved_staged (PR #47 safety lock).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'ecommerce_listings_v2_candidate_status_chk'
  ) THEN
    ALTER TABLE ecommerce_listings
      DROP CONSTRAINT ecommerce_listings_v2_candidate_status_chk;
  END IF;

  ALTER TABLE ecommerce_listings
    ADD CONSTRAINT ecommerce_listings_v2_candidate_status_chk
    CHECK (
      v2_candidate_status IN (
        'none',
        'compiling',
        'candidate_ready',
        'gate_a_failed',
        'gate_b_failed',
        'approved_staged',
        'approved',
        'rejected',
        'flagged_cad_fix'
      )
    );
END $$;

COMMENT ON COLUMN ecommerce_listings.includes_standard_pillows IS
  'PR #47: true when live WAPF carried a top Pillow* field (backfilled 24/41). Hub confirmation only — 0 auto Woo writes.';
COMMENT ON COLUMN ecommerce_listings.standard_pillows_confirmation_status IS
  'PR #47: needs_confirmation | confirmed. Mia confirms Yes/No in Hub; Woo cutover deferred to PR #48.';
COMMENT ON COLUMN ecommerce_listings.v2_candidate_contact2x2_webp_url IS
  'PR #47: 1600×1600 2×2 diagnostic contact sheet under cad-models/v2-candidates/.';
COMMENT ON COLUMN ecommerce_listings.v2_candidate_status IS
  'PR #47: includes approved_staged (Hub-only; live Woo cutover waits for PR #48 v1.8.12).';

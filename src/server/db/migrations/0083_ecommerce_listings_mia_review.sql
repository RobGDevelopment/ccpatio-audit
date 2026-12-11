-- 0083_ecommerce_listings_mia_review.sql
-- Additive Mia parent-review columns on ecommerce_listings (PR #18 tracking).
-- Applied live 2026-12-10 from step-1 ops; keep for drizzle journal / PR #18.

ALTER TABLE ecommerce_listings
  ADD COLUMN IF NOT EXISTS mia_approval_status TEXT NOT NULL DEFAULT 'pending';

ALTER TABLE ecommerce_listings
  ADD COLUMN IF NOT EXISTS mia_notes TEXT;

ALTER TABLE ecommerce_listings
  ADD COLUMN IF NOT EXISTS mia_reviewed_by TEXT;

ALTER TABLE ecommerce_listings
  ADD COLUMN IF NOT EXISTS mia_reviewed_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ecommerce_listings_mia_approval_status_check'
  ) THEN
    ALTER TABLE ecommerce_listings
      ADD CONSTRAINT ecommerce_listings_mia_approval_status_check
      CHECK (mia_approval_status IN ('pending', 'approved', 'needs_changes'));
  END IF;
END $$;

UPDATE ecommerce_listings el
SET
  mia_approval_status = 'approved',
  mia_reviewed_at = COALESCE(
    NULLIF(sm.attributes->>'mia_approved_at', '')::timestamptz,
    NOW()
  ),
  mia_reviewed_by = COALESCE(el.mia_reviewed_by, 'backfill:sku_mappings.mia_phase1_approved')
FROM sku_mappings sm
WHERE sm.global_sku = el.global_sku
  AND (
    sm.attributes->>'mia_phase1_approved' = 'true'
    OR (sm.attributes->'mia_phase1_approved') = 'true'::jsonb
  )
  AND el.mia_approval_status = 'pending';

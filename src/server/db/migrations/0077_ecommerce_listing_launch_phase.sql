-- Additive: launch_phase on ecommerce_listings for Phase 1 Launch filter/toggle.
-- Values: 'phase_1' | 'later' (default 'later').
-- Idempotent. Zero drops. Apply via reviewed SQL migrate only (never live schema push).

ALTER TABLE "ecommerce_listings"
  ADD COLUMN IF NOT EXISTS "launch_phase" text NOT NULL DEFAULT 'later';

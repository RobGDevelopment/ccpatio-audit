-- 0085_local_0084_parity.sql
-- PR #41: Idempotent local parity for ecommerce_listings columns introduced in 0084.
-- Safe on live (no-op when columns already exist). Additive only.

ALTER TABLE ecommerce_listings
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE ecommerce_listings
  ADD COLUMN IF NOT EXISTS storefront_disclaimer_html TEXT;

ALTER TABLE ecommerce_listings
  ADD COLUMN IF NOT EXISTS storefront_install_pdf_url TEXT;

ALTER TABLE ecommerce_listings
  ADD COLUMN IF NOT EXISTS storefront_faqs_json JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Inactive twin for #30749 Round Daybed duplicate (idempotent).
UPDATE ecommerce_listings
SET is_active = false, launch_phase = 'later', updated_at = NOW()
WHERE global_sku = 'FIN-BRV-DYB-84X84-RND'
  AND (is_active IS DISTINCT FROM false OR launch_phase IS DISTINCT FROM 'later');

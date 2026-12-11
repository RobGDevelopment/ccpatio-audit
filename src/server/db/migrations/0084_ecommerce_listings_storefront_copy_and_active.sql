-- 0084_ecommerce_listings_storefront_copy_and_active.sql
-- PR #20: Hub-managed storefront copy + soft-inactive twin flag.
-- Additive only. Anti-bulldozer: blank Hub fields preserve live Woo content.

ALTER TABLE ecommerce_listings
  ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE ecommerce_listings
  ADD COLUMN IF NOT EXISTS storefront_disclaimer_html TEXT;

ALTER TABLE ecommerce_listings
  ADD COLUMN IF NOT EXISTS storefront_install_pdf_url TEXT;

ALTER TABLE ecommerce_listings
  ADD COLUMN IF NOT EXISTS storefront_faqs_json JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Inactive twin for #30749 Round Daybed duplicate.
UPDATE ecommerce_listings
SET is_active = false, launch_phase = 'later', updated_at = NOW()
WHERE global_sku = 'FIN-BRV-DYB-84X84-RND';

-- Additive: persist mint variation axis metadata on ecommerce_listings.
-- Canonical storefront listing table remains ecommerce_listings (one row per FIN-* SKU).
-- There is no separate storefront_listings / storefront_listing_variations table —
-- "variations" are sibling listing rows tagged variation:single|size|arm|handed.
-- Idempotent. Zero drops.

ALTER TABLE "ecommerce_listings"
  ADD COLUMN IF NOT EXISTS "orientation_mode" text;--> statement-breakpoint

ALTER TABLE "ecommerce_listings"
  ADD COLUMN IF NOT EXISTS "variation_kind" text;--> statement-breakpoint

-- Backfill from mint tags when present.
UPDATE "ecommerce_listings"
SET
  "variation_kind" = COALESCE(
    "variation_kind",
    CASE
      WHEN "tags" ? 'variation:handed' THEN 'handed'
      WHEN "tags" ? 'variation:arm' THEN 'arm'
      WHEN "tags" ? 'variation:size' THEN 'size'
      WHEN "tags" ? 'variation:single' OR "tags" ? 'variation:simple' THEN 'single'
      ELSE NULL
    END
  ),
  "orientation_mode" = COALESCE(
    "orientation_mode",
    CASE
      WHEN "tags" ? 'Left-Side' OR "product_name" ILIKE '%Left-Side%' THEN 'LS'
      WHEN "tags" ? 'Right-Side' OR "product_name" ILIKE '%Right-Side%' THEN 'RS'
      WHEN "tags" ? 'Armless' OR "product_name" ILIKE '%Armless%' THEN 'armless'
      WHEN "tags" ? 'With Arms' OR "product_name" ILIKE '%With Arms%' THEN 'with_arms'
      ELSE 'standard'
    END
  )
WHERE "tags" ?| ARRAY[
  'variation:handed',
  'variation:arm',
  'variation:size',
  'variation:single',
  'variation:simple',
  'Left-Side',
  'Right-Side',
  'Armless',
  'With Arms'
]
OR "product_name" ILIKE '%Left-Side%'
OR "product_name" ILIKE '%Right-Side%'
OR "product_name" ILIKE '%Armless%'
OR "product_name" ILIKE '%With Arms%';

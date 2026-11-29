-- Additive: explicit Katana factory match lock columns on sku_mappings,
-- storefront add-ons catalog table + 6 Day-1 seeds, and assigned_addons on ecommerce_listings.
-- Idempotent (IF NOT EXISTS / ON CONFLICT DO NOTHING). Zero drops.

ALTER TABLE "sku_mappings"
  ADD COLUMN IF NOT EXISTS "katana_matched_sku" text,
  ADD COLUMN IF NOT EXISTS "katana_matched_name" text,
  ADD COLUMN IF NOT EXISTS "katana_match_locked" boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "katana_matched_at" timestamptz,
  ADD COLUMN IF NOT EXISTS "katana_matched_by" text;

CREATE INDEX IF NOT EXISTS "sku_mappings_katana_matched_sku_idx"
  ON "sku_mappings" ("katana_matched_sku");

CREATE TABLE IF NOT EXISTS "ecommerce_storefront_addons" (
  "addon_sku" text PRIMARY KEY,
  "display_name" text NOT NULL,
  "description" text NOT NULL DEFAULT '',
  "price_delta" numeric(10, 2) NOT NULL DEFAULT 0,
  "applicable_archetypes" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "katana_variant_id" bigint,
  "katana_matched_sku" text,
  "katana_matched_name" text,
  "image_url" text,
  "is_active" boolean NOT NULL DEFAULT true,
  "sort_order" integer NOT NULL DEFAULT 0,
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE "ecommerce_listings"
  ADD COLUMN IF NOT EXISTS "assigned_addons" jsonb NOT NULL DEFAULT '[]'::jsonb;

INSERT INTO "ecommerce_storefront_addons" (
  "addon_sku",
  "display_name",
  "description",
  "price_delta",
  "applicable_archetypes",
  "is_active",
  "sort_order"
)
VALUES
  (
    'FIN-SQB-MIS-21X21',
    '21" × 21" Square Throw Pillow',
    '21" × 21" square Sunbrella/Ultraleather throw pillow tailored to match your frame and cushion selection.',
    85.00,
    '["seating","lounger"]'::jsonb,
    true,
    10
  ),
  (
    'FIN-SQB-MIS-23X23',
    '23" × 23" Square Throw Pillow',
    '23" × 23" oversized square throw pillow with quick-dry outdoor insert.',
    95.00,
    '["seating","lounger"]'::jsonb,
    true,
    20
  ),
  (
    'FIN-LMB-MIS-12X22',
    '12" × 22" Lumbar Throw Pillow',
    '12" × 22" supportive lumbar throw pillow with zippered outdoor fabric cover.',
    80.00,
    '["seating","lounger","dining"]'::jsonb,
    true,
    30
  ),
  (
    'ADD-PRO-COV',
    'All-Weather Protective Furniture Cover',
    'Breathable solution-dyed protective furniture cover custom-sized to the selected piece.',
    195.00,
    '["seating","lounger","dining","table"]'::jsonb,
    true,
    40
  ),
  (
    'ADD-QDR-COR',
    'Quick-Dry Reticulated Foam Cushion Core Upgrade',
    'Open-cell reticulated foam cushion core upgrade for rapid rain drainage and airflow.',
    150.00,
    '["seating","lounger"]'::jsonb,
    true,
    50
  ),
  (
    'ADD-UMB-BAS',
    'Weighted Commercial Umbrella Base',
    'Heavy-duty commercial umbrella base engineered for coastal wind stability.',
    245.00,
    '["umbrella"]'::jsonb,
    true,
    60
  )
ON CONFLICT ("addon_sku") DO NOTHING;

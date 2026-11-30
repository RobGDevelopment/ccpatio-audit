-- Additive: pricing_mode on storefront add-ons + Ironwood Accents ($100/arm) + Slide Table Upgrade seeds.
-- Idempotent. Zero drops.

ALTER TABLE "ecommerce_storefront_addons"
  ADD COLUMN IF NOT EXISTS "pricing_mode" text NOT NULL DEFAULT 'flat';

-- Guard known modes (nullable-safe for older rows already defaulted).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ecommerce_storefront_addons_pricing_mode_known'
  ) THEN
    ALTER TABLE "ecommerce_storefront_addons"
      ADD CONSTRAINT "ecommerce_storefront_addons_pricing_mode_known"
      CHECK ("pricing_mode" IN ('flat', 'per_arm'));
  END IF;
END $$;

INSERT INTO "ecommerce_storefront_addons" (
  "addon_sku",
  "display_name",
  "description",
  "price_delta",
  "applicable_archetypes",
  "is_active",
  "sort_order",
  "pricing_mode"
)
VALUES
  (
    'FIN-ESY-MIS-ADDIRONWOOD',
    'Ironwood Accents',
    'Solid ironwood arm accents priced at $100 per arm (1 arm = $100, 2 arms = $200).',
    100.00,
    '["seating","lounger","dining"]'::jsonb,
    true,
    70,
    'per_arm'
  ),
  (
    'ADD-SLD-TBL',
    'Slide Table Upgrade',
    'Slide-out side table upgrade integrated with the selected seating or lounge frame.',
    250.00,
    '["seating","lounger","dining","table"]'::jsonb,
    true,
    80,
    'flat'
  )
ON CONFLICT ("addon_sku") DO UPDATE SET
  "display_name" = EXCLUDED."display_name",
  "description" = EXCLUDED."description",
  "price_delta" = EXCLUDED."price_delta",
  "applicable_archetypes" = EXCLUDED."applicable_archetypes",
  "is_active" = EXCLUDED."is_active",
  "sort_order" = EXCLUDED."sort_order",
  "pricing_mode" = EXCLUDED."pricing_mode",
  "updated_at" = now();

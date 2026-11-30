-- Additive: Large Lumbar Pillow addon, Taylor Chair w/ Arms Ironwood enablement,
-- Bravada Ottoman 22x30 realistic ship profile. Idempotent. Zero drops.

-- 1) Clarify Small Lumbar display name (existing Day-1 SKU).
UPDATE "ecommerce_storefront_addons"
SET
  "display_name" = 'Small Lumbar Pillow (12" × 22")',
  "description" = '12" × 22" supportive lumbar throw pillow with zippered outdoor fabric cover.',
  "updated_at" = now()
WHERE "addon_sku" = 'FIN-LMB-MIS-12X22';

-- 2) Seed Large Lumbar alongside Small (FIN-LMB grammar; Katana links via FIN-CAB-MIS-12X24).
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
VALUES (
  'FIN-LMB-MIS-12X24',
  'Large Lumbar Pillow (12" × 24")',
  '12" × 24" large lumbar throw pillow with zippered outdoor fabric cover.',
  90.00,
  '["seating","lounger","dining"]'::jsonb,
  true,
  35,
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

-- 3) Enable Ironwood Accents on Taylor Chair with Arms only (exclude armless sibling).
UPDATE "ecommerce_listings" AS el
SET
  "assigned_addons" = CASE
    WHEN el."assigned_addons" IS NULL
      OR jsonb_typeof(el."assigned_addons") <> 'array'
      OR jsonb_array_length(el."assigned_addons") = 0
    THEN '[{"addonSku":"FIN-ESY-MIS-ADDIRONWOOD","enabled":true,"priceOverride":null}]'::jsonb
    WHEN NOT EXISTS (
      SELECT 1
      FROM jsonb_array_elements(el."assigned_addons") AS e(elem)
      WHERE upper(e.elem->>'addonSku') IN ('FIN-ESY-MIS-ADDIRONWOOD', 'ADD-IRN-ACC')
    )
    THEN el."assigned_addons" || '[{"addonSku":"FIN-ESY-MIS-ADDIRONWOOD","enabled":true,"priceOverride":null}]'::jsonb
    ELSE (
      SELECT COALESCE(jsonb_agg(
        CASE
          WHEN upper(e.elem->>'addonSku') IN ('FIN-ESY-MIS-ADDIRONWOOD', 'ADD-IRN-ACC')
          THEN jsonb_set(
            jsonb_set(e.elem, '{enabled}', 'true'::jsonb, true),
            '{addonSku}',
            '"FIN-ESY-MIS-ADDIRONWOOD"'::jsonb,
            true
          )
          ELSE e.elem
        END
      ), '[]'::jsonb)
      FROM jsonb_array_elements(el."assigned_addons") AS e(elem)
    )
  END,
  "updated_at" = now()
WHERE el."global_sku" = 'FIN-TAY-DIN-CHA-24X23';

-- 4) Realistic freight weight for Bravada Ottoman 22×30 (override inflated heuristic ~62→70 path).
-- Only when the SKU exists in sku_mappings (FK). Never clobber a manual portal weight < 60 lb.
INSERT INTO "catalog_ship_profiles" (
  "global_sku",
  "length_in",
  "width_in",
  "height_in",
  "weight_lb",
  "freight_auto_derived"
)
SELECT
  'FIN-BRV-OTT-22X30',
  34,
  26,
  20,
  40,
  false
WHERE EXISTS (
  SELECT 1 FROM "sku_mappings" WHERE "global_sku" = 'FIN-BRV-OTT-22X30'
)
ON CONFLICT ("global_sku") DO UPDATE SET
  "length_in" = COALESCE("catalog_ship_profiles"."length_in", EXCLUDED."length_in"),
  "width_in" = COALESCE("catalog_ship_profiles"."width_in", EXCLUDED."width_in"),
  "height_in" = COALESCE("catalog_ship_profiles"."height_in", EXCLUDED."height_in"),
  "weight_lb" = CASE
    WHEN "catalog_ship_profiles"."freight_auto_derived" IS TRUE
      OR "catalog_ship_profiles"."weight_lb" IS NULL
      OR "catalog_ship_profiles"."weight_lb"::numeric >= 60
    THEN EXCLUDED."weight_lb"
    ELSE "catalog_ship_profiles"."weight_lb"
  END,
  "freight_auto_derived" = CASE
    WHEN "catalog_ship_profiles"."freight_auto_derived" IS TRUE
      OR "catalog_ship_profiles"."weight_lb" IS NULL
      OR "catalog_ship_profiles"."weight_lb"::numeric >= 60
    THEN false
    ELSE "catalog_ship_profiles"."freight_auto_derived"
  END,
  "updated_at" = now();

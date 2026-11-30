-- Additive: Welded Slide Table $500, Dekton Side Arm $300/side, Weather-Proof Covers $250,
-- replace 21×21 square pillow with 17×17. Idempotent. Zero drops.

-- 1) Welded Slide Table (12"×30") — keep ADD-SLD-TBL SKU, reprice + rename.
UPDATE "ecommerce_storefront_addons"
SET
  "display_name" = 'Welded Slide Table (12"×30")',
  "description" = 'Welded 12" × 30" slide table with mandatory Dekton finish selection at checkout.',
  "price_delta" = 500.00,
  "applicable_archetypes" = '["seating","lounger","dining","table"]'::jsonb,
  "is_active" = true,
  "sort_order" = 80,
  "pricing_mode" = 'flat',
  "updated_at" = now()
WHERE "addon_sku" = 'ADD-SLD-TBL';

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
SELECT
  'ADD-SLD-TBL',
  'Welded Slide Table (12"×30")',
  'Welded 12" × 30" slide table with mandatory Dekton finish selection at checkout.',
  500.00,
  '["seating","lounger","dining","table"]'::jsonb,
  true,
  80,
  'flat'
WHERE NOT EXISTS (
  SELECT 1 FROM "ecommerce_storefront_addons" WHERE "addon_sku" = 'ADD-SLD-TBL'
);

-- 2) Welded Dekton Side Arm (8" Wide) — $300 per side.
INSERT INTO "ecommerce_storefront_addons" (
  "addon_sku",
  "display_name",
  "description",
  "price_delta",
  "applicable_archetypes",
  "is_active",
  "sort_order",
  "pricing_mode",
  "katana_matched_sku"
)
VALUES (
  'FIN-ESY-MIS-DKT-SIDEARM',
  'Welded Dekton Side Arm (8" Wide)',
  'Welded 8" wide Dekton side arm priced at $300 per side. Requires Dekton finish selection at checkout.',
  300.00,
  '["seating","lounger","dining"]'::jsonb,
  true,
  75,
  'per_arm',
  'FIN-ESY-MIS-DKT-SIDEARM'
)
ON CONFLICT ("addon_sku") DO UPDATE SET
  "display_name" = EXCLUDED."display_name",
  "description" = EXCLUDED."description",
  "price_delta" = EXCLUDED."price_delta",
  "applicable_archetypes" = EXCLUDED."applicable_archetypes",
  "is_active" = EXCLUDED."is_active",
  "sort_order" = EXCLUDED."sort_order",
  "pricing_mode" = EXCLUDED."pricing_mode",
  "katana_matched_sku" = COALESCE(
    "ecommerce_storefront_addons"."katana_matched_sku",
    EXCLUDED."katana_matched_sku"
  ),
  "updated_at" = now();

-- 3) Weather-Proof Covers — $250.
UPDATE "ecommerce_storefront_addons"
SET
  "display_name" = 'Weather-Proof Covers',
  "description" = 'Breathable weather-proof protective furniture cover custom-sized to the selected piece.',
  "price_delta" = 250.00,
  "is_active" = true,
  "updated_at" = now()
WHERE "addon_sku" = 'ADD-PRO-COV';

-- 4) Seed / upsert 17"×17" Square Pillow (replaces 21×21).
INSERT INTO "ecommerce_storefront_addons" (
  "addon_sku",
  "display_name",
  "description",
  "price_delta",
  "applicable_archetypes",
  "is_active",
  "sort_order",
  "pricing_mode",
  "katana_matched_sku"
)
VALUES (
  'FIN-SQB-MIS-17X17',
  '17" × 17" Square Throw Pillow',
  '17" × 17" square Sunbrella/Ultraleather throw pillow tailored to match your frame and cushion selection.',
  85.00,
  '["seating","lounger"]'::jsonb,
  true,
  10,
  'flat',
  'FIN-CAB-MIS-17X17'
)
ON CONFLICT ("addon_sku") DO UPDATE SET
  "display_name" = EXCLUDED."display_name",
  "description" = EXCLUDED."description",
  "price_delta" = EXCLUDED."price_delta",
  "applicable_archetypes" = EXCLUDED."applicable_archetypes",
  "is_active" = EXCLUDED."is_active",
  "sort_order" = EXCLUDED."sort_order",
  "pricing_mode" = EXCLUDED."pricing_mode",
  "katana_matched_sku" = COALESCE(
    "ecommerce_storefront_addons"."katana_matched_sku",
    EXCLUDED."katana_matched_sku"
  ),
  "updated_at" = now();

-- Copy Katana link from legacy 21×21 row when present and 17×17 is still unlinked.
UPDATE "ecommerce_storefront_addons" AS dest
SET
  "katana_variant_id" = src."katana_variant_id",
  "katana_matched_sku" = COALESCE(dest."katana_matched_sku", src."katana_matched_sku", 'FIN-CAB-MIS-17X17'),
  "katana_matched_name" = COALESCE(dest."katana_matched_name", src."katana_matched_name"),
  "image_url" = COALESCE(dest."image_url", src."image_url"),
  "updated_at" = now()
FROM "ecommerce_storefront_addons" AS src
WHERE dest."addon_sku" = 'FIN-SQB-MIS-17X17'
  AND src."addon_sku" = 'FIN-SQB-MIS-21X21'
  AND dest."katana_variant_id" IS NULL
  AND src."katana_variant_id" IS NOT NULL;

-- 5) Ensure 23×23 Square + 12×24 Large Lumbar remain active & toggleable.
UPDATE "ecommerce_storefront_addons"
SET
  "display_name" = '23" × 23" Square Throw Pillow',
  "description" = '23" × 23" oversized square throw pillow with quick-dry outdoor insert.',
  "is_active" = true,
  "updated_at" = now()
WHERE "addon_sku" = 'FIN-SQB-MIS-23X23';

UPDATE "ecommerce_storefront_addons"
SET
  "display_name" = '12" × 24" Pillow (Large Lumbar)',
  "description" = '12" × 24" large lumbar throw pillow with zippered outdoor fabric cover.',
  "is_active" = true,
  "updated_at" = now()
WHERE "addon_sku" = 'FIN-LMB-MIS-12X24';

-- 6) Rewrite listing assignments: FIN-SQB-MIS-21X21 → FIN-SQB-MIS-17X17, then dedupe by SKU.
UPDATE "ecommerce_listings"
SET
  "assigned_addons" = COALESCE((
    SELECT jsonb_agg(e.elem ORDER BY e.ord)
    FROM (
      SELECT
        CASE
          WHEN upper(COALESCE(t.elem->>'addonSku', '')) = 'FIN-SQB-MIS-21X21'
          THEN jsonb_set(t.elem, '{addonSku}', '"FIN-SQB-MIS-17X17"'::jsonb, true)
          ELSE t.elem
        END AS elem,
        t.ord,
        row_number() OVER (
          PARTITION BY CASE
            WHEN upper(COALESCE(t.elem->>'addonSku', '')) = 'FIN-SQB-MIS-21X21'
            THEN 'FIN-SQB-MIS-17X17'
            ELSE upper(COALESCE(t.elem->>'addonSku', ''))
          END
          ORDER BY t.ord
        ) AS rn
      FROM jsonb_array_elements(
        CASE
          WHEN jsonb_typeof("assigned_addons") = 'array' THEN "assigned_addons"
          ELSE '[]'::jsonb
        END
      ) WITH ORDINALITY AS t(elem, ord)
      WHERE upper(COALESCE(t.elem->>'addonSku', '')) <> 'ADD-QDR-COR'
    ) AS e
    WHERE e.rn = 1
  ), '[]'::jsonb),
  "updated_at" = now()
WHERE jsonb_typeof("assigned_addons") = 'array'
  AND EXISTS (
    SELECT 1
    FROM jsonb_array_elements("assigned_addons") AS e(elem)
    WHERE upper(COALESCE(e.elem->>'addonSku', '')) = 'FIN-SQB-MIS-21X21'
  );

-- 7) Permanently retire FIN-SQB-MIS-21X21 (replaced by FIN-SQB-MIS-17X17).
UPDATE "ecommerce_storefront_addons"
SET
  "is_active" = false,
  "display_name" = '21" × 21" Square Throw Pillow (retired — use 17"×17")',
  "updated_at" = now()
WHERE "addon_sku" = 'FIN-SQB-MIS-21X21';

-- Additive: optional Mia product sub-header text + retire ADD-QDR-COR.
-- Idempotent (IF NOT EXISTS / guarded updates). Zero drops.

-- 1) Optional per-listing sub-header (blank by default).
ALTER TABLE "ecommerce_listings"
  ADD COLUMN IF NOT EXISTS "subheader_text" text;--> statement-breakpoint

-- 2) Deactivate Quick-Dry Reticulated Foam Cushion Core Upgrade (ADD-QDR-COR).
UPDATE "ecommerce_storefront_addons"
SET
  "is_active" = false,
  "updated_at" = now()
WHERE "addon_sku" = 'ADD-QDR-COR';--> statement-breakpoint

-- 3) Strip ADD-QDR-COR from every listing assignment so it never serializes into
--    _ccpatio_addons_json (even if a stale enabled:true entry remains).
UPDATE "ecommerce_listings"
SET
  "assigned_addons" = COALESCE((
    SELECT jsonb_agg(e.elem)
    FROM jsonb_array_elements(
      CASE
        WHEN jsonb_typeof("assigned_addons") = 'array' THEN "assigned_addons"
        ELSE '[]'::jsonb
      END
    ) AS e(elem)
    WHERE upper(COALESCE(e.elem->>'addonSku', '')) <> 'ADD-QDR-COR'
  ), '[]'::jsonb),
  "updated_at" = now()
WHERE jsonb_typeof("assigned_addons") = 'array'
  AND EXISTS (
    SELECT 1
    FROM jsonb_array_elements("assigned_addons") AS e(elem)
    WHERE upper(COALESCE(e.elem->>'addonSku', '')) = 'ADD-QDR-COR'
  );

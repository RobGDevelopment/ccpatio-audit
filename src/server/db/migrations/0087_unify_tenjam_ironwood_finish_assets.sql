-- PR #44: Unify Tenjam Splash + Ironwood into ecommerce_finish_assets (additive only).
-- Extends finish registry for PBR substrate binding + KTX2 CDN URLs.

ALTER TABLE public.ecommerce_finish_assets
  ADD COLUMN IF NOT EXISTS material_family text NOT NULL DEFAULT 'sunbrella_cloth',
  ADD COLUMN IF NOT EXISTS substrate_id text NOT NULL DEFAULT 'sub_sunbrella_boucle',
  ADD COLUMN IF NOT EXISTS target_slots text[] NOT NULL DEFAULT ARRAY['Cushion']::text[],
  ADD COLUMN IF NOT EXISTS render_mode text NOT NULL DEFAULT 'textured_ktx2',
  ADD COLUMN IF NOT EXISTS base_color_srgb_hex char(7),
  ADD COLUMN IF NOT EXISTS repeat_inches_x numeric(6,2) NOT NULL DEFAULT 8.00,
  ADD COLUMN IF NOT EXISTS repeat_inches_y numeric(6,2) NOT NULL DEFAULT 8.00,
  ADD COLUMN IF NOT EXISTS ktx2_1024_url text,
  ADD COLUMN IF NOT EXISTS ktx2_2048_url text,
  ADD COLUMN IF NOT EXISTS ar_fallback_1024_jpg_url text,
  ADD COLUMN IF NOT EXISTS cielab_delta_l95 numeric(5,2),
  ADD COLUMN IF NOT EXISTS cielab_delta_c95 numeric(5,2);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ecommerce_finish_assets_material_family_check'
  ) THEN
    ALTER TABLE public.ecommerce_finish_assets
      ADD CONSTRAINT ecommerce_finish_assets_material_family_check
      CHECK (material_family IN (
        'sunbrella_cloth',
        'ultraleather',
        'powdercoat_matte',
        'powdercoat_metallic',
        'dekton_stone',
        'tenjam_rotomold_pe',
        'ironwood_hardwood'
      ));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ecommerce_finish_assets_render_mode_check'
  ) THEN
    ALTER TABLE public.ecommerce_finish_assets
      ADD CONSTRAINT ecommerce_finish_assets_render_mode_check
      CHECK (render_mode IN ('textured_ktx2', 'solid_calibrated', 'speckled_pe_ktx2'));
  END IF;
END $$;

-- Widen finish_category to allow tenjam / ironwood / accent rows (additive).
ALTER TABLE public.ecommerce_finish_assets
  DROP CONSTRAINT IF EXISTS ecommerce_finish_assets_finish_category_check;

ALTER TABLE public.ecommerce_finish_assets
  ADD CONSTRAINT ecommerce_finish_assets_finish_category_check
  CHECK (finish_category IN ('fabric','powder','dekton','tenjam','ironwood','accent'));

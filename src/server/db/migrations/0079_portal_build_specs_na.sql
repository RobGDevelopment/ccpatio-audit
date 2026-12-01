-- 0079_portal_build_specs_na.sql
-- Additive only: legacy text mirror for Back Height + document extended na_fields keys.
-- No drops, no drizzle-kit push, no price mutations.

ALTER TABLE "finished_goods_catalog"
  ADD COLUMN IF NOT EXISTS "back_height" text;

COMMENT ON COLUMN "finished_goods_catalog"."na_fields" IS
  'PIM fields marked Not Applicable. Keys: msrp, length, depth, height, arm_height, sit_height, seat_height, back_height, table_height, pillow, orientation, arm_style, addon_arm, image, primary_image, factory_readiness, steel_msrp, aluminum_msrp';

COMMENT ON COLUMN "finished_goods_catalog"."seat_height_in" IS
  'Seat Height (SH) inches — fabrication / Katana build spec';

COMMENT ON COLUMN "finished_goods_catalog"."back_height_in" IS
  'Back Height (BH) inches — fabrication / Katana build spec';

-- Additive only: catalog dims SSOT, operator locks, Mia resolution queue.
-- Zero drops / truncates. Safe to re-run (IF NOT EXISTS / ADD COLUMN IF NOT EXISTS).

-- ── ecommerce_listings: storefront title + locks + archetype ──────────────
ALTER TABLE "ecommerce_listings"
  ADD COLUMN IF NOT EXISTS "storefront_display_title" text;
ALTER TABLE "ecommerce_listings"
  ADD COLUMN IF NOT EXISTS "operator_locked_fields" jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE "ecommerce_listings"
  ADD COLUMN IF NOT EXISTS "product_archetype" text;
ALTER TABLE "ecommerce_listings"
  ADD COLUMN IF NOT EXISTS "geometry_shape" text;

-- ── ecommerce_finish_assets: operator locks ───────────────────────────────
ALTER TABLE "ecommerce_finish_assets"
  ADD COLUMN IF NOT EXISTS "operator_locked_fields" jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE "ecommerce_finish_assets"
  ADD COLUMN IF NOT EXISTS "vendor_sku" text;

-- ── finished_goods_catalog: numeric build dims (additive) ─────────────────
ALTER TABLE "finished_goods_catalog"
  ADD COLUMN IF NOT EXISTS "overall_width_in" numeric(10, 2);
ALTER TABLE "finished_goods_catalog"
  ADD COLUMN IF NOT EXISTS "overall_depth_in" numeric(10, 2);
ALTER TABLE "finished_goods_catalog"
  ADD COLUMN IF NOT EXISTS "overall_height_in" numeric(10, 2);
ALTER TABLE "finished_goods_catalog"
  ADD COLUMN IF NOT EXISTS "net_weight_lbs" numeric(10, 2);
ALTER TABLE "finished_goods_catalog"
  ADD COLUMN IF NOT EXISTS "diameter_in" numeric(10, 2);
ALTER TABLE "finished_goods_catalog"
  ADD COLUMN IF NOT EXISTS "radius_in" numeric(10, 2);
ALTER TABLE "finished_goods_catalog"
  ADD COLUMN IF NOT EXISTS "arc_corner_radius_in" numeric(10, 2);
ALTER TABLE "finished_goods_catalog"
  ADD COLUMN IF NOT EXISTS "seat_height_in" numeric(10, 2);
ALTER TABLE "finished_goods_catalog"
  ADD COLUMN IF NOT EXISTS "frame_deck_height_in" numeric(10, 2);
ALTER TABLE "finished_goods_catalog"
  ADD COLUMN IF NOT EXISTS "back_height_in" numeric(10, 2);
ALTER TABLE "finished_goods_catalog"
  ADD COLUMN IF NOT EXISTS "arm_height_in" numeric(10, 2);
ALTER TABLE "finished_goods_catalog"
  ADD COLUMN IF NOT EXISTS "seat_depth_in" numeric(10, 2);
ALTER TABLE "finished_goods_catalog"
  ADD COLUMN IF NOT EXISTS "inside_seat_width_in" numeric(10, 2);
ALTER TABLE "finished_goods_catalog"
  ADD COLUMN IF NOT EXISTS "cushion_thickness_in" numeric(10, 2);
ALTER TABLE "finished_goods_catalog"
  ADD COLUMN IF NOT EXISTS "table_height_in" numeric(10, 2);
ALTER TABLE "finished_goods_catalog"
  ADD COLUMN IF NOT EXISTS "height_tier" text;
ALTER TABLE "finished_goods_catalog"
  ADD COLUMN IF NOT EXISTS "apron_clearance_in" numeric(10, 2);
ALTER TABLE "finished_goods_catalog"
  ADD COLUMN IF NOT EXISTS "top_thickness_mm" numeric(10, 2);
ALTER TABLE "finished_goods_catalog"
  ADD COLUMN IF NOT EXISTS "edge_radius_in" numeric(10, 2);
ALTER TABLE "finished_goods_catalog"
  ADD COLUMN IF NOT EXISTS "riser_height_in" numeric(10, 2);
ALTER TABLE "finished_goods_catalog"
  ADD COLUMN IF NOT EXISTS "max_water_depth_in" numeric(10, 2);
ALTER TABLE "finished_goods_catalog"
  ADD COLUMN IF NOT EXISTS "canopy_span_in" numeric(10, 2);
ALTER TABLE "finished_goods_catalog"
  ADD COLUMN IF NOT EXISTS "pole_diameter_in" numeric(10, 2);
ALTER TABLE "finished_goods_catalog"
  ADD COLUMN IF NOT EXISTS "base_weight_lbs" numeric(10, 2);
ALTER TABLE "finished_goods_catalog"
  ADD COLUMN IF NOT EXISTS "operator_locked_fields" jsonb NOT NULL DEFAULT '[]'::jsonb;

-- ── catalog_ship_profiles: auto-derived freight flag ──────────────────────
ALTER TABLE "catalog_ship_profiles"
  ADD COLUMN IF NOT EXISTS "freight_auto_derived" boolean NOT NULL DEFAULT false;

-- ── mia_resolution_items: Needs Mia Resolution queue ──────────────────────
CREATE TABLE IF NOT EXISTS "mia_resolution_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "conflict_type" text NOT NULL,
  "sku_a" text,
  "sku_b" text,
  "finish_key" text,
  "title" text NOT NULL,
  "why" text NOT NULL,
  "option_a" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "option_b" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "status" text NOT NULL DEFAULT 'open',
  "resolved_choice" text,
  "resolved_by" text,
  "resolved_at" timestamptz,
  "payload" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "mia_resolution_items_status_idx"
  ON "mia_resolution_items" ("status");
CREATE INDEX IF NOT EXISTS "mia_resolution_items_conflict_type_idx"
  ON "mia_resolution_items" ("conflict_type");
CREATE INDEX IF NOT EXISTS "mia_resolution_items_sku_a_idx"
  ON "mia_resolution_items" ("sku_a");

-- 0093_showroom_stock_photos.sql
-- Packet F1 / P1-13: showroom stock photos chosen by the uploader at upload time.
-- "Showroom only" photos live here and never touch finished_goods_catalog.image_url
-- (the canonical website image fed to /api/ecommerce/woo-pull-feed).
-- ADDITIVE ONLY: CREATE TABLE IF NOT EXISTS / ENABLE ROW LEVEL SECURITY / REVOKE.
-- No existing table or column is altered or dropped.

CREATE TABLE IF NOT EXISTS "showroom_stock_photos" (
  "sku" text PRIMARY KEY NOT NULL,
  "image_url" text NOT NULL,
  "storage_path" text NOT NULL,
  "website_photo" boolean NOT NULL DEFAULT false,
  "uploaded_by" text NOT NULL,
  "uploaded_at" timestamptz NOT NULL DEFAULT now()
);--> statement-breakpoint
ALTER TABLE "showroom_stock_photos" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
DO $$ BEGIN
  REVOKE ALL ON TABLE "showroom_stock_photos" FROM anon, authenticated;
EXCEPTION
  WHEN undefined_object THEN NULL;
END $$;

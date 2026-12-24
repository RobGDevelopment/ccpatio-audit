-- 0094_woo_media_attachment_map.sql
-- Phase 0b (R1): SHA-256 Woo media reuse. Maps a GPS-safe Hub master (source_sha256) to the
-- WordPress attachment it was sideloaded as on one Woo site, so re-pushes send { id } instead
-- of minting a duplicate attachment. On `woocommerce_product_invalid_image_id` the row is
-- deleted and the push retries once with { src } (self-heal).
-- ADDITIVE ONLY: CREATE TABLE IF NOT EXISTS / ENABLE ROW LEVEL SECURITY / REVOKE.
-- No existing table or column is altered or dropped.
--
-- drizzle.__drizzle_migrations stops at 0077 (0078-0093 were applied by hand), so apply this
-- file with a targeted single-transaction script, never the batch migrator or drizzle-kit push:
--   BEGIN; SET LOCAL lock_timeout = '3s'; SET LOCAL statement_timeout = '30s';
--   <this file>
--   COMMIT;

CREATE TABLE IF NOT EXISTS "woo_media_attachment_map" (
  "woo_site_host" text NOT NULL,
  "source_sha256" text NOT NULL,
  "wp_attachment_id" integer NOT NULL,
  "woo_web_path" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "woo_media_attachment_map_pkey" PRIMARY KEY ("woo_site_host", "source_sha256"),
  CONSTRAINT "woo_media_attachment_map_sha256_hex" CHECK ("source_sha256" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "woo_media_attachment_map_attachment_positive" CHECK ("wp_attachment_id" > 0)
);--> statement-breakpoint
ALTER TABLE "woo_media_attachment_map" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "woo_media_attachment_map" FROM PUBLIC;--> statement-breakpoint
DO $$ BEGIN
  REVOKE ALL ON TABLE public.woo_media_attachment_map FROM PUBLIC, anon, authenticated;
EXCEPTION
  WHEN undefined_object THEN NULL;
END $$;

-- 0099_order_crate_audits.sql
-- Phase 5: Sidecar table for optional Phoenix shop-dock tape-measure crate audits comparing
-- actual measured dims/weight against both `legacy_double_pad` and `auto` packaging solver outputs.
-- ADDITIVE ONLY: CREATE TABLE/INDEX IF NOT EXISTS, ENABLE ROW LEVEL SECURITY, REVOKE.
--
-- Apply in ONE supervised transaction from the SQL editor:
--   BEGIN;
--   SET LOCAL lock_timeout = '3s';
--   SET LOCAL statement_timeout = '30s';
--   <this file>
--   COMMIT;
-- then `npm run db:drift:live`.
--
-- The app connects as the table owner (postgres) through POSTGRES_URL, so RLS with no policies and
-- the revokes below do not affect it; they keep the Supabase Data API (anon / authenticated) closed.

CREATE TABLE IF NOT EXISTS "ecommerce_order_crate_audits" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "client_idempotency_key" uuid NOT NULL UNIQUE,
  "woo_order_id" text NOT NULL,
  "sku_summary" text NOT NULL,
  "actual_length_in" numeric(6,2) NOT NULL CHECK ("actual_length_in" > 0 AND "actual_length_in" <= 300),
  "actual_width_in" numeric(6,2) NOT NULL CHECK ("actual_width_in" > 0 AND "actual_width_in" <= 150),
  "actual_height_in" numeric(6,2) NOT NULL CHECK ("actual_height_in" > 0 AND "actual_height_in" <= 150),
  "actual_weight_lbs" numeric(7,2) NOT NULL CHECK ("actual_weight_lbs" > 0 AND "actual_weight_lbs" <= 5000),
  "solver_legacy_json" jsonb NOT NULL,
  "solver_auto_json" jsonb NOT NULL,
  "measured_by_staff_id" uuid REFERENCES "hub_staff_members"("id"),
  "measured_at" timestamptz NOT NULL DEFAULT now()
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ecommerce_order_crate_audits_order_idx" ON "ecommerce_order_crate_audits" ("woo_order_id", "measured_at" DESC);--> statement-breakpoint
ALTER TABLE "ecommerce_order_crate_audits" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "ecommerce_order_crate_audits" FROM PUBLIC;--> statement-breakpoint
DO $$ BEGIN
  REVOKE ALL ON TABLE "ecommerce_order_crate_audits" FROM anon, authenticated;
EXCEPTION WHEN undefined_object THEN NULL; END $$;

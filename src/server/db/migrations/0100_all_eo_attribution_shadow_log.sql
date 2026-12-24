-- 0100_all_eo_attribution_shadow_log.sql
-- Phase 6: shadow-mode log of how each CRM contact first reached the storefront (read from the
-- contact's attribution record; nothing is ever written back to the CRM).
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

CREATE TABLE IF NOT EXISTS "hub_attribution_shadow_log" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "ghl_contact_id" text NOT NULL,
  "ghl_opportunity_id" text,
  "woo_order_id" text,
  "staff_entered_source" text,
  "classified_channel" text NOT NULL CHECK ("classified_channel" IN ('Google Ads', 'Google Business Profile', 'AI Assistant', 'Google Organic', 'Unverified Google', 'Direct / Other')),
  "evidence" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "mode" text NOT NULL DEFAULT 'log' CHECK ("mode" IN ('log', 'live')),
  "evaluated_at" timestamptz NOT NULL DEFAULT now()
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "hub_attribution_shadow_log_contact_opp_uidx" ON "hub_attribution_shadow_log" ("ghl_contact_id", coalesce("ghl_opportunity_id", ''));--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "hub_attribution_shadow_log_evaluated_idx" ON "hub_attribution_shadow_log" ("evaluated_at" DESC);--> statement-breakpoint
ALTER TABLE "hub_attribution_shadow_log" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "hub_attribution_shadow_log" FROM PUBLIC;--> statement-breakpoint
DO $$ BEGIN
  REVOKE ALL ON TABLE "hub_attribution_shadow_log" FROM anon, authenticated;
EXCEPTION WHEN undefined_object THEN NULL; END $$;

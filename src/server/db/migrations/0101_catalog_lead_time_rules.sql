-- 0101_catalog_lead_time_rules.sql
-- Phase 7: editable Build & Ship lead-time rules (Lead-Time Studio). One row per scope:
--   origin_default ('in_house' | 'third_party'), vendor (public brand, e.g. 'tenjam'),
--   family_sku (parent / anchor SKU) or global_sku (one product). Until this file is applied the
--   Hub uses built-in defaults (in-house 30-40 business days, third-party 20) and refuses writes.
-- ADDITIVE ONLY: CREATE TABLE IF NOT EXISTS, ENABLE ROW LEVEL SECURITY, REVOKE. No data rows.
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

CREATE TABLE IF NOT EXISTS "catalog_lead_time_rules" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "scope_type" text NOT NULL,
  "scope_key" text NOT NULL,
  "min_business_days" integer NOT NULL,
  "max_business_days" integer NOT NULL,
  "customer_label" text NOT NULL,
  "sync_to_woo" boolean NOT NULL DEFAULT true,
  "updated_by_email" text,
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "catalog_lead_time_rules_scope_uidx" UNIQUE ("scope_type", "scope_key"),
  -- Named explicitly so they match the Drizzle model (an unnamed two-column CHECK would be
  -- auto-named "catalog_lead_time_rules_check" by Postgres and drift from schema.ts).
  CONSTRAINT "catalog_lead_time_rules_scope_type_check" CHECK ("scope_type" IN ('origin_default', 'vendor', 'family_sku', 'global_sku')),
  CONSTRAINT "catalog_lead_time_rules_min_business_days_check" CHECK ("min_business_days" > 0 AND "min_business_days" <= 180),
  CONSTRAINT "catalog_lead_time_rules_max_business_days_check" CHECK ("max_business_days" >= "min_business_days" AND "max_business_days" <= 180)
);--> statement-breakpoint
ALTER TABLE "catalog_lead_time_rules" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "catalog_lead_time_rules" FROM PUBLIC;--> statement-breakpoint
DO $$ BEGIN
  REVOKE ALL ON TABLE "catalog_lead_time_rules" FROM anon, authenticated;
EXCEPTION WHEN undefined_object THEN NULL; END $$;

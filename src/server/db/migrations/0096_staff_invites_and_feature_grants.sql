-- 0096_staff_invites_and_feature_grants.sql
-- Phase 2.6: two-path staff access, SuperAdmin @ccpatio.com invites, and feature-grant checkboxes.
-- ADDITIVE ONLY: ADD COLUMN IF NOT EXISTS / CHECK constraints / ENABLE ROW LEVEL SECURITY / REVOKE.
-- No table or column is dropped, altered in type, or renamed, and no backfill DML runs.
-- The NOT NULL column uses a constant default ('legacy'), which is metadata-only in Postgres.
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

ALTER TABLE "hub_staff_members" ADD COLUMN IF NOT EXISTS "feature_grants" text[];--> statement-breakpoint
ALTER TABLE "hub_staff_members" ADD COLUMN IF NOT EXISTS "provisioned_source" text NOT NULL DEFAULT 'legacy';--> statement-breakpoint
ALTER TABLE "hub_staff_members" ADD COLUMN IF NOT EXISTS "invited_by_staff_id" uuid REFERENCES "hub_staff_members"("id");--> statement-breakpoint
ALTER TABLE "hub_staff_members" ADD COLUMN IF NOT EXISTS "deactivated_reason" text;--> statement-breakpoint
ALTER TABLE "hub_staff_members" ADD COLUMN IF NOT EXISTS "deactivated_at" timestamptz;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hub_staff_members" ADD CONSTRAINT "hub_staff_members_feature_grants_chk"
    CHECK ("feature_grants" IS NULL OR "feature_grants" <@ ARRAY['products', 'capture', 'docs', 'review', 'orders_delivery', 'feeds_sentinel']::text[]);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hub_staff_members" ADD CONSTRAINT "hub_staff_members_provisioned_source_chk"
    CHECK ("provisioned_source" IN ('legacy', 'bootstrap', 'ghl_sync', 'superadmin_invite'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hub_staff_members" ADD CONSTRAINT "hub_staff_members_deactivated_reason_chk"
    CHECK ("deactivated_reason" IS NULL OR "deactivated_reason" IN ('ghl_offboarded', 'superadmin_disabled'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hub_staff_members" ADD CONSTRAINT "hub_staff_members_invite_shape_chk"
    CHECK ("provisioned_source" <> 'superadmin_invite' OR (
      "feature_grants" IS NOT NULL AND cardinality("feature_grants") > 0
      AND "invited_by_staff_id" IS NOT NULL
      AND right(lower("email"), 12) = '@ccpatio.com'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint
ALTER TABLE "hub_staff_members" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "hub_staff_members" FROM PUBLIC;--> statement-breakpoint
DO $$ BEGIN
  REVOKE ALL ON TABLE "hub_staff_members" FROM anon, authenticated;
EXCEPTION WHEN undefined_object THEN NULL; END $$;

-- 0095_security_grants_and_staff_otp.sql
-- Phase 1: standalone staff e-mail OTP columns + RLS / grant hardening.
-- ADDITIVE ONLY: ADD COLUMN IF NOT EXISTS / CREATE INDEX IF NOT EXISTS / ENABLE ROW LEVEL SECURITY /
-- REVOKE / ALTER DEFAULT PRIVILEGES. No table or column is dropped, altered in type, or renamed, and
-- no row is touched (the new NOT NULL column has a constant default, a metadata-only change).
--
-- Apply BEFORE the Phase 1 code deploys, in ONE transaction, from the SQL editor:
--   BEGIN;
--   SET LOCAL lock_timeout = '3s';
--   SET LOCAL statement_timeout = '30s';
--   <this file>
--   COMMIT;
-- then `npm run db:drift:live`. Drizzle lists every table column in an INSERT, so code that knows the
-- new columns must not run against a database that lacks them.
--
-- The app connects as the table owner (postgres) through POSTGRES_URL, so RLS with no policies and the
-- revokes below do not affect it; they close the Supabase Data API (anon / authenticated) path.

-- 1. hub_staff_otp_challenges (0086): standalone e-mail OTP. channel stays 'Email' (0086 CHECK).
ALTER TABLE "hub_staff_otp_challenges"
  ADD COLUMN IF NOT EXISTS "code_digest_alg" text DEFAULT 'sha256' NOT NULL;--> statement-breakpoint
ALTER TABLE "hub_staff_otp_challenges"
  ADD COLUMN IF NOT EXISTS "request_ip_hmac" text;--> statement-breakpoint
ALTER TABLE "hub_staff_otp_challenges"
  ADD COLUMN IF NOT EXISTS "delivery_provider" text;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hub_staff_otp_challenges"
    ADD CONSTRAINT "hub_staff_otp_challenges_digest_alg_check"
    CHECK ("code_digest_alg" in ('sha256', 'hkdf-hmac-sha256'));
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
DO $$ BEGIN
  ALTER TABLE "hub_staff_otp_challenges"
    ADD CONSTRAINT "hub_staff_otp_challenges_delivery_provider_check"
    CHECK ("delivery_provider" is null or "delivery_provider" in ('resend', 'ghl'));
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "hub_staff_otp_challenges_ip_idx"
  ON "hub_staff_otp_challenges" USING btree ("request_ip_hmac", "created_at");--> statement-breakpoint

-- 2. RLS + revoke on every 0086, 0093 and 0094 table.
ALTER TABLE "hub_staff_members" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "hub_staff_otp_challenges" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "sentinel_scan_runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "sentinel_issues" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "sentinel_suppressions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "family_comments" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "liz_audit_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "showroom_stock_photos" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "woo_media_attachment_map" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE
  "hub_staff_members",
  "hub_staff_otp_challenges",
  "sentinel_scan_runs",
  "sentinel_issues",
  "sentinel_suppressions",
  "family_comments",
  "liz_audit_events",
  "showroom_stock_photos",
  "woo_media_attachment_map"
FROM PUBLIC;--> statement-breakpoint
DO $$ BEGIN
  REVOKE ALL ON TABLE
    "hub_staff_members",
    "hub_staff_otp_challenges",
    "sentinel_scan_runs",
    "sentinel_issues",
    "sentinel_suppressions",
    "family_comments",
    "liz_audit_events",
    "showroom_stock_photos",
    "woo_media_attachment_map"
  FROM anon, authenticated;
EXCEPTION
  WHEN undefined_object THEN NULL;
END $$;--> statement-breakpoint

-- 3. Tables the owner creates from now on start closed to the Data API roles.
--    PUBLIC is revoked on its own so a missing anon / authenticated role (PGlite, plain Postgres)
--    can never skip it. Only the `postgres` defaults change; `supabase_admin` defaults are not
--    the app's to alter.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM PUBLIC;--> statement-breakpoint
DO $$ BEGIN
  ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
    REVOKE ALL ON TABLES FROM anon, authenticated;
EXCEPTION
  WHEN undefined_object THEN NULL;
END $$;

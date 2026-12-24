-- 0098_delivery_assembly_proofs.sql
-- Phase 5: Sidecar tables for GPS-stripped white-glove delivery / dock proofs and mobile order ops
-- events (QC checklists, status-message send records, attention flags).
-- ADDITIVE ONLY: CREATE TABLE/INDEX IF NOT EXISTS, ENABLE ROW LEVEL SECURITY, REVOKE.
-- `ecommerce_order_mirrors` is NOT modified and remains strictly read-only from `/m`.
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

CREATE TABLE IF NOT EXISTS "delivery_assembly_proofs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "client_capture_uuid" uuid NOT NULL UNIQUE,
  "woo_order_id" text NOT NULL,
  "proof_stage" text NOT NULL CHECK ("proof_stage" IN ('pre_release_qc', 'dock_staged', 'delivered_placed', 'assembly_complete')),
  "storage_bucket" text NOT NULL DEFAULT 'photo-intake' CHECK ("storage_bucket" IN ('photo-intake')),
  "storage_path" text NOT NULL,
  "sha256" text NOT NULL,
  "pixel_width" integer NOT NULL,
  "pixel_height" integer NOT NULL,
  "captured_by_staff_id" uuid REFERENCES "hub_staff_members"("id"),
  "captured_at" timestamptz NOT NULL DEFAULT now()
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "delivery_assembly_proofs_order_idx" ON "delivery_assembly_proofs" ("woo_order_id", "captured_at" DESC);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ecommerce_order_ops_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "client_idempotency_key" uuid NOT NULL UNIQUE,
  "woo_order_id" text NOT NULL,
  "fulfillment_mode" text NOT NULL CHECK ("fulfillment_mode" IN ('SCOTTSDALE_PICKUP', 'SOLANA_BEACH_PICKUP', 'FACTORY_WILL_CALL_PHOENIX', 'FEDEX_LTL', 'FACTORY_DELIVERY_TEAM')),
  "event_type" text NOT NULL CHECK ("event_type" IN ('qc_checklist_completed', 'status_message_sent', 'attention_flagged')),
  "qc_checks" jsonb,
  "ecommerce_stage_at_event" text,
  "ghl_outcome" text,
  "recorded_by_staff_id" uuid REFERENCES "hub_staff_members"("id"),
  "recorded_at" timestamptz NOT NULL DEFAULT now()
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ecommerce_order_ops_events_order_idx" ON "ecommerce_order_ops_events" ("woo_order_id", "recorded_at" DESC);--> statement-breakpoint
ALTER TABLE "delivery_assembly_proofs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "ecommerce_order_ops_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON TABLE "delivery_assembly_proofs" FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON TABLE "ecommerce_order_ops_events" FROM PUBLIC;--> statement-breakpoint
DO $$ BEGIN
  REVOKE ALL ON TABLE "delivery_assembly_proofs" FROM anon, authenticated;
  REVOKE ALL ON TABLE "ecommerce_order_ops_events" FROM anon, authenticated;
EXCEPTION WHEN undefined_object THEN NULL; END $$;

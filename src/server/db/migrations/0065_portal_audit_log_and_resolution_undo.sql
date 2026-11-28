-- Additive: portal black-box audit log + reversible Mia resolutions.
-- Idempotent. Zero drops. Safe for live Supabase.

CREATE TABLE IF NOT EXISTS "portal_audit_log" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "actor_email" text,
  "actor_label" text,
  "action_type" text NOT NULL,
  "entity_type" text,
  "entity_id" text,
  "entity_sku" text,
  "summary" text NOT NULL,
  "before_state" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "after_state" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "undoable" boolean NOT NULL DEFAULT true,
  "reverted_at" timestamptz,
  "reverted_by" text
);

CREATE INDEX IF NOT EXISTS "portal_audit_log_created_at_idx"
  ON "portal_audit_log" ("created_at" DESC);
CREATE INDEX IF NOT EXISTS "portal_audit_log_actor_label_idx"
  ON "portal_audit_log" ("actor_label");
CREATE INDEX IF NOT EXISTS "portal_audit_log_action_type_idx"
  ON "portal_audit_log" ("action_type");
CREATE INDEX IF NOT EXISTS "portal_audit_log_entity_sku_idx"
  ON "portal_audit_log" ("entity_sku");

ALTER TABLE "mia_resolution_items"
  ADD COLUMN IF NOT EXISTS "before_snapshot" jsonb NOT NULL DEFAULT '{}'::jsonb;

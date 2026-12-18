-- 0090_hub_notifications_and_alert_retry.sql
-- PR-02: alert retry bookkeeping on dlq_events + durable hub_notifications table.
-- ADDITIVE ONLY: ADD COLUMN IF NOT EXISTS / CREATE TABLE IF NOT EXISTS / CREATE UNIQUE INDEX IF NOT EXISTS /
-- ENABLE ROW LEVEL SECURITY. No existing object is dropped, altered destructively, or renamed.

ALTER TABLE dlq_events ADD COLUMN IF NOT EXISTS alert_attempts integer NOT NULL DEFAULT 0;--> statement-breakpoint
ALTER TABLE dlq_events ADD COLUMN IF NOT EXISTS alert_last_error text;--> statement-breakpoint
ALTER TABLE dlq_events ADD COLUMN IF NOT EXISTS alert_next_at timestamptz;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS hub_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text NOT NULL,
  source_key text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('info','warn','critical')),
  title text NOT NULL,
  body text,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS hub_notifications_source_key_uidx ON hub_notifications (source_key);--> statement-breakpoint
ALTER TABLE hub_notifications ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
DO $$ BEGIN
  REVOKE ALL ON TABLE hub_notifications FROM anon, authenticated;
EXCEPTION
  WHEN undefined_object THEN NULL;
END $$;

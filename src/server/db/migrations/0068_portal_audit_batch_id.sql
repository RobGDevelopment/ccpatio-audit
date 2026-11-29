-- Strike M1: additive batch_id for 1-click undo of hydrate / Woo harvest runs.
-- Additive only (no destructive DDL). Idempotent.

ALTER TABLE portal_audit_log ADD COLUMN IF NOT EXISTS batch_id uuid;

CREATE INDEX IF NOT EXISTS portal_audit_log_batch_id_idx ON portal_audit_log (batch_id);

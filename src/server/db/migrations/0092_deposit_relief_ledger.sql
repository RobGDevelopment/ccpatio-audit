-- 0092_deposit_relief_ledger.sql
-- PR-04: Durable deposit relief ledger table recording held and posted ASC 606 delivery relief entries.
-- ADDITIVE ONLY: CREATE TABLE IF NOT EXISTS / CREATE INDEX IF NOT EXISTS / ENABLE ROW LEVEL SECURITY / REVOKE.
-- No existing table or column is dropped, altered, or renamed.

CREATE TABLE IF NOT EXISTS "deposit_relief_entries" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "doc_number" text NOT NULL,
  "woo_order_id" text NOT NULL,
  "shipment_id" text NOT NULL,
  "correlation_key" text NOT NULL,
  "txn_date" date NOT NULL,
  "status" text NOT NULL,
  "hold_reason" text,
  "debit_account_id" text,
  "debit_cents" integer DEFAULT 0 NOT NULL,
  "qbo_request_id" text,
  "qbo_journal_entry_id" text,
  "origin_deposit_ref" text,
  "entry_payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "detail" text,
  "posted_at" timestamptz,
  "created_at" timestamptz DEFAULT now() NOT NULL,
  "updated_at" timestamptz DEFAULT now() NOT NULL,
  CONSTRAINT "deposit_relief_entries_status_check" CHECK ("status" in ('held', 'posted', 'idempotent_hit')),
  CONSTRAINT "deposit_relief_entries_hold_reason_check" CHECK ("hold_reason" is null or "hold_reason" in ('pre_go_live', 'deposit_account_unset', 'wrong_relief_account', 'missing_origin_deposit', 'log_mode', 'qbo_lane_not_live')),
  CONSTRAINT "deposit_relief_entries_debit_nonnegative" CHECK ("debit_cents" >= 0)
);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "deposit_relief_entries_doc_number_uidx" ON "deposit_relief_entries" USING btree ("doc_number");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "deposit_relief_entries_woo_order_idx" ON "deposit_relief_entries" USING btree ("woo_order_id", "created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "deposit_relief_entries_status_idx" ON "deposit_relief_entries" USING btree ("status", "created_at");--> statement-breakpoint
ALTER TABLE "deposit_relief_entries" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
DO $$ BEGIN
  REVOKE ALL ON TABLE "deposit_relief_entries" FROM anon, authenticated;
EXCEPTION
  WHEN undefined_object THEN NULL;
END $$;

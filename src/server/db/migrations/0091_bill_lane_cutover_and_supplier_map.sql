-- 0091_bill_lane_cutover_and_supplier_map.sql
-- PR-03: Owner-approved Katana supplier -> QBO vendor/account map + widened park_reason CHECK.
-- ADDITIVE ONLY: CREATE TABLE IF NOT EXISTS / ENABLE ROW LEVEL SECURITY / REVOKE /
-- CHECK widening via DROP CONSTRAINT IF EXISTS + ADD CONSTRAINT. No existing table/column dropped.

CREATE TABLE IF NOT EXISTS "katana_supplier_vendor_map" (
  "katana_supplier_id" text PRIMARY KEY NOT NULL,
  "supplier_name" text NOT NULL,
  "qbo_vendor_id" text NOT NULL,
  "qbo_account_id" text NOT NULL,
  "approved_by" text NOT NULL,
  "approved_at" timestamptz NOT NULL DEFAULT now()
);--> statement-breakpoint
ALTER TABLE "katana_supplier_vendor_map" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
DO $$ BEGIN
  REVOKE ALL ON TABLE "katana_supplier_vendor_map" FROM anon, authenticated;
EXCEPTION
  WHEN undefined_object THEN NULL;
END $$;--> statement-breakpoint
ALTER TABLE "katana_po_bills" DROP CONSTRAINT IF EXISTS "katana_po_bills_park_reason_check";--> statement-breakpoint
ALTER TABLE "katana_po_bills" ADD CONSTRAINT "katana_po_bills_park_reason_check" CHECK ("katana_po_bills"."park_reason" is null or "katana_po_bills"."park_reason" in ('config_missing', 'vendor_qbo_id_missing', 'vendor_qbo_id_invalid', 'vendor_qbo_id_ambiguous', 'vendor_qbo_id_not_found', 'vendor_inactive', 'vendor_currency_mismatch', 'supplier_missing', 'supplier_not_found', 'currency_unsupported', 'qbo_rejected', 'qbo_bill_mismatch', 'price_drift', 'negative_receipt', 'po_frozen', 'pre_cutover', 'purchase_collision', 'supplier_unmapped', 'lane_log_mode'));

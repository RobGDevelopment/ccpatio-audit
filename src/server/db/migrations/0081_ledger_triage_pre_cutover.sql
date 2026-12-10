-- 0081_ledger_triage_pre_cutover.sql
-- Phase 0 ringfence (mto-cutover-ringfence-and-clover-audit). ADDITIVE ONLY.
-- Expands ledger_triage.reason CHECK to include `pre_cutover` for QBO_LEDGER_CUTOVER_AT
-- historical quarantine. No table drops, no column drops, no drizzle-kit push.
-- Outside the drizzle journal (hand-apply to each database, same as 0076/0078/0079/0080).

ALTER TABLE "ledger_triage" DROP CONSTRAINT IF EXISTS "ledger_triage_reason_check";

ALTER TABLE "ledger_triage"
  ADD CONSTRAINT "ledger_triage_reason_check"
  CHECK ("ledger_triage"."reason" in ('quote_ref_invalid', 'quote_not_approved', 'invalid_amount', 'unsupported_currency', 'customer_email_missing', 'customer_unresolved', 'accounts_unconfigured', 'qbo_rejected', 'pre_cutover'));

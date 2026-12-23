# Runbook — clear the 65 open DLQ rows (Phase 1)

> **Who runs it:** an operator (Rob, with the accountant for bucket 3), after hours or in a quiet
> window. **No code does this.** There is no redrive UI and no `/api/admin/redrive` (forbidden by
> `CLAUDE.md` §4); every replay below is an existing, narrow, audited path.
>
> **Baseline (verified 2026-12-23, read-only):** 65 open `dlq_events` rows. 63 are
> `vendor_qbo_id_missing` across **9** Katana supplier keys; `katana_supplier_vendor_map` has
> **0** rows. The rest are `RESEND_API_KEY` alert rows and the `WOO-30959` refund row.
>
> **Hard rules for every bucket**
> - Never delete a `dlq_events` row, a paid order, or a ledger row. Rows only move `open → resolved`.
> - A ledger failure is retried, not rolled back. Never "fix" QBO by voiding a posted document.
> - Katana is one live tenant with no sandbox: one canary first, then the rest, never in bulk.
> - Print no secrets. Customer emails and names stay out of any shared notes.

---

## Bucket 1 — 63 rows: 9 Katana suppliers with no QBO vendor (`vendor_qbo_id_missing`)

**Cause.** A Katana PO was received, the PO-bill saga looked up the supplier in the
owner-approved `katana_supplier_vendor_map` (migration `0091`), found nothing and parked the bill
(`katana_po_bills.park_reason = 'vendor_qbo_id_missing'` / `supplier_unmapped`), failing closed.

1. **List the gaps (read-only, no HTTP):**
   `npm run ops:po-bills -- list --vendor-gaps --json`
   You should see **9** distinct `katana_supplier_id` keys covering the 63 parked bills. Stop if
   the count differs, and re-baseline first.
2. **Match each supplier to a QBO vendor** in the QuickBooks UI (read-only). For each of the 9,
   write down: `katana_supplier_id`, `supplier_name`, `qbo_vendor_id`, `qbo_account_id`
   (expense / inventory-asset account the bill posts to). If a supplier has no QBO vendor, the
   accountant creates it in QBO first; do not let the saga create vendors.
3. **Approve the mapping** by inserting **one** row into `katana_supplier_vendor_map` for the
   canary supplier (pick the one with the fewest parked bills), with `approved_by` = your email.
   This is the only DML in the bucket; it is additive.
4. **Canary replay (one bill):**
   `npm run ops:po-bills -- retry --po <canary katanaPoId> --operator <email>` (dry run: prints
   what it would send), then the same with `--execute`. This sends one
   `KATANA_PO_BILL_REDRIVE_EVENT`; the saga does the work inside Inngest under the Katana and QBO
   locks.
5. **Verify the canary** in QBO: one Bill, the right vendor, `DocNumber` matching
   `formatPoBillDocNumber`, amount equal to the PO receipt. Then `ops:po-bills -- status --id <id>`
   shows `posted`, and the matching `dlq_events` row resolves.
6. **Roll out:** insert the remaining 8 mappings, then replay **per supplier**
   (`retry --reason vendor_qbo_id_missing --limit 10 --execute`, repeated), checking each batch.
   Never pass `--approve-price-drift` without the accountant.
7. **Done when** `list --vendor-gaps` is empty and the 63 rows are `resolved`.

## Bucket 2 — Resend alert rows (`RESEND_API_KEY_NOT_CONFIGURED`)

**Cause.** `RESEND_API_KEY` is unset in Vercel Production, so the Oh-Crap e-mail leg of the DLQ
handler (`src/inngest/dlq.ts`) could not send. The underlying failures were alerted in-app; only
the e-mail is missing.

1. Set `RESEND_API_KEY` in Vercel Production **after hours** (new value only, never printed).
   Confirm the sending domain is verified in Resend. (Phase 1's standalone staff OTP also uses it.)
2. **Older than 48 h → suppress.** An alert e-mail that old is noise: resolve those rows without
   re-sending (`status = 'resolved'`, `alert_sent` left `false`). Record the count in the ops log.
3. **Under 48 h → let the existing alert retry run.** The DLQ handler re-tries the e-mail on its
   own schedule (`alert_next_at`); once the key is set, internal recipients get one e-mail per
   row. Do not trigger extra sends.
4. **Done when** no open row has `alert_last_error` mentioning Resend.

## Bucket 3 — `WOO-30959` ($27.28, real Stripe payment, fully refunded)

**This is NOT a zero-tender test order.** It is a real $27.28 Stripe payment (transaction ID on the
order, `date_paid` 2026-12-10) that was fully refunded. The open row says
`full_refund: production NOT_STARTED, auto-cancelled … QBO deposit reversal pending`.

1. **Confirm in QBO (read-only, with the accountant):** find the customer deposit / Sales Receipt
   for `WOO-30959` and check that a matching reversal exists (Refund Receipt or the reversing
   deposit entry) for **$27.28** on the Stripe clearing account, dated on or after the refund.
2. **If the reversal is there:** resolve the DLQ row and note
   `refunded_order_WOO_30959_qbo_reversal_confirmed` plus the QBO document number in the ops log.
   (`dlq_events` has no `resolved_reason` column today; the note lives in the ops log, not a new
   column.)
3. **If the reversal is missing:** the accountant posts the Refund Receipt in QBO by hand against
   the original deposit. Do not replay the Woo order and do not re-run the Clover / QBO saga for
   it (`src/inngest/woo-order.ts` and the ledger are out of scope). Then do step 2.
4. **Never** delete the order, the deposit, or the row, and never dismiss it as a test order.

---

## Close-out

- Re-count: `select status, count(*) from dlq_events group by 1;` → **0 open**.
- Write the date, operator, per-bucket counts and the WOO-30959 QBO document number in the ops log.
- If new rows appeared during the run, they are new incidents: triage them, do not fold them in.

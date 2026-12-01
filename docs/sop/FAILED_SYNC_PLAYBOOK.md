# Failed Sync Playbook

**Audience:** Hub / GHL operators  
**Phase:** `order-ledger-pipeline-visibility`  
**Surfaces:** Live Orders status strip · Sync & Health (`SystemHealthDrawer`) · Executive DLQ lamp  
**Rule:** Ledger failures **retry**. Paid Woo orders are **never deleted**. There is **no** `/api/admin/redrive`.

---

## 1. Read the status strip first

On **Live Orders** (and Order Desk when a paid Woo mirror exists), the **Order · Ledger pipeline** strip shows four lanes in plain English:

| Lane | What “good” looks like | Stuck states you will see |
| --- | --- | --- |
| **WooCommerce** | Paid order mirrored | Held in quarantine / post-payment edit |
| **Hub ledger** | Completed | Queued, in progress, **Failed — requires manual intervention** (`SAGA_FAILED_REQUIRES_MANUAL_INTERVENTION`), quarantined |
| **Katana** | SO / MO ids present | Waiting for sales order |
| **QuickBooks Online** | Ledger leg complete (CC Patio Scottsdale LLC) | **Staged for QBO** (`ledger_staged_for_qbo`), dry-run / log only, blocked until saga fixed |

Also note the badge:

- **Retry → live QBO** when `canPostToQbo` is true (WOO + QBO ledger modes both `live`)
- **Retry → dry-run / log** otherwise — a retry will **not** post live to QuickBooks

GHL e-com sync (`GHL_ECOM_SYNC_MODE`) is separate from `WOO_LEDGER_MODE` / Path A.

---

## 2. Held Woo order (quarantine)

1. Open **Sync & Health** → System Health drawer → **1-Click Held Order Replay**.
2. Use **Open in Live Orders** to confirm finishes / customer context.
3. Fix the SKU or finish typo in Catalog / dictionary.
4. Click **Re-Verify SKU & Replay Order**.
5. Complete the **Phase B pre-flight** modal:
   - Affected count + sample order id
   - Idempotency note (retries do not create duplicates)
   - Rollback note (ledger failures retry; paid orders are never deleted)
   - **Dry-run vs live QBO** line (`canPostToQbo`)
6. Confirm. Hub replays through the existing quarantine → idempotent Inngest path.

---

## 3. Open DLQ row (`dlq_events`)

1. Same drawer → **DLQ Audit (acknowledge / retry)**.
2. If a Woo order id is present, open **Order context** (Live Orders deep link).
3. Choose:
   - **Acknowledge** — mark resolved (stale test noise / already fixed manually)
   - **Retry (pre-flight)** — re-queue the original Inngest event after confirming dry-run vs live QBO
4. Do **not** look for an admin redrive API. It is intentionally forbidden.

---

## 4. Saga failed — manual intervention

When Hub shows **Failed — requires manual intervention**:

1. Capture the strip’s last-error text (plain English in UI; raw dumps stay in server logs).
2. Fix the root cause (mapping, QBO connectivity, Katana payload).
3. Retry via quarantine replay or DLQ retry as appropriate.
4. Never delete the paid Woo order to “clear” the failure.

---

## 5. Mode & money reminders

- Integer-cent amounts only; Deferred Revenue / QBO entity remains **CC Patio Scottsdale LLC**.
- Do not flip `DOWNSTREAM_MUTATIONS`, `WOO_LEDGER_MODE`, `QBO_LEDGER_MODE`, or `CLOVER_LEDGER_MODE` from the UI.
- Solana Beach pickup stays on separate books (Arizona QBO skipped).

---

## Related

- `docs/sop/ENV_AND_PREFLIGHT.md`
- `docs/sop/GHL_ECOM_LIVE_ORDERS_SOP.md`
- `docs/sop/TEST_ORDER_PLAYBOOK.md`

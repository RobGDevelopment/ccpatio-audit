# Test Order Playbook

**Audience:** Hub admins cutting over or validating Path B  
**Phase:** `order-ledger-pipeline-visibility`  
**Goal:** Prove Woo → Hub → Katana → QBO visibility without risking live catalog or accidental live ledger posts.

---

## Before you place a test order

1. Read the **environment badge** on any embed view (`docs/sop/ENV_AND_PREFLIGHT.md`).
2. Confirm:
   - Woo host is the intended **Staging** or **Production** target
   - `DOWNSTREAM_MUTATIONS` matches intent
   - `WOO_LEDGER_MODE` / `QBO_LEDGER_MODE` — leave **`log`** unless this is an authorized live cutover
3. Remember: UI never flips those modes. `canPostToQbo` is true only when **both** WOO and QBO lanes are `live`.

---

## Place the order

1. Check out a small cart on the intended Woo store (prefer Staging).
2. Pay with a reversible test method when available.
3. Wait for webhook ingress (`order.created` / `order.updated` paid path).

---

## Verify in Hub

1. Open **Live Orders** (`/embed/orders`) — search by Woo # or contact.
2. Confirm the **Order · Ledger pipeline** strip:
   - Woo: paid / mirrored (not quarantine)
   - Hub: in progress → completed (or `ledger_staged_for_qbo` when QBO is log)
   - Katana: SO / MO appear when downstream is allowed
   - QBO: dry-run / staged vs live per `canPostToQbo`
3. Open the cockpit: fulfillment mode, MO progress, line finishes.
4. Optional: from Order Desk on the same contact/opportunity, confirm the compact strip + Live Orders link.

---

## If something fails

| Symptom | Action |
| --- | --- |
| Held / quarantine | Fix SKU → Sync & Health replay + pre-flight (`FAILED_SYNC_PLAYBOOK.md`) |
| DLQ open row | Acknowledge or Retry with pre-flight; link to order when present |
| Saga failed | Manual intervention — retry ledger leg; **never delete** the paid order |
| Strip says dry-run | Expected when modes are `log` — do not flip modes casually |

---

## After the test

1. Acknowledge any intentional DLQ / quarantine noise from the test.
2. Leave ledger modes as found unless roadmap cutover criteria are met.
3. Do not run `drizzle-kit push` or build `/api/admin/redrive`.

---

## Related

- `docs/sop/FAILED_SYNC_PLAYBOOK.md`
- `docs/sop/GHL_ECOM_LIVE_ORDERS_SOP.md`
- `docs/sop/ENV_AND_PREFLIGHT.md`

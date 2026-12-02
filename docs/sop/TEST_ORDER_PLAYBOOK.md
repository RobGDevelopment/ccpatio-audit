# Test Order Playbook

**Audience:** Hub admins cutting over or validating Path B  
**Phase:** `launch-test-readiness-and-test-order-guardrails` (extends `hub-no-code-connection-and-test-order-check`)  
**Goal:** Prove Woo → Hub → Katana → QBO visibility without risking live catalog or accidental live ledger posts. Make real cart smoke orders unmistakable so operators can void/refund across Woo · Katana · QBO.

---

## No-code Hub checks (preferred first)

From **Sync & Health → WooCommerce Sync**:

1. **Pre-flight launch readiness** — read-only summary on the Connection card: store URL, webhook config, QBO/Katana sync lamps, and `DOWNSTREAM_MUTATIONS` / `*_LEDGER_MODE` badges (**never mutated** by the UI).
2. **Run Connection Check** — read-only Woo target URL, REST auth, `/api/webhooks/woocommerce` reachability, `FIN-BRV-ARM-SOF-72X34` floors (`$2,880` / `$3,875`), and current ledger mode badges (never mutated).
3. **Run Test Order Check** — tagged `TEST-SMOKE-…` dry-run that parses a synthetic unpaid payload, resolves SKU/finishes against Hub, and writes `portal_audit_log` before/after. Does **not** create a live Woo order or QBO post.
4. **Run Simulated Paid Pipeline Proof** — builds a paid `TEST-SMOKE-…` / `DO NOT BUILD` payload (canary `FIN-*` + shipping line), POSTs through the real Hub webhook HMAC path, and shows a single-screen proof for `incoming_webhooks` → `saga_runs` → mirrors / Katana · QBO · GHL with fail-closed mode badges. Still never flips modes. Prefer this after the unpaid dry-run and **before** a real cart smoke.

Only CC Patio internal operators (Alejandra, Paula, Mia, Kian, Rob / SuperAdmin) may run these. Partner sessions receive a clear Forbidden error.

**Manual purge:** Deleting a Hub row does **not** delete QBO or Katana entries. If any lane was `live` during a simulated or cart test, void/refund in Woo · Katana · QBO using the proof panel IDs and the `TEST-SMOKE` / `DO NOT BUILD` label.

---

## Before you place a real cart test order

1. Read the **environment badge** on any embed view (`docs/sop/ENV_AND_PREFLIGHT.md`).
2. Confirm:
   - Woo host is the intended **Staging** or **Production** target
   - `DOWNSTREAM_MUTATIONS` matches intent
   - `WOO_LEDGER_MODE` / `QBO_LEDGER_MODE` — leave **`log`** unless this is an authorized live cutover
3. Remember: UI never flips those modes. `canPostToQbo` is true only when **both** WOO and QBO lanes are `live`.

---

## Place the order

1. Check out a small cart on the intended Woo store (prefer Staging).
2. Put an explicit marker in the customer note / order note / company field, e.g. `TEST-SMOKE-…` or `TEST ORDER - DO NOT BUILD` (or plain `DO NOT BUILD`).
3. Pay with a reversible test method when available.
4. Wait for webhook ingress (`order.created` / `order.updated` paid path). HMAC + SKU/floor resolution still run — markers never skip validation.

Hub writes a single idempotent `portal_audit_log` row (`woo_test_order_detected`) per Woo order id so rapid `order.created` / `order.updated` / retries do not flood the Activity Log.

---

## Verify in Hub

1. Open **Live Orders** (`/embed/orders`) — search by Woo # or contact.
2. Confirm the **TEST ORDER — DO NOT BUILD** badge on the list row and the **Order · Ledger pipeline** strip.
3. Confirm the **Order · Ledger pipeline** strip lanes:
   - Woo: paid / mirrored (not quarantine)
   - Hub: in progress → completed (or `ledger_staged_for_qbo` when QBO is log)
   - Katana: SO / MO appear when downstream is allowed
   - QBO: dry-run / staged vs live per `canPostToQbo`
4. Open the cockpit: fulfillment mode, MO progress, line finishes.
5. Optional: from Order Desk on the same contact/opportunity, confirm the compact strip + Live Orders link.
6. Void / refund the test order across WooCommerce, Katana, and QBO — do not manufacture.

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

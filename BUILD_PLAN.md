# BUILD PLAN — order-desk-price-floor-and-katana-3gate

| Field | Value |
| --- | --- |
| Phase ID | `order-desk-price-floor-and-katana-3gate` |
| Status | **CERTIFIED** |
| Binding truth | `FINAL_INTEGRATION_ROADMAP.md` (supreme); `docs/COMMERCIAL_DOCUMENT_LANE.md` §2.5 for deposit vs MO |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Prior phases | `addon-exclusive-fee-lines-penny-ops` CERTIFIED · `backoffice-yoy-proforma-hud` CERTIFIED (preserve `/backoffice` QBO read-only + `rjg.cal@gmail.com` AAL2) · `woo-size-variation-grouping-and-parent-sync` CERTIFIED (Phase O) · `hub-simulated-woo-order-proof-harness` CERTIFIED (Phase P) · `shipping-plugin-will-call-and-hub-assurance` CERTIFIED (Phase Q) |
| Current phase.lock | `order-desk-price-floor-and-katana-3gate` — explicit `allowed_files` only |
| Target test | `npx vitest run tests/order-desk-price-floor.test.ts tests/katana-production-release-gates.test.ts tests/ghl-factory-order.test.ts` |
| Expected blast radius | 24 |

---

## Intent

1. **Order Desk price floor** — On `freezeQuote` / send, catalog lines (`configured` / `stock_hold`) cannot go below Hub catalog MSRP (and Make-furniture absolute floor) unless an explicit `Ops_Manager` / `SuperAdmin` override with reason is attached.
2. **3-gate Katana MO release** — `deposit_paid` may leave `order_intake` queued for prep; Approve & Push / `runApprovedFactoryOrder` fails closed unless (1) factory order complete, (2) final payment **or** holdback approval, (3) delivery scheduled. Never create Katana MOs on deposit alone.
3. **Read-only SKU census** — Count gaps for `katana_variant_id`, logistics profiles, Woo / QBO / Clover IDs across quoteable products (no writes).

---

## Guardrails

- No `drizzle-kit push` / no destructive migrations
- No silent flips of `DOWNSTREAM_MUTATIONS` / `ORDER_PIPELINE_MODE` / `*_LEDGER_MODE` / `GHL_FACTORY_ORDERS` / GHL e-com sync
- `/backoffice` remains QBO read-only and locked to `rjg.cal@gmail.com` + AAL2
- Gate evidence lives in `order_intake.raw_payload._hub.productionRelease` (no new columns this phase)

---

## Allowed files

See `.cursor/phase.lock` `allowed_files`.

---

## Verification gate

1. `npx tsc --noEmit`
2. Target Vitest suites (above) exit 0 (`send-quote.test.ts` remains in Vitest global exclude)
3. `npm run qa:lifecycle` exit 0
4. `npx dotenv -e .env.local -- tsx scripts/ops/sku-alignment-census.ts` prints counts (read-only)

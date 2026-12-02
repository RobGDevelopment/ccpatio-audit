# BUILD PLAN — launch-test-readiness-and-test-order-guardrails

| Field | Value |
| --- | --- |
| Phase ID | `launch-test-readiness-and-test-order-guardrails` |
| Status | **CERTIFIED** — test-order markers · idempotent audit · Sync & Health pre-flight readiness · `qa:lifecycle` exit 0 · QCA `CERTIFIED` |
| Binding truth | `docs/CAD_3D_BOM_BUILD_PLAN.md` invariants + add-on isolation; `FINAL_INTEGRATION_ROADMAP.md` (supreme); `docs/MDM_MASTER_BLUEPRINT.md` where the roadmap is silent |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Current phase.lock | `launch-test-readiness-and-test-order-guardrails` — explicit `allowed_files` only; `base_ref` = `HEAD` |
| Target test | `npx vitest run tests/launch-test-readiness-and-test-order-guardrails.test.ts` |
| Expected blast radius | 18 |

---

## Intent

1. **Test-order marker recognition & audit visibility** — Detect `TEST-SMOKE-…` / `TEST ORDER - DO NOT BUILD` / `DO NOT BUILD` in Woo ingress (notes, customer, meta) without skipping HMAC or SKU/floor resolution; write a clear `portal_audit_log` entry and surface a **TEST ORDER — DO NOT BUILD** badge on Live Orders / ledger strip.
2. **Idempotent retry safety** — Rapid `order.created` / `order.updated` / redeliveries must not duplicate side-effect audit rows or corrupt `portal_audit_log` (one audit row per Woo order id).
3. **Pre-flight launch readiness readout** — Sync & Health Connection card shows store URL, webhook config, QBO/Katana sync, and ledger/mutation mode badges **without mutating any flags**.
4. **Certify** — Vitest + Playwright + `tsc` + `qa:schema-drift` + `qa:lifecycle` + QCA `CERTIFIED`. No schema / ledger / mode-flag flips. CAD add-on isolation + FIN-BRV floors preserved.

---

## Architecture notes

| Piece | Role |
| --- | --- |
| `test-order-markers.ts` | Pure detection + idempotent `woo_test_order_detected` audit helper |
| Woo webhook route | Detect after HMAC/parse; still resolve SKUs; attach `_ccpatio_test_order`; audit once |
| `hub-connection-test-order-check.ts` | `buildLaunchPreflightReadiness` + QBO/Katana lamps on connection check |
| `OrderLedgerStatusStrip` / Live Orders | Operator badge for void/refund across Woo · Katana · QBO |
| Sync & Health card | Always-visible pre-flight readiness panel (`hub-preflight-*` testids) |

### Guardrails

- No `drizzle-kit push` / no destructive migrations
- No silent flips of `DOWNSTREAM_MUTATIONS` / `WOO_LEDGER_MODE` / `QBO_LEDGER_MODE` / `CLOVER_LEDGER_MODE` / GHL e-com sync
- Hub SSOT floors (`FIN-BRV-ARM-SOF-72X34` @ `$2,880` / `$3,875`) unchanged
- CAD/3D/BOM remains a toggleable add-on (nullable core FKs)

---

## Allowed files

- `.cursor/phase.lock`
- `BUILD_PLAN.md`
- `PROJECT_STATE.md`
- `docs/cad_3d_bom_build_plan.md`
- `docs/sop/TEST_ORDER_PLAYBOOK.md`
- `docs/sop/OPS_WORKSPACE_VIEWS.md`
- `src/server/woocommerce/test-order-markers.ts`
- `src/server/ecommerce/portal-audit-log.ts`
- `src/server/ecommerce/hub-connection-test-order-check.ts`
- `src/app/api/webhooks/woocommerce/route.ts`
- `src/app/embed/admin/master-catalog/actions.ts`
- `src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx`
- `src/app/embed/orders/OrderLedgerStatusStrip.tsx`
- `src/app/embed/orders/LiveOrdersPortal.tsx`
- `tests/launch-test-readiness-and-test-order-guardrails.test.ts`
- `tests/e2e/launch-test-readiness-and-test-order-guardrails.spec.ts`
- `tests/woo-webhook-route.test.ts`
- `tests/hub-no-code-connection-and-test-order-check.test.ts`

---

## Verification gate

1. `npx tsc --noEmit`
2. `npm run qa:schema-drift`
3. `npm run qa:lifecycle` (exit 0)
4. `node .cursor/skills/qca/scripts/qca.mjs` → `CERTIFIED`

# BUILD PLAN — hub-no-code-connection-and-test-order-check

| Field | Value |
| --- | --- |
| Phase ID | `hub-no-code-connection-and-test-order-check` |
| Status | **CERTIFIED** — connection/SSOT check + tagged TEST-SMOKE dry-run · `qa:lifecycle` exit 0 · QCA `CERTIFIED` |
| Binding truth | `docs/CAD_3D_BOM_BUILD_PLAN.md` invariants + add-on isolation; `FINAL_INTEGRATION_ROADMAP.md` (supreme); `docs/MDM_MASTER_BLUEPRINT.md` where the roadmap is silent |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Current phase.lock | `hub-no-code-connection-and-test-order-check` — explicit `allowed_files` only; `base_ref` = `HEAD` |
| Target test | `npx vitest run tests/hub-no-code-connection-and-test-order-check.test.ts` |
| Expected blast radius | 12 |

---

## Intent

1. **Admin / operator-gated connection check (read-only)** — From Sync & Health, authorized operators can run a check that reports Woo target URL (e.g. `ccpatiodev2.primeview.com` vs `ccpatio.com`), REST auth status, `/api/webhooks/woocommerce` reachability, Hub SSOT floors for `FIN-BRV-ARM-SOF-72X34` (`$2,880` steel / `$3,875` aluminum), and current `DOWNSTREAM_MUTATIONS` / `*_LEDGER_MODE` **without mutating them**.
2. **No-code tagged test order check** — UI card with target URL + ledger mode badge triggers a `TEST-SMOKE-...` dry-run that validates SKU lookup, finish/spec resolution, pricing floors, and webhook payload parse. Never posts unpaid fake orders to live QBO / customer queues. Records `before`/`after` in `portal_audit_log`.
3. **Certify** — Vitest + Playwright + `tsc` + `qa:schema-drift` + `qa:lifecycle` + QCA `CERTIFIED`. No schema / ledger / mode-flag flips. CAD add-on isolation preserved.

---

## Allowed files

- `.cursor/phase.lock`
- `BUILD_PLAN.md`
- `PROJECT_STATE.md`
- `docs/sop/OPS_WORKSPACE_VIEWS.md`
- `docs/sop/TEST_ORDER_PLAYBOOK.md`
- `src/server/ecommerce/hub-connection-test-order-check.ts`
- `src/server/ecommerce/portal-audit-log.ts`
- `src/app/embed/admin/master-catalog/actions.ts`
- `src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx`
- `src/app/embed/admin/master-catalog/ecommerce/OrdersFulfillmentWorkspace.tsx`
- `tests/hub-no-code-connection-and-test-order-check.test.ts`
- `tests/e2e/hub-no-code-connection-and-test-order-check.spec.ts`

---

## Data Protection Charter (mandatory)

1. **No `drizzle-kit push`** and no destructive migrations.
2. **No silent flips** of `DOWNSTREAM_MUTATIONS`, `WOO_LEDGER_MODE`, `QBO_LEDGER_MODE`, `CLOVER_LEDGER_MODE`, or GHL e-com sync mode.
3. **Preserve Hub SSOT** pricing floors (e.g. `FIN-BRV-ARM-SOF-72X34` at `$2,880` steel / `$3,875` aluminum) and certified portal capabilities (Phase 1 filter/toggle, Hub vs Woo modal, SKU remint + aliases, SketchUp intake dual approval, N/A selectors, SH/BH build specs, Alejandra & Paula allowlist, `portal_audit_log` undo, schema-drift gates, Phase A/B three-hash lineage + stale-BOM, portal nav hierarchy).
4. **CAD/3D/BOM add-on isolation** — links from core catalog / listings / add-ons to CAD lineage remain nullable; core Woo/Clover/QBO/GHL/Katana order flows stay safe when the add-on is disabled.
5. **Zero accidental live financial pollution** — tagged `TEST-SMOKE` checks are dry-run only (parse + Hub resolve + audit); never create live unpaid Woo orders or QBO posts.

---

## Certification gate

1. Phase `target_test` exit 0
2. `npx tsc --noEmit`
3. `npm run qa:schema-drift`
4. `npm run qa:lifecycle` exit 0
5. `node .cursor/skills/qca/scripts/qca.mjs` → JSON `verdict: CERTIFIED`

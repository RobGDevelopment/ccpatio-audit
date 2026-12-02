# BUILD PLAN — hub-simulated-woo-order-proof-harness

| Field | Value |
| --- | --- |
| Phase ID | `hub-simulated-woo-order-proof-harness` |
| Status | **CERTIFIED** — Phase P one-click simulated Woo order + pipeline proof view |
| Binding truth | `docs/cad_3d_bom_build_plan.md` invariants + add-on isolation; `FINAL_INTEGRATION_ROADMAP.md` (supreme); `docs/MDM_MASTER_BLUEPRINT.md` where the roadmap is silent |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Prior phase | `woo-size-variation-grouping-and-parent-sync` — **CERTIFIED** (do not rebuild) |
| Current phase.lock | `hub-simulated-woo-order-proof-harness` — explicit `allowed_files` only; `base_ref` = `HEAD` |
| Target test | `npx vitest run tests/hub-simulated-woo-order-proof-harness.test.ts` |
| Expected blast radius | 14 |

---

## Intent

1. **One-click simulated paid Woo order** — Build a realistic paid WooCommerce payload (`FIN-*` SKU + shipping line + `TEST-SMOKE-…` / `DO NOT BUILD` markers) and run it through the Hub's real `/api/webhooks/woocommerce` HMAC → ingress → enqueue path. Never silently flip fail-closed modes.
2. **Single-screen pipeline proof** — Sync & Health card shows step confirmation for ingress, `incoming_webhooks`, `saga_runs`, `ecommerce_order_mirrors`, and Katana / QBO / GHL status plus IDs/notes for manual controller cleanup when a live-mode test was run.
3. **Operator clarity** — Surface `ORDER_PIPELINE_MODE`, `WOO_LEDGER_MODE`, `QBO_LEDGER_MODE`, `GHL_ECOM_SYNC_MODE` (and related badges). Copy states that deleting a Hub row does **not** delete QBO or Katana entries.

---

## Guardrails

- No `drizzle-kit push` / no destructive migrations / zero schema changes
- No silent flips of `DOWNSTREAM_MUTATIONS` / `WOO_LEDGER_MODE` / `QBO_LEDGER_MODE` / `CLOVER_LEDGER_MODE` / GHL e-com sync
- Hub SSOT floors (`FIN-BRV-ARM-SOF-72X34` @ `$2,880` / `$3,875`) unchanged
- CAD/3D/BOM remains a toggleable add-on (nullable core FKs)
- Phase O surfaces stay certified
- Paid Hub ledger rows are never auto-deleted; live-mode test orders must be explicitly labeled and purged in QBO and Katana by operators

---

## Allowed files

See `.cursor/phase.lock` `allowed_files`.

---

## Verification gate

1. `npx tsc --noEmit`
2. `npm run qa:schema-drift`
3. `npm run qa:lifecycle` (exit 0)
4. `node .cursor/skills/qca/scripts/qca.mjs` → `CERTIFIED`

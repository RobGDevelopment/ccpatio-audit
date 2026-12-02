# BUILD PLAN — ssot-sku-name-remint-and-addon-visibility

| Field | Value |
| --- | --- |
| Phase ID | `ssot-sku-name-remint-and-addon-visibility` |
| Status | **CERTIFIED** — Phase M name-driven SKU remint + add-on Active/multi-select + weather-cover suppress + staging/cutover SOP; `qa:lifecycle` exit 0 · QCA `CERTIFIED` |
| Binding truth | `docs/cad_3d_bom_build_plan.md` invariants + add-on isolation; `FINAL_INTEGRATION_ROADMAP.md` (supreme); `docs/MDM_MASTER_BLUEPRINT.md` where the roadmap is silent |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Prior phase | `photo-picker-hub-woo-diff-and-sync-status` — **CERTIFIED** (do not rebuild) |
| Current phase.lock | `ssot-sku-name-remint-and-addon-visibility` — explicit `allowed_files` only; `base_ref` = `HEAD` |
| Target test | `npx vitest run tests/ssot-sku-name-remint-and-addon-visibility.test.ts` |
| Expected blast radius | 20 |

---

## Intent

1. **Name-driven SKU remint** — When operators rename finishes or FIN products, preview the auto-generated matching SKU and offer one-click **Update SKU to Match Name** (confirm modal). Remint writes `sku_aliases` + `previous_skus`, undoable `portal_audit_log`, and marks `sync_to_woo` dirty. Certified roster finishes (`DKT-EDORA` / Entzo, etc.) keep immutable identity.
2. **Add-on multi-select + Active toggles** — One Hub assign control (checkbox multi-select); per-add-on Active/storefront visibility; Weather-Proof Covers (`ADD-PRO-COV`) deactivated and excluded from Woo payloads (Quick-Dry already hard-retired).
3. **Ops phases** — Hub data cleanup → staging E2E on `ccpatiodev2.primeview.com` → production cutover checklist (NMI, not Stripe; $395 = FedEx emergency only).

---

## Guardrails

- No `drizzle-kit push` / no destructive migrations / zero schema changes
- No silent flips of `DOWNSTREAM_MUTATIONS` / `WOO_LEDGER_MODE` / `QBO_LEDGER_MODE` / `CLOVER_LEDGER_MODE` / GHL e-com sync
- Hub SSOT floors (`FIN-BRV-ARM-SOF-72X34` @ `$2,880` / `$3,875`) unchanged
- CAD/3D/BOM remains a toggleable add-on (nullable core FKs)
- Phase L photo picker / Hub vs Woo / green-red sync stays certified

---

## Allowed files

See `.cursor/phase.lock` `allowed_files`.

---

## Verification gate

1. `npx tsc --noEmit`
2. `npm run qa:schema-drift`
3. `npm run qa:lifecycle` (exit 0)
4. `node .cursor/skills/qca/scripts/qca.mjs` → `CERTIFIED`

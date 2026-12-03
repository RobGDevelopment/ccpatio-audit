# BUILD PLAN — woo-hub-full-field-matrix

| Field | Value |
| --- | --- |
| Phase ID | `woo-hub-full-field-matrix` |
| Status | **CERTIFIED** — full Woo↔Hub field inventory + Hub vs Woo text/catalog surface |
| Binding truth | `FINAL_INTEGRATION_ROADMAP.md` (supreme); `docs/MDM_MASTER_BLUEPRINT.md` where the roadmap is silent |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Prior phases | `ccpatio-launchpad-rbac` CERTIFIED · `woo-hub-parity-audit-hardening` CERTIFIED — do not rebuild |
| Current phase.lock | `woo-hub-full-field-matrix` — explicit `allowed_files` only; `base_ref` = `HEAD` |
| Target test | `npx vitest run tests/woo-hub-full-field-matrix.test.ts tests/catalog-row-woo-diff-and-addon-editor.test.ts tests/woo-hub-parity-hardening.test.ts` |
| Expected blast radius | 6 |

---

## Intent

1. **Inventory** every WooCommerce product/variation/meta field the Hub reads, writes, or syncs vs Hub tables/columns — deliver `tmp/woo-hub-full-field-matrix.md`.
2. **Surface missing text/catalog fields** in Hub vs Woo (`subheader_text`, `sale_price`, `product_video_url`, `dimensions_summary`, ACF meta summary) with **Use Woo** fill-empty backfill when Hub is empty.
3. **Keep Hub SSOT** on price (`aluminum_msrp`) and identity (`sku`); categories/stock/ACF summary remain informational where no Hub write is valid.
4. **No schema drops / no ledger / mode flips.**

---

## Guardrails

- No `drizzle-kit push` / no destructive migrations
- No silent flips of `DOWNSTREAM_MUTATIONS` / `WOO_LEDGER_MODE` / `QBO_LEDGER_MODE` / `CLOVER_LEDGER_MODE` / GHL e-com sync
- Hub SSOT floors (`FIN-BRV-ARM-SOF-72X34`) unchanged unless operator explicitly Accepts Woo on price
- CAD/3D/BOM remains a toggleable add-on

---

## Allowed files

See `.cursor/phase.lock` `allowed_files`.

---

## Verification gate

1. `npx tsc --noEmit`
2. Targeted Vitest (`target_test` above)
3. `node .cursor/skills/qca/scripts/qca.mjs` → `CERTIFIED`

# BUILD PLAN — woo-hub-mapping-sync-pricing-hardening

| Field | Value |
| --- | --- |
| Phase ID | `woo-hub-mapping-sync-pricing-hardening` |
| Status | **CERTIFIED** — Mapper C copy, pull-feed family description, harvest `parseProducts`, non-destructive `_w3d_enabled`/`sale_price`, Ultraleather/Dekton verify |
| Binding truth | `FINAL_INTEGRATION_ROADMAP.md` (supreme); `docs/MDM_MASTER_BLUEPRINT.md` where the roadmap is silent |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Prior phases | `woo-hub-full-field-matrix` CERTIFIED · `woo-hub-parity-audit-hardening` CERTIFIED · `woo-size-variation-grouping-and-parent-sync` CERTIFIED (Phase O) — do not rebuild |
| Current phase.lock | `woo-hub-mapping-sync-pricing-hardening` — explicit `allowed_files` only; `base_ref` = `HEAD` |
| Target test | `npx vitest run tests/mappers.test.ts tests/woo-hub-mapping-sync-pricing-hardening.test.ts tests/woo-hub-parity-hardening.test.ts tests/ghl-inventory-and-woo-sync.test.ts tests/resolve-inventory-media.test.ts tests/ultraleather-32-and-woo-var-parity.test.ts tests/woo-finish-keys.test.ts` |
| Expected blast radius | 13 |

---

## Intent

1. **Align MDM Mapper C** so Woo `description` ← marketing / `short_description` ← `seoDescription` (no inversion).
2. **Wire pull-feed** `families[].description` via `resolveFamilyDescription` (PHP blank-only fill).
3. **Complete harvest `parseProducts`** with description / images / price fields.
4. **Non-destructive REST push** for `_w3d_enabled` and `sale_price` (omit blanks; preserve existing Woo).
5. **Verify Ultraleather + Dekton** SSOT/swatch/pricing; update `tmp/woo-hub-full-field-matrix.md`.
6. **Fix client bundle boundary** — Hub vs Woo field constants live in `woo-hub-comparison-fields-pure.ts` so portal clients never import DB/`next/headers`.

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
3. `npm run qa:lifecycle` (build · schema-drift · DB proof · unit · e2e)
4. `node .cursor/skills/qca/scripts/qca.mjs` → `CERTIFIED`

# BUILD PLAN — hub-ux-discoverability-promote-primary-ctas

| Field | Value |
| --- | --- |
| Phase ID | `hub-ux-discoverability-promote-primary-ctas` |
| Status | **CERTIFIED** — Phase J P0 promote buried primary CTAs (Studio Update Swatch · Hub vs Woo · finish hierarchy); `qa:lifecycle` exit 0 · QCA `CERTIFIED` |
| Binding truth | `docs/cad_3d_bom_build_plan.md` invariants + add-on isolation; `FINAL_INTEGRATION_ROADMAP.md` (supreme); `docs/MDM_MASTER_BLUEPRINT.md` where the roadmap is silent |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Current phase.lock | `hub-ux-discoverability-promote-primary-ctas` — explicit `allowed_files` only; `base_ref` = `HEAD` |
| Target test | `npx vitest run tests/hub-ux-discoverability-promote-primary-ctas.test.ts` |
| Expected blast radius | 14 |

---

## Intent

1. **Studio Update Swatch Image** — Replace tip-only `intake-update-swatch-hint` with a primary button that opens `StagedMediaReplacePanel` via portal `setStagedReplace` (operators stay on Upload Studio / Swatch Queue).
2. **Hub vs Woo promote** — Move `HubWooRowSyncControls` out of Advanced/diagnostics beside Edit Details / Archive.
3. **Finish control hierarchy** — Keep **Update Swatch Image** primary; demote ↑ Swatch / ↑ 2048 (DropButtons) under a secondary “Quick pick file” row on DarkFinishRow + FinishRow.

---

## Guardrails

- No `drizzle-kit push` / no destructive migrations / prefer zero schema drift
- No silent flips of `DOWNSTREAM_MUTATIONS` / `WOO_LEDGER_MODE` / `QBO_LEDGER_MODE` / `CLOVER_LEDGER_MODE` / GHL e-com sync
- Hub SSOT floors (`FIN-BRV-ARM-SOF-72X34` @ `$2,880` / `$3,875`) unchanged
- CAD/3D/BOM remains a toggleable add-on (nullable core FKs)
- No tip-text as the only path to a coded feature

---

## Allowed files

See `.cursor/phase.lock` `allowed_files`.

---

## Verification gate

1. `npx tsc --noEmit`
2. `npm run qa:schema-drift`
3. `npm run qa:lifecycle` (exit 0)
4. `node .cursor/skills/qca/scripts/qca.mjs` → `CERTIFIED`

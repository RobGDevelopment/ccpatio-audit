# BUILD PLAN — swatch-update-tuning-and-failsafe-replace

| Field | Value |
| --- | --- |
| Phase ID | `swatch-update-tuning-and-failsafe-replace` |
| Status | **CERTIFIED** — right-panel Update Swatch Image · visual tune · fail-safe Are you sure? · stack-wide Hub/3D/Woo cache-bust · `qa:lifecycle` exit 0 · QCA `CERTIFIED` |
| Binding truth | `docs/cad_3d_bom_build_plan.md` invariants + add-on isolation; `FINAL_INTEGRATION_ROADMAP.md` (supreme); `docs/MDM_MASTER_BLUEPRINT.md` where the roadmap is silent |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Current phase.lock | `swatch-update-tuning-and-failsafe-replace` — explicit `allowed_files` only; `base_ref` = `HEAD` |
| Target test | `npx vitest run tests/swatch-update-tuning-and-failsafe-replace.test.ts` |
| Expected blast radius | 16 |

---

## Intent

1. **Right-panel Update Swatch Image** — FinishRow / DarkFinishRow / lightbox entry beside SKU, finish name, thumb/2K status; choose disk file **or** load existing raw/source for tuning.
2. **Visual fine-tuning** — Current Live vs New Tuned + tile/repeat; 1:1 crop; rotate/level; brightness/contrast/saturation/warmth/clarity; canvas bake; Reset + Cancel/Discard with AbortSignal.
3. **Fail-safe confirmation** — Are you sure? Current vs Final Tuned + stack-wide Hub SSOT / 3D / Woo cache-bust summary; Yes, Replace Everywhere or Go Back; Retry / Keep Current on failure; double-submit lock.
4. **Audit undo** — `media_uploaded` with `swatch_url` + `swatch_thumb_url` before/after; restore maps `swatch_url` safely.

---

## Guardrails

- No `drizzle-kit push` / no destructive migrations / prefer zero schema drift
- No silent flips of `DOWNSTREAM_MUTATIONS` / `WOO_LEDGER_MODE` / `QBO_LEDGER_MODE` / `CLOVER_LEDGER_MODE` / GHL e-com sync
- Hub SSOT floors (`FIN-BRV-ARM-SOF-72X34` @ `$2,880` / `$3,875`) unchanged
- CAD/3D/BOM remains a toggleable add-on (nullable core FKs)

---

## Allowed files

See `.cursor/phase.lock` `allowed_files`.

---

## Verification gate

1. `npx tsc --noEmit`
2. `npm run qa:schema-drift`
3. `npm run qa:lifecycle` (exit 0)
4. `node .cursor/skills/qca/scripts/qca.mjs` → `CERTIFIED`

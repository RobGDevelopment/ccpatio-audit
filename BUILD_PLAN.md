# BUILD PLAN — swatch-side-by-side-zoom-and-on-product-preview

| Field | Value |
| --- | --- |
| Phase ID | `swatch-side-by-side-zoom-and-on-product-preview` |
| Status | **CERTIFIED** — Phase K synchronized side-by-side zoom/pan + live On-Product 3D swatch preview; `qa:lifecycle` exit 0 · QCA `CERTIFIED` |
| Binding truth | `docs/cad_3d_bom_build_plan.md` invariants + add-on isolation; `FINAL_INTEGRATION_ROADMAP.md` (supreme); `docs/MDM_MASTER_BLUEPRINT.md` where the roadmap is silent |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Current phase.lock | `swatch-side-by-side-zoom-and-on-product-preview` — explicit `allowed_files` only; `base_ref` = `HEAD` |
| Target test | `npx vitest run tests/swatch-side-by-side-zoom-and-on-product-preview.test.ts` |
| Expected blast radius | 14 |

---

## Intent

1. **Synchronized zoom / lockstep pan** — Fit · 100% Native · 2x · 4x · Reset Zoom above Current Live vs New Tuned; pan either pane past Fit moves both.
2. **Tile 2×2** — Seam + micro-texture inspect alongside zoom (replaces prior 3×3 tile size for this control).
3. **On-Product 3D preview** — R3F representative meshes by material class (fabric cushion / powder frame / Dekton slab) with live tuned texture + Showroom Daylight / Warm Indoor / Direct Sun lighting.
4. **Non-destructive** — zoom, pan, lighting, and 3D wrap never enter `bakeTunedSwatchFile`; reset on Reset Adjustments / Cancel Discard (revoke object URLs).
5. **Preserve** fail-safe confirm, stack propagation, `confirmLockRef`, AbortSignal, undoable `media_uploaded` audit.

---

## Guardrails

- No `drizzle-kit push` / no destructive migrations / zero schema changes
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

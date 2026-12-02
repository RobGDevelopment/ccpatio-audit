# BUILD PLAN — photo-picker-hub-woo-diff-and-sync-status

| Field | Value |
| --- | --- |
| Phase ID | `photo-picker-hub-woo-diff-and-sync-status` |
| Status | **CERTIFIED** — Phase L smart +Photo multi-source picker, upload/load reliability, full Hub vs Woo diff + green/red sync status; `qa:lifecycle` exit 0 · QCA `CERTIFIED` |
| Binding truth | `docs/cad_3d_bom_build_plan.md` invariants + add-on isolation; `FINAL_INTEGRATION_ROADMAP.md` (supreme); `docs/MDM_MASTER_BLUEPRINT.md` where the roadmap is silent |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Current phase.lock | `photo-picker-hub-woo-diff-and-sync-status` — explicit `allowed_files` only; `base_ref` = `HEAD` |
| Target test | `npx vitest run tests/photo-picker-hub-woo-diff-and-sync-status.test.ts` |
| Expected blast radius | 21 |

---

## Intent

1. **Smart +Photo multi-source picker** — Line-item action sheet gathers candidates from Woo / Hub Storage / Katana·CAD lineage / Drizzle catalog records; actions: Select Existing, Upload New, Tune/Crop, Set as Main, Remove/Clear (undoable audit).
2. **Upload & existing-image reliability** — Stop false `"Network error during upload"` when loading a valid existing image (CORS-safe proxy + accurate error classification); AbortSignal, retry/cancel, no partial corrupt state.
3. **Full Hub vs Woo plain-view diff** — Thumbnails for Hub & Woo primary/gallery (never false N/A when Hub image exists); every differing field listed with fast per-field and bulk Use Hub / Use Woo selection.
4. **Green / Red live e-com sync indicators** — `Live / Synced` (green) vs `Out of Sync / Not Live` (red) on catalog rows, Hub vs Woo diff rows, and sync controls — without flipping ledger/mutation mode flags.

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

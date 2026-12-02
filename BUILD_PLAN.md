# BUILD PLAN — h1-h10-ux-and-intake-hardening

| Field | Value |
| --- | --- |
| Phase ID | `h1-h10-ux-and-intake-hardening` |
| Status | **CERTIFIED** — H1–H10 + Mediums · `qa:lifecycle` exit 0 · QCA `CERTIFIED` |
| Binding truth | `docs/cad_3d_bom_build_plan.md` invariants + add-on isolation; `FINAL_INTEGRATION_ROADMAP.md` (supreme); `docs/MDM_MASTER_BLUEPRINT.md` where the roadmap is silent |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Current phase.lock | `h1-h10-ux-and-intake-hardening` — explicit `allowed_files` only; `base_ref` = `HEAD` |
| Target test | `npx vitest run tests/h1-h10-ux-and-intake-hardening.test.ts` |
| Expected blast radius | 22 |

---

## Intent

1. **H1** — PortalProductDrawer photo opens `StagedMediaReplacePanel`; mesh uploads honor `AbortSignal` + Cancel Upload.
2. **H2** — Honest `.dae` staging: real bytes to `cad-models` when possible; never fake 100% “uploaded” for SHA-only.
3. **H3** — Abortable CadIntake upload; Change type / tab unmount aborts and does not stage.
4. **H4** — Product poster Confirm refreshes listings / thumb, not only `loadAssets()`.
5. **H5** — Mesh attach audit contract (undoable restore **or** explicit not-undoable copy).
6. **H6/H7** — First-upload undo clears URLs; `quality_status` snapshotted + restored.
7. **H8** — TEST ORDER badge ≠ fake factory kill-switch; Path B Katana/QBO manufacturing gated when marker present (HMAC/SKU/floors still run).
8. **H9** — CadIntake helper defaults ≠ canary `FIN-BRV-ARM-SOF-72X34`.
9. **H10** — Optional Specs wired into stage payload (and/or clearly scoped) — no dead binding controls.
10. **Mediums** — lightbox clear, queue kind scope, Approve Visuals without glb blocked, remove `phase2`, product-kind label, MSRP floor asserts, dead Save, mode badges, delete `MediaUploadZone`.

---

## Guardrails

- No `drizzle-kit push` / no destructive migrations / prefer zero schema drift
- No silent flips of `DOWNSTREAM_MUTATIONS` / `WOO_LEDGER_MODE` / `QBO_LEDGER_MODE` / `CLOVER_LEDGER_MODE` / GHL e-com sync
- Hub SSOT floors (`FIN-BRV-ARM-SOF-72X34` @ `$2,880` / `$3,875`) unchanged
- CAD/3D/BOM remains a toggleable add-on (nullable core FKs)
- Out of scope: multi-slot gallery editor, showroom `ImageUploadModal`, full staged `.glb`/`.usdz` Current-vs-New rewrite

---

## Allowed files

See `.cursor/phase.lock` `allowed_files`.

---

## Verification gate

1. `npx tsc --noEmit`
2. `npm run qa:schema-drift`
3. `npm run qa:lifecycle` (exit 0)
4. `node .cursor/skills/qca/scripts/qca.mjs` → `CERTIFIED`

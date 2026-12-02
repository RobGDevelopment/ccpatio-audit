# BUILD PLAN — swatch-and-image-replace-with-cancel-and-error-clarity

| Field | Value |
| --- | --- |
| Phase ID | `swatch-and-image-replace-with-cancel-and-error-clarity` |
| Status | **CERTIFIED** — staged Current vs New replace · Cancel/Discard · Retry/Keep Current · abortable upload · undoable `media_uploaded` audit · `qa:lifecycle` exit 0 · QCA `CERTIFIED` |
| Binding truth | `docs/CAD_3D_BOM_BUILD_PLAN.md` invariants + add-on isolation; `FINAL_INTEGRATION_ROADMAP.md` (supreme); `docs/MDM_MASTER_BLUEPRINT.md` where the roadmap is silent |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Current phase.lock | `swatch-and-image-replace-with-cancel-and-error-clarity` — explicit `allowed_files` only; `base_ref` = `HEAD` |
| Target test | `npx vitest run tests/swatch-and-image-replace-with-cancel-and-error-clarity.test.ts` |
| Expected blast radius | 13 |

---

## Intent

1. **Staged Current vs New media replace** — Replace fire-and-forget swatch/image uploads with a staged panel (crop for finish slots, fit preview for product poster), Confirm Replace, Cancel/Discard, Retry / Keep Current.
2. **Abortable upload** — `putWithProgress` / `uploadEmbedAsset` honor `AbortSignal` (IntakeMediaStudio Cancel Upload pattern) so mid-upload cancel never leaves a stuck spinner.
3. **Undoable audit** — `/api/assets/commit-upload` writes `portal_audit_log` (`media_uploaded`, undoable) for finish swatches + product poster; `restoreFinishAssets` restores `swatch_thumb_url`; poster undo restores `model_3d_poster_url`.
4. **Certified re-crop clarity** — IntakeMediaStudio shows crop overlay again when certified and `rawUrl` exists (Re-Crop & Update Certified Swatch).
5. **Certify** — Vitest + Playwright + `tsc` + `qa:schema-drift` + `qa:lifecycle` + QCA `CERTIFIED`. No schema / ledger / mode-flag flips. CAD add-on isolation + FIN-BRV floors preserved.

---

## Architecture notes

| Piece | Role |
| --- | --- |
| `StagedMediaReplacePanel.tsx` | Current vs New UI · crop · Cancel/Discard · Retry · abortable Confirm |
| `uploadEmbedAsset` / `putWithProgress` | Optional `AbortSignal`; AbortError rethrown (silent cancel) |
| `commit-upload/route.ts` | Before/after capture + `media_uploaded` audit (finish + poster) |
| `portal-audit-log.ts` | `swatch_thumb_url` + `model_3d_poster_url` restore on undo |
| `FullResImageLightbox` | `lightbox-replace` opens staged panel (product label when `isProductPhoto`) |
| ECC / Swatches drawer | DropButtons → staged panel (no fire-and-forget) |

### Guardrails

- No `drizzle-kit push` / no destructive migrations / no schema changes
- No silent flips of `DOWNSTREAM_MUTATIONS` / `WOO_LEDGER_MODE` / `QBO_LEDGER_MODE` / `CLOVER_LEDGER_MODE` / GHL e-com sync
- Hub SSOT floors (`FIN-BRV-ARM-SOF-72X34` @ `$2,880` / `$3,875`) unchanged
- CAD/3D/BOM remains a toggleable add-on (nullable core FKs)
- Out of scope: multi-slot gallery array editor, showroom `ImageUploadModal`, `.glb`/`.usdz` replace rewrite

---

## Allowed files

- `.cursor/phase.lock`
- `BUILD_PLAN.md`
- `PROJECT_STATE.md`
- `docs/cad_3d_bom_build_plan.md`
- `src/app/embed/admin/master-catalog/ecommerce/SwatchesFinishesDrawer.tsx`
- `src/app/embed/admin/master-catalog/ecommerce/StagedMediaReplacePanel.tsx`
- `src/app/embed/admin/master-catalog/ecommerce/FullResImageLightbox.tsx`
- `src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx`
- `src/app/embed/admin/master-catalog/ecommerce/IntakeMediaStudio.tsx`
- `src/app/api/assets/commit-upload/route.ts`
- `src/server/ecommerce/portal-audit-log.ts`
- `tests/swatch-and-image-replace-with-cancel-and-error-clarity.test.ts`
- `tests/e2e/swatch-and-image-replace-with-cancel-and-error-clarity.spec.ts`

---

## Verification gate

1. `npx tsc --noEmit`
2. `npm run qa:schema-drift`
3. `npm run qa:lifecycle` (exit 0)
4. `node .cursor/skills/qca/scripts/qca.mjs` → `CERTIFIED`

# BUILD PLAN — adaptive-studio-redesign-and-build-plan

| Field | Value |
| --- | --- |
| Phase ID | `adaptive-studio-redesign-and-build-plan` |
| Status | **CERTIFIED** — Step 1 upload-type selector · contextual guide modal · conditional studio panels · `qa:lifecycle` exit 0 · QCA `CERTIFIED` |
| Binding truth | `docs/CAD_3D_BOM_BUILD_PLAN.md` invariants + add-on isolation; `FINAL_INTEGRATION_ROADMAP.md` (supreme); `docs/MDM_MASTER_BLUEPRINT.md` where the roadmap is silent |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Current phase.lock | `adaptive-studio-redesign-and-build-plan` — explicit `allowed_files` only; `base_ref` = `HEAD` |
| Target test | `npx vitest run tests/adaptive-studio-redesign-and-build-plan.test.ts` |
| Expected blast radius | 19 |

---

## Intent

1. **Step 1 upload-type selection** — Replace vague `? How to Add` / competing studio tab mental models with an unmistakable Step 1 selector named for the item being uploaded: **Swatch · New Product · New Add-On · 3D Model**. Photos/Media is **folded** into Swatch (finish tiles) and New Product (gallery/dims) — no fifth card.
2. **Conditional, minimalist panels** — Selecting a type reveals only the steps/inputs/queues for that item. `CadIntakeStudio` stays clean (core naming + `.dae`/`.glb` dropzone, Optional Specs with N/A defaults, upload status, `bom_stale`).
3. **Contextual guide modal** — Remove the inline 3-card How-to-Add banner. Provide a calm visual modal (short steps + where-to-click) triggered from a concise Guide control.
4. **Certify** — Vitest + Playwright + `tsc` + `qa:schema-drift` + `qa:lifecycle` + QCA `CERTIFIED`. No schema / ledger / mode-flag flips. CAD add-on isolation preserved.

---

## Architecture & UX optimization notes

### Component / state model

| Piece | Role |
| --- | --- |
| `studio-upload-types.ts` | Pure Step 1 catalog, step lists per type, Photos/Media fold decision |
| `StudioUploadShell.tsx` | Owns `uploadType` state; Step 1 grid; mounts conditional child; Guide trigger |
| `StudioGuideModal.tsx` | Contextual visual pop-up (type-aware copy when a type is selected) |
| `CadIntakeStudio` | Accepts `initialAssetKind`, `layout` (`standard` \| `dropzone_first`); kind toggle hidden when kind forced by shell |
| `IntakeMediaStudio` | Inline How-to-Add **removed**; optional `forcedSubFilter` for swatch focus |

### studio3d sub-tabs (hierarchy preserved)

Top workspace bar unchanged. Sub-tabs evolve labels only:

- `intake` → **Upload Studio** (Step 1 shell, no preselection)
- `swatches_media` → **Swatch Queue** (shell with `initialType="swatch"` for mid-crop operators)

### Empty / loading / error

- No type selected → calm Step 1 only (no vertical tool walls)
- Cad queue loading / empty / `bom_stale` unchanged and still testable
- Intake empty / certified executive card unchanged under Swatch

### Trade-offs

- Photos/Media is not a 5th Step 1 option (reduces choice overload; gallery lives under New Product / Swatch queues)
- New Product routes to FIN- CAD helper (mesh + naming); catalog mint remains in Catalog → Products via short cross-link copy in the shell
- Existing Cad dual-approval + swatch crop workflows preserved behind the selector

---

## Allowed files

- `.cursor/phase.lock`
- `BUILD_PLAN.md`
- `PROJECT_STATE.md`
- `docs/cad_3d_bom_build_plan.md`
- `docs/sop/OPS_WORKSPACE_VIEWS.md`
- `src/server/ecommerce/studio-upload-types.ts`
- `src/server/ecommerce/two-tab-portal.ts`
- `src/app/embed/admin/master-catalog/ecommerce/StudioUploadShell.tsx`
- `src/app/embed/admin/master-catalog/ecommerce/StudioGuideModal.tsx`
- `src/app/embed/admin/master-catalog/ecommerce/IntakeMediaStudio.tsx`
- `src/app/embed/admin/master-catalog/ecommerce/CadIntakeStudio.tsx`
- `src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx`
- `tests/adaptive-studio-redesign-and-build-plan.test.ts`
- `tests/e2e/adaptive-studio-redesign-and-build-plan.spec.ts`
- `tests/portal-nav-hierarchy-and-3d-studio-restructure.test.ts`
- `tests/e2e/portal-nav-hierarchy-and-3d-studio-restructure.spec.ts`
- `tests/intake-media-certification-studio.test.ts`
- `tests/e2e/ecommerce-two-tab.spec.ts`
- `tests/e2e/contrast-instant-ui-and-clean-media.spec.ts`

---

## Data Protection Charter (mandatory)

1. **No `drizzle-kit push`** and no destructive migrations.
2. **No silent flips** of `DOWNSTREAM_MUTATIONS`, `WOO_LEDGER_MODE`, `QBO_LEDGER_MODE`, `CLOVER_LEDGER_MODE`, or GHL e-com sync mode.
3. **Preserve Hub SSOT** pricing floors (e.g. `FIN-BRV-ARM-SOF-72X34` at `$2,880` steel / `$3,875` aluminum) and certified portal capabilities (Phase 1 filter/toggle, Hub vs Woo modal, SKU remint + aliases, SketchUp intake dual approval, N/A selectors, SH/BH build specs, Alejandra & Paula allowlist, `portal_audit_log` undo, schema-drift gates, Phase A/B three-hash lineage + stale-BOM, fixed top/bottom workspace hierarchy, zero-result filter reset, no-code Hub Connection & Test Order Check).
4. **CAD/3D/BOM add-on isolation** — links from core catalog / listings / add-ons to CAD lineage remain nullable; core Woo/Clover/QBO/GHL/Katana order flows stay safe when the add-on is disabled.

---

## Certification gate

1. Phase `target_test` exit 0
2. `npx tsc --noEmit`
3. `npm run qa:schema-drift`
4. `npm run qa:lifecycle` exit 0
5. `node .cursor/skills/qca/scripts/qca.mjs` → JSON `verdict: CERTIFIED`

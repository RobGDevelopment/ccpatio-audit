# BUILD PLAN — portal-nav-hierarchy-and-3d-studio-restructure

| Field | Value |
| --- | --- |
| Phase ID | `portal-nav-hierarchy-and-3d-studio-restructure` |
| Status | **CERTIFIED** — contextual workspace sub-tabs · SketchUp vs Swatches split · Clear All Filters · `qa:lifecycle` exit 0 · QCA `CERTIFIED` |
| Binding truth | `docs/CAD_3D_BOM_BUILD_PLAN.md` invariants + add-on isolation; `FINAL_INTEGRATION_ROADMAP.md` (supreme); `docs/MDM_MASTER_BLUEPRINT.md` where the roadmap is silent |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Current phase.lock | `portal-nav-hierarchy-and-3d-studio-restructure` — explicit `allowed_files` only; `base_ref` = `HEAD` |
| Target test | `npx vitest run tests/portal-nav-hierarchy-and-3d-studio-restructure.test.ts` |
| Expected blast radius | 21 |

---

## Intent

1. **Top bar = primary workspace** — Catalog · 3D & Studio · Orders & Fulfillment · Sync & Health. Clicking a bottom/contextual sub-tab must never mutate the top workspace selection.
2. **Second row = contextual sub-tabs only** —
   - Catalog → Products · Finishes & Add-Ons · Needs Review
   - 3D & Studio → SketchUp Upload & BOM · Swatches & Media
   - Orders & Fulfillment → no catalog/sync sub-tabs (orders shell only)
   - Sync & Health → WooCommerce Sync · Stack & Ledger Health
3. **Split stacked 3D studio** — SketchUp/CAD intake and Swatches & Media are separate sub-tabs (no endless scroll past the wrong workflow). CadIntakeStudio surfaces Collection / Piece Type / Width×Depth / file drop up front; optional SH/BH/Pillow/Orientation behind **Optional Specs**; immediate upload status after file select.
4. **Clear All Filters** — prominent reset whenever catalog filters yield zero rows.
5. **Certify** — Vitest + Playwright + `tsc` + `qa:schema-drift` + `qa:lifecycle` + QCA `CERTIFIED`. No schema / ledger / mode-flag changes.

---

## Allowed files

- `.cursor/phase.lock`
- `BUILD_PLAN.md`
- `PROJECT_STATE.md`
- `docs/sop/OPS_WORKSPACE_VIEWS.md`
- `src/server/ecommerce/two-tab-portal.ts`
- `src/app/embed/admin/master-catalog/MasterCatalogClient.tsx`
- `src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx`
- `src/app/embed/admin/master-catalog/ecommerce/CadIntakeStudio.tsx`
- `src/app/embed/admin/master-catalog/ecommerce/OrdersFulfillmentWorkspace.tsx`
- `tests/portal-nav-hierarchy-and-3d-studio-restructure.test.ts`
- `tests/e2e/portal-nav-hierarchy-and-3d-studio-restructure.spec.ts`
- `tests/embed-copy-guard.test.ts`
- `tests/e2e/ecommerce-two-tab.spec.ts`
- `tests/e2e/ops-workspace-ia-empty-states.spec.ts`
- `tests/intake-media-certification-studio.test.ts`
- `tests/e2e/primeview-handoff-ssot-parity.spec.ts`
- `tests/e2e/metal-white-ux-undo-log-and-restore.spec.ts`
- `tests/e2e/contrast-instant-ui-and-clean-media.spec.ts`
- `tests/e2e/woocommerce-payload-pricing-integrity.spec.ts`
- `tests/ghl-ecommerce-32-finish-portal.test.ts`
- `tests/metal-white-ux-undo-log-and-restore.test.ts`

---

## Data Protection Charter (mandatory)

1. **No `drizzle-kit push`** and no destructive migrations.
2. **No silent flips** of `DOWNSTREAM_MUTATIONS`, `WOO_LEDGER_MODE`, `QBO_LEDGER_MODE`, `CLOVER_LEDGER_MODE`, or GHL e-com sync mode.
3. **Preserve Hub SSOT** pricing floors (e.g. `FIN-BRV-ARM-SOF-72X34` at `$2,880` steel / `$3,875` aluminum) and certified portal capabilities (Phase 1 filter/toggle, Hub vs Woo modal, SKU remint + aliases, SketchUp intake dual approval, N/A selectors, SH/BH build specs, Alejandra & Paula allowlist, `portal_audit_log` undo, schema-drift gates, Phase A/B three-hash lineage + stale-BOM).
4. **CAD/3D/BOM add-on isolation** — links from core catalog / listings / add-ons to CAD lineage remain nullable; core Woo/Clover/QBO/GHL/Katana order flows stay safe when the add-on is disabled.

---

## Certification gate

1. Phase `target_test` exit 0
2. `npx tsc --noEmit`
3. `npm run qa:schema-drift`
4. `npm run qa:lifecycle` exit 0
5. `node .cursor/skills/qca/scripts/qca.mjs` → JSON `verdict: CERTIFIED`

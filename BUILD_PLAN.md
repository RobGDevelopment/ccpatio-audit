# BUILD PLAN — hub-woo-buyer-options-ssot

| Field | Value |
| --- | --- |
| Phase ID | `plugin-zip-regen-and-staging-pull-gate` |
| Status | **CERTIFIED** (Phase A5 — Plugin ZIP Regen + Staging Pull Gate · tsc + vitest + qa:lifecycle exit 0) |
| Program | `hub-woo-buyer-options-ssot` (Track A: Hub + Shipping Plugin · Track B: PrimeView Theme/Elementor) |
| Binding truth | `FINAL_INTEGRATION_ROADMAP.md` (supreme) + `docs/WebsiteAudit/cc_patio_e_commerce_site_buyer_options_report.md` |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Prior certified (do not reopen) | `finish-label-ssot-and-interactive-fabric-swatches` (Phase A4) · `conditional-dekton-and-surface-profile-enforcement` (Phase A3) · `top-addon-migration-to-hub-json` (Phase A2) · `singleton-axis-prune-and-repull` (Phase A1) · `buyer-options-parity-matrix` (Phase A0) · `mto-cutover-ringfence-and-clover-audit` (MTO Phase 0) · `hub-woo-smart-guidance-subtitle-sync` · `catalog-first-paint-skeleton` · `sync-health-woo-finish-activity-ux` · `addon-exclusive-fee-lines-penny-ops` · `backoffice-yoy-proforma-hud` · `order-desk-price-floor-and-katana-3gate` · `woo-size-variation-grouping-and-parent-sync` (Phase O) · `shipping-plugin-will-call-and-hub-assurance` (Phase Q) · `hub-simulated-woo-order-proof-harness` (Phase P) |
| Current phase.lock | `plugin-zip-regen-and-staging-pull-gate` — explicit `allowed_files` only (`override_blast_cap`) |
| Target test | `npx vitest run tests/plugin-zip-regen-and-staging-pull-gate.test.ts tests/shipping-plugin-will-call-and-hub-assurance.test.ts` · `npx tsc --noEmit` · `npm run qa:lifecycle` |
| Expected blast radius | 14 |

---

## Phase A0 — `buyer-options-parity-matrix` (CERTIFIED · read-only)

All 27 Online Products classified into 6 discrepancy classes with Track A/B owners. Fixture: `tests/buyer-options-parity-matrix.test.ts`. Zero Woo/DB/runtime mutations.

---

## Phase A1 — `singleton-axis-prune-and-repull` (CERTIFIED)

Eliminate redundant single-option `Select Size` dropdowns on the 7 audited single-size products while preserving multi-option Size / Facing / Configuration (`count >= 2`).

---

## Phase A2 — `top-addon-migration-to-hub-json` (CERTIFIED)

Consolidate legacy top add-on checkboxes (*Dekton Sidearm*, *Ironwood*, *Ironwood Arms*, *Arms*, *Casters (Wheels)*, *Fly Tables* / dimension variants, *Umbrella Holder*) and Optional Add-Ons (throw pillows, per-product cover overrides `$170/$185/$235/$375`) into Hub-controlled `_ccpatio_addons_json` with **always-visible upfront prices** (`+$X.XX` shown before checking). Strip retired *Quick-Dry* (`ADD-QDR-COR`). Align *Bravada Club Chair* with the canonical Hub 2-item optional block.

---

## Phase A3 — `conditional-dekton-and-surface-profile-enforcement` (CERTIFIED · LAUNCH BLOCKER)

Enforce conditional Dekton selection and canonical Hub 32 Dekton swatch palettes so Dekton is required **only** when the product itself has a Dekton tabletop (`Dekton Tabletop + Frame`) **or** when the buyer actively checks a Dekton-dependent add-on (e.g., *Dekton Sidearm* or *Fly Table 15" x 30"*), fixing *Bravada Daybed* forcing Dekton when *Fly Table* is unchecked.

---

## Phase A4 — `finish-label-ssot-and-interactive-fabric-swatches` (CERTIFIED · LAUNCH BLOCKER)

Push complete, interactive fabric/leather swatch data alongside canonical Powder-Coated Frame names (`Black`, `Bone`, `Gray`, `Beige`, `Bronze`, `White`), standardized section labels (`Cushion` / `Pillow` vs `Fabric`), and optional Coastal Aluminum Frame note flags from the Hub so WooCommerce has everything required for interactive fabric color selection and unified accordion palettes.

---

## Phase A5 — `plugin-zip-regen-and-staging-pull-gate` (CERTIFIED · LAUNCH BLOCKER)

Bump the `ccpatio-hub-shipping` WordPress plugin version/bundle, verify the generated ZIP contains all Track A hooks (under-title `.price__changing-text`, singleton axis pruning, upfront-priced exclusive add-ons, conditional Dekton gating, interactive fabric swatch capture), and document the staging install + Hub Pull & Sync operator gate for `ccpatiodesign2.primeview.com`.

### Exact Scope / Allowed Files

- `src/server/shipping/woo-shipping-plugin-zip.ts` (path correction from sealed `ecommerce/` stub)
- `src/components/shipping/ShippingTaxjarConsole.tsx`
- `src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx`
- `src/server/ecommerce/woo-store-provisioner.ts`
- `tests/plugin-zip-regen-and-staging-pull-gate.test.ts`
- `tests/shipping-plugin-will-call-and-hub-assurance.test.ts`
- `tests/e2e/shipping-plugin-will-call-and-hub-assurance.spec.ts`
- `tests/qbo-permanent-fix-zero-touch-katana-and-prelaunch-p0s.test.ts`
- `tests/woo-chunked-variable-sync-and-zip-v13.test.ts`
- `tests/strike-m1-5-qbo-diagnostics-and-families-ux.test.ts`
- plus lock / AAR / `BUILD_PLAN.md` / `PROJECT_STATE.md`

### Implementation rules

1. Increment plugin header version + build stamp (`1.7.0` / `buyer-options-ssot`) and keep PHP / README / Hub download CTAs aligned so staging can prove the new ZIP is installed.
2. Verify every Track A1–A4 PHP contract in the generated ZIP (and matching unit/contract assertions): under-title `.price__changing-text`, singleton axis prune, exclusive upfront add-ons, conditional Dekton, interactive fabric color capture.
3. Document exact operator steps in the AAR: download updated ZIP → install/activate on `ccpatiodesign2.primeview.com` → run Pull & Sync across Phase-1 launch families → confirm buyer-option meta/UI lands cleanly. No mutation-mode flips; no live WP mutation from this lock.

### Acceptance

- Plugin ZIP contract tests and `qa:lifecycle` pass with exit `0`.
- Generated ZIP + PHP stamp `Version: 1.7.0` / build `buyer-options-ssot` and retain Will Call Phoenix-only emergency rates.
- Staging parity checklist (operator steps) is ready for launch cutover / PrimeView (`B1`) handoff.

### Verification gate

1. `npx tsc --noEmit`
2. `npx vitest run tests/plugin-zip-regen-and-staging-pull-gate.test.ts tests/shipping-plugin-will-call-and-hub-assurance.test.ts`
3. `npm run qa:lifecycle`

---

## Forward roadmap (do not execute in this lock)

| Phase | ID | Notes |
| --- | --- | --- |
| B1 | PrimeView template normalization | External · launch blocker |
| B2 | Catalog card title polish | Post-launch safe |

---

## Guardrails

- No `drizzle-kit push` / no destructive SQL
- No silent flips of `DOWNSTREAM_MUTATIONS` / `ORDER_PIPELINE_MODE` / `*_LEDGER_MODE` / `GHL_FACTORY_ORDERS`
- `/backoffice` remains QBO read-only + `rjg.cal@gmail.com` AAL2
- Do not reopen `mto-cutover-ringfence-and-clover-audit` or CDL Phases 5–6
- Plain English only in operator-facing copy

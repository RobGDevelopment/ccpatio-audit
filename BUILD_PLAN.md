# BUILD PLAN — hub-woo-buyer-options-ssot

| Field | Value |
| --- | --- |
| Phase ID | `top-addon-migration-to-hub-json` |
| Status | **CERTIFIED** (Phase A2 — Hub `_ccpatio_addons_json` consolidation · upfront prices · exclusive · QDR strip · tsc + vitest + qa:lifecycle exit 0) |
| Program | `hub-woo-buyer-options-ssot` (Track A: Hub + Shipping Plugin · Track B: PrimeView Theme/Elementor) |
| Binding truth | `FINAL_INTEGRATION_ROADMAP.md` (supreme) + `docs/WebsiteAudit/cc_patio_e_commerce_site_buyer_options_report.md` |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Prior certified (do not reopen) | `singleton-axis-prune-and-repull` (Phase A1) · `buyer-options-parity-matrix` (Phase A0) · `mto-cutover-ringfence-and-clover-audit` (MTO Phase 0) · `hub-woo-smart-guidance-subtitle-sync` · `catalog-first-paint-skeleton` · `sync-health-woo-finish-activity-ux` · `addon-exclusive-fee-lines-penny-ops` · `backoffice-yoy-proforma-hud` · `order-desk-price-floor-and-katana-3gate` · `woo-size-variation-grouping-and-parent-sync` (Phase O) · `shipping-plugin-will-call-and-hub-assurance` (Phase Q) · `hub-simulated-woo-order-proof-harness` (Phase P) |
| Current phase.lock | `top-addon-migration-to-hub-json` — explicit `allowed_files` only (`override_blast_cap`) |
| Target test | `npx vitest run tests/top-addon-migration-to-hub-json.test.ts tests/addon-exclusive-fee-lines-penny-ops.test.ts` · `npx tsc --noEmit` · `npm run qa:lifecycle` |
| Expected blast radius | 11 |

---

## Phase A0 — `buyer-options-parity-matrix` (CERTIFIED · read-only)

All 27 Online Products classified into 6 discrepancy classes with Track A/B owners. Fixture: `tests/buyer-options-parity-matrix.test.ts`. Zero Woo/DB/runtime mutations.

---

## Phase A1 — `singleton-axis-prune-and-repull` (CERTIFIED)

Eliminate redundant single-option `Select Size` dropdowns on the 7 audited single-size products while preserving multi-option Size / Facing / Configuration (`count >= 2`).

---

## Phase A2 — `top-addon-migration-to-hub-json` (CERTIFIED)

Consolidate legacy top add-on checkboxes (*Dekton Sidearm*, *Ironwood*, *Ironwood Arms*, *Arms*, *Casters (Wheels)*, *Fly Tables* / dimension variants, *Umbrella Holder*) and Optional Add-Ons (throw pillows, per-product cover overrides `$170/$185/$235/$375`) into Hub-controlled `_ccpatio_addons_json` with **always-visible upfront prices** (`+$X.XX` shown before checking). Strip retired *Quick-Dry* (`ADD-QDR-COR`). Align *Bravada Club Chair* with the canonical Hub 2-item optional block.

### Exact Scope / Allowed Files

- `src/server/ecommerce/storefront-addons.ts`
- `src/server/ecommerce/woo-pull-feed.ts`
- `src/server/woocommerce/woo-catalog-sync.ts`
- `src/server/shipping/woo-shipping-plugin-zip.ts`
- `src/server/woocommerce/line-specs.ts`
- `tests/addon-exclusive-fee-lines-penny-ops.test.ts`
- `tests/top-addon-migration-to-hub-json.test.ts`
- plus lock / AAR / `BUILD_PLAN.md` / `PROJECT_STATE.md`

### Implementation rules

- Ensure every add-on emitted in `_ccpatio_addons_json` displays its exact dollar delta upfront (`+$X.XX`) before checking — never hidden until clicked.
- Keep `_ccpatio_addons_exclusive=1` enforced so legacy ACF/APF checkboxes cannot duplicate or double-charge.
- Support per-listing `priceOverride` on protective covers (`$170`, `$185`, `$235`, `$375`) and standardize optional add-on assignments (including *Bravada Club Chair* canonical Hub assignment).
- Strip retired `ADD-QDR-COR` / Quick-Dry Foam from pull/sync payloads so it disappears from WooCommerce on re-pull.
- Keep `line-specs.ts` backward-compatible (dual-reading `_ccpatio_addons_selected_json` first, legacy ACF meta second) so in-flight carts/orders never break.

### Acceptance

- All product add-ons emit from Hub `_ccpatio_addons_json` with upfront prices; Quick-Dry Foam is absent; cover prices match per-product overrides; order ingress tests pass for Ironwood, Casters, Fly Table, and Sidearm selections.

### Verification gate

1. `npx tsc --noEmit`
2. `npx vitest run tests/top-addon-migration-to-hub-json.test.ts tests/addon-exclusive-fee-lines-penny-ops.test.ts`
3. `npm run qa:lifecycle`

---

## Forward roadmap (do not execute in this lock)

| Phase | ID | Notes |
| --- | --- | --- |
| A3 | `conditional-dekton-and-surface-profile-enforcement` | Conditional Dekton + Hub 32 palette |
| A4 | `finish-label-ssot-and-interactive-fabric-swatches` | Fabric/frame/label SSOT |
| A5 | `plugin-zip-regen-and-staging-pull-gate` | Plugin ZIP + staging pull |
| B1 | PrimeView template normalization | External · launch blocker |
| B2 | Catalog card title polish | Post-launch safe |

---

## Guardrails

- No `drizzle-kit push` / no destructive SQL
- No silent flips of `DOWNSTREAM_MUTATIONS` / `ORDER_PIPELINE_MODE` / `*_LEDGER_MODE` / `GHL_FACTORY_ORDERS`
- `/backoffice` remains QBO read-only + `rjg.cal@gmail.com` AAL2
- Do not reopen `mto-cutover-ringfence-and-clover-audit` or CDL Phases 5–6
- Plain English only in operator-facing copy

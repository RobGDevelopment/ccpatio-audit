# BUILD PLAN — hub-woo-buyer-options-ssot

| Field | Value |
| --- | --- |
| Phase ID | `conditional-dekton-and-surface-profile-enforcement` |
| Status | **CERTIFIED** (Phase A3 — Conditional Dekton + Hub 32 palette · tsc + vitest + qa:lifecycle exit 0) |
| Program | `hub-woo-buyer-options-ssot` (Track A: Hub + Shipping Plugin · Track B: PrimeView Theme/Elementor) |
| Binding truth | `FINAL_INTEGRATION_ROADMAP.md` (supreme) + `docs/WebsiteAudit/cc_patio_e_commerce_site_buyer_options_report.md` |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Prior certified (do not reopen) | `top-addon-migration-to-hub-json` (Phase A2) · `singleton-axis-prune-and-repull` (Phase A1) · `buyer-options-parity-matrix` (Phase A0) · `mto-cutover-ringfence-and-clover-audit` (MTO Phase 0) · `hub-woo-smart-guidance-subtitle-sync` · `catalog-first-paint-skeleton` · `sync-health-woo-finish-activity-ux` · `addon-exclusive-fee-lines-penny-ops` · `backoffice-yoy-proforma-hud` · `order-desk-price-floor-and-katana-3gate` · `woo-size-variation-grouping-and-parent-sync` (Phase O) · `shipping-plugin-will-call-and-hub-assurance` (Phase Q) · `hub-simulated-woo-order-proof-harness` (Phase P) |
| Current phase.lock | `conditional-dekton-and-surface-profile-enforcement` — explicit `allowed_files` only (`override_blast_cap`) |
| Target test | `npx vitest run tests/conditional-dekton-and-surface-profile-enforcement.test.ts` · `npx tsc --noEmit` · `npm run qa:lifecycle` |
| Expected blast radius | 9 |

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

### Exact Scope / Allowed Files

- `src/server/shipping/woo-shipping-plugin-zip.ts`
- `src/server/ecommerce/woo-pull-feed.ts`
- `src/server/woocommerce/woo-catalog-sync.ts`
- `src/server/ecommerce/website-families.ts`
- `tests/conditional-dekton-and-surface-profile-enforcement.test.ts`
- plus lock / AAR / `BUILD_PLAN.md` / `PROJECT_STATE.md`

### Implementation rules

- In both Hub pull-feed/sync rules and the `ccpatio-hub-shipping` plugin front-end/Add-To-Cart validation:
  1. If `surface_profile` includes a Dekton tabletop (e.g., *Fly Table*, *T Table*, *Bravada Coffee Table*, *Ocean Coffee Table*), render Dekton swatches as **required**.
  2. If `surface_profile` does **not** include a tabletop (e.g., *Bravada Daybed*, *Bravada Club Chair*, *Ocean Swivel Chair*), hide/optionalize Dekton swatches until a `requiresDektonFinish` add-on (*Fly Table* or *Dekton Sidearm*) is checked, and only block Add-To-Cart if that add-on is checked without a Dekton swatch selected.
- Ensure all Dekton swatch payloads emit strictly from the certified Hub 32 roster (`Aldem`, `Entzo`, `Aura`, `Lumina`, `Nilium`, `Strato`)—eliminating drifted *Adami*, *Cirrus*, *Edora*, *Bromo*, *Sirocco*, and *Olimpo* sets.

### Acceptance

- *Bravada Daybed* allows Add-To-Cart without selecting Dekton when *Fly Table 15" x 30"* is unchecked, and requires Dekton once checked; tables always require Dekton; all swatches match the Hub 32 canonical set.

### Verification gate

1. `npx tsc --noEmit`
2. `npx vitest run tests/conditional-dekton-and-surface-profile-enforcement.test.ts`
3. `npm run qa:lifecycle`

---

## Forward roadmap (do not execute in this lock)

| Phase | ID | Notes |
| --- | --- | --- |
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

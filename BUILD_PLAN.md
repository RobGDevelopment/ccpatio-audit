# BUILD PLAN — hub-woo-buyer-options-ssot

| Field | Value |
| --- | --- |
| Phase ID | `storefront-qa-corrective-wave1` |
| Status | **PASS_LOCAL** (Wave 1 QA corrective · tsc + vitest + qa:lifecycle exit 0 · Mia/B1 HOLD until deploy + live browser re-pass + staging ZIP install) |
| Program | `hub-woo-buyer-options-ssot` (Track A: Hub + Shipping Plugin · Track B: PrimeView Theme/Elementor) |
| Binding truth | `FINAL_INTEGRATION_ROADMAP.md` (supreme) + `docs/WebsiteAudit/cc_patio_e_commerce_site_buyer_options_report.md` |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Prior certified (do not reopen) | `storefront-experience-layout-selector` (Phase A6) · `plugin-zip-regen-and-staging-pull-gate` (Phase A5) · `finish-label-ssot-and-interactive-fabric-swatches` (Phase A4) · `conditional-dekton-and-surface-profile-enforcement` (Phase A3) · `top-addon-migration-to-hub-json` (Phase A2) · `singleton-axis-prune-and-repull` (Phase A1) · `buyer-options-parity-matrix` (Phase A0) · `mto-cutover-ringfence-and-clover-audit` (MTO Phase 0) · `hub-woo-smart-guidance-subtitle-sync` · `catalog-first-paint-skeleton` · `sync-health-woo-finish-activity-ux` · `addon-exclusive-fee-lines-penny-ops` · `backoffice-yoy-proforma-hud` · `order-desk-price-floor-and-katana-3gate` · `woo-size-variation-grouping-and-parent-sync` (Phase O) · `shipping-plugin-will-call-and-hub-assurance` (Phase Q) · `hub-simulated-woo-order-proof-harness` (Phase P) |
| Current phase.lock | `storefront-qa-corrective-wave1` — **ACTIVE** · Waves 2/3 + PrimeView B1 blocked until Wave 1 exit |
| Target test | `npx tsc --noEmit` · `npx vitest run tests/storefront-experience-layout-selector.test.ts tests/mia-addons-woo-waf-and-db-stability.test.ts tests/storefront-qa-corrective-wave1.test.ts` · `npm run qa:lifecycle` |
| Expected blast radius | 28 |
| Standalone A6 plan | `docs/plans/PHASE_A6_STOREFRONT_LAYOUT_SELECTOR.md` (CERTIFIED · do not reopen except as dependency) |
| QA corrective plan | `docs/plans/STOREFRONT_QA_CORRECTIVE_BUILD.md` (Wave 0 complete · Wave 1 active) |
| Canonical staging Woo | `https://ccpatiodev2.primeview.com` only · plugin package `ccpatio-hub-shipping` **v1.7.0** |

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

Bump the `ccpatio-hub-shipping` WordPress plugin version/bundle, verify the generated ZIP contains all Track A hooks (under-title `.price__changing-text`, singleton axis pruning, upfront-priced exclusive add-ons, conditional Dekton gating, interactive fabric swatch capture), and document the staging install + Hub Pull & Sync operator gate for **`ccpatiodev2.primeview.com`** (sole connected PrimeView staging host).

**Operator parallel:** install v1.7.0 ZIP on `ccpatiodev2.primeview.com` + Hub Pull & Sync before shoppers see A1–A4 behavior.

---

## Phase A6 — `storefront-experience-layout-selector` (CERTIFIED · LAUNCH BLOCKER)

Give Mia a Hub **Layout Preview** where she can compare three real storefront customer-experience layouts on high-option Bravada products, interactively try finishes/fabrics/add-ons (including live Dekton gating), pick one global layout for the website, and auto-generate plain-English build directives for Hub sync + PrimeView (Yardi & John). Live theme/Elementor bind remains Track **B1**.

**Standalone executable copy:** `docs/plans/PHASE_A6_STOREFRONT_LAYOUT_SELECTOR.md`.

### Exact Scope / Allowed Files (complete)

**New**

- `src/server/ecommerce/storefront-layout-policy.ts`
- `src/app/embed/admin/master-catalog/ecommerce/StorefrontLayoutPreview.tsx`
- `tests/storefront-experience-layout-selector.test.ts`

**Update**

- `src/server/ecommerce/two-tab-portal.ts` — Catalog sub-tab `layout_preview`
- `src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx`
- `src/app/embed/admin/master-catalog/ecommerce/actions.ts` — get/set + preview bundle actions
- `src/server/ecommerce/woo-pull-feed.ts` — `_ccpatio_storefront_layout`
- `src/server/ecommerce/primeview-handoff-ssot.ts` + Partner handoff client
- `BUILD_PLAN.md` / `PROJECT_STATE.md` / `.cursor/phase.lock` / `.cursor/aar.json` / `docs/plans/PHASE_A6_STOREFRONT_LAYOUT_SELECTOR.md`

### Verification (complete · audit-gap cure re-cert)

1. `npx tsc --noEmit` — exit 0
2. `npx vitest run tests/storefront-experience-layout-selector.test.ts` — 10 passed (live partner handoff fields + guided Daybed Dekton co-visibility)
3. `npm run qa:lifecycle` — exit 0

**Audit gaps cured:** live `/partner/primeview-handoff` → `MasterCatalogClient` path now loads `buildPartnerStorefrontLayoutHandoff` via `getPartnerStorefrontLayoutHandoffAction` and renders `PartnerStorefrontLayoutHandoffPanel` (`sectionOrder`, `alwaysVisible`, `movesIntoStepsOrTabs`, `notesForPrimeView`); guided Daybed Fly Table co-shows Dekton on Step 4.

---

## Forward roadmap (do not execute until fresh lock)

| Phase | ID | Notes |
| --- | --- | --- |
| QA W1 | `storefront-qa-corrective-wave1` | **ACTIVE** · HOLD before Mia/B1 · executable spec `docs/plans/STOREFRONT_QA_CORRECTIVE_BUILD.md` |
| QA W2 | `storefront-qa-corrective-wave2` | SSOT depth & ops resilience (after W1) |
| QA W3 | `storefront-qa-corrective-wave3` | Minor UX & audit hygiene |
| B1 | PrimeView template normalization | External · launch blocker · binds the layout Mia chose in A6 · **blocked until QA W1 exit** |
| B2 | Catalog card title polish | Post-launch safe |

---

## Guardrails

- No `drizzle-kit push` / no destructive SQL
- No silent flips of `DOWNSTREAM_MUTATIONS` / `ORDER_PIPELINE_MODE` / `*_LEDGER_MODE` / `GHL_FACTORY_ORDERS`
- `/backoffice` remains QBO read-only + `rjg.cal@gmail.com` AAL2
- Do not reopen `mto-cutover-ringfence-and-clover-audit` or CDL Phases 5–6
- Plain English only in operator-facing and partner-facing copy (no `SSOT` / `ACF` / `JSON` / `API` / `payload` / `schema` / `GLB` / `USDZ` in UI or handoff text)

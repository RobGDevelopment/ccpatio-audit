# BUILD PLAN — hub-woo-buyer-options-ssot

| Field | Value |
| --- | --- |
| Phase ID | `singleton-axis-prune-and-repull` |
| Status | **CERTIFIED** (Phase A1 — prune leftover singleton Select Size on pull + surgical sync · tsc + vitest + qa:lifecycle exit 0) |
| Program | `hub-woo-buyer-options-ssot` (Track A: Hub + Shipping Plugin · Track B: PrimeView Theme/Elementor) |
| Binding truth | `FINAL_INTEGRATION_ROADMAP.md` (supreme) + `docs/WebsiteAudit/cc_patio_e_commerce_site_buyer_options_report.md` |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Prior certified (do not reopen) | `buyer-options-parity-matrix` (Phase A0) · `mto-cutover-ringfence-and-clover-audit` (MTO Phase 0) · `hub-woo-smart-guidance-subtitle-sync` · `catalog-first-paint-skeleton` · `sync-health-woo-finish-activity-ux` · `addon-exclusive-fee-lines-penny-ops` · `backoffice-yoy-proforma-hud` · `order-desk-price-floor-and-katana-3gate` · `woo-size-variation-grouping-and-parent-sync` (Phase O) · `shipping-plugin-will-call-and-hub-assurance` (Phase Q) · `hub-simulated-woo-order-proof-harness` (Phase P) |
| Current phase.lock | `singleton-axis-prune-and-repull` — explicit `allowed_files` only (`override_blast_cap`) |
| Target test | `npx vitest run tests/singleton-axis-prune-and-repull.test.ts tests/portal-addons-pillows-and-size-only-dropdowns.test.ts` · `npx tsc --noEmit` · `npm run qa:lifecycle` |
| Expected blast radius | 10 |

---

## Phase A0 — `buyer-options-parity-matrix` (CERTIFIED · read-only)

All 27 Online Products classified into 6 discrepancy classes with Track A/B owners. Fixture: `tests/buyer-options-parity-matrix.test.ts`. Zero Woo/DB/runtime mutations.

---

## Phase A1 — `singleton-axis-prune-and-repull` (this lock · LAUNCH BLOCKER)

Eliminate redundant single-option `Select Size` dropdowns on the 7 audited single-size products while preserving multi-option Size / Facing / Configuration (`count >= 2`).

### Exact Scope / Allowed Files

- `src/server/shipping/woo-shipping-plugin-zip.ts`
- `src/server/woocommerce/woo-catalog-sync.ts`
- `src/server/ecommerce/woo-pull-feed.ts`
- `src/server/ecommerce/website-families.ts`
- `tests/portal-addons-pillows-and-size-only-dropdowns.test.ts`
- `tests/singleton-axis-prune-and-repull.test.ts`
- plus lock / AAR / `BUILD_PLAN.md` / `PROJECT_STATE.md`

### Implementation rules

- Keep `resolveFeedVariationAxes` emitting variation axes **only** when distinct option count `>= 2`.
- Update Hub surgical sync payload **and** `ccpatio-hub-shipping` pull handler so any existing Woo attribute / leftover dropdown with `< 2` options (singleton `Select Size`) is actively **pruned/deleted** on pull/sync — not left orphaned.
- Preserve `Select Facing` (2 options on *Bravada Corner Chaise*) and `Select Configuration` (2 options on *Bravada Mini Loveseat*).

### Acceptance

- Re-pulling or syncing a single-size product leaves zero `Select Size` attribute/dropdown in Woo data.
- Multi-size products and 2-option Facing/Configuration selectors remain intact.

### Verification gate

1. `npx tsc --noEmit`
2. `npx vitest run tests/singleton-axis-prune-and-repull.test.ts tests/portal-addons-pillows-and-size-only-dropdowns.test.ts`
3. `npm run qa:lifecycle`

---

## Forward roadmap (do not execute in this lock)

| Phase | ID | Notes |
| --- | --- | --- |
| A2 | `top-addon-migration-to-hub-json` | Upfront-priced Hub add-ons; strip Quick-Dry |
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

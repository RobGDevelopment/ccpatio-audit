# BUILD PLAN — hub-woo-buyer-options-ssot

| Field | Value |
| --- | --- |
| Phase ID | `buyer-options-parity-matrix` |
| Status | **CERTIFIED** (Phase A0 — read-only parity audit & test fixture · tsc + vitest exit 0) |
| Program | `hub-woo-buyer-options-ssot` (Track A: Hub + Shipping Plugin · Track B: PrimeView Theme/Elementor) |
| Binding truth | `FINAL_INTEGRATION_ROADMAP.md` (supreme) + `docs/WebsiteAudit/cc_patio_e_commerce_site_buyer_options_report.md` |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Prior certified (do not reopen) | `mto-cutover-ringfence-and-clover-audit` (MTO Phase 0) · `hub-woo-smart-guidance-subtitle-sync` · `catalog-first-paint-skeleton` · `sync-health-woo-finish-activity-ux` · `addon-exclusive-fee-lines-penny-ops` · `backoffice-yoy-proforma-hud` · `order-desk-price-floor-and-katana-3gate` · `woo-size-variation-grouping-and-parent-sync` (Phase O) · `shipping-plugin-will-call-and-hub-assurance` (Phase Q) · `hub-simulated-woo-order-proof-harness` (Phase P) |
| Current phase.lock | `buyer-options-parity-matrix` — explicit `allowed_files` only (`override_blast_cap`) |
| Target test | `npx vitest run tests/buyer-options-parity-matrix.test.ts` · `npx tsc --noEmit` |
| Expected blast radius | 4 |

---

## Phase A0 — `buyer-options-parity-matrix` (this lock · LAUNCH BLOCKER · READ-ONLY)

Cross-reference all **27 Online Products** in the WebsiteAudit buyer-options report (including catalog-visible but unclicked **Brooklyn Transitional Double Chaise** and **Ocean Single Chaise Lounge**) against Hub `launch_phase=phase_1` family keys so every discrepancy has an exact Track A or Track B owner.

### Six discrepancy classes (must classify every catalog row)

1. **fabric_color_swatches** — tier radios only; no interactive fabric/leather color pick (A4 + B1)
2. **unpriced_top_addons** — top add-on checkboxes hide `$` until checked (A2)
3. **conflicting_dekton** — drifted palettes / required when Fly Table unchecked (A3 + B1)
4. **fabric_vs_cushion_labels** — Fabric vs Cushion naming + section order (A4 + B1)
5. **optional_addons_quickdry** — inconsistent Optional Add-Ons + retired Quick-Dry (A2)
6. **singleton_size_and_copy** — single-option Select Size + copy/routing glitches (A1 + B1/B2)

### Implementation rules

- Zero WooCommerce writes, zero DB mutations, zero runtime app code edits.
- `src/server/ecommerce/**` is read-only inspection only.
- Fixture lives in `tests/buyer-options-parity-matrix.test.ts`.

### Acceptance

- All 27 Online Products accounted for with zero unclassified gaps.
- Each discrepancy class has Track A and/or Track B ownership.

---

## Forward roadmap (do not execute in this lock)

| Phase | ID | Notes |
| --- | --- | --- |
| A1 | `singleton-axis-prune-and-repull` | Prune singleton Select Size |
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

---

## Allowed files

See `.cursor/phase.lock` `allowed_files`.

---

## Verification gate

1. `npx tsc --noEmit`
2. `npx vitest run tests/buyer-options-parity-matrix.test.ts`

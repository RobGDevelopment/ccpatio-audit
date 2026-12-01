# BUILD PLAN — catalog-phase1-launch-filter-and-toggle

| Field | Value |
| --- | --- |
| Phase ID | `catalog-phase1-launch-filter-and-toggle` |
| Status | **CERTIFIED** — Mia 23-family seed · `qa:lifecycle` exit 0 · QCA `CERTIFIED` |
| Binding truth | `FINAL_INTEGRATION_ROADMAP.md` (overrides legacy bans); blueprint where roadmap is silent |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Current phase.lock | `catalog-phase1-launch-filter-and-toggle` — explicit `allowed_files` only; `base_ref: HEAD` |
| Target test | `npx vitest run tests/catalog-phase1-launch-filter-and-toggle.test.ts tests/measurement-aware-sku-normalizer.test.ts tests/metal-white-ux-undo-log-and-restore.test.ts` |
| Expected blast radius | 15 |

---

## Intent

Mia's Initial Products Launch workflow on Catalog → Products:

1. **Persisted `launch_phase`** on `ecommerce_listings` (`phase_1` | `later`, default `later`) seeded from **Mia's exact 23 launch families** (all size / single-double / L-R variants via `websiteFamilyKeyFor`).
2. **Phase 1 Only / All Phases** filter toggle (default Phase 1 Only) with live counts.
3. **1-click Phase 1 / Later Phase** row pill (`data-testid="toggle-phase1-{sku}"`) with `portal_audit_log` before/after undo.
4. Batch Woo certified push respects Phase 1 scope; Sync This Item works on any visible row.

### Mia's 23 families

Bravada Club Chair · Bravada Swivel · Bravada Sofa · Bravada Armless Sofa · Bravada Corner Sofa · Bravada Corner Chaise · Ocean Club Chair · Ocean Swivel Chair · Ocean Sofa · Ocean Mini Loveseat · Ocean Loveseat · Bravada Daybed · Bravada Round Daybed · Ocean Chaise Lounge (Single & Double) · Bravada Chaise Lounge (Single & Double) · Ocean Ottoman · Bravada Ottoman · Ocean Coffee Table · Bravada Coffee Table · T Table · Fly Table · Lido Umbrella · Cantilever Umbrella.

Watch: Daybed vs Round Daybed; Single/Double chaise; T/Fly table + umbrella size variants must all appear under Phase 1 Only.

---

## Data Protection Charter (mandatory)

1. **No `drizzle-kit push`**. Additive migration `0077_ecommerce_listing_launch_phase.sql` only.
2. **No silent flips** of `DOWNSTREAM_MUTATIONS`, `*_LEDGER_MODE`, or GHL e-com sync mode.
3. **Preserve Hub SSOT** (FIN-* SKUs, Katana, pricing floors e.g. `FIN-BRV-ARM-SOF-72X34`, freight, finishes). Seed never mutates prices, copy, add-ons, or `mia_approved`.
4. Every 1-click Phase 1 assignment/removal writes granular `before`/`after` to `portal_audit_log`.

---

## Certification gate

1. Phase `target_test` exit 0  
2. `npx tsc --noEmit`  
3. `npm run lint`  
4. Apply `0077` + Mia 23-family seed against `POSTGRES_URL`  
5. `npm run qa:lifecycle` exit 0  
6. `node .cursor/skills/qca/scripts/qca.mjs` → JSON `verdict: CERTIFIED`

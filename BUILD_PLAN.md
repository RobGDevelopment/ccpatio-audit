# BUILD_PLAN — `catalog-dims-pills-ssot-and-mia-resolution`

**Base:** `HEAD` (dirty allowed)  
**Mode:** edit (Track 2 locked)  
**Blast cap override:** true  
**Expected blast radius:** 25 (QCA excludes `.cursor/aar.json`; `tolerance: 0`)  
**Target test:** `npx vitest run tests/catalog-dims-pills-and-mia-resolution.test.ts`

## Intent

Clean storefront titles via a true product/finish SSOT (`resolveProductSSOT` / `resolveFinishSSOT`), additive archetype build dims with diameter↔radius + unit packaging tare (never double-count the 45 lb LTL pallet tare), interactive quick-edit pills + 3-state Mia Approved, and a `Needs Mia Resolution` conflict queue — while preserving Mia/Rob operator edits, scrubbing recording test notes, two-way syncing legacy FGC text dims, auditing all 27 photoshoot swatches against the 32 finish assets, and never regressing the CERTIFIED `woo-shipping-bridge-and-taxjar` baseline.

## Allowed paths (phase.lock)

`.cursor/phase.lock`, `.cursor/session-stamp.json`, `.cursor/aar.json`, `BUILD_PLAN.md`, `package.json`, `drizzle/`, `scripts/`, `src/db/`, `src/app/`, `src/components/`, `src/lib/`, `src/server/`, `tests/`, `e2e/`

## Live production guardrails

| Guard | Rule |
|-------|------|
| Backup first | `npm run catalog:backup-live` → non-empty JSON under `C:\Workspace\ccpatio-media-staging\backups\` before any DB write |
| Mia / Rob edits | Seed prior mixed-case `product_name` into `storefront_display_title` + `operator_locked_fields`; never TitleCase operator copy; COALESCE empty unlocked fields only |
| Recording scrub | Strip `"SELECTED VIA THE DROPDOWNS"` / `"slated for E-Commerce now"` from titles/descriptions (esp. `FIN-BRV-OTT-22X42`) |
| Unit vs pallet tare | `build-dims` unit carton tare `max(8, round(net*0.12))` only; `woo-checkout-quote` keeps 45 lb **per pallet** — never both on one unit |
| FGC two-way | Hydrate numeric build dims from legacy FGC text; on UI save mirror formatted strings back to `length`/`depth`/`height`/`sit_height`/`arm_height`/`weight` |
| 27 photoshoot | Every matched intake SKU serves real 2048/512 `?v=sha8` photo; unbound/ambiguous → `mia_resolution_items` |
| Outbound locks | Leave `DOWNSTREAM_MUTATIONS=false` and all `*_LEDGER_MODE=log` untouched |
| Schema | Additive / non-destructive only; isolated `QA-TEST-*` fixtures |
| Env | Do not modify `.env*`; `package.json` scripts aliases only (no new deps) |
| Non-regression | Both `tests/woo-shipping-bridge-and-taxjar.test.ts` and target catalog vitest must PASS before `qa:lifecycle` |

## Workstreams

### 0. Backup + additive schema + npm scripts

**Files:** `scripts/ops/backup-live-catalog-state.ts`, `src/server/db/migrations/0064_catalog_dims_ssot_and_mia_resolution.sql`, `src/server/db/schema.ts`, `package.json`

- Dump FGC, listings, ship profiles, finishes/assets, finish_intake, sku_aliases, sku_mappings → media-staging backups.
- Additive columns: `storefront_display_title`, `operator_locked_fields`, archetype/geometry, build numerics, `freight_auto_derived`, `mia_resolution_items`.
- Scripts: `catalog:backup-live`, `catalog:hydrate-missing`.

### 1. Title SSOT + clean family titles

**Files:** `src/server/ecommerce/catalog-ssot.ts`, `title-clean.ts`, `portal-readiness.ts`, `actions.ts`, portal UI, showroom, primeview-handoff

- Verbatim operator titles; clean family titles + config pills; sibling apply checkbox; never overwrite workbook `product_name` uniqueness key with display casing.

### 2. Build dims + hydrate + propagation

**Files:** `build-dims.ts`, hydrate script, drawer/API, `woo-checkout-quote.ts` (consume ship weight only; pallet tare stays in palletizer)

- Drawer hydrate merge FGC→ship→logistics; diameter↔radius; crate auto-derive; strip `table_top` from non-tables; full-stack dim propagation.

### 3. Families + Needs Mia Resolution

**Files:** `katana-ssot-bridge.ts`, `mia-resolution.ts`, portal header/filters, resolution cards

- Kill bogus `-LS/-RS` on non-sectionals; 1:1 FIN↔Katana variations; conflict queue with atomic resolve + `sku_aliases`.

### 4. High-res media overwrite

- 27 intake vs 32 assets audit; `overwrite_legacy_media`; amber Legacy Media pill.

### 5. Interactive pills + 3-state Mia Approved + New Product

- Quick-edit modals; slate/amber/green approve gate; `+ New Storefront Product`; Tab3 view toggles.

### 6. Tab1 / Tab4 UX cleanup

- Remove Mode B grid collision + Tab4 photoshoot box; dark CTAs; Tab2 pattern/vendor polish.

### 7. Verification

1. Backup non-empty → migration → hydrate dry-run → `--apply`.
2. `npx vitest run tests/woo-shipping-bridge-and-taxjar.test.ts` → PASS.
3. `npx vitest run tests/catalog-dims-pills-and-mia-resolution.test.ts` → PASS.
4. `npm run qa:lifecycle` → `exit_code: 0`.
5. Sync blast (`tolerance: 0`, exclude aar) → `emit.mjs` + `qca.mjs` → **CERTIFIED**; report hydrated vs Needs Mia Resolution counts.

## Acceptance criteria

- Operator titles persist verbatim across Tab3, Drawer, Tab4, showroom, PrimeView handoff.
- Clean family titles + config pills; zero bogus LS/RS on daybeds/pools/tables/ottomans/Kindle.
- Unit packaging tare never adds 45 lb per SKU; LTL pallet tare remains 45 lb per pallet.
- FGC legacy text dims stay in sync with numeric build dims.
- All 27 photoshoot finishes either overwrite legacy tiles or sit in Mia Resolution.
- Zero `bg-white` portal CTAs; Tab1 Mode B collision gone.
- Shipping/TaxJar vitest + catalog vitest + `qa:lifecycle` all green; QCA CERTIFIED.

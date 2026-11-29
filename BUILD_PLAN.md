# BUILD_PLAN — `roster-single-pass-titles-and-intake-sync`

**Base:** `HEAD` (`3fed9ef`)  
**Mode:** edit (Track 2 locked)  
**Blast cap override:** true  
**Expected blast radius:** synced to exact tracked dirty/new count before QCA (excludes `.cursor/aar.json`, `tolerance: 0`)  
**Target test:** `npx vitest run tests/roster-single-pass-titles-and-intake-sync.test.ts`

## Intent

Strike G eliminates the cold-load roster bottleneck and false `"0 items match this filter"` flash on `/embed/admin/master-catalog`, scrubs remaining mixed ALL-CAPS factory titles, backfills missing build/crate dimensions on Mia-approved and active listings, and reconciles `finish_intake` labels/SKUs/URLs with `ecommerce_finish_assets`.

## Allowed paths (phase.lock)

`.cursor/phase.lock`, `.cursor/session-stamp.json`, `.cursor/aar.json`, `BUILD_PLAN.md`, `scripts/`, `src/app/`, `src/server/`, `tests/`

## Live production guardrails

| Guard | Rule |
|-------|------|
| Env / deps | Do **not** edit `.env*` or `package.json`; leave `DOWNSTREAM_MUTATIONS=false` and all `*_LEDGER_MODE=log` untouched |
| SQL | Zero `DROP` or `TRUNCATE` SQL |
| Scripts | Every script under `scripts/ops/` calls `await closeDb()` in `finally` and `process.exit(0)` (or `1` on error) |
| BOM-free JSON | Write `.cursor/phase.lock` and `.cursor/session-stamp.json` via Node `fs.writeFileSync(..., "utf8")` |

## Workstreams

1. **WS1 — Single-Pass `<1.5s` Roster Load & Empty-State Loading Guard:**
   - `src/app/embed/admin/master-catalog/actions.ts`: add `getInitialEcommerceBundleAction(phase2Filter, embedToken)` calling `getEcommerceRoster` **once**, `sku_mappings` **once**, and `channel_sync` **once**, deriving `{ roster, liveListings, phase2Listings }` in memory.
   - `src/app/embed/admin/master-catalog/MasterCatalogClient.tsx`: initialize `ecommerceLoading` to `true`, fire `getInitialEcommerceBundleAction` once on mount with a `20_000ms` timeout, remove the duplicate `activeTab === "live"` mount `useEffect`, and use `getInitialEcommerceBundleAction` in `refresh3dListings`.
   - `src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx` & `WebsiteFamilyCards.tsx`: check `listingsError` and `listingsLoading && listings.length === 0` **first** before rendering `WebsiteFamilyCards` or `"0 items match this filter"` / `"No website families match this filter."` / `"Products (0)"`; skip redundant mount `loadAssets()`, `refreshIntake()`, `loadMiaResolutionCount()`, `loadArchivedProducts()`, and defer `sync`-tab fetches until `tab === "sync"`.
2. **WS2 — Mixed ALL-CAPS Title Cleanup, Build-Dim Backfill & `finish_intake` Label Parity:**
   - `src/server/ecommerce/title-clean.ts`: export `hasAllCapsFactoryWords(raw)`, update `isLikelyOperatorCustomTitle`, enhance `w/NO ARMS`, `w/BASE`, `w/<x>`, and parenthetical `titleCase`.
   - `scripts/ops/remediate-mixed-caps-dims-and-intake-labels.ts`: idempotent `--dry-run` / `--apply` script to scrub all unlocked/mis-locked ALL-CAPS factory `storefront_display_title` values, backfill missing build & crate dims on Mia-approved & active listings, and sync all 27 `finish_intake` labels/SKUs/URLs/hashes.
3. **WS3 — Verification & QCA:**
   - Apply remediation live, benchmark `getInitialEcommerceBundleAction`, add `tests/roster-single-pass-titles-and-intake-sync.test.ts`, run Strike E/F/G + title/catalog Vitest suites + `tsc --noEmit` + `lint` + `qa:phase1-build`, sync `.cursor/phase.lock` + `.cursor/session-stamp.json`, and certify via `emit.mjs` + `qca.mjs`.

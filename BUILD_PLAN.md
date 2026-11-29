# BUILD_PLAN — `portal-instant-boot-clean-swatches-and-ecom-filter`

**Base:** `HEAD` (`82f918a`)  
**Mode:** edit (Track 2 locked)  
**Blast cap override:** true  
**Expected blast radius:** synced to exact tracked dirty/new count before QCA (excludes `.cursor/aar.json`, `tolerance: 0`)  
**Target test:** `npx vitest run tests/portal-instant-boot-clean-swatches-and-ecom-filter.test.ts`

## Intent

Eliminate the 4 live production regressions exposed on `hub.ccpatio.com`:
1. **P0 Instant `<500ms` E-Commerce Portal Boot:** Remove the blocking `getExecutiveStackHealthAction()` Woo probe and DDL/seed writes from `MasterCatalogPage` SSR, bump DB pool headroom (`max: 8`), thread `embedToken` across all SSR + client hydration calls, add `fast: true` (`4_000ms` `/products?per_page=1`) mode to `testWooConnection`, and guarantee `MasterCatalogClient` never hangs on `"Loading E-Commerce Portal…"`.
2. **P0 Clean 32 Swatch Pixels & True Canvas White:** Extend `swatch-pollution-detect.ts` with 4-edge border/sliver & dark-fabric inset ring detection; run `scripts/ops/remediate-swatch-borders-and-canvas-white.ts` to crop clean interior 2048px/512px textures from raw `HighRezImages/Fabrics/` masters (eliminating baked crop boxes on `FAB-CAN-BLA`, `FAB-CAN-NAV`, `FAB-CRU-ASH`, `FAB-HER-PAP`, `FAB-SHE-LIN`, `FAB-DUM-STU`, `FAB-RIT-NEC`, eliminating `FAB-CAB-CLA` right-edge white studio sliver, and replacing `FAB-CAN-WHI` chunky basketweave with smooth Sunbrella Canvas White `5453-0000` `PV205061.JPG`), syncing both `ecommerce_finish_assets` and `finish_intake`; format Lightbox provenance cleanly without `"Showroom: studio_photo"`.
3. **P1 Strict Showroom E-Commerce Website Filter:** Tighten `ecommerceCertified` in `resolveInventoryMedia` / `loadInventoryMediaContext` to strictly the 32 canonical finishes, Mia-approved listings (`miaApproved === true`), and active storefront addons (never legacy 56 showroom fabrics), and enforce strict client + server filtering and dynamic tab badge counts in `/embed/showroom`.
4. **P1 Fast Bulk Katana Snapshot Upsert & Zero `50000ms` Timeout Banner:** Batch `upsertSnapshotRows` in 400-row multi-row upserts targeting `(variant_id, COALESCE(location_id, -1))`, replace timeout error banners with a calm `"Syncing live Katana stock in background…"` pill + 6s snapshot polling in `SalesStockView`, sanitize timeout strings in `sanitizeShowroomSyncWarning`, and add `src/app/embed/showroom/loading.tsx`.

## Allowed paths (phase.lock)

`.cursor/phase.lock`, `.cursor/session-stamp.json`, `.cursor/aar.json`, `BUILD_PLAN.md`, `scripts/`, `src/app/`, `src/components/`, `src/lib/`, `src/server/`, `tests/`, `e2e/`

## Live production guardrails

| Guard | Rule |
|-------|------|
| Env / deps | Do **not** edit `.env*` or `package.json`; leave `DOWNSTREAM_MUTATIONS=false` and all `*_LEDGER_MODE=log` untouched |
| SQL | Zero `DROP` or `TRUNCATE` SQL |
| Scripts | Every script under `scripts/ops/` calls `await closeDb()` in `finally` and `process.exit(0)` (or `1` on error) |
| BOM-free JSON | Write `.cursor/phase.lock` and `.cursor/session-stamp.json` via Node `fs.writeFileSync(..., "utf8")` |

## Workstreams

1. **WS1 — Instant `<500ms` E-Commerce Portal Boot:** `src/server/db/client.ts`, `src/server/woocommerce/woo-catalog-sync.ts`, `src/server/ecommerce/finish-intake.ts`, `src/app/embed/admin/master-catalog/page.tsx`, `actions.ts`, `MasterCatalogClient.tsx`, `ecommerce/EcommerceCertificationPortal.tsx`, `ecommerce/ExecutiveStackHealthStrip.tsx`.
2. **WS2 — Clean Swatch Pixels, `Cabana Classic` Edge Fix, True `Canvas White` & Clean Provenance:** `scripts/ops/lib/swatch-pollution-detect.ts`, `scripts/ops/remediate-swatch-borders-and-canvas-white.ts`, `src/app/embed/admin/master-catalog/ecommerce/FullResImageLightbox.tsx`, `src/app/showroom/stock/InventoryCard.tsx`.
3. **WS3 — Strict Showroom E-Commerce Filter & Dynamic Tab Counts:** `src/server/showroom/resolve-inventory-media.ts`, `src/server/showroom/load-inventory-media-context.ts`, `src/server/showroom/stock.ts`, `src/app/showroom/stock/SalesStockView.tsx`, `src/app/embed/showroom/page.tsx`.
4. **WS4 — Fast Bulk Katana Upsert, Calm Background Poll & Showroom `loading.tsx`:** `src/server/stock/showroom-snapshot.ts`, `src/server/stock/hub-sync-freshness.ts`, `src/app/showroom/stock/SalesStockView.tsx`, `src/app/showroom/stock/LiveStockView.tsx`, `src/app/embed/showroom/loading.tsx`.
5. **WS5 — Verification & Certification:** Run `remediate-swatch-borders-and-canvas-white.ts --apply`, benchmark SSR loaders, pass `tests/portal-instant-boot-clean-swatches-and-ecom-filter.test.ts` + prior regression suites, run `qa:lifecycle` (or Docker-free fallback), and certify via `emit.mjs` + `qca.mjs`.

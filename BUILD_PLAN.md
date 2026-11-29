# BUILD_PLAN — `inventory-sql-fix-media-studio-and-tooltip-polish`

**Base:** `HEAD` (`d303917`)  
**Mode:** edit (Track 2 locked)  
**Blast cap override:** true  
**Expected blast radius:** synced to exact tracked dirty/new count before QCA (excludes `.cursor/aar.json`, `tolerance: 0`)  
**Target test:** `npx vitest run tests/inventory-sql-fix-media-studio-and-tooltip-polish.test.ts`

## Intent

Strike I resolves the `Current Inventory` `upsertSnapshotRows` raw SQL crash and clears the poisoned `katana_sync_meta.last_error` dump, hardens `sanitizeShowroomSyncWarning` so SQL/stack traces never render in showroom views, wires and promotes the `+ Stage Media / 3D` button and `3D & Gallery Studio` upload dropzones with `0ms` freight seeding in `PortalProductDrawer`, fixes `ActionGuideTooltip` hover noise / double-open / right-edge clipping via `?`-only triggers and `position: fixed` viewport clamping, and cleans up unit-suffixed / missing Mia-approved dimensions & weights plus HTML `<p>` copy and plain-English add-on labels.

## Allowed paths (phase.lock)

`.cursor/phase.lock`, `.cursor/session-stamp.json`, `.cursor/aar.json`, `BUILD_PLAN.md`, `scripts/`, `src/app/`, `src/components/`, `src/lib/`, `src/server/`, `tests/`

## Live production guardrails

| Guard | Rule |
|-------|------|
| Env / deps | Do **not** edit `.env*` or `package.json`; leave `DOWNSTREAM_MUTATIONS=false` and all `*_LEDGER_MODE=log` untouched |
| SQL | Zero `DROP` or `TRUNCATE` SQL |
| DB scripts | Always call `await closeDb()` and `process.exit(0)` |
| BOM-free JSON | Write `.cursor/phase.lock` and `.cursor/session-stamp.json` via Node `fs.writeFileSync(..., "utf8")` |

## Workstreams

1. **WS1 — Fix `Current Inventory` Raw SQL Crash (`upsertSnapshotRows`) & Sanitize `katana_sync_meta.last_error`:**
   - `src/server/stock/showroom-snapshot.ts`: normalize `location_id` to `row.locationId ?? 0`, deduplicate by `${row.variantId}:${row.locationId ?? 0}`, use Drizzle typed `db.insert(katana_showroom_snapshot).values(...).onConflictDoUpdate(...)` in `250`-row chunks (`SNAPSHOT_UPSERT_CHUNK_SIZE = 250`), sanitize DB errors via `sanitizeSyncMetaError`, sanitize `readShowroomSnapshotFromHub()` error, and ensure `katana_showroom_snapshot_variant_loc_plain_uidx` in `ensureShowroomSnapshotTables()`.
   - `src/server/stock/hub-sync-freshness.ts` & `src/app/showroom/stock/LiveStockView.tsx`: reject raw SQL / stack dumps (`Failed query:`, `INSERT INTO`, `SELECT `, `PostgresError`, `DrizzleQueryError`, `$1, $2`, length `> 220`) in `sanitizeShowroomSyncWarning` and pass all `LiveStockView` errors through it.
   - `tests/portal-instant-boot-clean-swatches-and-ecom-filter.test.ts`: update superseded Strike F chunk/raw-SQL assertion to match Drizzle typed `250`-row `onConflictDoUpdate`.
2. **WS2 — Wire `+ Stage Media / 3D`, `0ms` Freight Seeding & Prominent `3D & Gallery Studio` Upload Dropzones:**
   - `src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx`: stop propagation and use crisp Metal-White interactive styling on `Model3dCell`.
   - `src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx`: confirm `<Model3dCell>` calls `onOpenProductEdit(row, "media")` and add descriptive `title` on `Approved · Missing (N)`.
   - `src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx`: export and use `seedFreightFromListing` at `0ms` across `buildSeedDetail`, `useState`, and SKU-change resets; scroll `mediaRef` with `{ behavior: "smooth", block: "start" }` on open and after hydration; promote `Upload Product Photo (JPG/PNG/WebP)`, `Upload 3D Model (.GLB)`, and `Upload iOS AR (.USDZ)` into a 3-column dashed Metal-White grid near the top of `3D & Gallery Studio`.
3. **WS3 — Fix `ActionGuideTooltip` Clipping, Hover Noise & Double-Open (`src/components/ui/ActionGuideTooltip.tsx`):**
   - Trigger hover/focus/click strictly on `<button data-testid="action-guide-trigger">` (`?` badge) + popover; broadcast `"ccpatio:tooltip-open"` custom window event so only one tooltip is ever open; render `position: fixed` (`z-[100]`) popover clamped via `computeClampedTooltipPosition`, closing on `scroll`/`resize`/`Escape`/outside click.
4. **WS4 — Unit-Suffix Resilience, Live Repair Script & Copy / Add-On Label Polish:**
   - `src/server/ecommerce/portal-readiness.ts`: make `freightDimsBadge` resilient to trailing unit suffixes (`"`, `″`, `in`, `lbs`, `lb`).
   - `src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx`: strip `<p>` wrapper tags via `cleanDescriptionHtmlForEditor`, replace `"Directive / Upgrade"` with `"Order Note (No Katana SKU)"`, and add plain-English `title` hints on the badge and `Custom +$` input.
   - `scripts/ops/repair-showroom-snapshot-and-mini-loveseats.ts`: normalize `location_id IS NULL` -> `0`, create `katana_showroom_snapshot_variant_loc_plain_uidx`, clear `katana_sync_meta.last_error`, execute real `upsertSnapshotRows` round-trip proof, and backfill/normalize Mia-approved crate weights & unit suffixes (`FIN-BRV-MIN-LOV-48X34*` + any other Mia-approved rows).
5. **WS5 — Verification, Build & QCA:**
   - Run `scripts/ops/repair-showroom-snapshot-and-mini-loveseats.ts --apply`, add `tests/inventory-sql-fix-media-studio-and-tooltip-polish.test.ts`, run all target & regression Vitest suites + `tsc --noEmit` + `lint` + `qa:phase1-build`, sync `.cursor/phase.lock` + `.cursor/session-stamp.json`, and certify via `emit.mjs` + `qca.mjs`.

# BUILD_PLAN — `katana-matcher-media-and-sunbrella-remediation`

**Base:** `HEAD` (dirty allowed)  
**Mode:** edit (Track 2 locked)  
**Blast cap override:** true  
**Expected blast radius:** 26 (synced to exact tracked dirty/new count before QCA; excludes `.cursor/aar.json`, `tolerance: 0`)  
**Target test:** `npx vitest run tests/katana-matcher-media-and-sunbrella-remediation.test.ts`

## Intent

Establish additive Katana explicit-match & Storefront Add-On schema (`0066`), build a universal searchable **Katana Matched Item** dropdown (`KatanaMatchPicker`) across Products and Finishes with Priority-0 resolution in Live Stock and `sku-resolver.ts`, remediate scrambled Sunbrella display names and broken Lightbox/thumbnail media, and fix `Needs Review`, ALL-CAPS/`[FIN-...]` titles, throw-pillow profiles, crate/copy readiness pills, drawer scroll/labels, and certified swatch re-cropping.

## Allowed paths (phase.lock)

`.cursor/phase.lock`, `.cursor/session-stamp.json`, `.cursor/aar.json`, `BUILD_PLAN.md`, `drizzle/`, `supabase/`, `scripts/`, `src/app/`, `src/components/`, `src/lib/`, `src/server/`, `tests/`

## Live production guardrails

| Guard | Rule |
|-------|------|
| Env / deps | Do **not** edit `.env*` or `package.json`; leave `DOWNSTREAM_MUTATIONS=false` and all `*_LEDGER_MODE=log` untouched |
| Schema | Additive only (`0066_katana_explicit_match_and_storefront_addons.sql`); never `drizzle-kit push`, drop, or wipe hub data |
| Downstream | No live Katana/Woo order mutations; storefront/Hub metadata & local media remediation only |
| Non-regression | Prior `resolve-inventory-media`, `woo-sku-resolver`, `woo-sku-resolver-pglite`, `ultraleather-32-and-woo-var-parity`, `contrast-media-audit-remediation`, `metal-white-ux-undo-log-and-restore`, `catalog-dims-pills-and-mia-resolution` vitests must stay green |

## Workstreams

### WS1 — Additive Schema (`0066`) + Universal Searchable "Katana Matched Item" Dropdown
1. `0066_katana_explicit_match_and_storefront_addons.sql` + `src/server/db/schema.ts` + `scripts/ops/apply-katana-matcher-and-addons-migration.ts`: add `katana_matched_sku`, `katana_matched_name`, `katana_match_locked`, `katana_matched_at`, `katana_matched_by` on `sku_mappings`; create `ecommerce_storefront_addons` and seed 6 Day-1 Add-Ons; add `assigned_addons` on `ecommerce_listings`.
2. `src/server/ecommerce/katana-match-ranking.ts` + `GET /api/ecommerce/katana-candidates` + `saveKatanaExplicitMatchAction` (with `portal_audit_log` undo) + reusable `KatanaMatchPicker.tsx` wired into `PortalProductDrawer.tsx`, `Products` table, and `Finishes` tab rows.
3. Priority-0 explicit match (`katana_variant_id` + `katana_matched_sku`) in `load-inventory-media-context.ts`, `resolve-inventory-media.ts`, and `sku-resolver.ts`.

### WS2 — Sunbrella Display Names, Provenance, Lightbox Fallback & Product Thumbnails
1. `scripts/ops/remediate-sunbrella-names-and-broken-media.ts` (`--dry-run` / `--apply`): audit all 32 canonical finishes against `ECOMMERCE_32_FINISHES`, `finish_intake`, `storage.objects`, and local staging; restore canonical display names, clean `source_filename`, `?v=<sha8>` URLs, and run live HTTP checks.
2. Harden `FullResImageLightbox.tsx` (`fullResUrl` → `thumbUrl` fallback, `?v=<sha8>`, pixel resolution badge, clean provenance without `"unknown"`).
3. Add `40×40` clickable product thumbnails on `Products` table + visual gallery thumbnails in `PortalProductDrawer.tsx` opening `FullResImageLightbox`.

### WS3 — Catalog, `Needs Review`, Readiness, Pillow & Studio UX Fixes
1. `MiaResolutionCards.tsx` + `actions.ts` + SSR seeding: `titleA`/`titleB` per option card, same-SKU (`skuA === skuB`) price resolution, `0ms` initial render.
2. Scrub ALL-CAPS / `[FIN-...]` titles via `deriveStorefrontDisplayTitle` (`title-clean.ts`) and set throw pillows to `"Cushion Fabric Only"` + parcel shipping weights.
3. Honest `Copy & Price` pill (`Copy & Price ✓` vs `Price ✓ · Add Copy`) and hydrate `catalog_ship_profiles` in `getEcommerceRoster` for true `102/102` Crate Readiness.
4. `PortalProductDrawer.tsx` scroll-top reset and human Material Slot labels (`Frame Powder Coat`, `Cushion Fabric`, `Tabletop Stone (Dekton)`, `Accent / Welt`); unlock re-cropping & metadata editing on certified swatches in `IntakeMediaStudio.tsx` + `apply-intake-crop.ts`.

### WS4 — Verification
1. Apply `0066` migration and run `remediate-sunbrella-names-and-broken-media.ts --apply`.
2. Write and pass `tests/katana-matcher-media-and-sunbrella-remediation.test.ts` + non-regression Vitests.
3. Free port 3000 → `npm run qa:lifecycle` → `exit_code: 0`.
4. Sync `expected_blast_radius`, run `emit.mjs` + `qca.mjs` → `CERTIFIED` (`audit_exit: 0`).

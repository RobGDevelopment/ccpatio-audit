# BUILD_PLAN — `mia-addons-woo-waf-and-db-stability`

**Base:** `HEAD` (dirty allowed)  
**Mode:** edit (Track 2 locked)  
**Blast cap override:** true  
**Expected blast radius:** 24 (synced to exact tracked dirty/new count before QCA; excludes `.cursor/aar.json`, `tolerance: 0`)  
**Target test:** `npx vitest run tests/mia-addons-woo-waf-and-db-stability.test.ts`

## Intent

Ship Mia's 1-Click Editable Storefront Add-Ons (`Finishes -> Storefront Add-Ons` + `PortalProductDrawer`), end-to-end WooCommerce dynamic cart pricing (`ccpatio-hub-shipping.zip` `v1.4.0`) and Katana Sales Order add-on expansion, PrimeView `HTTP 403` WAF fix with HTTPS query fallback, Supabase Pro Storage `HTTP 200` verification (`32/32`) with immutable caching, shared-SKU splitting (`FIN-TJM-CHA`, `FIN-KIN-MIS`, `FIN-TJM-MIS`, `FIN-WFT-FLY-BST-18X18`, etc.), and additive DB RLS/stability hardening (`0067`).

## Allowed paths (phase.lock)

`.cursor/phase.lock`, `.cursor/session-stamp.json`, `.cursor/aar.json`, `BUILD_PLAN.md`, `scripts/`, `src/app/`, `src/components/`, `src/lib/`, `src/server/`, `tests/`

## Live production guardrails

| Guard | Rule |
|-------|------|
| Env / deps | Do **not** edit `.env*` or `package.json`; leave `DOWNSTREAM_MUTATIONS=false` and all `*_LEDGER_MODE=log` untouched |
| Schema | Additive & idempotent only (`0067_db_rls_snapshot_dedupe_and_addon_int4.sql`); never `drizzle-kit push`, `DROP`, or `TRUNCATE` |
| Downstream | No live Katana/Woo financial order mutations; storefront/Hub metadata, Add-Ons, and Storage repair only |
| Non-regression | Prior `katana-matcher-media-and-sunbrella-remediation`, `ultraleather-32-and-woo-var-parity`, `woo-chunked-variable-sync-and-zip-v13`, `launch-p0-data-ghl-katana-remediation`, and `woo-sku-resolver` suites must stay green |

## Workstreams

### WS1 — Post-Pro Storage `HTTP 200` Repair, Shared-SKU Split, Add-On `sku_mappings` Sync & DB Hardening (`0067`)
1. `0067_db_rls_snapshot_dedupe_and_addon_int4.sql` + `src/server/db/schema.ts`: convert `ecommerce_storefront_addons.katana_variant_id` to `integer` (`int4`), deduplicate `katana_showroom_snapshot` + create `katana_showroom_snapshot_variant_loc_uidx`, seed `FAB-MID-STO -> FAB-MIDORI-STONE` & `FAB-SOL-SEA -> FAB-SOLANA-SEAGULL`, and enable RLS on 16 sensitive `public` tables.
2. `src/server/stock/showroom-snapshot.ts`: prune expired `freight_rate_cache` (>7d) and processed `incoming_webhooks` (>60d) after sync; `src/lib/supabase-storage.ts`: add `cacheControl: "31536000"`.
3. `scripts/ops/apply-0067-and-verify-pro-storage.ts` (`--dry-run` / `--apply`): apply `0067`, sync all 6 Add-Ons to `sku_mappings`, split shared base SKUs onto unique canonical SKUs (updating `ecommerce_listings`, `sku_mappings`, `finished_goods_catalog`, `catalog_ship_profiles`, `mia_resolution_items`), seed archetype-smart `assigned_addons`, verify `32/32` Pro Storage `HTTP 200` images, and probe `ccpatiodev2.primeview.com`.

### WS2 — Mia's 1-Click Editable Storefront Add-Ons UI
1. `src/server/ecommerce/storefront-addons.ts`, `actions.ts`, `portal-audit-log.ts`: `listStorefrontAddonsAction`, `saveStorefrontAddonAction` (with `sku_mappings` sync), `applyAddonToArchetypeProductsAction`, plus `listingId`-targeted `getPortalProductDetail`, `savePortalProductDetail`, and `toggleMiaApproval` with undoable audit snapshots.
2. `EcommerceCertificationPortal.tsx` + `PortalProductDrawer.tsx` + SSR hydration (`page.tsx`, `MasterCatalogClient.tsx`): interactive Metal-White Add-Ons editor, `+ New Add-On`, `KatanaMatchPicker` (`targetKind="addon"`), `Add-Ons (N)` product pills, 1-click preset & per-product/family override editor, and clean `Aluminum-Only Storefront Policy` banner.

### WS3 — WooCommerce Add-Ons Cart Pricing (`v1.4.0`), Katana Order Translation & PrimeView `HTTP 403` WAF Fix
1. `src/server/woocommerce/woo-catalog-sync.ts`: WAF-friendly `User-Agent`, HTTPS `consumer_key`/`consumer_secret` query retry on `401`/`403` with secret redaction, actionable WAF 403 guidance, and `_ccpatio_addons_json` meta emission.
2. `src/server/ecommerce/woo-pull-feed.ts` + `actions.ts`: emit `storefrontAddons` and `_ccpatio_addons_json` across families and `flatSkus`.
3. `src/server/shipping/woo-shipping-plugin-zip.ts` (`v1.4.0`) + UI labels (`ShippingTaxjarConsole.tsx`, `EcommerceCertificationPortal.tsx`, `PartnerHandoffClient.tsx`): persist `_ccpatio_addons_json`, render native Add-Ons picker, tamper-proof & idempotent `_ccpatio_base_price` cart pricing, stamp `_ccpatio_addons_selected_json` + shipping item weights.
4. `src/server/woocommerce/line-specs.ts`, `sku-resolver.ts`, `src/lib/katana.ts`: parse `_ccpatio_addons_selected_json`, expand physical `katana_variant_id` add-ons into Katana SO lines (inheriting pillow `fabric`), and keep virtual/unlinked add-ons as `attribute_only` directives without quarantining.

### WS4 — Verification
1. Execute `apply-0067-and-verify-pro-storage.ts --apply` and verify live Pro `32/32 HTTP 200` + DB invariants + live Woo probe.
2. Pass `tests/mia-addons-woo-waf-and-db-stability.test.ts` and non-regression Vitest suites.
3. Run Docker-aware QA checks, sync `expected_blast_radius` (`tolerance: 0`), refresh `.cursor/session-stamp.json`, and run `emit.mjs` + `qca.mjs` -> `CERTIFIED` (`audit_exit: 0`).

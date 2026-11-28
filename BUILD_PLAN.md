# BUILD_PLAN — `woo-zero-code-push-and-ui-sizing`

**Base:** `HEAD` (dirty allowed)  
**Mode:** edit (Track 2 locked)  
**Blast cap override:** true  
**Expected blast radius:** 22 (QCA excludes `.cursor/aar.json`; `tolerance: 0`)  
**Target test:** `npx vitest run tests/woo-zero-code-push-and-ui-sizing.test.ts`

## Intent

Zero-code WooCommerce push/pull for Mia & PrimeView (catalog/swatch sync without flipping ERP `DOWNSTREAM_MUTATIONS`), tighten every mis-sized Tab 1/2/4 input, permanently keep Master Products browsable with true nested Website Families + in-browser Product Spec Inspector, and ship a dedicated Dark Executive `+ New Storefront Product` `FIN-*` minting modal — while protecting live Mia/PrimeView operator data and leaving Katana/QBO/Clover financial mutations held.

## Allowed paths (phase.lock)

`.cursor/phase.lock`, `.cursor/session-stamp.json`, `.cursor/aar.json`, `BUILD_PLAN.md`, `src/app/`, `src/components/`, `src/lib/`, `src/server/`, `tests/`, `e2e/`

## Live production guardrails

| Guard | Rule |
|-------|------|
| Mia / PrimeView data | Never reset/wipe `operator_locked_fields`, `finish_intake`, `ecommerce_finish_assets`, or open `mia_resolution_items` |
| ERP / Accounting locks | Leave `DOWNSTREAM_MUTATIONS=false` and all `*_LEDGER_MODE=log` untouched; Katana/QBO/Clover order & financial mutations stay held |
| Catalog sync exception | Explicit operator-triggered Woo **storefront catalog & swatch** push allowed via `confirmLiveCatalogPush: true` (GHL Admin or Partner Token) — decoupled from ERP ledger flags |
| High-res overwrite | When Hub holds certified ≥1200px product / 2048px swatch media, force `overwrite_legacy_media: true` |
| Schema | Additive / non-destructive only; isolated `QA-TEST-*` fixtures rolled back in tests |
| Env / deps | Do **not** edit `.env*` or `package.json` |
| Non-regression | Prior catalog + shipping vitests must remain green before `qa:lifecycle` |

## Workstreams

### 1. Input / layout sizing (Tabs 1, 2, 4)

**Files:** `IntakeMediaStudio.tsx`, `EcommerceCertificationPortal.tsx`, `ShippingTaxjarConsole.tsx`, `PortalProductDrawer.tsx`

- Tab 1: `lg:grid-cols-[260px_minmax(0,1fr)_360px] gap-4`; right rail `h-9` inputs + `rows={3} max-h-24` description; empty Pending/Photoshoot → Executive `27/27 Certified` nav card.
- Tab 2: Pattern Repeat pills for non-striped (`Solid — No Repeat` / `Full Slab` / `Solid Coat`); striped only → compact spinner-free `w-16 h-8` W×H; Texture Scale `w-16 h-8` + `in`; Display Name `w-44`/`max-w-[200px]`; Vendor `w-36`.
- Tab 4: Shipping Quote Tester compact SKU `max-w-md`, Qty `w-20 h-9`, preset `w-52`, ZIP `w-28 h-9`; single searchable Dry-Run Combobox `max-w-md`; zero `bg-white` upload CTAs.

### 2. Always-on product browser + visual family nesting

**Files:** portal Tab 3, `PartnerHandoffClient.tsx`, family nesting helpers, Product Inspector drawer/modal

- Keep all products listed/searchable after 100% completion (All / Certified / Needs Attention / Mia Resolution / Grouped Families).
- Partner handoff: row click → in-browser Spec/Variation/Media Inspector (no CSV download required) + Sync This Product.
- `Grouped Website Families` = expandable nested family cards with Size/Configuration preview dropdowns + child `FIN-*` rows (1:1 LS/RS safety).

### 3. `+ New Storefront Product` FIN-* minting modal

**Files:** new modal component + server mint action (FGC + ecommerce_listings + catalog_ship_profiles)

- Collection, Archetype, Clean Title, Surface Profile, Description, Size/Orientation variations, deterministic `FIN-*` mint, Aluminum MSRP, build/crate dims, media upload; appears immediately across Tab 3 / Inventory / PrimeView / quote / woo-sync.

### 4. Zero-code Woo push / pull bridges

**Files:** `portal-staging-push`, `woo-sync`, new `woo-pull-feed`, `woo-shipping-plugin-zip.ts`, Tab 4 + partner sync UI

- Authorized catalog push with `confirmLiveCatalogPush` + Partner Token; full batch + single SKU/family; WP preflight; `overwrite_legacy_media`.
- `GET /api/ecommerce/woo-pull-feed` SSOT bundle (`Cache-Control: no-store`).
- Zip plugin adds WP Admin **Pull & Sync** importer alongside `WC_CCPatio_Hub_Shipping_Method`.

### 5. Verification

1. `npx vitest run tests/woo-zero-code-push-and-ui-sizing.test.ts` → PASS
2. `npx vitest run tests/catalog-dims-pills-and-mia-resolution.test.ts` → PASS
3. `npx vitest run tests/woo-shipping-bridge-and-taxjar.test.ts` → PASS
4. `npm run qa:lifecycle` → `exit_code: 0`
5. Sync `expected_blast_radius` (`tolerance: 0`, exclude aar) → `emit.mjs` + `qca.mjs` → **CERTIFIED**

## Acceptance criteria

- Compact inputs across Tabs 1/2/4; zero Pattern Repeat `<input>` on non-striped Tab 2 rows; Tab 1 empty queue is executive navigation, not dead copy.
- Family cards nest child FIN-* SKUs; partner inspector works without downloads; New Product mints deterministic FIN-*.
- Woo pull feed + zip WP sync + authorized catalog push work without flipping ERP `DOWNSTREAM_MUTATIONS`.
- 7-surface SSOT parity; vitests + `qa:lifecycle` green; QCA CERTIFIED.

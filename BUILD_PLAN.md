# BUILD_PLAN — `woo-chunked-variable-sync-and-zip-v13`

**Base:** `HEAD` (dirty allowed)  
**Mode:** edit (Track 2 locked)  
**Blast cap override:** true  
**Expected blast radius:** 15 (QCA excludes `.cursor/aar.json`; `tolerance: 0`)  
**Target test:** `npx vitest run tests/woo-chunked-variable-sync-and-zip-v13.test.ts`

## Intent

Strike B of 2 — remediate remaining WooCommerce & SSOT findings from Domain 2–3 of `PRE_LAUNCH_CERTIFICATION_AUDIT.md`: (1) true Website-Family variable grouping with `Select Facing` + Build-Dim Additional Information on REST push, (2) `?v=sha8` ACF swatch manifests, (3) resumable chunked `<60s` catalog push + real live 32-swatch sync + `woo_product_id` writeback, (4) unified `woo-pull-feed` Mia/price/usdz/families parity, (5) `ccpatio-hub-shipping.zip` v1.3 (checkout hang fix + real chunked AJAX Pull & Sync Variable importer) — without flipping `DOWNSTREAM_MUTATIONS` or any `*_LEDGER_MODE`.

## Allowed paths (phase.lock)

`.cursor/phase.lock`, `.cursor/session-stamp.json`, `.cursor/aar.json`, `BUILD_PLAN.md`, `src/app/`, `src/components/`, `src/lib/`, `src/server/`, `tests/`

## Live production guardrails

| Guard | Rule |
|-------|------|
| Env / deps | Do **not** edit `.env*` or `package.json`; leave `DOWNSTREAM_MUTATIONS=false` and all `*_LEDGER_MODE=log` untouched |
| Schema | Additive only; never `drizzle-kit push`, drop, or wipe hub data |
| Downstream | Chunked push code ships; live Woo writes still gated by `WOO_CATALOG_PUBLISH_MODE` / mutationMode |
| Scope | Strike A (data/GHL/Katana) is already on `HEAD` — do not re-open P0-1/2/3/7/8/9 or P1-7–11/13–15 |
| Non-regression | Prior launch-p0 + contrast/media/swatch vitests must stay green |

## Findings in scope

| ID | Workstream |
|----|------------|
| P1-6, P1-1, P2-2 | WS1 — sha8 manifests, facing, family grouping, Build-Dims on REST |
| P0-5, P0-6, P1-12 | WS2 — chunked push, live swatches, woo_product_id writeback |
| P0-4, P0-10, P1-2–P1-5, P2-3 | WS3 — pull-feed parity + shipping ZIP v1.3 |

## Workstreams

### 1. Variable family grouping + Select Facing + Build-Dims + `?v=sha8` (`P1-1`, `P1-6`, `P2-2`)

1. **`finish-assets.ts`:** Pass every `swatch_thumb_url` / `texture_2k_url` through `withCacheBustQuery(url, row.texture_sha256)` in all 3 ACF manifest builders.
2. **`actions.ts` + `woo-catalog-sync.ts`:** Group certified listings via `buildWebsiteFamilyCards` / `websiteFamilyKeyFor` into one `variable` parent per family; populate `facing` (`LS`→`Left-Side Facing`, `RS`→`Right-Side Facing`) + `sizeLabel`; emit both Select Size and Select Facing; attach 7 Build-Dim non-variation attributes on `pushParentToWoo` (bind global attribute IDs); add `AbortSignal.timeout(25_000)` on `wooV3Fetch`.

### 2. Chunked `<60s` push + live 32-swatch sync + writeback (`P0-5`, `P0-6`, `P1-12`)

1. **`runPortalStagingPush` / `portal-staging-push` / `woo-sync`:** Accept `{ cursor?, limit? }` (default `limit=8` families, concurrency 3); dedupe by parent family; return `nextCursor` / `totalFamilies` / `completedFamilies` / `updatedWooProductIds`; write back `woo_product_id` + `channel_sync` for every child SKU.
2. **Portal + Partner UI:** Auto-iterate `cursor → nextCursor` with live status (`Pushing certified families 8 / 64...`).
3. **Finishes live:** Replace fake no-op — push/update 3 `?v=sha8` manifests onto existing `FIN-*` parents (chunk `limit=15`); honest message when 0 FIN-* products exist.
4. **embedToken:** Thread optional `embedToken` through staging/dry-run/handoff/diagnostic + IntakeMediaStudio actions.

### 3. Unified pull-feed + shipping ZIP v1.3 (`P0-4`, `P0-10`, `P1-2`–`P1-5`, `P2-3`)

1. **`GET /api/ecommerce/woo-pull-feed`:** Default `miaApproved===true` (override `?includeUncertified=true`); prices via `resolveCanonicalStorefrontPrice`; include `_ccpatio_usdz_url`, sha8 swatches, structured `families[]` (variable/simple, facing/size options, additionalInformation, variations); `?offset=&limit=` pagination.
2. **`woo-shipping-plugin-zip.ts` → v1.3.0:**
   - **P0-10:** Empty `$items` / empty Hub rates → always emit emergency Curbside LTL `$395` + `$0` showroom pickups.
   - **P0-4:** Real `offset`/`limit=8` AJAX Pull & Sync loop with progress; defer media sideload to changed/missing URLs only.
   - **P1-3 / P1-4:** PHP creates/updates Variable parents with Select Size / Select Facing + global Build-Dim attribute IDs (no local duplicates).

### 4. Verification

1. `tests/woo-chunked-variable-sync-and-zip-v13.test.ts` covers sha8 manifests, facing/family grouping, chunked cursor contract, pull-feed Mia/price/families, ZIP v1.3 emergency rates + chunked AJAX + Variable importer.
2. Target + non-regression Vitests → ALL PASS.
3. Port 3000 free → `npm run qa:lifecycle` → `exit_code: 0`.
4. Sync blast radius → `emit.mjs` + `qca.mjs` → **CERTIFIED** (`audit_exit: 0`).

## Acceptance criteria

- All 3 ACF swatch manifests append `?v=<sha8>` on thumb + texture URLs.
- Multi-size and LS/RS families push as one variable parent with Select Size + Select Facing; Build-Dims on REST Additional Information.
- Certified catalog push chunks by parent family (`limit=8`) with resume cursor; UI iterates to completion; `woo_product_id` writeback path exists.
- Finishes live path actually upserts manifests or returns honest “0 FIN-* products” message.
- Pull-feed defaults to Mia-approved, canonical prices, usdz, families[], pagination.
- Shipping ZIP v1.3 never returns zero rates; Pull & Sync truly chunks; Variable upsert with global attrs.
- Target vitest + `qa:lifecycle` green; QCA CERTIFIED.

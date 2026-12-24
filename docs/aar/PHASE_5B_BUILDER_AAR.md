# PHASE 5.1 (5B) BUILDER AFTER-ACTION REPORT (AAR)

- **Branch:** `phase2/05b-master-catalog-unblock` (Stage 3 Builder complete; Stage 4 Adversarial QC complete and sealed locally — see §6; not pushed)
- **Base commit SHA:** `3480099` (`0526d93`, `696dabf`, `caff827`, `597dd9e`, `f45f658`, `44e0dce`, `119a5ce`, and `3480099` unmoved; `stash@{0}`–`stash@{2}` untouched, 3 entries)
- **Migration(s):** none. `0` SQL files, `0` `schema.ts` edits, `0` `_journal.json` edits. Every new field rides existing JSONB columns (`ecommerce_listings.assigned_addons[].position`, `ecommerce_listings.operator_locked_fields` gains the `"gallery_image_urls"` marker).
- **Flags and verified defaults (all inherited, none added):**
  - `CATALOG_PUBLISH_MODE=unset` → `"log"`; `WOO_CATALOG_PUBLISH_MODE=unset` → `"log"`. Hub → Woo pushes answer `423` Practice until **both** are exactly `live` (`assertCatalogWriteAllowed()`, unchanged).
  - `GHL_ECOM_SYNC_MODE`, `HUB_FEATURE_GATE_MODE`, `MOBILE_*`, `FEDEX_SHIP_PROFILE_BASIS_MODE` → unchanged, never read or mutated by Phase 5.1.
- **NPM package budget:** `0` `package.json` / `package-lock.json` edits (`sharp` was already a dependency).
- **File budget:** `23` modified product files, `4` new product modules, `1` new test file, `3` existing tests updated (see table). Stage 4 added `1` new product module (`src/server/ecommerce/live-push-trust.ts`) and edited `5` files already in this table (see §6). Outside the product budget: this AAR (new). Temporary QA script `output/qa/tmp-p5b-qa.ts` deleted after the :3105 pass.

| Path | Tag |
| :--- | :--- |
| `src/server/ecommerce/admin-price-guard.ts` | EXISTING (modify — `hasAddonPriceOverrideMutation` new/changed-override semantics) |
| `src/server/ecommerce/storefront-addons.ts` | EXISTING (modify — `position`, sort/move/merge helpers, resolver + feed ordering) |
| `src/server/ecommerce/portal-merchandising.ts` | EXISTING (modify — inbound sanitizer keeps `position`) |
| `src/server/ecommerce/portal-readiness.ts` | EXISTING (modify — `mediaReadinessPill`) |
| `src/server/ecommerce/portal-route-auth.ts` | EXISTING (modify — actor carries `role` / `embedSession` / `embedToken`) |
| `src/server/ecommerce/woo-row-discrepancy.ts` | EXISTING (modify — `variations` never reported as applied) |
| `src/server/woocommerce/woo-catalog-sync.ts` | EXISTING (modify — `planWooParentImages`, `galleryCurated`) |
| `src/server/pim/asset-vault.ts` | EXISTING (modify — `primary_image` / `gallery` caps = `IMAGE_MAX_BYTES`) |
| `src/lib/m/m-copy.ts` | EXISTING (modify — `captureGalleryTooLarge` says 50 MB) |
| `src/app/api/m/photos/sign/route.ts` | EXISTING (comment only — 15 MB → 50 MiB) |
| `src/app/api/assets/commit-upload/route.ts` | EXISTING (modify — server EXIF/XMP/IPTC/GPS strip for `cad-models` image masters) |
| `src/app/api/ecommerce/woo-harvest-3d/route.ts` | EXISTING (modify — partner catalog `apply`, revalidate + cache bust) |
| `src/app/api/ecommerce/woo-sync/route.ts` | EXISTING (modify — `403` merchandising RBAC, embed token forwarded) |
| `src/app/api/ecommerce/portal-staging-push/route.ts` | EXISTING (modify — embed token forwarded) |
| `src/app/embed/admin/master-catalog/actions.ts` | EXISTING (modify — family merge, `galleryCurated`, `syncApprovedToWoo(skus, embedToken)`, cache bust) |
| `src/app/embed/admin/master-catalog/ecommerce/actions.ts` | EXISTING (modify — `reorderProductGalleryImagesAction`, curated lock on delete, family merge, cache bust) |
| `src/app/embed/admin/master-catalog/MasterCatalogClient.tsx` | EXISTING (modify — passes `partnerSession`) |
| `src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx` | EXISTING (modify — preview photo wiring, ↑/↓ add-on order, `handleSave` try/finally, partner family default) |
| `src/app/embed/admin/master-catalog/ecommerce/ComparisonApprovalPanel.tsx` | EXISTING (modify — photo callbacks forwarded, live add-on resync) |
| `src/app/embed/admin/master-catalog/ecommerce/CustomerStorefrontPreview.tsx` | EXISTING (modify — touch-visible controls, ◀ / ▶ reorder) |
| `src/app/embed/admin/master-catalog/ecommerce/StagedMediaReplacePanel.tsx` | EXISTING (modify — 50 MiB pre-check, no lossy re-encode for untouched photo masters) |
| `src/app/embed/admin/master-catalog/ecommerce/WooHarvestDiffModal.tsx` | EXISTING (modify — `?embedToken=`, `json.message`, kept-Hub count, `onApplied`) |
| `src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx` | EXISTING (modify — green Hi-Res pill, harvest `onApplied` refresh) |
| `src/server/ecommerce/gallery-curation-pure.ts` | NEW (create) |
| `src/server/ecommerce/pull-feed-cache-bust.ts` | NEW (create) |
| `src/server/assets/image-master-strip.ts` | NEW (create) |
| `src/lib/staged-media-upload-policy.ts` | NEW (create) |
| `tests/phase5b-master-catalog-unblock.test.ts` | NEW (create — `54` tests) |
| `tests/phase3-capture-swatch-scan.test.ts` | EXISTING (legacy test update — gallery cap now 50 MiB) |
| `tests/qbo-permanent-fix-zero-touch-katana-and-prelaunch-p0s.test.ts` | EXISTING (legacy test update — single hero now keeps WP gallery ids) |
| `src/server/ecommerce/live-push-trust.ts` | NEW (Stage 4 R1 — shared live-push trust rule for the 5 named catalog approvers) |
| `tests/phase0a-woo-publish-lock.test.ts` | EXISTING (legacy test update — needle follows `syncApprovedToWoo(skus, actor.embedToken ?? null)`; 423-before-push ordering still asserted) |

## 1. Verifiable Implementation Claims

All paired tests live in `tests/phase5b-master-catalog-unblock.test.ts` unless named otherwise.

| Claim ID | File:line | Exported symbol / route | Behaviour | Flag / auth guard | Paired test name |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `CLAIM-P5B-01` | `src/server/ecommerce/admin-price-guard.ts:124` | `hasAddonPriceOverrideMutation` | `true` only for a new non-null override on a newly added SKU, or a changed/cleared override on an existing SKU. Removal, disable, re-order and money-spelling echoes are not price edits. `canEditCatalogPrices` unchanged (admin-only). | Admin price guard | `removing an add-on that carries an override is NOT a price mutation`; `adding a new SKU…`; `changing or clearing…`; `canEditCatalogPrices stays strictly admin-only` |
| `CLAIM-P5B-02` | `src/server/ecommerce/storefront-addons.ts:415`; `src/app/embed/admin/master-catalog/actions.ts:6931`, `:7510`; `ecommerce/actions.ts` (`saveProductHubAddonsFromModalAction`) | `mergeFamilyAddonsForSibling` | Family apply copies enabled / position from the primary but keeps each sibling's **own** `priceOverride`, unless the primary's override for that SKU changed in this save. The guard checks each sibling's before vs merged-after list. | Admin price guard per sibling | `partner family-apply re-orders / disables without rewriting sibling dollar prices`; `an admin's real primary price edit still propagates`; `both family-apply save paths use the merged sibling list` |
| `CLAIM-P5B-03` | `src/server/ecommerce/storefront-addons.ts:359`, `:373`, `:386`, `:707`, `:818`; `portal-merchandising.ts:200` | `AssignedAddonEntry.position`, `compareAddonsByPositionThenSku`, `sortAssignedAddonEntries`, `moveAssignedAddonEntry`, `resolveListingStorefrontAddons`, `serializeAddonsForWooFeed` | Optional `position` kept by every normalizer and the inbound sanitizer. The resolver and the Woo feed sort by it when any entry has one, otherwise fall back to `compareStorefrontAddonSkus`. The feed emits array order and never the key. | — | `normalizers and the inbound sanitizer preserve position`; `resolver + Woo feed serializer sort by position…`; `falls back to compareStorefrontAddonSkus…`; `moveAssignedAddonEntry swaps…` |
| `CLAIM-P5B-04` | `src/server/ecommerce/pull-feed-cache-bust.ts:8` | `bustWooPullFeedCache` | Every add-on / gallery save drops the process-local 45 s pull-feed substrate cache (`clearWooPullFeedSubstrateCache`), so the WP plugin's next pull sees the new order. | — | `Master Catalog saves drop the pull-feed substrate cache` |
| `CLAIM-P5B-05` | `src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx:969`, `:375`, `:1992` | `handleSave`, family default, "Storefront order" block | Save Details runs in `try / catch / finally { setSaving(false) }` with a plain toast, so the button can never stick disabled. Partners default `applyFamilyAddons` to OFF. Uncheck / Clear All keep `{ ...entry, enabled: false }`. ↑ / ↓ buttons write `position`. | Partner session | `handleSave wraps the save in try / catch / finally…`; `uncheck / Clear All keep…`; `renders ↑ / ↓ reorder buttons that write position` |
| `CLAIM-P5B-06` | `CustomerStorefrontPreview.tsx:56`, `:184`; `ComparisonApprovalPanel.tsx:84`; `PortalProductDrawer.tsx:878`, `:1484` | `onSetHero`, `onDeleteGallery`, `onUploadClick`, `onMoveGallery` | Preview thumbnails show controls on every touch (coarse-pointer) device (`flex pointer-fine:hidden pointer-fine:group-hover:flex pointer-fine:group-focus-within:flex`, Stage 4 R4; was width-based `sm:`), and each thumbnail is keyboard-focusable. The panel forwards all four callbacks. The drawer wires them to `promoteHeroImage`, delete, the photo picker and `moveGalleryPhoto` (optimistic, reverts on error). The panel re-syncs add-ons from the drawer's live `assignedAddons`. | `canEditCatalogMerchandising` (server) | `thumbnail controls are visible on touch / focus…`; `panel forwards hero / delete / upload / move callbacks…`; `drawer wires the panel…, with LIVE add-ons` |
| `CLAIM-P5B-07` | `src/app/embed/admin/master-catalog/ecommerce/actions.ts:4048`; `gallery-curation-pure.ts:45` | `reorderProductGalleryImagesAction({ sku, urls, embedToken })`, `validateGalleryPermutation` | Strict permutation (rejects added / missing / duplicate / empty URLs, case-insensitive). Writes the stored spelling, marks the gallery curated, writes a `portal_audit_log` entry (undoable), `revalidatePath("/embed/admin/master-catalog")`, and busts the feed cache. | `resolvePortalSession` → `canEditCatalogMerchandising` | `rejects an unauthenticated caller`; `rejects a added/missing/duplicate URL and writes nothing`; `writes the permutation, marks the gallery curated, audits and revalidates` |
| `CLAIM-P5B-08` | `src/app/api/ecommerce/woo-harvest-3d/route.ts:38`, `:102`; `WooHarvestDiffModal.tsx:31`, `:41` | `POST /api/ecommerce/woo-harvest-3d`, `countHarvestKeptHubValue`, `harvestRouteQuery` | Partners may `apply` only when `catalog === true` and `canEditCatalogMerchandising`. Legacy non-catalog 3D `apply` stays `403 internal_only`. When `updated > 0` the route revalidates the master catalog and busts the cache. The modal sends `?embedToken=`, shows `json.message ?? json.error`, reports "N fields kept Hub value", and `onApplied` refreshes the list. | Embed / PIM auth | `partner catalog editor mode: apply, catalog: true → 200…`; `partner legacy non-catalog 3D apply → 403 internal_only`; `modal sends ?embedToken=…`; `tests/round5-partner-flea-remediation.test.ts` |
| `CLAIM-P5B-09` | `src/server/ecommerce/woo-row-discrepancy.ts:1909` | `variations` diff case | `variations` is reported as reviewed, never as an applied field. | — | Existing woo-row-discrepancy suites |
| `CLAIM-P5B-10` | `src/app/api/ecommerce/woo-sync/route.ts:33`, `:62`, `:81`, `:147`; `portal-route-auth.ts:62`; `live-push-trust.ts:48`, `:59`, `:86` (Stage 4 R1) | `POST /api/ecommerce/woo-sync` | Order: `401` unauthenticated → `403` unless `canEditCatalogMerchandising` → JSON → `423` Practice → (Stage 4 R1) `403 partner_live_push_denied` for a partner session that is not one of the 5 verified named approvers when the active Woo store is not a verified Staging host. Internal admins, the GHL iframe principal, PrimeView approvers and partner catalog editors pass. The verified embed token is forwarded to `runPortalStagingPush` / `syncApprovedToWoo`. `/m` stays internal-only. | `CATALOG_PUBLISH_MODE` + `WOO_CATALOG_PUBLISH_MODE` | `unauthenticated → 401`; `verified non-editor → 403`; `<role> passes auth: 423 in Practice Mode, then pushes when both flags are live` (×4); `/m stays internal-only`; `tests/phase0a-woo-publish-lock.test.ts` |
| `CLAIM-P5B-11` | `src/server/assets/image-master-strip.ts:25`, `:73`; `src/app/api/assets/commit-upload/route.ts:314` (fail-closed, Stage 4 R3), `:325` | `stripImageMasterMetadata`, `sniffImageMasterFormat` | JPEG / PNG / WebP masters committed to `cad-models` (`product_3d`) are re-encoded with `.rotate().keepIccProfile()` at full pixel size (no downscale), then verified to carry no EXIF / XMP / IPTC. Clean masters are untouched and `.glb` bytes are ignored. Failures remove the object (`422` / `502`). `sha256` / `byteSize` are taken from the stripped bytes. | Existing commit-upload auth | `strips EXIF / GPS, keeps full pixel dimensions…`; `returns clean masters untouched and ignores non-images`; `commit-upload runs the strip…`; `tests/p04b-commit-upload-staff-and-staging.test.ts` |
| `CLAIM-P5B-12` | `src/server/pim/asset-vault.ts:36-37`; `src/lib/staged-media-upload-policy.ts:16`, `:26`; `StagedMediaReplacePanel.tsx:546`, `:694`, `:709`; `src/lib/m/m-copy.ts` | `KIND_POLICY`, `checkStagedImageSize`, `shouldSkipBrowserReencode` | `primary_image` / `gallery` caps = `IMAGE_MAX_BYTES` (`52_428_800`), shared by `/m` and Desktop. The Desktop client refuses files over 50 MiB before presign, and uploads the original file (no lossy canvas re-encode) for `product_3d` images with no crop or tune. | — | `KIND_POLICY primary_image / gallery equal IMAGE_MAX_BYTES…`; `client refuses > 50 MiB before presign…`; `tests/phase3-capture-swatch-scan.test.ts` |
| `CLAIM-P5B-13` | `src/server/ecommerce/portal-readiness.ts:264`; `EcommerceCertificationPortal.tsx` (Hi-Res pill) | `mediaReadinessPill` | Pill is green for `".glb"` (`Hi-Res ✓ · 3D`) and `"Hub Media"` (`Hi-Res ✓`); otherwise amber `Legacy/No High-Res · + Upload`. | — | `the High-Res pill turns green for Hub photos and .glb` |
| `CLAIM-P5B-14` | `src/server/woocommerce/woo-catalog-sync.ts:466`, `:1319`; `master-catalog/actions.ts:867`, `:3493` | `planWooParentImages`, `HubParentInput.galleryCurated` | A single new Hub hero on an un-curated multi-image WP product sends `[{ src: hero }, …existing ids from slot 2]`, so the hero swaps without dropping the WP gallery. A curated gallery (the operator deleted or re-ordered in Hub) sends Hub's exact list. `[]` is never sent. Un-curated preserve mode still omits `images`. `{ src }` entries still become ≤ 2048 px `woo-web/*.webp` derivatives via `applyWooMediaReuse`. | `CATALOG_PUBLISH_MODE` + `WOO_CATALOG_PUBLISH_MODE` | `single new hero + un-curated multi-image WP gallery…`; `gallery explicitly deleted down to the hero…`; `never sends []…`; `applyWooMediaReuse turns the { src } hero into a <= 2048 px woo-web/*.webp derivative`; `tests/qbo-permanent-fix-zero-touch-katana-and-prelaunch-p0s.test.ts` |

## 2. Zero-Touch Vault Proof (must print nothing)

    git diff --stat main -- src/inngest/woo-order.ts src/app/api/webhooks/woocommerce/route.ts src/inngest/clover-sync.ts src/app/api/webhooks/clover/route.ts src/server/integrations/clover src/server/integrations/qbo src/server/ledger src/lib/qbo-queue.ts src/server/sre/saga.ts src/server/sre/saga-store.ts src/server/woocommerce/order-saga-claim.ts src/server/woocommerce/ledger-leg.ts

- **Output lines:** `0`
- **Env files unchanged (`git status --short -- .env .env.local .env.test.local` prints nothing):** `YES`
- **Other zero-touch paths unchanged vs `3480099`:** `src/server/shipping/woo-shipping-plugin-zip.ts` (live WordPress 3D viewer guard), `src/proxy.ts`, `src/lib/brand/anvil-config.ts`, `src/server/orders/*`, `src/server/db/*` (schema, migrations, `_journal.json`), `package.json`, `package-lock.json`, `docs/plans/*`, `output/pdf/*`, `SEO/`, `scripts/audit/*` — `git diff --name-only 3480099 -- …` prints nothing (also asserted by `Phase 5.1 · zero-touch guardrails`).
- **`git stash list` count:** `3` (unchanged)
- **Emails:** new code and tests use only `ECOMMERCE_CATALOG_APPROVER_EMAILS` roster constants, the existing GHL iframe principal constant, or `.invalid` addresses.

## 3. Build, Typecheck, Lint & Test Outputs

All canonical logs are saved in `output/qa/` as UTF-8 without BOM with `EXIT <code>` trailers.

| Gate | Log | Result |
| :--- | :--- | :--- |
| `npm run typecheck` | `output/qa/typecheck.log` | `EXIT 0` |
| `npm run lint` | `output/qa/lint.log` | `EXIT 0` |
| `npx eslint scripts/qa/generate-phase-qc-pdf.ts --max-warnings=0` | `output/qa/lint-qa-script.log` | `EXIT 0` |
| `npx vitest run --maxWorkers=4` | `output/qa/vitest.log` | `EXIT 0` — `337 passed (337)` files; `4625 passed | 46 skipped (4671)` tests (`+1` file / `+54` tests vs Phase 5; `0` new skips; `dbIntegrationTests` / `ciKnownFailing` lists unchanged) |
| `npm run build` (log-mode env in-process) | `output/qa/build.log` | `EXIT 0` — dynamic routes `├ ƒ /api/assets/commit-upload`, `├ ƒ /api/ecommerce/woo-harvest-3d`, `├ ƒ /api/ecommerce/woo-sync`, `├ ƒ /embed/admin/master-catalog` |
| `git diff --check` | — | `EXIT 0` (clean; see D-4) |

## 4. Passive :3105 Zero-Egress Proof

Ran `next start -p 3105` with `QA_EGRESS_BLOCK=1`, `DISABLE_EXTERNAL_OAUTH_REFRESH=1`, `POSTGRES_POOL_MAX=2`, every ledger / sync / publish mode `log` (`CATALOG_PUBLISH_MODE`, `WOO_CATALOG_PUBLISH_MODE`, `GHL_ECOM_SYNC_MODE`, `GHL_ECOM_STATUS_ROUTING`, `GHL_STAFF_OFFBOARD_SYNC_MODE`, `HUB_FEATURE_GATE_MODE`, `MOBILE_ORDER_OPS_WRITE_MODE`, …), `MOBILE_APP_SHELL_ENABLED=1`, `ENABLE_STANDALONE_EMAIL_OTP=0`, `COLLECTION_DOCS_PICKER=readonly`, `REVIEW_DECK_WRITES=readonly`, and `NODE_OPTIONS=--require=./scripts/qa/qa-egress-preload.cjs`, with output to `output/qa/3105-server.log`. A PrimeView partner embed session (`role: partner_ecommerce`, roster constant) was minted in-process. No emails or tokens were printed. Headless Chromium aborted any non-GET request to a non-local host. Nothing was saved.

- **SKU note:** `FIN-OCN-SID-TAB-36X16` returns `0` results in the live catalog (All SKUs · All Storefront). The `OCN-SID-TAB` family has `-36X36`, `-36X17`, `-20X20`, `-12`, `-32X32` and `-13X30`. The pass used the nearest match, **`FIN-OCN-SID-TAB-36X17`** ("Ocean Round Side Table").
- `/embed/admin/master-catalog` (desktop `1440×900` and touch `390×844`): HTTP `200` on both. Hi-Res pill reads **`Hi-Res ✓ · 3D`** (green).
- Drawer → storefront preview: `1` thumbnail strip, `5` photo-control overlays, **◀ / ▶ `4/4`**. Overlays visible: **touch `5/5`**, desktop `0/5` at rest (hover / focus reveal, by design).
- Storefront Add-Ons section: `20` add-on toggles, `0` enabled in saved data for this SKU (so the order block correctly stays hidden). After ticking two add-ons in the browser only (never saved): "Storefront order" block `1`, **↑ / ↓ `2/2`**. Partner `Custom +$` price fields stay read-only.
- **Save Details:** present and **enabled** on both viewports.
- **Partner `/m` probes** (embed session): `/m` `403`, `/m/capture` `403`, `POST /api/m/photos/sign` `403`, no `Location` header.
- **Hub → Woo push:** partner `POST /api/ecommerce/woo-sync` → **`423`** (passes RBAC, Practice Mode before any push). Unauthenticated → **`401`**.
- **Browser non-GET external requests aborted:** `0`.
- **`[qa-egress] preload active` lines:** `3`. **`[qa-egress] BLOCK` lines: `136` — target was `0`; NOT met (see D-7).** Every one was an outbound **GET read** stopped by the preload (`0` non-GET, `0` bytes left the machine). Breakdown: `56` `www.ccpatio.com/wp-json/wc/v3/products`, `10` `…/products/{id}`, `28` `ccpatiodev2.primeview.com/wp-json/`, `28` `api.katanamrp.com/v1/products`, `14` `services.leadconnectorhq.com/locations/{id}`. They repeat in a fixed pattern on each of the `14` master-catalog page loads (`7` probe runs × `2` viewports).
- **Log leak scan (`output/qa/3105-server.log`):** `0` emails, `0` JWTs.
- Temporary QA script (`output/qa/tmp-p5b-qa.ts`) and its screenshots deleted.
- **Port 3105 closed after QA (`Get-NetTCPConnection -LocalPort 3105 -ErrorAction SilentlyContinue`):** `AFTER_LISTEN=0`. Only `TimeWait` sockets from the probe remained, and they drain on their own.
- **Live health (`GET https://hub.ccpatio.com/api/health`):** `200`.

## 5. Deviations From The Plan

| ID | Plan section | What changed | Why | Evidence (file:line) |
| :--- | :--- | :--- | :--- | :--- |
| D-1 | Bug 4 hero sync | A **curated** gallery (`"gallery_image_urls"` in `operator_locked_fields`, set by delete / re-order in Hub) sends Hub's exact image list **even when the push runs in default preserve-WP-gallery mode**. | Without this, a Hub delete never reaches Woo on a normal push, because every entry point defaults to `preserveWpImages: true`. Un-curated products keep the old preserve behaviour. **Stage 4 should confirm this is the intended policy.** | `src/server/woocommerce/woo-catalog-sync.ts:466` |
| D-2 | Bug 3 push RBAC | **Superseded by Stage 4 R1 (§6).** Partner handoff check-ins remain **Staging-only** on live push (`isTrustedLivePushSession`), unchanged. The fix forwards the verified embed token so partner editors are recognised, and adds the `403` merchandising gate. It does not widen the trusted-live-push rule. | Out of scope to weaken an existing live-push trust rule. | `src/app/api/ecommerce/woo-sync/route.ts:29`, `:103` |
| D-3 | Bug 2 cache | The pull-feed substrate cache bust is **per server instance**. Other serverless instances expire within the existing 45 s TTL. | No cross-instance cache bus exists, and adding one is out of scope (no new infrastructure). | `src/server/ecommerce/pull-feed-cache-bust.ts:8` |
| D-4 | Gates | `src/server/pim/asset-vault.ts` had been converted to CRLF in the working tree, so the whole file showed as changed. It was restored to LF (diff is now `7` lines). CRLF endings on the lines added to master-catalog `actions.ts` (already mixed in HEAD) and `MasterCatalogClient.tsx` were trimmed to LF so `git diff --check` is clean, matching how earlier phases added lines to those files. | Keeps the diff reviewable and the gate green. Content is unchanged. | `git diff --stat` |
| D-5 | Legacy tests | `tests/phase0a-woo-publish-lock.test.ts` needle widened to `syncApprovedToWoo(skus, actor.embedToken ?? null)`. | The call deliberately forwards the embed token now. The assertion that the 423 gate comes before every push is unchanged. | `tests/phase0a-woo-publish-lock.test.ts:396` |
| D-7 | :3105 zero-egress | `136` blocked GET reads (Woo product list, staging `wp-json`, Katana products, GHL location) during the master-catalog page render. | No earlier phase traversed `/embed/admin/master-catalog` on :3105, so there is no baseline. Phase 5.1 does not change that page's server render (`page.tsx` untouched) and adds no Woo / Katana / GHL read on load (the only listing-load change is selecting `operator_locked_fields`). The pattern is per page load, not per action. A baseline run on `3480099` was **not** done. **Stage 4 should confirm attribution, and decide whether these read paths need `QA_EGRESS_BLOCK` short-circuits** like the Phase 3 `/api/m/photos/*` routes. | `output/qa/3105-server.log` |
| D-8 | :3105 SKU | QA used `FIN-OCN-SID-TAB-36X17`. | `FIN-OCN-SID-TAB-36X16` is not in the live catalog. | §4 |
| D-6 | Not changed | `sanitizeInboundAssignedAddons` still drops add-on option / choice fields (existing behaviour). Only `position` was added. | Out of scope; flagged for Stage 4 awareness. | `src/server/ecommerce/portal-merchandising.ts:176` |

## 6. Stage 4 Adversarial QC Findings & Repairs

Stage 4 verified all 14 `CLAIM-P5B-*` rows against `git diff 3480099` (behaviour, line numbers and paired tests), then repaired 5 defects. Each repair has a regression test that fails on the Stage 3 code: with the Stage 3 versions of the 5 edited product files restored, `tests/phase5b-master-catalog-unblock.test.ts` failed 8 tests; with the repairs it passes 68/68.

### 6.1 Repairs

| ID | Defect | Impact | Fix | Regression test |
| :--- | :--- | :--- | :--- | :--- |
| R1 (critical) | Every live push (`pushSkuToWoo`, `runPortalStagingPush`) still used only `isTrustedLivePushSession`. That rule refuses any `partner_ecommerce` claim on a `@primeview.com` email. The 2 PrimeView approvers could already *approve* through the verified Staff Sign-In upgrade (`upgradeToVerifiedCatalogApprover`), but a push from the same Desktop session fell into the Staging-only trap. A non-approver partner on the live store got a `200` / `400` "Staging only" body instead of a `403`. | The owner's 5-approver live push could not work for PrimeView whenever the Desktop session carried the partner check-in claim. Refusals were not a clean `403`. | New `src/server/ecommerce/live-push-trust.ts` (one rule, reused everywhere). A partner session may push live when (1) `isTrustedLivePushSession` already passes, or (2) it is a verified named catalog approver (`canApproveCatalogProducts`), or (3) a verified Staff Sign-In token (HMAC + expiry + active roster row) for one of those approvers is present. Case 3 is the same upgrade the approval actions already use. It is wired into `pushSkuToWoo` (`actions.ts:3677`) and `runPortalStagingPush` (`actions.ts:8168`), plus a route-level check in `woo-sync/route.ts:81`. The route check runs **after** the `423` lock and answers `403 partner_live_push_denied` for every other partner when the active Woo host is not a verified Staging host. | `Stage 4 R1 · …` (9 tests): each of the 5 approvers gets `423` in Practice and `200` live against a production host. A handoff claim gets `403` until a Staff Sign-In approver token is present. A non-approver partner gets `423` / `403` / `403` (legacy batch) / Staging `200`, and a non-approver Staff Sign-In never lifts it. Unsigned gets `401` in both modes. Price keys in the body never reach the push engine. The pure / async rule and the source ordering are also tested. |
| R2 | `/api/ecommerce/portal-staging-push` drives the same push engine but had no merchandising gate. Stage 3 added the gate to `woo-sync` only. | A verified Hub identity that cannot edit the catalog could reach `runPortalStagingPush`. | Added the same `canEditCatalogMerchandising` `403` gate after the `401` check (`portal-staging-push/route.ts:23`). | `Stage 4 R2 · …` (401 / 403 non-editor / editor reaches the push) |
| R3 | `commit-upload` skipped the EXIF / GPS strip **silently** when the storage download failed (`downloadedBytes = null`). | An image master could be registered on the **public** `cad-models` bucket with camera GPS intact (fail-open). | Fail closed (`commit-upload/route.ts:314`): an undownloadable `.jpg/.jpeg/.png/.webp` master on `cad-models` is removed and refused with a plain-English `502`. `.glb/.usdz/.dae` are unaffected. | `Stage 4 R3 · …` |
| R4 | Preview photo controls were keyed on viewport **width** (`sm:hidden sm:group-hover:flex`). Touch tablets ≥ 640 px (iPad) were hover-only, and the hidden buttons could never take keyboard focus, so `group-focus-within` never fired. | The "visible on touch, not hover-only" claim held only on phones. | Visibility now keys on pointer type (`pointer-fine:hidden pointer-fine:group-hover:flex pointer-fine:group-focus-within:flex`), and each thumbnail is focusable (`tabIndex={0}`, `aria-label`). | `Stage 4 R4 · …` + updated preview contract test |
| R5 | `tests/phase3-capture-swatch-scan.test.ts` was loosened to accept either of two `413` messages. | A weakened legacy assertion. | Pinned the exact copy (`M_COPY.captureSwatchError413`; the shared 50 MiB `PHOTO_MAX_BYTES` gate answers first because the caps are equal) and asserted `KIND_POLICY.gallery.maxBytes === PHOTO_MAX_BYTES`. | the Phase 3 test itself |

### 6.2 The live-push gate change in plain English

- **Before:** a partner session could push to the live store only if its email was on the trusted list **and** it did not carry the PrimeView check-in (`partner_ecommerce`) claim. A PrimeView approver who opened the Desktop Master Catalog through the partner check-in stayed on Staging, even after a verified Staff Sign-In let them approve products.
- **After:** all 5 names in `ECOMMERCE_CATALOG_APPROVER_EMAILS` (3 internal, 2 PrimeView) may push approved photos, gallery order, add-on order, copy, SEO and net dimensions to the live store, once their identity is verified. Verified means a Hub login, a signed embed session without the self-asserted check-in claim, or a verified Staff Sign-In approver token. The identity always comes from a signed session, never from the request body or a URL `?email=`.
- **Still blocked:** Practice Mode answers `423` first at every entry point (`assertCatalogWriteAllowed()` is unchanged). Non-approver partners, and an approver's bare self-asserted check-in without a Staff Sign-In, get `403 partner_live_push_denied` on the live store. They can still push to a verified Staging host. Unsigned callers get `401`. Verified non-editors get `403`. Prices stay internal Admin / SuperAdmin only: `canEditCatalogPrices` and `admin-price-guard.ts` are untouched. The push routes whitelist their body fields, so a `regular_price` / `msrp` / `priceOverride` / `assignedAddons` key is never forwarded (tested). `/m` and `/api/m/*` stay internal-only: 36/36 partner probes got `403` with no `Location`.
- **Owner note:** a live push publishes the record already in Hub, including the dollar prices an Admin set there. A partner approver cannot author or change those prices, but the push sends whatever price is stored on the approved record. If prices must never travel on a partner-initiated push, that needs a payload-level price strip in `buildSurgicalWooPayload`. That is not done here; it is an owner decision.

### 6.3 Claims verified unchanged

`CLAIM-P5B-01` … `-14` hold as written, with the line refreshes in §1. Points specifically confirmed:
- `hasAddonPriceOverrideMutation`: removal / disable / re-order is not a price edit; a new or changed override is.
- Both family-apply paths use `mergeFamilyAddonsForSibling` before the guard and before the write.
- `position` is honoured by the resolver and by `serializeAddonsForWooFeed`, which strips the key and falls back to `compareStorefrontAddonSkus`. Every save path busts the cache.
- `handleSave` uses `try / catch / finally`.
- `reorderProductGalleryImagesAction` enforces an exact multiset permutation and writes a `portal_audit_log` entry.
- Harvest catalog apply works for partner editors; legacy 3D apply stays `403 internal_only`.
- 50 MiB caps; server EXIF strip with `.rotate()` and native size.
- `planWooParentImages`: curated hero-only → `[{ src: hero }]`; un-curated single hero → hero + WP ids from slot 2; never `[]`. D-1 confirmed as the intended policy.
- Observation, not changed: `canPartnerApplyCatalogHarvest` calls `canEditCatalogMerchandising({ partnerSession: true })`, which is always `true`. The check is equivalent to "any authorised partner", matching the roster's definition that every authorised partner is a merchandising editor.
- `tests/qbo-permanent-fix-zero-touch-katana-and-prelaunch-p0s.test.ts` changed only the catalog `images[]` expectation for the single-hero case. No order, payment, QBO or ledger assertion was touched.
- Line endings: the master-catalog `actions.ts` files are mixed CRLF / LF in `3480099`. Edited lines keep their neighbours' endings, and `git diff --check` is clean. `asset-vault.ts` is LF in both trees.

### 6.4 Gates (fresh, final tree, UTF-8 logs with `EXIT` trailers)

| Gate | Result |
| :--- | :--- |
| `npx vitest run --maxWorkers=4` | `EXIT 0`: `337 passed (337)` files; `4639 passed \| 46 skipped (4685)` tests. That is `+14` tests vs the Stage 3 run (`4625`) and `0` new skips; all 46 skips are the existing environment-gated legacy tests, with none in `tests/phase2*`–`phase5*`. |
| `npm run typecheck` | `EXIT 0` |
| `npm run lint` | `EXIT 0` |
| `npx eslint scripts/qa/generate-phase-qc-pdf.ts --max-warnings=0` | `EXIT 0` |
| `npm run build` (log-mode env in-process) | `EXIT 0` |

### 6.5 Passive :3105, PDF, egress and leak results

- Server: `next start -p 3105` with `QA_EGRESS_BLOCK=1`, the preload, and every publish / sync / ledger switch at `log`. Switches set to `log`: `CATALOG_PUBLISH_MODE`, `WOO_CATALOG_PUBLISH_MODE`, `WOO_LEDGER_MODE`, `QBO_LEDGER_MODE`, `CLOVER_LEDGER_MODE`, `GHL_ECOM_SYNC_MODE`, `ORDER_PIPELINE_MODE`, `GHL_ECOM_STATUS_ROUTING`, `GHL_STAFF_OFFBOARD_SYNC_MODE`, `HUB_FEATURE_GATE_MODE`, `LEDGER_PIPELINE_MODE`, `QBO_BILL_LANE_MODE`, `KATANA_REVERSE_SYNC_MODE`, `W3D_SWATCH_SYNC_MODE`, `WOO_DISPATCH_WRITEBACK_MODE`, `PATH_A_GHL_SYNC_MODE`, `STOREFRONT_DRIFT_CANARY_MODE`, `MOBILE_ORDER_OPS_WRITE_MODE`.
- Session: a minted **PrimeView catalog approver** embed session (roster constant, no check-in claim). No email or token was printed.
- SKU **`FIN-OCN-SID-TAB-36X36`** exists. With the filter on All SKUs, `/embed/admin/master-catalog` returned HTTP `200` on desktop `1440×900` and touch `390×844`.
  - (a) The pill reads **`Hi-Res ✓ · 3D`** and is green on both viewports. The drawer's own preview card shows `No 3D GLB Linked` for this row, because the pill follows the family media badge. Reported as observed.
  - (b) `5` thumbnail control overlays: Set as Hero, 🗑️ Delete, ◀ / ▶ (`4`/`4`), `+ Upload`. Visible at rest on touch `5/5`; on desktop `0/5` at rest, revealed by hover or keyboard focus (R4).
  - (c) The ADD-ONS section has `20` toggles and `0` enabled in saved data. Two were ticked in the browser only. Then: Storefront order block `1`, ↑ / ↓ `2/2`, and `0` of `20` price-override inputs editable (locked).
  - (d) Save Details is present and **enabled**, and was never clicked.
  - (e) `WooHarvestDiffModal` was opened on the Sync workspace and not run.
- No-mutation guard: from step (c) on, every same-origin POST was aborted in the browser. `12` were aborted: server-action reads fired by switching to the Sync workspace. `28` page-load server-action reads were allowed earlier. `0` non-GET browser requests went to outside hosts.
- Woo push probes against :3105:
  - `POST /api/ecommerce/woo-sync` as the PrimeView catalog approver → **`423`** (Practice lock, not `403`).
  - With the check-in claim → `423`.
  - Signed out → **`401`**.
- Partner probes: **36/36** got `403` with no `Location` (12 Phase 5 manifest paths × 3 partner identities: PrimeView approver staff token, outside partner staff token, PrimeView Partner Portal embed session).
- Egress (`output/qa/3105-server.log`, after stopping :3105):
  - `[qa-egress] preload active` lines: `3`.
  - **`[qa-egress] BLOCK` lines: `40`, all `GET`, `0` POST / PUT / PATCH / DELETE.** They are read-only page-render reads refused before a socket opened (same per-load pattern as D-7, 4 page loads):

    | Blocked GET target | Count |
    | :--- | ---: |
    | `www.ccpatio.com/wp-json/wc/v3/products` | 16 |
    | `www.ccpatio.com/wp-json/wc/v3/products/{id}` | 4 |
    | `ccpatiodev2.primeview.com/wp-json/` | 8 |
    | `api.katanamrp.com/v1/products` | 8 |
    | `services.leadconnectorhq.com/locations/{id}` | 4 |

  - `ALLOW` lines: `8` `POST` to Supabase Storage `/storage/v1/object/list/{cad-models,product-images}`, which is Supabase's read-only listing API and uses POST. Also `4` Postgres `CONNECT`.
- Port 3105: the server was stopped by its task id, and `Get-NetTCPConnection -LocalPort 3105 -State Listen` is empty.
- PDF: `output/pdf/CCPATIO_PHASE_5B_QC_VISUAL_REPORT.pdf`, `13` pages, 10 screenshots, emails redacted in the DOM before capture.
- Leak scan: PDF bytes, report HTML (before deletion), `3105-server.log` and `3105-stdout.log` all show `0` emails, `0` JWTs, `0` session tokens / keys, `0` phone numbers. The temporary QA script, report builder and HTML were deleted.
- `GET https://hub.ccpatio.com/api/health` → `200`.

### 6.6 Not verified / residual

- **Stamped embed tokens.** A PrimeView approver's real Hub login that is bridged into an embed token by `master-catalog-embed-auth.ts` is stamped with `partner_ecommerce`. When the Supabase cookie is visible (first-party `hub.ccpatio.com`), `getPimSession` resolves the Hub login first and the push is trusted. When only that stamped token is visible (third-party-cookie-blocked iframe), it looks the same as a self-asserted check-in, so it needs a Staff Sign-In to push live. That is the same requirement the approval actions already enforce. Not changing the stamp was deliberate: it also narrows price and route access.
- **Public window before commit.** Original photo bytes (with EXIF) sit in the public `cad-models` bucket between the browser upload and the commit-time strip. Phase 5.1 deliberately skips the lossy canvas re-encode. An abandoned upload that never commits keeps its EXIF at that object path.
- **DB writes during :3105.** Postgres traffic is opaque to the egress log (`CONNECT` only). The run clicked nothing that saves, and aborted every same-origin POST during interaction.

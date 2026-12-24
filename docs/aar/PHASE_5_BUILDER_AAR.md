# PHASE 5 BUILDER AFTER-ACTION REPORT (AAR)

- **Branch:** `phase2/05-orders-delivery-ops` (Stage 4 QC complete; committed locally, not pushed)
- **Base commit SHA:** `119a5ce` (`0526d93`, `696dabf`, `caff827`, `597dd9e`, `f45f658`, `44e0dce`, and `119a5ce` unmoved; `stash@{0}`–`stash@{2}` untouched, 3 entries)
- **Migration(s):** `0098_delivery_assembly_proofs.sql` (journal idx `100`, `when 1798383600000`) and `0099_order_crate_audits.sql` (journal idx `101`, `when 1798470000000`) — written to disk and journaled, **NOT applied** to live Supabase. No `drizzle-kit push`, no live DDL/DML run. Additive only: `CREATE TABLE/INDEX IF NOT EXISTS`, CHECK constraints, RLS enabled, `REVOKE ALL` from `PUBLIC` + guarded `anon, authenticated`, `0` `GRANT`s, `0` `DROP`s.
- **Flags and verified defaults:**
  - `MOBILE_DELIVERY_PILOT=unset` → `false` (off). Enabled only when trimmed lowercase is `"1"` or `"on"` (`mobileDeliveryPilotEnabled()`, `src/server/orders/mobile-order-ops-service.ts:97`). Off → `404` on `/m/delivery*`, `503` on `/api/m/delivery/*` and `/api/m/photos/sign` (`target: "proof"`), Orders tab hidden.
  - `MOBILE_ORDER_OPS_WRITE_MODE=unset` → `"log"`. Only exact trimmed `"live"` enables sidecar DB, Storage, and GHL status writes (`mobileOrderOpsWriteMode()`, `src/server/orders/mobile-order-ops-service.ts:103`).
  - `GHL_ECOM_SYNC_MODE=unset` → `"log"` (inherited, unchanged).
  - `GHL_ECOM_STATUS_ROUTING=unset` → `"log"` (inherited, unchanged).
  - `FEDEX_SHIP_PROFILE_BASIS_MODE=unset` → `"legacy_double_pad"` (inherited, never read or mutated by Phase 5).
  - `HUB_FEATURE_GATE_MODE=unset` → `"log"` (inherited, unchanged from Phase 2.6).
  - `MOBILE_APP_SHELL_ENABLED=unset` → off; `ENABLE_STANDALONE_EMAIL_OTP=unset` → off; `COLLECTION_DOCS_PICKER=unset` → `readonly`; `REVIEW_DECK_WRITES=unset` → `readonly` (inherited, unchanged).
- **NPM package budget:** `0` `package.json` / `package-lock.json` edits.
- **File budget:** `16` Phase 5 manifest product files (`5` modify, `11` new) + `1` required legacy test update (`tests/phase2-m-shell-route-matrix.test.ts`) = `17` product files. Outside the product budget (D-12): `scripts/qa/generate-phase-qc-pdf.ts` (updated during Stage 4 for customer PII redaction, phone-number leak scan, offline banner / crate preview actions, and inline `page.evaluate` checks), `scripts/qa/phase-5-qc-manifest.json` (new), and this AAR (new).
- **Brand boundary scan: 0 hits.** `findInternalBrandLeak()` returns `[]` across all 30 (`6` `ECOMMERCE_STAGES` × `5` `ECOM_FULFILLMENT_MODES`) `sendEcomStatusMessage` dry-run outputs and `loadMobileOrder` status previews, and every message names `"CC Patio"`. Zero Phase 5 files import `src/lib/brand/anvil-config.ts`; the 6-file importer allow-list test passes unchanged (`tests/phase2b-anvil-brand-ghl-offboard.test.ts`). `findBannedUiJargon()` returns `[]` across all `M_COPY` entries, all Phase 5 JSX, and rendered `:3105` views.

| Path | Tag |
| :--- | :--- |
| `src/lib/m/m-copy.ts` | EXISTING (modify — Phase 5 plain-English keys appended) |
| `src/server/db/schema.ts` | EXISTING (modify — `delivery_assembly_proofs`, `ecommerce_order_ops_events`, `ecommerce_order_crate_audits` appended; `ecommerce_order_mirrors` untouched) |
| `src/server/db/migrations/meta/_journal.json` | EXISTING (modify — idx 100 and idx 101 appended) |
| `src/app/(phone)/m/layout.tsx` | EXISTING (modify — conditional `Orders` tab, inline active-tab CSS, `<OfflineQueueBanner />`) |
| `src/app/api/m/photos/sign/route.ts` | EXISTING (modify — `target: "proof"`, `orders_delivery` tool gate, server-derived `proofs/...` key) |
| `src/server/db/migrations/0098_delivery_assembly_proofs.sql` | NEW (create) |
| `src/server/db/migrations/0099_order_crate_audits.sql` | NEW (create) |
| `src/server/orders/mobile-order-ops-service.ts` | NEW (create) |
| `src/lib/m/ghl-mobile-handoff.ts` | NEW (create) |
| `src/lib/m/offline-queue.ts` | NEW (create) |
| `src/components/m/OfflineQueueBanner.tsx` | NEW (create — `OfflineQueueBanner` + co-located `DeliveryOrderOpsClient`) |
| `src/app/(phone)/m/delivery/page.tsx` | NEW (create) |
| `src/app/(phone)/m/delivery/[wooOrderId]/page.tsx` | NEW (create) |
| `src/app/(phone)/m/open/page.tsx` | NEW (create) |
| `src/app/api/m/delivery/[wooOrderId]/route.ts` | NEW (create) |
| `tests/phase5-orders-delivery-ops.test.ts` | NEW (create) |
| `tests/phase2-m-shell-route-matrix.test.ts` | EXISTING (legacy test update — 4 new routes + target-aware `/api/m/photos/sign` gating) |

## 1. Verifiable Implementation Claims

All paired tests live in `tests/phase5-orders-delivery-ops.test.ts` unless named otherwise.

| Claim ID | File:line | Exported symbol / route | SQL bound (LIMIT / index) + 42P01/42703 fallback | Flag / auth guard | Paired test name |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `CLAIM-P5-01` | `src/server/db/migrations/0098_delivery_assembly_proofs.sql`, `0099_order_crate_audits.sql`, `_journal.json:709-716` | Migrations `0098` & `0099`, journal idx `100` & `101` | Additive only, RLS on, `REVOKE ALL` from `PUBLIC` + guarded `anon, authenticated`, `0` `GRANT`s; not applied | — | `0098 matches §5.4 and §4.3…`; `0099 matches §5.4 and §4.3…`; `_journal.json registers 0098 at idx 100 and 0099 at idx 101` |
| `CLAIM-P5-02` | `src/server/db/schema.ts:3403`, `:3437`, `:3467` | `delivery_assembly_proofs`, `ecommerce_order_ops_events`, `ecommerce_order_crate_audits` | UNIQUE idempotency keys, order+timestamp indexes, CHECK constraints matching `ECOM_FULFILLMENT_MODES` & `'photo-intake'`, `.enableRLS()` | — | `0098 matches §5.4 and §4.3…`; `tests/sre-hardening-check.test.ts` |
| `CLAIM-P5-03` | `src/server/orders/mobile-order-ops-service.ts:153` | `orderOpsSchemaState` | Cached `WeakMap` `LIMIT 0` probe across all 3 sidecar tables (ready forever, pending 60 s); reuses `isUndefinedColumnError` + `describeRosterLoadFailure` | `42P01` / `42703` → `pending_migration` | `orderOpsSchemaState caches pending_migration on 42P01 and 42703`; `listMobileOrders degrades cleanly…`; `live mutations return 503 pending_migration…` |
| `CLAIM-P5-04` | `src/server/orders/mobile-order-ops-service.ts:495`, `:794` | `listMobileOrders`, `loadMobileOrder` | Read-only `ecommerce_order_mirrors` (`LIMIT <= 25` / `LIMIT 1`), `isNotNull(needs_attention_at)`, `LIMIT 50` net-dim lookups, `LIMIT 20/20/10` sidecars | `MOBILE_DELIVERY_PILOT` + `orders_delivery` | `loadMobileOrder computes net dims and dual solver summaries cleanly`; `DB spy confirms zero INSERT/UPDATE/DELETE against ecommerce_order_mirrors…` |
| `CLAIM-P5-05` | `src/server/orders/mobile-order-ops-service.ts:204` | `shouldMaskDeliveredOrderPii`, `maskOrderContactForViewer` | Pure masking: `showroom_cs` (and Path 2 drivers) see city/ZIP only for `delivered` orders older than 7 days; `exec_admin` sees full record | Viewer role | `masks delivered orders older than 7 days for showroom_cs; exec_admin sees full record` |
| `CLAIM-P5-06` | `src/server/orders/mobile-order-ops-service.ts:1080` | `recordQcChecklist` | Flat `qc_checks` JSONB, `ON CONFLICT (client_idempotency_key) DO NOTHING` | `MOBILE_ORDER_OPS_WRITE_MODE` (`log` default) | `returns dryRun previews with zero DB inserts…`; `DB spy confirms zero INSERT/UPDATE/DELETE…` |
| `CLAIM-P5-07` | `src/server/orders/mobile-order-ops-service.ts:124`, `:1158` | `proofStoragePathFor`, `recordDeliveryProof` | EXIF/XMP/IPTC/GPS stripped via `processPhotoBytes`, written strictly to private `photo-intake/proofs/{wooOrderId}/{uuid}.jpg`, staging removed in `finally`, signed view URL `<= 900s`, cross-order UUID check | `QA_EGRESS_BLOCK === "1"` → `503` before storage; `MOBILE_ORDER_OPS_WRITE_MODE` | `strips EXIF/XMP/IPTC metadata, stores in private photo-intake/proofs/…, deletes staging, ttl <= 900s`; `QA_EGRESS_BLOCK=1 short-circuits…`; `R3: rejects cross-order…` |
| `CLAIM-P5-08` | `src/server/orders/mobile-order-ops-service.ts:1341` | `sendOrderStatusUpdate` | Atomic `INSERT ... ON CONFLICT DO NOTHING` claim before `sendEcomStatusMessage`; `LIMIT 1` idempotency + cross-order check + 10-min per-order cooldown; mirror-trusted fields only; 502 on send failure | `confirmed: true`, `MOBILE_ORDER_OPS_WRITE_MODE`, `GHL_ECOM_SYNC_MODE` | `duplicate-key replay sends status message at most once and respects 10-min cooldown`; `ignores forged contactId/opportunityId/stage/mode…`; `R3: rejects cross-order…`; AC-5.8 brand test |
| `CLAIM-P5-09` | `src/server/orders/mobile-order-ops-service.ts:401`, `:1560` | `compareCrateAuditSolvers`, `recordCrateAudit` | Computes both `packHandlingUnits(units, "legacy_double_pad")` and `("auto")` without mutating env; strict positive number parsing; stores both JSON snapshots | `MOBILE_ORDER_OPS_WRITE_MODE` | `2-line fixture (88×42×34, 245 lb) computes both modes without touching FEDEX_SHIP_PROFILE_BASIS_MODE`; `R4: recordCrateAudit rejects boolean, null, and blank…` |
| `CLAIM-P5-10` | `src/app/api/m/photos/sign/route.ts`, `src/app/api/m/delivery/[wooOrderId]/route.ts` | `POST /api/m/photos/sign` (`target: "proof"`), `POST /api/m/delivery/[wooOrderId]` | Layer 2 auth → pilot switch (503) → bounded `Content-Length` (`null`/blank guarded) before `request.text()`; plain `M_COPY` errors only | Layer 2 `orders_delivery` (partners `403` even when pilot off), pilot off → `503`, `413` | `pilot off returns 503 for staff while partners still get 403…`; `R1: /api/m/delivery/[wooOrderId] checks auth and pilot before reading body`; `R2: /api/m/photos/sign with target='proof'…`; route matrix |
| `CLAIM-P5-11` | `src/lib/m/ghl-mobile-handoff.ts`, `src/lib/m/offline-queue.ts`, `src/components/m/OfflineQueueBanner.tsx` | `buildGhlMobileHandoff`, `MobileOfflineQueueController`, `OfflineQueueBanner`, `DeliveryOrderOpsClient` | IndexedDB `ccpatio_upload_outbox_v1`: PII allow-list, `< 16 KB`, `<= 3` blobs / `45 MB`, `24h` TTL, single-flight replay, purged on `/m/login` | No server imports in client modules, zero web storage | `sanitizeOfflinePayload strips PII keys…`; `enforces FIFO ordering, 24h TTL expiry, 3-photo cap, and single-flight replay`; `buildGhlMobileHandoff…` |
| `CLAIM-P5-12` | `src/app/(phone)/m/layout.tsx`, `delivery/page.tsx`, `delivery/[wooOrderId]/page.tsx`, `open/page.tsx` | Conditional `Orders` tab + 3 phone routes | Layer 2 exact Phase 2.6 guard order FIRST, then `notFound()` if pilot off; `LIMIT 25` pagination; `/m/open` preserves query string on `/m/login?next=` | `orders_delivery`, `MOBILE_DELIVERY_PILOT` | `M_COPY and Phase 5 JSX contain zero banned jargon`; `tests/phase2-m-shell-route-matrix.test.ts` |

## 2. Zero-Touch Vault Proof (must print nothing)

    git diff --stat main -- src/inngest/woo-order.ts src/app/api/webhooks/woocommerce/route.ts src/inngest/clover-sync.ts src/app/api/webhooks/clover/route.ts src/server/integrations/clover src/server/integrations/qbo src/server/ledger src/lib/qbo-queue.ts src/server/sre/saga.ts src/server/sre/saga-store.ts src/server/woocommerce/order-saga-claim.ts src/server/woocommerce/ledger-leg.ts

- **Output lines:** `0`
- **Env files unchanged (`git status --short -- .env .env.local .env.test.local` prints nothing):** `YES`
- **Other zero-touch paths unchanged:** `src/proxy.ts`, `src/lib/brand/anvil-config.ts`, `src/app/api/auth/staff/members/route.ts`, `src/app/(phone)/m/m-theme.css`, `package.json`, `package-lock.json`, `docs/plans/*`, `output/pdf/*`, `SEO/`, and `scripts/audit/all-eo-forensic-audit.ts`
- **`git stash list` count:** `3` (unchanged)

## 3. Build, Typecheck, Lint & Test Outputs

All canonical logs are saved in `output/qa/` as UTF-8 without BOM with `EXIT <code>` trailers.

| Gate | Log | Result |
| :--- | :--- | :--- |
| `npm run typecheck` | `output/qa/typecheck.log` | `EXIT 0` |
| `npm run lint` | `output/qa/lint.log` | `EXIT 0` |
| `npx eslint scripts/qa/generate-phase-qc-pdf.ts --max-warnings=0` | `output/qa/lint-qa-script.log` | `EXIT 0` |
| `npx vitest run --maxWorkers=4` | `output/qa/vitest.log` | `EXIT 0` — `336 passed (336)` files; `4571 passed | 46 skipped (4617)` tests (`0` new skips; `+4` Stage 4 regression tests) |
| `npm run build` (log-mode env in-process) | `output/qa/build.log` | `EXIT 0` — dynamic routes `├ ƒ /api/m/delivery/[wooOrderId]`, `├ ƒ /api/m/photos/sign`, `├ ƒ /m/delivery`, `├ ƒ /m/delivery/[wooOrderId]`, `├ ƒ /m/open` |
| `git diff --check` | — | `EXIT 0` (clean; no trailing whitespace or conflict markers) |

## 4. Passive :3105 Zero-Egress Proof

Ran `next start -p 3105` per §9.2 with `QA_EGRESS_BLOCK=1`, `DISABLE_EXTERNAL_OAUTH_REFRESH=1`, `POSTGRES_POOL_MAX=2`, all ledger/sync modes `log`, `HUB_FEATURE_GATE_MODE=log`, `MOBILE_APP_SHELL_ENABLED=1`, `ENABLE_STANDALONE_EMAIL_OTP=0`, `MOBILE_DELIVERY_PILOT=1`, `MOBILE_ORDER_OPS_WRITE_MODE=log`, `COLLECTION_DOCS_PICKER=readonly`, `REVIEW_DECK_WRITES=readonly`, and `--require=./scripts/qa/qa-egress-preload.cjs` against the live DB **without `0098`/`0099`**. `output/pdf/*` was untouched. Tokens were minted in-process; no emails or tokens were printed.

- `/m/delivery`: HTTP `200`, live order `30959`, Orders tab `1`, migration pending banner `1`, Practice run banner `1`, `overflowPx: 0`, `jargon: []`, `emailHits: 0`.
- `/m/delivery/30959`: HTTP `200`, QC card `1`, Crate card `1`, HighLevel hand-off card `1`, `smallInputs: 0`, `smallTaps: []`, `overflowPx: 0`, `jargon: []`, `emailHits: 0`.
- Offline → tap QC save (`data-testid="qc-save-btn"`) → offline banner (`data-pending-count="1"`) → online replay: **`postCount: 1`**.
- `/m/delivery/30959?confirm=1`: `openDialogs: 1`.
- `/m/open?wooOrderId=30959`: HTTP `200`.
- Partner `403` probes (`12` cumulative paths × `3` partner identities: PrimeView staff token, outside partner staff token, PrimeView Partner Portal embed session): **`36/36` HTTP `403`** with no `Location` header.
- `scripts/qa/phase-5-qc-manifest.json` updated with live read-only order ID `30959`.
- Temporary QA script (`output/qa/tmp-p5-qa.ts`) deleted.
- **`[qa-egress] preload active` lines:** `3`; **`[qa-egress] BLOCK` lines during traversal:** `0`.
- **Port 3105 closed after QA (`Get-NetTCPConnection -LocalPort 3105 -ErrorAction SilentlyContinue` empty):** `YES` (`AFTER_LISTEN=0`, `AFTER_ANY=0`).
- **Live health (`GET https://hub.ccpatio.com/api/health`):** `200`.

## 5. Deviations From The Plan

| Plan section | What changed | Why | Evidence (file:line) |
| :--- | :--- | :--- | :--- |
| §5.3 File manifest | `DeliveryOrderOpsClient` is co-located in `src/components/m/OfflineQueueBanner.tsx` rather than a separate component file. | Stays inside the `16`-file Phase 5 manifest product budget (`5` modify, `11` new). | `src/components/m/OfflineQueueBanner.tsx` |
| §5.1 item 1 / §5.3 | Legacy `tests/phase2-m-shell-route-matrix.test.ts` updated alongside the `16` Phase 5 files (`17` product files total). | Enumerates all `/m` and `/api/m` routes and pins `requireMobileStaff` calls; updated for the 4 new routes and target-based `/api/m/photos/sign` (`orders_delivery` vs `capture`). | `tests/phase2-m-shell-route-matrix.test.ts` |
| §5.2 Delivery photo storage | `delivery_assembly_proofs.storage_bucket` CHECK is `('photo-intake')` under `proofs/{wooOrderId}/{clientCaptureUuid}.jpg` (outside `staging/`). | Documented §5.2 ADR deviation from the phone plan's PDF-only `product-documents` default and public `product-images`; GPS-stripped via `processPhotoBytes`. | `src/server/db/migrations/0098_delivery_assembly_proofs.sql:23`, `src/server/orders/mobile-order-ops-service.ts:124` |
| §5.3 Order list filter | `listMobileOrders` uses `isNotNull(ecommerce_order_mirrors.needs_attention_at)` in SQL for `needsAttention=1` rather than filtering post-`LIMIT`. | Ensures older needs-attention orders past the top 50 rows remain visible. | `src/server/orders/mobile-order-ops-service.ts:523` |

## 6. Stage 4 Adversarial QC Findings & Repairs

Independent Stage 4 audit verified every `CLAIM-P5-*` against code, `git diff 119a5ce`, migrations `0098`/`0099` (unapplied), `_journal.json` (idx `100` & `101` pinned by tag after `0097`), read-only mirror isolation, and private proof storage (`commitStagedPhoto` forbidden outside Phase 3's `/api/m/photos/commit/route.ts`). Seven targeted repairs (R1–R7) were applied and verified:

| ID | Finding | Repair | Files |
| :--- | :--- | :--- | :--- |
| `R1` | `/api/m/delivery/[wooOrderId]` read the bounded request body before `requireMobileStaff` and `mobileDeliveryPilotEnabled()`. | Moved Layer 2 `requireMobileStaff(..., { requiredFeature: "orders_delivery" })` first and `mobileDeliveryPilotEnabled()` second, before `readBoundedText(request)`. | `src/app/api/m/delivery/[wooOrderId]/route.ts` |
| `R2` | `/api/m/photos/sign` with `target: "proof"` checked `mobileDeliveryPilotEnabled()` after MIME/byte-size checks. | Moved the `target === "proof" && !mobileDeliveryPilotEnabled()` `503` check right after `isCaptureTarget(target)` while keeping `capture` and `canEditCatalogMerchandising` checks intact. | `src/app/api/m/photos/sign/route.ts` |
| `R3` | Replaying an existing proof UUID or status idempotency key on a different `wooOrderId` could return the other order's record, and a failed/throwing `sendStatusMessage` returned `ok: true` or left `ghl_outcome: "pending"`. | Selected `woo_order_id` on idempotency lookups and returned `422 invalid_request` on cross-order mismatch; wrapped `sender()` in `try/catch` marking `ghl_outcome: "failed"`; returned `502 storage_error` when `!sendRes.ok`. | `src/server/orders/mobile-order-ops-service.ts` |
| `R4` | `Number(...)` coerced booleans/null/blank strings in crate audit dimensions. | Added `parseStrictPositiveNumber` in `recordCrateAudit`, strict parsing in `sanitizeOfflinePayload`, and blank guards in `handleSaveCrate`. | `src/server/orders/mobile-order-ops-service.ts`, `src/lib/m/offline-queue.ts`, `src/components/m/OfflineQueueBanner.tsx` |
| `R5` | Order detail 401 redirect bypassed `safeMobileNextTarget`, and `/m/login` `queue.clear()` lacked `.catch()`. | Passed the 401 `nextPath` through `safeMobileNextTarget()`, added `.catch(() => setPendingCount(0))` on `queue.clear()`, and added `data-m-customer-*` markers for QA redaction. | `src/app/(phone)/m/delivery/page.tsx`, `src/app/(phone)/m/delivery/[wooOrderId]/page.tsx`, `src/components/m/OfflineQueueBanner.tsx` |
| `R6` | Live sample order `30959` carries real contact fields, and the Phase 5 QC manifest lacked an offline-banner screenshot and crate preview step. | Added `redactCustomerPii`, raw phone-number leak regexes, inline `page.evaluate` checks (no named inner functions), `offline-queue-banner`, and `crate-preview` steps (waiting on `.m-notice[data-tone="info"]`). | `scripts/qa/generate-phase-qc-pdf.ts`, `scripts/qa/phase-5-qc-manifest.json` |
| `R7` | Regression coverage needed for R1–R4, `_journal.json` ordering via `findIndex`, and recursive forbidden-import scans. | Added R1–R4 tests, pinned `0098`/`0099` via `findIndex` after `0097`, and widened static scans across `src/app/(phone)/m`, `src/app/api/m`, `src/lib/m`, and `src/server/orders`. | `tests/phase5-orders-delivery-ops.test.ts` |

**Final Stage 4 Verification:**
- **Canonical gates:** `typecheck` `EXIT 0`, `lint` `EXIT 0`, `lint-qa-script` `EXIT 0`, `vitest` `EXIT 0` (`336 passed (336)` files; `4571 passed | 46 skipped (4617)` tests; `phase2b-anvil-brand-ghl-offboard.test.ts` `37` passed; `phase2-m-shell-route-matrix.test.ts` `79` passed; `phase5-orders-delivery-ops.test.ts` `28` passed), `build` `EXIT 0`.
- **Visual QC PDF (`output/pdf/CCPATIO_PHASE_5_QC_VISUAL_REPORT.pdf`):** `2,775,491` bytes, `10` pages, `views=29`, `failing views=0`, `egress BLOCK=0`, `preload=true` (`3` preload lines in UTF-8 `output/qa/3105-server.log`), `browser non-GET external aborted=0`, `partner probes=36 all 403=true` (`12` paths × `3` partner identities, no `Location`), `gates ok=true`, `vault clean=true`. All 10 pages visually inspected: clean layout, zero clipped cards, zero customer PII.
- **Leak scans & teardown:** `0` emails, `0` raw phone numbers, `0` tokens/JWTs/secrets/`postgres://`, `0` `"SHA-256"` / `"SHA 256"` across rendered report HTML (temporary `.html` removed after scan) and `output/qa/3105-server.log`. Port `3105` confirmed stopped (`PORT_3105_LISTEN=0`, `PORT_3105_ANY=0`). Live health `GET https://hub.ccpatio.com/api/health` returned `200`.

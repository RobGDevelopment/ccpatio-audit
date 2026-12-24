# PHASE 4 BUILDER AFTER-ACTION REPORT (AAR)

- **Branch:** `phase2/04-docs-and-approvals` (built by Stage 3; audited, repaired and sealed as one local commit on top of `44e0dce` by Stage 4; **not pushed**)
- **Base commit SHA:** `44e0dce` (the Stage 4 commit is its only child). `0526d93`, `696dabf`, `caff827`, `597dd9e`, `f45f658` and `44e0dce` were not moved. `stash@{0}`–`stash@{2}` untouched (3 entries).
- **Migration(s):** `0097_docs_center_collections_and_versions.sql` written to disk and journaled at idx `99` (`when 1798297200000`, after `0096` at idx `98`). **Not applied** to live Supabase. No `drizzle-kit push`, no DDL/DML run. Additive only: 5 `ADD COLUMN IF NOT EXISTS`, a guarded CHECK, one partial unique index, one new table with RLS on and PUBLIC/anon/authenticated revoked. No DROP, no GRANT, no ALTER TYPE.
- **Flags and verified defaults:**
  - `COLLECTION_DOCS_PICKER=unset` → `readonly`. Only the exact trimmed, case-insensitive value `on` enables Docs uploads and publishing (`collectionDocsPickerMode()`, `src/server/docs/unified-docs-service.ts:60`).
  - `REVIEW_DECK_WRITES=unset` → `readonly`. Only `on` accepts decisions (`reviewDeckWritesMode()`, `src/server/ecommerce/catalog-review-queue.ts:131`).
  - `HUB_FEATURE_GATE_MODE=unset` → `log` (unchanged from Phase 2.6).
  - `CATALOG_PUBLISH_MODE` / `WOO_CATALOG_PUBLISH_MODE` unset → Practice Mode via the existing `assertCatalogWriteAllowed()` (unchanged).
  - `MOBILE_APP_SHELL_ENABLED=unset` → off; `ENABLE_STANDALONE_EMAIL_OTP=unset` → off (unchanged).
- **NPM package budget:** `0` `package.json` / `package-lock.json` edits.
- **File budget:** `17` Phase 4 manifest product files (`6` modify, `11` new) + `2` required legacy test updates (`tests/phase2-m-shell-route-matrix.test.ts`, `tests/phase2c-staff-invites-feature-grants.test.ts`) = `19` product files, **plus `3` out-of-manifest legacy callers edited by Stage 4 repairs R1/R5** (`src/app/embed/admin/master-catalog/actions.ts`, `src/server/ecommerce/woo-pull-feed.ts`, `src/app/api/ecommerce/customer-documents/[id]/download/route.ts`; deviation 1 and 7, §6) = `22` product files. Outside the product budget (D-12): `scripts/qa/phase-4-qc-manifest.json` (new) and this AAR (new). `scripts/qa/generate-phase-qc-pdf.ts` is unchanged.
- **Brand boundary scan: 0 hits.** `findInternalBrandLeak()` returns `[]` for `src/server/pim/tear-sheet.ts`, `src/server/ecommerce/customer-documents.ts`, `src/server/docs/unified-docs-service.ts`, `src/app/docs/specs/[slug]/route.ts` and the extracted text of a generated tear sheet. No Phase 4 file imports `src/lib/brand/anvil-config.ts`; the importer allow-list is still exactly the sealed 6 files (`/m/apps/page.tsx` already on it, import unchanged). `findBannedUiJargon()` returns `[]` for every `M_COPY` value, the JSX text of every Phase 4 screen, and every rendered `:3105` view.

| Path | Tag |
| :--- | :--- |
| `src/server/db/schema.ts` | EXISTING (modify — 0097 columns on the single canonical model, `CUSTOMER_DOC_CORE_COLUMNS`, `collection_document_exclusions`) |
| `src/server/db/migrations/meta/_journal.json` | EXISTING (modify — idx 99 appended) |
| `src/server/ecommerce/customer-documents.ts` | EXISTING (modify — pure helpers appended) |
| `src/server/pim/tear-sheet.ts` | EXISTING (modify) |
| `src/lib/m/m-copy.ts` | EXISTING (modify — keys appended) |
| `src/app/(phone)/m/apps/page.tsx` | EXISTING (modify) |
| `src/server/db/migrations/0097_docs_center_collections_and_versions.sql` | NEW (create) |
| `src/server/docs/unified-docs-service.ts` | NEW (create) |
| `src/server/ecommerce/catalog-review-queue.ts` | NEW (create) |
| `src/app/docs/specs/[slug]/route.ts` | NEW (create) |
| `src/app/api/m/docs/private/[docId]/[filename]/route.ts` | NEW (create) |
| `src/app/api/m/docs/customer/route.ts` | NEW (create) |
| `src/app/api/m/review/decide/route.ts` | NEW (create) |
| `src/app/(phone)/m/docs/page.tsx` | NEW (create) |
| `src/app/(phone)/m/review/page.tsx` | NEW (create) |
| `src/components/m/ReviewDiffCard.tsx` | NEW (create) |
| `tests/phase4-docs-and-review.test.ts` | NEW (create) |
| `tests/phase2-m-shell-route-matrix.test.ts` | EXISTING (legacy test update) |
| `tests/phase2c-staff-invites-feature-grants.test.ts` | EXISTING (legacy test update) |
| `src/app/embed/admin/master-catalog/actions.ts` | EXISTING (Stage 4 R1 — core projections + raw core insert; out of manifest) |
| `src/server/ecommerce/woo-pull-feed.ts` | EXISTING (Stage 4 R1 — core projections; out of manifest) |
| `src/app/api/ecommerce/customer-documents/[id]/download/route.ts` | EXISTING (Stage 4 R5 — bucket-aware signing; out of manifest) |

## 1. Verifiable Implementation Claims

All paired tests live in `tests/phase4-docs-and-review.test.ts` unless named otherwise.

| ID | File:line | What | Safety property | Flag | Paired test |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `CLAIM-P4-01` | `src/server/db/migrations/0097_docs_center_collections_and_versions.sql`, `_journal.json:698-704` | 0097 SQL + journal idx 99 | Additive only; not applied | — | `0097 is additive only and matches §4.4`; `is journaled at idx 99 right after 0096`; `sre-hardening-check` journal invariants |
| `CLAIM-P4-02` | `src/server/db/schema.ts:2002`, `:2057`, `:2100` | **(Repaired, R1)** ONE `ecommerce_customer_documents` model (0071 + 0097 columns, `is_published` default `true`), `CUSTOMER_DOC_CORE_COLUMNS` (the 14 0071 columns) and `collection_document_exclusions` | Every legacy caller (desktop actions, Woo feed, download route) selects/returns the core projection; the desktop insert is a raw core-column insert (`insertCustomerDocumentCoreRow`, `unified-docs-service.ts:653`), so no 0097 column is named pre-migration; `db:drift:live` sees all 19 columns | — | `R1: ONE Drizzle model…`; `R1: real Drizzle SQL…`; `R1: the desktop insert path names zero 0097 columns…`; `R1: no caller anywhere in src does a bare select…` |
| `CLAIM-P4-03` | `src/server/docs/unified-docs-service.ts:91` | One cached `LIMIT 0` probe (ready forever, pending 60 s), outside transactions; 42703/42P01 via existing classifiers | Pre-0097 reads use the core projection only; writes answer `pending_migration` | — | `probe: pending_migration is cached for 60 s…`; `42703 and 42P01…classify as schema drift`; `pre-0097 shelves read only 0071 columns…` |
| `CLAIM-P4-04` | `src/server/docs/unified-docs-service.ts:290` | Two shelves + collection previews, "Applies to N items" | Never throws (`unavailable`), every select `LIMIT`-bounded | — | `pre-0097 shelves…`; `zero bare selects…` (per-statement LIMIT check) |
| `CLAIM-P4-05` | `src/server/ecommerce/customer-documents.ts:314`, `unified-docs-service.ts:623` | `/m` drafts: explicit `is_published:false`, `product-documents`, version 1, empty tag/category scope | Drafts never reach the public Woo document feed | — | `drafts are explicit…`; `create-draft inserts is_published:false…` |
| `CLAIM-P4-06` | `src/app/docs/specs/[slug]/route.ts:78`, `unified-docs-service.ts:390`, `:566` | `/docs/specs/<slug>` GET/HEAD streams bytes (200/206/416), allow-listed headers, `inline`, public s-maxage | 0 `Location` headers, 0 storage URLs; invalid slug → 404 with 0 DB reads; pre-0097 → 404; QA egress → 503 before signing | `QA_EGRESS_BLOCK` | `GET 200…`; `GET 206 with Range, HEAD…, 416`; `404 for invalid slugs…`; `QA egress block answers 503…`; `non-2xx upstream never leaks` |
| `CLAIM-P4-07` | `src/app/api/m/docs/private/[docId]/[filename]/route.ts` | Private staff viewer (`docs` tool), `private, no-store` | Partners 403 first; no redirect | — | `private viewer: partner 403, staff 200…`; route matrix |
| `CLAIM-P4-08` | `src/app/api/m/docs/customer/route.ts:65`; `unified-docs-service.ts:700`, `:739`, `:474` | sign-upload / create-draft / publish / exclude; publish copies to `product-specs` under a 128-bit key with CAS on `version_number`; **(R4)** a slug-less draft gets its share slug on publish; **(R5)** the legacy download route signs from the row's bucket | 503 `pending_migration` → 423 readonly → editor 403 → QA egress 503; CAS loss → 409 + copy removed | `COLLECTION_DOCS_PICKER` | `pre-0097: 503 pending_migration…`; `…readonly (default) → 423…`; `partners 403 first; non-editors 403…`; `publish copies to product-specs…`; `R4: publishing a slug-less draft…`; `R5: the legacy Woo download route signs from the row's bucket…` |
| `CLAIM-P4-09` | `src/server/pim/tear-sheet.ts:74`, `:59`, `:25` | Net dims via `resolveRosterNetDims` + explicit `catalog_ship_profiles` read; invariant throws `TearSheetCrateDimsError`; "CC Patio · ccpatio.com" footer | Never prints crate size; customer brand only | — | `buildTearSheetDimensionParts uses the build size…`; `assertTearSheetDimsNotCrated throws…`; `generateTearSheetPdf renders net dims, the CC Patio brand line…`; `…refuses to print the crate size…`; `customer-facing modules never import the internal brand config…` |
| `CLAIM-P4-10` | `src/server/ecommerce/catalog-review-queue.ts:76`, `:90`, `:418`, `:432`, `:623` | 11 buckets, `BATCH_ELIGIBLE` (5), pure `buildReviewQueue` from existing helpers + harvest; **(R2)** blank Hub Aluminum MSRP is Hub-derived (active + website-linked); the 4 lists that truly need website data report "waiting for website check" | Zero Woo HTTP; zero price keys in any card | — | `bucket set, BATCH_ELIGIBLE set…`; `Hub SEO card…`; `committed snapshot parity…`; `website crate size and price cards…`; `decided cards…leave the queue`; `R2: blank Hub Aluminum MSRP is a Hub fact…`; `R2: committed snapshot keys…` |
| `CLAIM-P4-11` | `src/server/ecommerce/catalog-review-queue.ts:871`, `:793` | `decideReviewCard`: price-key guard (422), batch guard (422), verified approver (403), operator lock + CAS (409), CAS SEO update, one audit row per card sharing a batch id | Price lists record only; nothing written before all checks pass | `REVIEW_DECK_WRITES` | `batch on a non-batch bucket → 422…`; `any price key anywhere…→ 422…`; `price decisions record only…`; `operator-locked approve → 409…`; `SEO approve: CAS Hub update…` |
| `CLAIM-P4-12` | `src/server/ecommerce/catalog-review-queue.ts:1014` | Undo through `undoPortalAuditBatch(batchId, actor, { requireActorEmail })`; flat `seo_description` + entity id/sku before_state restores via existing normalisation | Own-session only, all-or-nothing | — | `undo goes through undoPortalAuditBatch…`; `SEO approve…before_state restorable by undo` |
| `CLAIM-P4-13` | `src/app/api/m/review/decide/route.ts:71`, `:79-84`, `:86`, `:90` | bounded read → auth (`review`) → **(R3)** partner 403 → approver 403 on the verified email → 413 → 423 → JSON → decide/undo | Raw error text never echoed | `REVIEW_DECK_WRITES` | `REVIEW_DECK_WRITES readonly (default) → 423…`; `413 before validation…`; `server failures answer plain English…`; `R3: the route gates decide AND undo on the verified email before 413/423…` |
| `CLAIM-P4-14` | `tests/phase4-docs-and-review.test.ts:1373` | 5-approver matrix through the real `requireMobileStaff` with minted tokens and the real proxy | 3 internal approvers 200; 2 PrimeView approvers + outside partner 403 `partner_isolated`, no Location, 0 writes | — | `internal approvers: 200…(Practice Mode, zero website HTTP)`; `PrimeView approvers…403 partner_isolated on every Phase 4 route…`; `a non-approver internal staff member gets 403 not_approver` |
| `CLAIM-P4-15` | `src/app/(phone)/m/docs/page.tsx`, `src/app/(phone)/m/review/page.tsx`, `src/components/m/ReviewDiffCard.tsx` | Docs shelves (read-only pre-0097), review overview/cards (120–155 count, price gap callout, Net vs Crate +4), explicit buttons, 8 s Undo, Practice preview (`?preview=1`) | Exact Phase 2.6 failure order; client file has no server imports or browser storage | both | `Phase 4 pages keep the exact Phase 2.6 failure order…`; `findBannedUiJargon is []…`; route matrix |
| `CLAIM-P4-16` | `src/app/(phone)/m/apps/page.tsx:181`, `:184`, `:217` | Docs/Review tiles gated by `auth.staff.features`; pending badge only for `canApproveCatalog` | Badge read is bounded and never throws | — | `Phase 4 pages keep…` (tile/badge gating asserts); :3105 `/m/apps` |
| `CLAIM-P4-17` | `tests/phase2-m-shell-route-matrix.test.ts`, `tests/phase2c-staff-invites-feature-grants.test.ts` | 5 new routes classified (`docs`/`review`), literal `requireMobileStaff` pathnames; 0096 journal assert pinned by tag via `findIndex` | — | — | both files green |

## 2. Zero-Touch Vault Proof (must print nothing)

`git diff --stat main -- src/inngest/woo-order.ts src/app/api/webhooks/woocommerce/route.ts src/inngest/clover-sync.ts src/app/api/webhooks/clover/route.ts src/server/integrations/clover src/server/integrations/qbo src/server/ledger src/lib/qbo-queue.ts src/server/sre/saga.ts src/server/sre/saga-store.ts src/server/woocommerce/order-saga-claim.ts src/server/woocommerce/ledger-leg.ts` → **empty** (0 lines).

`git status --short -- .env .env.local .env.test.local` → empty. `src/proxy.ts`, `src/lib/brand/anvil-config.ts`, `src/app/api/auth/staff/members/route.ts`, `src/app/(phone)/m/m-theme.css`, `docs/plans/*`, `output/pdf/*`, `SEO/` and `scripts/audit/all-eo-forensic-audit.ts` are unchanged.

## 3. Build, Typecheck, Lint & Test Outputs (Stage 3 run; Stage 4 final-tree results in §6.4)

| Gate | Result |
| :--- | :--- |
| `npx vitest run --maxWorkers=4` | `EXIT 0` — 335 files passed; 4532 passed, 46 skipped (the same env-gated set as Phase 3; 0 new skips) |
| `npm run typecheck` | `EXIT 0` |
| `npm run lint` | `EXIT 0` (`--max-warnings=0`) |
| `npx eslint scripts/qa/generate-phase-qc-pdf.ts --max-warnings=0` | `EXIT 0` |
| `npm run build` (log/readonly env in-process) | `EXIT 0`; new dynamic routes `/m/docs`, `/m/review`, `/docs/specs/[slug]`, `/api/m/docs/customer`, `/api/m/docs/private/[docId]/[filename]`, `/api/m/review/decide` |
| `git diff --check` | clean; no CRLF / BOM / trailing whitespace in new or changed lines |

## 4. Passive :3105 Zero-Egress Proof (Stage 3 run; Stage 4 results in §6.5)

Ran `next start -p 3105` with `QA_EGRESS_BLOCK=1`, all ledger/sync modes `log`, `MOBILE_APP_SHELL_ENABLED=1`, `ENABLE_STANDALONE_EMAIL_OTP=0`, `HUB_FEATURE_GATE_MODE=log`, `COLLECTION_DOCS_PICKER=readonly`, `REVIEW_DECK_WRITES=readonly`, `CAMERA_QUALITY_GATE_MODE=advisory_only` and the egress preload, against the live database **without 0097**. Tokens were minted in-process; no tokens or emails were printed. `output/pdf/*` was not touched.

- `[qa-egress] preload active block=true`: 3 lines. `[qa-egress] BLOCK`: **0**. Server log errors: 0.
- `/m/apps` 200: Docs and Review tiles present, pending badge `226`.
- `/m/docs` 200 (**no 500 pre-0097**): `data-m-docs-status="pending_migration"`, "Database upgrade pending" banner, both shelves (live data has 0 customer documents and 0 PDF assets), 24 collections with "Applies to" counts, no upload controls.
- `/m/review` 200: counts — Hub descriptions cut off 206, body copy duplicate groups 2, website shows crate size 2, height +4 1, typo 15; website-description and price lists show "waiting for website check". `?bucket=seo_hub_truncated` renders 25 cards with character counts; `&preview=1` opens the Practice Mode dialog.
- `POST /api/m/review/decide` → 423 `review_readonly`; `POST /api/m/docs/customer` → 503 `pending_migration`.
- `/docs/specs/<nonexistent>` GET → 404, `HEAD /docs/specs/..%2Fsecret` → 404; no `Location`, no storage URL.
- Partner probes: **30/30** 403 with no `Location` (10 paths × PrimeView staff token, outside staff token, PrimeView Partner Portal session).
- Geometry at 390×844: all visible taps ≥ 48 px, 0 inputs under 16 px, 0 horizontal overflow, 0 console errors. Raw email hits: 0. Jargon: `[]`.
- Server stopped; port 3105 closed (`Get-NetTCPConnection` empty). `GET https://hub.ccpatio.com/api/health` → `200`.

## 5. Deviations From The Plan

1. **~~Dual Drizzle model instead of editing legacy callers.~~ Resolved by Stage 4 (R1).** The legacy `ecommerce_customer_documents` model stays at its 14 0071 columns; a second model over the same table (`ecommerce_customer_documents_docs_center`) carries the 0097 columns and is used only by `unified-docs-service.ts`, always behind the probe. This keeps the out-of-manifest desktop actions, Woo feed and download route free of 0097 column names before the migration without touching them. Static tests pin both column sets and the single user. **Stage 4 resolution:** rejected. Two `pgTable` exports over one table break plan line 1757 ("add the 0097 columns to `ecommerce_customer_documents`") and hide one model from `db:drift:live` (`expectedSchemaColumns()` keys a Map by table name, so the second model silently overwrote the first). Collapsed to one canonical model; the 3 out-of-manifest legacy callers now use `CUSTOMER_DOC_CORE_COLUMNS` and the raw core insert (ADR-2c.3 / plan §4.5 r3 pattern). Justified out-of-manifest edits: `actions.ts` (+26/−26, CRLF kept on unchanged lines), `woo-pull-feed.ts` (+6/−4), download route (R5).
2. **Client widgets in one file.** `DocShareSheetButton`, `DocsUploadForm`, `DocPublishButton` and `ReviewDeck` live in `src/components/m/ReviewDiffCard.tsx` to hold the 17-file budget.
3. **Hub SEO apply is a direct CAS update** (`applyHubSeoDescription`: `seo_description` only, `WHERE id AND seo_description = before AND not archived AND not operator-locked`, `version + 1`) instead of calling `saveListingSeo` from the desktop actions module (a 10k-line server-actions file with embed-session auth). Audit + undo use the existing portal audit helpers.
4. **Website-side data comes only from the committed harvest snapshot** (zero live Woo HTTP). It has no website SEO meta, no website prices and dimensions for only 83 SKUs. So `seo_woo_blank`, `seo_woo_ellipsis`, `price_rounding` and `price_major` show "waiting for the next read-only website check" instead of zero (Stage 4 R2: `msrp_blank_aluminum` is a Hub fact and is now listed from active, website-linked Hub rows with a null `aluminum_msrp`; a bounded read-only count found 13 such rows against the plan preview of 11), and the dims counts (2 / 0 / 1 / 15) differ from the plan's live-Woo preview counts (38 / 24 / 7 / 3). The Hub-only bucket matches the plan (206 cut-off Hub descriptions) and body copy duplicates match (2 groups). "Snapshot bucket-count parity" is tested as: every snapshot dimension conflict lands in exactly one size bucket, and summary counts equal card counts.
5. **Docs write ordering:** `pending_migration` (503) is checked before `COLLECTION_DOCS_PICKER` readonly (423), so a pre-0097 database always shows the banner reason.
6. **Approver check uses the verified Layer 2 principal** (`requireMobileStaff` re-resolves the roster), then `canApproveCatalogProducts` + the partner check run again inside `decideReviewCard`. `upgradeToVerifiedCatalogApprover` is not called separately because the `/m` principal is already the verified identity. **Stage 4:** verified — `upgradeToVerifiedCatalogApprover` (`staff-auth.ts:242`) only re-resolves the same DB-verified staff row, so skipping it loses nothing. The route itself now also runs the partner + `canApproveCatalogProducts` gate on that verified email before 413/423, for decide and undo (R3).
7. **Legacy download route:** `/api/ecommerce/customer-documents/[id]/download` still signs from `product-documents`. A document published from `/m` moves to `product-specs`, but `/m` drafts have no SKU/tag/category scope, so they never appear in the Woo document feed that links to that route. **Stage 4 resolution:** rejected. A desktop-created draft (with SKU/tag scope) can be made live from `/m`, which moves it to `product-specs`, and it then appears in the Woo feed with a link that signed against the wrong bucket. The route now asks `customerDocumentStorageBucket()` (probe-gated; pre-0097 it is `product-documents` and names no 0097 column) and keeps its 302 contract (R5).
8. **Two legacy test updates** (route matrix classification for the 5 new routes; 0096 journal assertion pinned by tag via `findIndex`), counted in the 19-file budget.
9. **Private viewer route** `/api/m/docs/private/[docId]/[filename]` streams drafts and shop documents, so `AssetSheet` never needs a storage URL.

## 6. Stage 4 Adversarial QC Findings & Repairs

Stage 4 re-verified every `CLAIM-P4-*` against the code (not this report), repaired 5 defects, added 9 regression tests (each fails on the Stage 3 tree), re-ran every gate on the final tree and re-ran the passive `:3105` visual QC. §3/§4 above are the Stage 3 runs; the numbers below are the Stage 4 runs and supersede them.

### 6.1 Repairs

| ID | Defect | Impact | Fix | Regression test(s) |
| :--- | :--- | :--- | :--- | :--- |
| R1 | Two `pgTable("ecommerce_customer_documents")` exports (legacy 14-column model + `ecommerce_customer_documents_docs_center`). | Breaks plan line 1757 (one model with the 0097 columns). `expectedSchemaColumns()` (`src/server/db/schema-drift.ts`) keys a Map by table name, so `db:drift:live` saw only one of the two models and could not check all 19 columns. | One canonical model (`schema.ts:2002`, `is_published` default `true`, self-referencing `supersedes_doc_id`, slug unique index, bucket CHECK); `CUSTOMER_DOC_CORE_COLUMNS` (`:2057`) + `EcommerceCustomerDocumentCoreRow`. Legacy callers: desktop list/update use the core projection and core `.returning()`; desktop confirm-upload uses `insertCustomerDocumentCoreRow` (raw 13-column insert + core read-back, ADR-2c.3 pattern) because a Drizzle insert names every modelled column; Woo pull feed uses the core projection. Only `/m` drafts use the full-model insert, after the route's `ready` probe. | `R1: ONE Drizzle model…`; `R1: real Drizzle SQL…` (pg-proxy `toSQL` proves bare select/returning/insert name 0097 columns and the safe forms do not); `R1: the desktop insert path names zero 0097 columns…`; `R1: no caller anywhere in src does a bare select…` (src-wide scan, LIMIT check, ready check before the draft insert) |
| R2 | `msrp_blank_aluminum` was marked unavailable ("waiting for website check") although a blank Hub `aluminum_msrp` is a Hub fact. | Approvers saw a dash for a list with real work (13 active website-linked listings). | Hub-derived: active (`is_active !== false`) listings with a null Hub price and a website SKU or a harvest match (`catalog-review-queue.ts:432`, `:472`, loader reads `is_active` at `:623`). Price-gap and website-SEO lists stay honestly "waiting": the committed snapshot has no comparable regular prices and no stored Woo SEO meta. | `R2: blank Hub Aluminum MSRP is a Hub fact…`; `R2: committed snapshot keys are the RawHarvestJson names…` |
| R3 | `POST /api/m/review/decide` had no route-level approver gate; only `decideReviewCard` checked it. | A non-approver with the `review` tool got 413/423 instead of 403, and the undo branch relied only on batch ownership. | Partner check + `canApproveCatalogProducts` on the DB-verified `auth.staff.email` right after Layer 2, before 413/423, covering decide and undo (`decide/route.ts:79-84`). The principal's `canApproveCatalog` flag and the body are never trusted. | `R3: the route gates decide AND undo on the verified email before 413/423…` |
| R4 | Publishing a slug-less draft (every desktop-created document; 0097 backfills no slug) produced a live document with no share link. | "Make live" on a desktop document would succeed with nothing to share. | `publishCustomerDocument` sets `slug = coalesce(slug, buildCustomerSpecSlug(title, id))` in the same CAS update (`unified-docs-service.ts:739`). | `R4: publishing a slug-less draft…` |
| R5 | `/api/ecommerce/customer-documents/[id]/download` always signed against `product-documents`. | A desktop document (with SKU/tag scope, so in the Woo feed) made live from `/m` moves to `product-specs`; its storefront download link would break. | `customerDocumentStorageBucket()` (`unified-docs-service.ts:474`): probe-gated, pre-0097 returns `product-documents` without naming a 0097 column; post-0097 reads the row's `storage_bucket`. The route keeps its 302 contract (`route.ts:47`). | `R5: the legacy Woo download route signs from the row's bucket…` |

Out-of-manifest edits (justified in §5 deviations 1 and 7): `src/app/embed/admin/master-catalog/actions.ts` (+26/−26; the file has mixed line endings, unchanged lines keep their original CRLF), `src/server/ecommerce/woo-pull-feed.ts` (+6/−4), `src/app/api/ecommerce/customer-documents/[id]/download/route.ts`. QC tooling: `scripts/qa/generate-phase-qc-pdf.ts` gains an optional `scrollToSelector` screen field (+8 lines) so review cards are on screen in the PDF.

### 6.2 Claims verified unchanged

- 0097 SQL matches plan §4.4: 5 `ADD COLUMN IF NOT EXISTS`, guarded CHECK, partial unique index, `collection_document_exclusions` with RLS on and `REVOKE` from PUBLIC/anon/authenticated; 0 GRANT, 0 DROP. Journal idx 99, `when 1798297200000`, `version "7"`, `breakpoints true`. Not applied. The phase2c test pins 0096 by tag via `findIndex`.
- Probe: one cached `LIMIT 0` select, pending cached 60 s, ready cached forever, resolved outside transactions, `isUndefinedColumnError` / `SCHEMA_DRIFT_PG_CODES` reused.
- Review queue: `BATCH_ELIGIBLE` (5) → 422 `batch_not_allowed`; any price key → 422; operator lock → 409; stale CAS token → 409 with the fresh card; SEO apply is a CAS update that also rejects archived and operator-locked rows; one audit row per card sharing a `batchId`; undo via `undoPortalAuditBatch(..., { requireActorEmail })` plus a review-batch check; audit actor `{ email, label }` matches desktop. Zero Woo HTTP (static import scan + socket-free Practice Mode test).
- Approver identity: `requireMobileStaff` re-resolves the roster (DB-verified email); `upgradeToVerifiedCatalogApprover` only re-resolves the same row, so skipping it loses nothing.
- Brand boundary: no Phase 4 file imports `anvil-config.ts`; the importer list is still exactly the sealed 6 files (`scripts/qa/generate-phase-qc-pdf.ts`, `/m/apps/page.tsx`, `/m/icon/[size]/route.tsx`, `/m/layout.tsx`, `/m/login/page.tsx`, `src/app/manifest.ts`). Tear sheet: net dims via `resolveRosterNetDims`, crate invariant throws, footer "CC Patio · ccpatio.com". **Brand boundary scan: 0 hits** (internal brand words in tear sheet, document service, spec route, review queue, review/docs screens and `/api/m/*`).
- Streaming: `/docs/specs/<slug>` validates the slug before any DB read, answers 200/206/416 with allow-listed headers and `inline`, never a `Location` or storage URL; QA egress 503 comes after the lookup and before signing. The private viewer ignores the filename segment and serves PDF kinds only.
- Layer 2 order and bounded bodies match the sealed Phase 3 routes (declared `content-length` over the cap is never read; same helper shape as `/api/m/photos/*`). Errors are `M_COPY` plain English; raw error text is never echoed.
- Observation, not changed: a multi-card SEO batch is not atomic if a later card loses its CAS race (the route answers 409 with `batchId` and what was recorded, and Undo reverts the recorded part). Writes stay `readonly` by default.

### 6.3 Skip delta

46 skipped, the same count as the Phase 3 seal and as the Stage 3 run (env-gated storefront plugin, deposit, family-variant, portal-audit, partner-flea, zero-trust and dims suites). 0 new skips; `tests/phase4-docs-and-review.test.ts` has 0 skips (54 tests).

### 6.4 Gates (final tree, logs in `output/qa/`, each with an `EXIT n` trailer)

| Gate | Result |
| :--- | :--- |
| `npx vitest run --maxWorkers=4` | `EXIT 0` — 335 files passed; 4539 passed, 46 skipped (4585) |
| `npm run typecheck` | `EXIT 0` |
| `npm run lint` | `EXIT 0` |
| `npx eslint scripts/qa/generate-phase-qc-pdf.ts --max-warnings=0` | `EXIT 0` (re-run after the `scrollToSelector` edit) |
| `npm run build` (log/readonly env in-process) | `EXIT 0`; `/m/docs`, `/m/review`, `/docs/specs/[slug]`, `/api/m/docs/customer`, `/api/m/docs/private/[docId]/[filename]`, `/api/m/review/decide` listed |
| `git diff --cached --check` | clean |

### 6.5 Passive :3105, visual PDF, leak scan

- `next start -p 3105` with `QA_EGRESS_BLOCK=1`, all ledger/sync modes `log`, `HUB_FEATURE_GATE_MODE=log`, `COLLECTION_DOCS_PICKER=readonly`, `REVIEW_DECK_WRITES=readonly` and the egress preload, against the live database **without 0097**. `[qa-egress] preload active block=true`: 3; `[qa-egress] BLOCK`: **0**; browser non-GET external requests aborted: 0.
- `output/pdf/CCPATIO_PHASE_4_QC_VISUAL_REPORT.pdf`: 12 pages, 29 views (7 screens × 390×844 / 412×915 × Showroom Dark / Arizona Daylight + the partner screen), **0 failing**; 0 overflow, 0 inputs under 16 px, 0 taps under 48 px, 0 jargon, 0 brand problems; gates and vault clean. Screens: `/m/apps` Docs + Review tiles with the waiting badge; `/m/docs` "Database upgrade pending" banner with both shelves and collections, no upload control, HTTP 200; `/m/review` overview (11 lists, blank Hub Aluminum MSRP 13); 25 SEO cards, all 120–155 characters with before/after; blank-MSRP price cards ("Records your decision only"); website-crate dims cards (net vs crate, +4 in note); Practice Mode preview dialog; partner screen ("CC Patio" only).
- Partner probes: **30/30** HTTP 403 with no `Location` (10 paths × PrimeView staff token, outside partner staff token, PrimeView Partner Portal session).
- Leak scan of the report HTML/text, PDF, `3105-server.log`, `3105-stdout.log`, `pdf-run.log`: 0 emails, 0 session tokens, 0 JWTs, 0 connection strings, 0 API keys, 0 hash-algorithm literals, 0 storage hosts or public storage paths.
- Server stopped; port 3105 closed (`Get-NetTCPConnection` empty). `GET https://hub.ccpatio.com/api/health` → `200`.

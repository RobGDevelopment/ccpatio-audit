# Phase 7 Builder AAR — Lead times, Tenjam brand, strict feed gate and WordPress plugin v1.8.23

- **Branch:** `phase2/07-all-eo-leadtimes-wp-plugin` (cut from `main` at `ac70d06`). Builder left all changes uncommitted; Stage 4 QC (§9) repaired 11 defects and sealed **one local commit** (no push).
- **Base commit:** `ac70d06` (live on hub.ccpatio.com).
- **Migration:** `0101_catalog_lead_time_rules` journaled at idx 103 (`when` 1798642800000). **Not applied** (live DB stays at 0100-or-earlier). Additive only: `CREATE TABLE IF NOT EXISTS`, RLS on, `REVOKE ALL` from PUBLIC and (guarded) anon/authenticated, 0 GRANT / DROP / DML.
- **Flags:** no new env var. Reuses `CATALOG_PUBLISH_MODE` + `WOO_CATALOG_PUBLISH_MODE` (Website Push Lock), `QA_EGRESS_BLOCK`, `ALL_EO_MODE`. Plugin switches `ccpatio_hub_jsonld_live` and `ccpatio_hub_llms_proxy` are WP options that default **OFF**.
- **Owner lift:** the Phase 6 zero-touch on `src/server/shipping/woo-shipping-plugin-zip.ts` was lifted by the owner for this phase only; the Phase 6 guard tests now pin that file at the Phase 6 seal (`3b031c0`) instead of the working tree.
- **State:** no commit, push, PR, deploy, `npm install`, `drizzle-kit push`, live DDL/DML, Woo/WP/GHL/Katana/Clover/QBO/FedEx call or Storage write. One read-only GET of a public ccpatio.com product page (+ its public W3D viewer scripts) for the 3D guard comparison (§7).

## 1. Claims

| Claim | Evidence (file:line) | Paired test (`tests/phase7-all-eo-leadtimes-plugin.test.ts`) |
| --- | --- | --- |
| CLAIM-P7-01 Additive migration 0101 + journal idx 103 + Drizzle model with RLS, unique `(scope_type, scope_key)` and 3 checks | `src/server/db/migrations/0101_catalog_lead_time_rules.sql:29-34`; `src/server/db/migrations/meta/_journal.json:727`; `src/server/db/schema.ts:3550`, `:3580` | `:142`, `:154`, `:162` |
| CLAIM-P7-02 Pre-migration safe: cached `LIMIT 0` probe, 42P01/42703 → `pending_migration`, defaults used, never throws; studio maps writes to HTTP 503 with plain copy | `src/server/ecommerce/lead-time-service.ts:45`, `:72`, `:119`, `:186` | `:188`, `:196`, `:214` |
| CLAIM-P7-03 Defaults in-house 30–40 "Built to order in 6–8 weeks", third-party 20 "Ships in 20 business days"; precedence global_sku → family_sku → vendor → origin default; validation (1–180 days, min ≤ max, label 3–80 chars, banned internal brand terms) | `src/server/ecommerce/lead-time-rules-pure.ts:39`, `:123`, `:132`, `:215` (family lookup for feeds `:193`) | `:239`, `:247`, `:255`, `:262`, `:273` |
| CLAIM-P7-04 Surgical Woo payload stamps `_ccpatio_lead_time_min/max/label/origin` meta on every family push | `src/server/woocommerce/woo-catalog-sync.ts:968`; `src/app/embed/admin/master-catalog/actions.ts:3482` (vendor `:3489`); `lead-time-rules-pure.ts:273` | `:280` |
| CLAIM-P7-05 RBAC: signed-out 401; partners read-only (403 on save/sync/normalize, editor email hidden); internal approvers / Hub admins only, identity from the signed session; website sync answers 423 in Practice before any other check; max 10 SKUs | `src/server/ecommerce/lead-time-studio.ts:72`, `:219`, `:251`, `:257`; `src/app/api/ecommerce/lead-times/route.ts:42`, `:48`; `src/app/embed/admin/master-catalog/lead-time-actions.ts:36-70` | `:318`, `:329`, `:341`, `:361` |
| CLAIM-P7-06 Every save audited (`catalog_lead_time_rule_saved`) and busts the Woo pull-feed cache | `lead-time-studio.ts:219` | `:329` |
| CLAIM-P7-07 Desktop "Build & Ship Lead Times" studio + drawer lead-time line | `src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx:1900`; `PortalProductDrawer.tsx:1353`; `LeadTimeStudioModal.tsx` | :3105 video steps 03/04 |
| CLAIM-P7-08 Tenjam unification: Merchant XML, JSON-LD, llms.txt, llms-full.txt print `Tenjam`; legacy vendor name never public | `src/server/seo/public-vendor-brand.ts:21`; `src/server/seo/public-catalog-feeds.ts:334` | `:375`, `:382` |
| CLAIM-P7-09 Vendor rename is an audited, idempotent server action (bounded 500, `catalog_vendor_names_normalized`); **not run**; no migration carries DML | `lead-time-studio.ts:289`, `:324`; `lead-time-actions.ts:70` | `:396`, `:425` |
| CLAIM-P7-10 Strict feed gate — **amended by Stage 4 (R3): live (`phase_1`) only**. The builder's second "certified pushed holding" path was removed; a certified holding row reaches the feeds only after the live push promotes it to `phase_1` (CLAIM-P7-12). Holding rows are held back with "Not live on website yet — awaiting completed data, Mia approval, and website push" | `public-catalog-feeds.ts:306` (report-only helper `:295`); `src/lib/m/m-copy.ts:29` | `:437`, `:448`, `:454` |
| CLAIM-P7-11 Per-item handling days: Merchant `g:min/max_handling_time` and JSON-LD `OfferShippingDetails.handlingTime` from the resolved lead time (30/40 in-house, 20/20 third-party); llms-full lists "Build and ship time" | `public-catalog-feeds.ts:145`, `:654`, `:775`; `src/server/seo/all-eo-entity-graph.ts:89` | `:467` |
| CLAIM-P7-12 Certified holding → live: an explicitly Mia-approved, fully ready holding row is pushed as `phase_1`; `launch_phase` is promoted only after a successful live (non-Practice) push of a published parent; Practice / dry-run / failure never promote; unreadable review queue fails closed | `src/server/ecommerce/woo-parent-publish-gate-pure.ts:331` (curated copy required `:343`), `:354`, `:373`; `src/server/ecommerce/holding-promotion.ts`; `actions.ts:3229`, `:3762`, `:3769` | `:507`, `:511`, `:518`, `:527`, `:539` |
| CLAIM-P7-13 Plugin v1.8.23 pins (version, UX tag, meta, README stable tag + changelog) | `src/server/shipping/hub-shipping-plugin-version.ts`; `woo-shipping-plugin-zip.ts` | `:628` |
| CLAIM-P7-14 3D texture guard: identical `applySwatchTexture`/`applyTexture` calls in one animation frame apply once; a different texture applies at once; never double-wraps; legacy guard kept | `woo-shipping-plugin-zip.ts:9247` (per-host marker `:9240`), `:8860` | `:642`, `:658` |
| CLAIM-P7-15 Hub JSON-LD bridge (switch OFF by default): 2.5 s fetch, 1 h transient / 5 min negative, `@context`/`@graph` validated, `wp_json_encode` with `JSON_HEX_TAG\|JSON_HEX_AMP`, Woo/SASWP/RankMath Product schema suppressed only when the Hub block prints | `woo-shipping-plugin-zip.ts:9283`, `:9337`, `:1019` | `:694` |
| CLAIM-P7-16 `/llms.txt` + `/llms-full.txt` proxy (switch OFF): `text/markdown; charset=utf-8`, `nosniff`, forwards sanitized `X-Robots-Tag` (log mode stays `noindex`), 1 h transient, fail-silent | `woo-shipping-plugin-zip.ts:9375` | `:706` |
| CLAIM-P7-17 Lead-time meta stored on Pull & Sync; PDP badge under the price is `esc_html`-escaped | `woo-shipping-plugin-zip.ts:3058`, `:9433`, `:9461` | `:717` |
| CLAIM-P7-18 Zero regressions: `/api/shipping/quote`, add-on cart pricing, 32 finish swatches (`by512Id`); plugin diff vs `3b031c0` removes only `1.8.22` pin lines | static | `:726`, `:736` |
| CLAIM-P7-19 Vault unchanged vs `main`; anvil-config importers stay at 6; no literal email (except `.invalid`), phone or AI attribution in Phase 7 files | static | `:762`, `:789`, `:795` |

Source line numbers above were refreshed by Stage 4 against the sealed tree. Paired-test line numbers are the builder's and may drift by a few lines after the Stage 4 fixture edits.

## 2. Decisions

1. **Brand normalizer lives in a pure SEO module** (`public-vendor-brand.ts`) and does not import `anvil-config.ts` (sealed 6-file importer allow-list); it uses its own `containsBannedBrandTerm`.
2. **No new feed exclusion reason key** (the Phase 6 Stage 4 test pins 8). Holding rows reuse `not_sold_online`, whose copy is now the plain "Not live on website yet …" text (`M_COPY.feedsReasonNotOnline` and new alias `feedsReasonNotLiveYet`).
3. **Handling time no longer reads `ECOM_DEFAULT_LEAD_TIME_DAYS`**; it comes from the resolved lead time (closes Phase 6 owner decision O-3).
4. **Promotion happens after the live push, not before.** The gate treats a certified holding row as `phase_1` for that push only; the DB row moves to `phase_1` only after a published parent is written live and the `channel_sync` success row is recorded. Practice returns earlier, so it never promotes. Each promotion is audited (`listing_launch_phase_changed`, undoable) and busts the pull feed.
5. **Lead-time studio is visible to partners, read-only.** Saves/sync/normalize answer 403; the last editor's email is hidden from partners.
6. **Plugin switches default OFF**, so uploading v1.8.23 changes only the texture guard and the lead-time badge (which shows only after a Pull & Sync stores the meta). The texture guard prints on both the native and legacy W3D paths at `wp_footer` priority 34.
7. **Phase 6 guards repointed, not deleted.** Plugin zero-touch tests (phase5b, phase6) now compare `5a0b3fe..a1d6c96` and `ac70d06^..3b031c0`, so the Phase 5/6 history stays frozen while Phase 7 can edit the plugin. Migration 0100 is frozen against `3b031c0`.
8. **QC PDF generator** gained a small desktop-screen mode (`desktop: true`, `desktopAction`) so Stage 4 can capture Lead-Time Studio, the drawer line and Sync & Health at 1440×900; phone checks are unchanged. Manifest: `scripts/qa/phase-7-qc-manifest.json` (19 partner paths × 3 identities = 57 probes). Because the existing desktop catalog page makes read-only server look-ups (Woo products, Katana products, CRM location, WP REST root) that `QA_EGRESS_BLOCK=1` also blocks, the generator now fails only on blocked **non-GET** attempts and reports blocked reads separately.
9. **Walkthrough video** shows phone screens as screenshots on a recorded stage page, because `/m` correctly answers `frame-ancestors 'none'` and cannot be iframed.

## 3. Gate outputs (`output/qa/*.log`, UTF-8 no BOM, `EXIT` trailer)

| Gate | Exit |
| --- | --- |
| `npx vitest run --maxWorkers=4` (340 files, 4,809 passed, 46 skipped) | 0 |
| `npm run typecheck` | 0 |
| `npm run lint` | 0 |
| `npx eslint scripts/qa/generate-phase-qc-pdf.ts scripts/qa/record-hub-walkthrough-video.ts --max-warnings=0` | 0 |
| `npm run build` (all `*_MODE=log`) | 0 |

Legacy tests edited: `tests/phase5b-master-catalog-unblock.test.ts`, `tests/phase6-all-eo.test.ts`, `tests/plugin-v1819-storefront-polish.test.ts` (adds `V1823_OPENING_TAGS`, keeps the frozen v1.8.20 list), `tests/plugin-v1822-strip-proof.test.ts`, `tests/helpers/expected-hub-version.ts`.

## 4. Vault proof

- `git diff --stat main -- src/server/orders src/lib/brand/anvil-config.ts src/proxy.ts package.json package-lock.json "src/app/(phone)/m/m-theme.css" src/app/api/auth/staff/members/route.ts` and migrations `0000`–`0100` + snapshots → **0 lines** (also enforced by test `:762`).
- `git status --short -- .env .env.local .env.test.local` → empty. Stashes: 3 (unchanged). `git diff --check` → exit 0 (CRLF on added lines in the mixed-EOL `actions.ts` normalized to LF).
- `docs/plans/*`, `SEO/`, `scripts/audit/all-eo-forensic-audit.ts` untracked and untouched.

## 5. `:3105` proof (passive, `QA_EGRESS_BLOCK=1`, all modes log)

- `/api/feeds/google-merchant.xml` 200 (96 items; brands: 91 `CC Patio`, 5 `Tenjam`, 0 legacy/internal names; handling 91 × 30/40, 5 × 20/20), `/api/feeds/llms.txt` 200 (8,553 B), `/api/feeds/llms-full.txt` 200 (89,585 B), `/api/feeds/jsonld/<id>` 200 with `OfferShippingDetails` handling 30–40. All carry `cache-control: no-store` + `x-robots-tag: noindex`. 0 emails / internal brand terms in any body.
- `/api/ecommerce/lead-times` GET and POST unauthenticated → 401.
- Server log starts with `[qa-egress] preload active block=true`. `[qa-egress] BLOCK` lines: 42, **all `GET`** (19 + 3 Woo product reads, 8 Katana product reads, 8 WP REST root, 4 CRM location) from pre-existing desktop catalog / drawer comparison panels while the video ran; 0 write attempts. No Phase 7 code makes outbound calls.
- `:3105` needs `MOBILE_APP_SHELL_ENABLED=1` for `/m` (otherwise every `/m` path is 404 by the kill switch).
- Server started by me via `cmd.exe /c` and stopped by its own process tree; `PORT_3105_LISTEN=0`.

## 6. Walkthrough video and Phase 8 UX notes

`output/video/ANVIL_HUB_PHASE_7_WALKTHROUGH.webm` (5,853,164 bytes, ≈68 s, WebM/EBML) + 15 keyframes `output/video/keyframes/NN-*.png` + `contact-sheet.png`. 15/15 steps ok, 0 PII hits after in-page redaction, 0 external non-GET requests. Steps: catalog overview, filter pills, Lead-Time Studio (in-house 30–40 / partner 20, pending-migration note), product drawer "Build & ship time" line (FIN-OCN-SID-TAB-36X36), Sync & Health (`ccpatio-hub-shipping.zip v1.8.23`), harvest diff modal (opened, never applied), then phone Products / Capture / Docs / Review / Orders / Apps Feeds card in Showroom Dark and Products / Review / Apps Feeds in Arizona Daylight. The Feeds card shows 96 ready, 114 held back, 98 "Not live on website yet …".

Desktop clutter worth fixing in Phase 8:
1. A permanent top status strip of six environment pills (Hub, Woo staging host, mutations, three ledgers) reads as a badge wall; it belongs behind one "System status" chip.
2. Catalog header stacks two tab rows (workspace + sub-tabs) plus four header buttons; the Lead-Time button sits beside Activity Log and Stack Health with equal weight.
3. Filter bar mixes phase pills, readiness pills (Missing 3D 161, Hold · Needs photo 0) and actions on one line; counts of 0 still render as pills.
4. Product cards show raw selects, inline "Confirm Yes / Switch Setting / Fix" chips and pillow prompts at once; selection-driven progressive disclosure (show fixes when a card is opened) would calm the list.
5. Lead-Time Studio form uses raw text inputs for scope keys (e.g. typing `in_house`); a guided picker (Default → Brand → Family → Product, with search) would remove typos.

## 7. Live 3D guard comparison (A.0.3, one read-only GET)

Live product page 200 (≈2.2 MB), header `x-ccpatio-hub-build: 1.8.22-airgap-a2-ux-polish`, `x-ccpatio-w3d-mode: native` (legacy guard not emitted live). Theme `frontend.js` queues textures per target and flushes on `w3d-model-loaded`; viewer `W3DViewer.applySwatchTexture(element,url,targetKey,scale)` and instance `applyTexture(material,url,mapProperty,options)` are called once per map property — different `mapProperty` values are different keys, so the v1.8.23 guard dedupes only true repeats in the same frame.

## 8. Open owner decisions

- **O-1:** apply `0101` in a supervised window (after `0100`); until then the studio says editing is pending and defaults are used.
- **O-2:** after 0101, run `normalizeCatalogVendorNamesAction` once (audited, idempotent) so vendor rows match the public Tenjam name.
- **O-3:** upload plugin v1.8.23 to WordPress, run Pull & Sync (stores lead-time meta), then tick the JSON-LD and llms.txt switches per `docs/runbooks/PHASE_6_SASWP_AND_LLMS_CUTOVER.md`.
- **O-4:** Elementor single-product templates may not fire `woocommerce_single_product_summary`; if the badge is missing, add the hook widget to the template.
- **O-5:** pre-existing (not Phase 7) contact details in an embed-auth denied message and the plugin's showroom phone default were left as-is and kept out of the video.

## 9. Stage 4 Adversarial QC Findings & Repairs (zero-trust audit, task §6)

Auditor: an independent Stage 4 QC pass with no builder context. It reviewed the full `git diff ac70d06` plus every untracked Phase 7 file, ran a read-only live-DB audit (SELECT only, temp script deleted), checked the plugin PHP, and ran all five gates fresh on the final tree. Every repair has a regression test in **`tests/phase7-stage4-qc-repairs.test.ts`** (R1–R11), and the builder's suite was updated to match the corrected semantics.

| # | What was wrong | Why it matters | Fix | Regression test |
| --- | --- | --- | --- | --- |
| R1 | `buildHubParentForFamilyPush` read a non-existent top-level `vendorName` from the listing seed, so `resolveLeadTimeMetaForPush` never saw the brand | A `vendor` lead-time rule never reached the Woo meta / PDP badge. Partner-brand pieces on the website could show the in-house 30–40 window while the feeds said 20 | Reads `seed.thirdParty?.vendorName` (the same field the feeds use) (`actions.ts:3489`) | R1 |
| R2 | `isCertifiedHoldingPromotable` did not check curated copy, though the claim (CLAIM-P7-10/12) said "curated copy" | A holding row with no customer-facing description could be force-pushed live as `phase_1` | `PublishGateListingRow.hasCuratedCopy`, set from marketing / SEO description in `toGateRow` (`actions.ts:3219`). Promotion requires `hasCuratedCopy === true` (`woo-parent-publish-gate-pure.ts:343`) | R2 |
| R3 | The feeds had a second publish path, "certified pushed holding" (Mia approved + Woo id + any past woocommerce `channel_sync` success + dims + copy), alongside `phase_1` | This broke the "strict live-on-website" rule: a holding row with an **old** successful push (for example a Practice-era or since-unpublished parent) was published to Merchant / JSON-LD / llms. **Live evidence:** `FIN-BRV-SWG-72X12` is `later`, Mia approved, Woo id mapped, `channel_sync` success 2026-12-09, and only `no_image` kept it out | `publicFeedPath` is now `phase_1` only (`public-catalog-feeds.ts:306`). The builder's helper is kept for reporting only (`:295`). The certified path still exists, but only through promotion after a successful live push (CLAIM-P7-12) | R3 + updated builder test |
| R4 | The Tenjam normaliser matched only exact spellings | `TenjamBaja`, `TENJAM-BAJA LLC`, `Tenjam  Baja` etc. leaked the legacy vendor name | Letters-only compare: `tenjam` or `tenjambaja*` → `Tenjam` (`public-vendor-brand.ts:21`) | R4 |
| R5 | Migration 0101 declared CHECKs inline. Postgres auto-names the two-column one `catalog_lead_time_rules_check`, while Drizzle names it `catalog_lead_time_rules_max_business_days_check` | Schema drift on the first `drizzle-kit generate` after apply (a spurious drop/re-add) | Three named table constraints matching `schema.ts` (`0101…sql:32-34`). Still additive: 0 GRANT / DROP / DML | R5 |
| R6 | The texture guard `wrap()` keyed "already wrapped" only on its own wrapper. A third-party re-wrap on top was wrapped again on the next 250 ms install tick | Stacked guards (unbounded growth over a long session) | Per-host non-enumerable marker `__ccApplyTexGuardOn_<name>`. The dedupe behaviour is unchanged (`woo-shipping-plugin-zip.ts:9240`) | R6 (vm-run JS with a simulated re-wrap + interval ticks) |
| R7 | The two v1.8.23 switches were saved with `autoload=false` but read on every front-end request | One extra options query per page view | Saved with default autoload (`woo-shipping-plugin-zip.ts:1019`) | R7 |
| R8 | llms.txt dropped the `$` from prices | Plain-text price looked like a bare number to AI readers | `${brand}, $1200.00, …` restored (`public-catalog-feeds.ts:745`) | R8 |
| R9 | `family_sku` rules were applied in the Woo push but not in the public feeds | Merchant handling time / JSON-LD / llms-full disagreed with the website for any family-level rule | `familyRuleSkuAmong` (`lead-time-rules-pure.ts:193`). The feeds group members by Woo parent and pass the family SKU to `resolveLeadTime`, keeping precedence global → family → vendor → default (`public-catalog-feeds.ts:455`) | R9 |
| R10 | The 1-click website sync returned the push path's raw `error` string to the client | Could surface internal / upstream error text in the UI (the route itself never echoes `error.message`, but this body did) | Failed items return `LEAD_TIME_COPY.syncFailed` plain copy (`lead-time-studio.ts:275`) | R10 |
| R11 | Product JSON-LD had no `BreadcrumbList`, while Rank Math's breadcrumb is suppressed with the Product markup when the Hub block prints | Lost breadcrumb rich result once the JSON-LD switch is ON | `buildEntityGraph` adds a 2-item `BreadcrumbList` (`all-eo-entity-graph.ts:238`) | asserted in R3 promotion test |

**Verified, no change needed:**
- RBAC on route and actions: auth first; partners read-only; sync answers 423 before RBAC; no `error.message` echo; 16 KB body cap; route exports only handlers/config.
- Pre-migration probe and fallbacks.
- Migration additive with RLS + REVOKE; journal ordering (idx 103, `when` > 0100).
- JSON-LD route uses the gated catalog, so holding Woo ids get 404 (probed live on :3105).
- Feeds headers `no-store` + `noindex` in log mode.
- No new `/m` routes; partner manifest covers every `/m` + `/api/m` route (19 × 3 = 57).
- Plugin diff vs `ac70d06` deletes only `1.8.22` pin lines.
- Quote / add-on / 32-swatch code untouched.

**Plugin PHP check:** no PHP or Docker on this host, so the generated `ccpatio-hub-shipping.php` (1 file, 9,350 lines, zip 627,830 B) was checked with a strict token-level scanner. It covers PHP/HTML modes, single/double-quoted strings, heredoc/nowdoc, line/block comments, and `()[]{}` balance. Result: 0 errors. A negative control (one injected `{`) was detected. README `Stable tag: 1.8.23`. Recommended follow-up: run `php -l` on a host with PHP before upload (O-3).

**Stage 4 gates (fresh, final tree, `output/qa/*.log`, UTF-8 no BOM, `EXIT` trailer):** vitest EXIT 0 (341 files passed, 4,839 tests passed, 46 skipped; +1 file / +30 tests vs the builder run. Pre-existing fixtures in 4 legacy test files print staff-style emails to stdout; they were redacted to `.invalid` in the log after the run) · typecheck EXIT 0 · lint EXIT 0 · lint-qa-script EXIT 0 · build (all `*_MODE=log`) EXIT 0. `git diff --check` exit 0.

**Stage 4 `:3105` proof** (`cmd.exe /c`, `QA_EGRESS_BLOCK=1`, all 20 `*_MODE` = log, egress preload active):
- Feeds 200 with `no-store` + `noindex`, cross-checked against a read-only DB SELECT:
  - 96 items, all `phase_1`, 0 holding leaks;
  - brands 91 `CC Patio` / 5 `Tenjam`, 0 legacy or internal names;
  - handling 91 × 30–40 and 5 × 20–20;
  - a holding Woo id gets JSON-LD 404;
  - llms prices carry `$`.
- `/api/ecommerce/lead-times` GET/POST unauthenticated → 401.
- Egress during the video and three PDF renders: 98 `[qa-egress] BLOCK` lines, **all GET** (48 storefront, 20 staging WP, 20 Katana, 10 CRM: pre-existing desktop read panels). 0 non-GET blocked. The only allowed non-GET calls were 20 Supabase Storage `object/list` POSTs (read-only listing API) and 10 CONNECT tunnels. 0 Storage writes.

**QC PDF** `output/pdf/CCPATIO_PHASE_7_QC_VISUAL_REPORT.pdf`:
- Contents: 9 pages, 8 views (3 desktop at 1440×900, 5 phone), 57/57 partner probes 403, feed audit section, 15 video stills.
- **3 views are flagged "CHECK"** by the page-source scan: the desktop catalog page embeds 33–34 staff email addresses in its server-rendered data (`certifiedBy` / `uploadedBy` from the pre-existing finish-intake and asset lists). This is **pre-existing, staff-only, not Phase 7**, and not visible on screen. It is left for an owner decision (O-6) rather than changing shared intake data in this phase.
- The desktop views no longer apply the `/m` phone jargon list, because the staff portal names Katana / QBO on purpose.

**Video:** re-recorded on the final build: `output/video/ANVIL_HUB_PHASE_7_WALKTHROUGH.webm` 5,534,932 B, 69.1 s, EBML OK, 15/15 steps ok, 0 PII hits, 15 keyframes + contact sheet. No emails or phones in the inspected stills. The customer is redacted on Orders. Staff first names and the staging host appear in pre-existing UI.

### Phase 8 UX notes (from the keyframes)

1. **Badge wall:** the six-pill environment strip (Hub, Woo staging host, mutations, three ledgers) should collapse into one "System status" chip.
2. **Header density:** two tab rows plus four equal-weight header buttons. Lead Times, Activity Log and Stack Health compete with the primary task.
3. **Filter bar:** phase, readiness and zero-count pills on one line. Keyframes 01 and 02 are byte-identical, so the filter-pill step gives no visible feedback. Hide zero counts and group filters behind one control.
4. **Card chip clusters:** "Confirm Yes (Keep) / Switch Setting to No / Fix / Have Liz Re-Check / + Note" plus raw selects on every card. Show fixes progressively when a card is selected.
5. **Lead-Time Studio:** raw text inputs (typing `in_house`) should become a guided Default → Brand → Family → Product picker with search and a live preview of the resolved label.
6. **Risky actions inline:** Sync & Health puts live actions (Push 32 Swatches, Push Certified Catalog, Seed QBO CoA) beside safe ones. Separate them into a confirm-gated "Live actions" zone. The drawer header also has a 5-badge row.

### Open owner decisions added by Stage 4

- **O-6:** the desktop catalog page ships staff emails in its embedded data (`certifiedBy` / `uploadedBy`). Map them to display names server-side in a later phase (touches shared intake / roster code, so it is out of Phase 7 scope).
- **O-7:** run `php -l` on the v1.8.23 file on a PHP host before upload (the token scanner is not a full parser).
- **O-8:** `FIN-BRV-SWG-72X12` is Mia-approved and was pushed on 2026-12-09 while still `later`. Confirm whether it should be live. If yes, a live Hub push (after it gets a photo) promotes it to `phase_1`.

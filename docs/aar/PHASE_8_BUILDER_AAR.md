# Phase 8 Builder AAR — Breathing living machine: System Pulse, Cascading Explorer, Studio View, visual Lead-Time Studio, guided tour and O-6 email scrub

- **Branch:** `phase2/08-anvil-living-hub-ux` (cut from Phase 7 seal `1bf70f1`). **Builder left every change uncommitted** for Stage 4 QC. Stage 4 adversarial QC (§6) repaired 9 findings, reran every gate and sealed one local commit (not pushed).
- **Base:** `1bf70f1` (Phase 7, local). `origin/main` = `ac70d06` stays live on hub.ccpatio.com.
- **Schema / packages:** 0 migrations, 0 `schema.ts` / `_journal.json` edits, 0 `package.json` / `package-lock.json` edits, no `npm install`, no `drizzle-kit push`, no live DDL/DML. One read-only `SELECT` facet probe (collections / drawing sections / vendors) via a temp script that was deleted.
- **Untouched:** `src/server/shipping/woo-shipping-plugin-zip.ts` (plugin v1.8.23), `src/lib/brand/anvil-config.ts` (6-file importer allow-list), `src/proxy.ts`, `src/server/orders/*`, migrations 0000–0101, every §0.4 vault and vault-adjacent file, `src/app/api/auth/staff/members/route.ts`, `src/app/(phone)/m/m-theme.css`, `docs/plans/*`, `SEO/`, `scripts/audit/all-eo-forensic-audit.ts`, `stash@{0..2}`. Guarded by `tests/phase8-living-hub-ux.test.ts` (vault block).
- **Outbound:** zero writes to Woo / WordPress / GHL / Katana / Clover / QBO / FedEx / Storage. The :3105 run used `QA_EGRESS_BLOCK=1` and every `*_MODE=log`.

## 1. Claims

| Claim | Evidence (file:line) | Paired test (`tests/phase8-living-hub-ux.test.ts`) |
| --- | --- | --- |
| CLAIM-P8-01 System Pulse bar (`hub-system-pulse`): breathing emerald/amber dot, active store target, readiness meter "X Live · Y Mia Certified · Z Ready for Search & AI", System Status chip (`aria-expanded`) that opens the env & ledger pills | `src/app/embed/admin/master-catalog/ecommerce/HubSystemPulse.tsx` (whole file); wired at `EcommerceCertificationPortal.tsx:2063`; meter `src/lib/catalog/cascading-explorer.ts:143`, `:156`; dot `src/components/embed/EmbedSystemStatus.tsx:89`; keyframes `src/app/globals.css:383-401` (reduced motion off) | "System Pulse readiness meter…", "the breathing dot respects reduced motion" |
| CLAIM-P8-02 The always-on env/ledger pill wall moved behind one chip: `/embed` layout hands the server-rendered pills + user controls to a client context; the master catalog's pulse hosts them, other `/embed` pages show a thin strip with the same chip. Every Phase 7 pill string and `embed-topbar-user-email` hook kept | `src/app/embed/layout.tsx:130-145`, `:219-230`; `EmbedSystemStatus.tsx:45`, `:135` | "server loaders and the SSR page map actor emails…" (layout strings) |
| CLAIM-P8-03 Header: primary daily tools stand out (`hub-tour-launch-btn` ✨ Walk Me Through, `portal-lead-time-studio-btn` emerald); Stack Health, Activity Log & Undo and the user badge sit in the pulse's calm utility cluster (`hub-utility-cluster`) | `EcommerceCertificationPortal.tsx:2063-2120` (utility), `:2148`, `:2156` (primary) | "keeps every existing hook…" |
| CLAIM-P8-04 Cascading Explorer (`cascading-catalog-explorer`): Step 1 collection / partner-brand cards with counts + completion %, Step 2 only the furniture types present in that collection, Step 3 readiness lens (All / Live on Website / Ready to Certify / Needs Attention, empty warning lenses hidden, `aria-pressed`/`aria-selected`), the `portal-search-input` box and a Compact View / Studio View switch (maps to `tab3View`) | `CascadingCatalogExplorer.tsx`; pure logic `cascading-explorer.ts:187`, `:224`, `:239`, `:273`, `:279`; wired `EcommerceCertificationPortal.tsx:2922`, row model `:1548`, filter `:1713-1720` | the six "Cascading Explorer" tests |
| CLAIM-P8-05 Secondary filters kept one click away: category / readiness selects, legacy view buttons and badge legend inside `portal-advanced-filters` (auto-open while a readiness filter is on); every old testid and handler unchanged | `EcommerceCertificationPortal.tsx:3027-3140` | "keeps every existing hook…"; `tests/catalog-first-paint-skeleton.test.ts` |
| CLAIM-P8-06 Photo-first Studio View cards (opt-in `studioMode`): hero photo / placeholder, net sizes, starting MSRP, 4-dot meter (Photo · Net Sizes · Copy & Price · Mia Certified), resolved Build & Ship pill, "N checks waiting"; Sentinel card, variation selects and family actions only render once a card is opened; classic cards (partner handoff) unchanged | `WebsiteFamilyCards.tsx:131`, `:190`, `:199`, header block `:216-296`, detail gate `:347-401`; meta `EcommerceCertificationPortal.tsx:1584`; helpers `cascading-explorer.ts:296-330` | "Studio View card helpers…", "Studio View is opt-in…" |
| CLAIM-P8-07 Build & Ship pill uses the Phase 7 resolver client-side over the stored rules (read-only `getLeadTimeStudioAction` once), family key = sorted-first member SKU like the feeds | `EcommerceCertificationPortal.tsx:972` (read-only rules fetch), `:1584-1630`; `src/lib/catalog/lead-time-picker.ts:81`, `:190` | "a family is keyed by its sorted-first member SKU…", "badge preview…" |
| CLAIM-P8-08 Visual Lead-Time Studio: four scope cards, searchable picker filled from the loaded catalog (Built by CC Patio / Partner Brands groups, Tenjam, website families, SKUs — no raw `in_house` typing), presets 6–8 weeks / 4–6 weeks / 20 business days, Live Shopper Badge Preview; save / sync / RBAC / server validation untouched; Escape closes from anywhere | `LeadTimeStudioModal.tsx:270`, `:309`, `:353`, `:411`; picker `lead-time-picker.ts:87-160`; catalog `EcommerceCertificationPortal.tsx:1640`; read-only note `LeadTimeStudioModal.tsx:417` | the six "visual Lead-Time Studio" tests |
| CLAIM-P8-09 Sync & Health: safe tools first (`sync-safe-actions`: plugin zip v1.8.23 download, Pull Copy preview, Test Woo Connection, CSV / JSON); Push 32 Swatches & Scales, Push Certified Catalog and Seed Live Arizona QBO GAAP CoA moved into `sync-live-actions-zone` (collapsed by default) and each needs `window.confirm` before its unchanged handler; the Stack Health copy of the GAAP seed also confirms | `EcommerceCertificationPortal.tsx:4142`, zone `:4201` with confirms `:4214`, `:4261`, `:4317`, stack-health confirm `:4103`; `LiveProductionActionsZone.tsx` | "live pushes and the GAAP seed sit inside the collapsed zone…" |
| CLAIM-P8-10 ✨ Walk Me Through tour (`hub-interactive-tour`): 7 steps (Explorer; 50 MB Photo Studio & 2048px WebP; Storefront Preview / Gallery / Add-On order; Lead-Time Studio; Mia certification → Live & Search; Google Shopping / AI Search / Sentinel; Phone app /m), each with what / who / live status / Take Me There; focus moves into the card, Tab trapped, ← → step, Escape closes; React state only | `HubInteractiveTourModal.tsx`; copy `src/lib/hub/interactive-tour.ts:49`; navigation `EcommerceCertificationPortal.tsx:5894` | "has seven steps…", "keyboard-operable…" |
| CLAIM-P8-11 Brand boundary: no "Anvil" / "GB Industries" in tour, pulse, explorer, studio, zone or helper copy; no new `anvil-config` importer | the files above | "tour copy and the new header… carry no internal brand", "anvil-config importer allow-list stays at 6" |
| CLAIM-P8-12 O-6 email scrub at the source: `uploadedBy` / `certifiedBy` / 3D `uploadedBy` map to a display name (sentinels without "@" pass through), lead-time rules never carry `updatedByEmail` (staff get `updatedByName`), SSR props deep-scrubbed, top bar shows the display name, partner badge shows name only, allowlist emails hidden until "Show & edit", no email placeholder | `src/lib/privacy/actor-display-name.ts`; `actions.ts:4641`, `:5738`; `src/server/ecommerce/finish-intake.ts:159`; `src/server/ecommerce/lead-time-studio.ts:174`; `page.tsx:88-97`; `layout.tsx:138`; portal `:2137`, allowlist reveal `:4484` | the four "O-6" tests |
| CLAIM-P8-13 Vitest output is clean natively: a setup file (workers) and a config-level import (main-process reporter) rewrite any non-`.invalid` address in console / stdout / stderr to `masked@qa.invalid`; assertions unchanged; `vitest.log` never edited | `tests/setup-mask-console-emails.ts`; `vitest.config.ts:3-5`, `setupFiles` | "the Vitest log mask…" |
| CLAIM-P8-14 QC PDF generator: `phaseNumber` 8, desktop captures on their own full-width page in block layout (the four-column phone grid squeezed a 1440-wide capture to a quarter page, and Chromium clips grid rows across page breaks), new read-only desktop actions (system-pulse, cascading-explorer, studio-card-expanded, interactive-tour, lead-time-picker, sync-live-zone), and a raw server-HTML email count per desktop screen | `scripts/qa/generate-phase-qc-pdf.ts:77-90`, `:99`, `:626-685`, `:688`, `:879-889`, `:1037-1073` | lint-qa-script gate; :3105 run (§4) |
| CLAIM-P8-15 Walkthrough recorder `--phase=8` (Phase 7 steps kept behind `--phase=7`), no write clicks, in-page redactor unchanged | `scripts/qa/record-hub-walkthrough-video.ts:1-12`, `:233` | §4 video |
| CLAIM-P8-16 QC manifest for Phase 8 (8 desktop views, 3 phone views, the same 19 partner-denied paths) | `scripts/qa/phase-8-qc-manifest.json` | email / phone / attribution hygiene test |
| CLAIM-P8-17 Zero-touch: plugin builder identical to `1bf70f1`; vault, proxy, anvil-config, orders, packages, schema and migrations unchanged | — | the four "zero-touch vault" tests |

## 2. Decisions

1. **Pill wall behind a chip, via layout context.** The `/embed` layout is a server component; it now passes the existing server-rendered pills and a display-name user badge into `EmbedSystemStatusProvider`. Pages that render their own pulse register with it and the thin layout strip steps aside (it also waits for hydration on `/embed/admin/master-catalog` to avoid a flash). Keeps every Phase 7 pill string the guard tests look for.
2. **Explorer drives existing state.** Furniture type is the existing `productTypeFilter` (old select still works); collection and lens are new state applied inside the existing `productRows` memo; counts are computed over the launch-scope base so they match the list. The old inline type matcher now delegates to `matchesFurnitureType` (same words, plus "daybed" under swings and "pillow"/"cover" under misc). The category select gained a Swings & Daybeds option.
3. **Compact / Studio maps to the existing `tab3View`** ("all" / "families"), so the default stays the families (Studio) view.
4. **Studio View is opt-in** on `WebsiteFamilyCards` so `PartnerHandoffClient` and the render test keep the classic card. Collapsed studio cards do not mount `SentinelCenterCard`, the variation selects or the add / sync buttons; the expand toggle and every child testid are unchanged, so QA scripts that click `*-toggle-*` then `*-edit-<SKU>` still work.
5. **Live actions:** the button JSX stays in the portal file (static tests require the testid strings there); the wrapper only controls visibility. The confirm runs before opening the existing typed-confirmation preflight for pushes, and before the GAAP seed call.
6. **Display names are derived, never hard-coded:** first alphabetic token of the email local part, title-cased ("Staff" fallback). `resolvePortalActorLabel` (which can print "PrimeView (email)") was not reused.
7. **Allowlist editor:** the individual-email input renders only after "Show & edit" so the addresses are not in the DOM by default; the domain field is unchanged.
8. **Vitest masking** lives in a setup helper plus a config-level import, never in the vault, never by editing logs.
9. **Lead-Time Studio is explorable in read-only mode.** Migration 0101 is not applied, so `canEdit` is false. The scope cards, picker, presets and badge preview still work, so staff can see what a rule would say. A `lead-time-preview-only` note explains this, and Save and Sync stay disabled (`!canEdit`). Before this change the whole fieldset was disabled and the picker could not be shown on video.
10. **QC manifest copy checks use plain-case text.** Explorer step labels and the tour card headings are styled uppercase, and `innerText` returns the styled case. The expected strings are now copy that is not transformed: "All Collections", "Take Me There", "Ships in 20 business days", and similar.
11. **Shorter Phase 8 phone segment in the video.** Phase 8 is a desktop phase, so the dark tour skips Capture and Docs and the daylight tour shows only Products. Phase 7 keeps its full phone segment behind `--phase=7`.
12. **Line endings.** `actions.ts` already mixes CRLF and LF. The 3 added lines use LF so `git diff --check` stays clean, and every untouched line keeps its original bytes (diff = +4 / -2).

## 3. Test changes outside the new file

- `tests/packet-f8-iphone-staff-and-mobile.test.ts` unchanged; the search wrapper keeps `relative w-64 max-md:w-full` (an intermediate width change briefly failed this test and was reverted).
- No older test was edited.

## 4. Gates, :3105 run and video

Builder run (superseded by the Stage 4 rerun on the final tree in §6.3). Each log ends with a raw `EXIT n` line written by the shell, and no log was edited after its run.

| Gate | Log | Result |
| --- | --- | --- |
| vitest | `output/qa/vitest.log` | EXIT 0. Test Files 342 passed (342). Tests 4867 passed, 46 skipped (4913). Rerun after every final edit. |
| typecheck | `output/qa/typecheck.log` | EXIT 0 (rerun after the last recorder edit) |
| lint (`src tests`) | `output/qa/lint.log` | EXIT 0 (rerun after the final edits) |
| lint-qa-script | `output/qa/lint-qa-script.log` | EXIT 0 (rerun after the last recorder edit) |
| build | `output/qa/build.log` | EXIT 0 |

- **Emails in `vitest.log`:** 8 address-shaped strings. All are the mask `masked@qa.invalid`; one is preceded by an ANSI `22m` tail. There are 0 real addresses.
- **SSR HTML** for `/embed/admin/master-catalog`, fetched with a QA staff embed session against passive :3105: status 200, 157,621 bytes, **0 email addresses**, **0 brand leaks** (`findInternalBrandLeak` over the visible text and over the full HTML). `hub-system-pulse` and "CC Patio" are present. The temp checker script was deleted.
- **Passive :3105 run:** started with `cmd.exe`, `QA_EGRESS_BLOCK=1`, `MOBILE_APP_SHELL_ENABLED=1`, every `*_MODE=log` and the egress preload. Output went to `output/qa/3105-server.log`. Only the server this builder started was stopped afterwards, and `PORT_3105_LISTEN=0` was confirmed. `GET https://hub.ccpatio.com/api/health` returned 200.
- **Validation render** of `generate-phase-qc-pdf.ts --phase=8` (Stage 4 owns the sealed render):
  - views=21, **failing views=0**, **0 "CHECK" rows**, and 8 desktop captures, each on a full-width block.
  - Egress: BLOCK writes=0. Browser non-GET external aborted=0.
  - Partner probes: 57/57 returned 403. Gates ok, vault clean.
  - Feeds: 96 items (CC Patio 91, Tenjam 5), handling 30–40 ×91 and 20 ×5, 0 holding leaks.
  - Desktop server-HTML emails: 0 across 8 pages.
  - An earlier validation pass flagged 3 views. The cause was expected text that did not match styled-uppercase labels, fixed by decision 10; the UI itself was fine.
- **Video:** `output/video/ANVIL_HUB_PHASE_8_WALKTHROUGH.webm`, 6,802,692 bytes, 77.1 s (00:01:17.08), VP8 1440×900 at 25 fps.
  - 13 keyframes plus a contact sheet in `output/video/keyframes`.
  - Every step is ok with 0 PII hits and 0 external non-GET requests.
  - Desktop steps: System Pulse, Cascading Explorer, Studio card expanded, Walk Me Through tour, Lead-Time Studio picker, product drawer lead time, Sync & Health live-actions zone.
  - Phone steps: Products, Review and Orders in dark; Apps feeds card in dark and daylight; Products in daylight.

## 5. Open owner decisions / follow-ups

- **O-8.1 Family lead-time key mismatch (pre-existing, Phase 7):** feeds and the new picker use the sorted-first member SKU (`familyRuleSkuAmong`), while the website push passes `familySku: anchor.globalSku` (`actions.ts` ~3486). A family rule saved under a non-anchor SKU reaches the feeds but may not reach the Woo meta. Not changed here (website push path); recommend aligning the push to `familyRuleSkuAmong` in a later phase.
- **O-8.2 E2E specs (not a gate): resolved in Stage 4 (S4-9).** The two specs that clicked `portal-readiness-select` / `push-catalog-staging` directly now open `portal-advanced-filters` / the live zone and accept the confirm first.
- **O-8.3** Image URLs shaped like `name@2x.png` would be counted as emails by the generic email regex in QC checks; none were seen, but a future asset naming rule could trip the count.

## 6. Stage 4 Adversarial QC Findings & Repairs

Zero-trust audit of `git diff 1bf70f1` plus the new files. Every CLAIM-P8-01…17 was checked against the code and, where it renders, against a passive :3105 server with a QA staff embed session **and** a PrimeView partner (`partner_ecommerce`) embed session. Claims hold except where repaired below. Regression tests: `tests/phase8-stage4-qc-repairs.test.ts` (S4-n).

### 6.1 Findings and repairs

| # | What | Why it mattered | Fix | Test |
| --- | --- | --- | --- | --- |
| S4-1 | `vitest.config.ts` had been rewritten from CRLF to LF, so a 4-line change showed as a 351-line diff | Reviewers could not see the real change, and it hid what the config now does | The original bytes are back. Untouched lines keep CRLF and the 4 changed lines use LF, as `actions.ts` already does. The diff is now +4 / −1 and `git diff --check` is clean | S4-1 |
| S4-2 | The readiness lens used `role="tablist"` / `role="tab"` with both `aria-selected` and `aria-pressed`, but had no tab panel and no arrow-key handling | This is invalid ARIA. Screen readers would announce tabs that do not behave like tabs | It is now a `role="group"` of toggle buttons with `aria-pressed` (`CascadingCatalogExplorer.tsx:146-160`) | S4-2 |
| S4-2b | The Lead-Time picker was a `role="listbox"` whose `role="option"` items each wrapped a `<button>` | A listbox may not contain interactive children, so assistive tech flattens the buttons | It is now a plain labelled list of `aria-pressed` toggle buttons (`LeadTimeStudioModal.tsx:313-333`) | S4-2b |
| S4-3 | The System Status chip always pointed `aria-controls` at a panel that is only rendered while open | When collapsed, the attribute referenced an id that did not exist | `aria-controls` is set only while expanded (`EmbedSystemStatus.tsx:122`) | S4-3 |
| S4-4 | Closing the tour left keyboard focus on `<body>` | Keyboard users lost their place after Escape or Finish | The tour now remembers what opened it and returns focus there, unless a new dialog took focus (Take Me There → Lead-Time Studio) (`HubInteractiveTourModal.tsx:45-55`). At runtime, focus returned to `hub-tour-launch-btn` | S4-4 |
| S4-5 | Tour step 7 "Take Me There" opened `/m` for partner-link sessions | Partners always get 403 on `/m`, so the button led to a dead end | Partner-link sessions get a toast instead (`EcommerceCertificationPortal.tsx:5919-5926`). The handler makes no server-action call | S4-5 |
| S4-6 | The shopper badge preview hard-coded the 1–180 business-day bounds | The preview could drift from the server's `validateLeadTimeRuleInput` limits | It now uses `LEAD_TIME_MIN/MAX_BUSINESS_DAYS` (`lead-time-picker.ts:179-187`) | S4-6 |
| S4-7 | The Vitest console mask had two problems. (a) It re-sent already-formatted text as a format string, so a literal `%s`/`%c` next to an address could be re-interpreted. (b) It treated retina asset names (image name, at-sign, `2x.png`) as addresses | (a) could change printed test output. (b) masked text that is not an email | It now prints through `original("%s", …)` and skips asset file extensions (`tests/setup-mask-console-emails.ts:12-33`). Audit result: it only rewrites printed text. Spies and assertions get the original arguments, write errors fall through untouched, and exit codes are never changed | S4-7 |
| S4-8 | The QC generator's new page-source email check counted 0 when the raw GET returned a redirect or error page. It also ignored emails visible on screen after hydration | The check could pass without having read any catalog data | A desktop screen now fails ("needs a look") unless the raw GET is HTTP 200, and it also fails on any email in the rendered text (`generate-phase-qc-pdf.ts:879-889`) | S4-8 |
| S4-9 | Two e2e specs (O-8.2) clicked `portal-readiness-select` / `push-catalog-staging`, which are now inside the collapsed filters / live zone | The e2e suite would fail against Phase 8 (it is not a canonical gate) | The specs open `portal-advanced-filters` / `sync-live-actions-zone-toggle` and accept the confirm first | S4-9 |

### 6.2 Verified without change

- **Zero-touch:** 0 diff vs `1bf70f1` on the plugin zip builder (v1.8.23), `schema.ts`, migrations incl. `meta/_journal.json`, `package.json` / `package-lock.json`, `src/proxy.ts`, `anvil-config.ts`, `src/server/orders/*`, every §0.4 vault and vault-adjacent path, `staff/members/route.ts` and `m-theme.css`. 0 new migrations; the latest is still 0101.
- **Hooks:** no literal or template `data-testid` that existed in `src/` at `1bf70f1` was removed (set diff old vs new: 0 removed, 40 added).
  - Hooks now behind one click: `portal-category-select`, `portal-readiness-select`, `tab3-view-*` and the badge legend sit inside `<details data-testid="portal-advanced-filters">`. That element is in the DOM, and the static tests still pass.
  - The live buttons render once `sync-live-actions-zone-toggle` is opened.
  - Studio card children render once `website-family-toggle-*` is opened, which the QA scripts already do.
- **Live actions:** server gates are unchanged. `actions.ts` is +4 / −2 and display only. Partners are still refused GAAP seeding (`ghl_role === "partner_ecommerce"`) and live pushes (`PARTNER_LIVE_PUSH_DENIED_MESSAGE`).
  - At runtime, dismissing the confirm opened nothing for either push or the GAAP seed (`preflight-summary-modal` count 0, no `gaap-seed-note`).
  - Accepting the confirm opened only the existing typed preflight, which was then cancelled. Nothing was pushed.
  - The push buttons had no partner-link gate before Phase 8 and still have none (unchanged visibility). The GAAP seed keeps its `!isPartnerLinkSession` gate.
- **O-6 email scrub:**
  - `actorDisplayName` / `scrubActorEmails` derive names from the address itself and hard-code no real address.
  - They cover `toFinishAssetView.uploadedBy`, 3D slot `uploadedBy`, `toFinishIntakeView.certifiedBy` and lead-time `updatedByEmail` (staff get `updatedByName`). The four SSR prop sets are deep-scrubbed, and the top bar and partner badge show names only.
  - Sentinels such as `ecommerce:disabled` / `ecommerce:operator` contain no at-sign and pass through, so `isActiveEcommerceFinishAsset` is unaffected.
  - No authorization path reads these values. No server action takes an actor name or email from the client.
- **SSR source and rendered DOM** for `/embed/admin/master-catalog`, staff and partner sessions:
  - Raw HTML: 200 for both (157,512 / 156,585 bytes).
  - **0** emails in HTML and **0** in the RSC flight payload.
  - **0** "Anvil" / "GB Industries" hits (`findInternalBrandLeak`) over the full HTML and the visible text. "CC Patio" is present.
  - After hydration at 1440×900 and 390×844: 0 emails in `innerText` and in the DOM, 0 brand leaks, 0 px horizontal overflow, and 0 external non-GET requests.
- **UX at runtime:**
  - The tour takes focus on open, traps Tab, moves with ← →, closes on Escape and returns focus.
  - The Lead-Time Studio closes on Escape. Save is disabled with the "Preview only" note (migration 0101 is pending on the QA database). Partner-brand picker choices carry no internal brand.
  - The live zone is collapsed by default (`data-open="false"`, `aria-expanded` toggles).
  - The breathing dot animates (`hub-breathe`) and stops under `prefers-reduced-motion: reduce` (`animation-name: none`).
  - Zero-count warning lenses are hidden.

### 6.3 Stage 4 gates (final tree, raw logs, never edited)

| Gate | Result |
| --- | --- |
| vitest (`npx vitest run --maxWorkers=4`) | EXIT 0. Test Files 343 passed (343). Tests 4877 passed, 46 skipped (4923) |
| typecheck | EXIT 0 |
| lint | EXIT 0 |
| lint-qa-script | EXIT 0 |
| build (all `*_MODE=log` / readonly in-process) | EXIT 0 |

- **Log hygiene:** across the five logs, the only address-shaped strings are 8 × `masked@qa.invalid`. There are 0 real-domain addresses and no BOM, and each log ends with `EXIT 0`.
- **Passive :3105 run on the final build:**
  - Started with `cmd.exe` (UTF-8 `output/qa/3105-server.log`), `QA_EGRESS_BLOCK=1`, `MOBILE_APP_SHELL_ENABLED=1`, every `*_MODE=log`, readonly pickers and the egress preload.
  - Egress: every `[qa-egress] BLOCK` line was a GET (133 over the whole run). 0 non-GET. 0 emails in the server log.
  - Only the server Stage 4 started was stopped. `PORT_3105_LISTEN=0`.
- **Video:** `output/video/ANVIL_HUB_PHASE_8_WALKTHROUGH.webm` was re-recorded on the final build: 6,834,142 bytes, 00:01:18.24, VP8 1440×900 at 25 fps.
  - 13 of 13 steps are ok, with 0 PII hits and 0 external non-GET requests.
  - 13 keyframes plus a contact sheet. I inspected them: no email addresses, and the desktop layout is intact.
- **PDF:** `output/pdf/CCPATIO_PHASE_8_QC_VISUAL_REPORT.pdf`, 5,535,160 bytes, 17 pages.
  - views=21, **failing views=0**, **0 "CHECK" rows** (25 PASS).
  - Gates ok and vault clean.
  - Partner probes: 57/57 returned 403.
  - Feeds: 96 items (CC Patio 91, Tenjam 5; handling 30–40 ×91, 20 ×5). 0 holding leaks; the holding JSON-LD probe returned 404.
  - Desktop server-HTML emails: 0 over 8 pages, now with the HTTP 200 requirement and the visible-text check.
  - Rendering check: no PDF rasteriser is installed (no poppler or Ghostscript), so I checked the PDF's own content streams. Each of the 8 desktop captures (1440×900) is drawn on its own page (pages 8–15) at 548×343 pt, which is the full 7.6 in content width, inside the page margins and not clipped. Phone captures are on pages 6–7, the partner 403 screen is on page 16 and the 13 keyframes are on page 17. I also viewed the source screenshots: every desktop capture is fully rendered and none is blank.
- **Live health:** `GET https://hub.ccpatio.com/api/health` returned 200.

### 6.4 Open owner decisions (carried / new)

- **O-8.1** (Phase 7): website push family key vs feed family key. Unchanged; see §5.
- **O-8.3:** the generic email regex counts retina asset names. The Vitest mask now skips them; the QC page-source count still does not.
- **O-8.4 (new):** PrimeView embed sessions (`partner_ecommerce`, not partner-link) are not flagged client-side.
  - They still see the GAAP seed button (pre-existing). The server refuses it.
  - Tour step 7 still opens `/m` for them, which answers 403.
  - A client-side partner flag would let both be hidden. This was not changed, because it would touch session plumbing outside Phase 8.
- **O-8.5 (new):** a family can show "Certified & Complete" (the classic readiness label) next to a 3/4 Studio dot meter. The dots require every size to have net sizes and copy & price. Owner to choose which wording wins.

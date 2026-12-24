# PHASE 2 BUILDER AFTER-ACTION REPORT (AAR)

- **Branch:** `phase2/02-mobile-shell-pwa`. Built uncommitted in Stage 3 and sealed as a local commit after Stage 4 QC (§6).
- **Base commit SHA:** `696dabf`. `phase2/0d-fedex-net-vs-crate-dims` is still `0526d93` and `phase2/01-lanes-auth-grants` is still `696dabf`.
- **Migration(s):** `NONE`. Phase 2 has zero SQL, no `schema.ts` edits and no `package.json` changes.
- **Flags and verified defaults:**
  - `MOBILE_APP_SHELL_ENABLED=unset` → off. `/m/*` HTML (login and icons included) returns 404, and `/api/m/*` returns 503 `{"ok":false,"error":"mobile_disabled"}`. Only the exact value `"1"` turns the shell on (`src/proxy.ts:364-366`).
  - `ENABLE_STANDALONE_EMAIL_OTP=unset` → off (unchanged from Phase 1). `/api/auth/otp/request` returns 404, and `/m/login` shows "Email sign-in codes are paused".
- **File budget:** product files `16/15` (modify `4`, new `12`). One file is over budget: the Stage 4 partner-seeding fix in `ghl-staff-sync.ts` (D-16). QA tooling and docs are outside the product budget: `scripts/qa/generate-phase-qc-pdf.ts` and `scripts/qa/phase-2-qc-manifest.json` (§10 budget note), `tests/phase2-mobile-shell-pwa.test.ts` (Stage 4 regressions) and this AAR (D-12).

| Path | Tag |
|---|---|
| `src/proxy.ts` | EXISTING (modify) |
| `src/lib/internal-route-guard.ts` | EXISTING (modify) |
| `.gitignore` | EXISTING (modify) |
| `src/server/staff/ghl-staff-sync.ts` | EXISTING (modify). Stage 4, D-16 |
| `src/server/staff/m-route-auth.ts` | NEW (create) |
| `src/lib/m/m-copy.ts` | NEW (create) |
| `src/app/manifest.ts` | NEW (create) |
| `src/app/(phone)/m/icon/[size]/route.tsx` | NEW (create). The plan said `icon.tsx`; see D-1 |
| `src/app/(phone)/m/m-theme.css` | NEW (create) |
| `src/app/(phone)/m/layout.tsx` | NEW (create) |
| `src/app/(phone)/m/login/page.tsx` | NEW (create) |
| `src/app/(phone)/m/page.tsx` | NEW (create) |
| `src/app/(phone)/m/products/page.tsx` | NEW (create) |
| `src/app/(phone)/m/apps/page.tsx` | NEW (create) |
| `src/components/m/AssetSheet.tsx` | NEW (create) |
| `tests/phase2-m-shell-route-matrix.test.ts` | NEW (create) |
| `tests/phase2-mobile-shell-pwa.test.ts` | NEW (create). Stage 4 regressions |
| `scripts/qa/generate-phase-qc-pdf.ts` | NEW (create). QA tooling |
| `scripts/qa/phase-2-qc-manifest.json` | NEW (create). QA tooling |
| `docs/aar/PHASE_2_BUILDER_AAR.md` | NEW (create). This report |

Untouched: vault paths, `.env*`, `stash@{0}`–`stash@{2}`, `docs/plans/*` (except the dated Stage 4 amendment note in `FINAL_VERIFIED_BUILD_PLAN.md`, which stays untracked; see §6), `SEO/` and `scripts/audit/all-eo-forensic-audit.ts`.

## 1. Verifiable Implementation Claims

Line ranges are for the final Stage 4 tree. "M" means `tests/phase2-m-shell-route-matrix.test.ts` (65 tests); "S4" means `tests/phase2-mobile-shell-pwa.test.ts` (39 tests).

| Claim ID | File:line range | Exported symbol / route | SQL bound (LIMIT / index) + 42P01/42703 fallback | Flag / auth guard | Paired test name |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `CLAIM-P2-01` | `src/proxy.ts:346-492` | non-exported `handleMobileRequest` and helpers (`isMobilePath`, `isMobilePublicPath`, `isMobileAppShellEnabled`, `MOBILE_PARTNER_BLOCKED_HTML`, `mobileFramePolicy`, `mobileTokenCandidates`, `mobilePartnerRestricted`, `hasVerifiedPartnerSession`) | none (DB-free; HMAC only) | `MOBILE_APP_SHELL_ENABLED` kill switch (404 HTML / 503 JSON) | M `unset → /m 404 and /api/m 503 (before any auth)`; S4 `kill switch off → 404 on /m pages (login and icons included) and 503 on /api/m` |
| `CLAIM-P2-02` | `src/proxy.ts:551-553` | `proxy()` dispatch, placed after the stock-checker block and before `PUBLIC_PATHS`. The `.vercel.app` 308 still runs first | none | ADR-2.1 placement | M `.vercel.app → 308 to the hub still runs first`; M `GHL frame-ancestors is preserved for /embed/*`; M `desktop / and /api/health stay public` |
| `CLAIM-P2-03` | `src/proxy.ts:404-415` | Token order: header `x-ccpatio-staff-token`, then `ccpatio_m_session`, then CHIPS `ccpatio_staff_session`. De-duplicated; the first valid token wins | none | Layer 1 HMAC + `exp` | M `reaches every /m page via cookie, header or the CHIPS cookie`; M `an invalid header never blocks a valid cookie`; M `tampered, expired and wrong-prefix tokens are refused` |
| `CLAIM-P2-04` | `src/proxy.ts:455-492` | Unauthenticated, non-partner request: HTML gets a 307 to `/m/login?next=<safeMobileNextTarget>`; `/api/m/*` gets 401 `unauthenticated` with `no-store` | none | Layer 1 | M `HTML → 307 to /m/login with a safe next; API → 401 JSON`; S4 `an unauthenticated next= carrying an open-redirect payload is neutralised by the proxy` |
| `CLAIM-P2-05` | `src/proxy.ts:377-394`, `:417-447`, `:455-492` | **Stage 4.** Every external partner gets a terminal 403: HTML page or 403 JSON `partner_isolated`, never a `Location` header. This covers a partner staff token, and also no staff token plus a verified partner GHL embed / Partner Portal session. No approver exception | none (HMAC only) | `isPartnerPrincipalForInternalRoutes` (email + `ghl_role`) | M `PrimeView approver A/B, outside partner: terminal 403 …`; S4 `… with a GHL partner embed session and NO staff token → 403, never 307 /m/login`; S4 `a forged partner_ecommerce claim on an internal email is still a partner (403)`; S4 `an internal (non-partner) embed session without a staff token still goes to /m/login` |
| `CLAIM-P2-06` | `src/proxy.ts:360-362` | `/m/login`, `/m/icon` and `/m/icon/*` are public; `/manifest.webmanifest` stays a public static asset | none | public carve-out | M `/m/login and /m/icon/* pass without a session`; M `the manifest stays a public asset`; S4 `/m/login stays public for everyone …` |
| `CLAIM-P2-07` | `src/proxy.ts:397-401` | `/m` HTML gets `Content-Security-Policy: frame-ancestors 'none'`, `X-Frame-Options: DENY` and `X-Robots-Tag: noindex, nofollow` | none | frame policy | M `sets noindex and frame-ancestors 'none' on /m HTML` |
| `CLAIM-P2-08` | `src/proxy.ts:346` | `MOBILE_STANDALONE_SESSION_COOKIE = "ccpatio_m_session"`. The proxy exports only `proxy` and `config` and imports no DB module | none | Next 16 proxy export rule | M `the proxy cookie literal equals STANDALONE_STAFF_SESSION_COOKIE`; M `the proxy never imports the DB or staff-auth`; M `the proxy file exports only proxy and config` |
| `CLAIM-P2-09` | `src/lib/internal-route-guard.ts:17-20` | `"/m"` and `"/api/m"` added to `PARTNER_RESTRICTED_INTERNAL_PREFIXES` as exact segments. The R2 approver carve-out (`MOBILE_APPROVER_CATALOG_PREFIXES`, `isMobileApproverCatalogAccess`) was **removed in Stage 4** | none | partner default-deny | M `partner-restricts /m and /api/m by exact segment only`; S4 `the R2 approver carve-out is gone from the guard` |
| `CLAIM-P2-10` | `src/lib/m/m-copy.ts:86-108`, re-export at `src/lib/internal-route-guard.ts:76` | `safeMobileNextTarget(raw)`. Rejects anything that is not root-relative, plus `//`, `\`, encoded `//`, decode errors, any origin change, anything outside `/m`, and `/m/login`. Every rejection returns `/m` | none | open-redirect guard | M `safeMobileNextTarget (open-redirect fuzzing)` (19 payloads); S4 `safeMobileNextTarget(%j) → /m` (9 payloads) |
| `CLAIM-P2-11` | `src/lib/m/m-copy.ts:10-84` | `MOBILE_THEME_COOKIE`, `M_COPY` (`partnerBlockedBody` now points partners to the desktop Partner Portal), `BANNED_STAFF_UI_JARGON`, `findBannedUiJargon()` | none | plain-English rule | M `every M_COPY string is jargon-free`; S4 `the restricted copy points partners to the desktop Partner Portal in plain English`; S4 `banned vendor names never appear in rendered /m copy` |
| `CLAIM-P2-12` | `src/server/staff/m-route-auth.ts:22-156` | `requireMobileStaff(pathname, opts, deps)`, `isMobilePartnerEmail`, `toMobileStaffPrincipal`. **Stage 4 order:** partner check → 403 `partner_isolated` **before** the roster lookup (partner staff token, or no token plus a verified partner embed session); then 401 `unauthenticated`; then the roster re-check via `resolveVerifiedStaffFromRequestContext` → 401 `staff_revoked`; then a defence-in-depth partner check on the resolved identity | roster lookup is the existing `staffClaimsStillActive` (by `staffId`); fails closed | Layer 2 on every `/m` page except `/m/login` | S4 `a partner staff token → 403 before any roster lookup …`; S4 `no staff token + a verified partner session → 403, not 401`; S4 `a roster-resolved partner identity is still 403`; S4 `forged / expired / inactive staff tokens are rejected`; M `every /m page calls requireMobileStaff except /m/login` |
| `CLAIM-P2-13` | `src/app/(phone)/m/page.tsx:41-59`, `:61-127` | Home (`/m`). Publish pill from `assertCatalogWriteAllowed()`. Inventory Sync card from `katana_sync_meta` with `{ syncError: row?.lastError }`; the message is sanitized and replaced with plain copy if any jargon is left. A Layer 2 403 renders the restricted message (no redirect) | `.limit(1)` on PK `id='showroom_inventory'`; `catch` → "unavailable" (never a 500) | `requireMobileStaff("/m")` | M `a fresh snapshot with a sync error is red`; M `Home and Apps pass katana_sync_meta.last_error as syncError with a LIMIT 1 read`; S4 `pages render the restricted message on 403 instead of redirecting (no ?blocked=1 loop)` |
| `CLAIM-P2-14` | `src/app/(phone)/m/products/page.tsx:23-127`, `:129-217` | Products (`/m/products`). Joins `ecommerce_listings` (`archived_at IS NULL`) to `finished_goods_catalog`. Net dimensions via `resolveRosterNetDims` (Phase 0d), MSRP, first https photo. Search is trimmed, capped at 60 characters and LIKE-escaped. No cost, margin, supplier or vendor column is selected | `.limit(MOBILE_PRODUCTS_PAGE_LIMIT)` = 30; `catch` → plain "unavailable" | `requireMobileStaff("/m/products")` (staff only) | M `is bounded (LIMIT 30), net-dims only, and selects no cost columns`; S4 `Products selects no cost, margin, supplier, vendor or wholesale column`; S4 `Products search is trimmed, capped and LIKE-escaped`; S4 `Products shows net dimensions from the Phase 0d helper …` |
| `CLAIM-P2-15` | `src/app/(phone)/m/apps/page.tsx:32-55`, `:57-74`, `:76-169` | Apps (`/m/apps`). `setThemeAction` sets `ccpatio_m_theme` (Path=/m, SameSite=Lax, one year, not HttpOnly). Sync detail. HighLevel link (`:157`). `signOutAction` clears `ccpatio_m_session` and redirects to `/m/login` | `.limit(1)` on `katana_sync_meta`; `catch` → unavailable | `requireMobileStaff("/m/apps")` | M `is SSR'd from the cookie and scoped to data attributes` |
| `CLAIM-P2-16` | `src/app/(phone)/m/login/page.tsx:16-248` | `/m/login`. One OTP input (`one-time-code`, numeric, 6 digits, paste-safe) with a 6-cell overlay. 404 → paused, 429 → too many, 503 → unavailable. The token is never stored on the client; navigation goes through `safeMobileNextTarget` | none | public | M `uses one OTP input with iOS autofill attributes`; M `maps 404 to the paused notice and 429/503 to plain states`; :3105 `login-paused` views |
| `CLAIM-P2-17` | `src/app/(phone)/m/layout.tsx:17-64`, `src/app/(phone)/m/m-theme.css:1-387` | `metadata` (noindex, `appleWebApp`, icons), `viewport` (`viewportFit:"cover"`), theme SSR'd onto `data-m-theme`, tab bar Home · Products · Apps. Performs no auth | none | none | M `daylight text and accent meet 7:1 on the daylight canvas` |
| `CLAIM-P2-18` | `src/components/m/AssetSheet.tsx:14-132` | `AssetSheet`, `AssetThumbButton`. In-DOM `<dialog>` with `showModal()`, 48 px Close and Share controls, https-only URLs, never navigates at top level | none | none | M `opens photos in the in-DOM AssetSheet`; :3105 `photo-viewer` views (sheet open, URL stays `/m/products`) |
| `CLAIM-P2-19` | `src/app/manifest.ts:10-28`, `src/app/(phone)/m/icon/[size]/route.tsx:10-43` | `/manifest.webmanifest` (`scope /m`, standalone, icons `/m/icon/192` and `/m/icon/512`). Icon `GET` returns `ImageResponse` PNGs for 192 and 512; any other size → 404 | none | public | M `is scoped to /m and standalone`; M `serves 192 and 512 PNG icons at the fixed manifest paths, 404 otherwise` |
| `CLAIM-P2-20` | `src/server/staff/ghl-staff-sync.ts:226-233`, `:240-260`, `:290-291` | **Stage 4.** `isExternalPartnerStaffEmail`. `ensureBootstrapCatalogApprovers` and `syncGhlUsersIntoHubStaff` never insert or re-activate an external partner | unchanged queries (`LIMIT 1`) | leadership: partners are never on the roster | S4 `ensureBootstrapCatalogApprovers seeds only internal approvers`; S4 `syncGhlUsersIntoHubStaff skips partner HighLevel users (no insert, no re-activate)` |
| `CLAIM-P2-21` | `.gitignore:106-108` | `output/` is ignored (covers `output/qa/` and `output/pdf/`) | none | none | S4 `output/qa and output/pdf are ignored` |
| `CLAIM-P2-22` | `scripts/qa/generate-phase-qc-pdf.ts:1-526`, `scripts/qa/phase-2-qc-manifest.json` | Stage 4 visual PDF. Runs only against :3105. Counts egress from the log, reads gate results from logs and the vault state from git, mints tokens in-process, scans for leaks, and applies `addInitScript("window.__name = (fn) => fn;")` | one read-only `SELECT … LIMIT 5` for an internal exec_admin when `QA_STAFF_*` is unset | every partner probe must be 403 | generator exit 0 (§4) |

## 2. Zero-Touch Vault Proof (must print nothing)

    git diff --stat main -- src/inngest/woo-order.ts src/app/api/webhooks/woocommerce/route.ts src/inngest/clover-sync.ts src/app/api/webhooks/clover/route.ts src/server/integrations/clover src/server/integrations/qbo src/server/ledger src/lib/qbo-queue.ts src/server/sre/saga.ts src/server/sre/saga-store.ts src/server/woocommerce/order-saga-claim.ts src/server/woocommerce/ledger-leg.ts

- **Output lines:** `0`, both against `main` and against `HEAD` (the PDF generator re-runs both, and reports "vault clean=true").
- **Env files unchanged (`git status --short -- .env .env.local .env.test.local` prints nothing):** `YES` (status only; never diffed or read)
- **`git stash list` count:** `3` (unchanged)
- **`git diff --check`:** exit `0`
- **No migration, `schema.ts` or `package.json` change:** `git diff --name-only 696dabf -- drizzle src/server/db package.json package-lock.json` prints nothing (also asserted by S4 `Phase 2 touches no migration, schema.ts or package.json`).

## 3. Build, Typecheck, Lint & Test Outputs (final Stage 4 tree)

- `npm run typecheck` (`tsc --noEmit`, includes `scripts/`): exit `0`
- `npm run lint` (`eslint src tests --max-warnings=0`): exit `0`. Also `npx eslint scripts/qa/generate-phase-qc-pdf.ts --max-warnings=0`: exit `0`
- `npx vitest run --maxWorkers=4`: exit `0`. `Test Files 331 passed (331)`; `Tests 4369 passed | 38 skipped (4407)`
- `npm run build` (log-mode env injected in-process only): exit `0`. Route lines: `ƒ /m`, `ƒ /m/apps`, `/m/icon/[size]` (`● /m/icon/192`, `● /m/icon/512`), `ƒ /m/login`, `ƒ /m/products`, `○ /manifest.webmanifest`. An earlier build attempt failed type-check on a since-fixed generator typing error; the passing build came after the fix.

## 4. Passive :3105 Zero-Egress Proof

- **Start command:** the §9.2 env (`QA_EGRESS_BLOCK=1`, `DISABLE_EXTERNAL_OAUTH_REFRESH=1`, `POSTGRES_POOL_MAX=2`, every `*_MODE=log`, `NODE_OPTIONS=--require=./scripts/qa/qa-egress-preload.cjs`), plus `MOBILE_APP_SHELL_ENABLED=1` and `ENABLE_STANDALONE_EMAIL_OTP=0`. `next start -p 3105` with stderr to `output/qa/3105-server.log` (D-11).
- **`[qa-egress] BLOCK` lines during traversal:** `0`. The log holds only the three `preload active block=true` banners.
- **Generator:** `npx dotenv -e .env.local -- npx tsx scripts/qa/generate-phase-qc-pdf.ts --phase=2 --egress-log=output/qa/3105-server.log --gate-logs=output/qa`
  - Final output: `views=29; failing views=0; egress BLOCK=0; preload=true; browser non-GET external aborted=0; partner probes=12 all 403=true; gates ok=true; vault clean=true`
  - The 29 views are: 7 screens × 2 viewports (390×844, 412×915) × 2 themes, plus the Partner-Restricted screen.
  - The 12 probes are 3 partner identities × `/m`, `/m/products`, `/m/apps`, `/api/m/products`: a PrimeView approver staff token, an outside-partner staff token, and a PrimeView Partner Portal embed session with no staff token.
- **PDF:** `output/pdf/CCPATIO_PHASE_2_QC_VISUAL_REPORT.pdf` (5,883,529 bytes, `%PDF-1.4`). The report HTML was leak-scanned before rendering (0 emails, 0 tokens); `break-inside: avoid` is set on cards, rows, figures and screen groups.
- **Port 3105 closed after QA:** `YES` (`Get-NetTCPConnection -LocalPort 3105 -State Listen` empty)
- **Production health after QA:** `GET https://hub.ccpatio.com/api/health` → `200`

## 5. Deviations From The Plan

| ID | Plan section | What changed | Why | Evidence (file:line) |
| :--- | :--- | :--- | :--- | :--- |
| D-1 | §2.3 `icon.tsx` | Icons are a route handler at `src/app/(phone)/m/icon/[size]/route.tsx` | The metadata convention served a hashed path (`/m/icon-1my0yp/192`), so the manifest's fixed `/m/icon/192` would 404 | `src/app/(phone)/m/icon/[size]/route.tsx:10-43`; `src/app/(phone)/m/layout.tsx:23-30` |
| D-2 | Stage 3 paste (5 tabs) | 3 tabs: Home · Products · Apps | Plan §2.3. Capture is Phase 3 and Orders is Phase 5 | `src/app/(phone)/m/layout.tsx:46-64` |
| D-3 | Stage 3 paste (`frameableLoginTarget`) | New `safeMobileNextTarget` | Plan §0.5: `frameableLoginTarget` is private to the proxy and GHL-specific | `src/lib/m/m-copy.ts:86-108` |
| D-4 | §2.3 guard exports `safeMobileNextTarget` | Implemented in pure `m-copy.ts` and re-exported from the guard | The client login page must not bundle the guard's email allow-lists | `src/lib/internal-route-guard.ts:76` |
| D-5 | Stage 3 paste (GHL hand-off) | Only an "Open the HighLevel app" link | ADR-2.5 defers the hand-off builder to Phase 5 | `src/app/(phone)/m/apps/page.tsx:157` |
| D-6 | §2.3 `redactListingForPartner` | Cost and vendor columns are never selected, and partners cannot reach Products at all | Stronger than redacting after the query | `src/app/(phone)/m/products/page.tsx:56-127` |
| D-7 | ADR-2.1 `applyFramePolicy` | `/m` uses `frame-ancestors 'none'` + `X-Frame-Options: DENY` | The standalone first-party PWA is never framed. `/embed` is unchanged | `src/proxy.ts:397-401` |
| D-8 | §2.3 Sign Out via `POST /api/auth/otp/logout` | A server action clears the cookie with the same attributes | No extra client file | `src/app/(phone)/m/apps/page.tsx:45-55` |
| D-9 | §2.3 "`AssetSheet` portal" | Each thumbnail mounts its own top-layer `<dialog>` | `showModal()` already renders in the top layer | `src/components/m/AssetSheet.tsx:30-132` |
| D-10 | §2.3 tab bar | Page-rendered markers + CSS `:has()` | A server layout cannot read the pathname; no extra client file | `src/app/(phone)/m/m-theme.css:318-326` |
| D-11 | §9.2 start command | `next start` without the dotenv wrapper (Next loads `.env.local` itself), plus `MOBILE_APP_SHELL_ENABLED=1`, `ENABLE_STANDALONE_EMAIL_OTP=0` and `GHL_ECOM_STATUS_ROUTING=log` | The shell must be on, and OTP is forced off so no code email can be sent | `output/qa/3105-server.log` (local) |
| D-12 | §5 budget counts docs | This AAR, the Stage 4 test file and the two QA tooling files are outside the 15-file product budget | §8 and §10 require them | this file |
| D-13 | §2.3 `M_COPY` | Extra keys | Every visible `/m` string goes through the jargon test | `src/lib/m/m-copy.ts:28-67` |
| D-14 | §9.1 item 7 header name | The header is `x-ccpatio-staff-token` (`roles.ts:36`), not `x-ccpatio-staff-session` | The plan text is wrong | `src/proxy.ts:404-415` |
| D-15 | ADR-2.2 R2 carve-out; §9.1 item 8; §10 correction #6 | **Stage 4 (leadership): superseded.** External partners, the PrimeView approvers included, get a terminal 403 on every `/m` page and every `/api/m` verb. There is no `/m?blocked=1` redirect and no approver allow-list | PrimeView partners are never seeded into `hub_staff_members`. Under R2, Layer 1 sent approvers toward Home while Layer 2 bounced them to `/m/login` (`staff_revoked`) | `src/proxy.ts:455-492`; `src/server/staff/m-route-auth.ts:123-156` |
| D-16 | §2.3 manifest (file list) | `src/server/staff/ghl-staff-sync.ts` modified (a 16th product file) | Leadership: partners must never be seeded. Two Phase 1 paths could insert them: the bootstrap seed and the GHL user import. Code-only fix; no DB write was made | `src/server/staff/ghl-staff-sync.ts:226-291` |
| D-17 | Stage 4 paste flag name `MOBILE_APP_MODE` | Kept the plan's `MOBILE_APP_SHELL_ENABLED` | Plan §8 fixes the flag name | `src/proxy.ts:364-366` |
| D-18 | §10 generator reference | Generator adapted: probes expect 403 for every partner (including a Partner Portal embed session); gates and vault are read from logs and git; QA staff identity falls back to a read-only roster lookup; the browser may only GET from other hosts; a searched Products screen and the paused-login and photo-viewer steps were added | Follows D-15, and keeps every number in the PDF from being self-reported | `scripts/qa/generate-phase-qc-pdf.ts` |

## 6. Stage 4 Adversarial QC Findings & Repairs

| # | Severity | Finding (verified against the code, not the AAR prose) | Repair | Regression test |
|---|---|---|---|---|
| QC-1 | Critical | **Layer 1 and Layer 2 disagreed for PrimeView approvers.** `proxy.ts` let approvers through to `/m` and `/m/products` (R2), but `requireMobileStaff` ran the roster check first. Approvers have no roster rows, so the result was 401 `staff_revoked` and a redirect to `/m/login`. Partner Portal sessions without a staff token were also sent to `/m/login` instead of being told the app is staff only. | Removed the R2 carve-out. Layer 1 returns a terminal 403 for any partner staff token and for a verified partner embed session with no staff token. Layer 2 runs the partner check before the roster lookup, and pages render the restricted message instead of redirecting. The 403 copy points to the desktop Partner Portal. | S4 `QC-1 …` (19 tests); M partner tests updated |
| QC-2 | High | **Partner roster seeding existed in Phase 1 code.** `ensureBootstrapCatalogApprovers()` inserted both PrimeView approvers whenever the legacy GHL OTP request ran (`staff-auth.ts:236`), and `syncGhlUsersIntoHubStaff()` would import or re-activate any GHL user. A read-only check found no active PrimeView rows today. | Both paths skip `isExternalPartnerStaffEmail`. No DB writes were made. | S4 `QC-2 …` (3 tests) |
| QC-3 | Verified OK | Forged, tampered, expired and inactive tokens are rejected on the header and cookie paths in both layers. Open-redirect payloads all go to `/m`. The `.vercel.app` 308 still runs first. `/embed` keeps the GHL `frame-ancestors`. `/m` denies framing. The kill switch gives 404 / 503. | none needed | M + S4 `QC-3 …` |
| QC-4 | Verified OK | Products: LIMIT 30, Phase 0d net dimensions, no cost/margin/supplier columns in the select or the HTML, LIKE-escaped search. Home and Apps pass `syncError`. 0 jargon hits. `/m/login` handles 404 in plain English. Icons return 200 `image/png`. AssetSheet stays in the app. | none needed | M + S4 + :3105 views |
| QC-5 | Low | Leftover approver-only UI (the `?blocked=1` notice, the partner-trimmed Home, a CSS rule hiding the Apps tab for partners) became dead code after QC-1. | Removed. | S4 `pages render the restricted message …` |
| QC-6 | Low | `hasVerifiedPartnerSession` briefly checked E2E god-mode cookies, but those only ever verify for `@ccpatio.com`, so the branch could never match. | Removed; documented in the code comment. | n/a |

**Plan note.** As the Stage 4 brief instructed, a dated amendment was added to `docs/plans/FINAL_VERIFIED_BUILD_PLAN.md`. The file stays untracked and uncommitted. The amendment records that ADR-2.2 / R2 is superseded for `/m` and that partners are never seeded.

**Behaviour change to note.** `syncGhlUsersIntoHubStaff` now skips every identity `isPartnerPrincipalForInternalRoutes` treats as a partner: emails outside `@ccpatio.com` that are not on the full-catalog list. The bootstrap Exec Admins are unaffected (checked).

# PHASE 2.5 BUILDER AFTER-ACTION REPORT (AAR)

- **Branch:** `phase2/02b-anvil-brand-ghl-offboard` (Stage 4 QC repaired and sealed as a local commit; see §6)
- **Base commit SHA:** `caff827`. `phase2/0d-fedex-net-vs-crate-dims` is still `0526d93`, `phase2/01-lanes-auth-grants` is still `696dabf`, and `phase2/02-mobile-shell-pwa` is still `caff827`.
- **Migration(s):** `NONE`. Phase 2.5 has zero SQL migrations, zero `src/server/db/*` edits, and zero `package.json` / `package-lock.json` edits. The migration journal stays at idx 97 (`0095_security_grants_and_staff_otp`).
- **Flags and verified defaults:**
  - `GHL_STAFF_OFFBOARD_SYNC_MODE=unset` → `log` (practice run; only the exact trimmed value `"live"` performs offboarding writes). Implemented by `offboardSyncMode()` in `src/server/staff/ghl-offboard-policy.ts:17-21`.
  - `MOBILE_APP_SHELL_ENABLED=unset` → off (unchanged from Phase 2).
  - `ENABLE_STANDALONE_EMAIL_OTP=unset` → off (unchanged from Phase 1).
- **File budget:** product files `15/15` (modify `11`, new `4`). Outside the product budget (D-12): `scripts/qa/generate-phase-qc-pdf.ts` (modify), `scripts/qa/phase-2b-qc-manifest.json` (new), and this AAR (`docs/aar/PHASE_2B_BUILDER_AAR.md`, new).
- **Brand boundary scan:** `findInternalBrandLeak()` over every customer-facing module (`src/server/pim/tear-sheet.ts`, `src/server/ghl/ecom-status-message.ts`, `src/server/shipping/woo-shipping-plugin-zip.ts`, `MOBILE_PARTNER_BLOCKED_HTML` in `src/proxy.ts`, plus `src/app/docs` and `src/app/api/feeds` checked for existence — neither exists yet): `0` hits. Static import graph over `src/` and `scripts/` matches the exact 7-file ADR-2b.1 allow-list for `@/lib/brand/anvil-config`.

| Path | Tag |
| :--- | :--- |
| `src/lib/brand/anvil-config.ts` | NEW (create) |
| `src/server/staff/ghl-offboard-policy.ts` | NEW (create) |
| `src/components/m/TeamAccessRefresh.tsx` | NEW (create) |
| `tests/phase2b-anvil-brand-ghl-offboard.test.ts` | NEW (create) |
| `src/lib/m/m-copy.ts` | EXISTING (modify — sealed at caff827) |
| `src/app/(phone)/m/layout.tsx` | EXISTING (modify — sealed at caff827) |
| `src/app/manifest.ts` | EXISTING (modify — sealed at caff827) |
| `src/app/(phone)/m/icon/[size]/route.tsx` | EXISTING (modify — sealed at caff827) |
| `src/app/(phone)/m/login/page.tsx` | EXISTING (modify — sealed at caff827) |
| `src/app/(phone)/m/page.tsx` | EXISTING (modify — sealed at caff827) |
| `src/app/(phone)/m/apps/page.tsx` | EXISTING (modify — sealed at caff827) |
| `src/server/staff/ghl-staff-sync.ts` | EXISTING (modify — sealed at caff827) |
| `src/server/staff/staff-auth.ts` | EXISTING (modify — sealed at caff827) |
| `tests/packet-f8-iphone-staff-and-mobile.test.ts` | EXISTING (modify — legacy test fix) |
| `tests/phase1-lanes-auth-and-grants.test.ts` | EXISTING (modify — legacy test fix) |
| `scripts/qa/generate-phase-qc-pdf.ts` | EXISTING (modify — QA tooling, outside product budget per D-12) |
| `scripts/qa/phase-2b-qc-manifest.json` | NEW (create — QA tooling, outside product budget per D-12) |
| `docs/aar/PHASE_2B_BUILDER_AAR.md` | NEW (create — this report, outside product budget per D-12) |

Untouched: `src/proxy.ts`, `src/server/staff/m-route-auth.ts`, `src/lib/internal-route-guard.ts`, `src/app/api/auth/staff/sync-ghl-users/route.ts`, `src/app/(phone)/m/m-theme.css`, `drizzle`, `src/server/db/*`, `package.json`, `package-lock.json`, `.env*`, `stash@{0}`–`stash@{2}`, `docs/plans/*`, `output/pdf/*`, `SEO/`, `scripts/audit/all-eo-forensic-audit.ts`, and all §0.4 vault paths.

## 1. Verifiable Implementation Claims

All paired tests below are in `tests/phase2b-anvil-brand-ghl-offboard.test.ts` (32 tests at Stage 3; 37 after the Stage 4 repairs in §6) unless noted otherwise. Line ranges were refreshed in Stage 4 after the repairs.

| Claim ID | File:line range | Exported symbol / route | SQL bound (LIMIT / index) + 42P01/42703 fallback | Flag / auth guard | Paired test name |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `CLAIM-P2B-01` | `src/lib/brand/anvil-config.ts:1-30` | `ANVIL_APP_NAME`, `ANVIL_SHORT_NAME`, `ANVIL_WORKSPACE_BADGE`, `ANVIL_ATTRIBUTION`, `ANVIL_ICON_MARK`, `ANVIL_APP_DESCRIPTION`, `CUSTOMER_BANNED_BRAND_TERMS`, `findInternalBrandLeak` | none (pure, 0 imports) | ADR-2b.1 internal-only allow-list | `anvil-config.ts is pure (zero imports) and exports all constants`; `static import graph: only the 7 allow-listed files import anvil-config`; `findInternalBrandLeak catches Anvil and GB Industries case-insensitively` |
| `CLAIM-P2B-02` | `src/lib/m/m-copy.ts:28-83` | `M_COPY` (`appName`/`appShortName`/`appDescription` removed; Team Access + 6 breaker strings added) | none (pure, 0 imports; never imports `anvil-config`) | plain-English rule | `every M_COPY string and TeamAccessRefresh JSX text is jargon-free`; `customer-facing modules and Partner-Restricted HTML contain zero internal brand leaks` |
| `CLAIM-P2B-03` | `src/app/(phone)/m/layout.tsx:14-97` | `metadata`, `MobileLayout` (`data-m-brand-bar` with `ANVIL_SHORT_NAME` + `ANVIL_WORKSPACE_BADGE`) | none | Layer 1 + Layer 2 in pages (no auth in layout) | `:3105` `/m` and `/m/apps` checks across 390×844 and 412×915, dark & daylight |
| `CLAIM-P2B-04` | `src/app/(phone)/m/login/page.tsx:14`, `:138`, `:247-253` | `MobileLoginPage` (`ANVIL_APP_NAME` title + `ANVIL_ATTRIBUTION` footer) | none | public `/m/login` | `:3105` `/m/login` checks across 390×844 and 412×915, dark & daylight |
| `CLAIM-P2B-05` | `src/app/(phone)/m/page.tsx:14`, `:86` | `MobileHomePage` (`ANVIL_WORKSPACE_BADGE` on Home) | unchanged `katana_sync_meta` `LIMIT 1` | `requireMobileStaff("/m")` | `:3105` `/m` checks across 390×844 and 412×915, dark & daylight |
| `CLAIM-P2B-06` | `src/app/manifest.ts:7-19` | `manifest()` (`name`, `short_name`, `description` from `anvil-config`) | none | public static asset | `manifest and icon route use the Anvil brand constants`; `:3105` `GET /manifest.webmanifest` |
| `CLAIM-P2B-07` | `src/app/(phone)/m/icon/[size]/route.tsx:9-41` | `GET` (`ANVIL_ICON_MARK` `"A"` glyph at 192 and 512, 404 otherwise) | none | public `/m/icon/*` | `manifest and icon route use the Anvil brand constants`; `:3105` `GET /m/icon/192`, `512`, `64` |
| `CLAIM-P2B-08` | `src/server/staff/ghl-offboard-policy.ts:1-170` | `OFFBOARD_MAX_REMOVAL_RATIO`, `OFFBOARD_ROSTER_CAP`, `OFFBOARD_MIN_INTERNAL_GHL_USERS`, `offboardSyncMode`, `offboardProtectedEmails`, `isInternalOffboardSuperAdmin`, `planGhlOffboard` | none (pure, no DB/network) | `GHL_STAFF_OFFBOARD_SYNC_MODE` (default `log`), 6 circuit breakers, exact `> 0.40` ratio check (`* 5 > * 2`) | `offboardSyncMode defaults to log and only accepts exact 'live'`; `offboardProtectedEmails is the lower-cased union of bootstrap execs and SuperAdmins`; `isInternalOffboardSuperAdmin excludes partner emails even on the SuperAdmin list`; all 8 `planGhlOffboard` tests |
| `CLAIM-P2B-09` | `src/server/staff/ghl-staff-sync.ts:146-259`, `:261-263` (`StaffDbExecutor`), `:337-583` (transaction `:522-563`) | `fetchGhlLocationUsers` (additive `meta`), `syncGhlUsersIntoHubStaff(opts?, deps?)` | `LIMIT 501` (`OFFBOARD_ROSTER_CAP + 1`) on `hub_staff_members`; live mode runs, inside ONE `db.transaction` (Stage 4 repair), the bootstrap seed + import loop, then (only with `>= 1` candidate) 1 bounded `UPDATE` (`id IN (...) AND is_active = true AND ghl_user_id IS NOT NULL AND lower(email) NOT IN (...)`) + 1 `INSERT liz_audit_events` (`tool_name = 'team_access_refresh'`, 64-hex SHA-256 `args_digest`, `offboarded:<rows the UPDATE returned>`) | no-option path unchanged (import-only + QC-2 partner skip); `log` mode 0 writes; `live` mode plans before any write | `fetchGhlLocationUsers preserves users and returns pagination meta`; `log mode (default): 0 DB writes total, returns display name only and wouldImport/wouldUpdate`; `live mode: 0 DB writes on every abort reason` (asserts each reason); `live mode: 1 bounded UPDATE hub_staff_members + 1 liz_audit_events insert with exact SHA-256` (asserts 1 transaction); `live mode: SuperAdmin confirmLargeRemoval writes confirmation_token and sorted SHA-256`; `Stage 4: live mode, ready with 0 candidates: …`; `Stage 4: live removed count comes from the UPDATE's returned rows …`; `Stage 4: a failed audit insert rejects the whole live run …`; `desktop no-option syncGhlUsersIntoHubStaff stays import-only and skips partners` |
| `CLAIM-P2B-10` | `src/server/staff/ghl-staff-sync.ts:580-634` | `refreshTeamAccess(input, deps)` | `LIMIT 1` active `hub_staff_members` lookup by `id` | DB re-read requires `is_active = true`, `role = 'exec_admin'`, and non-partner; never calls `probeGhlStaffAuthScopes()` | `refreshTeamAccess refuses inactive or non-exec_admin DB rows without fetching GHL`; `Stage 4: refreshTeamAccess for an active exec_admin defaults to a practice run with 0 writes`; `Stage 4: refreshTeamAccess ignores confirmLargeRemoval from a non-SuperAdmin exec in live mode` |
| `CLAIM-P2B-11` | `src/components/m/TeamAccessRefresh.tsx:1-98` | `TeamAccessRefresh`, `TeamAccessActionState`, `TeamAccessRefreshProps` | none (client component, `useActionState`, 0 browser storage, 0 server/guard/brand imports) | confirm checkbox rendered only when `needsLargeRemovalConfirm` is true; `>= 48px` tap targets; `16px` checkbox font size | `every M_COPY string and TeamAccessRefresh JSX text is jargon-free`; `:3105` `/m/apps` geometry & jargon checks |
| `CLAIM-P2B-12` | `src/app/(phone)/m/apps/page.tsx:40-115`, `:233-249` | `setThemeAction`, `refreshTeamAccessAction`, `MobileAppsPage` (`TeamAccessRefresh` + `ANVIL_ATTRIBUTION` footer) | delegates to `refreshTeamAccess` | `requireMobileStaff("/m/apps")` on BOTH `setThemeAction` and `refreshTeamAccessAction`; card rendered only when `auth.staff.role === "exec_admin"` | `apps/page.tsx guards both setThemeAction and refreshTeamAccessAction and gates the card on exec_admin`; `:3105` `/m/apps` checks |
| `CLAIM-P2B-13` | `src/server/staff/staff-auth.ts:127-147` | `resolveStaffSessionFromRequest` | `staffClaimsStillActive` `LIMIT 1` on `hub_staff_members` by `id` (fail-closed) | header, then `ccpatio_m_session`, then CHIPS cookie; revoked/invalid header never blocks valid cookie | `rejects inactive row, changed email, and DB error on header, ccpatio_m_session, and CHIPS cookie`; `a revoked header falls back to a valid active cookie`; `all 9 desktop caller files still import and call resolveStaffSessionFromRequest` |
| `CLAIM-P2B-14` | `tests/packet-f8-iphone-staff-and-mobile.test.ts:285-286`, `tests/phase1-lanes-auth-and-grants.test.ts:1004` | legacy mock queue updates for `resolveStaffSessionFromRequest` | fake DB select queues using existing `KIAN` / `STAFF` constants (0 literal emails added) | ADR-2b.4 test compatibility | full Vitest suite (`332` files, `4401 passed`) |
| `CLAIM-P2B-15` | `scripts/qa/generate-phase-qc-pdf.ts:22`, `:30-45` (Stage 4: `asRole`, `expectText`, `expectNoText`), `:52`, `:282-291` (Stage 4: `brandProblemsFor`), `:335-341`, `:417-433`, `:517`, `:547`; `scripts/qa/phase-2b-qc-manifest.json` | `phaseNumber: 2 \| "2b" \| 3 \| 4 \| 5 \| 6`, upper-cased PDF filename `CCPATIO_PHASE_2B_QC_VISUAL_REPORT.pdf`, `ANVIL_ATTRIBUTION` in h1 + footer, per-screen brand checks + partner-screen `findInternalBrandLeak()` (Stage 4) | none (QA tooling; run against `output/pdf/` in Stage 4) | internal QC PDF only | `npx eslint scripts/qa/generate-phase-qc-pdf.ts --max-warnings=0` exit `0`; static import graph test includes it as allow-list entry 7/7 |

## 2. Zero-Touch Vault Proof (must print nothing)

    git diff --stat main -- src/inngest/woo-order.ts src/app/api/webhooks/woocommerce/route.ts src/inngest/clover-sync.ts src/app/api/webhooks/clover/route.ts src/server/integrations/clover src/server/integrations/qbo src/server/ledger src/lib/qbo-queue.ts src/server/sre/saga.ts src/server/sre/saga-store.ts src/server/woocommerce/order-saga-claim.ts src/server/woocommerce/ledger-leg.ts

- **Output lines:** `0`
- **Env files unchanged (`git status --short -- .env .env.local .env.test.local` prints nothing):** `YES` (status only; never read, diffed, or printed)
- **Untouched paths (`git diff --name-only caff827 -- drizzle src/server/db package.json package-lock.json src/proxy.ts src/server/staff/m-route-auth.ts src/lib/internal-route-guard.ts src/app/api/auth/staff/sync-ghl-users/route.ts "src/app/(phone)/m/m-theme.css"`):** `0` lines
- **`git stash list` count:** `3` (unchanged)
- **`git diff --check`:** exit `0`

## 3. Build, Typecheck, Lint & Test Outputs

- `npm run typecheck` (`tsc --noEmit`): exit `0` (initial run caught 2 type annotations in `tests/phase2b-anvil-brand-ghl-offboard.test.ts`; fixed and re-ran to exit `0`).
- `npm run lint` (`eslint src tests --max-warnings=0`): exit `0` (plus `npx eslint tests/phase2b-anvil-brand-ghl-offboard.test.ts --max-warnings=0` exit `0` after the type-annotation fix).
- `npx eslint scripts/qa/generate-phase-qc-pdf.ts --max-warnings=0`: exit `0`.
- `npx vitest run --maxWorkers=4`: exit `0` — `Test Files 332 passed (332)`, `Tests 4401 passed | 38 skipped (4439)`, duration `142.85s` (followed by targeted re-run of `tests/phase2b-anvil-brand-ghl-offboard.test.ts` after the 2 type annotations: `32 passed (32)`, exit `0`).
- `npm run build` (log-mode env vars injected in-process only): exit `0`. Relevant route lines: `ƒ /m`, `ƒ /m/apps`, `/m/icon/[size]` (`● /m/icon/192`, `● /m/icon/512`), `ƒ /m/login`, `ƒ /m/products`, `○ /manifest.webmanifest`.

## 4. Passive :3105 Zero-Egress Proof

- **Start command:** §9.2 command with `QA_EGRESS_BLOCK=1`, `DISABLE_EXTERNAL_OAUTH_REFRESH=1`, `POSTGRES_POOL_MAX=2`, all `*_MODE=log` (including `GHL_STAFF_OFFBOARD_SYNC_MODE=log` and `GHL_ECOM_STATUS_ROUTING=log`), `MOBILE_APP_SHELL_ENABLED=1`, `ENABLE_STANDALONE_EMAIL_OTP=0`, `NODE_OPTIONS=--require=./scripts/qa/qa-egress-preload.cjs`, stderr logged to `output/qa/3105-server.log`.
- **Preload active:** `YES` (`[qa-egress] preload active block=true` present in `output/qa/3105-server.log`).
- **`[qa-egress] BLOCK` lines during traversal:** `0`.
- **Verification checks against `http://127.0.0.1:3105` (no click on Refresh Team Access; `output/pdf/*` untouched):**
  - `GET /manifest.webmanifest`: HTTP `200`, `name="Anvil — CC Patio"`, `short_name="Anvil"`, `scope=/m`.
  - `GET /m/icon/192`: HTTP `200`, `image/png`. `GET /m/icon/512`: HTTP `200`, `image/png`. `GET /m/icon/64`: HTTP `404`.
  - Playwright phone views (`390×844` and `412×915`, `dark` and `daylight`): `12/12` passed (`/m/login` title + attribution, `/m` header bar + `Workspace: CC Patio`, `/m/apps` Team Access card + attribution, `overflowPx=0`, `smallInputs=0`, `smallTaps=0`, `jargon=0`).
  - Partner isolation probes (3 partner identities × `/m`, `/m/products`, `/m/apps`, `/api/m/products`): `12/12` returned HTTP `403`, no `Location` header, `findInternalBrandLeak()` = `[]`, HTML contained `"CC Patio"`.
  - Browser non-GET external requests aborted: `0`.
- **Port 3105 closed after QA (`Get-NetTCPConnection -LocalPort 3105 -ErrorAction SilentlyContinue` empty):** `YES` (`PORT_3105_CONNS=0`).
- **Production health after QA:** `GET https://hub.ccpatio.com/api/health` → HTTP `200`.

## 5. Deviations From The Plan

| Plan section | What changed | Why | Evidence (file:line) |
| :--- | :--- | :--- | :--- |
| §2b.3 `anvil-config.ts` | Added `ANVIL_APP_DESCRIPTION` alongside the 5 named constants | Keeps the Anvil description inside the allow-listed module instead of `m-copy.ts` (since `src/proxy.ts` imports `M_COPY`) | `src/lib/brand/anvil-config.ts:21` |
| §2b.3 `ghl-staff-sync.ts` | `syncGhlUsersIntoHubStaff(opts?, deps?)` and `ensureBootstrapExecAdmins(db = getDb())` accept an optional `db`/`fetchUsers` dependency | Allows `refreshTeamAccess` and unit tests to inject a fake DB/fetcher so dry-run `0` writes and live `1` update + `1` audit insert are directly verifiable without affecting no-option callers | `src/server/staff/ghl-staff-sync.ts:261`, `:394-400` |
| §2b.3 `ghl-staff-sync.ts` | Live mode evaluates `planGhlOffboard()` before `ensureBootstrapExecAdmins()` and the import loop | Guarantees all 6 circuit-breaker aborts produce `0` DB writes in live mode (AC-2b.3) | `src/server/staff/ghl-staff-sync.ts:427-490` |
| §2b.7 QC PDF | Left `output/pdf/*` untouched during Stage 3; ran passive `:3105` Playwright + manifest/icon + 12 partner probes via a scratch verification script | Respects the Stage 3 guardrail leaving `output/pdf/*` untouched for Stage 4 QC PDF generation | §4 above |
| §5 budget (D-12) | `scripts/qa/generate-phase-qc-pdf.ts`, `scripts/qa/phase-2b-qc-manifest.json`, and this AAR are tracked outside the 15-file product budget | Follows D-12 and §2b.3 | file table above |
| §2b.4 live-mode writes (Stage 4) | The live bootstrap seed, import loop, deactivation `UPDATE` and audit `INSERT` run inside one `db.transaction` | Makes the card's "Nothing was changed" error message true on any mid-run failure; same statements, same bounds | `src/server/staff/ghl-staff-sync.ts:522-563` |
| §10 generator (Stage 4) | Optional `asRole`, `expectText`, `expectNoText` per screen, plus a partner-screen `findInternalBrandLeak()` / "CC Patio" check and a scorecard row | Proves the brand boundary and the exec-only card in the PDF itself instead of in a scratch script; Phase 2 manifests are unaffected (fields optional) | `scripts/qa/generate-phase-qc-pdf.ts:30-45`, `:282-291`, `:335-341`, `:547` |

## 6. Stage 4 Adversarial QC Findings & Repairs

Independent re-audit of `git diff caff827` plus the 4 new files. Every `CLAIM-P2B-*` was re-checked against the code, not the prose above.

### 6.1 Verified without change

- **Scratch and budget hygiene:** `verify-phase2b-3105.ts` exists nowhere in the working tree (including `output/qa/`), so nothing was relocated. Product files stay `15/15` (11 modify + 4 new) plus the 3 D-12 QA/doc files. 0 migrations; 0 edits to `drizzle`, `src/server/db/*`, `package.json`, `package-lock.json`, `src/proxy.ts`, `m-route-auth.ts`, `internal-route-guard.ts`, `api/auth/staff/sync-ghl-users/route.ts` and `m-theme.css`. `git diff --check` is clean, with no BOM or CR bytes in any changed file.
- **Brand boundary:** `anvil-config.ts` has 0 imports. The import graph over `src/` and `scripts/` is exactly the 7 ADR-2b.1 files. `m-copy.ts` and `MOBILE_PARTNER_BLOCKED_HTML` do not import it and contain no "Anvil" or "GB Industries" (`partnerBlockedTitle` = "This page is for CC Patio staff"). `M_COPY.appName` / `appShortName` / `appDescription` have 0 remaining callers.
- **Log mode:** 0 DB writes (no `ensureBootstrapExecAdmins`, no import, no update, no insert). The server action returns display names only. `logStructured` logs counts and the abort reason only; no email, staff ID, GHL ID or digest reaches the UI or logs.
- **Breakers and guards:** all 6 aborts return before any write. `ghl_user_id IS NULL` rows and the protected union are never candidates, and the `UPDATE` re-applies `ghl_user_id IS NOT NULL` + `lower(email) NOT IN (protected)`. `confirmLargeRemoval` needs `isInternalOffboardSuperAdmin` (non-partner SuperAdmin) in both the planner and the audit `confirmation_token`. `refreshTeamAccess` re-reads `id + is_active` with `LIMIT 1`, requires `role = 'exec_admin'` and non-partner, and never calls `probeGhlStaffAuthScopes()`. `setThemeAction` and `refreshTeamAccessAction` both re-run `requireMobileStaff("/m/apps")`.
- **Desktop revocation:** `resolveStaffSessionFromRequest` checks the header, `ccpatio_m_session` and CHIPS in order. Each candidate needs HMAC + expiry + `staffClaimsStillActive` (fail-closed `catch → false`), and a revoked header falls through to a valid cookie. The 2 legacy test edits use the `KIAN` / `STAFF` constants only (0 literal emails).

### 6.2 Defects found and repaired

| # | Defect | Repair | Regression test |
| :--- | :--- | :--- | :--- |
| S4-1 | Live mode wrote the bootstrap seed, import, deactivation and audit row as separate statements. A failure after the `UPDATE` (e.g. the audit insert) left staff removed with no audit row, while the card showed "Team Access check could not finish. Nothing was changed." | One `db.transaction` around all live writes (`ghl-staff-sync.ts:522-563`); helper signatures widened to `StaffDbExecutor` (`:261-263`) | `Stage 4: a failed audit insert rejects the whole live run inside the transaction (rolled back)`; the existing live test now asserts 1 transaction and every write `inTx` |
| S4-2 | `removed` fell back to the planned candidate count when `.returning()` was not an array: a possible false offboard count in the UI and in `result_status` | Count only the rows the `UPDATE` returned (non-array → `0`) | `Stage 4: live removed count comes from the UPDATE's returned rows, never the planned count` |
| S4-3 | Test gaps: nothing covered a live `ready` plan with 0 candidates; the abort test did not check *which* breaker fired; `refreshTeamAccess` had no happy-path test (default log mode) and no test that a non-SuperAdmin's confirm is ignored | 5 tests added, 2 tightened (`expect(seen).toEqual([...6 reasons])`, transaction asserts) | `Stage 4: live mode, ready with 0 candidates: …`; `Stage 4: refreshTeamAccess for an active exec_admin defaults to a practice run with 0 writes`; `Stage 4: refreshTeamAccess ignores confirmLargeRemoval from a non-SuperAdmin exec in live mode` |
| S4-4 | The QC PDF showed the brand screens but never checked their text; the Stage 3 brand/partner proof lived only in a deleted scratch script | Generator: per-screen `expectText` / `expectNoText`, partner-screen `findInternalBrandLeak() = []` + "CC Patio", and an `asRole` screen (`/m/apps` signed as `showroom_cs`, card hidden). Manifest updated | PDF scorecard row "Brand words on screen": 0 problems in 17 checked screens |

### 6.3 Fresh Stage 4 gates (final tree, logs in `output/qa/`)

- `npx vitest run --maxWorkers=4`: exit `0` — `Test Files 332 passed (332)`, `Tests 4406 passed | 38 skipped (4444)`, `153.70s`. Phase 2.5 file: `37 passed`.
- `npm run typecheck`: exit `0`. `npm run lint`: exit `0`. `npx eslint scripts/qa/generate-phase-qc-pdf.ts --max-warnings=0`: exit `0`.
- `npm run build` (log-mode env in-process): exit `0`; `ƒ /m`, `ƒ /m/apps`, `● /m/icon/192`, `● /m/icon/512`, `ƒ /m/login`, `ƒ /m/products`, `○ /manifest.webmanifest`.

### 6.4 Passive :3105 and QC PDF

- §9.2 start command (`GHL_STAFF_OFFBOARD_SYNC_MODE=log`, `QA_EGRESS_BLOCK=1`, preload active). `GET /manifest.webmanifest` → `200`, `name="Anvil — CC Patio"`, `short_name="Anvil"`, `scope=/m`; `/m/icon/192` and `/512` → `200 image/png`; `/m/icon/64` → `404`.
- Generator output: `output/pdf/CCPATIO_PHASE_2B_QC_VISUAL_REPORT.pdf` (`1,214,504` bytes, 7 pages). Views `17` (4 screens × 2 viewports × 2 themes + the Partner-Restricted screen), failing views `0`, egress `BLOCK = 0`, browser non-GET external aborted `0`, partner probes `12/12` HTTP `403` with no `Location`, gates ok, vault clean. "Refresh Team Access" was never tapped.
- Visual check (all 7 pages): clean page breaks, no clipped tables, attribution footer on every page. Note: on the iPhone 390×844 Apps shots the card's button sits below the fold behind the tab bar (viewport screenshots, not full page); the text check covers the whole page and the Android shots show the full card.
- Leak scan of the report HTML (images stripped), the PDF text and `3105-server.log`: 0 emails, 0 staff/embed tokens, 0 JWTs, 0 `postgres://`, 0 `sk_`/`pit-` keys, 0 "SHA-256", 0 public customer-spec URLs.
- Port 3105 closed afterwards (`Get-NetTCPConnection -LocalPort 3105 -State Listen` empty). `GET https://hub.ccpatio.com/api/health` → `200`.

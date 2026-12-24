# PHASE 2.6 BUILDER AFTER-ACTION REPORT (AAR)

- **Branch:** `phase2/02c-staff-invites-feature-grants` (Stage 3 build + Stage 4 QC repairs, sealed in one local commit; not pushed)
- **Base commit SHA:** `6f547f4`. `phase2/0d-fedex-net-vs-crate-dims` is still `0526d93`, `phase2/01-lanes-auth-grants` is still `571676b`, `phase2/02-mobile-shell-pwa` is still `d0e7230`, and `phase2/02b-anvil-brand-ghl-offboard` is still `6f547f4`.
- **Migration(s):** `0096_staff_invites_and_feature_grants.sql` (journal idx `98`, `when: 1798210800000`, `"version": "7"`, `"breakpoints": true`) — written and journaled, **NOT applied** to live Supabase.
- **Flags and verified defaults:**
  - `HUB_FEATURE_GATE_MODE=unset` → `log` (only the exact trimmed value `"enforce"` enforces Path 1 and legacy unlinked rows; Path 2 `superadmin_invite` rows are always exact in both modes). Implemented by `featureGateMode()` in `src/server/staff/staff-access.ts:53-57`.
  - `GHL_STAFF_OFFBOARD_SYNC_MODE=unset` → `log` (unchanged from Phase 2.5).
  - `MOBILE_APP_SHELL_ENABLED=unset` → off (unchanged from Phase 2).
  - `ENABLE_STANDALONE_EMAIL_OTP=unset` → off (unchanged from Phase 1).
- **File budget:** `18` manifest product files (`13` modify, `5` new) + `2` legacy test fixes required solely by stacking migration `0096` (`tests/phase1-lanes-auth-and-grants.test.ts` and `tests/phase2-mobile-shell-pwa.test.ts`; recorded in §5 Deviations) = `20` product files total, `0` `package.json` / `package-lock.json` edits. Outside the product budget (D-12): `scripts/qa/generate-phase-qc-pdf.ts` (modify), `scripts/qa/phase-2c-qc-manifest.json` (new), and this AAR (`docs/aar/PHASE_2C_BUILDER_AAR.md`, new).
- **Brand boundary scan:** `anvil-config.ts` import graph tightened from `7` files to `6` (`src/app/(phone)/m/page.tsx` dropped its duplicate badge and import). `tests/phase2b-anvil-brand-ghl-offboard.test.ts` verified the exact 6-file allow-list and `findInternalBrandLeak()` = `0` hits across customer-facing modules and Partner-Restricted HTML.

| Path | Tag |
| :--- | :--- |
| `src/server/db/migrations/0096_staff_invites_and_feature_grants.sql` | NEW (create) |
| `src/server/db/migrations/meta/_journal.json` | EXISTING (modify — verified) |
| `src/server/db/schema.ts` | EXISTING (modify — verified) |
| `src/server/staff/staff-access.ts` | NEW (create) |
| `src/server/staff/staff-auth.ts` | EXISTING (modify — sealed at 6f547f4) |
| `src/server/staff/m-route-auth.ts` | EXISTING (modify — sealed at 6f547f4) |
| `src/server/staff/ghl-staff-sync.ts` | EXISTING (modify — sealed at 6f547f4) |
| `src/app/(phone)/m/page.tsx` | EXISTING (modify — sealed at 6f547f4) |
| `src/app/(phone)/m/products/page.tsx` | EXISTING (modify — sealed at 6f547f4) |
| `src/app/(phone)/m/apps/page.tsx` | EXISTING (modify — sealed at 6f547f4) |
| `src/app/(phone)/m/apps/team/page.tsx` | NEW (create) |
| `src/app/(phone)/m/forbidden.tsx` | NEW (create) |
| `next.config.ts` | EXISTING (modify — verified) |
| `src/lib/m/m-copy.ts` | EXISTING (modify — sealed at 6f547f4) |
| `src/app/(phone)/m/m-theme.css` | EXISTING (modify — sealed at 6f547f4) |
| `tests/phase2c-staff-invites-feature-grants.test.ts` | NEW (create) |
| `tests/phase2-m-shell-route-matrix.test.ts` | EXISTING (modify — legacy test fix) |
| `tests/phase2b-anvil-brand-ghl-offboard.test.ts` | EXISTING (modify — legacy test fix) |
| `tests/phase1-lanes-auth-and-grants.test.ts` | EXISTING (modify — legacy test fix, see §5) |
| `tests/phase2-mobile-shell-pwa.test.ts` | EXISTING (modify — legacy test fix, see §5) |
| `scripts/qa/generate-phase-qc-pdf.ts` | EXISTING (modify — QA tooling, outside product budget per D-12) |
| `scripts/qa/phase-2c-qc-manifest.json` | NEW (create — QA tooling, outside product budget per D-12) |
| `docs/aar/PHASE_2C_BUILDER_AAR.md` | NEW (create — this report, outside product budget per D-12) |

Untouched: `src/proxy.ts`, `src/lib/internal-route-guard.ts`, `src/server/staff/ghl-offboard-policy.ts`, `src/app/api/auth/staff/members/route.ts`, `src/app/api/auth/staff/sync-ghl-users/route.ts`, `src/app/(phone)/m/layout.tsx`, `src/app/(phone)/m/login/page.tsx`, `src/app/manifest.ts`, `src/app/(phone)/m/icon/[size]/route.tsx`, `src/lib/brand/anvil-config.ts`, `package.json`, `package-lock.json`, `drizzle`, `.env*`, `stash@{0}`–`stash@{2}`, `docs/plans/*`, `output/pdf/*`, `SEO/`, `scripts/audit/all-eo-forensic-audit.ts`, and all §0.4 vault paths.

## 1. Verifiable Implementation Claims

All paired tests below are in `tests/phase2c-staff-invites-feature-grants.test.ts` (36 tests after Stage 4: 30 builder + 6 `Stage 4 QC repairs (R1–R8)` at `:1202-1304`) unless noted otherwise.

| Claim ID | File:line range | Exported symbol / route | SQL bound (LIMIT / index) + 42P01/42703 fallback | Flag / auth guard | Paired test name |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `CLAIM-P2C-01` | `src/server/db/migrations/0096_staff_invites_and_feature_grants.sql:1-46`; `src/server/db/migrations/meta/_journal.json:690-696`; `src/server/db/schema.ts:2989-3048` | `hub_staff_members` (+5 columns, 4 CHECKs), `HubFeatureKey`, `HubStaffProvisionedSource`, `HubStaffDeactivatedReason` | Additive `IF NOT EXISTS` + constant default `'legacy'` (metadata-only), RLS enabled, `REVOKE` from `PUBLIC` + guarded `anon, authenticated`, 0 `GRANT`s | Journal idx `98`, `when: 1798210800000`; written, NOT applied | `migration 0096 matches §4.3 rules and journal has idx 98 / when 1798210800000` |
| `CLAIM-P2C-02` | `src/server/staff/staff-access.ts:1-270` | `HUB_FEATURE_KEYS`, `ROLE_DEFAULT_FEATURES`, `HUB_STAFF_CORE_COLUMNS`, `featureGateMode`, `isUndefinedColumnError`, `maskEmail`, `normalizeFeatureGrants`, `validateCcpatioInviteEmail`, `resolveEffectiveAccess`, `deniedMobileTabs` | Pure leaf module (imports none of `staff-auth`, `ghl-staff-sync`, `m-route-auth`); `maskEmail` uses `*` only so it never matches email-leak regexes | `HUB_FEATURE_GATE_MODE` (default `log`), `@ccpatio.com` non-partner non-reserved check | `pure helpers: flags, maskEmail, normalization, deniedMobileTabs`; `AC-2c.1: resolveEffectiveAccess matrix`; `AC-2c.2: validateCcpatioInviteEmail and zero-write refusals`; `staff-access.ts is a true leaf module` |
| `CLAIM-P2C-03` | `src/server/staff/staff-access.ts:278-350` | `staffAccessSchemaState`, `resetStaffAccessSchemaStateCacheForTests`, `insertHubStaffMember` | `LIMIT 0` probe on 5 new columns (`ready` cached process lifetime, `pending_migration` cached 60s via `WeakMap`); raw 6-column `INSERT` when `pending_migration` | Pre-`0096` `42703` fallback resolved before any `db.transaction` | `probe caches pending_migration for 60s and never leaks 0096 column names in any auth flow` |
| `CLAIM-P2C-04` | `src/server/staff/staff-access.ts:357-670` | `verifySuperAdminStaffId`, `loadStaffAccess`, `listStaffAccessRoster` | `LIMIT 1` PK reads (`verifySuperAdminStaffId`, `loadStaffAccess`), `LIMIT 501` (`OFFBOARD_ROSTER_CAP + 1`) on `listStaffAccessRoster`; core-column fallback on `pending_migration`; DB error → `{ status: "unavailable" }` | Masked emails only (`maskEmail`); `isInternalOffboardSuperAdmin` | `probe caches pending_migration for 60s and never leaks 0096 column names in any auth flow`; `:3105` `/m/apps/team` `maskedCount=30 emailLeak=0` |
| `CLAIM-P2C-05` | `src/server/staff/staff-access.ts:672-1018` | `refusedStaffTargetReason` (Stage 4 R7), `inviteCcpatioStaff`, `updateStaffFeatureGrants`, `setStaffActive` | Each runs 1 write + 1 `liz_audit_events` insert (`staff_invite`, `staff_features_update`, `staff_deactivate`, `staff_reactivate`) inside 1 `db.transaction` with a 64-hex hash `args_digest` | Checks `schema === "ready"` and DB-verified SuperAdmin before any write; refuses `[]` (`no_features`), `null` on non-GHL rows, self, protected, partner, reserved embed, non-`@ccpatio.com` (invite; and unlinked edit / re-activate targets since Stage 4) | `AC-2c.2` refusals (0 writes); `inviteCcpatioStaff inserts 1 row + 1 staff_invite audit row in 1 transaction`; `inviteCcpatioStaff converts an existing legacy unlinked row in place`; `failed audit insert rolls back inviteCcpatioStaff inside the transaction`; `updateStaffFeatureGrants refuses [] (Safeguard C)…`; `setStaffActive deactivates with superadmin_disabled…` |
| `CLAIM-P2C-06` | `src/server/staff/staff-auth.ts:20-147` | `findStaffByEmail`, `listActiveStaffMembers`, `updateStaffRole`, re-exported `isUndefinedColumnError` | Core-column projections (`HUB_STAFF_CORE_COLUMNS`) on every read and `.returning()`; pre-`0096` safe | `updateStaffRole` refuses role edits on unlinked `superadmin_invite` rows when `schema === "ready"`; `members/route.ts` untouched | `re-exports isUndefinedColumnError from staff-auth (single copy)`; `AC-2c.7` (all 5 auth flows); `AC-2c.9: desktop members route untouched & updateStaffRole refuses invited rows`; `no bare .select() or .returning() on hub_staff_members under src/server/staff/` |
| `CLAIM-P2C-07` | `src/server/staff/ghl-staff-sync.ts:274-740` | `ensureBootstrapExecAdmins`, `ensureBootstrapCatalogApprovers`, `runStaffImportLoop`, `syncGhlUsersIntoHubStaff`, `refreshTeamAccess` | Projects core columns on `pending_migration`; projects core + `deactivated_reason`, `feature_grants`, `provisioned_source` on `ready`; schema resolved before `db.transaction`; live offboard sets `deactivated_reason = 'ghl_offboarded'` + `deactivated_at` only when `ready` | Sticky `superadmin_disabled` keeps `is_active: false` while updating `ghl_user_id`/name/phone; `ghl_offboarded` re-hire and `null`-reason legacy rows re-activate | `AC-2c.8: sticky superadmin_disabled vs ghl_offboarded re-hire & offboard reasons`; `tests/phase2b-anvil-brand-ghl-offboard.test.ts` (37/37 passed) |
| `CLAIM-P2C-08` | `src/server/staff/m-route-auth.ts:1-263` | `requireMobileStaff`, `mobileAuthErrorResponse`, `toMobileStaffPrincipal`, `MobileStaffPrincipal`, `MobileAuthResult` | Delegates to `loadStaffAccess` after partner-first + roster checks | Always-on routes keep `{ ok: true }` fail-closed on `unavailable`; gated routes return `503 access_unavailable` or `403 feature_not_granted`; logs `feature-gate-would-deny` counts only | `AC-2c.5: requireMobileStaff tool gates and mobileAuthErrorResponse` |
| `CLAIM-P2C-09` | `next.config.ts:1-23`; `src/app/(phone)/m/forbidden.tsx:1-21`; `src/lib/m/m-copy.ts:83-140`; `src/app/(phone)/m/m-theme.css:64-68`, `:325-350` | `experimental.authInterrupts: true`, `MobileForbidden`, `M_COPY` Phase 2.6 keys, `[data-m-deny-tab]` CSS, `.m-check`, `.m-main` `32px` bottom padding | none (UI / config) | Plain-English jargon-free copy; `.m-tabbar` remains flex sibling (`position: static`) | `next.config.ts enables experimental.authInterrupts`; `Home drops duplicate badge and anvil-config import; tabbar is never fixed`; `findBannedUiJargon returns [] across M_COPY and JSX text of forbidden.tsx and team/page.tsx` |
| `CLAIM-P2C-10` | `src/app/(phone)/m/page.tsx:1-134`; `src/app/(phone)/m/products/page.tsx:131-170` (gate order `:138-168`); `src/app/(phone)/m/apps/page.tsx:1-270`; `src/app/(phone)/m/apps/team/page.tsx:1-417` (actor re-check `:88-112`, actions `:114-179`, page guards `:181-227`) | `MobileHomePage`, `MobileProductsPage`, `MobileAppsPage`, `MobileTeamAccessPage` (+ 3 server actions) | `/m/products` passes `{ requiredFeature: "products" }`; `/m/apps/team` re-reads DB via `verifySuperAdminStaffId`, loads `listStaffAccessRoster()` (`LIMIT 501`) | `forbidden()` outside `try/catch`; `/m/products` keeps in-page Partner-Restricted + in-page `access_unavailable` card; Home drops duplicate badge & gates `"Browse products"` on `products`; `/m/apps` shows `"People & Tools"` card only when `isSuperAdmin` | `forbidden() is never called inside a try block under src/app/(phone)/m/`; `tests/phase2-m-shell-route-matrix.test.ts`; `:3105` 16/16 views + non-SuperAdmin 403 + 15/15 partner 403 |
| `CLAIM-P2C-11` | `scripts/qa/generate-phase-qc-pdf.ts:31-56`, `:188-264`, `:398-466`, `:570-576`; `scripts/qa/phase-2c-qc-manifest.json:1-130` | `phaseNumber: "2c"`, `scrollToBottom`, `clearsTabBarPx`, `asNonSuperAdmin`, `expectTextCount`, `expectSelectorCount`, per-screen DOM email scan, `resolveStaffIdentities` | One read-only `LIMIT 50` select (core columns) picking an internal SuperAdmin and, when a screen asks, an internal non-SuperAdmin; never printed | QA tooling (outside product budget per D-12); `output/pdf/*` untouched in Stage 3 | `npx eslint scripts/qa/generate-phase-qc-pdf.ts --max-warnings=0` exit `0` |

## 2. Zero-Touch Vault Proof (must print nothing)

    git diff --stat main -- src/inngest/woo-order.ts src/app/api/webhooks/woocommerce/route.ts src/inngest/clover-sync.ts src/app/api/webhooks/clover/route.ts src/server/integrations/clover src/server/integrations/qbo src/server/ledger src/lib/qbo-queue.ts src/server/sre/saga.ts src/server/sre/saga-store.ts src/server/woocommerce/order-saga-claim.ts src/server/woocommerce/ledger-leg.ts

- **Output lines:** `0`
- **Env files unchanged (`git status --short -- .env .env.local .env.test.local` prints nothing):** `YES` (status only; never read, diffed, or printed)
- **Untouched paths (`git diff --name-only 6f547f4 -- src/proxy.ts src/lib/internal-route-guard.ts src/server/staff/ghl-offboard-policy.ts src/app/api/auth/staff/members/route.ts src/app/api/auth/staff/sync-ghl-users/route.ts "src/app/(phone)/m/layout.tsx" "src/app/(phone)/m/login/page.tsx" src/app/manifest.ts "src/app/(phone)/m/icon/[size]/route.tsx" src/lib/brand/anvil-config.ts package.json package-lock.json drizzle docs/plans output/pdf SEO scripts/audit/all-eo-forensic-audit.ts`):** `0` lines
- **`git stash list` count:** `3` (unchanged)
- **Encoding check:** `0` BOMs; all new and modified files are LF. Stage 4 (R1) normalized `next.config.ts` from CRLF (`i/crlf` at `6f547f4`) to LF, so `git diff --check` now prints nothing and no file has mixed line endings.

## 3. Build, Typecheck, Lint & Test Outputs

**Stage 4 fresh run on the final tree** (logs in `output/qa/*.log`, each ending in an `EXIT <code>` trailer):

- `npm run typecheck`: `EXIT 0` (`output/qa/typecheck.log`)
- `npm run lint`: `EXIT 0` (`output/qa/lint.log`)
- `npx eslint scripts/qa/generate-phase-qc-pdf.ts --max-warnings=0`: `EXIT 0` (`output/qa/lint-qa-script.log`)
- `npx vitest run --maxWorkers=4`: `EXIT 0`. `Test Files 333 passed (333)`, `Tests 4443 passed | 38 skipped (4481)`, duration `143.02s`. That is the builder's 4437 plus 6 new Stage 4 regression tests (`output/qa/vitest.log`).
- `npm run build` (log-mode env set in-process via `$env:` only): `EXIT 0`, `✓ authInterrupts`, routes `ƒ /m`, `ƒ /m/apps`, `ƒ /m/apps/team`, `ƒ /m/login`, `ƒ /m/products`, `● /m/icon/192`, `● /m/icon/512`, `○ /manifest.webmanifest` (`output/qa/build.log`)

Stage 3 builder run (kept for the record):

- `npm run typecheck` (`tsc --noEmit`): exit `0`
- `npm run lint` (`eslint src tests --max-warnings=0`): exit `0`
- `npx eslint scripts/qa/generate-phase-qc-pdf.ts --max-warnings=0`: exit `0`
- `npx vitest run --maxWorkers=4`: exit `0` — `Test Files 333 passed (333)`, `Tests 4437 passed | 38 skipped (4475)`, duration `144.10s` (`tests/phase2c-staff-invites-feature-grants.test.ts`: `30 passed (30)` in `125ms` after fixing 2 test-only assertions: `isActive` property name in fake `refreshTeamAccess` row and stripping `--` comments before checking `0096` for forbidden SQL keywords).
- `npm run build` (log-mode env vars injected in-process only): exit `0` — `Experiments (use with caution): ✓ authInterrupts`; route manifest lines: `ƒ /m`, `ƒ /m/apps`, `ƒ /m/apps/team`, `/m/icon/[size]` (`● /m/icon/192`, `● /m/icon/512`), `ƒ /m/login`, `ƒ /m/products`, `○ /manifest.webmanifest`.

## 4. Passive :3105 Zero-Egress Proof

**Stage 4 run, QC PDF `output/pdf/CCPATIO_PHASE_2C_QC_VISUAL_REPORT.pdf` (8 pages, 1,330,355 bytes):**

- Start command: §9.2 plus `$env:HUB_FEATURE_GATE_MODE="log"`, with stderr going to `output/qa/3105-server.log`. The preload was active (`5` occurrences of `[qa-egress] preload active block=true`). `[qa-egress] BLOCK` lines: `0`.
- Generator: `npx dotenv -e .env.local -- npx tsx scripts/qa/generate-phase-qc-pdf.ts --phase=2c --egress-log=output/qa/3105-server.log --gate-logs=output/qa`, which exited `0`. Result: `views=17; failing views=0; egress BLOCK=0; preload=true; browser non-GET external aborted=0; partner probes=15 all 403=true; gates ok=true; vault clean=true`.
  - 16 staff views (4 screens × `iPhone 390×844` / `Android 412×915` × `dark` / `daylight`), all HTTP `200` and all checks passing:
    - Home: `"Workspace: CC Patio"` appears exactly `1` time.
    - SuperAdmin Apps, scrolled to the bottom: People & Tools card shown, clears `.m-tabbar` by at least `16px`, tab bar not `fixed`.
    - Non-SuperAdmin Apps: no `"People & Tools"`.
    - People & Tools: paused banner shown, `6` invite boxes with `0` ticked, at least `1` masked email.
    - All 16 views: `0` email addresses in page source (`innerText` and `outerHTML`).
  - `partner-403`: HTTP `403`, says CC Patio only, no internal brand words.
  - Partner probes: 3 identities × `/m`, `/m/products`, `/m/apps`, `/m/apps/team`, `/api/m/products` = `15/15` HTTP `403`, no `Location` header.
- Page breaks: I checked all 8 pages in a PDF viewer. Pages 1–3 are the summary, the repairs list, safety switches and the scorecard. The partner-probe table splits across pages 4–5 with its header repeated. Pages 6–8 hold the screen grids, and no grid is cut across a page.
- Leak scan of the PDF's extracted text (Flate + ToUnicode, read-only scratch script): emails `0`, JWT-shaped tokens `0`, API keys / GHL PIT / Postgres URLs / session tokens `0`, `"SHA-256"` `0`, 64-hex digests `0`. One email-shaped hit came only from removing spaces, which joined "restricted to" and "@ccpatio.com" into one token. The generator also leak-checks the report HTML before rendering.
- Port 3105 was stopped by PID (only the process this session started). Afterwards `Get-NetTCPConnection -LocalPort 3105 -State Listen` returned nothing, with `0` connections of any state.
- Production health after QA: `GET https://hub.ccpatio.com/api/health` → HTTP `200`.

Stage 3 builder run (kept for the record):

- **Start command:** §9.2 command with `$env:HUB_FEATURE_GATE_MODE="log"` added, `QA_EGRESS_BLOCK=1`, `DISABLE_EXTERNAL_OAUTH_REFRESH=1`, `POSTGRES_POOL_MAX=2`, all `*_MODE=log`, `MOBILE_APP_SHELL_ENABLED=1`, `ENABLE_STANDALONE_EMAIL_OTP=0`, `NODE_OPTIONS=--require=./scripts/qa/qa-egress-preload.cjs`, stderr logged to `output\qa\3105-server.log`.
- **Preload active:** `YES` (`PRELOAD_ACTIVE=5` occurrences of `[qa-egress] preload active block=true` in `output\qa\3105-server.log`).
- **`[qa-egress] BLOCK` lines during traversal:** `0`.
- **Playwright verification against `http://127.0.0.1:3105` (`output/pdf/*` untouched; scratch script deleted after run):**
  - `16/16` SuperAdmin views passed across `iPhone 390×844` and `Android 412×915`, `dark` and `daylight`:
    - `/m`: HTTP `200`, `badgeCount=1` (`"Workspace: CC Patio"` appears once, in the header bar only).
    - `/m/apps` (scrolled to bottom): HTTP `200`, People & Tools card visible, `clearancePx=133` (`>= 16px`), `tabbarPos=static` (not `fixed`).
    - `/m/apps/team`: HTTP `200`, `"Database upgrade pending — saving is paused."` banner present, `maskedCount=30`, `emailLeak=0` (0 matches for `/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/` in both `innerText` and `outerHTML`).
    - `/m/products`: HTTP `200`, `overflowPx=0`, `smallInputs=0`, `smallTaps=0`, `jargon=0`.
  - Non-SuperAdmin internal staff `/m/apps/team`: HTTP `403`, `Location: none`, plain-English `"Your account doesn't have access..."` rendered.
  - Partner isolation probes (3 identities × `/m`, `/m/products`, `/m/apps`, `/m/apps/team`, `/api/m/products`): `15/15` HTTP `403`, no `Location` header.
  - Browser non-GET external requests aborted: `0`.
- **Port 3105 closed after QA (`Get-NetTCPConnection -LocalPort 3105 -ErrorAction SilentlyContinue` empty):** `YES` (`PORT_3105_CONNS=0`).
- **Production health after QA:** `GET https://hub.ccpatio.com/api/health` → HTTP `200`.

## 5. Deviations From The Plan

| Plan section | What changed | Why | Evidence (file:line) |
| :--- | :--- | :--- | :--- |
| §2c.3 product budget (18 files) | 2 additional legacy test files updated (`tests/phase1-lanes-auth-and-grants.test.ts` and `tests/phase2-mobile-shell-pwa.test.ts`) | Stacking migration `0096` breaks `journal.entries.at(-1) === 0095` and `git diff 571676b -- src/server/db`. Updated using existing repo precedents (`tests/phase0b-photo-pipeline-and-media-map.test.ts:399-405` and `tests/phase0d-fedex-net-vs-crate-dims.test.ts:374`) so both keep asserting their original phase invariants | `tests/phase1-lanes-auth-and-grants.test.ts:690-699`; `tests/phase2-mobile-shell-pwa.test.ts:356-359` |
| §2c.4 `StaffAdminResult` | Added `bad_name` and `already_invited` error statuses alongside the listed statuses | Distinguishes invalid display names (`<1` or `>80` chars) and active existing invites from inactive invites (`already_invited_inactive`) with matching `M_COPY` banners | `src/server/staff/staff-access.ts:654-671`; `src/app/(phone)/m/apps/team/page.tsx:50-72` |
| §2c.4 `maskEmail` | Masks local part with ASCII `*` (`m***@ccpatio.com`) instead of middle-dot characters | Guarantees masked addresses never false-match standard `[A-Za-z0-9._%+-]+@` leak scanners on `/m/apps/team` or in QC PDFs | `src/server/staff/staff-access.ts:100-105` |
| §2c.7 QC PDF | Left `output/pdf/*` untouched during Stage 3; ran passive `:3105` Playwright + geometry + email-leak + partner probes via a temporary script deleted right after | Respects Stage 3 guardrail leaving `output/pdf/*` untouched for Stage 4 QC PDF generation | §4 above |
| §5 budget (D-12) | `scripts/qa/generate-phase-qc-pdf.ts`, `scripts/qa/phase-2c-qc-manifest.json`, and this AAR are tracked outside the product budget | Follows D-12 and §2c.3 | file table above |
| §9.1 item 5 line endings | ~~Left `next.config.ts` in CRLF~~ **Superseded in Stage 4 (R1):** `next.config.ts` rewritten as pure LF, no BOM (`w/lf`); `git diff --check` is clean and `git diff --ignore-cr-at-eol 6f547f4 -- next.config.ts` shows only the 3 added lines | CRLF made `git diff --check` flag the 3 new lines; the repo is 1030 LF vs 16 CRLF tracked files under `src/` | `next.config.ts:1-23`; test `R1: next.config.ts is pure LF…` |
| §2c.4 target checks (Stage 4 R7) | `updateStaffFeatureGrants` / `setStaffActive` also refuse partner and reserved-embed targets, and unlinked non-`@ccpatio.com` targets when granting tools or re-activating | Same rule `/m` already uses to isolate partners (`isPartnerPrincipalForInternalRoutes`), so no internal staff member who can use `/m` is affected | `src/server/staff/staff-access.ts:672-687`, `:885-889`, `:976-980` |
| §2c.7 QC PDF screens (Stage 4 R8) | Added an `apps-non-superadmin` screen plus exact-count and selector-count checks and a per-screen page-source email scan | Requested Stage 4 coverage: non-SuperAdmin Apps hides People & Tools; one Home badge; 6 unticked invite boxes | `scripts/qa/phase-2c-qc-manifest.json`; `scripts/qa/generate-phase-qc-pdf.ts:188-264` |

## 6. Stage 4 Adversarial QC Findings & Repairs

I checked every `CLAIM-P2C-01`…`CLAIM-P2C-11` against `git diff 6f547f4` and the 5 new files. Claims 01–04, 06, 07 and 09 held as written; line ranges are refreshed above. Claims 05, 10 and 11 held, but I hardened them (R3–R8). Repairs were made in place, and each one has a regression test in `tests/phase2c-staff-invites-feature-grants.test.ts` › `Stage 4 QC repairs (R1–R8)` unless noted.

| # | Finding (evidence) | Repair | Regression test |
| :--- | :--- | :--- | :--- |
| R1 | `next.config.ts` was `i/crlf w/crlf`. `git diff --check 6f547f4` flagged `next.config.ts:7-9` as trailing whitespace (the CR). | Rewrote the file as pure LF with no BOM and identical content. `git diff --check` now prints nothing. `git diff --ignore-cr-at-eol 6f547f4 -- next.config.ts` shows only `3 insertions`. | `R1: next.config.ts is pure LF with no BOM and keeps authInterrupts` |
| R2 | The `0095` journal test in `tests/phase1-lanes-auth-and-grants.test.ts` anchored on its `0094` neighbour but never pinned `idx 97`. | Added `expect(entry.idx).toBe(97)`. It still looks the entry up by tag (`findIndex`), so later `0097`–`0100` entries never break it. The `phase2-mobile-shell-pwa` diff check is confirmed bounded to `571676b..d0e7230`. | Existing test, now stricter (`tests/phase1-lanes-auth-and-grants.test.ts:690-702`) |
| R3 | In `/m/apps/team/page.tsx`, any non-401 failure fell through to the partner block. There was no explicit `partner_isolated` branch ahead of `forbidden()`. | Branches are now explicit. 401 goes to `/m/login`. `partner_isolated` gets the "CC Patio" partner block. Any other failure (503 `access_unavailable`) gets an in-page card with no sign-in bounce. `forbidden()` runs only after these branches. | `R3/R4/R6: team page …` |
| R4 | `verifySuperAdminStaffId` and `listStaffAccessRoster` on the team page threw on a DB error, giving signed-in staff a 500 page. | Each call is wrapped in `try { … } catch { return <AccessUnavailableCard /> }`. `if (!actor) forbidden();` sits outside any `try` (`team/page.tsx:205-221`). | `R3/R4/R6: team page …`; existing `forbidden() is never called inside a try block` |
| R5 | `/m/products/page.tsx` rendered the partner block as the last fallback, after the `forbidden()` branch. | Order is now 401 → `partner_isolated` → `access_unavailable` → `forbidden()` (`products/page.tsx:138-168`). | `R5: products page checks partner_isolated before access_unavailable and forbidden()` |
| R6 | The 3 team server actions relied only on the write helpers to re-verify SuperAdmin. | Each action now re-runs `requireMobileStaff("/m/apps/team")` and then calls `actorIsVerifiedSuperAdmin()`, which does an active-row `LIMIT 1` read plus `isInternalOffboardSuperAdmin` and treats a DB error as not verified. The write helpers keep their own check. Actions never call `forbidden()`. | `R3/R4/R6: team page …` |
| R7 | `updateStaffFeatureGrants` and `setStaffActive` did not refuse partner or reserved-embed targets. | New pure helper `refusedStaffTargetReason()` (`staff-access.ts:672-687`). It refuses partners (the same `isPartnerPrincipalForInternalRoutes` rule `/m` uses) and the reserved embed identity. It also refuses unlinked non-`@ccpatio.com` targets when granting tools or switching back on. All refusals happen before any write. | `R7: updateStaffFeatureGrants refuses …`; `R7: setStaffActive refuses …` (0 writes, 0 transactions) |
| R8 | The QC manifest and generator had no non-SuperAdmin Apps view, no exact Home badge count, no invite-box count and no page-source email scan. | Generator: added `asNonSuperAdmin`, `expectTextCount`, `expectSelectorCount`, a per-screen DOM email scan, and `resolveStaffIdentities` (one read-only `LIMIT 50`). Manifest: added `apps-non-superadmin`, the Home count `1`, `6` invite boxes with `0` ticked, masked emails at least `1`, and 7 plain-English repair rows. | `R8: QC manifest covers …`; QC PDF `views=17; failing views=0` |

**Confirmed as built (no repair needed):**
- `0` bare `.select()` or `.returning()` on `hub_staff_members` under `src/server/staff/`.
- `staff-access.ts` imports none of `staff-auth`, `ghl-staff-sync` or `m-route-auth`.
- `staffAccessSchemaState` resolves before every `db.transaction`.
- `0096` is idempotent, with 4 guarded CHECKs, RLS, `REVOKE` and `0` GRANTs. The journal entry is idx `98` / `1798210800000`.
- Each write and its `liz_audit_events` row share one transaction, and a failed audit insert rolls the write back.
- Sticky `superadmin_disabled` rows stay inactive with reason and timestamp kept. `ghl_offboarded` and null-reason rows re-activate with reason and timestamp cleared. `feature_grants` and `provisioned_source` are kept.
- `updateStaffRole` refuses unlinked `superadmin_invite` rows.
- Home has `0` `ANVIL_WORKSPACE_BADGE` references and the 6-file `anvil-config` allow-list holds.
- `maskEmail` masks with `*`.
- `src/app/api/auth/staff/members/route.ts` has `0` diff lines.
- No scratch `verify-phase2c-3105.ts` exists anywhere; `output/` is gitignored.

**Literal-email review:** Phase 2.6 code, tests and the manifest contain no real staff or partner addresses. Fixtures use `example.invalid`, generic `person@…` placeholders, or addresses built at runtime from imported constants. The one source literal is the reserved system identity `RESERVED_GHL_EMBED_EMAIL` in `staff-access.ts`, which mirrors `src/lib/internal-route-guard.ts`.

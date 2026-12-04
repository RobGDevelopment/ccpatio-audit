# Storefront QA Corrective Build Plan

**Status:** READY FOR EXECUTION · Wave 0 → Wave 1 first  
**Phase IDs:** `storefront-qa-corrective-wave1` (now) · `storefront-qa-corrective-wave2` · `storefront-qa-corrective-wave3`  
**Program:** `hub-woo-buyer-options-ssot` corrective insert **before** PrimeView Phase B1  
**Workspace:** `C:\Workspace\ccpatio-audit`  
**Binding truth:** `FINAL_INTEGRATION_ROADMAP.md` (supreme) · `BUILD_PLAN.md` · `PROJECT_STATE.md` · this file  
**Audience:** A brand-new Cursor agent with **zero prior chat context**. Read this file end-to-end, then execute **Wave 0** and **Wave 1** only unless a later lock is issued.

---

## 0. Fresh-agent kickoff (paste this)

```text
Read docs/plans/STOREFRONT_QA_CORRECTIVE_BUILD.md end-to-end. Obey every ringfence. Execute Wave 0 proof gates, then implement Wave 1 (storefront-qa-corrective-wave1) only. Do not start Wave 2/3. Do not touch MTO/Clover/QBO ledger WIP. Prove with tsc + targeted vitest + npm run qa:lifecycle exit 0, then summarize with AAR Detail sections.
```

---

## 1. Executive context

### Why this plan exists

A 2026-12-04 live browser QA + repo audit of Hub production found Critical blockers that must be fixed before:

- Mia sign-off
- Staging WooCommerce `v1.7.0` Hub Pull & Sync confidence
- PrimeView Phase B1 (Elementor/theme bind of Mia’s saved layout)

**HOLD / do-not-sign-off stands** until Wave 1 exit gates pass.

### Stack & systems in scope

| Layer | Fact |
| --- | --- |
| Repo | `C:\Workspace\ccpatio-audit` |
| App | Next.js 16.3.2 App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase Postgres · Inngest · Tailwind 4 · Vercel |
| Canonical Hub | `https://hub.ccpatio.com/embed/admin/master-catalog` and `https://hub.ccpatio.com/partner/primeview-handoff` |
| Staging WooCommerce | **`https://ccpatiodev2.primeview.com` only** · plugin target `ccpatio-hub-shipping` **v1.7.0** |
| Downstream | Katana MRP (single live tenant) · GHL · QBO · Clover |
| Prior certified | A0–A6 buyer-options track CERTIFIED · A6 `storefront-experience-layout-selector` complete · next external work was B1 |

### Confirmed environment rulings (do not reopen)

1. **Canonical Hub host:** `https://hub.ccpatio.com`. Retire `hub.patioallaire.com` from operator notes/bookmarks only. **Do not** add it to `GHL_FRAME_ANCESTORS` in `src/proxy.ts`.
2. **Canonical staging Woo:** `https://ccpatiodev2.primeview.com` is the **only** connected PrimeView staging store. Do **not** chase, document, or allowlist `ccpatiodesign2.primeview.com`. Existing Clover regex `ccpatiodev\d*\.primeview\.com` already matches `ccpatiodev2`.
3. **Dekton continuity (C2 revised):** Keep canonical SKU **`DKT-EDORA`** with display name **`Entzo`**. Keep **`DKT-NILIUM`** / **`Nilium`**. Do **not** remint `DKT-ENTZO` as a new live SKU.
4. **Partner live path (C7 revised):** Fix the mounted path `/partner/primeview-handoff` → `MasterCatalogClient` / `EcommerceCertificationPortal`. Quarantine orphaned `PartnerHandoffClient.tsx` so it cannot cause false attribution.
5. **DLQ / stale Katana snapshot:** Parallel ops hygiene. **Does not block** Wave 1 merge.

---

## 2. Hard ringfence guardrails (never violate)

1. **Do not flip mutation/ledger flags.** Leave unchanged: `DOWNSTREAM_MUTATIONS`, `ORDER_PIPELINE_MODE`, `LEDGER_MODE`, `QBO_LEDGER_MODE`, `LEDGER_PIPELINE_MODE`, `WOO_LEDGER_MODE`, `CLOVER_LEDGER_MODE`, `GHL_FACTORY_ORDERS`. Never flip `log` / `false` switches to live as part of this work.
2. **`/backoffice` stays QBO read-only**, locked to `rjg.cal@gmail.com` + AAL2 TOTP MFA. Do not open `/backoffice` for storefront work.
3. **Never run `drizzle-kit push`.** Additive SQL / additive schema only. Hand-applied migrations `0076` and `0078`–`0081` stay **excluded** from `src/server/db/migrations/meta/_journal.json` (documented policy in `PROJECT_STATE.md`). Do not “fix” the journal by registering them.
4. **Do not stage, commit, modify, or touch unrelated dirty MTO/Clover/QBO ledger cutover WIP**, including (non-exhaustive): `src/server/db/schema.ts` ledger cutover fields, `0081_ledger_triage_pre_cutover.sql`, Clover/QBO ledger client paths, MTO ringfence tests already in progress on `main`. If a Wave 1 file overlaps a dirty tree, stop and ask the operator—do not fold ledger WIP into this phase.
5. **Plain-English UI only** for employee/partner surfaces. Ban visible jargon: `SSOT`, `ACF`, `JSON`, `API`, `payload`, `schema`, `GLB`, `USDZ` (and similar). Prefer “3D model”, “finish list”, “sync payload” → rewrite to shop-floor English.
6. **Katana is a single live tenant** — no sandbox assumptions; factory-facing SKU/link fixes must be precise and reversible.
7. **Paid orders are never deleted.** Ledger failures retry; do not invent rollback of paid commerce.
8. **Triad / phase.lock:** Before edits, create/update `.cursor/phase.lock` for `storefront-qa-corrective-wave1` with the `allowed_files` list in §5. Edits outside `allowed_files` are denied.

---

## 3. Audit agree / disagree summary (so the agent does not re-litigate)

### Agree — fix in Wave 1 (or Wave 2 as noted)

| ID | Finding | Corrective intent |
| --- | --- | --- |
| **C1** | Pull-feed emits `_ccpatio_storefront_layout`; plugin ZIP never persists it to WP postmeta | Persist in pull-sync + REST push; document meta key on Partner Handoff |
| **C3** | Hardcoded top-addon matrix overwrites DB; forced `isActive: true`; Hub missing Casters / Fly Table / Umbrella Holder | Seed DB; DB-first assignments; stop forced active |
| **C4** | Live `PWD-WHITE` mapped to Katana `PWD-WILD-RICE` | Relink true White powder; clean Mill SKU noise |
| **C5** | Client calls `stagingPushGuardrailMessage()` → false “non-mutating staging simulation” while live writes can be on | Server-only compute; pass props |
| **C6** | 3D viewer `physical.copy(mat)` crash on clearcoatNormalScale.x | Safe material copy + null guards + regression test |
| **C8** | SuperAdmin gmail misclassified as partner; partner cookie lateral movement; quote secret falls back to webhook secret | Exempt SuperAdmins; block partner on internal routes; enforce kill-switch; remove secret fallback |
| **M1** | Layout Preview favorites / Daybed SKU / Guided Step 3 / Fabric heading / non-upholstered sections | Wave 1-H trust fixes |
| **M3–M8, N*** | Price override, pull-feed N+1, Solana/GAAP UI, catalog titles, Katana refresh, jargon, drawer polish | Wave 2 / Wave 3 |

### Disagree / revise — do not implement the original audit prescription

| ID | Do **not** do | Do instead |
| --- | --- | --- |
| **C2** | Remint `DKT-ENTZO` as canonical SKU | Keep `DKT-EDORA`→Entzo, `DKT-NILIUM`→Nilium; repair live DB + roster-lock Hub/feed labels |
| **C7** | Assume crash lives only in orphaned `PartnerHandoffClient.tsx` | Reproduce/fix mounted `MasterCatalogClient` / portal path; quarantine orphan client |
| **C9** | Treat `hub.patioallaire.com` as Critical / add to CSP | Retire bookmark only; canonical Hub is `hub.ccpatio.com` |
| **M4 journal** | Register `0076`/`0078`–`0081` into `_journal.json` | Leave hand-apply policy alone |
| **M7 wording** | “Auto-archive Hub SKUs” | Guard `sku_mappings.is_active` deactivation when `sync_to_woo=true` (Wave 2) |
| **DLQ/Katana stale** | Block Wave 1 on clearing 11 DLQ rows | Parallel ops track |

---

## 4. Phased execution

### Wave 0 — Proof gates (before code)

Complete all three before any Wave 1 source edits:

1. **Read-only SQL snapshots** (no writes). Capture and record results in the session AAR notes:
   - `ecommerce_finish_assets` — Dekton + Powder rows (`sku`, `display_name`, active flags, Katana/mill link fields as stored).
   - `ecommerce_storefront_addons` — active rows (confirm presence/absence of Casters, Fly Table sizes, Umbrella Holder, Arms).
   - `sku_mappings` — at least `PWD-WHITE`, all `DKT-*`, `FIN-LMB-MIS-12X22` (and any `12X24` sibling).
   - Partner **Approved** count source used by live `/partner/primeview-handoff` (which query/action feeds the header).
2. **Confirm staging readiness:** target store is **`ccpatiodev2.primeview.com`**; plugin package under repair is Hub-generated **v1.7.0** ZIP. Do not retarget other hosts.
3. **Create/update `.cursor/phase.lock`** for `storefront-qa-corrective-wave1` using §5 (`mode: edit`, explicit `allowed_files`, `target_test` below). Update `BUILD_PLAN.md` / `PROJECT_STATE.md` pointers to this phase.

**Wave 0 exit:** snapshots recorded · staging host confirmed · phase.lock written · no Wave 2/3 work started.

---

### Wave 1 — `storefront-qa-corrective-wave1` (Mia / B1 blockers)

Implement **W1-A … W1-H** in one locked phase (or tightly sequenced PRs under the same lock). Prefer one coherent Wave 1 certification.

#### W1-A — Persist `_ccpatio_storefront_layout` (C1)

**Files:** `src/server/shipping/woo-shipping-plugin-zip.ts`, `src/server/woocommerce/woo-catalog-sync.ts`, Partner Handoff copy sources (`primeview-handoff-ssot.ts` / portal panel), tests.

**Required behavior:**
- During plugin pull-sync family persistence (near existing `_ccpatio_addons_json` / subheader writes ~L1820–1846), write product postmeta `_ccpatio_storefront_layout` from `$family['_ccpatio_storefront_layout']` when present.
- Also persist site option `ccpatio_storefront_layout` to the same value for theme-level binding.
- Allowed values only: `stacked` | `guided` | `showroom`.
- Mirror in surgical Woo REST push path in `woo-catalog-sync.ts` if that path can update family meta.
- Partner Handoff card must document the exact meta key and values in plain English for Yardi & John.
- Unit assertion: generated PHP source string contains `update_meta_data( '_ccpatio_storefront_layout'` (and site option write).

Pull-feed already emits the key in `src/server/ecommerce/woo-pull-feed.ts` — do not remove that.

#### W1-B — Dekton + Powder live SSOT repair (C2 revised + C4)

**Files:** finish asset loaders/actions, Hub Finishes UI (`SwatchesFinishesDrawer` / portal finishes views), pull-feed finish labeling, additive SQL repair script or server action (operator-gated), tests.

**Required behavior:**
- Keep SKU **`DKT-EDORA`** canonical; display **`Entzo`**.
- Keep SKU **`DKT-NILIUM`** display **`Nilium`** (never show as Edora).
- Repair live DB display names if snapshots show crossed/corrupt labels.
- For roster-locked finish SKUs, Hub Finishes UI + pull-feed prefer roster `displayName` from `ecommerce-32-finish-roster.ts` over corrupt DB labels (or repair-then-assert).
- Relink `PWD-WHITE` to the true White powder Katana variant; clean incorrect Sunbrella/hex Mill SKUs on powder rows.
- **Do not** remint `DKT-ENTZO` as a new canonical SKU; keep existing aliases that normalize Entzo/Edora → `DKT-EDORA`.

#### W1-C — Storefront add-on SSOT (C3)

**Files:** `src/server/ecommerce/storefront-addons.ts`, add-on seed/actions, Hub Finishes & Add-Ons views as needed, tests.

**Required behavior:**
- Seed missing top add-ons into `ecommerce_storefront_addons` if absent: **Casters**, **Fly Table** size variants, **Umbrella Holder**, **Arms**.
- Change `applyTopAddonMigrationAssignments` to **DB-first**: use static `ONLINE_PRODUCT_TOP_ADDON_ASSIGNMENTS` only when a family’s DB assignment is empty.
- Stop `mergeAddonCatalogWithTopMigration` from forcing `isActive: true` over operator deactivation.
- Reconcile pillow dimension labels vs Katana links (`FIN-LMB-MIS-12X22` / `12X24` and related square pillow size drift).
- Do **not** delete the static matrix in the same change until DB coverage equals the Online Product families that currently rely on it (empty-DB fallback required).

#### W1-D — Live-write safety banner (C5)

**Files:** server page/loader/action that feeds the portal; `EcommerceCertificationPortal.tsx`; any partner mount of the same banner; `portal-readiness.ts` stays server-callable only.

**Required behavior:**
- Compute `stagingPushGuardrailMessage()` **only on the server**.
- Pass `{ liveWrite, mode, label, catalogPushAuthorized }` (or equivalent) into client components as props / action payload.
- Client must never import/call env-dependent helpers that read `process.env.DOWNSTREAM_MUTATIONS` / `WOO_LEDGER_MODE` in the browser.
- When live writes are enabled, UI must **not** show “Verified non-mutating staging simulation…”.

#### W1-E — 360° / 3D viewer crash (C6)

**Files:** `src/components/viewer/PhotorealisticProductViewer.tsx`, regression test.

**Required behavior:**
- Replace unsafe `physical.copy(mat as THREE.MeshStandardMaterial)` (~L374–375) with `THREE.MeshStandardMaterial.prototype.copy.call(physical, mat)` (or explicit field copy) plus null-guards on clearcoat normal scale vectors.
- Eliminate `TypeError: Cannot read properties of undefined (reading 'x')` on `/viewer/3d/FIN-BRV-CLB-CHA-34X34` (and equivalent meshes).
- Add a focused regression test covering the upgrade path.

#### W1-F — Partner live path (C7 revised)

**Files:** `src/app/partner/primeview-handoff/page.tsx`, `MasterCatalogClient.tsx`, `EcommerceCertificationPortal.tsx`, partner layout handoff panel/actions, quarantine `PartnerHandoffClient.tsx`, tests.

**Required behavior:**
- Reproduce on **mounted** `/partner/primeview-handoff` (not orphan client).
- Fix React `#418` hydration: deterministic `Intl.DateTimeFormat` with `UTC` or `America/Phoenix` (no raw `.toLocaleString()` during SSR/CSR mismatch windows).
- Fix Approved count to match Hub reality (audit observed **93** Approved — verify against Wave 0 query, do not hardcode a fake number).
- Populate Quote Tester SKU dropdown for partner sessions (no empty list stuck on a single fallback).
- Hide partner-unsafe controls: **Set as storefront layout**, **Orders & Fulfillment** (and any other internal launchers visible to partners).
- Quarantine or clearly deprecate orphaned `PartnerHandoffClient.tsx` so future audits cannot mis-attribute.

#### W1-G — Auth isolation + quote secret (C8)

**Files:** `src/server/ecommerce/partner-portal-access.ts`, `src/proxy.ts`, `src/server/showroom/embed-route-auth.ts`, `src/server/ecommerce/woo-checkout-quote.ts` (and plugin ZIP secret baking path), related guards/tests.

**Required behavior:**
- Exempt allowlisted SuperAdmins (including `rjg.cal@gmail.com`) from `isPartnerSession` partner classification.
- Reject `ghl_role === "partner_ecommerce"` on `/embed/orders`, `/embed/order-desk`, `/embed/dispatch`, `/embed/factory-bom`, `/showroom/*`, `/api/ecommerce/audit-log` (and equivalent API order routes as applicable).
- Enforce `loadPartnerPortalPolicy().enabled` inside `authorizeEmbedRequest` (kill-switch must not be bypassable via signed cookie alone).
- Remove `WOOCOMMERCE_WEBHOOK_SECRET` fallback from plugin ZIP quote secret generation; require `WOO_SHIPPING_QUOTE_SECRET`.

#### W1-H — Layout Preview trust bugs (M1 subset)

**Files:** `src/server/ecommerce/storefront-layout-policy.ts`, `src/app/embed/admin/master-catalog/ecommerce/StorefrontLayoutPreview.tsx`, tests.

**Required behavior:**
- Remove hardcoded Favorite `surfaceProfile: "Frame Only"` overrides that fight catalog truth.
- Point Favorite Daybed to a real catalog `FIN-BRV-DYB-*` SKU (not unlinked `FIN-BRV-DAY-72X78`).
- Hide Fabric & Pillow sections when `surfaceProfile` is non-upholstered (`Dekton Tabletop + Frame`, `Frame Only`).
- Guided Step 3: explicit empty-state copy when Dekton / Fly Table path is inactive (no blank panel).
- Deduplicate `{upholsteryLabel} / Fabric` when label is already `Fabric`.

#### Wave 1 exit gate (mandatory)

Do **not** declare Wave 1 complete without all of:

1. `npx tsc --noEmit` — exit 0  
2. Targeted Vitest covering layout, plugin ZIP PHP assertions, auth isolation, finishes/addons, 3D viewer regression — exit 0  
3. `npm run qa:lifecycle` — exit 0  
4. Live browser re-pass on: Finishes & Add-Ons, Layout Preview, Sync safety banner, Partner Handoff, 3D viewer  
5. Compact AAR Detail (`What Changed`, `Checks & Edge Cases`, `Manual / External Follow-Ups`, `Test & Command Summary`)  
6. Proof-of-life: paste raw `qa:lifecycle` stdout with exit 0 per workspace Zero-Trust QA protocol  

**After Wave 1:** operator may install regenerated v1.7.0 ZIP on **`ccpatiodev2.primeview.com`** and run Hub Pull & Sync. Mia sign-off / B1 kickoff still wait on that operator step + Wave 1 live re-pass.

---

### Wave 2 — `storefront-qa-corrective-wave2` (do not start under Wave 1 lock)

Fresh lock required.

| ID | Work |
| --- | --- |
| **M3** | DB-wins aluminum MSRP / `storefrontAluminumOverride` propagation through pull-feed + inline MSRP saves |
| **M4** | Batch pull-feed queries; emit `katanaVariantId` on `flatSkus`; do **not** silently journal hand-applied migrations |
| **M5** | Remove contradictory Solana Beach pickup card; keep Arizona GAAP seed button only under Stack & Ledger Health |
| **M6** | Catalog title/status cleanup (Coffee Table size titles, `FIN-BRV-DYB-72X72`, `FIN-CAB-MIS-17X17`, `FAB-KIN-SIL`, Corner Chaise size dropdown, `107` vs `99`, Live/Synced vs Not linked) |
| **M7** | Move Katana webhook snapshot refresh to Inngest; guard mapping deactivation when `sync_to_woo=true`; parallel DLQ triage (ops) |
| **M8** | Full jargon scrub + expand `tests/embed-copy-guard.test.ts` to `src/app/embed/admin/master-catalog` and `src/components/shipping` |

**Note:** No `ccpatiodesign2` Clover allowlist task. Staging host is `ccpatiodev2` only.

---

### Wave 3 — `storefront-qa-corrective-wave3` (do not start under Wave 1 lock)

| ID | Work |
| --- | --- |
| **N1** | Edit Details `Cancel` + unsaved-changes prompt |
| **N2** | Add-to-cart preview toast; clear checked add-ons / dismiss reset toast on tab change; gallery thumbnails as `<button>` |
| **N3** | Layout policy atomic `.onConflictDoUpdate` + `portal_audit_log`; scrub leftover `v1.6.0` from plugin ZIP `README.txt`; `THREE.Timer` cleanup in viewer |

---

## 5. Wave 1 phase.lock template

Write `.cursor/phase.lock` approximately as:

```json
{
  "phase_id": "storefront-qa-corrective-wave1",
  "intent": "Wave 1 QA corrective: persist _ccpatio_storefront_layout; repair Dekton/Powder/add-on SSOT without DKT remint; server-prop staging banner; 3D viewer crash; live partner hydration/counts/SKU list; SuperAdmin+partner auth isolation; Layout Preview trust fixes. No ledger/MTO WIP. Staging host ccpatiodev2.primeview.com only.",
  "mode": "edit",
  "base_ref": "HEAD",
  "override_blast_cap": true,
  "expected_blast_radius": 28,
  "target_test": "npx tsc --noEmit && npx vitest run tests/storefront-experience-layout-selector.test.ts tests/mia-addons-woo-waf-and-db-stability.test.ts && npm run qa:lifecycle",
  "allowed_files": [
    ".cursor/phase.lock",
    ".cursor/aar.json",
    "BUILD_PLAN.md",
    "PROJECT_STATE.md",
    "docs/plans/STOREFRONT_QA_CORRECTIVE_BUILD.md",
    "src/server/shipping/woo-shipping-plugin-zip.ts",
    "src/server/woocommerce/woo-catalog-sync.ts",
    "src/server/ecommerce/woo-pull-feed.ts",
    "src/server/ecommerce/storefront-addons.ts",
    "src/server/ecommerce/storefront-layout-policy.ts",
    "src/server/ecommerce/portal-readiness.ts",
    "src/server/ecommerce/primeview-handoff-ssot.ts",
    "src/server/ecommerce/partner-portal-access.ts",
    "src/server/ecommerce/woo-checkout-quote.ts",
    "src/server/ecommerce/ecommerce-32-finish-roster.ts",
    "src/server/showroom/embed-route-auth.ts",
    "src/proxy.ts",
    "src/lib/internal-route-guard.ts",
    "src/lib/pim-audit.ts",
    "src/lib/launchpad-rbac.ts",
    "src/components/viewer/PhotorealisticProductViewer.tsx",
    "src/app/embed/admin/master-catalog/MasterCatalogClient.tsx",
    "src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx",
    "src/app/embed/admin/master-catalog/ecommerce/StorefrontLayoutPreview.tsx",
    "src/app/embed/admin/master-catalog/ecommerce/SwatchesFinishesDrawer.tsx",
    "src/app/embed/admin/master-catalog/ecommerce/actions.ts",
    "src/app/embed/admin/master-catalog/actions.ts",
    "src/app/partner/primeview-handoff/page.tsx",
    "src/app/partner/primeview-handoff/PartnerHandoffClient.tsx",
    "tests/storefront-experience-layout-selector.test.ts",
    "tests/mia-addons-woo-waf-and-db-stability.test.ts",
    "tests/finish-label-ssot-and-interactive-fabric-swatches.test.ts",
    "tests/embed-copy-guard.test.ts"
  ],
  "status": "active",
  "notes": "Wave 0 snapshots required before edits. Add narrowly scoped new test files to allowed_files if created (3D viewer / auth isolation). Do not touch MTO/QBO/Clover ledger dirty paths."
}
```

If a required Wave 1 file is missing from `allowed_files`, **extend the lock first**, then edit. Do not violate triad kernel.

---

## 6. Key code anchors (starting points)

| Concern | Anchor |
| --- | --- |
| Plugin meta writes (layout missing) | `src/server/shipping/woo-shipping-plugin-zip.ts` ~L1787–1846 |
| Pull-feed layout emit | `src/server/ecommerce/woo-pull-feed.ts` (`_ccpatio_storefront_layout`) |
| Dekton roster continuity | `src/server/ecommerce/ecommerce-32-finish-roster.ts` (`DKT-EDORA` → Entzo) |
| Addon overwrite matrix | `src/server/ecommerce/storefront-addons.ts` (`applyTopAddonMigrationAssignments`, `mergeAddonCatalogWithTopMigration`) |
| Staging banner helper | `src/server/ecommerce/portal-readiness.ts` (`stagingPushGuardrailMessage`) · client misuse in `EcommerceCertificationPortal.tsx` |
| 3D crash | `src/components/viewer/PhotorealisticProductViewer.tsx` ~L370–385 |
| Partner mount | `src/app/partner/primeview-handoff/page.tsx` → `MasterCatalogClient` |
| Partner session class | `src/server/ecommerce/partner-portal-access.ts` `isPartnerSession` |
| Embed auth kill-switch gap | `src/server/showroom/embed-route-auth.ts` |
| Quote secret fallback | `src/server/ecommerce/woo-checkout-quote.ts` |
| Layout favorites bugs | `src/server/ecommerce/storefront-layout-policy.ts` · `StorefrontLayoutPreview.tsx` |
| CSP (do not add patioallaire) | `src/proxy.ts` `GHL_FRAME_ANCESTORS` |

---

## 7. Explicit non-goals

- Reminting `DKT-EDORA` → `DKT-ENTZO`
- Adding `hub.patioallaire.com` to CSP or treating it as Hub entry
- Any work targeting `ccpatiodesign2.primeview.com`
- Re-journaling hand-applied migrations `0076` / `0078`–`0081`
- Touching dirty MTO / Clover / QBO ledger cutover WIP
- Flipping mutation or ledger env flags
- Blocking Wave 1 on Inngest DLQ zero or Katana snapshot freshness
- Starting Wave 2 / Wave 3 / PrimeView B1 theme work under the Wave 1 lock

---

## 8. Companion pointers

| File | Role |
| --- | --- |
| This file | **Executable source of truth** for the corrective program |
| `BUILD_PLAN.md` | Program index; forward roadmap points here before B1 |
| `PROJECT_STATE.md` | Live grounding; next lock = Wave 1; staging host = `ccpatiodev2.primeview.com` |
| `.cursor/phase.lock` | Active edit allowlist for the current wave |
| `docs/plans/PHASE_A6_STOREFRONT_LAYOUT_SELECTOR.md` | Prior CERTIFIED A6 spec (do not reopen except as dependency) |

---

## 9. Definition of done (program)

1. Wave 1 certified (tsc + vitest + `qa:lifecycle` + live re-pass).  
2. Regenerated plugin ZIP persists `_ccpatio_storefront_layout`; Partner Handoff documents the meta key.  
3. Hub Finishes, Layout Preview, and Woo pull-feed agree on Dekton Entzo/`DKT-EDORA`, Nilium, White powder link, and top add-ons without hardcoded DB stomping.  
4. Safety banner tells the truth about live writes.  
5. 3D viewer no longer crashes on Club Chair path.  
6. Partner portal shows correct Approved count + Quote SKUs, no hydration #418, no internal order/showroom lateral movement for `partner_ecommerce`.  
7. Operator installs ZIP on **`ccpatiodev2.primeview.com`** and runs Hub Pull & Sync.  
8. Only then: Mia sign-off → PrimeView B1 kickoff.  
9. Waves 2–3 follow under fresh locks.

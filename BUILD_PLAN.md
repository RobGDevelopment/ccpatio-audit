# BUILD_PLAN — `metal-white-ux-undo-log-and-restore`

**Base:** `HEAD` (dirty allowed)  
**Mode:** edit (Track 2 locked)  
**Blast cap override:** true  
**Expected blast radius:** 28 (QCA excludes `.cursor/aar.json`; `tolerance: 0`)  
**Target test:** `npx vitest run tests/metal-white-ux-undo-log-and-restore.test.ts`

## Intent

Restore the accidentally single-clicked 6th `mia_resolution_items` row, add an immutable **`portal_audit_log`** black-box with 1-click confirmed undo, enforce **Select → Confirm** (including **Keep Both Prices** that never retires sibling SKUs), restructure GHL Catalog Portal navigation so Primary Tabs + Studio Sub-Tabs sit at the **TOP** with a clean single-row Products toolbar, reskin GHL Portal + PrimeView Handoff to **Minimalist Brushed-Metal White**, and lock the three WooCommerce cutover watchouts + non-destructive 3D `.glb` preservation — all without flipping `DOWNSTREAM_MUTATIONS` or any `*_LEDGER_MODE`.

## Allowed paths (phase.lock)

`.cursor/phase.lock`, `.cursor/session-stamp.json`, `.cursor/aar.json`, `BUILD_PLAN.md`, `package.json`, `scripts/`, `src/app/`, `src/components/`, `src/lib/`, `src/server/`, `tests/`, `e2e/`

## Live production guardrails

| Guard | Rule |
|-------|------|
| Mia / PrimeView data | Never wipe `operator_locked_fields`, `finish_intake`, `ecommerce_finish_assets`, or remaining open resolutions |
| ERP / Accounting locks | Leave `DOWNSTREAM_MUTATIONS=false` and all `*_LEDGER_MODE=log` untouched |
| Schema | Additive only (`CREATE TABLE IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS`); never `drizzle-kit push`, drop, or wipe hub data |
| Env / deps | Do **not** edit `.env*`; no new npm dependencies |
| 3D assets | Never push empty Hub 3D URLs into WP meta; harvest only fills empty unlocked Hub `glb_url` |
| Non-regression | Prior auto-provision, zero-code, catalog-dims, shipping, and cutover vitests must stay green |

## Workstreams

### 1. Additive `portal_audit_log` + restore accidental 6th resolution

**Files:** `src/server/db/migrations/0065_portal_audit_log_and_resolution_undo.sql`, `src/server/db/schema.ts`, `scripts/ops/apply-portal-audit-migration.ts`, `scripts/ops/restore-accidental-mia-resolution.ts`

- Create `portal_audit_log` (UUID PK, actor fields, action/entity, summary, before/after JSONB, undoable + revert markers).
- Add `before_snapshot` JSONB to `mia_resolution_items` (resolved_choice/by/at already exist).
- Apply `0065` to live Supabase before restore/QA.
- Restore the post-`2026-11-28T14:03:00Z` resolved row to `status='open'`, reverse any `sku_aliases` / listing mutations vs `prod-snapshot-2026-11-28T14-03-03-879Z.json`, insert audit summary `"Restored accidentally clicked resolution card (<SKU> — <Title>) back to Open"`. Print restored SKU + title.

### 2. Black-box Activity Log + 1-click confirmed Undo

**Files:** `src/server/ecommerce/portal-audit-log.ts`, `src/app/api/ecommerce/audit-log/route.ts`, portal actions wrappers, `ActivityUndoDrawer.tsx`

- Record every portal write with actor (`Rob`/`Mia`/`Kian`/…), before/after snapshots.
- `undoPortalAuditEntry(auditId, actor)` restores underlying tables, marks original `reverted_at`, writes `audit_undo_executed`.
- Header **Activity Log & Undo** slide-over: filters, Before→After table, Confirm Undo dialog.

### 3. Confirmation popup + plain-English Needs Review cards

**Files:** `MiaResolutionCards.tsx`, `mia-resolution.ts`, `actions.ts`

- Option A/B/C only sets `selectedChoice` — never mutates until **Confirm & Save**.
- Option C: **Keep Both Prices (Valid Size Pricing — Dismiss Alert)** — never retires sibling size SKUs.
- Confirmation modal shows Before→After + sibling-SKU safety guarantee.
- Segmented **Open (N) | Resolved History (N)** with Re-open / Undo on resolved cards.
- Confirm dialogs for un-approve and live Woo push/provision.

### 4. Top-first streamlined navigation

**Files:** `EcommerceCertificationPortal.tsx`, `IntakeMediaStudio.tsx`

- Compact 2-row sticky header: brand + counters + Stack Health ▾ + Activity Log; primary underline tabs: Products · Finishes · Swatch & Media Studio · Needs Review · WooCommerce Sync.
- Studio sub-tabs at top of studio card; when pending crops = 0 default to Certified Swatches.
- Products: single-row `h-11` toolbar (search / category / readiness / All SKUs|Website Families / + New Product). Never inject Needs Review above Intake.

### 5. Minimalist Brushed-Metal White theme (zero feature loss)

**Files:** Portal + drawer + modals + `ShippingTaxjarConsole.tsx` + `PartnerHandoffClient.tsx`

- Canvas `#F4F6F8`, cards `#FFFFFF` / `border-slate-200`, charcoal CTAs `bg-slate-900`, semantic status dots — **zero** `bg-slate-950` dark walls / neon glow on these surfaces.
- Preserve cropper, pills, mint modal, family cards, 3-state Mia Approved, Woo sync.

### 6. Woo cutover watchouts + 3D `.glb` preservation

**Files:** `woo-store-provisioner.ts`, `woo-catalog-sync.ts`, `woo-shipping-plugin-zip.ts`, `woo-harvest-3d` (+ Tab 5 UI)

- Canonical webhook URL ignores `VERCEL_URL`/localhost; PUT-heal drift.
- Paginated `status=any` + trash FIN-* scan (never exact `?sku=FIN-`).
- Shipping method POST → PUT settings (incl. secret rotation).
- Omit empty Hub 3D meta; **Pull 3D (.glb) Links from WooCommerce** action.

### 7. Verification

1. `npx vitest run tests/metal-white-ux-undo-log-and-restore.test.ts` → PASS  
2. Non-regression: `woo-auto-provision-and-apf-guard`, `woo-zero-code-push-and-ui-sizing`, `catalog-dims-pills-and-mia-resolution`, `woo-shipping-bridge-and-taxjar`, `woo-cutover-watchouts-hardening` → PASS  
3. Playwright E2E for confirm modal, Activity Undo drawer, top tabs, metal-white theme  
4. `npm run qa:lifecycle` → `exit_code: 0`  
5. Sync `expected_blast_radius` → `emit.mjs` + `qca.mjs` → **CERTIFIED** (`audit_exit: 0`)

## Acceptance criteria

- Accidentally resolved 6th item restored to Open; SKU + title reported; audit log row present.
- Option clicks never commit without Confirm; Keep Both Prices never retires siblings; Resolved History retains cards.
- Every portal mutation writes `portal_audit_log`; Undo restores `before_state` atomically.
- Primary + Studio tabs at top; single-row Products toolbar; metal-white theme on GHL + partner portals.
- Woo watchouts + 3D omit/harvest pass; prior vitests + `qa:lifecycle` green; QCA CERTIFIED.

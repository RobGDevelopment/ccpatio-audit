# BUILD_PLAN — `contrast-media-audit-remediation`

**Base:** `HEAD` (dirty allowed)  
**Mode:** edit (Track 2 locked)  
**Blast cap override:** true  
**Expected blast radius:** 15 (QCA excludes `.cursor/aar.json`; `tolerance: 0`)  
**Target test:** `npx vitest run tests/contrast-media-audit-remediation.test.ts`

## Intent

Fix 8 post-audit defects from forensic review + live DB dry-run against Checkpoint `contrast-instant-ui-and-clean-media`: (1) invisible white-on-white popover/commit buttons, (2) fake Mia Approved pill + Model3dCell routing to Swatch Studio, (3) hidden Build Dims + broken sibling family title save, (4) false-positive inventory matches + broken family grouping, (5) dark-fabric swatch pollution misses + incomplete repair scope — without flipping `DOWNSTREAM_MUTATIONS` or any `*_LEDGER_MODE`.

## Allowed paths (phase.lock)

`.cursor/phase.lock`, `.cursor/session-stamp.json`, `.cursor/aar.json`, `BUILD_PLAN.md`, `scripts/`, `src/app/`, `src/components/`, `src/lib/`, `src/server/`, `tests/`, `e2e/`

## Live production guardrails

| Guard | Rule |
|-------|------|
| Mia / PrimeView data | Never wipe `operator_locked_fields`, `finish_intake`, or open `mia_resolution_items` |
| ERP / Accounting locks | Leave `DOWNSTREAM_MUTATIONS=false` and all `*_LEDGER_MODE=log` untouched |
| Schema | Additive only; never `drizzle-kit push`, drop, or wipe hub data |
| Env / deps | Do **not** edit `.env*` or `package.json`; no new npm dependencies |
| Swatch repair | Prefer clean raw sources; when repairing polluted pixels, crop inside glow/handle frame and cache-bust `?v=<sha8>` |
| Non-regression | Prior contrast-instant, resolve-inventory-media, swatch-pollution vitests must stay green |

## Workstreams

### 1. High-contrast Metal-White popover + commit bar + loaders

**Files:** `ExecutiveStackHealthStrip.tsx`, `PendingCommitBar.tsx`, `MasterCatalogClient.tsx`

- Convert Stack Health popover from dark translucent tokens (`bg-white/10`, `text-emerald-200`, `text-amber-100/200`, `text-slate-200`) to Metal-White contracts.
- PendingCommitBar → white bar + slate Cancel + slate-900 Commit.
- Replace `bg-[#0b0f17]` loading flashes with `bg-slate-100 text-slate-700`.

### 2. Real 3-state Mia Approved + Model3dCell → media drawer

**Files:** `EcommerceCertificationPortal.tsx`

- Track open `mia_resolution_items` SKUs; compute real `missingStorefront` + `openConflicts`.
- Single interactive Mia toggle (green/amber/slate); remove duplicate read-only pill.
- `Model3dCell` `onOpen` → `onOpenProductEdit(row, "media")`.

### 3. Always-visible Build Dims + Website Family sibling title save

**Files:** `PortalProductDrawer.tsx`, `actions.ts` (`savePortalProductDetail`)

- `showBuildDims = true` always; add Seat/Back/Arm/Table Height inputs.
- Sibling title apply via `websiteFamilyKeyFor` (not `LIKE familyKey%` SKU prefix).

### 4. Inventory media false-positive + family inheritance fixes

**Files:** `website-families.ts`, `resolve-inventory-media.ts`, `load-inventory-media-context.ts`

- `familyKeyFor` always derives clean title (ignore seeded dims in display title).
- Block legacy showroom finish SKUs + industrial primers from false matching; separate Ultraleather vs Sunbrella; exact token equality after boilerplate strip.
- Certified finish thumb/texture ranks ahead of stale catalog image; load ALL current product_assets + listing gallery/poster into family image map.

### 5. Swatch pollution detector upgrade + full repair apply

**Files:** `swatch-pollution-detect.ts`, `repair-polluted-swatch-images.ts`

- Widen inset scan; RGB chroma/max-channel ridge for dark fabrics; lower `strongDark` for dark interiors.
- Flag `synthetic_fallback` metadata; scan all finish assets + catalog FAB/PWD/DKT/STN/ULT images.
- Live: dry-run then `--apply` + inventory media backfill `--list=25`.

### 6. Verification

1. `tests/contrast-media-audit-remediation.test.ts` covers all Fix 1–5 contracts  
2. Vitest: remediation + contrast-instant + resolve-inventory-media + swatch-pollution → ALL PASS  
3. Port 3000 free → `npm run qa:lifecycle` → `exit_code: 0`  
4. Sync blast radius → `emit.mjs` + `qca.mjs` → **CERTIFIED** (`audit_exit: 0`)

## Acceptance criteria

- Zero invisible white-on-white action buttons in Stack Health / PendingCommitBar; no black GHL load flash.
- Mia Approved is a real 3-state interactive pill; `+ 3D / Media` opens Product Drawer media section.
- Build Dimensions always visible with height fields; sibling family title save uses Website Family key.
- No false matches for epoxy primers, Coast Savanna→Savanna, Wild Rice→White; Lumina matches; finish thumbs beat stale catalog images; seeded titles group under one family key.
- Dark Canvas Black amber/cyan crop rings detected; clean black + Cabana stripes pass; polluted swatches repaired with `?v=<sha8>`.
- Target vitest + `qa:lifecycle` green; QCA CERTIFIED with repair + inventory media report counts.

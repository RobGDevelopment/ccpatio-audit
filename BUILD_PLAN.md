# BUILD_PLAN — `contrast-instant-ui-and-clean-media`

**Base:** `HEAD` (dirty allowed)  
**Mode:** edit (Track 2 locked)  
**Blast cap override:** true  
**Expected blast radius:** 39 (QCA excludes `.cursor/aar.json`; `tolerance: 0`)  
**Target test:** `npx vitest run tests/contrast-instant-ui-and-clean-media.test.ts`

## Intent

Eliminate four live GHL human-eye / performance defects from the metal-white reskin: (1) unreadable low-contrast text and leftover `bg-slate-950` panels, (2) 3–7s `"Loading product..."` hang on Edit Details / Quick-Edit pills, (3) baked-in neon glow rings and crop-handle blocks on certified swatch textures, (4) missing Current Inventory images because E-Commerce ↔ showroom SKU/media bridges are incomplete — without flipping `DOWNSTREAM_MUTATIONS` or any `*_LEDGER_MODE`.

## Allowed paths (phase.lock)

`.cursor/phase.lock`, `.cursor/session-stamp.json`, `.cursor/aar.json`, `BUILD_PLAN.md`, `package.json`, `scripts/`, `src/app/`, `src/components/`, `src/lib/`, `src/server/`, `tests/`, `e2e/`

## Live production guardrails

| Guard | Rule |
|-------|------|
| Mia / PrimeView data | Never wipe `operator_locked_fields`, `finish_intake`, or open `mia_resolution_items` |
| ERP / Accounting locks | Leave `DOWNSTREAM_MUTATIONS=false` and all `*_LEDGER_MODE=log` untouched |
| Schema | Additive only; never `drizzle-kit push`, drop, or wipe hub data |
| Env / deps | Do **not** edit `.env*`; no new npm dependencies |
| Swatch repair | Prefer clean raw sources; when repairing polluted pixels, crop inside glow/handle frame and cache-bust `?v=<sha8>` |
| Non-regression | Prior metal-white, woo-*, catalog-dims, intake, showroom vitests must stay green |

## Workstreams

### 1. Strict WCAG AA high-contrast metal-white audit

**Files:** `EcommerceCertificationPortal.tsx`, `ShippingTaxjarConsole.tsx`, `IntakeMediaStudio.tsx`, `PortalProductDrawer.tsx`, `NewStorefrontProductModal.tsx`, `PartnerHandoffClient.tsx`, `FullResImageLightbox.tsx`, `MiaResolutionCards.tsx`, `ActivityUndoDrawer.tsx`

- Ban low-contrast light-on-light: `text-slate-100/200/300`, pastel `text-emerald/amber/sky-200/300` on white/tinted pills, leftover `bg-slate-950` / `#111827` panels.
- Typography: headings `text-slate-900`, body/labels `text-slate-700`, placeholders `placeholder:text-slate-400`.
- Status pills: emerald/amber/slate/rose high-contrast contracts (`*-50` bg + `*-900`/`*-950` ink + border).
- Primary CTAs → `bg-slate-900 text-white`; secondary → white + `border-slate-300`.
- Reskin ShippingTaxjarConsole black cards, PortalProductDrawer footer/sections, Lightbox chrome to metal-white.
- Needs Review: formatted SKU/MSRP/dims cards (not raw `sku=... aluminum_msrp=...` strings).
- Swatch Studio: constrain cropper + preview (`max-h-[520px]`).

### 2. `0ms` instant pill/drawer + GHL embed auth + single-SKU fast path

**Files:** `PortalProductDrawer.tsx`, `EcommerceCertificationPortal.tsx`, `MasterCatalogClient.tsx`, `portalFetch` helper, `portal-product/route.ts`, `getPortalProductDetail`, `ActivityUndoDrawer.tsx`, `IntakeMediaStudio.tsx`

- Seed drawer/modals from already-loaded row data — never block behind `"Loading product..."`.
- Shared `portalFetch` / migrate raw fetches to `embedFetch` with credentials + embed token headers.
- Keep/ensure `GET /api/ecommerce/portal-product?sku=` is indexed single-SKU `<50ms` (not full-catalog resolve); accept embed principal.
- Prefetch/pass `mia_resolution_items` in initial portal payload for `0ms` Needs Review tab.

### 3. Eliminate baked-in swatch neon glow & crop blocks

**Files:** `scripts/ops/repair-polluted-swatch-images.ts`, `swatch-pixel-qa` / CV helpers, `IntakeMediaStudio.tsx`, `IntakeCropOverlay.tsx`, finish-asset promote paths

- Audit all 32 `ecommerce_finish_assets` 2048/512 URLs; detect darkened perimeter + glow ring + corner handles.
- Priority A: clean raw staging/intake; B: inner extract + Lanczos3 upscale; C: replace synthetic Metamorphic Cloud.
- Upload repaired assets, update sha256 + `?v=<sha8>`, audit log.
- Guarantee crop promotion never persists overlay canvas; CSS overlays only; thumbnails `object-cover` full-bleed, no vignette.

### 4. Current Inventory media cascade + E-Commerce ↔ stock sync

**Files:** `src/server/showroom/stock.ts` (`overlayPimImages` → `resolveInventoryMedia`), `showroom-snapshot.ts`, `woo-harvest-3d.ts` (+ media harvest), Woo Sync UI, revalidate on certify/promote

- Multi-key matcher: canonical SKU, STN-DKT↔DKT, ULT↔FAB-UL, `sku_aliases`, vendor mill codes, normalized finish names + existing Storage URLs.
- FIN/RTL cascade: exact → website family sibling → legacy WP/Supabase URL.
- Auto-invalidate `/embed/showroom` + `/embed/factory-bom` on portal image approve/upload.
- Expand Woo harvest to pull product photos + `.glb`; button on WooCommerce Sync tab.

### 5. Verification

1. `npx vitest run tests/contrast-instant-ui-and-clean-media.test.ts` → PASS  
2. Playwright E2E: contrast WCAG AA, instant drawer `<200ms`, swatch perimeter QA, inventory cascade  
3. Non-regression prior portal/woo/showroom vitests → PASS  
4. `npm run qa:lifecycle` → `exit_code: 0`  
5. Sync `expected_blast_radius` → `emit.mjs` + `qca.mjs` → **CERTIFIED** (`audit_exit: 0`)

## Acceptance criteria

- Zero `bg-slate-950` panels in ShippingTaxjarConsole / PortalProductDrawer; zero unreadable pastel text on light cards/pills.
- Edit Details / Build Dims open populated editors in `<200ms` with zero stuck `"Loading product..."`; portal-product `<250ms` with embed auth.
- Repaired swatches are full-bleed texture with `?v=<sha8>`; no glow/crop-handle pixels at perimeter.
- Showroom links all matching certified finishes + family FIN images; new E-Commerce media resolves on Current Inventory.
- Target vitest + `qa:lifecycle` green; QCA CERTIFIED with repaired-swatch and newly-linked inventory counts.

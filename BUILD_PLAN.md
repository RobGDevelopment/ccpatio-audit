# BUILD PLAN — catalog-row-woo-diff-and-full-addon-editor

| Field | Value |
| --- | --- |
| Phase ID | `catalog-row-woo-diff-and-full-addon-editor` |
| Status | **CERTIFIED** — `qa:lifecycle` exit 0 + QCA `CERTIFIED` |
| Binding truth | `FINAL_INTEGRATION_ROADMAP.md` (overrides legacy bans); blueprint where roadmap is silent |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Current phase.lock | `catalog-row-woo-diff-and-full-addon-editor` — explicit `allowed_files` only; `base_ref: HEAD` |
| Target test | `npx vitest run tests/measurement-aware-sku-normalizer.test.ts tests/woo-inbound-portal-preservation.test.ts tests/woo-3d-asset-harvest.test.ts tests/metal-white-ux-undo-log-and-restore.test.ts tests/catalog-row-woo-diff-and-addon-editor.test.ts` |
| Expected blast radius | 19 |

---

## Intent

Give Rob, Mia, and Yardi a live-call workflow for Catalog & Swatches → Products:

1. **Per-row Hub vs Woo (`dev2`) discrepancy view** with Keep Hub / Accept Woo choices (explicit price choice so Hub SSOT prices like `FIN-BRV-ARM-SOF-72X34` never overwrite unless selected).
2. **Sync This Item** (1-by-1) — apply chosen resolutions for that SKU, then push Hub-assigned add-ons (`_ccpatio_addons_exclusive`), media/3D, and catalog fields.
3. **Full storefront add-on CRUD** with image URL + `.glb` / `.usdz` URL fields, audited via `portal_audit_log`.

---

## Data Protection Charter (mandatory)

1. **No `drizzle-kit push`**. Additive migration `0076_storefront_addon_3d_urls.sql` only.
2. **No silent flips** of `DOWNSTREAM_MUTATIONS`, `WOO_LEDGER_MODE`, `QBO_LEDGER_MODE`, `CLOVER_LEDGER_MODE`, or GHL e-com sync mode.
3. **No silent Hub SSOT overwrites** (canonical FIN-* SKUs, Katana links, pricing floors, freight, finish swatches, parent shells) unless the operator explicitly chooses Accept Woo in the UI.
4. Every discrepancy resolve, 1-by-1 sync, and add-on create/edit/assign/remove writes granular `before`/`after` to `portal_audit_log` for Activity Log & Undo.

---

## Deliverables

| Area | Files |
| --- | --- |
| Row discrepancy engine | `src/server/ecommerce/woo-row-discrepancy.ts` |
| Portal actions | `ecommerce/actions.ts` (+ `saveStorefrontAddonAction` media fields in `master-catalog/actions.ts`) |
| Products UI | `Phase1PortalViews.tsx`, `EcommerceCertificationPortal.tsx` |
| Add-on types/feed | `storefront-addons.ts`, `woo-pull-feed.ts` |
| Schema | `schema.ts` + `0076_storefront_addon_3d_urls.sql` |
| Undo | `portal-audit-log.ts` restore image/3D/`pricing_mode` |
| Tests | preservation + metal-white + new `catalog-row-woo-diff-and-addon-editor.test.ts` |

---

## Certification gate

1. Phase `target_test` exit 0  
2. `npx tsc --noEmit`  
3. `npm run lint`  
4. `npm run qa:lifecycle` exit 0  
5. `node .cursor/skills/qca/scripts/qca.mjs` → JSON `verdict: CERTIFIED` (never elevate exit 2)

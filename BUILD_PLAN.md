# BUILD PLAN — portal-ux-cleanup-na-and-build-specs

| Field | Value |
| --- | --- |
| Phase ID | `portal-ux-cleanup-na-and-build-specs` |
| Status | **CERTIFIED** — Portal IA declutter · N/A selectors · Finish vs Add-On · SH/BH Katana build specs · `qa:lifecycle` exit 0 · QCA `CERTIFIED` |
| Binding truth | `FINAL_INTEGRATION_ROADMAP.md` (overrides legacy bans); blueprint where roadmap is silent |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Current phase.lock | `portal-ux-cleanup-na-and-build-specs` — explicit `allowed_files` only; `base_ref: HEAD` |
| Target test | `npx vitest run tests/portal-ux-cleanup-na-and-build-specs.test.ts` |
| Expected blast radius | 19 |

---

## Intent

1. **Declutter Portal IA** — consolidate overlapping banners/sub-tabs/row-action clusters in `EcommerceCertificationPortal` + `Phase1PortalViews`; progressive disclosure for advanced/diagnostic controls; filter pills with live counts; zero-result chips + 1-click reset.
2. **N/A options + Finish vs Add-On** — explicit `N/A` across Pillow / Arm / SH / BH / Orientation selectors; keep Finish (FAB/PWD/DKT) workflows visually and navigationally distinct from Storefront Add-Ons in catalog editors and Filename Helper / Builder.
3. **Seat Height (SH) & Back Height (BH) build specs** — persist alongside W/D/H into product/variation editing, SKU/build metadata, and BOM/Katana recipe payloads so fabrication specs are unambiguous; every mutation writes `portal_audit_log` before/after.
4. **Certify** — Vitest + `tsc` + lint + `qa:lifecycle` + QCA `CERTIFIED`.

---

## Data Protection Charter (mandatory)

1. **No `drizzle-kit push`**. Additive SQL only (`ADD COLUMN IF NOT EXISTS` via `0079_portal_build_specs_na.sql`).
2. **No silent flips** of `DOWNSTREAM_MUTATIONS`, `WOO_LEDGER_MODE`, `QBO_LEDGER_MODE`, `CLOVER_LEDGER_MODE`, or GHL e-com sync mode.
3. **Preserve Hub SSOT** pricing floors (e.g. `FIN-BRV-ARM-SOF-72X34` at `$2,880` steel / `$3,875` aluminum).
4. Every edit or spec change records granular `before`/`after` in `portal_audit_log`.

---

## Certification gate

1. Phase `target_test` exit 0  
2. `npx tsc --noEmit`  
3. `npm run lint`  
4. `npm run qa:lifecycle` exit 0  
5. `node .cursor/skills/qca/scripts/qca.mjs` → JSON `verdict: CERTIFIED`

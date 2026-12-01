# BUILD PLAN — sketchup-filename-sku-minter-and-staged-intake

| Field | Value |
| --- | --- |
| Phase ID | `sketchup-filename-sku-minter-and-staged-intake` |
| Status | **CERTIFIED** — Filename SKU minter · SHA-256 dup guard · revision bump · staged CAD lineage · dual approval intake · `qa:lifecycle` exit 0 · QCA `CERTIFIED` |
| Binding truth | `FINAL_INTEGRATION_ROADMAP.md` (overrides legacy bans); blueprint where roadmap is silent |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Current phase.lock | `sketchup-filename-sku-minter-and-staged-intake` — explicit `allowed_files` only; `base_ref: HEAD` |
| Target test | `npx vitest run tests/sketchup-filename-sku-minter-and-staged-intake.test.ts` |
| Expected blast radius | 13 |

---

## Intent

1. **Deterministic Filename SKU Minter** — parse/validate `FIN-*` / `ADDON-*` SketchUp filenames (`.dae`/`.glb`), integrate measurement-aware + `sku_aliases` / `previous_skus`, reject malformed names with plain-English examples, block identical SHA-256 re-uploads, and auto-bump `v1`/`v2`… revisions for existing `canonical_sku`s. Cross-check bounding-box dims vs filename dims and flag mismatches for review.
2. **Additive Staged CAD Lineage** — migration `0078_cad_asset_lineage_staging.sql` creates `cad_asset_revisions` and adds `cad_asset_lineage_id` onto `ecommerce_listings` + `ecommerce_storefront_addons` (no drops, no `drizzle-kit push`).
3. **Zero-learning-curve 3D & CAD Intake** — Filename Helper/Builder + drag-drop uploader + **Staged 3D & BOM Review** dual approval (Approve Visuals vs Approve Cut List / BOM) with `portal_audit_log` before/after + GHL actor attribution. Hub SSOT pricing floors never overwritten.
4. **Certify** — Vitest + `tsc` + lint + `qa:lifecycle` + QCA `CERTIFIED`.

---

## Data Protection Charter (mandatory)

1. **No `drizzle-kit push`**. Additive SQL only (`ADD COLUMN IF NOT EXISTS` / `CREATE TABLE IF NOT EXISTS` via `0078_cad_asset_lineage_staging.sql`).
2. **No silent flips** of `DOWNSTREAM_MUTATIONS`, `WOO_LEDGER_MODE`, `QBO_LEDGER_MODE`, `CLOVER_LEDGER_MODE`, or GHL e-com sync mode.
3. **Preserve Hub SSOT** pricing floors (e.g. `FIN-BRV-ARM-SOF-72X34` at `$2,880` steel / `$3,875` aluminum) — CAD uploads and approvals never overwrite Hub prices.
4. Every upload, revision, visual approval, BOM approval, and catalog promotion writes granular `before`/`after` to `portal_audit_log` with `actor_name` / `actor_email`.

---

## Certification gate

1. Phase `target_test` exit 0  
2. `npx tsc --noEmit`  
3. `npm run lint`  
4. `npm run qa:lifecycle` exit 0  
5. `node .cursor/skills/qca/scripts/qca.mjs` → JSON `verdict: CERTIFIED`

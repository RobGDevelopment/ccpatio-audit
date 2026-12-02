# BUILD PLAN — cad-three-hash-lineage-and-stale-bom

| Field | Value |
| --- | --- |
| Phase ID | `cad-three-hash-lineage-and-stale-bom` |
| Status | **CERTIFIED** — three-hash lineage · flat `cad_bom_lines` (`0080`) · digest-bound BOM approval · stale-BOM drift protection · structured stale-BOM logging · `qa:lifecycle` exit 0 · QCA `CERTIFIED` |
| Binding truth | `docs/CAD_3D_BOM_BUILD_PLAN.md` Phase B; `FINAL_INTEGRATION_ROADMAP.md` (supreme); `docs/MDM_MASTER_BLUEPRINT.md` where the roadmap is silent |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Current phase.lock | `cad-three-hash-lineage-and-stale-bom` — explicit `allowed_files` only; `base_ref` = `HEAD` |
| Target test | `npx vitest run tests/cad-three-hash-lineage-and-stale-bom.test.ts` |
| Expected blast radius | 6 |

---

## Intent

1. **Three-hash lineage** — `source_sha256` (raw bytes / `file_sha256`), `geometry_digest` (sorted quantized 1/64 in part measurements), `bom_digest` (RFC 8785 canonical sorted `cad_bom_lines` + `extractor_version`).
2. **Flat BOM lines** — additive migration `0080` + `cad_bom_lines` child table (no nested JSONB BOM trees); per-SKU `(canonical_sku, file_sha256)` duplicate scope.
3. **Digest-bound approval & stale-BOM** — BOM approve requires matching `bom_digest`; dimension edits / SKU remints without matching CAD set `bom_stale = true` (`dimensions_changed_without_cad`); Katana push/readback digests + `portal_audit_log` before/after.
4. **Error hygiene** — replace swallowed `catch {}` around stale-BOM bookkeeping with structured `console.error` logging while keeping catalog remint/save non-blocking.
5. **Certify** — Vitest + `tsc` + `qa:schema-drift` + `qa:lifecycle` + QCA `CERTIFIED`.

---

## Allowed files

- `.cursor/phase.lock`
- `BUILD_PLAN.md`
- `PROJECT_STATE.md`
- `src/server/ecommerce/cad-stale-bom.ts`
- `src/server/ecommerce/remint-fin-sku-from-dims.ts`
- `src/app/embed/admin/master-catalog/actions.ts`

---

## Data Protection Charter (mandatory)

1. **No `drizzle-kit push`** and no destructive migrations. Migration `0080` is additive only (`ADD COLUMN IF NOT EXISTS`, `CREATE TABLE IF NOT EXISTS`).
2. **No silent flips** of `DOWNSTREAM_MUTATIONS`, `WOO_LEDGER_MODE`, `QBO_LEDGER_MODE`, `CLOVER_LEDGER_MODE`, or GHL e-com sync mode.
3. **Preserve Hub SSOT** pricing floors (e.g. `FIN-BRV-ARM-SOF-72X34` at `$2,880` steel / `$3,875` aluminum) and certified portal capabilities.
4. **CAD/3D/BOM add-on isolation** — links from core catalog / listings / add-ons to CAD lineage remain nullable; core Woo/Clover/QBO/GHL/Katana order flows stay safe when the add-on is disabled.

---

## Certification gate

1. Phase `target_test` exit 0  
2. `npx tsc --noEmit`  
3. `npm run qa:schema-drift`  
4. `npm run qa:lifecycle` exit 0  
5. `node .cursor/skills/qca/scripts/qca.mjs` → JSON `verdict: CERTIFIED`

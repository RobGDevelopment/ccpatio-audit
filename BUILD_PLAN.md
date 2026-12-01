# BUILD PLAN — cad-three-hash-lineage-and-stale-bom

| Field | Value |
| --- | --- |
| Phase ID | `cad-three-hash-lineage-and-stale-bom` |
| Status | **CERTIFIED** — migration `0080` · three-hash digests · flat `cad_bom_lines` · digest-bound approval · stale-BOM on dim remint · `qa:lifecycle` exit 0 |
| Binding truth | `docs/CAD_3D_BOM_BUILD_PLAN.md` Phase B; `FINAL_INTEGRATION_ROADMAP.md` (overrides legacy bans) |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Current phase.lock | `cad-three-hash-lineage-and-stale-bom` — explicit `allowed_files` only; `base_ref` pinned to pre-phase HEAD |
| Target test | `npx vitest run tests/cad-three-hash-lineage-and-stale-bom.test.ts` |
| Expected blast radius | 15 |

---

## Intent

1. **Additive migration `0080`** — three-hash lineage columns on `cad_asset_revisions`, flat `cad_bom_lines` child table (no nested JSONB BOM trees), per-SKU `(canonical_sku, file_sha256)` unique scope.
2. **Three-hash digests** — `source_sha256` (raw bytes / `file_sha256`), `geometry_digest` (sorted quantized 1/64 in parts), `bom_digest` (RFC 8785 canonical BOM lines + extractor version).
3. **Digest-bound approval + stale-BOM** — approve calls bind to reviewed `bom_digest`; dimension edits / SKU remints without matching CAD mark `bom_stale = true` (`dimensions_changed_without_cad`); Katana push/readback digests audited.
4. **Certify** — Vitest + `tsc` + lint + `qa:lifecycle` + QCA `CERTIFIED`.

---

## Data Protection Charter (mandatory)

1. **No `drizzle-kit push`**. Additive SQL only (`ADD COLUMN IF NOT EXISTS`, `CREATE TABLE IF NOT EXISTS`). Index rescope drops/recreates the SHA unique index without touching row data.
2. **No silent flips** of `DOWNSTREAM_MUTATIONS`, `WOO_LEDGER_MODE`, `QBO_LEDGER_MODE`, `CLOVER_LEDGER_MODE`, or GHL e-com sync mode.
3. **Preserve Hub SSOT** pricing floors (e.g. `FIN-BRV-ARM-SOF-72X34` at `$2,880` steel / `$3,875` aluminum) and certified portal capabilities.
4. **CAD/3D/BOM remains an additive module** — lineage FKs stay nullable so disabling the module leaves core catalog / Woo / Clover / QBO / GHL / Katana order flows unaffected.

---

## Certification gate

1. Phase `target_test` exit 0  
2. `npx tsc --noEmit`  
3. `npm run lint`  
4. `npm run qa:lifecycle` exit 0  
5. `node .cursor/skills/qca/scripts/qca.mjs` → JSON `verdict: CERTIFIED`

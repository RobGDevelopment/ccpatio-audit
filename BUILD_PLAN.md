# BUILD_PLAN — `ultraleather-32-and-woo-var-parity`

**Base:** `HEAD` (dirty allowed)  
**Mode:** edit (Track 2 locked)  
**Blast cap override:** true  
**Expected blast radius:** 11 (QCA excludes `.cursor/aar.json`; `tolerance: 0`)  
**Target test:** `npx vitest run tests/ultraleather-32-and-woo-var-parity.test.ts`

## Intent

Create `FAB-BLA-MOO` (Ultraleather Black Moor) in Katana to close 31/32 → **32/32** finish resolution; lock 4/4 Ultraleather uniformity across Hub DB, Katana, and Woo swatch manifests (`family` / `material_group`); and fix the 4 forensic WooCommerce Variable bugs from Strike B (parent vs first-variation `FIN-*` SKU collision, PHP global taxonomy + variation term slugs, 32-swatch live-push pagination/UI loop, and all 7 Build-Dim fields on REST push) — without flipping `DOWNSTREAM_MUTATIONS` or any `*_LEDGER_MODE`.

## Allowed paths (phase.lock)

`.cursor/phase.lock`, `.cursor/session-stamp.json`, `.cursor/aar.json`, `BUILD_PLAN.md`, `scripts/`, `src/app/`, `src/server/`, `tests/`

## Live production guardrails

| Guard | Rule |
|-------|------|
| Env / deps | Do **not** edit `.env*` or `package.json`; leave `DOWNSTREAM_MUTATIONS=false` and all `*_LEDGER_MODE=log` untouched |
| Schema | Additive only; never `drizzle-kit push`, drop, or wipe hub data |
| Downstream | Operator-authorized Katana material create via script `--confirm` only (does not flip `.env` mutation flags) |
| Scope | Strike B Variable/pull/ZIP work is on HEAD — remediate forensic SKU/slug/pagination/Build-Dim bugs only |
| Non-regression | Prior `woo-chunked-variable-sync-and-zip-v13`, `launch-p0-data-ghl-katana-remediation`, `contrast-media-audit-remediation` vitests must stay green |

## Findings in scope

| ID | Workstream |
|----|------------|
| 32/32 Ultraleather + manifest family | WS1 — `FAB-BLA-MOO` Katana create + Hub upsert + finish-assets family/material_group |
| Parent/child SKU collision | WS2.1 — `wooParentContainerSku` contract across REST, pull-feed, PHP |
| PHP taxonomy + variation slugs | WS2.2 — `wc_create_attribute` + term IDs + single taxonomy key on variations |
| Swatch push pagination | WS2.3 — cursor `% 100` + portal `while (cursor != null)` |
| Build-Dim REST parity | WS2.4 — Diameter/Radius, Back Height, Table Height on push |

## Workstreams

### 1. Create `FAB-BLA-MOO` + lock 4/4 Ultraleather uniformity

1. **`scripts/ops/ensure-ultraleather-katana-uniformity.ts`:** Idempotent (`--dry-run` default / `--confirm` live). Inspect Beacon/Snowcap/Savanna Katana conventions; refuse duplicate if `FAB-BLA-MOO` / aliases already exist; `POST /v1/materials` matching peers; upsert `sku_mappings`, `sku_aliases`, `katana_showroom_snapshot`, `portal_audit_log`.
2. **Certify 4/4:** All of `FAB-BEA-ULT`, `FAB-SNO-CAP`, `FAB-BLA-MOO`, `FAB-SAV-ULT` have non-null `katana_variant_id`, uniform `ecommerce_finish_assets` (fabric / studio_photo / photoshoot_verified / 2048+512 `?v=sha8` / 6" sample / null pattern repeats).
3. **`finish-assets.ts` `manifestEntry`:** Emit `family` + `material_group` so Woo `acf_fabric_swatches_json` distinguishes Ultraleather vs Sunbrella.

### 2. Fix 4 forensic WooCommerce Variable bugs

1. **SKU contract:** Export `wooParentContainerSku(anchor, isVariable)`; Variable parents use `${ANCHOR}-PARENT`; Simple products own the anchor SKU; thread `parentSku` on pull-feed; PHP lookup by `$parent_sku` not `$anchor`.
2. **PHP taxonomy:** Auto-create missing global attrs; term IDs on parent; variation attrs use single taxonomy key → term slug (never dual keys).
3. **Swatch push:** Paginate Woo `/products` with `cursor % 100` offset; portal loops until `cursor == null`.
4. **Build-Dims:** Read full finished_goods_catalog dim set into `listingBuildAdditionalInformation` for Diameter/Radius, Back Height, Table Height parity with pull-feed.

### 3. Verification

1. Run ensure script `--confirm` + SQL 32/32 + 4/4 Ultraleather uniformity check.
2. `tests/ultraleather-32-and-woo-var-parity.test.ts` covers manifests, SKU contract, Build-Dims, swatch pagination/UI loop, ZIP PHP.
3. Target + non-regression Vitests → ALL PASS.
4. Port 3000 free → `npm run qa:lifecycle` → `exit_code: 0`.
5. Sync blast radius → `emit.mjs` + `qca.mjs` → **CERTIFIED** (`audit_exit: 0`).

## Acceptance criteria

- Active 32-finish Katana resolution is **32 / 32** (0 unresolved); `FAB-BLA-MOO` exists with Hub mapping + aliases + showroom snapshot.
- All 4 Ultraleathers emit `family: "ultraleather"`, `material_group: "Ultraleather"`, `sample_width_in: 6`, `?v=<sha8>`.
- Variable parents never steal `variations[0].sku`; Simple products keep anchor SKU; PHP re-syncs same `-PARENT` idempotently.
- Global attributes auto-create; variation attrs use taxonomy term slugs only.
- Swatch live push covers all FIN-* / FIN-*-PARENT pages; portal iterates to completion.
- Diameter/Radius, Back Height, Table Height populate on REST push Additional Information.
- Target vitest + `qa:lifecycle` green; QCA CERTIFIED.

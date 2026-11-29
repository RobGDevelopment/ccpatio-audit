# BUILD_PLAN — `family-variants-builder-and-dekton-swatch-truth`

**Base:** `HEAD` (`c1d76e7`)  
**Mode:** edit (Track 2 locked)  
**Blast cap override:** true  
**Expected blast radius:** synced to the exact tracked dirty/new count before QCA (excludes `.cursor/aar.json`, `tolerance: 0`)  
**Target test:** `npx vitest run tests/family-variants-builder-and-dekton-swatch-truth.test.ts`

## Intent

Strike J replaces the fake blurry `DKT-LUMINA` sine-wave and the swapped Dekton slab crops with clean interior crops of the visually verified studio masters, proves 32/32 finishes pass a new high-frequency anti-synthetic detector, separates **Size** (physical footprint) from **Configuration** (orientation / height tier / risers / arms) on `Website Families`, hydrates the Katana / Build Dims / Crate Dims / Media columns, merges stranded `[Fin-…]` siblings, and gives Mia a 1-click **+ Add Size / Config** builder on every family card.

## Step-0 visual inspection findings (all 6 raw `Dekton/` frames opened full-size)

| Raw master | Frame | What it visibly is | True stone |
|---|---|---|---|
| `PV204977.JPG` | 8640×5760 | industrial grey cement, fine dark speckle | `DKT-STRATO` |
| `PV204981.JPG` | 8640×5760 | white Calacatta/Carrara marble, bold grey veins | `DKT-AURA` |
| `PV204994.JPG` | 8640×5760 | weathered grey-taupe wood-inspired linear surface | `DKT-ALDEM` |
| `PV205002.JPG` | 8640×5760 | smooth warm taupe / light-brown minimalist stone | `DKT-LUMINA` |
| `PV205008.JPG` | 8640×5760 | white/ivory with warm golden-brown mottled veining | `DKT-EDORA` (Entzo) |
| `PV104825 copy.jpg` | 5760×8640 portrait | pale silver-cream textured stone | `DKT-NILIUM` |

No Cosentino labels are visible in any frame (only a yellow tape measure + studio table), so identity is by visual match to the Cosentino stone descriptions. Live state was **worse than reported**:

- `ecommerce_finish_assets` Dekton URLs were scrambled across storage folders (e.g. `DKT-ALDEM` → `finishes/DKT-STRATO/…`), and `finish_intake` had Entzo/Nilium bound to the wrong raw files (`PV104825 copy` ↔ `PV205008`).
- `DKT-LUMINA` served the noise-free dark diagonal wave (`sha db7cb…`).
- **No studio master exists** for the 4 Ultraleathers or `PWD-FANUC-GRAY`; they are procedural stripe/vignette/radial-gradient placeholders (`FAB-SNO-CAP` even carries a baked white frame). `PWD-OIL-RUB-BRONZE` had been cropped from the black `PV205107` frame although `PV205104` is the real bronze chip.

## Allowed paths (phase.lock)

`.cursor/phase.lock`, `.cursor/session-stamp.json`, `.cursor/aar.json`, `BUILD_PLAN.md`, `scripts/`, `src/app/`, `src/components/`, `src/lib/`, `src/server/`, `tests/`

## Live production guardrails

| Guard | Rule |
|-------|------|
| Env / deps | Do **not** edit `.env*` or `package.json`; leave `DOWNSTREAM_MUTATIONS=false` and all `*_LEDGER_MODE=log` untouched |
| SQL | Zero `DROP` / `TRUNCATE` SQL |
| DB scripts | Always `await closeDb()` + `process.exit(…)` |
| BOM-free JSON | `.cursor/phase.lock` + `.cursor/session-stamp.json` written via Node `fs.writeFileSync(..., "utf8")` |
| Temp previews | Resized DSLR previews / contact sheets live only in the conversation scratch dir (outside the repo) |

## Workstreams

1. **WS1 — Dekton swatch truth (P0 media)**
   - `scripts/ops/lib/dekton-master-map.ts`: visually verified raw-master → stone map + slab-interior crops (shared by script + tests).
   - `scripts/ops/lib/swatch-sharpness-detect.ts`: Laplacian noise-floor (p10/p50), 24×24 low-frequency structure, dominant-wave (Fourier) and anisotropy metrics → `detectSyntheticWaveOrGradient`. Calibrated on the live 32: flags exactly the 6 synthetic assets (Lumina wave, Gray gradient, Snowcap frame, 3 stripe overlays) with 0 false positives on the 26 real photos.
   - `scripts/ops/remediate-dekton-swatches-and-family-grouping.ts` (`--dry-run` / `--apply`): audits 32/32 with `detectPollutedSwatchFrame` + `detectSwatchEdgeBorderOrSliver` + sharpness; crops 2048 (q92, Lanczos3) + 512 (q90) from the verified masters; uploads `finishes/<SKU>/{texture-2048,swatch-512}.jpg` (`upsert`, `cacheControl: "31536000"`); updates `ecommerce_finish_assets` (+ `STN-DKT-*` aliases) **and** `finish_intake` (`canonical_sku`, `proposed_sku`, `display_name`, crop box, `?v=<sha8>` URLs, sha256); one `portal_audit_log` row; post-verifies 32/32 HTTP 200.
   - Master-less flagged placeholders (4 Ultraleather + `PWD-FANUC-GRAY`) become a clean flat roster-hex swatch labelled `synthetic_fallback` / `placeholder_lowres` (the UI already shows "Synthetic Reference") — never a wave/stripe/vignette/frame — until a real photoshoot lands.
2. **WS2 — Website Families Size vs Configuration (P1)**
   - `src/server/ecommerce/website-families.ts`: SIZE = footprint only (`W" × D"`, `72"`, `48" Round`); CONFIGURATION = facing / height tier / risers / arms (extracted from the raw title *before* dimension parsing so `W/4" RISERS` is not a `4"` size); never copies size into configuration; `axisMode` = `simple | size_only | config_only | two_axis | none`; hydrated `katanaMatchedSku/Name`, true `buildDimsLabel`, crate dims from `catalog_ship_profiles`; `[FIN-…]` stripped case-insensitively from keys/titles (`stripFinBrackets`); `title-clean.ts` strips brackets before parsing.
   - `WebsiteFamilyCards.tsx`: 1-SKU → static spec pill; size-only → `SIZE` only; config-only → `CONFIGURATION` only; 2-axis → both; child table column `SIZE / CONFIG`, hydrated Katana/Build/Crate/Media, clickable row + `Edit`.
   - `actions.ts` (`EcommerceListing` + `toListing`) + `EcommerceCertificationPortal.tsx`: pass `shipLength/Width/Height/WeightLb`, Katana, overall dims, `diameterIn` into the cards.
3. **WS3 — `+ Add Size / Config` builder (P1)**
   - `family-variant-builder-pure.ts` (client-safe): stem derivation, deterministic `FIN-*` SKU(s) (`standard | ls | rs | ls_rs_pair | counter | bar`), collision guard, row payloads that inherit `collection_label`, clean family name, `marketing_description`, archetype, `surface_profile`, 3D material slots and `assigned_addons`; crate dims/weight via `deriveFreightFromBuildDims`.
   - `family-variant-builder.ts` + `addFamilyVariantSkusAction` (`actions.ts`): transactional `sku_mappings` / `finished_goods_catalog` / `catalog_ship_profiles` / `logistics_profiles` (Katana-bound single SKUs only) / `ecommerce_listings` upsert, undoable `portal_audit_log` entry (`product_family_variants_added`) + undo handler in `portal-audit-log.ts`.
   - `AddFamilyVariantModal.tsx` + `Add Size / Config` button beside `Sync Family to WooCommerce`.
4. **WS4 — Banner polish**: blue filter guidance only on `tab === "products"` with plain-English `Filtered to products needing photos or dimensions.`; one yellow Aluminum-Only policy line on `Finishes (32)`.
5. **WS5 — Verification**: `tests/family-variants-builder-and-dekton-swatch-truth.test.ts` (43 tests incl. real-master crop checks on the DSLR workstation), live `--apply` proof, prior Strike E–I suites, `tsc --noEmit`, `lint`, `qa:phase1-build`, BOM-free `phase.lock` / `session-stamp.json`, `emit.mjs` + `qca.mjs` → `CERTIFIED`.

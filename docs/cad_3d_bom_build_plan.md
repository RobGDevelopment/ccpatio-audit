# CC Patio — 3D Optimization, SketchUp Intake & Deterministic Cut-List / BOM Build Plan

**Target Repository:** `C:\Workspace\ccpatio-audit`  
**Live Portal & Storefront:** `https://hub.ccpatio.com` / `ccpatiodev2.primeview.com`  
**Stack:** Next.js App Router, TypeScript, Drizzle ORM, Supabase Postgres, Vercel, Inngest/QStash, Blender 5.1 (`bpy`), React Three Fiber / Three.js, Katana MRP, QuickBooks Online (QBO), Clover POS, GoHighLevel (GHL).

---

## 1. Non-Negotiable Data Protection & System Invariants

Every phase and pull request in `C:\Workspace\ccpatio-audit` must uphold these rules without exception:

1. **No `drizzle-kit push` & No Destructive Migrations:** All schema changes must be additive SQL migrations (`CREATE TABLE IF NOT EXISTS`, `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`) applied cleanly to Postgres and reflected in `src/server/db/schema.ts`.
2. **No Silent Env/Mode Flips:** Never silently flip `DOWNSTREAM_MUTATIONS`, `WOO_LEDGER_MODE`, `QBO_LEDGER_MODE`, `CLOVER_LEDGER_MODE`, or GHL e-commerce sync modes.
3. **Preserve Hub SSOT Pricing & Core Catalog State:** Hub SSOT pricing floors (such as `FIN-BRV-ARM-SOF-72X34` at `$2,880` steel / `$3,875` aluminum), `mia_approved` flags, and existing certified portal behaviors (`Phase 1` filter/toggle, Hub vs. Woo pop-out diff modal, SKU remint + aliases, `N/A` selectors, `SH`/`BH` build specs, Alejandra & Paula operator allowlist, and `portal_audit_log` undo) must remain intact.
4. **Row-Major COLLADA (`.dae`) Matrix Math:** COLLADA `<matrix>` elements are row-major `4x4` transforms with translation at indices `3`, `7`, and `11` (`tx = m[3]`, `ty = m[7]`, `tz = m[11]`). Never read translation from `m[12..14]`.
5. **Blender 5.x Ingests `.glb` (Not `.dae`):** Blender 5.0 removed COLLADA import/export. Blender 5.1 workers must ingest `.glb` (with `--python-exit-code 1`) and fork separate outputs from one uncompressed master GLB rather than compressing once and feeding compressed assets into USDZ or Scene Viewer.
6. **Three-Hash Lineage & Digest-Bound Approvals:** Track `source_sha256` (raw bytes), `geometry_digest` (quantized per-part measurements in `1/64 in`), and `bom_digest` (canonical sorted BOM lines via RFC 8785). Approvals must bind to a specific `bom_digest` and never silently mutate an already-approved revision.
7. **Stale BOM on Dimension-Only Re-Mint & Open MO Awareness:** If a dimension edit re-mints a SKU or alters build dimensions without new CAD, mark any prior approved BOM as `stale` until re-verified. When promoting a new BOM recipe, surface open Katana manufacturing orders (MOs) for operator review since Katana snapshots recipe lines at MO creation.
8. **Flat Child Table for BOM Lines & Mutable SKU Labels:** Store extracted BOM cut/material lines in a normalized child table rather than nested JSONB trees, and join cross-system records on stable internal IDs so SKU re-mints do not break QBO history or orphan Katana variants.

---

## 2. Phased Execution Roadmap

### Phase A — `cad-dae-matrix-and-cutlist-accuracy` (Immediate Priority)
- **Fix COLLADA Matrix & Node Graph (`src/lib/sketchup-cutlist/parse-dae-weldment.ts`):**
  - Fix row-major matrix multiplication (`m[3]`, `m[7]`, `m[11]`), compose full ancestor chains in `float64`, and traverse both nested `<node>` hierarchies and `<library_nodes>` / `<instance_node>` references.
  - Honor `<unit meter="..."/>` and `<up_axis>`, detect mirrored transforms (`det(3x3) < 0` → flip winding + set `mirrored: true`), and detect non-uniform scale (`max/min` singular value spread `> 0.1%` → set `non_uniform_scale: true`).
- **Area-Weighted Face-Normal Cut Measurement & Stock Snapping:**
  - Replace local AABB and `roundHalf` (which turned `0.75"` into `1.0"` and `0.125"` into `0"`) with area-weighted face-normal eigendecomposition (`Σ area · n · nᵀ`) to extract member axis, cross-section axes (`u`, `v`), `long_point`, `short_point`, and end miter angles on rotated/angled rails (e.g., 45° miters).
  - Snap cross-sections to `STOCKED_SECTIONS` within `±1/32 in` (preserving `0.75"` and `0.125"` stock such as `RT1.5x0.75-16` and `FB0.125x1.5`) and record explicit match/mismatch flags.
- **Ordered Classification & Review Routing (Zero Silent Drops / Zero False Positives):**
  - Classify each part through an ordered cascade with explicit reason codes: `manifest_tag` → `material_match` → `plate` (two near-zero eigenvalues, thickness `~0.3–1.25 in`, capturing umbrella hole diameter if present) → `stick` (one near-zero eigenvalue, section `<= 4.5 in`, `length / section >= 4`) → `hardware` (`max_dim < 3 in`) → `organic_cushion` (`volume / obb_volume < 0.9` + high face count) → `unknown_review`.
  - Stop emitting `96x28x30` waterfall shells or plates as `exact_cad` cut lines; route unknowns to review rather than dropping silently.
  - Tag measurement provenance accurately (`exact_cad` only when geometrically measured without fallback/distortion flags; otherwise `inferred` or `needs_review`).
- **Gate `extractCadDimensions` (`src/app/admin/master-catalog/actions.ts`):**
  - Prevent unverified, mirrored, non-uniform-scaled, or dimension-mismatched (`> ±0.5 in` vs. filename tokens, reporting W/D swaps separately) CAD parses from silently overwriting `finished_goods_catalog.length/depth/height`.
- **Verification:**
  - Vitest fixtures covering: (1) translated instances (two legs 70" apart → 70" span, not 2"), (2) 45° angled/mitered member with long/short point, (3) `0.75"` and `0.125"` stocked section snapping, (4) waterfall shell classified as `plate` rather than a cut stick, and (5) gated `extractCadDimensions` writes.

---

### Phase B — `cad-three-hash-lineage-and-stale-bom` (Additive Migration `0080`)
- **Schema (`0080_cad_three_hash_lineage_and_bom_lines.sql` + `src/server/db/schema.ts`):**
  - Add `geometry_digest`, `bom_digest`, `extractor_version`, `stock_table_version`, `approved_bom_digest`, `katana_pushed_digest`, `katana_readback_digest`, `bom_stale` (`boolean`, default `false`), and `supersedes_revision_id` to `cad_asset_revisions`.
  - Add normalized child table `cad_bom_lines` (`id`, `revision_id`, `canonical_sku`, `line_order`, `part_class`, `stock_code`, `material_name`, `quantity`, `unit`, `long_point_in`, `short_point_in`, `miter_deg_a`, `miter_deg_b`, `miter_face`, `handedness`, `flags_json`, `line_digest`).
  - Scope duplicate raw-file checks per `(canonical_sku, source_sha256)` rather than a global unique index so shared geometry across SKUs is allowed while identical re-uploads on the same SKU are flagged/deduped cleanly.
- **Lineage & Stale-BOM Lifecycle Rules:**
  - Compute `geometry_digest` from sorted, quantized (`1/64 in`) part measurements so camera-only SketchUp re-exports (`skp_camera_Last_Saved_SketchUp_View`) do not create spurious no-op revisions.
  - Require `bom_digest` in BOM approval requests and reject if the underlying revision/digest changed since review.
  - Mark existing BOMs `bom_stale = true` whenever a dimension-driven SKU re-mint or dimension change occurs without a matching CAD revision.
  - Surface open Katana MOs when promoting a new BOM recipe and record `before`/`after` entries in `portal_audit_log`.

---

### Phase C — `sketchup-rbz-exporter-and-manifest-crosscheck`
- **SketchUp Extension (`CCPatio Hub Export`, `.rbz`):**
  - Single-file loader + namespaced `CCPatio::HubExport` module with one menu command (`Export to CC Patio Hub`) and a `UI::HtmlDialog` pre-export checklist with "Select Offending Part" actions.
  - Pre-export checks: model units/ground alignment (`min Z == 0` within `0.01 in`), no loose root faces, manifold solid checks (`e.manifold?`), non-empty part/component names, and explicit `ccpatio` role/tag/material capture.
  - Exports `{sku}.dae` (`triangulated_faces: true`, `doublesided_faces: false`, `preserve_instancing: true`, `texture_maps: true`), `{sku}.glb` (SketchUp 2024+), and `{sku}.manifest.json` (including `sku`, `su_version`, `bounds_in`, `parts` with `persistent_id`, ancestor `path`, `matrix`, `mirrored`, `volume_in3`, `tag`, `material`, and `role`).
- **Server-Side Manifest Cross-Check:**
  - Re-derive geometry measurements on the server from the mesh and compare against `{sku}.manifest.json`; route discrepancies to the review queue with explicit diff reasons.

---

### Phase D — `blender5-glb-meshopt-usdz-worker`
- **Headless Blender 5.1 Worker (Outside Vercel Request Timeout):**
  - Invoke `blender --background --factory-startup --python-exit-code 1 --python render.py -- input.glb out_dir/`.
  - Bake world transforms in float64, flip normals when `det(matrix_world) < 0`, ground model so `min_z == 0`, bind `MAT_FRAME` / `MAT_CUSHION` / `MAT_TOP` from the Hub finish library (dielectric powder coat `metallic = 0`, `roughness = 0.35–0.6`; Sunbrella weave & sheen; box-projected Dekton UVs), and render deterministic Cycles PNGs with a transparent shadow-catcher plane.
  - Export uncompressed `master.glb` and `model.usdz` (`UsdPreviewSurface`, validated with `UsdUtils.ComplianceChecker(arkit=True)`).
- **Three-Way Asset Fork (`gltf-transform` / `gltfpack`):**
  - **Web GLB:** `EXT_meshopt_compression` (`-cc` / `--compress meshopt`, **not** `KHR_meshopt_compression` until `three-stdlib` / `useGLTF` supports it), 12-bit normals, cushion-only simplification (`simplify-lock-border: true`), and `palette: false` so named material slots survive.
  - **Android AR GLB:** Uncompressed (`--compress false --texture-compress false`) for Scene Viewer compatibility.
  - **iOS USDZ:** Generated from the uncompressed master GLB rather than a compressed web GLB.

---

### Phase E — `adaptive-studio-redesign-and-build-plan`
- **Step 1 Upload-Type Selector:** Unmistakable first choice — Swatch · New Product · New Add-On · 3D Model. Photos/Media folds into Swatch + New Product (no fifth card).
- **Conditional Panels:** `StudioUploadShell` mounts only the matching studio (`IntakeMediaStudio` or `CadIntakeStudio` with locked kind / dropzone-first layout).
- **Contextual Guide Modal:** Remove inline 3-card How-to-Add banner; `StudioGuideModal` presents short visual steps on demand.
- **Hierarchy preserved:** Top workspace bar unchanged; studio3d sub-tabs labeled Upload Studio / Swatch Queue.
- **Verification:** Vitest + Playwright for selector, conditional visibility, guide modal, no inline howto cards; `tsc`, `qa:schema-drift`, `qa:lifecycle`, QCA `CERTIFIED`.

### Phase F — `launch-test-readiness-and-test-order-guardrails` (pre-launch smoke)
- **Test-order marker recognition:** Detect `TEST-SMOKE-…`, `TEST ORDER - DO NOT BUILD`, and `DO NOT BUILD` in Woo order/customer/note/meta fields during webhook intake without skipping HMAC or SKU/floor resolution.
- **Audit + badge:** Idempotent `portal_audit_log` (`woo_test_order_detected`, one row per Woo order id) plus Live Orders / ledger-strip **TEST ORDER — DO NOT BUILD** badge so operators can void/refund across Woo · Katana · QBO.
- **Pre-flight readiness:** Sync & Health Connection card shows store URL, webhook config, QBO/Katana sync, and ledger/mutation mode badges without mutating any flags.
- **Guardrails preserved:** No `drizzle-kit push`, no silent `DOWNSTREAM_MUTATIONS` / `*_LEDGER_MODE` flips, Hub SSOT floors intact, CAD/3D/BOM remains a toggleable add-on.
- **Verification:** Vitest + Playwright + `tsc` + `qa:schema-drift` + `qa:lifecycle` + QCA `CERTIFIED`.

### Phase G — `swatch-and-image-replace-with-cancel-and-error-clarity` (CERTIFIED)
- **Staged Current vs New replace:** `StagedMediaReplacePanel` replaces fire-and-forget swatch/image uploads — Current | New preview, 1:1 crop for finish slots (`IntakeCropOverlay` + `intake-crop-math`), fit preview for product `poster`, Confirm disabled while in-flight.
- **Cancel / Discard / Retry:** Abort active upload (`AbortSignal` on `putWithProgress` / `uploadEmbedAsset`), revoke object URLs, clear crop/file/error; on failure show plain-language banner with **Retry** (reuse staged file/crop) and **Cancel / Keep Current** — live assets untouched until Confirm succeeds.
- **Wire surfaces:** ECC finish lightbox + `DarkFinishRow` DropButtons, Swatches drawer `FinishRow`, product lightbox `onReplace` (`kind: product_3d`, `slot: poster`) — all open staged panel (no immediate upload).
- **Undoable audit:** `/api/assets/commit-upload` writes `portal_audit_log` (`media_uploaded`, undoable) for finish swatches + product poster; `restoreFinishAssets` restores `swatch_thumb_url`; listing restore includes `model_3d_poster_url`.
- **Certified re-crop:** IntakeMediaStudio shows crop overlay again when certified and `rawUrl` exists (**Re-Crop & Update Certified Swatch** via existing audited server path).
- **Out of scope:** multi-slot gallery array editor, showroom `ImageUploadModal`, `.glb`/`.usdz` replace rewrite.
- **Guardrails preserved:** No schema changes / `drizzle-kit push`, no silent ledger/mode flips, Hub SSOT floors intact, CAD/3D/BOM remains a toggleable add-on.
- **Verification:** Vitest + Playwright + `tsc` + `qa:schema-drift` + `qa:lifecycle` + QCA `CERTIFIED`.

### Phase H — `h1-h10-ux-and-intake-hardening` (CERTIFIED)
- **H1:** PortalProductDrawer photo opens `StagedMediaReplacePanel`; mesh uploads honor `AbortSignal` + Cancel Upload.
- **H2:** `.dae` uploads real bytes to `cad-models` (`slot: dae`); never fake 100% progress for SHA-only deferred URIs.
- **H3:** CadIntake AbortController — Change type / unmount / Cancel aborts and must not call `stageCadAssetRevisionAction`.
- **H4:** ECC product poster Confirm patches listing `imageUrl` / `model3dPosterUrl` (+ `onRetryListings`), not only `loadAssets()`.
- **H5:** Mesh `glb`/`usdz` commits write undoable `media_uploaded` audits restored via `restoreListings`.
- **H6/H7:** First-upload finish before-state encodes empty URLs; `quality_status` snapshotted and restored on undo.
- **H8:** TEST ORDER Path B Katana SO/MO manufacturing hard-gated in `woo-order` (HMAC/SKU/floors still run); operator copy unambiguous.
- **H9:** CadIntake helper defaults empty — suggested filename ≠ `FIN-BRV-ARM-SOF-72X34` until operator chooses values.
- **H10:** Optional Specs (SH/BH/pillow/orientation) persist in staged `extractedBomJson.build_specs`; LS/RS remains filename stem.
- **Mediums:** lightbox clear on workspace change · review queue kind filter · Approve Visuals requires `glbUrl` · remove dead `phase2` · `PRODUCT_WORKFLOW_LABEL` · MSRP canary floors · dead Save replaced · preflight “Not checked yet” · delete `MediaUploadZone`.
- **Guardrails preserved:** No schema / `drizzle-kit push`, no silent ledger/mode flips, Hub SSOT floors intact, CAD/3D/BOM remains a toggleable add-on.
- **Verification:** Vitest + Playwright + `tsc` + `qa:schema-drift` + `qa:lifecycle` + QCA `CERTIFIED`.

### Phase I — `swatch-update-tuning-and-failsafe-replace` (CERTIFIED)
- **Right-panel Update Swatch Image:** `SwatchesFinishesDrawer` FinishRow, ECC `DarkFinishRow`, and finish lightbox expose a direct **Update Swatch Image** action beside SKU / finish / thumb+2K status — choose a disk file **or** Load existing raw/source for re-crop without re-upload.
- **Visual fine-tuning:** `StagedMediaReplacePanel` Current Live vs New Tuned Preview + tile/repeat inspect; zoom/pan/1:1 crop (`IntakeCropOverlay` + `intake-crop-math`); 90° + fine leveling; brightness/contrast/saturation/warmth/clarity sliders baked via `<canvas>` (`swatch-visual-tune`); Reset Adjustments + Cancel / Discard (AbortSignal, revoke object URLs).
- **Fail-safe confirmation:** Explicit **Are you sure?** step with Current vs Final Tuned, SKU/finish, and stack-wide Hub SSOT / 3D-studio / Woo cache-bust summary; **Yes, Replace Everywhere** or **Go Back / Cancel**. Error banner with Retry + Cancel / Keep Current. Double-submit lock via `confirmLockRef`.
- **Audit / undo:** `commit-upload` `media_uploaded` undoable with `swatch_url` + `swatch_thumb_url` (+ `texture_2k_url`) before/after; `restoreFinishAssets` maps `swatch_url` → `texture_2k_url` (not a DB column). No ledger/mode flips.
- **Guardrails preserved:** No schema / `drizzle-kit push`, no silent ledger/mode flips, Hub SSOT floors intact (`FIN-BRV-ARM-SOF-72X34` @ `$2,880` / `$3,875`), CAD/3D/BOM remains a toggleable add-on.
- **Verification:** Vitest + Playwright + `tsc` + `qa:schema-drift` + `qa:lifecycle` + QCA `CERTIFIED`.

### Phase J — `hub-ux-discoverability-promote-primary-ctas` (CERTIFIED)
- **P0-1 Studio Update Swatch Image:** Replace tip-only `intake-update-swatch-hint` in `IntakeMediaStudio` with a primary **Update Swatch Image** button that opens `StagedMediaReplacePanel` via `StudioUploadShell` → portal `setStagedReplace` (same fail-safe tune/compare/confirm path as Catalog Finishes).
- **P0-2 Hub vs Woo promote:** Move `HubWooRowSyncControls` out of product-row Advanced/diagnostics into the action cluster beside Edit Details / Archive.
- **P0-3 Finish hierarchy:** DarkFinishRow + FinishRow keep **Update Swatch Image** as amber primary; demote ↑ Swatch / ↑ 2048 DropButtons under a secondary “Quick pick file” row (still staged, never fire-and-forget).
- **Out of scope (later):** SEO/slug drawer (P1-1), WP Pull & Sync button (P1-2), operator-capabilities UI (P1-3), Stack Health consolidate (P1-4), dead-import cleanup (P2).
- **Guardrails preserved:** No schema / `drizzle-kit push`, no silent ledger/mode flips, Hub SSOT floors intact (`FIN-BRV-ARM-SOF-72X34` @ `$2,880` / `$3,875`), CAD/3D/BOM remains a toggleable add-on.
- **Verification:** Vitest + Playwright + `tsc` + `qa:schema-drift` + `qa:lifecycle` + QCA `CERTIFIED`.

### Phase K — `swatch-side-by-side-zoom-and-on-product-preview` (CERTIFIED)
- **Synchronized zoom / lockstep pan:** `StagedMediaReplacePanel` Fit · 100% Native · 2x · 4x · Reset Zoom; pan either Current Live or New Tuned past Fit moves both over the same offsets (`swatch-on-product-preview` helpers).
- **Tile 2×2:** Seam + micro-texture inspect (`SWATCH_TILE_2X2_BACKGROUND_SIZE`) alongside zoom; 1:1 crop retained at Fit.
- **On-Product 3D preview:** Lazy R3F panel wraps the live tuned swatch onto fabric cushion / powder frame / Dekton slab meshes by `finishCategory` (SKU/name fallback); lighting presets Showroom Daylight · Warm Indoor · Direct Sun.
- **Non-destructive inspection:** Zoom, pan, lighting, and 3D wrap never enter `bakeTunedSwatchFile`; reset on Reset Adjustments / Cancel Discard (AbortSignal + revoke object URLs). Fail-safe confirm / `confirmLockRef` / undoable `media_uploaded` audit preserved.
- **Guardrails preserved:** No schema / `drizzle-kit push`, no silent ledger/mode flips (`DOWNSTREAM_MUTATIONS` / ledger modes), Hub SSOT floors intact (`FIN-BRV-ARM-SOF-72X34` @ `$2,880` / `$3,875`), CAD/3D/BOM remains a toggleable add-on.
- **Verification:** Vitest + Playwright + `tsc` + `qa:schema-drift` + `qa:lifecycle` + QCA `CERTIFIED`.

### Phase L — `photo-picker-hub-woo-diff-and-sync-status` (CERTIFIED)
- **Smart +Photo multi-source picker:** `LineItemPhotoPicker` gathers candidates from Woo (featured/gallery/variation), Hub Storage (primary/poster/gallery), Katana/CAD lineage (`render_urls`), and Drizzle catalog records; actions: Select Existing, Upload New File, Tune/Crop/Re-Crop, Set as Main Image, Remove/Clear (undoable `media_uploaded` audit).
- **Upload & existing-image reliability:** CORS-safe `/api/assets/fetch-remote-image` proxy; staged panel classifies load vs upload vs bake errors (no false `"Network error during upload"` on existing-image load); poster commit also writes `finished_goods_catalog.image_url`.
- **Full Hub vs Woo plain-view diff:** Image thumbnails for Hub & Woo primary/gallery (never false N/A when an image URL exists); fields include Primary Image, Gallery, Title, Price/MSRP, SKU, Stock/Status, Category/Attributes, Variants; bulk **Use Hub** / **Use Woo** plus per-field fast select.
- **Green / Red live e-com sync:** `Live / Synced` (green) vs `Out of Sync / Not Live` (red) on catalog rows, Hub vs Woo controls/field rows — no ledger/mutation mode flips.
- **Guardrails preserved:** No schema / `drizzle-kit push`, no silent `DOWNSTREAM_MUTATIONS` / `*_LEDGER_MODE` / GHL e-com sync flips, Hub SSOT floors intact (`FIN-BRV-ARM-SOF-72X34` @ `$2,880` / `$3,875`), CAD/3D/BOM remains a toggleable add-on.
- **Verification:** Vitest + Playwright + `tsc` + `qa:schema-drift` + `qa:lifecycle` + QCA `CERTIFIED`.

### Phase M — `ssot-sku-name-remint-and-addon-visibility` (CERTIFIED)
- **Name-driven SKU remint:** Preview auto SKU from display name for finishes (`DKT-`/`FAB-`/`PWD-`) and FIN products; one-click **Update SKU to Match Name** with confirm modal; `sku_aliases` + `previous_skus` + undoable `portal_audit_log`; mark `sync_to_woo` dirty. Certified roster finishes (`DKT-EDORA`=Entzo Cosentino SSOT, `DKT-NILIUM`, etc.) keep immutable SKU identity — display rename alone never remints roster keys. `STN-DKT-*` remain aliases only.
- **Add-on multi-select + Active toggles:** Single Hub multi-select assigner (no dropdown+checkbox conflict); per-add-on Active/storefront visibility; Weather-Proof Covers (`ADD-PRO-COV`) deactivated and excluded from Woo `_ccpatio_addons_json` (Quick-Dry already hard-retired).
- **Ops follow-on:** Hub data cleanup → staging E2E on `ccpatiodev2.primeview.com` (NMI test order, FedEx non-$395 proof) → production cutover SOP (`docs/sop/SSOT_SKU_ADDON_STAGING_AND_CUTOVER.md`).
- **Guardrails preserved:** No schema / `drizzle-kit push`, no silent ledger/mode flips, Hub SSOT floors intact, CAD/3D/BOM toggleable add-on, Phase L surfaces unchanged.
- **Verification:** Vitest + Playwright + `tsc` + `qa:schema-drift` + `qa:lifecycle` + QCA `CERTIFIED`.

### Phase N — `hub-ssot-item-audit-and-line-item-notepad` (CERTIFIED)
- **Line-Item QC Notepad:** In-portal notes on product + finish drawers (author attribution, timestamp, Open/Resolved) so Mia / Alejandra / Yardi / John can QC without Google Docs. Persistence via existing `staff_notes` (`panel_location = line_item_qc`) + optional `sku_mappings.attributes.qc_open_count` stamp; undoable `portal_audit_log` (`qc_notepad_note_added` / `_resolved` / `_reopened`). Catalog list shows subtle **QC note** indicator + **Open QC Notes** readiness filter.
- **Hub SSOT item/finish/add-on verification:** Editable display/image/SKU/description/option paths remain wired for Entzo (`DKT-EDORA`) / Nilium, powder coats, Bravada Single Chaise (arm add-on selectors), Mini Loveseat (scrub erroneous “Bar Height”), Corner Chaise (L/R facing + sizing), Daybed (fly table & umbrella holder pricing/qty keys). Active/Inactive multi-select continues to suppress `ADD-PRO-COV` / `ADD-QDR-COR` while Dekton-conditional add-ons (slide table / side arm) stay intact.
- **Cleanup action:** `runSsotHubDataCleanupAction` aligns Entzo/Nilium, deactivates Weather-Proof Covers, and scrubs Mini Loveseat Bar Height copy.
- **Guardrails preserved:** No schema / `drizzle-kit push`, no silent ledger/mode flips, Hub SSOT floors intact (`FIN-BRV-ARM-SOF-72X34` @ `$2,880` / `$3,875`), CAD/3D/BOM toggleable add-on, Phases L–M surfaces unchanged.
- **Verification:** Vitest + Playwright + `tsc` + `qa:schema-drift` + `qa:lifecycle` + QCA `CERTIFIED`.

### Phase O — `woo-size-variation-grouping-and-parent-sync` (CERTIFIED)
- **Explicit size-family membership:** Persist `woo_size_variation_of` / `woo_size_parent_key` / `woo_size_anchor_sku` on `sku_mappings.attributes` (no schema change). Explicit keys override title/stem heuristics in Website Family cards, family push, and Hub vs Woo variation sides; unset attrs keep prior heuristic grouping.
- **Hub operator UX:** PortalProductDrawer **Size variation of a base parent product** checkbox + parent family selector; undoable `portal_audit_log` (`woo_size_family_membership_set` / `_cleared`). Hub vs Woo badges: Standalone Simple · Size Variation · Variable Parent Group; flag duplicate top-level Woo simples for operator archive/redirect (never auto-trash).
- **Readiness label:** Multi-size freestanding families (coffee tables, etc.) show `Variable · N sizes` instead of hard-coded `Simple`.
- **Invariants:** Each FIN-* keeps Hub SKU, price floor, and Katana link; Woo Variable parent shell remains `{ANCHOR}-PARENT`. No `drizzle-kit push`, no silent ledger/mode flips, CAD/3D/BOM toggleable add-on, Phases L–N unchanged.
- **Verification:** Vitest + Playwright + `tsc` + `qa:schema-drift` + `qa:lifecycle` + QCA `CERTIFIED`.

### Phase P — `hub-simulated-woo-order-proof-harness` (CERTIFIED)
- **One-click simulated paid Woo runner:** Sync & Health action builds a realistic paid WooCommerce order payload (`FIN-*` canary SKU + shipping line + `TEST-SMOKE-…` / `TEST ORDER - DO NOT BUILD` markers) and POSTs it through the real Hub webhook HMAC → validation → `incoming_webhooks` → Inngest enqueue path. Does not flip fail-closed modes.
- **Fail-closed mode surfacing:** Proof card shows `ORDER_PIPELINE_MODE`, `WOO_LEDGER_MODE`, `QBO_LEDGER_MODE`, `GHL_ECOM_SYNC_MODE` (plus related badges) so operators know whether Katana / QBO / GHL writes are dry-run (`log`) or live.
- **Single-screen pipeline proof:** Step checklist for ingress/validation, Hub tables (`incoming_webhooks`, `saga_runs`, `ecommerce_order_mirrors`, ledger/triage), and Katana / QBO / GHL execution status with created/referenced IDs when present.
- **Manual purge reference:** Explicit UI copy that deleting a Hub record does **not** delete QBO or Katana entries — live-mode test orders must stay labeled and be purged in those controllers by hand.
- **Guardrails preserved:** No schema / `drizzle-kit push`, no silent `DOWNSTREAM_MUTATIONS` / `*_LEDGER_MODE` / GHL e-com sync flips, Hub SSOT floors intact (`FIN-BRV-ARM-SOF-72X34` @ `$2,880` / `$3,875`), CAD/3D/BOM toggleable add-on, Phase O surfaces unchanged.
- **Verification:** Vitest + Playwright + `tsc` + `qa:schema-drift` + `qa:lifecycle` + QCA `CERTIFIED`.

### Phase Q — `shipping-plugin-will-call-and-hub-assurance` (CERTIFIED)
- **Root cause:** Staging `$395` + Scottsdale/Solana pickups came from `ccpatio-hub-shipping` `emergency_fallback` (Hub unreachable / auth fail / mid-ZIP) which still hard-coded showroom pickups; Yardi's "Hub unreachable" label is absent from current Hub PHP (stale WP plugin on `ccpatiodev2`).
- **Fix:** Plugin **v1.6.0 / will-call-phoenix-only** — emergency + Hub `/api/shipping/quote` offer FedEx LTL + Phoenix Factory Will Call $0 only; baked Hub URL/secret fallback when shipping-method settings empty; showroom rate IDs retained for ASC606 history only.
- **Deliver to Yardi:** Download ZIP from Hub Shipping console → WP Admin upload/replace → confirm Plugins Version **1.6.0** + Build **will-call-phoenix-only** → verify cart shows live LTL (non-$395 when Hub reachable) + Will Call Phoenix only.
- **Guardrails preserved:** No schema / `drizzle-kit push`, no silent ledger/mode flips, Hub SSOT floors intact, CAD/3D/BOM toggleable add-on.
- **Verification:** Vitest + Playwright + `tsc` + `qa:schema-drift` + `qa:lifecycle` + QCA `CERTIFIED`.

### Phase R — `ccpatio-launchpad-rbac` (CERTIFIED — alias re-seed extension)
- **CC Patio-only launchpad:** `/` shows only active production modules — Global SKU Dictionary, Raw Materials Catalog, Logistics & Freight, Sync & Shipping Bridge. Remove inactive/dimmed cards (Factory Order Triage, Product Quarantine, Factory BOM Builder, PIM Audit Trail, Path A Custom Builds).
- **Strict allowlist + module RBAC:** Explicit approved emails/roles; unapproved authenticated users see Unauthorized / Access Not Assigned + Sign Out (zero cards); each approved user sees only assigned cards; unassigned module routes denied at proxy + page (`403` / denied screen). Sync & Shipping Bridge limited to admin/authorized ops + assigned external dev (Yardi).
- **`sku_aliases` re-seed:** Idempotent upsert from `ecommerceFinishAliasRecords()` (`ops:sync-ecommerce-finish-aliases`) so DB aliases match hardened roster — `STN-DKT-EDORA` / `STN-DKT-ENTZO` → `DKT-EDORA` (Entzo), `STN-DKT-NILIUM` → `DKT-NILIUM`, Ultraleather fabric bridges. Skip active `sku_mappings` collisions.
- **Preserve `/embed/*`:** GHL iframe routes continue via `GHL_EMBED_SECRET` / `ccpatio-embed-auth` with no launchpad allowlist interference.
- **Guardrails preserved:** No schema / `drizzle-kit push`, no silent `DOWNSTREAM_MUTATIONS` / `*_LEDGER_MODE` / GHL e-com sync flips, Hub SSOT floors intact, CAD/3D/BOM toggleable add-on.
- **Verification:** Vitest + Playwright + `tsc` + `qa:schema-drift` + `qa:lifecycle` + QCA `CERTIFIED`.

---

## 3. Mandatory Verification & Certification Gate Per Phase

Before marking any phase `CERTIFIED`:
1. Update `.cursor/phase.lock`, `BUILD_PLAN.md`, and `PROJECT_STATE.md`.
2. Add/update targeted Vitest (and Playwright where UI/embed routes are touched) tests.
3. Run `npx tsc --noEmit`, `npm run lint`, `npm run qa:lifecycle`, and `node .cursor/skills/qca/scripts/qca.mjs` — require exit code `0` and `verdict: "CERTIFIED"`.
4. Only after certification passes, commit, push to `main`, and run `npx vercel --prod` to update `https://hub.ccpatio.com`.
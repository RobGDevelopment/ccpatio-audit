# Add / Test a 3D Model (Phase C)

**Audience:** Catalog & 3D Studio operators  
**Goal:** Land a real-world-scaled `.glb` + paired `.usdz` with the four PBR material slots, then open photoreal Preview 3D / AR in one click.

---

## What “done” looks like

| Asset | Where it lives | Notes |
| --- | --- | --- |
| `.glb` | `ecommerce_listings.model_3d_glb_url` | Source of truth for Hub + Android Scene Viewer |
| `.usdz` | `ecommerce_listings.model_3d_usdz_url` | Auto-paired on GLB commit / Woo harvest |
| Material slots | `model_3d_material_slots` | Four labels below — never wiped on partial harvest |
| Preview | `/viewer/3d/[sku]` | HDRI · ACESFilmic · contact shadows · PBR |

**Charter**

- Prior `.glb` / `.usdz` URLs stay until the new pair verifies (URL + SHA-256).
- Display-inch scale checks never overwrite freight packaging cubes.
- No auto-Approve / auto-publish to WooCommerce from CAD or 3D conversion.

---

## Path A — Upload `.glb` in Hub (3D Media drawer)

1. Open **Catalog & Swatches** or **3D & AR Studio**.
2. On the product row, click **+ Stage Media / 3D** (or **3D .GLB Ready** to manage).
3. In the **3D Media** drawer, drop a binary **`.glb`** (preferred). Optional: drop a hand-made `.usdz`.
4. On commit, Hub auto-converts `.glb` → `.usdz`, stores SHA-256 digests, and fills empty material slots from mesh/material names.
5. Confirm the four slots (toggle + **Save slots** if you need to pin bindings):
   - **Frame Powder Coat**
   - **Cushion Fabric**
   - **Tabletop Stone (Dekton)**
   - **Accent / Welt**
6. Click **Preview 3D / AR** (drawer header, grid cell, or Product Media stage). A new tab opens `/viewer/3d/[SKU]`.

`.obj` files are **not** uploaded from the drawer. Convert to `.glb` first, or use Path B.

---

## Path B — Harvest Woo `.obj` / `.glb` (Yardi W3D plugin)

Live PrimeView often stores `_w3d_model_url` as `.obj`. The harvest CLI is read-only against Woo:

1. Ensure Woo meta has `_w3d_model_url` (and optional `_w3d_*_material` names).
2. Run the Hub harvest (`scripts/ops/harvest-woo-3d-assets.ts`) for the SKU / batch.
3. Pipeline: discover → `normalizeModelBytesToGlb` (`.obj`/`.gltf` → `.glb`) → SHA-256 idempotency skip when unchanged + USDZ already paired → `convertGlbToUsdz` → vault URLs.
4. Material slots merge with `mergeMaterialSlots` so operator bindings survive empty harvest slots.
5. Open **Preview 3D / AR** from the portal.

---

## Scale & dimension check

1. Mesh bounds are read in **meters** (glTF). Patio furniture should land roughly **0.05 m – 20 m** on the longest axis.
2. When catalog **display** W×D×H (inches) exist, Hub compares axis-sorted inches (orientation-agnostic):
   - mild drift → **warn**
   - ≥ ~2× mismatch → **reject** (do not commit the new pair over a good prior)
3. **Never** copy display inches or mesh bounds into freight `length_in` / `width_in` / `height_in` / weight. Freight stays on ship profiles / portal freight fields only.

If Preview looks dollhouse-tiny or stadium-huge, fix the export units (meters) and re-upload; keep the previous URLs until the new pair looks right.

---

## Inspect the photoreal viewer

1. `/viewer/3d/[sku]` (or **Preview 3D / AR**).
2. Confirm studio HDRI reflections, ACESFilmic tone mapping, ground contact shadow, and swatchable PBR slots.
3. On iOS, AR uses the `.usdz` Quick Look link; Android uses Scene Viewer on the `.glb`.
4. Optional query swatches: `?frame=…&fabric=…&dekton=…&accent=…`. Embed: `?embed=1`.

---

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Preview 404 | No `model_3d_glb_url` | Upload / harvest a GLB first |
| USDZ missing | Conversion failed | Re-commit GLB; check convert logs; prior USDZ should remain |
| Slots empty after harvest | Mesh names do not match heuristics | Set mesh names in the drawer and Save slots |
| Scale warn/reject | Units or wrong display dims | Re-export in meters; verify catalog display inches (not freight) |
| Gallery wiped | — | Harvest never clears WP gallery images by design |

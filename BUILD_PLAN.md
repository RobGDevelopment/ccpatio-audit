# BUILD PLAN — harvest-woo-3d-pbr-viewer

| Field | Value |
| --- | --- |
| Phase ID | `harvest-woo-3d-pbr-viewer` |
| Intent | Read-only WooCommerce `.GLB` harvest + `.USDZ` conversion; auto GLB→USDZ on Hub 3D Studio upload; photorealistic 360° PBR + AR viewer |
| Target test | `npx vitest run tests/woo-3d-asset-harvest.test.ts` |
| Blast radius | 22 |

## Acceptance
- Idempotent CLI `scripts/ops/harvest-woo-3d-assets.ts` reads Woo products (GET only), discovers Yardi `_w3d_model_url` (`.obj`/`.glb`/`.gltf`), normalizes to `.GLB`, SHA-256 + size, uploads to Hub `cad-models`, converts paired `.USDZ`, maps 4 material slots, never clears WP gallery images.
- Manual `.GLB` upload in 3D & Gallery Studio auto-generates paired `.USDZ`.
- Embeddable `/viewer/3d/[sku]` with HDRI, ACESFilmicToneMapping, PBR slot shaders, orbit + iOS/Android AR; shortcode wired in Hub shipping plugin zip.
- Vitest target suite + `npx tsc --noEmit` + `npm run lint` exit 0.

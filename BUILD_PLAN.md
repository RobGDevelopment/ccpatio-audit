# BUILD PLAN — swatch-studio-upload-clear-howto

| Meta | Value |
|---|---|
| Phase ID | `swatch-studio-upload-clear-howto` |
| Mode | `edit` |
| Base | `HEAD` (dirty-base: session-stamp) |
| Target test | `npx vitest run tests/intake-media-certification-studio.test.ts tests/intake-split-studio-realtime-crop.test.ts` |
| Expected blast | 5 |

## Goals

1. Fix stuck Swatch & Media Studio upload queue: per-item `×`, batch **Clear** / **Cancel Upload** via `AbortController`, no download links on invalid chips.
2. Smart `.glb` / `.gltf` guard with **Route to 3D Product Media** / **Dismiss** banner.
3. Ultra-minimalist collapsible **? How to Add** intake guide (3 micro-cards).
4. Targeted Vitest + `tsc --noEmit` + lint exit 0; commit + `vercel deploy --prod --yes`.

## Acceptance

- Initiate batch never deadlocks: invalid chips removable; Clear resets queue to 0
- AbortError silent (no error toasts)
- `.glb`/`.gltf` never stuck in swatch queue
- `? How to Add` collapsed by default; auto-expands when pending crops = 0 and queue empty
- Vitest / tsc / lint exit 0; live on hub.ccpatio.com

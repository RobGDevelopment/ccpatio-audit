# BUILD PLAN — hotfix-single-sku-parent-dedupe-v155

| Meta | Value |
|---|---|
| Phase ID | `hotfix-single-sku-parent-dedupe-v155` |
| Mode | `edit` |
| Base | `HEAD` (dirty-base: session-stamp) |
| Target test | `npx vitest run tests/single-sku-parent-dedupe-v155.test.ts tests/strike-m1-wp-sync-fix-and-safe-data-hydration.test.ts tests/ultraleather-32-and-woo-var-parity.test.ts` |
| Expected blast | 18 (override) |

## Goals

1. Investigate and fix single-SKU `-PARENT` duplication in catalog sync / `ccpatio-hub-shipping` (v1.5.4 → v1.5.5).
2. Deterministic SKU normalization + existing-product lookup (`ANCHOR` ↔ `ANCHOR-PARENT`) so simples update without duplicates.
3. Keep variable/variation sync and `/api/shipping/quote` crate dimensions intact.
4. Sync/audit logging for single-SKU match decisions; targeted Vitest + `tsc` + lint exit 0.

## Root cause

Plugin + Hub REST lookup used **exact SKU only**. Feed/Hub correctly emit bare `ANCHOR` for true simples, but Woo often already holds legacy `ANCHOR-PARENT` Simple (or Variable shell) rows from earlier syncs → miss → create duplicate; legacy row never updated.

## Acceptance

- Lookup tries bare + `-PARENT` candidates; simples normalize off `-PARENT` shell SKUs
- Feed anchors from first **purchasable** child (not `-PARENT` shell)
- Plugin ships `Version: 1.5.5`; UI/README labels match
- Vitest / `tsc --noEmit` / `npm run lint` exit 0

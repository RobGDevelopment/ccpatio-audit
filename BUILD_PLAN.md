# BUILD PLAN — ops-fedex-ltl-woo-dims-v154

| Meta | Value |
|---|---|
| Phase ID | `ops-fedex-ltl-woo-dims-v154` |
| Mode | `edit` |
| Base | `HEAD` (dirty-base: certified ghl-ecom 6–8 + FedEx stash) |
| Target test | `npx vitest run tests/phase13-fedex-freight.test.ts tests/woo-chunked-variable-sync-and-zip-v13.test.ts` |

## Goals

1. Apply `stash@{0}: wip-fedex-ltl-before-ghl-ecom-4` without touching `.env*` secrets files.
2. Keep `npm run ops:verify-fedex-rate` green (commercial LA lane).
3. Woo Pull & Sync stamps product **build** L×W×H (e.g. `FIN-TAY-BST-19X23-BAR` → 19×23×30); `/api/shipping/quote` keeps `catalog_ship_profiles` crates.
4. Bump `ccpatio-hub-shipping` to **v1.5.4**.
5. Commit certified GHL ecom 6–8 + FedEx + plugin work; deploy Vercel production.

## Acceptance

- `ops:verify-fedex-rate` PASS
- Targeted Vitest + `tsc --noEmit` + lint exit 0
- `vercel deploy --prod --yes`

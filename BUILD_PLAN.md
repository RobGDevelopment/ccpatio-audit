# BUILD PLAN — mia-catalog-lumbar-ironwood-ottoman-weight

| Meta | Value |
|---|---|
| Phase ID | `mia-catalog-lumbar-ironwood-ottoman-weight` |
| Mode | `edit` |
| Base | `HEAD` (dirty-base: session-stamp) |
| Target test | `npx vitest run tests/mia-catalog-lumbar-ironwood-ottoman-weight.test.ts` |
| Expected blast | 18 (override) |

## Goals

1. Seed **Large Lumbar Pillow** (`FIN-LMB-MIS-12X24`) alongside Small (`FIN-LMB-MIS-12X22`); stop collapsing 12×24 into Small for Katana probes.
2. Enable **Ironwood Accents** (`FIN-ESY-MIS-ADDIRONWOOD`, $100/arm) on **Taylor Chair with Arms** (`FIN-TAY-DIN-CHA-24X23`); keep armless Taylor excluded.
3. Fix **Bravada Ottoman 22×30** inflated ~70 lb path (phantom arms + flat 25 lb tare + double packaging / FGC-first roster); portal freight overrides heuristics.
4. Vitest + `tsc --noEmit` + `npm run lint` exit 0.

## Non-goals / manual ops

- Live DB apply of migration `0072` (ops must run migrate against target DB).
- Bulk-enabling Ironwood on every armed seating SKU (Taylor with Arms only in this phase).
- Recalculating historical `catalog_ship_profiles` for every ottoman size (22×30 + heuristic + builtin covered).

## Acceptance

- Large + Small lumbar both present in storefront addon seed / serialization helpers.
- Taylor with Arms resolves Ironwood at $100 × 2 arms = $200; armless Taylor armCount = 0.
- `FIN-BRV-OTT-22X30` heuristic and builtin weight are well below 70 lb; portal ship weight beats FGC on roster.
- Vitest / tsc / lint exit 0.

# BUILD PLAN — mia-full-merchandising-unlock

| Field | Value |
| --- | --- |
| Phase ID | `mia-full-merchandising-unlock` |
| Intent | Unlock merchandising / weights / add-on text+prices for Mia; keep SKUs immutable; persist portal overrides |
| Target test | `npx vitest run tests/mia-full-merchandising-unlock.test.ts` |
| Blast radius | 18 |

## Acceptance
- Catalog editors (Mia/Kian/Rob/embed) can edit copy, short description, dims, weights, stackability, add-on labels/descriptions/prices.
- `sku` / `parentSku` / `katana_variant_id` / add-on SKUs stay immutable.
- Woo REST credential edits stay internal-operator-only (partners denied).
- Portal weight/copy locks beat harvest/heuristic fallbacks.
- Vitest + `tsc --noEmit` + `npm run lint` exit 0.

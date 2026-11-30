# BUILD PLAN — hotfix-catalog-save-ironwood-slide-addons

| Meta | Value |
|---|---|
| Phase ID | `hotfix-catalog-save-ironwood-slide-addons` |
| Mode | `edit` |
| Base | `HEAD` (dirty-base: session-stamp) |
| Target test | `npx vitest run tests/catalog-save-ironwood-slide-addons.test.ts tests/mia-addons-woo-waf-and-db-stability.test.ts` |
| Expected blast | 14 (override) |

## Goals

1. Fix portal product save failing on `logistics_profiles` upsert (missing NOT NULL `katana_variant_id`) and sanitize action errors so UI toasts never show raw SQL.
2. Support **Ironwood Accents** at **$100 per arm** (`$100 * armCount`).
3. Add **Slide Table Upgrade** as a storefront add-on option with clean resolve/serialization.
4. Targeted Vitest + `tsc --noEmit` + `npm run lint` exit 0.

## Root cause

`savePortalProductDetail` mirrors freight into `logistics_profiles` via `insert…onConflictDoUpdate` on `variant_sku` **without** supplying required `katana_variant_id`. New rows fail NOT NULL; Drizzle `Failed query: insert into "logistics_profiles"…` is returned verbatim to `onToast`.

## Acceptance

- Logistics sync uses `katana_variant_id` when present; never inserts null-variant rows
- Portal action errors strip SQL dumps / `Failed query` payloads
- Ironwood Accents unit $100 × arm count; Slide Table Upgrade available & serializable
- Vitest / `tsc --noEmit` / `npm run lint` exit 0

# BUILD PLAN — catalog-first-paint-skeleton

| Field | Value |
| --- | --- |
| Phase ID | `catalog-first-paint-skeleton` |
| Status | **CERTIFIED** |
| Binding truth | `FINAL_INTEGRATION_ROADMAP.md` (supreme); Master Catalog UI first-paint only |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Prior phases | `sync-health-woo-finish-activity-ux` CERTIFIED · `order-desk-price-floor-and-katana-3gate` CERTIFIED · `addon-exclusive-fee-lines-penny-ops` CERTIFIED · `woo-size-variation-grouping-and-parent-sync` CERTIFIED (Phase O) · `hub-ssot-item-audit-and-line-item-notepad` CERTIFIED (Phase N) |
| Current phase.lock | `catalog-first-paint-skeleton` — explicit `allowed_files` only |
| Target test | `npx vitest run tests/catalog-first-paint-skeleton.test.ts tests/roster-single-pass-titles-and-intake-sync.test.ts tests/sync-health-woo-finish-activity-ux.test.ts` |
| Expected blast radius | 8 |

---

## Intent

1. **Route first paint** — Replace spinner-centered `master-catalog/loading.tsx` with a structured Metal-White skeleton matching sticky header, workspace/sub tabs, products toolbar, and product rows/cards.
2. **In-portal roster load** — Upgrade `portal-products-loading` and Website Families loading placeholders so real rows/cards populate without jarring layout shift.
3. **Preserve behavior** — Keep empty/error/search/filter states, existing `data-testid`s, and certified `sync-health-woo-finish-activity-ux` intact.

---

## Guardrails

- No `drizzle-kit push` / no destructive migrations
- No silent flips of `DOWNSTREAM_MUTATIONS` / `ORDER_PIPELINE_MODE` / `*_LEDGER_MODE` / `GHL_FACTORY_ORDERS` / GHL e-com sync
- `/backoffice` remains QBO read-only and locked to `rjg.cal@gmail.com` + AAL2
- Do not weaken or rewrite certified Sync & Health tests/behavior

---

## Allowed files

See `.cursor/phase.lock` `allowed_files`.

---

## Verification gate

1. `npx tsc --noEmit`
2. Target Vitest suites (above) exit 0
3. `npm run qa:lifecycle` exit 0

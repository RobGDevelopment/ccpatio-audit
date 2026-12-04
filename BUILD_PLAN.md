# BUILD PLAN — sync-health-woo-finish-activity-ux

| Field | Value |
| --- | --- |
| Phase ID | `sync-health-woo-finish-activity-ux` |
| Status | **CERTIFIED** |
| Binding truth | `FINAL_INTEGRATION_ROADMAP.md` (supreme); Sync & Health / portal UX only |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Prior phases | `order-desk-price-floor-and-katana-3gate` CERTIFIED · `addon-exclusive-fee-lines-penny-ops` CERTIFIED · `hub-simulated-woo-order-proof-harness` CERTIFIED (Phase P) · `woo-size-variation-grouping-and-parent-sync` CERTIFIED (Phase O) · `shipping-plugin-will-call-and-hub-assurance` CERTIFIED (Phase Q) |
| Current phase.lock | `sync-health-woo-finish-activity-ux` — explicit `allowed_files` only |
| Target test | `npx vitest run tests/strike-m1-5-qbo-diagnostics-and-families-ux.test.ts tests/stack-live-sync-qbo-dlq.test.ts tests/partner-link-unified-portal-woo-connect-and-tooltips.test.ts tests/sync-health-woo-finish-activity-ux.test.ts` |
| Expected blast radius | 12 |

---

## Intent

1. **Woo key-status clarity** — Distinguish URL-only / keys missing / Present+probe; stop mask placeholders looking like saved secrets when unconfigured; hydrate DB before `getWooConnectionBadge`.
2. **Live finish count** — Store audit readiness shows `{assets.length}/32` (not hardcoded 32/32) with a missing hint when short.
3. **Stack Health buttons** — Keep action labels while busy (no bare `…`); ease pill-strip clipping.
4. **Activity Log noise** — Default-hide routine Woo harvest / hydrate lines so real errors surface.

---

## Guardrails

- No `drizzle-kit push` / no destructive migrations
- No silent flips of `DOWNSTREAM_MUTATIONS` / `ORDER_PIPELINE_MODE` / `*_LEDGER_MODE` / `GHL_FACTORY_ORDERS` / GHL e-com sync
- `/backoffice` remains QBO read-only and locked to `rjg.cal@gmail.com` + AAL2

---

## Allowed files

See `.cursor/phase.lock` `allowed_files`.

---

## Verification gate

1. `npx tsc --noEmit`
2. Target Vitest suites (above) exit 0
3. `npm run qa:lifecycle` exit 0

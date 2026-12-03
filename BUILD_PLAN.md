# BUILD PLAN — launchpad-woohub-ghlhub

| Field | Value |
| --- | --- |
| Phase ID | `launchpad-woohub-ghlhub` |
| Status | **CERTIFIED** |
| Binding truth | `FINAL_INTEGRATION_ROADMAP.md` (supreme); launchpad Phase R history in `docs/cad_3d_bom_build_plan.md` |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Prior phases | `clover-mto-asc606-phase1-phase2` CERTIFIED · `woo-size-variation-grouping-and-parent-sync` CERTIFIED (Phase O) · `ccpatio-launchpad-rbac` CERTIFIED — do not reopen Clover MTO / Phase O |
| Current phase.lock | `launchpad-woohub-ghlhub` — explicit `allowed_files` only; `base_ref` = `HEAD` |
| Target test | `npx vitest run tests/ccpatio-launchpad-rbac.test.ts` |
| Expected blast radius | 12 |

---

## Intent

1. **WOOHUB** — Rename launchpad card (and `/admin/sync-shipping` chrome) from Sync & Shipping Bridge; keep route `/admin/sync-shipping`.
2. **GHLHUB** — New launchpad card → `/embed/admin/master-catalog` (GHL Portal Hub). Authenticated Hub sessions must open cleanly; do not weaken `/embed/*` iframe secret/cookie isolation.
3. **Hide** Global SKU Dictionary, Raw Materials Catalog, Logistics & Freight from `/` cards; retain pages, routes, server actions, RBAC grants, and tests for later re-enable.

---

## Guardrails

- No `drizzle-kit push` / no destructive migrations
- No silent flips of `DOWNSTREAM_MUTATIONS` / `ORDER_PIPELINE_MODE` / `*_LEDGER_MODE` / GHL e-com sync
- Do not delete `/admin/dictionary`, `/admin/raw-materials`, or `/admin/logistics`

---

## Allowed files

See `.cursor/phase.lock` `allowed_files`.

---

## Verification gate

1. `npx tsc --noEmit`
2. Targeted Vitest (`target_test` above)
3. Targeted Playwright `tests/e2e/ccpatio-launchpad-rbac.spec.ts`
4. `node .cursor/skills/qca/scripts/qca.mjs` → transcribe JSON stdout verbatim

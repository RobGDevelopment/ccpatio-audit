# BUILD PLAN — ccpatio-launchpad-rbac

| Field | Value |
| --- | --- |
| Phase ID | `ccpatio-launchpad-rbac` |
| Status | **CERTIFIED** — finish-alias re-seed + CC Patio-only Executive Launchpad RBAC |
| Binding truth | `docs/cad_3d_bom_build_plan.md` invariants + add-on isolation; `FINAL_INTEGRATION_ROADMAP.md` (supreme); `docs/MDM_MASTER_BLUEPRINT.md` where the roadmap is silent |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Prior phases | `woo-size-variation-grouping-and-parent-sync` (Phase O) · `hub-simulated-woo-order-proof-harness` (Phase P) · `shipping-plugin-will-call-and-hub-assurance` (Phase Q) · `woo-hub-parity-audit-hardening` — do not rebuild |
| Current phase.lock | `ccpatio-launchpad-rbac` — explicit `allowed_files` only; `base_ref` = `HEAD` |
| Target test | `npx vitest run tests/sync-ecommerce-finish-aliases.test.ts tests/ccpatio-launchpad-rbac.test.ts` |
| Expected blast radius | 8 |

---

## Intent

1. **Re-seed `sku_aliases`** from `ecommerceFinishAliasRecords()` (idempotent upsert) so persisted DB aliases match the hardened finish roster — including Dekton `STN-DKT-EDORA` / `STN-DKT-NILIUM` / Entzo bridges and Ultraleather fabric aliases. Skip active `sku_mappings` collisions (e.g. `FAB-BEA-BEA`).
2. **Active modules only on `/`** — Global SKU Dictionary, Raw Materials Catalog, Logistics & Freight, Sync & Shipping Bridge. No inactive/dimmed legacy cards.
3. **Strict allowlist + module RBAC** — UI + proxy/route enforcement; Unauthorized screen for unapproved users; preserve `/embed/*` GHL isolation.
4. **No schema / ledger / mode flips.**

---

## Guardrails

- No `drizzle-kit push` / no destructive migrations / zero schema changes
- No silent flips of `DOWNSTREAM_MUTATIONS` / `WOO_LEDGER_MODE` / `QBO_LEDGER_MODE` / `CLOVER_LEDGER_MODE` / GHL e-com sync
- Hub SSOT floors (`FIN-BRV-ARM-SOF-72X34` @ `$2,880` / `$3,875`) unchanged
- CAD/3D/BOM remains a toggleable add-on
- `/embed/*` continues to authenticate via `GHL_EMBED_SECRET` / `ccpatio-embed-auth`

---

## Allowed files

See `.cursor/phase.lock` `allowed_files`.

---

## Verification gate

1. `npx tsc --noEmit`
2. `npm run qa:schema-drift`
3. `npm run qa:lifecycle` (exit 0)
4. `node .cursor/skills/qca/scripts/qca.mjs` → `CERTIFIED`

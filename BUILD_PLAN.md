# BUILD PLAN — ccpatio-launchpad-rbac

| Field | Value |
| --- | --- |
| Phase ID | `ccpatio-launchpad-rbac` |
| Status | **CERTIFIED** — CC Patio-only Executive Launchpad + strict user/module RBAC |
| Binding truth | `docs/cad_3d_bom_build_plan.md` invariants + add-on isolation; `FINAL_INTEGRATION_ROADMAP.md` (supreme); `docs/MDM_MASTER_BLUEPRINT.md` where the roadmap is silent |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Prior phases | `woo-size-variation-grouping-and-parent-sync` (Phase O) · `hub-simulated-woo-order-proof-harness` (Phase P) · `shipping-plugin-will-call-and-hub-assurance` (Phase Q) — all **CERTIFIED** (do not rebuild) |
| Current phase.lock | `ccpatio-launchpad-rbac` — explicit `allowed_files` only; `base_ref` = `HEAD` |
| Target test | `npx vitest run tests/ccpatio-launchpad-rbac.test.ts` |
| Expected blast radius | 22 |

---

## Intent

1. **Active modules only on `/`** — Remove inactive/dimmed launchpad cards (`Factory Order Triage`, `Product Quarantine`, `Factory BOM Builder`, `PIM Audit Trail`, `Path A Custom Builds`, Mission Control card). Show only:
   - Global SKU Dictionary
   - Raw Materials Catalog
   - Logistics & Freight
   - Sync & Shipping Bridge (admin / authorized ops / assigned external dev)
2. **Strict allowlist + module RBAC** — Explicit approved emails/roles; unapproved authenticated users see Unauthorized / Access Not Assigned + Sign Out (zero cards); each approved user sees only assigned cards; unassigned module routes return `403` at proxy/page; preserve `/embed/*` GHL isolation.
3. **No schema / ledger / mode flips.**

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

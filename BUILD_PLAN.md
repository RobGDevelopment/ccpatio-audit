# BUILD PLAN — woo-size-variation-grouping-and-parent-sync

| Field | Value |
| --- | --- |
| Phase ID | `woo-size-variation-grouping-and-parent-sync` |
| Status | **CERTIFIED** — Phase O unify Woo size variation grouping + Hub parent controls |
| Binding truth | `docs/cad_3d_bom_build_plan.md` invariants + add-on isolation; `FINAL_INTEGRATION_ROADMAP.md` (supreme); `docs/MDM_MASTER_BLUEPRINT.md` where the roadmap is silent |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Prior phase | `hub-ssot-item-audit-and-line-item-notepad` — **CERTIFIED** (do not rebuild) |
| Current phase.lock | `woo-size-variation-grouping-and-parent-sync` — explicit `allowed_files` only; `base_ref` = `HEAD` |
| Target test | `npx vitest run tests/woo-size-variation-grouping-and-parent-sync.test.ts` |
| Expected blast radius | 17 |

---

## Intent

1. **Explicit size-family membership** — Operators mark FIN-* sizes as Woo size variations of a base parent via `sku_mappings.attributes` (`woo_size_variation_of`, `woo_size_parent_key`, `woo_size_anchor_sku`). No schema migration. Heuristics remain default when unset.
2. **Hub UX** — PortalProductDrawer checkbox + parent family selector; Hub vs Woo shape badges + duplicate standalone Woo simple flags; catalog readiness shows `Variable · N sizes` for multi-size freestanding families.
3. **Sync integrity** — Website Family cards, family push, and Hub vs Woo variation sides honor explicit parent keys; each variation keeps canonical Hub SKU / price floor / Katana link; `{ANCHOR}-PARENT` shell stays derived.

---

## Guardrails

- No `drizzle-kit push` / no destructive migrations / zero schema changes
- No silent flips of `DOWNSTREAM_MUTATIONS` / `WOO_LEDGER_MODE` / `QBO_LEDGER_MODE` / `CLOVER_LEDGER_MODE` / GHL e-com sync
- Hub SSOT floors (`FIN-BRV-ARM-SOF-72X34` @ `$2,880` / `$3,875`) unchanged
- CAD/3D/BOM remains a toggleable add-on (nullable core FKs)
- Phases L–N surfaces stay certified
- Duplicate Woo simples are flagged for operator archive/redirect — never auto-trashed from Hub UI

---

## Allowed files

See `.cursor/phase.lock` `allowed_files`.

---

## Verification gate

1. `npx tsc --noEmit`
2. `npm run qa:schema-drift`
3. `npm run qa:lifecycle` (exit 0)
4. `node .cursor/skills/qca/scripts/qca.mjs` → `CERTIFIED`

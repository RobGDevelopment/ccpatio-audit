# BUILD PLAN — shipping-plugin-will-call-and-hub-assurance

| Field | Value |
| --- | --- |
| Phase ID | `shipping-plugin-will-call-and-hub-assurance` |
| Status | **CERTIFIED** — Will Call Phoenix-only shipping plugin + Hub assurance |
| Binding truth | `docs/cad_3d_bom_build_plan.md` invariants + add-on isolation; `FINAL_INTEGRATION_ROADMAP.md` (supreme); `docs/MDM_MASTER_BLUEPRINT.md` where the roadmap is silent |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Prior phases | `woo-size-variation-grouping-and-parent-sync` (Phase O) · `hub-simulated-woo-order-proof-harness` (Phase P) — both **CERTIFIED** (do not rebuild) |
| Current phase.lock | `shipping-plugin-will-call-and-hub-assurance` — explicit `allowed_files` only; `base_ref` = `HEAD` |
| Target test | `npx vitest run tests/shipping-plugin-will-call-and-hub-assurance.test.ts` |
| Expected blast radius | 29 |

---

## Intent

1. **Plugin generator fix** — `ccpatio-hub-shipping` emergency_fallback and live Hub quotes offer FedEx LTL + **Phoenix Factory Will Call ($0)** only; remove Scottsdale / Solana Beach showroom pickup rates from Woo checkout.
2. **Identifiable build** — Bump plugin to **v1.6.0** with explicit build metadata so staging can prove the newly generated ZIP is installed.
3. **Reduce false Hub-unreachable** — Prefer baked Hub URL / `X-CCPatio-Shipping-Secret` when shipping-method instance settings are empty; document exact staging config for WordPress.
4. **Hub assurance** — Evidence-backed audit of quote auth, Woo sync/size/add-ons, and webhook/downstream fail-closed paths vs. what must be verified on `ccpatiodev2.primeviewmedia.com`.

---

## Guardrails

- No `drizzle-kit push` / no destructive migrations / zero schema changes
- No silent flips of `DOWNSTREAM_MUTATIONS` / `WOO_LEDGER_MODE` / `QBO_LEDGER_MODE` / `CLOVER_LEDGER_MODE` / GHL e-com sync
- Hub SSOT floors (`FIN-BRV-ARM-SOF-72X34` @ `$2,880` / `$3,875`) unchanged
- CAD/3D/BOM remains a toggleable add-on (nullable core FKs)
- Historical rate IDs (`ccpatio_pickup_scottsdale` / `ccpatio_pickup_solana`) remain recognizable for ASC606 / order history — they are simply no longer offered at checkout

---

## Allowed files

See `.cursor/phase.lock` `allowed_files`.

---

## Verification gate

1. `npx tsc --noEmit`
2. `npm run qa:schema-drift`
3. `npm run qa:lifecycle` (exit 0)
4. `node .cursor/skills/qca/scripts/qca.mjs` → `CERTIFIED`

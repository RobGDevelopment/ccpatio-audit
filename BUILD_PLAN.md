# BUILD PLAN — go-live-willcall-freight-triage-hardening

| Field | Value |
| --- | --- |
| Phase ID | `go-live-willcall-freight-triage-hardening` |
| Status | **CERTIFIED** |
| Binding truth | `FINAL_INTEGRATION_ROADMAP.md` (supreme); `tmp/go-live-readiness-audit.md` for B1/B2/B4/B7 |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Prior phases | `woo-hub-mapping-sync-pricing-hardening` CERTIFIED · `woo-hub-full-field-matrix` CERTIFIED · `woo-size-variation-grouping-and-parent-sync` CERTIFIED (Phase O) — do not reopen |
| Current phase.lock | `go-live-willcall-freight-triage-hardening` — explicit `allowed_files` only; `base_ref` = `HEAD` |
| Target test | `npx vitest run tests/go-live-willcall-freight-triage-hardening.test.ts tests/ghl-ecom-woo-ghl-upsert.test.ts tests/ghl-ecom-fulfillment-pickup-gaap.test.ts tests/ghl-ecom-cockpit-lines-progress.test.ts tests/woo-shipping-bridge-and-taxjar.test.ts` |
| Expected blast radius | 21 |

---

## Intent

1. **Will Call detection** — Map `ccpatio_willcall_factory_phoenix` to `FACTORY_WILL_CALL_PHOENIX` (not silent `FEDEX_LTL`); wire labels, tags, cockpit pickup actions, ASC 606 pickup plan.
2. **Freight fallback guards** — Flag missing/fallback dims and zone-matrix / forceFallback rates as **unverified** so operators/checkout do not treat them as live verified LTL.
3. **Provisional-MO & triage visibility** — Surface `ledger_triaged_for_qbo`, provisional generic RM shells, quarantine, and penny-balance mismatches so they cannot read as completed/verified.

---

## Guardrails

- No `drizzle-kit push` / no destructive migrations
- No silent flips of `DOWNSTREAM_MUTATIONS` / `ORDER_PIPELINE_MODE` / `*_LEDGER_MODE` / GHL e-com sync
- `fulfillment_mode` remains TypeScript-enforced (migration 0069 — no SQL CHECK); additive enum value only

---

## Allowed files

See `.cursor/phase.lock` `allowed_files`.

---

## Verification gate

1. `npx tsc --noEmit`
2. Targeted Vitest (`target_test` above)
3. `npm run qa:lifecycle` (when appropriate)
4. `node .cursor/skills/qca/scripts/qca.mjs` → `CERTIFIED`

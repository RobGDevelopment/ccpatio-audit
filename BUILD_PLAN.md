# BUILD PLAN — addon-exclusive-fee-lines-penny-ops

| Field | Value |
| --- | --- |
| Phase ID | `addon-exclusive-fee-lines-penny-ops` |
| Status | **CERTIFIED** |
| Binding truth | `FINAL_INTEGRATION_ROADMAP.md` (supreme); prior audit Hub vs PrimeView attribution |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Prior phases | `backoffice-yoy-proforma-hud` CERTIFIED — preserve `/backoffice` QBO read-only + `rjg.cal@gmail.com` AAL2; do not reopen YoY HUD · `woo-size-variation-grouping-and-parent-sync` CERTIFIED (Phase O) · `hub-simulated-woo-order-proof-harness` CERTIFIED (Phase P) · `shipping-plugin-will-call-and-hub-assurance` CERTIFIED (Phase Q) |
| Current phase.lock | `addon-exclusive-fee-lines-penny-ops` — explicit `allowed_files` only; `base_ref` = `8aa42221d20dab4d63f4f5296d26ccaa18c16462` |
| Target test | `npx vitest run tests/woo-shipping-bridge-and-taxjar.test.ts tests/woo-line-specs.test.ts tests/go-live-willcall-freight-triage-hardening.test.ts tests/hub-simulated-woo-order-proof-harness.test.ts tests/backoffice-rbac-mfa.test.ts tests/shipping-plugin-will-call-and-hub-assurance.test.ts tests/addon-exclusive-fee-lines-penny-ops.test.ts` |
| Expected blast radius | 28 |

---

## Intent

1. **Add-on exclusivity** — Enforce `_ccpatio_addons_exclusive` in Hub-baked Woo plugin so Hub-native storefront add-ons suppress legacy ACF/APF option UI when exclusive + catalog present.
2. **Ingress dedupe** — When `_ccpatio_addons_selected_json` coexists with ACF keys (`ironwood` / `arms` / …), prefer Hub-native and avoid duplicate Katana expansions.
3. **fee_lines penny math** — Include `fee_lines` totals in `assertPennyExactOrderBalance`; keep ingress fail-open.
4. **Live Orders UI** — Persist + surface `pennyBalanceOk` (and mismatch delta) on the order ledger ops strip.
5. **Harness test hygiene** — Phase-lock assertions must not fail solely because a later certified phase advanced.

---

## Guardrails

- No `drizzle-kit push` / no destructive migrations
- No silent flips of `DOWNSTREAM_MUTATIONS` / `ORDER_PIPELINE_MODE` / `*_LEDGER_MODE` / GHL e-com sync
- `/backoffice` remains QBO read-only and locked to `rjg.cal@gmail.com` + AAL2
- Penny mismatch never drops a valid paid order (fail-open enqueue)

---

## Allowed files

See `.cursor/phase.lock` `allowed_files`.

---

## Verification gate

1. `npx tsc --noEmit`
2. Target Vitest suites (above) exit 0
3. `npm run qa:lifecycle` exit 0

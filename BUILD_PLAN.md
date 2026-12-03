# BUILD PLAN — backoffice-yoy-proforma-hud

| Field | Value |
| --- | --- |
| Phase ID | `backoffice-yoy-proforma-hud` |
| Status | **CERTIFIED** |
| Binding truth | `FINAL_INTEGRATION_ROADMAP.md` (supreme); QBO read-only for institutional packaging |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Prior phases | `launchpad-woohub-ghlhub` CERTIFIED · `clover-mto-asc606-phase1-phase2` CERTIFIED · `woo-size-variation-grouping-and-parent-sync` CERTIFIED (Phase O) — do not reopen launchpad card set, Clover MTO, or Phase O |
| Current phase.lock | `backoffice-yoy-proforma-hud` — explicit `allowed_files` only; `base_ref` = `f546e0a548d4796eb566d8273b4c44f2bf3e8746` |
| Target test | `npx vitest run tests/backoffice-proforma.test.ts tests/backoffice-rbac-mfa.test.ts` |
| Expected blast radius | 25 |

---

## Intent

1. **QBO readiness audit (read-only)** — Inspect OAuth tokens/realm + historical P&L / Balance Sheet / Cash Flow / CoA / Undeposited Funds sufficiency; write `tmp/qbo-proforma-readiness.md`.
2. **12-month YoY proforma + monthly burn-rate engine** — Aggregate monthly actuals, ASC 606 deposit exclusion from free-cash burn, forward proforma, CSV/JSON export.
3. **`/backoffice` economic HUD** — Dark institutional read-only dashboard (KPI strip, YoY matrix, burn panels, data-quality banner). Never mutate QBO/Katana/Woo/GHL.
4. **Single-user + TOTP MFA (AAL2)** — Restrict `/backoffice` + `/api/backoffice/*` to `rjg.cal@gmail.com` only; enforce authenticator enrollment/step-up; discreet `backoffice` link on `/` for that email only.

---

## Guardrails

- No `drizzle-kit push` / no destructive migrations
- No silent flips of `DOWNSTREAM_MUTATIONS` / `ORDER_PIPELINE_MODE` / `*_LEDGER_MODE` / GHL e-com sync
- Strictly read-only against QBO from `/backoffice` and `/api/backoffice/*`
- Do not add backoffice as a launchpad card — footer/inline link only for `rjg.cal@gmail.com`

---

## Allowed files

See `.cursor/phase.lock` `allowed_files`.

---

## Verification gate

1. `npx tsc --noEmit`
2. Targeted Vitest (`target_test` above)
3. `npm run qa:schema-drift`
4. `node .cursor/skills/qca/scripts/qca.mjs` → transcribe JSON stdout verbatim

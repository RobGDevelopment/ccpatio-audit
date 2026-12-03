# BUILD PLAN — clover-mto-asc606-phase1-phase2

| Field | Value |
| --- | --- |
| Phase ID | `clover-mto-asc606-phase1-phase2` |
| Status | **CERTIFIED** |
| Binding truth | `FINAL_INTEGRATION_ROADMAP.md` (supreme); `tmp/clover-mto-build-plan.md`; go-live B5 in `tmp/go-live-readiness-audit.md` |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Prior phases | `go-live-willcall-freight-triage-hardening` CERTIFIED · `woo-size-variation-grouping-and-parent-sync` CERTIFIED (Phase O) — do not reopen |
| Current phase.lock | `clover-mto-asc606-phase1-phase2` — explicit `allowed_files` only; `base_ref` = `HEAD` |
| Target test | `npx vitest run tests/clover-mto-phase1-phase2.test.ts tests/clover-credentials.test.ts tests/ledger-mode.test.ts tests/phase14-customer-deposit.test.ts` |
| Expected blast radius | 11 |

---

## Intent

1. **Phase 1** — Clover REST `User-Agent` compliance (April 2026+), payment+order hydration, webhook auth/idempotency Vitest coverage.
2. **Phase 2** — Replace Clover MTO `SalesReceipt` posting with ASC 606 Customer Deposit JournalEntries (deposit vs final_balance legs); quarantine unlinked swipes into `pos_receipts` + `ledger_triage` (CHECK-legal `quote_ref_invalid` carrying `no_quote_attached`); keep `CLOVER_LEDGER_MODE` fail-closed.

---

## Guardrails

- No `drizzle-kit push` / no destructive migrations
- No silent flips of `DOWNSTREAM_MUTATIONS` / `ORDER_PIPELINE_MODE` / `*_LEDGER_MODE` / GHL e-com sync
- No native Clover → QBO app enablement (ops checklist only)

---

## Allowed files

See `.cursor/phase.lock` `allowed_files`.

---

## Verification gate

1. `npx tsc --noEmit`
2. Targeted Vitest (`target_test` above)
3. `npm run qa:schema-drift`
4. `node .cursor/skills/qca/scripts/qca.mjs` → transcribe JSON stdout verbatim

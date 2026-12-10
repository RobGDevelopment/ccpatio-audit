# Wave 5 — Pre-Flight Cutover Checklist (PR #13 → Rob `GO LIVE`)

**Do not execute this checklist until PR #13 is reviewed and merged.** This PR ships code only; it does **not** run live DDL and does **not** flip `ORDER_PIPELINE_MODE=live`.

## Look-Ahead 4.3 DDL readiness (read-only probe 2026-12-10)

| Check | Result |
|---|---|
| `incoming_webhooks.source` type | **`text`** (not a Postgres ENUM) |
| `'clover'` enum value needed? | **No** — TEXT accepts `'clover'` without `ALTER TYPE` |
| `ledger_triage` rows | **0** (no constraint-violation blockers observed) |
| `0081_ledger_triage_pre_cutover.sql` | Present in PR; apply on **direct `:5432`** only, after confirming `IF NOT EXISTS` indexes |

## Woo watermark (live GET 2026-12-10)

| Metric | Value | Note |
|---|---|---|
| `WOO_LIVE_MIN_ORDER_ID` currently on Vercel | `30885` | Set in Wave 3B |
| Woo REST `MAX(order id)` observed this probe | `30665` | API page may not see all HPOS rows; **re-query `MAX(id)` at T-0** before flip |
| Woo REST `MAX(product id)` | `30901` | Variation `#30925` exists under parent `#30795` |

## Strict 6-step cutover (Look-Ahead 4.3)

1. **Read-only pre-check** (done above; re-run on cutover day).
2. **Additive DDL first** (before Vercel code that requires it):
   - Skip `ALTER TYPE … 'clover'` (source is TEXT).
   - Apply `0081_ledger_triage_pre_cutover.sql` on `:5432`.
3. **Deploy Wave 5 with pipeline still `log`**: confirm `ORDER_PIPELINE_MODE=log` (and Clover ledger dry-run/log).
4. **Seed watermarks**: set `WOO_LIVE_CUTOVER_AT_ISO=<now_utc>`; raise `WOO_LIVE_MIN_ORDER_ID` to then-current max Woo order id; confirm prelaunch tombstones.
5. **Canary dry-run**: 1 signed synthetic Clover webhook + Suite G/K; confirm `incoming_webhooks.source='clover'` and QBO dry-run JE balances.
6. **Atomic GO LIVE**: flip `ORDER_PIPELINE_MODE=live`; verify 45-minute QBO token heartbeat + 10-minute Woo pull reconciler first green ticks.

## Env vars to set before Entry-2 Stripe fee posts

- `QBO_MERCHANT_FEES_ACCOUNT_ID` (required for Entry 2)
- `STRIPE_SECRET_KEY` (authoritative `balance_transaction.fee`)
- Optional later: `QBO_SALES_TAX_PAYABLE_ACCOUNT_ID` before switching live Entry 1 to tax-split builder

## Mia / Yardi blockers (not auto-fixed in this PR)

1. Activate 6 Dekton `sku_mappings` rows via `scripts/ops/activate-dekton-sku-mappings.sql` **after Mia approval**.
2. Yardi: orphan variation `#30925` on parent `#30795` (see Part 1 forensics — **do not Hub PUT a guessed price**).
3. Yardi: cancel/trash test order `#30392` (still `processing`).
4. Yardi: `#28049` Star Leg Table still has empty-priced `FIN-OCN-*` variation rows; 28 variable parents still carry `default_attributes`.

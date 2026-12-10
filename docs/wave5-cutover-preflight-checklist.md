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

## PR #13.1 — chaos-delta addendum (code only; HOLD merge, HOLD live flip)

> **Status: HOLD.** Do **not** merge PR #13 / #13.1 and do **not** flip `ORDER_PIPELINE_MODE=live` until Rob signs off on this section. **`0081_ledger_triage_pre_cutover.sql` has NOT been applied** to any database yet — it is still step 2 of the strict 6-step cutover above (direct `:5432`, `IF NOT EXISTS` only). PR #13.1 adds **zero DDL**.

### Single master: `ORDER_PIPELINE_MODE`

- `ORDER_PIPELINE_MODE=live` is now the **only** switch that opens a QBO POST (Woo, Clover and QBO lanes all follow it). `WOO_LEDGER_MODE` / `QBO_LEDGER_MODE` / `CLOVER_LEDGER_MODE` / `LEDGER_PIPELINE_MODE` are still reported on the badge but can no longer open a POST on their own.
- `QBO_LEDGER_KILL_SWITCH=true` closes every QBO POST even while the master is `live`. Woo deposits park in `dlq_events` (`QBO_LEDGER_KILL_SWITCH_PARKED`, saga `IN_PROGRESS`) — retried later, never rolled back.
- Path B Woo admission needs **both** watermarks: `order.id > WOO_LIVE_MIN_ORDER_ID` (floor `30885`) **and** `date_created_gmt >= WOO_LIVE_CUTOVER_AT_ISO`. `QBO_LEDGER_CUTOVER_AT` alone never admits a Woo order (e.g. `#30736` stays triaged).

### New / changed env vars (set in Vercel Production before the flip)

| Var | Required | Notes |
|---|---|---|
| `ORDER_PIPELINE_MODE` | yes | Stays `log` until GO LIVE. Single master (above). |
| `QBO_LEDGER_KILL_SWITCH` | no | `true` = park every QBO POST. Leave unset/`false` for GO LIVE. |
| `WOO_LIVE_CUTOVER_AT_ISO` | yes | UTC ISO instant; unset/invalid admits **no** Woo order (fail-closed). Seed at cutover step 4. |
| `STRIPE_RESTRICTED_READ_KEY` | yes | `rk_live_…` with read-only Charges + PaymentIntents + Balance Transactions. Preferred over `STRIPE_SECRET_KEY`; `sk_test_` / `rk_test_` are hard-rejected while the master is `live`. |
| `QBO_STRIPE_CLEARING_ACCOUNT_ID` | yes | Stripe clearing. Falls back to `QBO_GATEWAY_CLEARING_ACCOUNT_ID` only while unset. |
| `QBO_CLOVER_CLEARING_ACCOUNT_ID` | yes (live Clover) | Must **differ** from the Stripe clearing or live Clover posts fail closed. |
| `CLOVER_ALLOWED_MERCHANT_IDS` | yes | Comma/space list, unioned with `CLOVER_MERCHANT_ID`; empty = no Clover dispatch. |
| `CLOVER_DEPOSIT_TAX_MODE` | no | `defer_to_invoice` (default: 100% to Customer Deposits, tax in memo) or `split_on_receipt` (tax to `QBO_SALES_TAX_PAYABLE_ACCOUNT_ID`). |
| `QBO_TIPS_PAYABLE_ACCOUNT_ID` | yes if tips | A Clover payment with `tipAmount > 0` triages (`accounts_unconfigured`) without it. |
| `QBO_UNDEPOSITED_FUNDS_ACCOUNT_ID` | yes | Woo `bacs` / `cheque` / `cod` deposits debit Undeposited Funds (no Stripe fee leg). |
| `QBO_MERCHANT_FEES_ACCOUNT_ID` | yes | `WOO-FEE-<id>` entries (async `woo/order.settle-stripe-fee`). |
| `GHL_ECOM_CF_ATTRIBUTION`, `GHL_ECOM_CF_COUPON_CODES`, `GHL_ECOM_CF_ASSISTED_BY_REP` | no | Optional GHL E-Commerce Opportunity custom-field ids for the Day-1 stamps. Unset = the stamps still land on the mirror + contact note. |

### Chart of Accounts — Account 236 (read-only probe 2026-12-10)

- Probe: `npx tsx scripts/ops/probe-qbo-account-236-readonly.ts` (GET-only).
- **Result:** Id `236`, Name `Merchant Account Receivable`, **Active=true**, **CurrentBalance=`0`**.
- Recent JournalEntry page (client-filtered for AccountRef `236`) showed **0** hits in the last 20; Deposit `Line` select is unsupported by QBO query language (probe logged that). GeneralLedger `account=236` since 2024-01-01 returned **1** report row (section/header-class; balance still `$0.00`).
- **Recommendation for Rob:** balance is `$0.00` with no recent JE refs observed → **safe to rename/repurpose as `QBO_STRIPE_CLEARING_ACCOUNT_ID=236`** *if* accounting agrees. Still **create a fresh `Clover Clearing` account** in QBO UI (must be ≠ Stripe clearing). If Mia prefers a clean rename history, create both `Stripe Clearing` and `Clover Clearing` fresh and leave 236 alone.

### DocNumbers + idempotency (no action, verify on canary)

- New scheme: `WOO-DEP-<id>`, `WOO-FEE-<id>`, `WOO-RFD-<id>`, `CLV-PMT-<13>`, `CLV-RFD-<13>` (≤ 21 chars). Legacy `WOO-<id>` / `WOO-<id>-FEE` are adopted, never re-posted (advisory lock → `DocNumber IN (...)` → POST with deterministic `requestid`, 6140 adopt).
- Every Woo deposit and Stripe fee `PrivateNote` ends with `[CC-LINEAGE|wooOrderId=…|paymentId=…|source=woocommerce|coupons=…|attr=…]`; Clover entries carry `source=clover|attr=quote:<ref>`.

### Price floor + storefront

- Saga: a non-exempt line with a pre-coupon unit price `< $25` or `< 45%` of min(MSRP, approved sale) is held **before Katana and QBO** as `PRICE_FLOOR_ANOMALY_HOLD` (`dlq_events`, saga `SAGA_FAILED_REQUIRES_MANUAL_INTERVENTION`). Exempt: `ADD-*`, `CANARY-TEST-DO-NOT-BUILD`, `FIN-TST-CANARY-01`.
- Drift canary: purchasable `#626` products / variations priced blank or `< $25` are now **P0 `below_price_floor`** (was P1 `zero_price`) → alerts every hour in `live` canary mode. Fix Yardi's empty-priced `#28049` rows (blocker 4 above) before enabling `STOREFRONT_DRIFT_CANARY_MODE=live`.
- Plugin ZIP **v1.8.7 / `zero-trust-sync-cart-pf25`** (meta `1.8.7-zero-trust`) adds the `'edit'`-context `< $25` purchasable hard-block. **Not uploaded** — production still runs v1.8.6, and the hub-zero-trust shipped-ZIP gate keeps checking the v1.8.6 artifact. Upload v1.8.7 to staging (`ccpatiodev2`) first, confirm the meta tag + a `$10` test variation is not cartable, then production.

### Day-1 attribution (zero-DDL)

- Zone-4 concierge holds now end with `Reference #CC-XXXX.` (last 4 hex of the `ccp-ship-` quote uuid) and write a `portal_audit_log` row (`action_type=shipping_concierge_hold_quoted`, `entity_id=<quoteId>`, System, not undoable). The concierge looks the code up by `summary`; the full quote id disambiguates collisions. An audit write failure is logged (`shipping-concierge-hold-audit-failed`) and never converts the hold into a rate.
- `_wc_order_attribution_*` meta + `coupon_lines[].code` are preserved on `ecommerce_order_mirrors.crm_context.attribution`, a one-time `E-Commerce Attribution (WOO-#…)` contact note, and the optional E-Com opp custom fields.
- 90-day omnichannel tagger: if the buyer had a showroom (non-E-Com pipeline) opportunity created before the order and touched within 90 days, the **contact** gets `omnichannel_showroom_assisted` + `assisted_by_rep:<ghlUserId>` and the mirror records `crm_context.omnichannelAssist`. Showroom opportunities are **read only** — never updated, moved, re-assigned or tagged.

### Before un-holding

- [ ] Account 236 decision recorded (probe above).
- [ ] All env vars in the table set in Vercel Production; `ORDER_PIPELINE_MODE` still `log`.
- [ ] `0081` applied per step 2 (still pending).
- [ ] `npx tsc --noEmit`, `npx vitest run tests/wave5-*.test.ts tests/storefront-drift-canary.test.ts`, and `CI=true node scripts/verify/hub-zero-trust.mjs` green on the merge commit.
- [ ] Rob explicit `GO LIVE` → cutover step 6.

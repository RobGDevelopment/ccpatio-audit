# CC Patio Hub — Operations Runbook

> **Hard Rules:**
> - Schema changes are additive only; never run `drizzle-kit push` against production.
> - Katana is a single live tenant with no sandbox; test with read-only checks or normal business transactions in `log` mode before flipping `live`.
> - Never delete a paid order, a `dlq_events` row, or a posted QBO ledger record. A ledger failure is retried, never rolled back.
> - There is no DLQ redrive UI and no `/api/admin/redrive`; operational clearances use narrow, audited CLIs (`npm run ops:po-bills`, `scripts/audit/*`).
> - Never print, paste, or commit secret values, tokens, customer emails, or phone numbers in logs, runbooks, or reports.

---

## 1. Roles & Escalation

| Role | Owner | Scope |
| :--- | :--- | :--- |
| Technical / Infra / Cutover | Rob | Vercel env flags, deploys, WP plugin uploads, NitroPack purge, Inngest/DLQ triage |
| Pricing & Woo Storefront | Kian | SKU pricing (`aluminum_msrp`, `steel_msrp`, `msrp`), unpriced SKU remediation, reconciliation pack |
| Catalog & Approvals | Mia | Product certification (4/4 readiness), photo/copy sign-off, Dekton/variant reconciliation |
| Accounting (External QBO) | Company Accountant | QBO vendor matching, manual pre-cutover bills, Dec 27–31 FY2026/FY2027 reclassification |

---

## 2. Daily 06:00 MST Sentinel Triage

1. Open `/m/apps` and inspect the **Feeds** and **Sentinel** cards (daily SEO probe runs at 13:00 UTC).
2. Clear hard-block readiness codes first, then `seo_*` warnings.
3. Check open `dlq_events` grouped by `function_id` via `scripts/audit/preflight-qbo-and-integrations-golive.ts`.
4. Inspect the showroom stock badge color on `/showroom/stock` and `/m/apps` (red/stale with `syncError` indicates a failed Katana sync).
5. Review Merchant Center feed diagnostics (`/m/apps` Feeds card) for item count shifts or new `shipping_*` / price-floor warnings.
6. Record one concise ops log line per finding.

---

## 3. Storefront Cutover (NitroPack-Only, Plugin v1.8.23) & Verification

1. **Pre-upload syntax check:** Extract `ccpatio-hub-shipping.php` from `output/wp-cutover/ccpatio-hub-shipping-v1.8.23.zip` to a temporary directory and run `php -l` (`No syntax errors`).
2. **Upload & Switches:** In WP Admin -> Plugins -> Add New -> Upload `ccpatio-hub-shipping-v1.8.23.zip` -> Replace current. Under **WooCommerce -> CC Patio Hub Sync**, enable:
   - **Hub Product Structured Data (JSON-LD)** (`ccpatio_hub_jsonld_live`)
   - **Serve /llms.txt from the Hub** (`ccpatio_hub_llms_proxy`)
3. **Cache Purge:** Run **NitroPack -> Purge Cache (All Pages)**.
4. **Live Verification (GET-only):**
   ```powershell
   npx dotenv -e .env.local -- npx tsx scripts/audit/verify-live-v1823.ts --bust=1823
   npx dotenv -e .env.local -- npx tsx scripts/audit/verify-live-v1823.ts
   ```
   - Expect 12/12 PASS on `--bust=1823` first, then 12/12 PASS on the canonical URL.
   - If `/llms.txt` still serves Rank Math after cache expiry, disable Rank Math -> General Settings -> Others -> **LLMs Txt**, save **Settings -> Permalinks**, purge NitroPack, and re-run the verifier.
5. **SASWP Cleanup:** In Schema & Structured Data for WP (SASWP) -> Schema Types, disable **Product** and **WooCommerce Product** (keep Organization only if non-duplicating). Validate Bravada Sofa and Laylo Lounger PDPs in Google Rich Results Test.
6. **Merchant Center:** Configure scheduled fetch for `https://hub.ccpatio.com/api/feeds/google-merchant.xml` daily at `05:00 America/Phoenix` (requires `ALL_EO_MODE=live`).

---

## 4. Pull & Sync Pre-Check & Collection Promotion

### Pull & Sync Pre-Check
1. Confirm reconciliation pack Section C (`later` divergent products) has 0 open decisions.
2. Harvest any one-off WordPress edits first so Hub stays authoritative.
3. Confirm `CATALOG_PUBLISH_MODE=live`, `WOO_CATALOG_PUBLISH_MODE=live`, and `QA_EGRESS_BLOCK` is unset.
4. Run Pull & Sync outside `21:00–07:00 MST`.
5. Re-run `scripts/audit/verify-live-v1823.ts` afterwards.

### Collection Promotion
1. Mia certifies the product 4/4 in Master Catalog.
2. Kian sets canonical prices; confirm hero photo, net dimensions, and crate dimensions are populated.
3. Push **one** canary SKU via Sync Family / `pushSkuToWoo` and verify `channel_sync` flips to `success` with lead-time meta stamped.
4. Confirm Merchant feed count updates only by expected SKUs.
5. Push remaining SKUs in batches of 5 or fewer.

### Lead-Time Updates
1. Open **Lead-Time Studio** in Master Catalog -> select collection/vendor scope -> Save -> Sync.
2. Spot-check one affected PDP for updated badge and meta.

---

## 5. Shipping, FedEx LTL & Factory Will Call

- **Active Woo Checkout Methods (v1.6.0+):**
  - **FedEx LTL Curbside** (`ccpatio_fedex_ltl_curbside`): live quote from `POST https://hub.ccpatio.com/api/shipping/quote` (zone matrix fallback if carrier unreachable), **taxable**.
  - **Will Call — Factory Phoenix, Arizona (85043)** (`ccpatio_willcall_factory_phoenix`): **$0**, **tax-exempt**.
  - Scottsdale and Solana Beach showroom pickup options are retired from checkout (kept only for historical order recognition).
- **Origin & Auth:** Origin ZIP `85043`. Plugin sends `X-CCPatio-Shipping-Secret` (`WOO_SHIPPING_QUOTE_SECRET`) and strips city/state so Hub resolves place from ZIP5.
- **Emergency Fallback ($395):** Indicates the plugin could not reach a valid Hub quote (401 auth, network timeout, or incomplete ZIP). Verify plugin version, Hub URL, secret, and product freight dimensions.

---

## 6. Katana Shop Floor & QBO Accounting Operations

### Katana Golden Rules
1. **Never manually create Sales Orders in Katana.** Sales Orders (`PA-*`, `GHL-*`, `WOO-*`) are generated by the Hub upon deposit/checkout. `HOLD-*` orders are 14-day reservations and must never be manufactured or delivered.
2. **Never edit Master Product Recipes** on the floor; adjust MO ingredients or record actual usage on the tablet and escalate 3D/BOM defects to MDM Admin.
3. **Every status transition triggers QBO accounting:**
   - PO `Received` -> QBO A/P Vendor Bill (raw materials asset account `319` under `perpetual_raw_materials_319` mode for receipts `>= QBO_BILL_CUTOVER_DATE`).
   - MO `Done` -> Raw materials/WIP capitalized to Finished Goods Asset.
   - SO `Delivered` -> ASC 606 revenue & COGS recognition + Deposit Relief (`DEPOSIT_RELIEF_MODE=live`, `>= DEPOSIT_RELIEF_CUTOVER_DATE`).

### QBO Admin Reconnect (Primary / Company Admin Required)
Intuit OAuth consent requires a QBO **Primary Admin** or **Company Admin**.
1. Open `https://hub.ccpatio.com/mission-control` (`SuperAdmin` or `IT_Admin`).
2. Inspect the **QuickBooks -> Company Connection** card (`Connected` / `Expired` / `Disconnected`, `realm_id`, `expires_at`).
3. Click **Reconnect QuickBooks**, sign in as the QBO Company Admin, select the company, and authorize.
4. Never disconnect **Middleware Integration** inside QBO Settings unless reconnecting immediately in the same session.

### Pre-Cutover Historical PO Bills & DLQ Clearance
- **Bucket 1 (Pre-cutover / unmapped historical PO bills when `QBO_BILL_CUTOVER_DATE=2026-12-27`):**
  With the cutover date set to `2026-12-27`, retrying pre-cutover receipts parks them `pre_cutover` at Gate 1 before QBO I/O. As the accountant enters historical FY2026 bills by hand in QBO, close each Hub row in batches of 10 using dry-run review first:
  ```powershell
  npm run ops:po-bills -- list --vendor-gaps --json
  npm run ops:po-bills -- resolve --id <rowId> --kind entered_by_hand --operator <operator> --note "FY2026 bill entered by hand" --qbo-ref <billId>
  npm run ops:po-bills -- resolve --id <rowId> --kind entered_by_hand --operator <operator> --note "FY2026 bill entered by hand" --qbo-ref <billId> --execute
  ```
  `resolve` verifies the QBO Bill amount (`--allow-amount-difference` only with written accountant reason) and automatically closes the matching `dlq_events` row. Leave `dry_run` status rows untouched if refused by the CLI.
- **Bucket 2 (`RESEND_API_KEY_NOT_CONFIGURED` alerts):** Once `RESEND_API_KEY` is configured and domain-verified, suppress alerts older than 48 h (`status = 'resolved'`) and let `retryUndeliveredAlerts` deliver alerts under 48 h.
- **Bucket 3 (Non-bill DLQ rows / refunded orders):** Verify QBO reversal or saga completion (`saga_runs`) before marking superseded/duplicate. Never replay a paid order.

### Dec 26–31 QBO Burn-In Export SOP (Accountant Worklist)
Run on Dec 29, 30, and 31 to generate the reclassification CSV (`_local_ops/qa/reconciliation/<yyyy-mm-dd>/qbo-burn-in.csv` with columns `source, DocNumber, TxnDate, qbo_id, account_id, amount`):
```powershell
npx dotenv -e .env.local -- npx tsx scripts/audit/preflight-qbo-and-integrations-golive.ts --export-burn-in --from 2026-12-26 --to 2026-12-31
```
Hand over the CSV file directly (never paste financial records into chat).

---

## 7. GHL 4-Stage E-Commerce Concierge Workflows

Pipeline: `E-Commerce Orders` (`giqIsZSikcQwcZ5y1CId`), Location `5N8TZzI6eW96vKo0ffED`.
- `order_paid` -> **New / Processing** (`d2bcc6a0-7426-4d39-bd19-87b00af00f8e`)
- `in_production` -> **In Production / Katana** (`410857c6-da85-472a-90e7-92ae048ea29d`)
- `ready_or_shipped` -> **Ready to Ship / LTL** (`6a26fbe9-ea48-42cd-8064-6dfa237ab1b5`)
- `delivered` -> **Completed / Delivered** (`1d76406f-668f-463c-90e7-4f8504f9fa08`)
- Manual only: **Cancelled / Refunded** (`4697d602-0375-4c88-b16f-c6304a773f02`)

Contact branching tags: `E-Commerce`, `Factory Will Call Phoenix`, `FedEx LTL`, `Trade Partner`, `Needs Attention`. Never enable "Overwrite Contact Fields" in GHL workflow actions.

---

## 8. Credential Rotation & Five-Minute Rollbacks

### Credential Rotation (One Service per Night)
- **WooCommerce:** Rotate key pair in WP -> update via Hub settings screen.
- **GHL / QBO:** Rotate token/secret in provider -> update env var -> reconnect QBO via Mission Control (advisory mutex serializes refresh).
- **Admin Passkey / Session Secrets:** Rotate during low-traffic window and verify `/m` and `/admin` login.

### Five-Minute Rollbacks
- **Plugin:** Upload v1.8.22 rollback zip (`output/wp-cutover/ccpatio-hub-shipping-v1.8.22.zip`) -> Purge NitroPack -> run `verify-live-v1823.ts --bust=1822` -> re-enable SASWP Product schema if needed.
- **Any Environment Switch (PowerShell):**
  ```powershell
  vercel env rm <NAME> production --yes; vercel env add <NAME> production; vercel redeploy <current-production-deployment-url>
  ```
- **Emergency QBO Stop:** Set `QBO_LEDGER_KILL_SWITCH=true` (parks all QBO posts into `dlq_events`).
- **Emergency Catalog Publish Stop:** Set `WOO_CATALOG_PUBLISH_MODE=log`.
- **Bad Deployment:** Promote the previous known-good production deployment in Vercel.
- **Photo Commit Fallback (Last Resort Only):** Set `PHOTO_COMMIT_MODE=direct` (disables server metadata strip on commit).

---

## 9. Switch & Environment Flag Registry

| Variable | Reader (`file:line`) | Safe / Default | Production Target |
| :--- | :--- | :--- | :--- |
| `ORDER_PIPELINE_MODE` | `src/env.ts:24`, `src/server/pipeline/ledger-mode.ts` | `log` | `live` |
| `CATALOG_PUBLISH_MODE` | `src/env.ts:23`, `src/server/ecommerce/publish-guard.ts:41` | `log` | `live` |
| `WOO_CATALOG_PUBLISH_MODE` | `src/env.ts:31`, `src/server/ecommerce/publish-guard.ts` | `log` | `live` |
| `FEDEX_SHIP_PROFILE_BASIS_MODE` | `src/server/ecommerce/build-dims.ts:189` | `legacy_double_pad` | `auto` |
| `WOO_DISPATCH_WRITEBACK_MODE` | `src/server/woocommerce/order-writeback.ts:29` | `off` (QA) / unset (`note_only`) | Per owner D-3 |
| `QBO_BILL_CUTOVER_DATE` | `src/server/katana/po-receipt-ledger.ts:629` | unset (parks all) | `2026-12-27` |
| `LEDGER_COMPANY_TIMEZONE` | `src/env.ts:55`, `src/server/katana/po-receipt-ledger.ts:776` | `America/Phoenix` | `America/Phoenix` |
| `KATANA_PO_BILL_ACCOUNTING_MODE` | `src/server/katana/po-receipt-ledger.ts:699` | `fy2026_vendor_cogs` | `perpetual_raw_materials_319` (after A-2 PASS) |
| `QBO_BILL_LANE_MODE` | `src/server/katana/po-receipt-ledger.ts:617` | `log` | `live` (after canary) |
| `DEPOSIT_RELIEF_CUTOVER_DATE` | `src/server/ledger/deposit-relief-gate.ts:100` | `2027-01-01` | `2026-12-27` |
| `DEPOSIT_RELIEF_MODE` | `src/server/ledger/deposit-relief-gate.ts:75` | `log` | `live` (with `ORDER_PIPELINE_MODE=live`) |
| `ALERT_RETRY_MODE` | `src/inngest/alert-retry.ts:33` | `log` | `live` (after `RESEND_API_KEY` + Bucket 2 suppress) |
| `HUB_FEATURE_GATE_MODE` | `src/server/staff/staff-access.ts:56` | `log` | `enforce` |
| `GHL_STAFF_OFFBOARD_SYNC_MODE` | `src/server/staff/ghl-offboard-policy.ts:20` | `log` | `live` |
| `MOBILE_ORDER_OPS_WRITE_MODE` | `src/server/orders/mobile-order-ops-service.ts:104` | `log` | `live` (with `MOBILE_DELIVERY_PILOT=1`) |
| `QBO_LEDGER_KILL_SWITCH` | `src/server/pipeline/ledger-mode.ts:51` | unset / `false` | unset (`true` = emergency stop) |
| `ALL_EO_MODE` | `src/env.ts`, `src/server/seo/*` | `log` | `live` |
| `ENABLE_STANDALONE_EMAIL_OTP` | `src/server/staff/staff-auth.ts:575` | `false` | `true` (when Resend ready) |
| `REVIEW_SITE_TRUTH_SOURCE` | `src/server/ecommerce/catalog-review-queue.ts` | `harvest` | `snapshot` (Wave 4) |
| `WOO_SITE_TRUTH_SNAPSHOT_MODE` | `src/inngest/woo-site-truth-snapshot.ts` | `off` | `live` (Wave 3) |
| `PUBLIC_IMAGE_EXIF_SWEEP_MODE` | `src/inngest/public-image-exif-sweeper.ts` | `off` | `live` (Wave 3) |
| `PHOTO_COMMIT_MODE` | `src/app/api/assets/commit-upload/route.ts` | strip on commit | strip on commit (`direct` = emergency only) |

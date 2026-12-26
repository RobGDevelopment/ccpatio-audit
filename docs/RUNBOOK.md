# CC Patio Hub — Operations Runbook

> **Binding Authority:** [`FINAL_INTEGRATION_ROADMAP.md`](../FINAL_INTEGRATION_ROADMAP.md), [`GOVERNANCE.md`](../GOVERNANCE.md), and [`MDM_MASTER_BLUEPRINT.md`](./MDM_MASTER_BLUEPRINT.md).

---

## 1. Roles and Escalation

### Ownership Matrix

| Role | Owner | Scope |
| :--- | :--- | :--- |
| Technical / Infra / Cutover | Rob | Vercel env flags, deploys, WP plugin uploads, NitroPack purge, Inngest/DLQ triage, QBO/Katana/Woo connector architecture |
| Pricing & Woo Storefront | Kian | SKU pricing (`aluminum_msrp`, `steel_msrp`, `msrp`), unpriced SKU remediation, reconciliation pack |
| Catalog & Approvals | Mia | Product certification (4/4 readiness), photo/copy sign-off, Dekton/variant reconciliation |
| Accounting (External QBO) | Company Accountant | QBO vendor matching, manual pre-cutover bills, Dec 27–31 FY2026/FY2027 reclassification |

### IT vs. Developer Escalation Matrix

| Situation | Who owns it | Action |
| :--- | :--- | :--- |
| Token expired / `401` / `403` alert email | **IT** | Rotate key (§7), then retry the Inngest run |
| Transient `429` / `502` / `504` on one spoke | **IT** | Wait for vendor recovery and click **Retry** in Inngest or Mission Control |
| SketchUp webhook `401` (bad signature) | **IT** | Align `SKETCHUP_WEBHOOK_SECRET` in Vercel with the SketchUp exporter config |
| SketchUp webhook `400` with Zod validation errors | **CAD / Ops** | Fix the CAD export payload and re-send; no developer required |
| Approve blocked (MSRP required when Woo/Clover enabled) | **Ops** | Enter canonical MSRP in Master Catalog / Quarantine UI |
| Wrong price or SEO copy after approval | **Ops** | Update canonical fields in Master Catalog and trigger explicit sync/republish |
| API schema changed (`400 Bad Request` / malformed payload) | **Developer** | Freeze retries in Active Issues Inbox; update mapper & schema unit tests |
| New database columns, BOM rules, or portal behavior | **Developer** | Additive Drizzle migration + App Router changes |
| Custom DLQ redrive UI request | **Do not build** | Forbidden by governance; use Inngest Retry + audited CLIs |

**Rule of thumb:** If rotating a secret or retrying a safe idempotent run resolves the error, IT owns it. If code in `src/mappers/` or `src/server/` rejects a payload shape, escalate to the system architect (Rob) and stop retrying.

---

## 2. Golden Rules

1. **No DLQ redrive UI:** There is no custom dead-letter redrive interface and no `/api/admin/redrive`. Operational clearances use narrow, audited CLIs (`npm run ops:po-bills`, `scripts/audit/*`) or Inngest Run Retry.
2. **Additive schema only:** Never run `drizzle-kit push` against production. All schema updates ship as forward additive migrations.
3. **Never delete a paid order:** Never delete a paid order, a `dlq_events` row, or a posted QuickBooks Online (QBO) ledger record.
4. **Retry, never roll back:** A partial or failed ledger post is retried idempotently after fixing the underlying cause — never rolled back or deleted.
5. **Single Katana live tenant:** Katana has no sandbox environment. Test with read-only checks or normal business transactions in `log` mode before flipping `live`.
6. **Zero raw secrets or PII in logs and docs:** Never print, paste, or commit secret values, API tokens, customer emails, phone numbers, or raw CRM identifiers into chat, tickets, logs, or runbooks, and never place secrets in `NEXT_PUBLIC_*` environment variables.

---

## 3. Daily 06:00 MST Sentinel Triage

1. Open `/m/apps` and inspect the **Feeds** and **Sentinel** cards. The daily SEO probe cron runs at `13:00` UTC (`06:00 America/Phoenix`, `src/inngest/sentinel-seo-daily.ts:3`, `SENTINEL_SEO_DAILY_CRON` at `:12`).
2. Clear hard-block readiness codes first, then `seo_*` warnings.
3. Check open `dlq_events` grouped by `function_id` via `scripts/audit/preflight-qbo-and-integrations-golive.ts`.
4. Inspect the showroom stock badge color on `/showroom` (Stock tab), `/embed/showroom`, and `/m/apps`:
   - **Green:** Fresh within `195` minutes (`HUB_SYNC_FRESH_MS`, one 180-minute Katana heartbeat cron + 15-minute grace).
   - **Amber:** Missed one cycle (`195–375` minutes); background re-sync is queued automatically.
   - **Red:** Stale (`> 375` minutes) or `syncError` present, indicating a failed Katana sync.
5. Review Google Merchant Center feed diagnostics (`/m/apps` Feeds card) for item count shifts or new `shipping_*` / price-floor warnings.
6. Check `OH_CRAP_ADMIN_EMAIL` for any `system.health.ping` (`06:00` UTC / `23:00` MST prior evening daily token check) `401`/`403` alerts across Katana, WooCommerce, or Clover.
7. Record one concise ops log line per finding.

---

## 4. Pull & Sync Pre-Check

1. Confirm reconciliation pack Section C (`later` divergent products) has **0** open decisions.
2. Harvest any one-off WordPress edits first so the Hub remains authoritative.
3. Confirm `CATALOG_PUBLISH_MODE=live`, `WOO_CATALOG_PUBLISH_MODE=live`, and `QA_EGRESS_BLOCK` is unset.
4. Run Pull & Sync strictly outside `21:00–07:00 MST`.
5. Re-run the live verifier afterwards:
   ```powershell
   npx dotenv -e .env.local -- npx tsx scripts/audit/verify-live-v1823.ts
   ```

---

## 5. Collection Promotion

1. Mia certifies the product **4/4** in Master Catalog.
2. Kian sets canonical prices (`aluminum_msrp`, `steel_msrp`, `msrp`) and verifies hero photo, net dimensions, and crate dimensions are populated.
3. Push **one** canary SKU via Sync Family / `pushSkuToWoo` and verify `channel_sync` flips to `success` with lead-time meta stamped.
4. Confirm Merchant feed item count updates only by the expected SKUs.
5. Push remaining SKUs in batches of **5 or fewer**.

---

## 6. Lead Times

1. Open **Lead-Time Studio** in Master Catalog -> select the collection or vendor scope -> click **Save** -> click **Sync**.
2. Spot-check at least **1** affected PDP on the live storefront for updated badge and meta values.

---

## 7. Credential Rotation (One Service per Night)

Rotate at most **one** integration credential per evening maintenance window. Never paste raw secret values into chat, tickets, or documentation.

- **WooCommerce:** Rotate the REST API key pair (`WOOCOMMERCE_CONSUMER_KEY` + `WOOCOMMERCE_CONSUMER_SECRET`, Read/Write) in WooCommerce -> Settings -> Advanced -> REST API -> update via the Hub settings screen (or Vercel Environment Variables + redeploy), then revoke the old key.
- **GoHighLevel (GHL):** Rotate the GHL token in the provider -> update Vercel env var -> redeploy.
- **QuickBooks Online (QBO):** Rotate `QBO_CLIENT_SECRET` in Intuit Developer -> update Vercel env var -> redeploy -> reconnect QBO via Mission Control (`/mission-control`). Token refreshes are serialized by `pg_advisory_xact_lock` so concurrent jobs cannot race.
- **Katana / Clover / SketchUp / Resend / Inngest / Supabase:**
  - `KATANA_PERSONAL_ACCESS_TOKEN`: Katana -> Settings -> API -> create new token -> update Vercel -> redeploy -> revoke old token.
  - `CLOVER_API_TOKEN` + `CLOVER_MERCHANT_ID`: Clover Dashboard -> issue new token -> update Vercel -> redeploy -> revoke old token.
  - `SKETCHUP_WEBHOOK_SECRET`: Update Vercel and the SketchUp exporter config to the matching random secret -> redeploy.
  - `RESEND_API_KEY` / `INNGEST_EVENT_KEY` / `INNGEST_SIGNING_KEY` / `POSTGRES_URL`: Rotate in provider dashboard -> update Vercel -> redeploy.
- **Admin Passkey & Session Secrets:** Rotate the short admin passkey secret or `PIM_SESSION_SECRET` during a low-traffic window, redeploy Vercel, and verify `/m` and `/admin/quarantine` sign-in.

---

## 8. Five-Minute Rollbacks

- **WordPress Plugin (v1.8.24 -> v1.8.23):**
  1. Upload the previous build (`output/wp-cutover/ccpatio-hub-shipping-v1.8.23.zip`, kept for rollback) in WP Admin -> Plugins -> Add New -> Replace current.
  2. Run **NitroPack -> Purge Cache (All Pages)**.
  3. Run `npx dotenv -e .env.local -- npx tsx scripts/audit/verify-live-v1823.ts --bust=1823` (expect build `1.8.23`). The v1.8.23 frame swatches keep the gold selection tint until the next pick; re-upload v1.8.24 once the cause of the rollback is fixed.
- **WordPress Plugin (v1.8.23 -> v1.8.22):**
  1. Upload the rollback zip (`output/wp-cutover/ccpatio-hub-shipping-v1.8.22-ROLLBACK.zip`) in WP Admin -> Plugins -> Add New -> Replace current.
  2. Run **NitroPack -> Purge Cache (All Pages)**.
  3. Run `npx dotenv -e .env.local -- npx tsx scripts/audit/verify-live-v1823.ts --bust=1822` (expect build `1.8.22`).
  4. Re-enable SASWP Product / WooCommerce Product schema types and Rank Math LLMs Txt if previously disabled.
- **Any Environment Switch (PowerShell 5.1):**
  ```powershell
  vercel env rm <NAME> production --yes; vercel env add <NAME> production; vercel redeploy <current-production-deployment-url>
  ```
- **Bad Vercel Deployment:** Open Vercel Deployments -> select the previous known-good production deployment -> click **Promote to Production**.
- **Emergency QBO Stop:** Set `QBO_LEDGER_KILL_SWITCH=true` (parks all QBO posts into `dlq_events` without dropping orders).
- **Emergency Catalog Publish Stop:** Set `WOO_CATALOG_PUBLISH_MODE=log`.
- **Photo Commit Fallback (Last Resort Only):** Set `PHOTO_COMMIT_MODE=direct` (disables server metadata/EXIF GPS strip on commit; use only if the staged commit pipeline fails).

---

## 9. Switch & Environment Flag Registry

Every reader `file:line` below is verified against `src/` on `main`:

| Variable | Reader (`file:line`) | Safe / Default | Production Target |
| :--- | :--- | :--- | :--- |
| `ORDER_PIPELINE_MODE` | `src/env.ts:24`, `src/server/pipeline/ledger-mode.ts:36,43` | `log` | `live` |
| `CATALOG_PUBLISH_MODE` | `src/env.ts:23`, `src/server/catalog/publish-guard.ts:40` | `log` | `live` |
| `WOO_CATALOG_PUBLISH_MODE` | `src/env.ts:31`, `src/server/catalog/publish-guard.ts:41` | `log` | `live` |
| `FEDEX_SHIP_PROFILE_BASIS_MODE` | `src/server/ecommerce/build-dims.ts:189` | unset = `auto`; rollback = `legacy_double_pad` | `auto` |
| `WOO_DISPATCH_WRITEBACK_MODE` | `src/server/woocommerce/order-writeback.ts:29` | `off` (QA) / unset (`note_only`) | `note_only` or `status_and_note` per owner decision |
| `QBO_BILL_CUTOVER_DATE` | `src/server/katana/po-receipt-ledger.ts:629` | unset (parks all) | `2026-12-27` |
| `LEDGER_COMPANY_TIMEZONE` | `src/env.ts:55`, `src/server/katana/po-receipt-ledger.ts:776` | Required (`America/Phoenix`); unset/invalid = config error (fail-closed) | `America/Phoenix` |
| `KATANA_PO_BILL_ACCOUNTING_MODE` | `src/server/katana/po-receipt-ledger.ts:699` | `fy2026_vendor_cogs` | `perpetual_raw_materials_319` (after A-2 PASS) |
| `QBO_BILL_LANE_MODE` | `src/server/katana/po-receipt-ledger.ts:617` | `log` | `live` (after canary) |
| `DEPOSIT_RELIEF_CUTOVER_DATE` | `src/server/ledger/deposit-relief-gate.ts:105` | `2027-01-01` | `2026-12-27` |
| `DEPOSIT_RELIEF_MODE` | `src/server/ledger/deposit-relief-gate.ts:78` | `log` | `live` (with `ORDER_PIPELINE_MODE=live`) |
| `ALERT_RETRY_MODE` | `src/inngest/alert-retry.ts:36` | `log` | `live` (after `RESEND_API_KEY` + Bucket 2 suppress) |
| `HUB_FEATURE_GATE_MODE` | `src/server/staff/staff-access.ts:56` | `log` | `enforce` |
| `GHL_STAFF_OFFBOARD_SYNC_MODE` | `src/server/staff/ghl-offboard-policy.ts:20` | `log` | `live` |
| `MOBILE_ORDER_OPS_WRITE_MODE` | `src/server/orders/mobile-order-ops-service.ts:104` | `log` | `live` (with `MOBILE_DELIVERY_PILOT=1`) |
| `QBO_LEDGER_KILL_SWITCH` | `src/server/pipeline/ledger-mode.ts:51` | unset / `false` | unset (`true` = emergency stop) |
| `ALL_EO_MODE` | `src/server/seo/all-eo-entity-graph.ts:33` | `log` | `live` |
| `ENABLE_STANDALONE_EMAIL_OTP` | `src/server/staff/staff-auth.ts:575` | `false` / unset | `"1"` (when Resend ready) |
| `REVIEW_SITE_TRUTH_SOURCE` | `src/server/ecommerce/catalog-review-queue.ts:280` | `harvest` | `snapshot` |
| `WOO_SITE_TRUTH_SNAPSHOT_MODE` | `src/inngest/woo-site-truth-snapshot.ts:58` | `off` | `live` |
| `PUBLIC_IMAGE_EXIF_SWEEP_MODE` | `src/inngest/public-image-exif-sweeper.ts:75` | `off` | `live` |
| `PHOTO_COMMIT_MODE` | `src/server/assets/photo-pipeline.ts:79-80` (called from `src/app/showroom/actions.ts:286,333`) | `inline` (strip on commit) | `inline` (`direct` = emergency only) |

---

## 10. Dec 26–31 QBO Burn-In Export SOP (Accountant Worklist)

Run on **Dec 29, Dec 30, and Dec 31** to produce the accountant's reclassification worklist:

```powershell
npx dotenv -e .env.local -- npx tsx scripts/audit/preflight-qbo-and-integrations-golive.ts --export-burn-in --from 2026-12-26 --to 2026-12-31
```

- **Output file:** `_local_ops/qa/reconciliation/<yyyy-mm-dd>/qbo-burn-in.csv`
- **Columns:** `source, DocNumber, TxnDate, qbo_id, account_id, amount`
- **Handoff rule:** Deliver the CSV file directly (file-only handoff; never paste financial records into chat). The accountant reclassifies Dec 27–31 postings between FY2026 and FY2027 inside QBO and returns nothing to the Hub.
- **Burn-in daily cadence (`09:00` and `15:00` MST, Dec 29–31):**
  1. Run preflight with `--json` and inspect open DLQ count by `function_id`.
  2. Review `katana_po_bills` posted vs. parked by receipt date and `deposit_relief_entries` posted vs. held.
  3. Run the burn-in export above.
  4. **Stop rules:** If any `wrong_relief_account` alert fires or a Bill posts to an account other than the verified A-2 asset account ID, set `QBO_BILL_LANE_MODE=log` and/or `DEPOSIT_RELIEF_MODE=log` immediately, fix the configuration, and replay after verification. If a QBO token failure occurs, wait for the advisory lock mutex — never force a concurrent refresh.
  5. **Code freeze:** Thu Dec 31 at `15:00` MST.

---

## 11. Consolidated Operational Procedures & Folded Runbooks

### Storefront Cutover (NitroPack-Only, Plugin v1.8.23), SASWP & `/llms.txt`

The storefront cutover uses **NitroPack only** (there are no edge-dashboard purge or redirect steps).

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
   - Expect `12/12 PASS` on `--bust=1823` first, then `12/12 PASS` on the canonical URL.
   - If `/llms.txt` still serves Rank Math after cache expiry, wait 10 minutes and re-run once; if still stale, disable **Rank Math -> General Settings -> Others -> LLMs Txt**, save **Settings -> Permalinks**, purge NitroPack, and re-run both verifier modes.
5. **SASWP Cleanup:** In Schema & Structured Data for WP (SASWP) -> Schema Types, disable **Product** and **WooCommerce Product** (keep Organization only if non-duplicating; do not update SASWP during cutover). Validate Bravada Sofa and Laylo Lounger PDPs in Google Rich Results Test (expect valid `ProductGroup`/`Product` with `Offer` and shipping/delivery time, 0 errors).
6. **Merchant Center:** Configure scheduled fetch for `https://hub.ccpatio.com/api/feeds/google-merchant.xml` daily at `05:00 America/Phoenix` (requires `ALL_EO_MODE=live`).
7. **WP-Cron & Action Scheduler Check:** In WooCommerce -> Status -> Scheduled Actions -> Past-due, confirm `0` actions older than `15` minutes and confirm `DISABLE_WP_CRON = true` under Site Health -> Info -> Constants (do not GET `wp-cron.php`).

### Plugin Release Gate (required after every plugin upload)

Required after every plugin upload, from v1.8.24 on, after the NitroPack purge and before the storefront is treated as live. GET-only, no credentials:

```powershell
npx tsx scripts/audit/verify-live-v1824.ts --bust=1824
npx tsx scripts/audit/verify-live-v1824.ts
```

- **Plugin build:** the Bravada Sofa PDP must carry `x-ccpatio-hub-build` `1.8.24-*`.
- **Frame swatch highlight:** the verifier selects the size, clicks every rendered powder-coat frame swatch (the count is printed; at least 6, with Black, Bone, Gray, Beige, Bronze and White present) and, one second after each pick, requires Frame emissive `#000000`, `highlightedMaterials` empty and a canvas yellow share under 1.5%. Every row of the per-swatch table must read `PASS`; any `FAIL` exits non-zero. On a `FAIL`, roll back per §8.
- **PrimeView fingerprint:** SHA-256 of the 3D Variation Viewer `viewer.js` and `frontend.js` must match the pinned values. A mismatch means PrimeView was updated: re-run `npx vitest run tests/w3d-highlight-clear-contract.test.ts` and the swatch check above before trusting the storefront, then update the pins in `scripts/audit/verify-live-v1824.ts`. `--fingerprints-only` re-checks just the two scripts (for example after a PrimeView update with no plugin upload).

### Pre-Cutover Historical PO Bills & DLQ Clearance

- **Bucket 1 (Pre-cutover / historical PO bills replaced by `entered_by_hand`):**
  With `QBO_BILL_CUTOVER_DATE=2026-12-27`, retrying any pre-cutover receipt parks it `pre_cutover` at Gate 1 before QBO I/O. As the accountant enters historical FY2026 bills by hand in QBO, close each Hub row in batches of 10 using dry-run review first:
  ```powershell
  npm run ops:po-bills -- list --vendor-gaps --json
  npm run ops:po-bills -- resolve --id <rowId> --kind entered_by_hand --operator <operator> --note "FY2026 bill entered by hand" --qbo-ref <billId>
  npm run ops:po-bills -- resolve --id <rowId> --kind entered_by_hand --operator <operator> --note "FY2026 bill entered by hand" --qbo-ref <billId> --execute
  ```
  `resolve` verifies the QBO Bill amount (`--allow-amount-difference` only with written accountant reason) and automatically closes the matching `dlq_events` row by `parked_run_id`. Leave `dry_run` status rows untouched if refused by the CLI.
- **Bucket 2 (`RESEND_API_KEY_NOT_CONFIGURED` alerts):** Once `RESEND_API_KEY` is configured and domain-verified, suppress alerts older than 48 h (`status = 'resolved'`) and let `retryUndeliveredAlerts` deliver alerts under 48 h (`ALERT_RETRY_MODE=live`).
- **Bucket 3 (Non-bill DLQ rows / refunded orders):** Verify QBO reversal or saga completion (`saga_runs`) before marking superseded/duplicate. Never replay a paid order.

### QBO Admin Reconnect Handoff (Primary / Company Admin Required)

Intuit OAuth consent requires a QBO **Primary Admin** or **Company Admin**:

1. Open `https://hub.ccpatio.com/mission-control` (`SuperAdmin` or `IT_Admin`).
2. Inspect the **QuickBooks -> Company Connection** card (`Connected` / `Expired` / `Disconnected`, `realm_id`, `expires_at`).
3. Click **Reconnect QuickBooks**, sign in as the QBO Company Admin, select the company, and authorize.
4. Never disconnect **Middleware Integration** inside QBO Settings unless reconnecting immediately in the same session.

### Shipping, FedEx LTL & Factory Will Call

- **Active Woo Checkout Methods (v1.6.0+):**
  - **FedEx LTL Curbside** (`ccpatio_fedex_ltl_curbside`): live quote from `POST https://hub.ccpatio.com/api/shipping/quote` (zone matrix fallback if carrier unreachable), **taxable**.
  - **Will Call — Factory Phoenix, Arizona (85043)** (`ccpatio_willcall_factory_phoenix`): **$0**, **tax-exempt**.
  - Scottsdale and Solana Beach showroom pickup options are retired from checkout (kept only for historical order recognition).
- **Origin & Auth:** Origin ZIP `85043`. Plugin sends `X-CCPatio-Shipping-Secret` (`WOO_SHIPPING_QUOTE_SECRET`) and strips city/state so Hub resolves place from ZIP5.
- **Emergency Fallback (`$395`):** Indicates the plugin could not reach a valid Hub quote (`401` auth, network timeout, or incomplete ZIP). Verify plugin version, Hub URL, secret, and product freight dimensions.

### Katana Shop Floor SOP, Labor Rates & Targeted Purge

#### Katana Golden Rules
1. **Never manually create Sales Orders in Katana.** Sales Orders (`PA-*`, `GHL-*`, `WOO-*`) are created by the Hub upon deposit/checkout. `HOLD-*` orders are 14-day reservations and must never be manufactured or delivered.
2. **Never edit Master Product Recipes** on the floor; adjust MO ingredients or record actual usage on the tablet and escalate 3D/BOM defects to MDM Admin.
3. **Every status transition triggers QBO accounting:**
   - PO `Received` -> QBO A/P Vendor Bill (raw materials asset account `319` under `perpetual_raw_materials_319` mode for receipts `>= QBO_BILL_CUTOVER_DATE`).
   - MO `Done` -> Raw materials/WIP capitalized to Finished Goods Asset.
   - SO `Delivered` -> ASC 606 revenue & COGS recognition + Deposit Relief (`DEPOSIT_RELIEF_MODE=live`, `>= DEPOSIT_RELIEF_CUTOVER_DATE`).

#### Katana Labor Rates (Job Costing)
Katana COGS formula: **(Setup Time + Run Time) × Resource Hourly Rate**. Rates are maintained in **Katana -> Settings -> Resources** across the 10 locked physical resource cells (do not invent new cell names):
`FAB POD A`, `Sandblasting`, `Powder Coating Booth`, `Curing Oven`, `Quality Control`, `Assembly & Packaging`, `Fabric Cutting`, `Fabric Sewing`, `Cushion Stuffing`, `Dekton Fabrication`.
Shop Floor **Start/Stop** on the tablet overrides baseline estimates with actual times for live job cost.

#### Targeted Katana Purge (Preserve Legacy BOMs)
- **Protect list (never delete, never rewrite recipes):** `BRA-*` (Bravada), `OCE-*` / `OCN-*` (Ocean), `BRO-*` (Legacy Katana), `DBT-*` (Daybeds), and any `D-*` Dekton slabs consumed by protected parents. Do not bulk-wipe `FIN-*` / `SA-*` finished goods.
- **Scripts (review dry-run CSV under `tmp/` before mutating):**
  ```powershell
  npm run katana:purge:targeted
  npm run katana:purge:targeted:txns
  npm run katana:purge:targeted:products
  ```
- In `/admin/dictionary`, ensure metals, powders, and Dekton (`RM-MET-*`, `RM-PWD-*`, `RM-DKT-*`) have **Type** = `raw_material` so publishes map to Katana **Materials**.

### GHL 4-Stage E-Commerce Concierge Workflows

Pipeline: `E-Commerce Orders` (location `GHL_LOCATION_ID`, stage mappings resolved via `src/server/ghl/ecom-order-upsert.ts`).

- `order_paid` -> **New / Processing**
- `in_production` -> **In Production / Katana**
- `ready_or_shipped` -> **Ready to Ship / LTL**
- `delivered` -> **Completed / Delivered**
- Manual only: **Cancelled / Refunded**

Contact branching tags: `E-Commerce`, `Factory Will Call Phoenix`, `FedEx LTL`, `Trade Partner`, `Needs Attention`. Never enable "Overwrite Contact Fields" in GHL workflow actions. Legacy `/api/webhooks/ghl` remains `410` (do not re-register `syncGhlOpportunity`).

### Mission Control Dashboard, Traffic Lights & Key Manager

1. **Traffic Light Status Board** (WordPress, Katana, WooCommerce, Clover):
   - **Green (System Healthy):** Online, credentials valid, communicating normally; no action required.
   - **Yellow (Degraded/Congested):** Slow or transient errors; Hub automatically holds and retries tasks.
   - **Orange (Offline/Unreachable):** Partner system offline or in maintenance; wait for vendor recovery.
   - **Red (Connection Lost / Credential Expired):** API key or password expired/revoked; rotate via Connection Manager (§7) or Inngest after verifying live handshake.
2. **Connection Manager Key Rotation:**
   - Generate the new key in the external partner portal -> open Mission Control **Connection Manager** -> select the system -> paste the new key -> click **Test Connection** (live handshake required; never skip) -> once green, click **Save Key** to persist encrypted credentials.
3. **Active Issues Inbox & Inngest Retry:**
   - Read the plain-English **Reason** column (or Inngest Cloud run error on `publish-approved-product` / `system.health.ping`), resolve the root cause first (rotate expired credentials or wait out `429`/`5xx`), then click **Retry**.
   - Retry is safe and idempotent: spokes with `channel_sync` status `success` no-op on retry, and `publish-approved-product` enforces single-flight concurrency per `globalSku`.
4. **Hub Operator Playbooks & Health Clarity:**
   Catalog and Sync operators use the one-screen playbooks below (cross-linked from Training Hub -> **Hub Operator Playbooks** and Sync & Health Help):

   | Playbook | Doc |
   | :--- | :--- |
   | Add a product | `#11-operator-playbooks` (below) |
   | Upload 3D models | [`docs/sop/ADD_3D_MODEL.md`](./sop/ADD_3D_MODEL.md) |
   | Run a test order | [`docs/sop/TEST_ORDER_PLAYBOOK.md`](./sop/TEST_ORDER_PLAYBOOK.md) |
   | Handle a failed sync | [`docs/sop/FAILED_SYNC_PLAYBOOK.md`](./sop/FAILED_SYNC_PLAYBOOK.md) |
   | Environment badge & pre-flight | [`docs/sop/ENV_AND_PREFLIGHT.md`](./sop/ENV_AND_PREFLIGHT.md) |
   | Naming / schema standards | `#10-naming--schema-standards` (below) |

   **Status badge wording (do not conflate):**

   | You see | It means | It does **not** mean |
   | :--- | :--- | :--- |
   | `Woo · not configured` | No Woo host configured on the Hub | A ledger lane in `log` mode |
   | `Woo ledger · log` / `QBO ledger · live` | Explicit lane mode (unset -> `log`) | Missing credentials / "Not configured" |
   | Stack / Woo probe `HTTP 500` or `Probe Failed` | Live stack probe returned an error | Environment simply not wired |
   | `Connected · {host}` | Probe succeeded | Permission to flip modes |

   Pre-flight before every bulk sync, staging push, or live order replay. Paid orders are never deleted; ledger failures retry.

### Data Governance & Useful Ops URLs

- **Hub tables (`sku_mappings`, `product_bom`, `product_intake`, `channel_sync`, etc.):** Accessed server-side via `POSTGRES_URL` (Drizzle). Keep RLS enabled on exposed Supabase schemas, do not expose Hub tables on public PostgREST Data API for broad client access, and keep the Supabase service-role key strictly server-side.
- **Useful ops paths:** `/admin/quarantine`, `/admin/dictionary`, `/m/apps`, `/mission-control`, `/showroom` (Stock tab), `/embed/showroom`, `/api/health` (`{ status, db, inngest }`, zero secrets).

---

## 10. Naming & schema standards

Use these conventions for every new product. Vitest locks them in `tests/intake-naming.test.ts`.

### SKU mint patterns

| Prefix | Use | Example |
| :--- | :--- | :--- |
| `FIN-*` | Finished / storefront goods (Hub mint) | `FIN-FLY-LEF-ARM-SOF` |
| `FAB-*` | Fabric / cushion swatches | `FAB-CAB-CLA` |
| `PWD-*` | Powder coat finishes | `PWD-FANUC-GRAY` |
| `DEC-*` / Dekton roster | Tabletop stone swatches | roster `dekton` category |
| `JOB-{CLIENT}-{ITEM}(-Vn)` | Client / factory intake SKUs | `JOB-SMITH-CHAIR-V2` |
| `RM-*` / `SA-*` / `3P-*` | Raw materials / sub-assemblies / third-party | raw & intermediate items |

Reserved mint collisions: never mint finished goods under `RM-`, `PWD-`, `FAB-`, `ASM-`, `SA-`. Do not invent SKUs colliding with unmanaged legacy Katana codes (`BRA-*`).

### Finish / swatch fields

| Surface | Hub category | Manifest key | Must not appear as |
| :--- | :--- | :--- | :--- |
| Cushion fabric | `fabric` | `fabric_sku` + `acf_fabric_swatches_json` | powder / Dekton copy |
| Frame powder | `powder` | `powder_sku` + `acf_powder_swatches_json` | fabric material type |
| Tabletop stone | `dekton` | `dekton_sku` + `acf_dekton_swatches_json` | fabric / powder labels |

`filterSwatchesBySurfaceProfile` keeps profiles honest (for example, Frame-only products do not ship fabric JSON).

### 3D asset field map (`ecommerce_listings`)

| Field | Meaning |
| :--- | :--- |
| `model_3d_glb_url` | Source GLB (Hub + Android) |
| `model_3d_usdz_url` | Paired USDZ (iOS Quick Look) |
| `model_3d_poster_url` | Still / poster |
| `model_3d_material_slots` | Four slots: Frame Powder Coat, Cushion Fabric, Tabletop Stone (Dekton), Accent / Welt |

Viewer: `/viewer/3d/[sku]` — orbit, scroll zoom, **R** resets framing.

### Woo meta keys (W3D viewer & ACF swatch manifests)

| Meta key | Role |
| :--- | :--- |
| `_w3d_enabled` | Plugin on/off |
| `_w3d_model_url` | Model URL |
| `_w3d_model_type` | Format hint |
| `_w3d_frame_material` | Frame mesh / material name |
| `_w3d_swatch_material` | Cushion / fabric binding |
| `_w3d_pillow_material` | Accent / welt binding |

Storefront ACF manifests: `acf_fabric_swatches_json`, `acf_powder_swatches_json`, `acf_dekton_swatches_json`.

---

## 11. Operator Playbooks

Cross-linked from **Training Hub** (`TrainingHub` -> Hub Operator Playbooks) and **Sync & Health** Help. Prefer the dedicated SOP when one exists.

### Add a product

1. Open **Catalog & Swatches** (not Sync & Health).
2. Create / mint a `FIN-*` (or add Size / Arm / Left / Right variation on an existing family).
3. Fill MSRP, display dims, story, and surface profile.
4. Attach fabric / powder / Dekton swatches only for categories that match the surface profile.
5. Optional: upload 3D (see below) before promote.
6. Promote to Live E-Commerce only after pre-flight — Hub never auto-publishes from CAD.

### Upload 3D models

-> Full guide: [`docs/sop/ADD_3D_MODEL.md`](./sop/ADD_3D_MODEL.md)

Short path: product row -> **+ Stage Media / 3D** -> drop `.glb` -> confirm four material slots -> **Preview 3D / AR**. Press **R** (or Reset view) if zoom drifts into a wall/plane.

### Run a test order

-> [`docs/sop/TEST_ORDER_PLAYBOOK.md`](./sop/TEST_ORDER_PLAYBOOK.md)

Confirm the environment badge (Hub / Woo Staging|Production / ledger `log`|`live`) before checkout. Leave ledgers on **`log`** unless cutover is authorized.

### Handle a failed sync

-> [`docs/sop/FAILED_SYNC_PLAYBOOK.md`](./sop/FAILED_SYNC_PLAYBOOK.md)

Read the Order · Ledger strip -> fix the cause -> pre-flight replay. **Retries do not create duplicates. Paid orders are never deleted.** There is no `/api/admin/redrive`.

### Environment badge & pre-flight checklist

-> [`docs/sop/ENV_AND_PREFLIGHT.md`](./sop/ENV_AND_PREFLIGHT.md)

| Chip / state | Means |
| :--- | :--- |
| `Woo · not configured` | No Woo host in env — **not** a ledger mode |
| `Woo ledger · log` / `live` | Configured lane mode (fail-closed unset -> `log`) |
| Stack pill `Probe Failed` / `HTTP 500` | Live probe error — **not** "Not configured" |
| Pre-flight modal | Counts, sample SKUs/orders, destinations, idempotency + rollback notes |

Never flip `DOWNSTREAM_MUTATIONS` or `*_LEDGER_MODE` from the UI.

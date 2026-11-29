# BUILD PLAN — `qbo-permanent-fix-zero-touch-katana-and-prelaunch-p0s` (Strike L)

**Base Commit:** `95f1720`  
**Phase Lock:** `.cursor/phase.lock` (`qbo-permanent-fix-zero-touch-katana-and-prelaunch-p0s`)  
**Guardrails:**
- Stay strictly inside `.cursor/phase.lock` `allowed_files` (`.cursor/phase.lock`, `.cursor/session-stamp.json`, `.cursor/aar.json`, `BUILD_PLAN.md`, `scripts/`, `src/`, `tests/`).
- Do NOT edit `.env*` or `package.json`. Zero `DROP`/`TRUNCATE` SQL.
- Windows Node v24.15.0 `UV_HANDLE_CLOSING` rule: CLI scripts always terminate with `await closeDb(); process.exitCode = code; setTimeout(() => process.exit(code), 150);`.
- Write `.cursor/*.json` via Node `fs.writeFileSync(path, json + "\n", "utf8")` (no UTF-8 BOM).
- Never introduce `.toFixed(...)` other than `.toFixed(2)` in gateway paths (`api/`, `checkout/`).

---

## Workstream 1 (P0): QuickBooks Online Permanent Fix, Woo -> QBO Ledger Leg & Clover `P:` Fix
1. **Credential Sanitization, Mutex Auto-Refresh, `?minorversion=75`, Popup Callback & 45m Keep-Alive:**
   - Sanitize `QBO_CLIENT_ID`, `QBO_CLIENT_SECRET`, `QBO_OAUTH_REDIRECT_URI` (and QBO account/realm env vars) via `stripEnvQuotes` across `src/server/integrations/qbo/{oauth,client,token-refresh,live-token-probe}.ts` and `src/app/api/auth/qbo/{connect,callback}/route.ts`.
   - Enforce `pg_advisory_xact_lock` + `FOR UPDATE` row locking on `qbo_auth_tokens` in `token-refresh.ts` and mutex-guarded OAuth callback token persistence so concurrent invocations never clobber rotated Intuit `refresh_token`s.
   - Update `src/server/mission-control/qbo-connection.ts` so `hasRefreshToken` never reports `"Expired"` solely due to access-token TTL passing `expires_at`; auto-refresh transparently on status/probe read when needed.
   - Append `?minorversion=75` to `CompanyInfo` probe in `src/server/integrations/qbo/live-token-probe.ts`.
   - Register durable Inngest cron `qbo-token-keepalive` (`*/45 * * * *`) in `src/inngest/` + `src/app/api/inngest/route.ts` to proactively refresh `qbo_auth_tokens` when `expires_at` is within 20 minutes.
   - Update `src/server/integrations/qbo/oauth-callback-html.ts` so `Return to Control Center` posts `{ type: "ccpatio:qbo-oauth-complete" }` to `window.opener` and calls `window.close()`, falling back to href navigation only when `!window.opener`.
2. **Chart-of-Accounts Auto-Discovery + Woo -> QBO Step 8 Ledger Leg (`ledger-leg.ts` & `woo-order.ts`):**
   - Pass full `order` payload (totals, TaxJar tax, shipping, line items, billing/customer, `transaction_id`, `date_paid`) from `src/inngest/woo-order.ts` into `runWooOrderLedgerLeg` / `runWooLedgerLeg`.
   - Implement Step 8 in `src/server/woocommerce/ledger-leg.ts` (backed by QBO Chart-of-Accounts clearing/deposit account auto-resolution + customer resolution + idempotent `DocNumber = WOO-<order.id>` Customer Deposit JournalEntry / receipt posting + `pos_receipts` persistence).
   - Defense-in-depth: any QBO accounting/auth/config error queues cleanly into `ledger_triage` and NEVER fails or rolls back the Katana SO/MO saga.
3. **Clover `P:` Prefix & Woo Gateway Deduplication (`src/inngest/clover-sync.ts`):**
   - Pass `barePaymentId` (stripped of `P:`) to `fetchCloverOrder()`.
   - Detect WooCommerce gateway payments or orders without mapped POS `clover_item_id` walk-in items and skip/acknowledge cleanly (`status = 'ignored'`) instead of throwing to DLQ.
4. **Live QBO Verification in `scripts/ops/remediate-prelaunch-master.ts`:**
   - Refresh live `qbo_auth_tokens` (`realm_id = 9341457777873239`), query `CompanyInfo?minorversion=75` + Chart of Accounts (`Undeposited Funds` / `Payments to Deposit` / `Customer Deposits`), and print verification results.

---

## Workstream 2 (P0): 100% Autonomous Zero-Touch Katana Sync
1. **Durable 15m Heartbeat (`katana-autonomous-heartbeat`, `*/15 * * * *`) + `"ccpatio/katana.sync.requested"`:**
   - Register in `src/app/api/inngest/route.ts` / `src/inngest/functions.ts` with `concurrency: { limit: 1 }` (+ tenant concurrency safety). Refreshes `katana_showroom_snapshot` every 15m and flushes staged Katana name alignments when `DOWNSTREAM_MUTATIONS === "true"`.
2. **Self-Healing Sync Lock (`180_000ms`) & Wall-Clock Token Bucket Math (`60` capacity):**
   - Auto-expire stale `syncing` / showroom sync locks older than 3 minutes (`180_000ms`) in `katana_sync_meta` & `rate_limit_buckets` (`showroom-snapshot.ts`).
   - Update rate-limit bucket effective token math (`min(60, storedTokens + elapsedMs * refillPerMs)`) on acquire and Stack Health reporting (`tokens=60.00` after 60s idle), and set `Healthy` freshness threshold to `45` minutes (`HUB_SYNC_FRESH_MS = 45 * 60 * 1000`).
   - Update `/api/webhooks/katana/route.ts` to emit `"ccpatio/katana.sync.requested"` / refresh stock on Katana order & inventory events.

---

## Workstream 3 (P0): Catalog, BOM, Swatch, Variation & Shipping Blockers (`P0-1`, `P0-2`, `P0-3`, `P0-5`, `P0-6`)
1. **`P0-1` + `PWD-WHITE` + Throw Pillow MO Fabric Swap:**
   - Set `attributes.web_sellable = true` on all 32 canonical finishes in live DB and update `isWebSellable()` in `sku-resolver.ts` to accept `isEcommerce32FinishSku(sku)`.
   - Rebind `PWD-WHITE` in `sku_mappings` to the true White Powder Katana variant (never `42049892` Wild Rice Powder).
   - Verify/link `FIN-SQB-MIS-21X21` Katana variant and update throw-pillow add-on lines in `sku-resolver.ts` so `RM-FAB-GENERIC` swaps (`mode: "swap"`) to the parent's selected `FAB-*` fabric on the MO!
2. **`P0-2` — 9 Split Make SKUs & 22 Dekton Table BOMs:**
   - Backfill `product_bom` recipes from unsuffixed parent SKUs onto the 9 Mia-approved split Make SKUs.
   - Ensure `RM-DKT-GENERIC-SLAB` BOM slot rows exist across all 22 Mia-approved Dekton tables.
3. **`P0-3` & `P0-5` — Swatches, Global Variation Attribute IDs, Gallery Preservation, `surface_profile` Swatch Filtering & Plugin `v1.5.0`:**
   - Map all 32 canonical finish display names in `finish-keys.ts`, fix `EMBEDDED_FINISH_SKU_RE` so decimal slab suffixes (`STN-DKT-AUR1.2`) never truncate, and deduplicate matching canonical SKUs in `line-specs.ts` when APF label + `_ccpatio_*_sku` agree.
   - Update `woo-catalog-sync.ts` & `actions.ts`: include global attribute `id`s on variation `attributes` (`pa_size` / `pa_select-size`, `pa_select-facing`, `pa_select-configuration`), split existing vs new variations into `update` vs `create` with per-item batch error checking, preserve multi-image WP galleries when Hub only has 1 thumbnail, and filter `acf_*_swatches_json` strictly by `surface_profile`.
   - Upgrade `woo-shipping-plugin-zip.ts` and UI labels to **`v1.5.0`**: prevent `"White"`/`"Black"` powder coat from substring-matching `"Canvas White"`/`"Canvas Black"` fabric, raise `timeout_sec` default from `6` to `12`, fix `wc_attribute_taxonomy_name_by_id($size_id)` in `Pull & Sync`, and write `surface_profile`-filtered `acf_*_swatches_json`.
4. **`P0-6` — Storefront Add-On Shipping Profiles, Oversize Crate Co-Stacking, Umbrella Crates & `SHOWROOM PICKUP` Notes:**
   - Seed `catalog_ship_profiles` for the 6 storefront add-ons; ensure `ADD-QDR-COR` (`0 lb` foam upgrade), `ADD-PRO-COV`, and throw pillows ride inside furniture shipments (`0` extra LTL pallets, zero phantom `90 lb` crates).
   - Prevent `>90"` crates from co-stacking on shared LTL skids in `woo-checkout-quote.ts`, fix `FIN-MLN-UMB` / `FIN-CAN-UMB` closed-box crate dimensions, and stamp `SHOWROOM PICKUP` onto Katana SO `additional_info` / shipping notes when a `$0` Scottsdale or Solana Beach pickup rate is selected.

---

## Workstream 4 (P0): Cutover Safety (`ccpatiodev` -> `ccpatio.com`) & Auth / Kill-Switch Hardening (`P0-7`, `P0-8`)
1. **`P0-7` — Host-Switch Auto-Reset, Namespaced Paid Baseline & Webhook Source Guard:**
   - In `saveWooCredentialsToDb()` (`woo-credentials-store.ts`), detect normalized hostname changes and reset `sku_mappings.woo_product_id = NULL` + clear `channel_sync` (`target = 'woocommerce'`).
   - Namespace `paid-baseline.ts` keys as `woo-paid-baseline:<host>:<orderId>` and validate `x-wc-webhook-source` in `/api/webhooks/woocommerce/route.ts` against the active connected store hostname.
   - Replace hardcoded `ccpatiodev2.primeview.com` display strings in `EcommerceCertificationPortal.tsx` and `PartnerHandoffClient.tsx` with the active connected store host.
2. **`P0-8` — Server Action Auth & Fail-Closed Partner Kill-Switch:**
   - Enforce `resolvePortalSession` / internal operator auth across `updateProductMSRP`, `toggleWebVisibility`, `mintProductFromQuarantine`, `getEcommerceRoster` (redacting cost/vendor fields for partner sessions), `updateListingUrl`, `updateListingLegacySku`, `mintHubSkuFromGap`, `updateListingInDrawer`, `createNewProduct`, `/embed/training/page.tsx`, and restrict `saveWooConnectionConfigAction` to internal operators (`!isPartner`).
   - Enforce `partner_portal_policy.enabled` (fail-closed!) across `portal-route-auth.ts`, `partner-portal-access.ts`, `/api/partner/primeview-handoff/*`, `/api/ecommerce/*`, `/partner/primeview-handoff/page.tsx`, and `/api/embed/refresh-token`.

---

## Workstream 5: Live Remediation, Tests, Build & QCA Certification
1. Create and execute `scripts/ops/remediate-prelaunch-master.ts --apply` against live Supabase + QBO + Katana read APIs.
2. Write comprehensive `tests/qbo-permanent-fix-zero-touch-katana-and-prelaunch-p0s.test.ts` covering Workstreams 1–4.
3. Run target Vitest + Strike I/J/K regression suites + `npx tsc --noEmit` + `npm run lint` + `npm run qa:phase1-build`.
4. Sync exact `expected_blast_radius` in `.cursor/phase.lock` and `.cursor/session-stamp.json`, run `emit.mjs` + `qca.mjs`, and verify **`CERTIFIED` (`audit_exit: 0`)**.

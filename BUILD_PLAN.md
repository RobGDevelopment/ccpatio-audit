# BUILD_PLAN — `woo-auto-provision-and-apf-guard`

**Base:** `HEAD` (dirty allowed)  
**Mode:** edit (Track 2 locked)  
**Blast cap override:** true  
**Expected blast radius:** 13 (QCA excludes `.cursor/aar.json`; `tolerance: 0`)  
**Target test:** `npx vitest run tests/woo-auto-provision-and-apf-guard.test.ts`

## Intent

Automate ~80% of PrimeView's manual WooCommerce store setup via outbound Woo REST v3 (`POST /api/ecommerce/woo-provision`) **and** inbound/local execution inside `ccpatio-hub-shipping.zip`, so PrimeView only clears their PHP 500, activates the zip, and clicks Connect on TaxJar — while preserving the prior-phase shipping method + Pull & Sync importer and leaving ERP/accounting locks untouched.

## Allowed paths (phase.lock)

`.cursor/phase.lock`, `.cursor/session-stamp.json`, `.cursor/aar.json`, `BUILD_PLAN.md`, `src/app/`, `src/components/`, `src/lib/`, `src/server/`, `tests/`, `e2e/`

## Live production guardrails

| Guard | Rule |
|-------|------|
| Mia / PrimeView data | Never reset/wipe `operator_locked_fields`, `finish_intake`, `ecommerce_finish_assets`, or open `mia_resolution_items` |
| ERP / Accounting locks | Leave `DOWNSTREAM_MUTATIONS=false` and all `*_LEDGER_MODE=log` untouched |
| Store provision gate | Live Woo writes only when `{ mode: "apply", confirmLiveStoreProvision: true }` by GHL Admin or Partner Token; `{ mode: "audit" }` is read-only GET |
| Schema | Additive / non-destructive only; isolated mocks + `QA-TEST-*` fixtures rolled back in tests |
| Env / deps | Do **not** edit `.env*` or `package.json` |
| Non-regression | Prior zero-code, catalog-dims, and shipping vitests must remain green before `qa:lifecycle` |

## Workstreams

### 1. WooCommerce REST v3 Store Readiness Auditor & 1-Click Auto-Provisioner

**Files:** `src/server/ecommerce/woo-store-provisioner.ts`, `src/app/api/ecommerce/woo-provision/route.ts`

- Soft-audit `GET /wp-json/wc/v3/system_status` (catch WP HTTP 500 HTML → structured blocker, no throw).
- Audit/remediate units (`lbs`/`in`), `calc_taxes=yes`, Phoenix ship-from (`US:AZ` / city / zip; address only when env set).
- Provision/self-heal Hub `order.created` + `order.updated` webhooks (create missing; re-activate disabled/paused).
- Attach `ccpatio_hub_shipping` to US shipping zone with hub_url + shared_secret when plugin active.
- Register exact global attributes matching `woo-sync` / `woo-pull-feed` (Select Size, Select Facing + Build-Dim Additional Information names).
- Detect/clear trashed or conflicting standalone `FIN-*` SKUs; optional `archiveLegacyNonAluminum` drafts teak/legacy posts.

### 2. Extend `woo-shipping-plugin-zip.ts` (preserve shipping + Pull & Sync)

**Files:** `woo-shipping-plugin-zip.ts`, partner `shipping-plugin/route.ts`, finish-key aliases, pull-feed finish map fields

- Pre-bake hub_url / shared_secret / pull token for authenticated downloads; activation hook for units + US zone attach.
- WP Admin **1-Click Auto-Configure Store** beside Pull & Sync (local PHP — firewall-proof).
- Cache 32 finishes in `ccpatio_hub_finish_map`; stamp `_ccpatio_cushion_sku` / `_ccpatio_frame_sku` / `_ccpatio_tabletop_sku` on checkout.
- Scope `big_image_size_threshold` false during Hub image sideloads.
- Webhook finish-key aliases prioritize those canonical meta keys.

### 3. Store Readiness UI in ShippingTaxjarConsole / Partner + Tab 4

**Files:** `ShippingTaxjarConsole.tsx` (shared by Tab 4 + PartnerHandoffClient)

- Compact dark-slate/gold checklist card: Audit (read-only) + Auto-Configure (+ optional teak draft checkbox).
- 7-row status matrix: Ready / Needs Auto-Fix / Blocked by WP HTTP 500.
- Compact sizing; zero `bg-white` buttons.

### 4. Verification

1. `npx vitest run tests/woo-auto-provision-and-apf-guard.test.ts` → PASS
2. `npx vitest run tests/woo-zero-code-push-and-ui-sizing.test.ts` → PASS
3. `npx vitest run tests/catalog-dims-pills-and-mia-resolution.test.ts` → PASS
4. `npx vitest run tests/woo-shipping-bridge-and-taxjar.test.ts` → PASS
5. `npm run qa:lifecycle` → `exit_code: 0`
6. Sync `expected_blast_radius` → `emit.mjs` + `qca.mjs` → **CERTIFIED**

## Acceptance criteria

- Audit mode never mutates Woo; apply mode requires `confirmLiveStoreProvision: true` + auth; unauthorized → 401.
- Attribute slug parity with woo-sync / woo-pull-feed; zip preserves shipping method + Pull & Sync and adds Auto-Configure + APF guard + 2048px guard.
- Tab 4 + partner handoff render Store Readiness panel; ERP env flags untouched.
- All four vitests + `qa:lifecycle` green; QCA CERTIFIED.

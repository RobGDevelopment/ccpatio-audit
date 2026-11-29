# BUILD_PLAN — `partner-link-unified-portal-woo-connect-and-tooltips`

**Base:** `HEAD` (`3fed9ef`)  
**Mode:** edit (Track 2 locked)  
**Blast cap override:** true  
**Expected blast radius:** synced to exact tracked dirty/new count before QCA (excludes `.cursor/aar.json`, `tolerance: 0`)  
**Target test:** `npx vitest run tests/partner-link-unified-portal-woo-connect-and-tooltips.test.ts`

## Intent

Strike H routes the already-emailed `/partner/primeview-handoff?token=...` partner link directly into Mia's unified 5-tab Metal-White Storefront Portal (`MasterCatalogClient` / `EcommerceCertificationPortal`, locked to `canFullCatalog: false`, opening on `WooCommerce Sync`), adds Certified Partner Check-In allowlist enforcement + GHL 1-click Kill Switch, adds an AES-256-GCM encrypted in-portal WooCommerce REST connector, fixes `woo-provision` `403` / `woo-harvest-3d` silent `401` / false `"WordPress PHP Critical Error (HTTP 401)"` reporting, locks remaining public routes, and adds plain-English `ActionGuideTooltip` hover popups on every `WooCommerce Sync` button.

## Allowed paths (phase.lock)

`.cursor/phase.lock`, `.cursor/session-stamp.json`, `.cursor/aar.json`, `BUILD_PLAN.md`, `src/app/`, `src/components/`, `src/lib/`, `src/middleware.ts`, `src/proxy.ts`, `src/server/`, `tests/`

## Live production guardrails

| Guard | Rule |
|-------|------|
| Env / deps | Do **not** edit `.env*` or `package.json`; leave `DOWNSTREAM_MUTATIONS=false` and all `*_LEDGER_MODE=log` untouched |
| SQL | Zero `DROP` or `TRUNCATE` SQL |
| Schema safety | `vendor_credentials.updated_by` is a nullable `uuid` FK to `user_roles.id` — always pass `updated_by: null` when saving policy/Woo credentials |
| BOM-free JSON | Write `.cursor/phase.lock` and `.cursor/session-stamp.json` via Node `fs.writeFileSync(..., "utf8")` |

## Workstreams

1. **WS1 — Unified 5-Tab Partner Portal, Certified Partner Check-In Gate, Kill Switch & Route Lockdowns:**
   - `src/lib/embed-auth.ts`, `src/lib/pim-audit.ts`, `src/app/api/embed/refresh-token/route.ts`, `src/server/ecommerce/ecommerce-32-finish-roster.ts`, `src/server/ecommerce/portal-audit-log.ts`: carry verified partner `email`, `name`, and `role: "partner_ecommerce"` inside signed `embedToken`s and display `PrimeView (<name/email>)` in `Activity Log`.
   - `src/server/ecommerce/partner-portal-access.ts`: policy store in `vendor_credentials` (`service_name = 'partner_portal_policy'`, `updated_by: null`) + signed `HttpOnly` `SameSite=Lax` `ccpatio-partner-checkin` cookie (14-day TTL).
   - `src/app/partner/primeview-handoff/page.tsx` + `PartnerCheckInGate.tsx`: preserve exact `?token=` validation, enforce Kill Switch + domain/email allowlist (`primeview.com`, `ccpatio.com`, custom emails), and render `<MasterCatalogClient initialPortalTab="sync" initialCanFullCatalog={false} isPartnerLinkSession={true} ... />`.
   - `src/lib/internal-route-guard.ts` + `/showroom`, `/tools/stock-checker`, `/api/qa-test`, `/api/qa/*`, `/api/sandbox/*`: block anonymous public visitors while preserving `/api/shipping/quote` and `/api/ecommerce/woo-pull-feed` secret headers.
2. **WS2 — Encrypted In-Portal WooCommerce Connection Manager (`vendor_credentials` + `WooCommerce Sync`):**
   - `src/server/woocommerce/woo-credentials-store.ts` + `src/server/woocommerce/woo-catalog-sync.ts`: AES-256-GCM encryption into `vendor_credentials` (`service_name = 'woocommerce_rest'`, `updated_by: null`), 5s TTL DB hydration overriding env defaults, masked UI preview, and `Connect WooCommerce Store` card + `Partner Link & Certified Access Control` card in `EcommerceCertificationPortal.tsx`.
3. **WS3 — Fix `woo-provision` `403`, `woo-harvest-3d` Silent `401`, & False `"WordPress PHP Critical Error (HTTP 401)"`:**
   - `src/server/ecommerce/portal-route-auth.ts`, `src/app/api/ecommerce/woo-provision/route.ts`, `src/app/api/ecommerce/woo-harvest-3d/route.ts`: authorize GHL embed (`ghl-embed@ccpatio.com`) and verified partner (`@primeview.com`) `embedToken`s.
   - `src/server/ecommerce/executive-stack-health.ts`, `src/server/ecommerce/woo-harvest-3d.ts`, `src/server/ecommerce/woo-store-provisioner.ts`, `src/components/shipping/ShippingTaxjarConsole.tsx`: classify HTTP `401`/`403` cleanly without false PHP Critical Error labels and surface `401`/`403` errors instead of `scanned 0 Woo products`.
4. **WS4 — Plain-English Hover Popups (`ActionGuideTooltip`):**
   - `src/components/ui/ActionGuideTooltip.tsx`: Metal-White smart-positioned popover showing `What this does`, `When to click`, and `Expected result` on every button in `WooCommerce Sync` and `ShippingTaxjarConsole`.
5. **WS5 — Verification, E2E Parity, Build & QCA:**
   - Update `tests/e2e/primeview-handoff-ssot-parity.spec.ts` & `tests/e2e/woo-shipping-bridge-and-taxjar.spec.ts`, add `tests/partner-link-unified-portal-woo-connect-and-tooltips.test.ts`, run Vitest suites + `tsc --noEmit` + `lint` + `qa:phase1-build`, sync `.cursor/phase.lock` + `.cursor/session-stamp.json`, and certify via `emit.mjs` + `qca.mjs`.

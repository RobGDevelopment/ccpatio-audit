# BUILD_PLAN — `woo-cutover-watchouts-hardening`

**Base:** `HEAD` (dirty allowed)  
**Mode:** edit (Track 2 locked)  
**Blast cap override:** true  
**Expected blast radius:** 15 (QCA excludes `.cursor/aar.json`; `tolerance: 0`)  
**Target test:** `npx vitest run tests/woo-cutover-watchouts-hardening.test.ts`

## Intent

Eliminate four live WooCommerce cutover watchouts in code so staging/production cutover has **zero** operator workarounds: canonical Hub webhook delivery URL + drift self-heal, paginated `FIN-*` Simple→Variation collision clearance with 3D carry-forward, two-step shipping method `POST`→`PUT` settings (including secret rotation), and non-destructive 3D `.glb` omit-on-empty plus 1-click harvest into Hub SSOT.

## Allowed paths (phase.lock)

`.cursor/phase.lock`, `.cursor/session-stamp.json`, `.cursor/aar.json`, `BUILD_PLAN.md`, `src/app/`, `src/components/`, `src/lib/`, `src/server/`, `tests/`, `e2e/`

## Live production guardrails

| Guard | Rule |
|-------|------|
| Mia / PrimeView data | Never wipe/overwrite `operator_locked_fields`, `finish_intake`, `ecommerce_finish_assets`, or open `mia_resolution_items` |
| ERP / Accounting locks | Leave `DOWNSTREAM_MUTATIONS=false` and all `*_LEDGER_MODE=log` untouched |
| 3D assets | Never push empty Hub 3D URLs into WP meta; harvest only fills empty unlocked Hub `glb_url` |
| Schema | Additive / non-destructive only; isolated mocks + `QA-TEST-*` fixtures cleaned idempotently |
| Env / deps | Do **not** edit `.env*` or `package.json` |
| Non-regression | Prior auto-provision, zero-code, catalog-dims, and shipping vitests must remain green before `qa:lifecycle` |

## Workstreams

### 1. Canonical `hub.ccpatio.com` webhook URL & delivery_url drift remediation

**Files:** `woo-store-provisioner.ts`, `woo-shipping-plugin-zip.ts` (WP Auto-Configure)

- `resolveHubWebhookDeliveryUrl`: never use `VERCEL_URL` / localhost; prefer `CCPATIO_HUB_PUBLIC_URL` or non-ephemeral `NEXT_PUBLIC_APP_URL`, else `PRODUCTION_WOO_WEBHOOK_URL`.
- Split `isHubWebhookCandidate` vs `hasExactCanonicalDeliveryUrl`.
- Audit: stale host or inactive → `needs_fix` with stale URL in detail.
- Apply: `PUT` exact `delivery_url` + `status: active` + secret; pause duplicate Hub webhooks per topic.

### 2. Paginated full-store `FIN-*` scan & Simple→Variation collision clearance

**Files:** `woo-store-provisioner.ts`, `woo-catalog-sync.ts`, `woo-shipping-plugin-zip.ts` (Pull & Sync)

- Bounded pagination `status=any` pages 1..10 + trash pages (never `?sku=FIN-` exact match).
- `findFinSkuCollisions(products, childVariationSkus)` flags trash, duplicate FIN-*, and standalone simple posts holding Variable Family child SKUs.
- Before draft/clear: preserve non-empty WP 3D meta; carry onto variation/parent; backfill Hub when Hub `glb_url` empty.
- Wire same pre-clearance into `pushParentToWoo` / woo-sync and PHP Pull & Sync so `product_invalid_sku` never blocks catalog push.

### 3. Two-step shipping zone method `POST` → `PUT` + secret rotation sync

**Files:** `woo-store-provisioner.ts`

- After `POST .../methods` (`method_id` only), immediately `PUT .../methods/{instance_id}` with `{ enabled: true, settings: { hub_url, shared_secret } }`.
- When method exists: audit `needs_fix` on disabled / mismatched settings; apply always `PUT`s current Hub config.

### 4. Non-destructive 3D preserve + 1-click harvest into Hub

**Files:** `woo-catalog-sync.ts`, `woo-pull-feed.ts`, `woo-shipping-plugin-zip.ts`, `woo-harvest-3d.ts`, `api/ecommerce/woo-harvest-3d`, `ShippingTaxjarConsole.tsx`

- Emit `_ccpatio_glb_url` / `_ccpatio_usdz_url` / video meta only when Hub URL is non-empty.
- `POST /api/ecommerce/woo-harvest-3d` (`dry_run` | `apply`) scans WC products/variations for `.glb`/`.usdz`, matches `FIN-*`, COALESCE-fills unlocked empty Hub fields only.
- Tab 4 button **Pull 3D (.glb) Models from WooCommerce** (admin); partner portal hides apply / read-only preview.

### 5. Verification

1. `npx vitest run tests/woo-cutover-watchouts-hardening.test.ts` → PASS  
2. `npx vitest run tests/woo-auto-provision-and-apf-guard.test.ts` → PASS  
3. `npx vitest run tests/woo-zero-code-push-and-ui-sizing.test.ts` → PASS  
4. `npx vitest run tests/catalog-dims-pills-and-mia-resolution.test.ts` → PASS  
5. `npx vitest run tests/woo-shipping-bridge-and-taxjar.test.ts` → PASS  
6. `npm run qa:lifecycle` → `exit_code: 0`  
7. Sync `expected_blast_radius` → `emit.mjs` + `qca.mjs` → **CERTIFIED**

## Acceptance criteria

- Webhook resolver ignores `*.vercel.app` / localhost; stale active delivery URLs are PUT-healed in apply.
- Paginated FIN-* scan catches standalone simple child SKUs; 3D meta preserved across clearance; sync/Pull & Sync never hit `product_invalid_sku` from those collisions.
- Shipping attach is POST then PUT; apply always syncs `shared_secret` / `hub_url`.
- Empty Hub 3D never overwrites WP; harvest fills empty unlocked Hub only; Tab 4 exposes 1-click harvest.
- All five vitests + `qa:lifecycle` green; QCA CERTIFIED (`audit_exit: 0`).

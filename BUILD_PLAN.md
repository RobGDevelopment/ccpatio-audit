# BUILD_PLAN — `launch-p0-data-ghl-katana-remediation`

**Base:** `HEAD` (dirty allowed)  
**Mode:** edit (Track 2 locked)  
**Blast cap override:** true  
**Expected blast radius:** 30 (QCA excludes `.cursor/aar.json`; `tolerance: 0`)  
**Target test:** `npx vitest run tests/launch-p0-data-ghl-katana-remediation.test.ts`

## Intent

Strike A of 2 — remediate pre-launch P0/P1 data, Katana finish linkage, GHL Server Action auth, and infra hardening from Domain 7 of `PRE_LAUNCH_CERTIFICATION_AUDIT.md`: (1) scrambled Dekton `display_name`/texture provenance + 5 polluted `source_type` repairs, (2) 26/32 → 32/32 Katana finish links, (3) 91/102 → 102/102 Mia ship profiles, (4) cookie-less GHL `embedToken` auth on portal Server Actions, (5) pool/lock/ledger/Clover/GHL-429 fail-closed guards — without flipping `DOWNSTREAM_MUTATIONS` or any `*_LEDGER_MODE`.

## Allowed paths (phase.lock)

`.cursor/phase.lock`, `.cursor/session-stamp.json`, `.cursor/aar.json`, `BUILD_PLAN.md`, `scripts/`, `src/app/`, `src/components/`, `src/inngest/`, `src/lib/`, `src/server/`, `tests/`

## Live production guardrails

| Guard | Rule |
|-------|------|
| Env / deps | Do **not** edit `.env*` or `package.json`; leave `DOWNSTREAM_MUTATIONS=false` and all `*_LEDGER_MODE=log` untouched |
| Schema | Additive only; never `drizzle-kit push`, drop, or wipe hub data |
| Downstream | No WooCommerce chunked push, variation facing, `woo-pull-feed`, or shipping ZIP (Strike B) |
| Swatch repair | Re-align Dekton names + texture URLs only after provenance check; set `source_type=studio_photo` on 5 verified 2048×2048 repairs |
| Non-regression | Prior contrast/media/swatch vitests must stay green |

## Workstreams

### 1. Live DB data remediation (`scripts/ops/remediate-prelaunch-db-truth.ts`)

Idempotent `--dry-run` / `--apply`; logs `portal_audit_log` summary.

1. **P0-7 Dekton provenance:** Inspect `source_filename`, texture URLs, `finish_intake`, and media-staging `manifest.json` before rename; re-align `display_name` + `texture_2k_url` / `swatch_thumb_url` / `texture_sha256` (`?v=<sha8>`) for all 6 `DKT-*` (+ matching `STN-DKT-*`); set `source_type=studio_photo` on `FAB-BEA-ULT`, `FAB-BLA-MOO`, `FAB-CAB-CLA`, `FAB-SAV-ULT`, `FAB-SNO-CAP`.
2. **P0-8 Katana 32/32:** Add `1.2`/`2.0` slab aliases to `ECOMMERCE_32_FINISHES`; seed `sku_aliases`; link `FAB-BLA-MOO`; upgrade `sku-resolver` to check mappings/aliases/lookup/snapshot (prefer `1.2`); quarantine missing finishes instead of crashing.
3. **P1-11 Ship profiles:** Backfill 11 Mia-approved gaps → 102/102 complete freight (`freight_auto_derived=true`).
4. **P1-15 / P2-7:** Resolve stale QA DLQ if applicable; print 148 = 102 Mia + 46 Phase-2 breakdown.

### 2. GHL cross-origin iframe Server Action auth (P0-3) + contrast polish

- `getPimSession(explicitEmbedToken?)`: cookie session → explicit token → `x-ccpatio-embed-token` / `Authorization` / referer `?key=`/`?embedToken=` → `verifyEmbedSessionToken`.
- Thread `embedToken` through portal mutations from `EcommerceCertificationPortal`, `PortalProductDrawer`, `MiaResolutionCards`, `NewStorefrontProductModal`.
- Surface Mia auth errors via `onToast`; remove `variant="dark"` on two DropButtons; master-catalog `loading.tsx` → `bg-slate-100 text-slate-700`.

### 3. Pool, lock, fail-closed ledger, Clover, GHL 429 (P0-1/2, P1-8–10, P1-13)

- DB pool `max: POSTGRES_POOL_MAX || 3`, idle 20, connect 15; `maxDuration=60` on woo/katana/ghl/clover webhooks + shipping quote.
- Showroom lock TTL 5m → 20m; verify lock ownership before prune.
- `WOO_CATALOG_PUBLISH_MODE` unset → `"log"`; ledger live without step-8 → `ledger_staged_for_qbo` (not eternal `IN_PROGRESS`).
- Clover: block `CustomerRef=1` in live; require `QBO_POS_WALKIN_CUSTOMER_ID` or resolved customer; deterministic `requestid`; `pos_receipts` + Inngest `idempotency`.
- GHL private API: exponential retry + jitter + `Retry-After` on 429/503 (≤3).

### 4. Verification

1. Apply remediation script; `finishes:repair-polluted` → `repaired: 0 (planned)`.
2. `tests/launch-p0-data-ghl-katana-remediation.test.ts` covers Dekton/aliases/resolver, embed auth, catalog mode, ledger, clover, lock TTL, GHL 429.
3. Target + non-regression Vitests → ALL PASS.
4. Port 3000 free → `npm run qa:lifecycle` → `exit_code: 0`.
5. Sync blast radius → `emit.mjs` + `qca.mjs` → **CERTIFIED** (`audit_exit: 0`).

## Acceptance criteria

- DKT-* names = Aldem/Aura/Entzo/Lumina/Nilium/Strato with correct textures; 0 polluted swatch repairs remaining.
- 32/32 finishes resolve to Katana (incl. `1.2`/`2.0` aliases + Black Moor).
- 102/102 Mia-approved SKUs have complete ship profiles; stale DLQ triaged; 148 listing breakdown printed.
- Cookie-less Server Actions authenticate via embed token headers/explicit arg; Mia toasts auth errors; Metal-White DropButtons + loading flash fixed.
- Pool capped; webhook timeouts set; lock ≥20m; catalog publish fail-closed; ledger never wedges `IN_PROGRESS`; Clover rejects hardcoded customer; GHL retries 429.
- Target vitest + `qa:lifecycle` green; QCA CERTIFIED with live DB counts pasted.

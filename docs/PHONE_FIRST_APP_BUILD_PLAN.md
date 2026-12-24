# CC Patio Hub — Phone-First App & Safe Backend Build Plan (Repo-Verified)

> **Status:** Converged specification. Audited 2026-12-23 against `main @ 42a5665` (merge of PR #61, `phase2/readiness-packets`).
> **Source:** *CC Patio Hub Phone-First App and Safe Backend Master Build Plan* (24-page PDF), checked claim by claim against the live repository.
> **Revision:** r2. Refinements R1–R4 (inline photo commit, granular approver carve-out, dual cookie + header auth, backward-compatible PDF streaming) are applied in place and marked `R1`–`R4`.
> **Decisions recorded 2026-12-23 (r3):**
> - **Phase 0 is split in two.** **Phase 0a** (≤ 12 files, **zero DB migrations**) covers the Woo publish lock (`assertCatalogWriteAllowed()` at both HTTP chokepoints and the 7 entry points, log-mode `channel_sync` hygiene, gallery fail-closed, `preserveWpImages` threading, per-family staging failures, the MDM variable→simple guard, and catalog-mode pills decoupled from `getLedgerMode("woo")`) plus the tracked `:3105` QA egress preload. **Phase 0b** (≤ 14 files) covers the `photo-intake` bucket, `0094`, the inline `sharp` GPS pipeline and the showroom GPS fix.
> - **R4 is tightened (Rob):** Draft Customer PDFs stay in the **private** `product-documents` bucket until they are published, and publish server-copies them to `product-specs`. This replaces the "Draft bytes in public `product-specs` behind a random path" design in §2 Trap 4 and Phase 4.
> **[PROD-VERIFY] results recorded 2026-12-23 (r4, read-only checks; Phase 0a committed as `604a272`):**
> - **`WOO-30959` is NOT a zero-tender test order.** It is a real $27.28 Stripe payment (with a transaction ID, `date_paid` 2026-12-10) that was fully refunded, and the QBO deposit reversal is **still pending** (open DLQ row: `full_refund: production NOT_STARTED, auto-cancelled … QBO deposit reversal pending`). Phase 1 must **not** dismiss it as a test order: it is resolved only once the QBO deposit reversal is confirmed (see the Phase 1 DLQ runbook, bucket 3).
> - **`drizzle.__drizzle_migrations` stops at `0077_ecommerce_listing_launch_phase` (77 rows) while the journal has 96 entries.** `0078`–`0093` were applied by hand. Running Drizzle's batch migrator would try to re-apply all of them. **`0094`–`0097` must each be applied with a targeted, single-transaction SQL script** (`BEGIN; SET LOCAL lock_timeout = '3s'; SET LOCAL statement_timeout = '30s'; <file>; COMMIT;`) in an approved window, **never** with Drizzle's batch migrator and **never** with `drizzle-kit push`. Verify with `npm run db:drift:live` (read-only) afterwards.
> - **Showroom GPS:** there are 0 objects under `product-images/showroom/*` today, so there is no existing exposure. The 5 newest `product-images` JPEGs have no EXIF/XMP/IPTC. Phase 0b closes the path before the first showroom photo lands.
> - **Production catalog modes:** `WOO_CATALOG_PUBLISH_MODE=log`, so once 0a deploys every catalog push (including partner staging pushes) is Practice. `CATALOG_PUBLISH_MODE` is set but its value is marked sensitive and cannot be read from the CLI.
> - **Follow-ups added to Phase 1 (F6):** the FedEx Freight OAuth client must honor `DISABLE_EXTERNAL_OAUTH_REFRESH=1`, because the `:3105` QA run caught one `POST auth.fedexfreight.com/am/oauth2/access_token` (blocked by the egress preload). Separately, rotate the 11-character `STAFF_ADMIN_PASSKEY_SECRET` to a ≥ 32-byte value **after hours** (never mid-shift).
>
> **Audit mode:** Read-only. This file is the only artifact written. No source, migration, test, or `.env*` file was changed, and no mutating command was run.
> **Scope of verification:** Repository code only. Production state (live tables, Vercel env vars, DLQ counts, Review backlog size) **was not observable** from the repo and is marked **[PROD-VERIFY]** wherever the plan depends on it.

---

## 0. How to read this document

- `[ ]` = sign-off checkbox. A phase is "done" only when every box in its **Gate** list is ticked by the named owner.
- **✅ Verified** = the PDF claim matches the repo. **⚠️ Corrected** = the PDF claim is wrong or incomplete, and the correction is given. **🆕 New** = a trap the PDF did not mention.
- File paths are repo-relative. Line numbers are as of `42a5665`.
- **Protected Vault (0-file-touch in every phase):** `src/inngest/woo-order.ts`, the Clover/QBO saga files, `src/app/api/webhooks/woocommerce/route.ts`, `src/server/ledger/**`.
  - **Transitive-reach warning:** the vault *imports* `src/server/woocommerce/woo-rest-client.ts` and `src/server/sre/katana-throttle.ts`, and dynamically imports `src/server/ghl/ecom-order-upsert.ts` (`woo-order.ts:340`). Editing any of these changes vault behaviour even though the vault file is untouched. Any PR touching them needs an explicit **Vault-adjacent** label and Rob's sign-off.

---

## 1. Baseline confirmation (PR #61 @ `42a5665`)

| Baseline item | Repo evidence | Result |
|---|---|---|
| HEAD = `42a5665` | `git log -1` → `42a566578d2b… Merge pull request #61` | ✅ |
| `PIM_SESSION_SECRET` HKDF staff tokens | `src/server/staff/session-cookie.ts:63-78` → `deriveDomainSeparatedHex` = `hkdfSync("sha256", master, "ccpatio-hub", purpose)` (`src/lib/secret-domains.ts:16-25`) | ✅ — **note:** falls back to a domain-separated `GHL_EMBED_SECRET` when `PIM_SESSION_SECRET` is unset (`session-cookie.ts:70-76`) |
| `STAFF_ADMIN_PASSKEY_SECRET` | `src/server/staff/otp.ts:66-77`, fails closed, refuses a value equal to `GHL_EMBED_SECRET` | ✅ |
| `x-ccpatio-staff-token` | `src/server/staff/roles.ts:36`, `staff-auth.ts:120-133`, returned by `verify-otp/route.ts:77-79` | ✅ |
| `src/proxy.ts` dotted-path + partner guards | `proxy.ts:145-160` (`isPublicAsset` requires real static ext **and** non-protected path); partner deny `proxy.ts:422-432, 548-557` | ✅ |
| 50/50/50/100 MiB buckets | `src/server/assets/presign-policy.ts:17-20, 41-80` (`product-images`, `product-documents`, `product-specs` = 50 MiB; `cad-models` = 100 MiB); mirrored by `supabase/migrations/20261222160000_phase2_50mb_specs_collada.sql` | ✅ |
| `0093_showroom_stock_photos.sql` | Present, RLS + guarded `REVOKE ALL … FROM anon, authenticated` | ✅ |
| CAS `version` saves | `version integer NOT NULL DEFAULT 1` on `ecommerce_listings` and five other tables (`schema.ts:105, 724, 779, 936, 1571, 2390`) | ✅ |
| Activity Log Undo | `schema.ts:2274-2300` (immutable portal activity log, `undoable`, batch undo id) | ✅ |
| 5 named approvers | `src/server/ecommerce/ecommerce-32-finish-roster.ts:531-537`: `rjg.cal@gmail.com`, `mia@ccpatio.com`, `kian@ccpatio.com`, `johns@primeview.com`, `yardi@primeview.com` | ✅ — **but see Trap 5** |
| Legacy surface = 9,207 lines | `EcommerceCertificationPortal.tsx` 5,933 + `PortalProductDrawer.tsx` 3,274 = 9,207 | ✅ |
| Last migration number | `src/server/db/migrations/0093_*`. `0094`–`0097` are free | ✅ |

---

## 2. Trap resolutions (the five things that would have broken the PDF plan)

### Trap 1 — `hub_staff_otp_challenges` already exists; Resend is unset in Prod  ⚠️ Corrected

**What the repo shows**

- `hub_staff_otp_challenges` was created by `0086_sentinel_staff_and_liz.sql:31-53` and is modelled in `schema.ts:3000-3020`. Columns: `id, staff_id → hub_staff_members, code_sha256, channel CHECK ('Email','SMS','AdminPasskey'), expires_at, attempts CHECK (0..5), consumed_at, created_at`. A `CREATE TABLE` in `0095` would be a silent no-op at best and a schema-drift fight at worst.
- Codes are stored as **unkeyed** `sha256(code)` (`otp.ts:18-25`). A 6-digit space is 10⁶, so a leaked row can be reversed offline in milliseconds. The PDF's keyed HMAC is a real improvement.
- Delivery is **GHL Conversations only**: `sendStaffOtpViaGhl` (`src/server/staff/ghl-staff-sync.ts:365-400`) uses `GHL_PRIVATE_INTEGRATION_TOKEN` + `GHL_LOCATION_ID` server-side (`src/server/ghl/private-api.ts:60-68`). It also first requires `upsertInternalStaffContact` (`staff-auth.ts:243-254`), so a GHL outage blocks sign-in.
- Both public routes, `src/app/api/auth/staff/request-otp/route.ts:33-40` and `verify-otp/route.ts:34-41`, **require a valid `GHL_EMBED_SECRET` embed key**. That is exactly why a Home-Screen PWA cannot sign in today.
- Account enumeration: `requestStaffOtp` returns `not_on_roster` (HTTP 404) and `inactive` as distinct errors (`staff-auth.ts:230-241`, `request-otp/route.ts:48`).
- There is no rate limiting per email or per IP.
- Resend is already wired for ops mail by raw `fetch` (`src/server/alerts/oh-crap.ts:129-140`, `src/server/ops/keepalive.ts:294-305`), and the `resend` SDK is a dependency (`package.json:225`). **[PROD-VERIFY]** `RESEND_API_KEY` is unset in Vercel Production. `src/inngest/dlq.ts:564-572` already logs `RESEND_API_KEY_NOT_CONFIGURED`, which is consistent with that.

**Converged design (no new table; additive columns only)**

1. **Leave the existing embed-gated routes untouched.** The GHL iframe flow and the legacy tests (`tests/pr41-ghl-staff-auth-and-ddl.test.ts`, `tests/packet-f8-iphone-staff-and-mobile.test.ts`) stay green.
2. **Add two new public routes** for the standalone PWA: `POST /api/auth/otp/request` and `POST /api/auth/otp/verify`. Both are outside every protected or partner prefix, so `proxy.ts:399-402` passes them through. Neither ever reads `GHL_EMBED_SECRET`.
3. **Extend the table additively** in `0095`:
   ```sql
   ALTER TABLE hub_staff_otp_challenges ADD COLUMN IF NOT EXISTS code_scheme text NOT NULL DEFAULT 'sha256';  -- 'sha256' | 'hmac-v1'
   ALTER TABLE hub_staff_otp_challenges ADD COLUMN IF NOT EXISTS delivery_provider text;                    -- 'ghl' | 'resend'
   ALTER TABLE hub_staff_otp_challenges ADD COLUMN IF NOT EXISTS requester_ip_hash text;                    -- HMAC(PIM_SESSION_SECRET-derived, ip)
   CREATE INDEX IF NOT EXISTS hub_staff_otp_challenges_ip_recent_idx
     ON hub_staff_otp_challenges (requester_ip_hash, created_at DESC) WHERE requester_ip_hash IS NOT NULL;
   ```
   Keep `channel = 'Email'` for both providers, so the existing CHECK constraint is untouched. Store the HMAC in the existing `code_sha256` column (also 64 hex chars). `code_scheme` tells the verifier which comparison to run. Legacy rows keep working, and new rows use `hmac-v1` = `HMAC-SHA256(HKDF(PIM_SESSION_SECRET,"hub-email-otp-v1"), "<email>:<code>")`.
4. **Provider chain, all server-side:** Resend when `RESEND_API_KEY` is set and `STAFF_OTP_EMAIL_PROVIDER ∈ {auto, resend}`, otherwise GHL Conversations Email via `GHL_PRIVATE_INTEGRATION_TOKEN`. On a Resend failure in `auto`, fall back to GHL. Do **not** make the GHL contact upsert a precondition for the Resend path.
5. **Rate limits from the table itself** (no new store): ≤ 3 challenges per `staff_id` per 15 min, using the existing `(staff_id, created_at)` index, and ≤ 10 per `requester_ip_hash` per 15 min.
6. **Always return `200 {ok:true, message:"If that CC Patio staff email is active, a 6-digit code is on the way."}`** from `/api/auth/otp/request`, including for unknown or inactive emails. Return no `challengeId`; verify by `(email, code)` against the newest open challenge (`staff-auth.ts:338-348` already supports this).
7. **Dual cookie + header issuance (Refinement R3).** On verify success, `/api/auth/otp/verify` mints **one** HKDF-signed token with `mintSessionForStaff` (`staff-auth.ts:415-428`) and delivers it two ways:
   - **First-party cookie** `ccpatio_m_session=<token>; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000`. Lax cookies are sent on top-level `GET` navigations, including links opened from the LeadConnector app into the browser or the installed PWA, so `src/proxy.ts` can gate `/m/*` HTML.
   - **JSON body** `{ staffToken, staffTokenHeader: "x-ccpatio-staff-token", staffTokenExpiresAt }`, identical to `verify-otp/route.ts:74-79`. The client stores it, expiry-checked, and sends it as `x-ccpatio-staff-token` on every `fetch`/Server Action. This is the path for cookieless GHL iframes and WebViews, where a Lax cookie is never sent cross-site.
   - **Why a new cookie name** rather than reusing `ccpatio_staff_session`: the existing cookie is `SameSite=None; Partitioned` (CHIPS) for the GHL iframe flow (`staff-auth.ts:430-445`). Browsers keep partitioned and unpartitioned cookies of the same name in separate jars, which makes reads and logout ambiguous. The embed flow keeps its CHIPS cookie unchanged.
   - **Readers to extend (additive):** `resolveStaffSessionFromRequest` (`staff-auth.ts:120-133`) and `resolveVerifiedStaffFromRequestContext` (`staff-auth.ts:158-182`) check, in order, `x-ccpatio-staff-token` header → `ccpatio_m_session` → `ccpatio_staff_session`. Every candidate still passes HMAC + expiry + the active-roster re-check.
   - **CSRF:** Lax already withholds the cookie on cross-site `POST`. In addition, `/api/m/*` mutations require either the header token or a same-origin `Origin` header.
   - **Logout** (`POST /api/auth/otp/logout`) clears `ccpatio_m_session` and asks the client to drop the stored token.
8. **Make `PIM_SESSION_SECRET` mandatory for the standalone path.** If it is unset, the new routes return 503 rather than signing with the `GHL_EMBED_SECRET` fallback (`session-cookie.ts:70-76`). **[PROD-VERIFY]** that `PIM_SESSION_SECRET` is set in Vercel Production.
9. **Rollback:** `ENABLE_STANDALONE_EMAIL_OTP=off` → both new routes return 404, and the embed flow is unaffected.

### Trap 2 — Vercel's 4.5 MB request cap vs. 50 MiB masters; where the 12 MP → 7.7 MP shrink really happens  ⚠️ Corrected

**What the repo shows**

- The shrink is **client-side and opt-in**, not a server "optimize" bug:
  - `src/lib/upload-intake/workstation-asset-optimizer.ts:551` → `const maxDim = options.maxDimension ?? 3200;` (OffscreenCanvas re-encode, lines 571-596).
  - `src/components/upload/GuidedAssetUploadModal.tsx:413` → `maxDimension: 3200, quality: 0.88`, run only when staff click **Optimize** (`:1079-1088`).
  - The button is offered when `isOversized` (`workstation-asset-optimizer.ts:522`: `width > 4096 || size > 12 MiB`). This is a warning only and never blocks upload (`src/lib/upload-intake/intake-inspector-pure.ts:928-931`). A 4032×3024 frame becomes 3200×2400 = 7.68 MP (−37%) only if someone presses the button.
- HEIC → JPEG 0.92 conversion runs in the browser (`src/lib/image-upload.ts:19, 219-249`), with a pixel cap `HEIC_MAX_CANVAS_PIXELS = 16_777_216` (`:24`). 12.19 MP passes untouched; 24/48 MP HEIF is downscaled to ≈16.7 MP.
- Uploads already use **presigned PUT direct to Supabase**: `src/app/api/assets/presign-upload/route.ts`, `src/app/api/ecommerce/intake-upload-sign/route.ts`, and `putFileToSignedUrl` (`image-upload.ts:252+`). The 4.5 MB body cap is therefore only a risk for a *new* route that accepts image bytes. **Never accept image bytes in a Route Handler.**
- 🆕 **Existing GPS exposure:** `product-images` is a **public** bucket (`presign-policy.ts:45-53`). Showroom stock photos (`src/app/showroom/actions.ts:274-277`, bucket `IMAGE_UPLOAD_BUCKET = "product-images"`, `image-upload.ts:14`) are PUT unmodified for JPEG/PNG. Only HEIC loses EXIF, as a side effect of the canvas re-encode. Any phone JPEG that kept its EXIF GPS is publicly downloadable today. **[PROD-VERIFY]** by running an EXIF probe on 5 recent `showroom/` objects in Phase 0.
- `sharp ^0.34.5` is already a dependency (`package.json:227`). `exifreader` and `piexifjs` are **not** dependencies.

**Converged design (Refinement R1: inline `sharp` on commit; two-bucket staging; no new npm dependency)**

Bytes never pass through a Vercel request body. The strip-and-promote work runs **synchronously inside the small JSON commit endpoint**, so the phone gets its upright, GPS-free thumbnail URL back in the same response. No async worker lag, and no "processing…" state for the UI to poll.

```
Phone ──(1) POST /api/m/photos/sign  {slot, sku, byteSize, contentType, client_capture_uuid}  ← tiny JSON
      ◄── signed PUT URL for PRIVATE bucket `photo-intake` (new, 50 MiB, not public)
          key: intake/{staffId}/{client_capture_uuid}.{ext}
Phone ──(2) PUT raw bytes ─────────────────────────► Supabase Storage (bypasses Vercel entirely)
Phone ──(3) POST /api/m/photos/commit {client_capture_uuid}   ← tiny JSON (≤ 4 KB)
Route ──    runtime="nodejs", maxDuration=60; all of steps 4–10 happen INSIDE this request:
        (4) idempotency: if client_capture_uuid already committed → return the stored result (safe outbox retries)
        (5) service-role download from photo-intake (Supabase → function; response size is not capped by the 4.5 MB request limit)
        (6) sha256(original) → sharp(buf,{limitInputPixels: 52_000_000, failOn:"error", sequentialRead:true})
              .rotate()            // bake EXIF orientation into pixels (upright)
              .keepIccProfile()    // keep colour; sharp drops EXIF/XMP/IPTC (incl. all GPS) by default
              .jpeg({quality:95, mozjpeg:true})
        (7) assert: (await sharp(master).metadata()) has no exif/xmp/iptc buffers AND width×height == rotated source dims
        (8) upload master → product-images/masters/{entity_type}/{entity_id}/{source_sha256}.jpg
        (9) derivative: sharp(master).resize(2048,2048,{fit:"inside",withoutEnlargement:true}).jpeg({quality:85,mozjpeg:true})
              → product-images/woo-web/{source_sha256}.jpg   (≤ 2048 px < WP 2560 px big_image_size_threshold)
       (10) delete the photo-intake object; write showroom_stock_photos / product_assets row
      ◄── 200 {masterUrl, wooWebUrl, width, height, sourceSha256}   ← the UI thumbnail renders from wooWebUrl immediately
```

- **One code path (`sharp`) replaces the PDF's `exifreader` + `piexifjs` branch.** The master is re-encoded at q95 rather than being bit-lossless, while pixel dimensions are preserved exactly. A lossless JPEG-marker fast path (orientation = 1) is a possible later optimisation, not a requirement.
- **Inline guardrails:**
  - `sharp.cache(false)` and `sharp.concurrency(1)` per invocation, to keep memory flat on Fluid Compute.
  - `limitInputPixels: 52_000_000` covers 12 MP, 48 MP and 50 MP sensor modes. Anything larger (for example the S25 Ultra 200 MP mode) gets a plain-English `422` ("Photo is too large — switch the camera to its standard mode"). The intake object is left for lifecycle cleanup, and nothing is promoted.
  - If any step from 6 to 9 throws, nothing is written to `product-images` (the master and derivative uploads happen only after both encodes succeed). The intake object stays put so the outbox can retry the commit.
- **Commit latency budget (Phase 0 gate):** p95 ≤ 8 s for a 12.19 MP JPEG and ≤ 20 s for 50 MP, measured on a Vercel Preview. If 12 MP misses its budget, fall back to an Inngest worker behind `PHOTO_COMMIT_MODE=async` (default `inline`).
- `photo-intake` is created in a **Supabase** migration (`supabase/migrations/2026MMDDhhmmss_photo_intake_private_bucket.sql`), not the Drizzle `0094+` track, and is mirrored in `STORAGE_BUCKET_POLICY` (`presign-policy.ts:41`) and `scripts/ops/ensure-asset-studio-buckets.ts`.
- **24 h lifecycle cleanup:** an Inngest daily cron (`photo-intake-sweeper`, its own concurrency key, never `katana-*`) lists `photo-intake/intake/**` and deletes objects older than 24 h. This covers abandoned captures and oversize rejects. It deletes only from `photo-intake`, never from `product-images`.
- `/m` capture **never** calls `optimizeImageOnWorkstation`. The legacy desktop Optimize button stays as it is (legacy zero-touch). Optionally relabel its copy in Phase 6 when the legacy portal retires.
- `0094_woo_media_attachment_map.sql` (see §4) caches `source_sha256 → wp_attachment_id` per Woo host.
- **Rollback:** `CATALOG_DERIVATIVE_PIPELINE=legacy` → commit writes go back to the current direct-path behaviour. GPS stripping still runs, because it is a privacy fix, not a feature.

### Trap 3 — Inngest `katana-catalog-bg` scope, F5/F7 hooks, `0095` grants  ⚠️ Corrected

**F6 Inngest scope.** `KATANA_TENANT_CONCURRENCY` is already `{scope:"env", key:'"katana-tenant"', limit:1}` (`src/server/sre/katana-throttle.ts:32-36`). The PDF's proposed `{scope:"fn", key:"katana-catalog-bg", limit:1}` is **wrong**: `scope:"fn"` keys per function, so N catalog functions would get N slots. Use:

```ts
export const KATANA_CATALOG_BG_CONCURRENCY = { scope: "env", key: '"katana-catalog-bg"', limit: 1 } as const;
```

- **Move to `katana-catalog-bg`:** `katana-autonomous-heartbeat` (`src/inngest/functions.ts:842-852`), `katana-catalog-reconcile` (`src/inngest/katana-catalog-reconcile.ts:15-25`), `heal-katana-variant-sku` (`src/inngest/katana-variant-heal.ts:22-28`), and `archive-katana-variant` (`functions.ts:455-460`).
- **Keep on `katana-tenant`:** everything order-, hold-, MO- and PO-related, including the vault's own `woo-order.ts:1169, 1555` (untouched), `katana-order-status.ts`, `katana-po-received.ts`, `path-a-release.ts`, `inventory-holds.ts`, and `sweep-expired-holds.ts`.
- **Inngest `throttle` limits function runs, not HTTP requests.** `throttle:{limit:18, period:"60s"}` would not cap Katana calls made inside one run. The real request limiter is the Postgres token bucket (`katana-throttle.ts:38-54`: key `katana:api`, capacity 60, bulk `minTokens=2`). Enforce the 70/30 split there: catalog-bg callers take from **both** `katana:api` and a second bucket `katana:catalog-bg` (capacity 18, refill 0.3/s). This needs no schema change, because `rate_limit_buckets` from `0054` is keyed by string.
- `katana-throttle.ts` is imported by the vault. Adding a new export and bucket key is additive, but the PR must carry the **Vault-adjacent** label.

**F6 timeouts.**
- `src/lib/woocommerce-catalog.ts:31-47` `wooFetch` has **no timeout**. Add `AbortSignal.timeout(method === "GET" ? 20_000 : 45_000)`.
- `src/server/woocommerce/woo-catalog-sync.ts:1566-1587` `wooV3Fetch` has one flat `25_000`. Split it into 20 s for GET and 45 s for media-sideloading POST/PUT.
- **Do not edit** `src/server/woocommerce/woo-rest-client.ts:60` (15 s, vault-imported, order reads).

**F6 thresholds.** The hard-coded thresholds are `HUB_SYNC_FRESH_MS = 45 min` and `HUB_SYNC_STALE_MS = 2 h` (`src/server/stock/hub-sync-freshness.ts:5-6`); the comment at `:51` still says "30 m" and is stale. Against the 3-hour cron (`functions.ts:847`, `0 */3 * * *`), Katana reads Red for ~1 h of every healthy cycle. Add `expectedIntervalMinutes` per feed: green ≤ cadence + 15 min, amber ≤ 2 × cadence + 15 min, red beyond that or when the last run errored. For Katana that is 195 / 375 min. `src/server/ops/keepalive.ts:22` (`KATANA_SYNC_STALE_MS = 6 h`) is a separate alert and stays.

**F5 writers — the 7 entry points and the 2 HTTP chokepoints.** No `assertCatalogWriteAllowed()` or `src/server/catalog/publish-guard.ts` exists yet (`src/server/catalog/` holds only `sku-alignment-census.ts`).

| # | Entry point | File:line | Current gate | Reaches Woo via |
|---|---|---|---|---|
| 1 | `pushSkuToWoo` | `src/app/embed/admin/master-catalog/actions.ts:3613` | Partner sessions → staging host only. **Internal sessions: no catalog-mode gate** (`dryRun:false` at `:3646, :3654`) | `pushParentToWoo` |
| 2 | `syncApprovedToWoo` | `actions.ts:3702` | None beyond session | #1 |
| 3 | `syncProduct3dToWoo` | `actions.ts:5676` | None beyond session | #1 |
| 4 | Keep-Hub push (`resolveAndSyncHubWooRowAction` / `…FamilyAction`) | `src/app/embed/admin/master-catalog/ecommerce/actions.ts:665, 918` | None beyond session | #1 (`:732, :848`) |
| 5 | `pushParentToWoo` | `src/server/woocommerce/woo-catalog-sync.ts:2074` | Publish gate + price floor; **no catalog-mode gate**; also `DELETE /products/{id}?force=true` in `clearConflictingSimpleFinSku` (`:2031`) | **HTTP chokepoint A** (`wooV3Fetch`) |
| 6 | `POST /api/ecommerce/woo-sync` | `src/app/api/ecommerce/woo-sync/route.ts:16, 62, 74` | Operator auth | #2 or `runPortalStagingPush` (`actions.ts:8016`, host-classified simulated/live) |
| 7 | MDM publish-approved-product | `src/server/mdm/publish-channels.ts:276-298` | `canMutateWooCommerceCatalog` ✅, **but in log mode writes `channel_sync status:"success"` with the real `payloadHash` (`:281-294`)**. The comment at `:276` ("unset preserves legacy allow") is stale; the code fails closed (`src/server/pipeline/woo-catalog-mode.ts:16-23`) | **HTTP chokepoint B** (`upsertWooCommerceProduct`, `src/lib/woocommerce-catalog.ts:73`) |

**F5 converged rules**
- Create `src/server/catalog/publish-guard.ts` with `assertCatalogWriteAllowed(): {allowed:true,mode:"live"} | {allowed:false,mode:"practice"}`. It reads only `CATALOG_PUBLISH_MODE` (`src/env.ts:23`, default `log`), `WOO_CATALOG_PUBLISH_MODE` (`src/env.ts:31`) and `QA_EGRESS_BLOCK`, and never reads `getLedgerMode("woo")`.
- Enforce it **at both chokepoints** (inside `pushParentToWoo` before any non-GET, and inside `upsertWooCommerceProduct`), **and** at each of the 7 entry points so the UI can show "Practice" before any work happens.
- **Log mode writes zero `channel_sync` success hashes.** At `publish-channels.ts:287-294`, write `status:"skipped_practice"` (or no row) and `payloadHash:null`. **[PROD-VERIFY]** whether `channel_sync.status` has a CHECK constraint; if it does, skip the upsert entirely.
- **Gallery fail-closed (confirmed bug):** `woo-catalog-sync.ts:2347-2349` swallows a failed `GET /products/{id}?_fields=id,images,meta_data`. `existingImages` then stays `undefined`, `wpHasMultiGallery` (`:1225`) evaluates `false`, and a single Hub image **replaces a live multi-image gallery** (`:1226-1246`). Fix: on a GET error or timeout for an existing product, abort that family with a per-family error and never fall through.
- Surface the per-family `failures[]` from `runPortalStagingPush` instead of swallowing them.
- The legacy UI pill still calls `getLedgerMode("woo")` at `actions.ts:5751, 6019, 6122` (order-ledger views; leave as-is). New `/m` pills read `assertCatalogWriteAllowed()` only.

**F7 GHL status routing — three PDF corrections**

1. **Field ID is env-driven, not hard-coded.** `GHL_ECOM_CF_STATUS_MESSAGE` (`src/server/ghl/ecom-status-message.ts:36, 162-167`; `.env.example:207`; `scripts/ops/bootstrap-ghl-ecom-pipeline.ts:68`). `hzzyfjRFmLvuna74Smwe` appears **nowhere** in the repo. **[PROD-VERIFY]** that the Vercel value equals `hzzyfjRFmLvuna74Smwe`. Do not hard-code it.
2. **The current write targets the Contact, not the Opportunity:** `PUT /contacts/{id}` with `customFields:[{id, field_value}]` (`ecom-status-message.ts:222-235`). Moving to the Opportunity (`PUT /opportunities/{id}`) is a behaviour change. It needs a pinned GHL test, and any GHL workflow that reads the Contact field has to be updated at the same time.
3. **`field_value` is correct for this repo.** The pinned header is `Version: "2021-07-28"` (`src/server/ghl/private-api.ts:4`), and every writer uses `field_value` (`ecom-status-message.ts:232`, `opportunity-writeback.ts:169`, `ecom-order-upsert.ts:732-754`, `actions/quote.ts:680`). **Do not switch to `fieldValue`** unless the Version header is bumped in the same PR and a staging read-back proves the value persisted.

- 🆕 **"Exact match" is not exact:** `findExistingEcomOpportunity` (`src/server/ghl/ecom-order-upsert.ts:678-690`) uses `name.toUpperCase().includes("WOO-#" + id)`, so `WOO-#123` matches an opportunity named `WOO-#1234`. The token format is `WOO-#{id}`, not the PDF's `WOO-{orderNumber}`. Fix with a boundary-anchored match (`/\bWOO-#123(?!\d)/i`) or a stored `ghl_opportunity_id`. This file is **dynamically imported by the vault** (`woo-order.ts:340`), so treat the change as Vault-adjacent.
- Burst handling: `private-api.ts:7-45` retries 429/503 with `Retry-After`, ≤ 3 attempts. The PDF's `X-RateLimit-Remaining ≤ 3 → pause the 10 s interval` pre-emptive pause is **new** behaviour; add it inside `private-api.ts` as one function so every GHL caller benefits.
- The existing gate `GHL_ECOM_SYNC_MODE` (`src/server/pipeline/ghl-ecom-sync-mode.ts`) is fail-closed to log. Use it instead of inventing `GHL_ECOM_STATUS_ROUTING`, or make the latter a sub-flag that is only read when the former is `live`.

**`0095` PostgREST grants (confirmed gap).** `0082_full_rls_lockdown…sql` revoked anon/authenticated on every public table **that existed at the time**. `0086` then created seven tables with `ENABLE ROW LEVEL SECURITY` but **no `REVOKE`**: `hub_staff_members`, `hub_staff_otp_challenges`, `sentinel_scan_runs`, `sentinel_issues`, `sentinel_suppressions`, `family_comments`, `liz_audit_events` (`0086:5-175`). `0083`–`0085` and `0087`–`0089` create no tables, and `0090`–`0093` already revoke. RLS with no policies already denies Data API rows, so this is defence in depth, not an active leak. **[PROD-VERIFY]** with `SELECT has_table_privilege('anon','public.hub_staff_members','SELECT')`.

### Trap 4 — Parallel `/m/*` app, docs, camera, review, and PDF-export glitches  ⚠️ Corrected

- **The proxy does not understand staff tokens.** `src/proxy.ts` only knows embed tokens, Supabase sessions and E2E god-mode. A path that is neither protected nor partner-restricted passes through with **no auth at all** (`proxy.ts:399-402`). Adding `/m` to `PROTECTED_PREFIXES` would instead bounce every OTP-only PWA user to `/` (`proxy.ts:534-539`), because they have no Supabase session.
  - **Fix:** add a dedicated `/m` and `/api/m` branch **before** line 399. It verifies, in order, the `x-ccpatio-staff-token` header, then the first-party `ccpatio_m_session` cookie (R3), then the legacy `ccpatio_staff_session` CHIPS cookie, each with `verifyStaffSessionCookie` (`session-cookie.ts`, Node `crypto.subtle` + `hkdfSync`; Next 16.3.2 `proxy.ts` runs on Node, so this works). On failure: HTML → 302 `/m/login?next=…`; `/api/m/*` → 401 JSON.
  - **HTML navigations cannot send custom headers**, so top-level `GET /m/*` relies on the `SameSite=Lax` `ccpatio_m_session` cookie issued by `/api/auth/otp/verify`. Client `fetch` and Server Actions always attach `x-ccpatio-staff-token`, so cookieless GHL iframes and WebViews keep working.
  - Roster-active re-check (`staff-auth.ts:136-151`) is a DB call, so run it in Route Handlers or RSC, not in the proxy hot path.
- **Partner block-list:** add `/m` and `/api/m` to `PARTNER_RESTRICTED_INTERNAL_PREFIXES` (`src/lib/internal-route-guard.ts:16-29`), **with the Trap 5 carve-out**.
- **Collision check:** there is no existing `src/app/m`, `src/app/(phone)`, `src/app/docs` or `src/app/3d` route. The public 3D viewer already exists at **`/viewer/3d/[sku]`** (`src/app/viewer/3d/[sku]/page.tsx`), backed by `/api/viewer/3d/[sku]` and `/api/public/3d-manifest/[wooProductId]`.
  - **Simplification:** clean up `/viewer/3d/[sku]` (strip staff jargon, AR gating) rather than building a second public `/3d/[slug]` page. If short URLs are wanted, add one `next.config.ts` rewrite `/3d/:slug → /viewer/3d/:slug`.
- **AR hiding on `.obj` stand-ins:** the 7 stand-ins are a typed registry, `STAND_IN_3D_ENTRIES` (`src/server/sentinel/standIns.ts:18+`), keyed by `wooProductId` + `familySku`. Hide AR when `isStandIn(familySku)` **or** a GLB/USDZ is missing, not by file extension, because a GLB converted from a stand-in `.obj` is still a stand-in. `PhotorealisticProductViewerLazy` already receives `usdzUrl` (`viewer/3d/[sku]/page.tsx:264-272`).
- **Docs: there are three homes, not two.**
  1. `ecommerce_customer_documents` + `ecommerce_customer_document_products` (`schema.ts:1989-2040`). These are customer PDFs, **stored in the PRIVATE `product-documents` bucket** under `customer-docs/{id}/…` (`src/server/ecommerce/customer-documents.ts:197-215`), served by `GET /api/ecommerce/customer-documents/[id]/download` as a **302 redirect to a signed URL** (`route.ts:3, 59`). Collection-wide scoping already exists via the `applicable_tags` and `applicable_categories` jsonb columns.
  2. `product_assets` (`schema.ts:2104-2150`). The PIM vault, with kinds `shop_drawing | tear_sheet | assembly | gallery | primary_image | care_guide | warranty`, versioned by `revision`/`is_current`, in `product-images`/`product-documents` (`src/server/pim/asset-vault.ts:13`).
  3. `product-specs` (public bucket), used only by intake `product_pdf` uploads → `intake/specs/{subject}` (`src/server/ecommerce/intake-upload-policy.ts:128-136`).
  - **Collision:** `ecommerce_customer_documents.is_published` **already exists with `DEFAULT true`** (`schema.ts:2000`). The PDF's `0096` "adds `is_published` default false" would be a no-op under `IF NOT EXISTS`, and flipping the default would silently change legacy behaviour.
  - **Backward-compatible converged design (Refinement R4):**
    - **Schema default untouched.** `is_published` stays `DEFAULT true`, so the legacy portal, `/api/ecommerce/customer-documents/[id]/download` and any existing insert path behave exactly as today.
    - **`/m/docs` always inserts `is_published: false` explicitly** (Draft by default). "Live for sharing" flips it to `true` with a CAS `version` save + Activity Log entry.
    - **New column `storage_bucket`** (in `0096`): `text NOT NULL DEFAULT 'product-documents' CHECK (storage_bucket IN ('product-documents','product-specs'))`. The default back-fills every existing row correctly, because all current customer docs live in `product-documents` (`customer-documents.ts:197-215`). New `/m/docs` uploads write `storage_bucket='product-specs'` under `customer-specs/{docId}/{random128}/{safeName}.pdf`.
    - **Add a `slug`** (none exists today): `slug text`, unique on `lower(slug)` where not null. Legacy rows get a slug only when someone first shares them from `/m/docs`, or via an optional one-off read-then-write backfill script in Phase 4. No migration-time UPDATE.
    - **`/docs/specs/[slug]` streams from both buckets**, choosing by the row's `storage_bucket`. It serves only `is_published = true` rows (anything else is a clean 404), uses a service-role fetch for both buckets, and passes `Range`/`If-Range` through to return **206 Partial Content** with `Content-Range`. It never redirects to `*.supabase.co`.
    - ⚠️ **`product-specs` is a public bucket** (`presign-policy.ts:61-65`). A Draft's bytes are therefore reachable by anyone who holds the raw object URL. Mitigations: (1) a 128-bit random path segment, (2) never return a raw storage URL to any client (stream only), (3) the Phase 4 test asserts that no API response contains `/storage/v1/object/public/product-specs/customer-specs/`. **Stricter alternative if Rob prefers:** stage Drafts in `product-documents` and server-copy to `product-specs` on publish. That adds one storage copy and no schema change.
- **Review deck "61 items":** **[PROD-VERIFY]** — the count is live data, so no code should hard-code 61. Repo-backed sources:
  - Website Checks = `sentinel_issues WHERE status='open'` (partial index `0086`).
  - Catalog Approvals = `ecommerce_listings` pending Mia/approval (`0083` columns) plus `showroom_stock_photos WHERE website_photo` pending promotion.
  - Team Notes = `family_comments WHERE resolved_at IS NULL` (partial index `family_comments_open_idx`).
  - 🆕 **There is no Liz product-question store.** `liz_audit_events` is an audit log, not a queue. Defer the "Liz Product Questions" card type, or add a table in `0097` and raise that migration's scope explicitly. **Recommendation: defer.**
- **PWA prerequisites are missing.** There is no `export const viewport` in `src/app/layout.tsx` and no `manifest.webmanifest`/apple-touch icons in `public/`. Both are Phase 2 work.
- **PDF export glitches:** strip all `e[span_12](start_span)…`, `S.browser_fall[span_54]…`, `/api/m/docs/private/[span_24]…[span_26]…`, `woo_o[span_33]…rder_id`, `wooFetc[span_100]…h` artefacts. The corrected identifiers are used throughout this document.
  - The PDF's page-2 route table merges `/` and `/m` into one row. They are separate rows in §3 below.

### Trap 5 — Two of the five named approvers are "partners"  🆕 New

`isPartnerPrincipalForInternalRoutes` (`src/lib/internal-route-guard.ts:71-89`) returns **true** for `johns@primeview.com` and `yardi@primeview.com`. Both are on `LAUNCHPAD_STOREFRONT_PARTNER_EMAILS` (`src/lib/launchpad-rbac.ts:111-116`), and the function returns true unless `ghl_role === "SuperAdmin"`. A blanket "partner-blocked `/m/*`" therefore **locks John and Yardi out of `/m/review`**, even though `canApproveCatalogProducts` (`ecommerce-32-finish-roster.ts:557-575`) lets them approve.

**Converged rule (Refinement R2: granular approver carve-out).** `/m` and `/api/m` are added to `PARTNER_RESTRICTED_INTERNAL_PREFIXES`. A partner principal passes only when **both** of these hold: the verified staff-session email satisfies `isCatalogApproverEmail()` (`ecommerce-32-finish-roster.ts:539-545`), and the path is on an explicit **catalog-surface allow-list**. This mirrors `isPartnerWoohubToolAccess` (`internal-route-guard.ts:50-69`).

| Surface | Internal CC Patio staff | 5 named approvers incl. `johns@primeview.com`, `yardi@primeview.com` | Any other partner |
|---|---|---|---|
| `/m` (Home; partner view hides the System Status card and the Delivery Proof action) | ✅ | ✅ | ❌ 403 |
| `/m/review` + `/api/m/review/*` | ✅ | ✅ | ❌ |
| `/m/products`, `/m/products/*` + `/api/m/products/*` | ✅ | ✅ | ❌ |
| `/m/capture` + `/api/m/photos/*` | ✅ | ✅ | ❌ |
| `/m/docs` (**Customer PDFs shelf only**) + `/api/m/docs/customer/*` | ✅ | ✅ | ❌ |
| Shop & Order Docs: the `/m/docs` private shelf + `/api/m/docs/private/*` | ✅ | ❌ 403 (shelf not rendered) | ❌ |
| `/m/delivery` + `/api/m/delivery/*` | ✅ (pilot flag) | ❌ | ❌ |
| `/m/apps` (System Status shows Woo/QBO/Clover ledger modes) + `/api/m/status/*` | ✅ | ❌ | ❌ |
| `/m/open` (GHL deep links into deals and contacts) | ✅ | ❌ | ❌ |
| QBO/Clover/ledger views anywhere (`/backoffice`, `/api/auth/qbo`, order-ledger strips) | unchanged | ❌ (existing rules) | ❌ |

- **Implementation:** add `MOBILE_APPROVER_CATALOG_PREFIXES` and `isMobileApproverCatalogAccess(pathname, email)` to `src/lib/internal-route-guard.ts`. Call it in the new `/m` branch of `src/proxy.ts` alongside the existing `isPartnerWoohubToolAccess` checks (`proxy.ts:422-432, 548-557`). Match exact path segments (`/m/docs` must not admit `/m/docs-private`).
- **Default-deny for new routes:** any future `/m/*` or `/api/m/*` path not on the allow-list is internal-only automatically.
- **Defence in depth:** the private-docs, delivery and status Route Handlers re-check `!isPartnerPrincipalForInternalRoutes({email})` server-side. They do not rely on the proxy alone.
- **Route-matrix test (Phase 2 gate):** enumerates every `page.tsx`/`route.ts` under `src/app/(phone)` and `src/app/api/m` and asserts the full table above. Four principals: Mia (internal), John, Yardi, and `yardi+pv@primeview.com` (a partner who is not an approver). An unclassified new route fails CI.

---

## 3. Route topology (corrected; `/` and `/m` split)

| Route | Tier | Proxy rule (to implement) | Purpose |
|---|---|---|---|
| `/` | Public → login | Unchanged (`PUBLIC_PATHS`, `proxy.ts:63`) | Existing login. Phase 2 adds ≥ 16 px inputs and a "Use email code" link to `/m/login` |
| `/m/login` | Public | Allow without a session | Standalone 6-digit email OTP (`/api/auth/otp/*`) |
| `/m` | Staff + 5 approvers | Staff session; **approver carve-out** (R2) | Home: 2×2 summary cards + 8 quick actions (partner view trimmed) |
| `/m/review` | Staff + 5 approvers; approve = 5 approvers | Staff session; **approver carve-out** | Review deck |
| `/m/products`, `/m/products/[slug]` | Staff + 5 approvers | Staff session; **approver carve-out** | Product list + 4-tab sheet (slug = `ecommerce_listings.slug`) |
| `/m/capture` | Staff + 5 approvers | Staff session; **approver carve-out** | Guided camera |
| `/m/docs` | Staff (both shelves); approvers (Customer PDFs only) | Staff session; **approver carve-out**; `/api/m/docs/private/*` internal-only | Docs Center |
| `/m/apps` | Internal staff only | Staff session; partner-blocked | System status (incl. QBO/Clover modes), theme, outbox, Classic bridge |
| `/m/delivery` | Internal staff (pilot flag) | Staff session; partner-blocked; `MOBILE_DELIVERY_PILOT` | Delivery & final assembly (Phase 6) |
| `/m/open` | Internal staff deep-link | Staff session; partner-blocked; preserves the query string across `/m/login?next=` | GHL deep-link resolver |
| `/api/m/*` | Per the R2 table | Header `x-ccpatio-staff-token` **or** `ccpatio_m_session` (Lax) **or** legacy CHIPS cookie; 401 JSON | All `/m` reads and mutations |
| `/api/auth/otp/request`, `/verify`, `/logout` | Public | Pass-through; rate-limited in handler | Standalone OTP; verify sets the Lax cookie + returns `staffToken` (R3) |
| `/docs/specs/[slug]` | Public | Allow-list, GET/HEAD only | Streamed published Customer PDF from `product-specs` **or** `product-documents`; 206 passthrough (R4) |
| `/viewer/3d/[sku]` (+ optional `/3d/:slug` rewrite) | Public | Unchanged (already public) | Customer 3D + AR |
| `/embed/admin/master-catalog/ecommerce/*` | Internal | Unchanged | Legacy portal until the Phase 6 gate |

---

## 4. Migration ledger (converged)

| # | File | Track | Contents | Notes |
|---|---|---|---|---|
| 0094 | `src/server/db/migrations/0094_woo_media_attachment_map.sql` | Drizzle | `woo_media_attachment_map(woo_site_host text, source_sha256 char(64), wp_attachment_id integer NOT NULL, woo_web_path text NOT NULL, created_at, updated_at, PRIMARY KEY (woo_site_host, source_sha256))`; RLS + guarded `REVOKE ALL … FROM anon, authenticated` (copy the `0093` DO-block pattern) | Self-heal: on `woocommerce_product_invalid_image_id`, delete the row and retry once with `{src}` |
| — | `supabase/migrations/20261223180000_phase2_0b_photo_intake_bucket.sql` | Supabase | Private bucket `photo-intake`, 50 MiB, `image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif`, zero client policies | Policy mirrored in `PHOTO_INTAKE_BUCKET_POLICY` (`src/server/assets/photo-pipeline.ts`) and asserted by `scripts/ops/ensure-asset-studio-buckets.ts` (0b) |
| 0095 | `0095_security_grants_and_staff_otp.sql` | Drizzle | (a) **No `CREATE TABLE`.** (b) `ALTER TABLE hub_staff_otp_challenges ADD COLUMN IF NOT EXISTS code_scheme / delivery_provider / requester_ip_hash` + IP index (Trap 1). (c) Guarded `REVOKE ALL … FROM PUBLIC, anon, authenticated` on the seven `0086` tables. (d) `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated` (guarded on role existence) so future tables are born locked. (e) A DO-loop revoking `EXECUTE` from `PUBLIC, anon, authenticated` on `public` functions where `prosecdef = true` | `ALTER DEFAULT PRIVILEGES` only affects objects later created by the role that runs it. **[PROD-VERIFY]** that the migration role is the table owner |
| 0096 | `0096_docs_center_collections_and_versions.sql` | Drizzle | `ecommerce_customer_documents ADD COLUMN IF NOT EXISTS slug text`, unique partial index on `lower(slug)`, `version_number integer NOT NULL DEFAULT 1`, `supersedes_doc_id uuid REFERENCES ecommerce_customer_documents(id)`, `collection_label text`, **`storage_bucket text NOT NULL DEFAULT 'product-documents' CHECK (storage_bucket IN ('product-documents','product-specs'))`** (R4); new `collection_document_exclusions(doc_id uuid, global_sku text REFERENCES sku_mappings, excluded_by_staff_id uuid REFERENCES hub_staff_members, reason text, created_at, PRIMARY KEY (doc_id, global_sku))`; RLS + REVOKE | **Do not touch `is_published`** (it exists, default true; `/m/docs` inserts `false` explicitly). No data UPDATEs |
| 0097 | `0097_delivery_assembly_proofs.sql` | Drizzle | As in the PDF, with the field name fixed to `woo_order_id text`; `client_capture_uuid uuid NOT NULL UNIQUE`; `proof_stage CHECK (…)`; `storage_bucket text NOT NULL DEFAULT 'product-documents'`; `captured_by_staff_id uuid REFERENCES hub_staff_members(id)`; RLS + REVOKE | Liz question table **deferred** (§2 Trap 4) |

Every migration: additive, idempotent, hand-written SQL. **Apply each one with a targeted single-transaction SQL script** (`BEGIN; SET LOCAL lock_timeout = '3s'; SET LOCAL statement_timeout = '30s'; … COMMIT;`), not the repo's batch migrator: `drizzle.__drizzle_migrations` stops at `0077` because `0078`–`0093` were applied by hand (r4), so the batch migrator would re-run them. **Never `drizzle-kit push`.** Update `schema.ts` in the same PR, and run `npm run db:drift:live` (read-only) after apply.

---

## 5. Cross-cutting gates

### `:3105` local QA gate  ⚠️ Missing from the repo
`qa-egress-preload.cjs` and `QA_EGRESS_BLOCK` **do not exist in the committed repository** (no tracked file contains either string). The gate is reproducible on one workstation only, and CI cannot enforce it.
- [ ] **Phase 0, task 1:** commit `scripts/qa/qa-egress-preload.cjs`. It monkey-patches `globalThis.fetch`, `http(s).request` and `net.connect` to refuse non-localhost hosts when `QA_EGRESS_BLOCK=1`. Add `"qa:3105": "cross-env QA_EGRESS_BLOCK=1 DISABLE_EXTERNAL_OAUTH_REFRESH=1 POSTGRES_POOL_MAX=2 CATALOG_PUBLISH_MODE=log WOO_CATALOG_PUBLISH_MODE=log WOO_LEDGER_MODE=log QBO_LEDGER_MODE=log CLOVER_LEDGER_MODE=log GHL_ECOM_SYNC_MODE=log NODE_OPTIONS=--require=./scripts/qa/qa-egress-preload.cjs next start -p 3105"`.
- [ ] Add a Vitest that loads the preload and asserts that `fetch("https://example.com")` rejects.

### Standing per-PR checklist
- [ ] 0 files touched under the Protected Vault (CI: `git diff --name-only origin/main | grep -E '^(src/inngest/woo-order\.ts|src/server/ledger/|src/app/api/webhooks/woocommerce/route\.ts)'` must be empty; add the Clover/QBO saga paths).
- [ ] Vault-adjacent files (`woo-rest-client.ts`, `katana-throttle.ts`, `ecom-order-upsert.ts`) touched → labelled, with Rob's sign-off.
- [ ] File budget respected (the count includes tests and migrations).
- [ ] `npx vitest run` is 100% green, including all legacy label assertions.
- [ ] `:3105` Playwright smoke passes with `QA_EGRESS_BLOCK=1`.
- [ ] No new npm dependency unless listed in the phase.

---

## 6. Phase plan

### Phase 0 — F5: Website Push Lock + GPS-safe masters  (split: 0a ≤ 12 files, 0b ≤ 14 files, 0 protected)
**Split (r3):**
- **0a (no migrations):** QA egress preload + `qa:3105`, `publish-guard.ts`, both chokepoints, the 7 entry points, log-mode `channel_sync` hygiene, gallery fail-closed, `preserveWpImages`, per-family staging failures, the MDM variable guard, and catalog-mode pills that read `assertCatalogWriteAllowed()` instead of `getLedgerMode("woo")`.
- **0b:** the photo pipeline (R1), `0094`, the `photo-intake` bucket, the sweeper, and the showroom re-route.

**Migration:** `0094` + Supabase `photo-intake` bucket (0b only).
- [ ] Commit the QA egress preload + `qa:3105` script (§5).
- [ ] `src/server/catalog/publish-guard.ts` — `assertCatalogWriteAllowed()`.
- [ ] Guard both chokepoints: `woo-catalog-sync.ts` (`pushParentToWoo` before `clearConflictingSimpleFinSku` and before any PUT/POST/DELETE) and `src/lib/woocommerce-catalog.ts:73`.
- [ ] Guard the 7 entry points (table in Trap 3) so the Practice result is returned before network I/O.
- [ ] `publish-channels.ts:281-294`: no `success` hash in log mode; fix the stale comment at `:276`.
- [ ] Gallery fail-closed: `woo-catalog-sync.ts:2347` catch → abort the family with an error for existing products.
- [ ] `runPortalStagingPush` returns structured per-family failures.
- [ ] Thread `overwrite_legacy_media` / `preserveWpImages` (default `true`) through the parent, variation and staging signatures.
- [ ] MDM variable-product guard: refuse any payload that would turn a Woo `variable` parent into `simple`.
- [ ] Photo pipeline (R1): `/api/m/photos/sign` + `/api/m/photos/commit` with **inline** `sharp` strip, rotate, master promotion and `woo-web/{sha256}` derivative inside the commit request; idempotent on `client_capture_uuid`; `0094` map; `photo-intake-sweeper` daily 24 h cleanup cron.
- [ ] Showroom stock-photo path (`src/app/showroom/actions.ts:274-277`) re-routed through the same `photo-intake` → inline-commit strip → promote path (R1). This closes the existing public-GPS exposure.
- [ ] [PROD-VERIFY] EXIF probe on 5 recent `product-images/showroom/*` objects; record the result in the PR.

**Gate (Vitest + `:3105`):**
- [ ] Log mode: mocked `fetch` records **0** non-GET Woo calls across all 7 writers and **0** `channel_sync` rows with `status='success'`.
- [ ] Gallery: existing-product GET rejects or times out → the family aborts, and **0** PUTs carry `images`.
- [ ] GPS: a fixture JPEG with GPS EXIF + XMP and Orientation=6 → master has no exif/xmp/iptc, is rotated upright, and `width×height` equals the rotated source (4032×3024 → 3024×4032 upright).
- [ ] Commit returns `wooWebUrl` in the same response; a replayed commit with the same `client_capture_uuid` returns the identical result with 0 new objects; a > 52 MP input → 422 and 0 `product-images` writes.
- [ ] Vercel Preview latency: commit p95 ≤ 8 s at 12.19 MP (else switch to `PHOTO_COMMIT_MODE=async`).
- [ ] Sweeper deletes only `photo-intake` objects older than 24 h (fixture with a 23 h and a 25 h object).
- [ ] Derivative long edge ≤ 2048.
- [ ] No route accepts a request body > 64 KB under `/api/m/photos/*`.

**Pilot:** Engineering + Rob in log mode.
**Rollback:** `CATALOG_DERIVATIVE_PIPELINE=legacy`; the publish guard stays active.
**Move-on:**
- [ ] All writers are zero-egress under `QA_EGRESS_BLOCK=1`.
- [ ] Stored masters return no GPS.
- [ ] Master dimensions equal the source.

### Phase 1 — F6 + F7 + auth/grants  (≤ 16 files, 0 protected; 2 vault-adjacent)
**Migration:** `0095`.
- [ ] `KATANA_CATALOG_BG_CONCURRENCY` (`scope:"env"`) + second token bucket `katana:catalog-bg`; move the 4 catalog functions (Trap 3).
- [ ] Woo timeouts: `src/lib/woocommerce-catalog.ts:31` (new) and `woo-catalog-sync.ts:1587` (split). `woo-rest-client.ts` is not changed.
- [ ] `expectedIntervalMinutes` thresholds; fix the `hub-sync-freshness.ts:51` comment.
- [ ] GHL: boundary-anchored `WOO-#` match (Vault-adjacent); pre-emptive burst pause in `private-api.ts`; last-sent hash no-op skip; **keep `field_value`**; [PROD-VERIFY] `GHL_ECOM_CF_STATUS_MESSAGE=hzzyfjRFmLvuna74Smwe`; decide Contact vs Opportunity target explicitly (default: keep Contact).
- [ ] Standalone OTP routes + provider chain + rate limits + generic 200 (Trap 1).
- [ ] Dual delivery on verify (R3): `ccpatio_m_session` (`HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000`) + `staffToken` JSON; extend `staff-auth.ts:120-133, 158-182` readers; `/api/auth/otp/logout`.
- [ ] `docs/runbooks/DLQ_65_CLEARANCE.md` (new docs file in this phase), with three buckets. Executed by an operator, not by code:
  1. 9 Katana suppliers missing a QBO vendor → map via `katana_supplier_vendor_map` (`0091`), single canary replay.
  2. `RESEND_API_KEY` alerts → set the key, suppress items older than 48 h, replay only internal items under 48 h.
  3. `WOO-30959` (r4: **real** $27.28 Stripe order, fully refunded, QBO deposit reversal pending) → confirm the QBO deposit reversal posted (or post it through the existing deposit-relief path), then resolve with `resolved_reason='refunded_order_WOO_30959_qbo_reversal_confirmed'`. **Never** dismiss it as a zero-tender test order, and never delete it.
  Verified r4: 65 open DLQ rows; 63 are `vendor_qbo_id_missing` across 9 supplier keys; `katana_supplier_vendor_map` has 0 rows.
- [ ] F6 follow-up (r4): the FedEx Freight OAuth client honors `DISABLE_EXTERNAL_OAUTH_REFRESH=1` (no token POST when set), with a Vitest that asserts 0 outbound calls.
- [ ] Owner, after hours (r4): rotate `STAFF_ADMIN_PASSKEY_SECRET` (11 characters today) to a ≥ 32-byte random value. Never mid-shift.

**Gate:**
- [ ] Vitest privilege check (skipped on PGlite, which has no `anon` role, per `tests/helpers/pglite.ts:10`; run against a Supabase branch): `has_table_privilege('anon', t, 'SELECT')=false` for the 7 `0086` tables + `0094`.
- [ ] OTP: HMAC-v1 round-trip; legacy sha256 rows still verify; 4th request in 15 min is suppressed; unknown email → identical 200 body and timing envelope.
- [ ] Verify response carries exactly one `Set-Cookie: ccpatio_m_session=…; HttpOnly; Secure; SameSite=Lax` **and** a `staffToken` that verifies with `verifyStaffSessionCookie`; the embed `verify-otp` route still emits only its CHIPS cookie (legacy tests green).
- [ ] Katana 180-minute heartbeat → green at 190 min, amber at 200 min.
- [ ] GHL: `WOO-#123` does not match `WOO-#1234`; 429 / remaining ≤ 3 → pause.

**Pilot:** Rob, Mia, Kian sign in to the Home-Screen PWA via email OTP; GHL mobile role-hygiene audit (Payments module off for showroom, shop and delivery roles); supervised DLQ runbook.
**Rollback:** `ENABLE_STANDALONE_EMAIL_OTP=off`; `GHL_ECOM_SYNC_MODE=log`.
**Move-on:**
- [ ] Katana light green for two consecutive 3 h cycles.
- [ ] Open DLQ 65 → 0.
- [ ] PWA login works without `GHL_EMBED_SECRET`.

### Phase 2 — Parallel `/m` shell, proxy, themes, Home & Products  (≤ 22 files; legacy portal untouched)
**Migration:** none.
- [ ] Proxy `/m` + `/api/m` staff-session branch, placed before `proxy.ts:399`, reading header → `ccpatio_m_session` → CHIPS cookie (Trap 4 / R3) + `isMobileApproverCatalogAccess` granular carve-out (Trap 5 / R2) in `internal-route-guard.ts`.
- [ ] `src/app/(phone)/m/layout.tsx`: < 1024 px 5-tab bar + FAB; ≥ 1024 px 240 px rail + 380 px list + detail.
- [ ] `export const viewport` in `src/app/layout.tsx` (`width=device-width, initialScale 1, maximumScale 5, viewportFit cover`, themeColor light/dark); `public/manifest.webmanifest` (`start_url:"/m"`, `display:"standalone"`); apple-touch icons; `navigator.storage.persist()`.
- [ ] Global CSS `font-size: max(16px, 1rem)` on `input`, `select`, `textarea` (fixes iOS auto-zoom on `/`).
- [ ] Theme tokens (dark OLED default + Arizona Daylight), `localStorage['ccpatio-theme']`.
- [ ] Viewport diagnostic banner (S25 Ultra "Desktop site" detection).
- [ ] `/m/open` deep-link resolver (`locationId` must equal `CCPATIO_GHL_LOCATION_ID`, `roles.ts:15`) + platform-aware "Back to HighLevel".
- [ ] `src/lib/copy/plain-english.ts`; 4-tab product sheet using existing CAS `version` saves + Activity Log Undo.

**Gate:**
- [ ] Vitest route matrix: every `page.tsx`/`route.ts` under `src/app/(phone)` and `src/app/api/m` is staff-gated and matches the R2 table for 4 principals (Mia internal; John and Yardi approvers; `yardi+pv@primeview.com` non-approver partner). John and Yardi are **allowed** on `/m`, `/m/review`, `/m/products/*`, `/m/capture`, `/api/m/docs/customer/*` and **denied** on `/api/m/docs/private/*`, `/m/delivery`, `/m/apps`, `/m/open`. Unclassified routes fail.
- [ ] Proxy: top-level `GET /m` with only `ccpatio_m_session` → 200; with only the header (fetch) → 200; with neither → 302 `/m/login?next=/m`; `/api/m/*` with neither → 401.
- [ ] Legacy label tests 100% green.
- [ ] Playwright at 390×844, 412×915 and 1440×900: zero horizontal overflow; text contrast ≥ 4.5:1.

**Pilot:** Rob, Mia, Kian, 5 days, PWA beside LeadConnector.
**Rollback:** `MOBILE_APP_SHELL_ENABLED=off` → `/m*` redirects to the classic portal.
**Move-on:**
- [ ] No horizontal scroll on iPhone or S25 Ultra.
- [ ] Warm `/m` navigation < 1.2 s.
- [ ] CAS + Undo verified.

### Phase 3 — Camera, 4-angle slots, swatch staging, floor stock, AR  (≤ 18 files)
**Migration:** none (reuses `0093`, `0094`, `photo-intake`).
- [ ] Native `<input type="file" accept="image/*" capture="environment">` + "Pick from Photos". [Device-verify] whether iOS delivers HEIC or JPEG with `accept="image/jpeg"`, and choose the variant that avoids the 16.7 MP HEIC canvas cap.
- [ ] Quality worker (`src/lib/camera/quality-thresholds.ts`): `lap_var`, `p99_edge`, glare/hotspot, exposure. Thresholds are **advisory until** the 40-photo calibration pass.
- [ ] Swatch captures are always staged as Pending Review and never overwrite certified studio swatches.
- [ ] Floor stock "Showroom only" vs "Showroom + website" (`0093.website_photo`).
- [ ] `/viewer/3d/[sku]` cleanup: no staff jargon; AR only when GLB **and** USDZ exist **and** `!isStandIn(familySku)` (`standIns.ts`); default-finish disclaimer.

**Gate:**
- [ ] Quality worker < 150 ms on the 512 px downsample.
- [ ] White Dekton fixture passes; metallic flash fixture warns; < 6 MP blocks.
- [ ] Playwright `/viewer/3d/*` shows zero staff strings, and AR is hidden for all 7 stand-ins.

**Pilot:** Rob, Mia, Kian + 2 shop/showroom leads (25 welded frames, 15 swatches, 15 floor-stock tags).
**Rollback:** `CAMERA_QUALITY_GATE_MODE=advisory_only`.
**Move-on:**
- [ ] < 5% false alarms after calibration.
- [ ] 0 studio swatches overwritten.
- [ ] AR launches at 1:1 on iOS and Android.

### Phase 4 — Docs Center + direct streaming  (≤ 16 files)
**Migration:** `0096`.
- [ ] `src/server/docs/unified-docs-service.ts` reading the 3 homes (Trap 4) into two shelves: Customer PDFs vs Shop & Order Docs.
- [ ] `/m/docs` uploads (R4, **stricter r3 rule**): Drafts insert `is_published: false` explicitly with `storage_bucket: 'product-documents'` (private). "Live for sharing" is a CAS save to `true` that server-copies the object to `product-specs` under `customer-specs/{docId}/{random128}/{safeName}.pdf` and sets `storage_bucket: 'product-specs'`. Draft bytes never sit in a public bucket. The schema default stays `true`, and the legacy portal insert paths are untouched.
- [ ] `/docs/specs/[slug]` (`runtime="nodejs"`, `maxDuration=60`): resolve the slug → `is_published=true` else 404 → service-role fetch from the row's `storage_bucket` (`product-specs` **or** `product-documents`), forwarding `Range`/`If-Range` → `new Response(upstream.body, {status: upstream.status, headers})`. Headers to keep: Content-Type, Content-Length, Content-Range, Accept-Ranges, ETag, `Content-Disposition: inline; filename="CC-Patio-<slug>.pdf"`, `Cache-Control: public, s-maxage=3600, stale-while-revalidate=86400`.
- [ ] Private: `/api/m/docs/private/[docId]/[filename]`, staff-gated, 60 s signed fetch, `Cache-Control: private, no-store`.
- [ ] The legacy `/api/ecommerce/customer-documents/[id]/download` (302) stays for existing links.
- [ ] Collection picker bound to canonical `ecommerce_listings.collection_label` values with a live "Applies to N items" preview + exclusions.
- [ ] Scan Doc: client `pdf-lib` stitcher (**new dependency** — approve in the PR), ≤ 50 MiB, canvas zeroing after each page.

**Gate:**
- [ ] Streaming test returns 200 and 206 with a correct `Content-Range` for **both** a `product-specs` row and a legacy `product-documents` row.
- [ ] Legacy insert without `is_published` still yields `true`; `/m/docs` insert yields `false`; a Draft slug → 404 from `/docs/specs/[slug]`.
- [ ] No API or HTML response contains a raw `/storage/v1/object/public/product-specs/customer-specs/` URL.
- [ ] Zero `supabase.co` in `Location` headers.
- [ ] Draft → 404.
- [ ] Shop & Order docs never reachable without a staff session.

**Pilot:** Rob, Mia, Kian, John, Yardi + Scottsdale and Solana Beach designers.
**Rollback:** `COLLECTION_DOCS_PICKER=readonly` (streaming stays on).
**Move-on:**
- [ ] 100% of newly shared customer PDF links resolve on hub.ccpatio.com.
- [ ] 0 accidental public Draft or Shop docs.

### Phase 5 — Review deck + offline outbox  (≤ 18 files)
**Migration:** `0097`.
- [ ] `/m/review`: Website Checks, Catalog Approvals and Team Notes cards (Liz Questions deferred); explicit buttons only (no swipe); CAS diff; 8 s Undo toast; dictation-friendly `<textarea>`.
- [ ] Approve-for-website is server-verified by `canApproveCatalogProducts` with the verified staff email (via `upgradeToVerifiedCatalogApprover`, `staff-auth.ts:196-210`).
- [ ] IndexedDB outbox `ccpatio_upload_outbox_v1`, keyed by `client_capture_uuid`; foreground resume on `online`/`visibilitychange`; persistent "X photos waiting" banner; `navigator.wakeLock` during uploads.
- [ ] Pre-cached setup PDFs: fetch full 200 responses only (never 206 into `Cache.put`), 35 MB LRU.

**Gate:**
- [ ] Non-approver → 403 on Approve; all 5 approvers → 200, including John and Yardi through the carve-out.
- [ ] Playwright offline drop/resume: 0 duplicate `delivery_assembly_proofs` rows.

**Pilot:** All 5 approvers clear the Review backlog; 1 delivery crew shadow-runs the outbox.
**Rollback:** `REVIEW_DECK_WRITES=readonly`.
**Move-on:**
- [ ] ≥ 80% backlog reduction with 0 accidental approvals.
- [ ] 100% photo recovery in cell-drop tests.

### Phase 6 — Full rollout, supervised live push, legacy retirement gate  (≤ 12 files; legacy deletion is a separate PR)
**Migration:** none.
- [ ] Enable `/m/delivery` for crews (`MOBILE_DELIVERY_PILOT=on`).
- [ ] Supervised staging push to `ccpatiodev2.primeview.com` → post-push diff audit (`0094` attachment reuse, gallery preserved, variable structure intact) → controlled production window with `CATALOG_PUBLISH_MODE=live` + `WOO_CATALOG_PUBLISH_MODE=live`.

**Gate:**
- [ ] Full `:3105` E2E.
- [ ] Staging post-push diff shows 0 gallery wipes and 0 variable→simple flattenings.

**Rollback:** set `WOO_CATALOG_PUBLISH_MODE=log` and `CATALOG_PUBLISH_MODE=log` in Vercel (takes effect within seconds; no deploy).

**Legacy retirement gate — all 5 required before deleting `EcommerceCertificationPortal.tsx` + `PortalProductDrawer.tsx`:**
- [ ] (1) ≥ 95% of catalog edits/approvals happen in `/m` for 30 consecutive days (measured from the Activity Log by route of origin).
- [ ] (2) The ≥ 1024 px split workspace supports multi-select batch status and collection edits.
- [ ] (3) Zero gallery-wipe or variable-flatten defects across staging and prod pushes.
- [ ] (4) Vitest coverage for the legacy label assertions has been migrated onto the `/m` modules.
- [ ] (5) Written sign-off from Rob, Mia, Kian, John and Yardi.

---

## 7. Rollback switch registry

| Switch | Default | Effect when flipped | Phase |
|---|---|---|---|
| `CATALOG_PUBLISH_MODE` / `WOO_CATALOG_PUBLISH_MODE` | `log` | `log` → all catalog writers return Practice, 0 Woo writes | 0, 6 |
| `CATALOG_DERIVATIVE_PIPELINE` | `hub` | `legacy` → Woo pushes send the Hub image URL as `{src}` (no `woo-web` derivative, no `0094` reuse); the GPS strip on upload stays on | 0b |
| `PHOTO_COMMIT_MODE` | `inline` | `direct` → emergency rollback to the pre-0b direct-to-`product-images` upload (**GPS not stripped**; use only if `photo-intake` is broken). `async` (Inngest worker) is deferred and currently runs inline | 0b |
| `ENABLE_STANDALONE_EMAIL_OTP` | `on` after Phase 1 | `off` → `/api/auth/otp/*` 404 | 1 |
| `STAFF_OTP_EMAIL_PROVIDER` | `auto` | `ghl` / `resend` forces one provider | 1 |
| `GHL_ECOM_SYNC_MODE` (existing) | `log` | `log` → no GHL status writes | 1 |
| `MOBILE_APP_SHELL_ENABLED` | `on` after Phase 2 | `off` → `/m*` redirects to the classic portal | 2 |
| `CAMERA_QUALITY_GATE_MODE` | `enforce` | `advisory_only` | 3 |
| `COLLECTION_DOCS_PICKER` | `on` | `readonly` | 4 |
| `REVIEW_DECK_WRITES` | `on` | `readonly` | 5 |
| `MOBILE_DELIVERY_PILOT` | `off` | `on` exposes `/m/delivery` | 6 |

Every new flag is added to `src/env.ts` with a fail-safe default and to `.env.example`.

---

## 8. Open [PROD-VERIFY] items (cannot be settled from the repo)

Results from the r4 read-only checks (2026-12-23) are recorded inline; unchecked items still need an owner.

- [x] `RESEND_API_KEY` **unset** in Vercel Production; `PIM_SESSION_SECRET` **set** (64 chars). `STAFF_ADMIN_PASSKEY_SECRET` is set but only 11 chars → rotate after hours.
- [ ] `GHL_ECOM_CF_STATUS_MESSAGE` == `hzzyfjRFmLvuna74Smwe`. Set, but marked sensitive, so the value cannot be read from the CLI: **owner check**.
- [x] `has_table_privilege('anon', …)` on the seven `0086` tables: **true** today (RLS on, 0 policies, anon/authenticated hold S/I/U/D). `0095` fixes it.
- [x] All 78 `public` tables are owned by `postgres`. Default ACLs for **both** `postgres` and `supabase_admin` grant anon/authenticated on future objects; `0095`'s `ALTER DEFAULT PRIVILEGES` only fixes the `postgres` defaults.
- [x] `channel_sync.status` is a pg enum (`pending/success/failed`) with **no** CHECK constraint, so Practice skips the upsert entirely (done in 0a). `payload_hash` is null on every row.
- [x] Open DLQ count **65** (63 `vendor_qbo_id_missing` across **9** supplier keys). `WOO-30959` tender is **$27.28, refunded**, not 0 (see r4 note).
- [x] Review backlog: `sentinel_issues` open **61**; Mia approvals 163 pending / 124 approved.
- [x] `ecommerce_customer_documents` has **0 rows**, so the R4 `storage_bucket` default is trivially correct.
- [x] Function config: Fluid compute, standard memory, 300 s default timeout, region `sfo1`.
- [x] Passive GETs set no cookies; no existing cookie name collides with `ccpatio_m_session`.
- [x] EXIF/GPS on `product-images/showroom/*`: **0 objects exist**; the 5 newest `product-images` JPEGs carry no EXIF/XMP/IPTC.
- [x] `drizzle.__drizzle_migrations` stops at `0077` → apply `0094`–`0097` with targeted single-transaction scripts (r4).

---

## 9. Summary of corrections to the PDF

1. `0095` must **not** create `hub_staff_otp_challenges`; extend it additively and revoke grants on all 7 `0086` tables.
2. The 12 MP → 7.68 MP shrink is a **client, opt-in** OffscreenCanvas downscale (`workstation-asset-optimizer.ts:551`, `GuidedAssetUploadModal.tsx:413`), not a server bug.
3. GPS stripping is server-side after a presigned PUT into a **private** staging bucket. `product-images` is public, and showroom JPEGs already land there unstripped.
4. `sharp` alone (already installed) replaces `exifreader` + `piexifjs`.
5. `katana-catalog-bg` must be `scope:"env"`; the request-rate split belongs in the Postgres token bucket, not Inngest `throttle`.
6. The Ecom Status field is env-driven, written to the **Contact**, with `field_value` under the pinned `Version 2021-07-28`. Keep `field_value`.
7. The `WOO-#` opportunity match is a substring match, not exact, and the file is vault-adjacent.
8. Only MDM checks the catalog mode today, and it still writes success hashes in log mode. `pushSkuToWoo` and its callers do live writes with no mode check.
9. Failing to read a product's existing gallery still lets the push go ahead, and that replaces live multi-image galleries (`woo-catalog-sync.ts:2347`).
10. `src/proxy.ts` has no staff-token branch. `/m` needs one, and John and Yardi need an approver carve-out from the partner block.
11. `ecommerce_customer_documents.is_published` already exists (default true); customer PDFs live in the **private** bucket; a `slug` column is needed.
12. The public 3D page already exists at `/viewer/3d/[sku]`; AR hiding keys on `STAND_IN_3D_ENTRIES`, not the `.obj` extension.
13. There is no Liz question store; defer that card type.
14. The `:3105` `QA_EGRESS_BLOCK` preload is not committed; Phase 0 must commit it.
15. PDF export artefacts (`[span_XX]`) removed; the merged `/` and `/m` table rows are split.

### Refinements applied after review (R1–R4)

- **R1, inline `sharp` on commit:** GPS/XMP strip, upright rotation, full-res master promotion and the ≤ 2048 px `woo-web/{sha256}` copy all run synchronously inside `/api/m/photos/commit`, so thumbnails come back in the same response. Bytes still travel only by presigned PUT to the private `photo-intake` bucket. A 24 h sweeper removes abandoned intake objects, and `PHOTO_COMMIT_MODE=async` is the escape hatch.
- **R2, granular approver carve-out:** all 5 approvers (including `johns@`/`yardi@primeview.com`) are allowed on `/m`, `/m/review`, `/m/products`, `/m/capture` and the Customer PDFs shelf of `/m/docs`. Shop & Order Docs, `/m/delivery`, `/m/apps` (QBO/Clover modes), `/m/open` and all financial views stay internal-only. New routes are default-deny.
- **R3, dual cookie + header:** `/api/auth/otp/verify` sets a first-party `ccpatio_m_session` (`HttpOnly; Secure; SameSite=Lax`) for top-level `/m/*` navigations **and** returns the 30-day `staffToken` for `x-ccpatio-staff-token` on fetch and Server Actions. The embed CHIPS cookie is untouched.
- **R4, backward-compatible PDF streaming:** the `is_published` default stays `true`; `/m/docs` inserts `false` explicitly. A new `storage_bucket` column (default `product-documents`) lets `/docs/specs/[slug]` stream published PDFs, with 206 passthrough, from `product-specs` (new uploads) and `product-documents` (legacy).

---

## 10. After-hours deploy sequence (Phase 0a–0d + Phase 1)

Tonight ships as **two stacked PRs**. Do this after close of business. Do **not** run `drizzle-kit push`, Drizzle's batch migrator, or `git push` from a daytime session. Live Hub (`hub.ccpatio.com`) and the storefront (`www.ccpatio.com`) stay in log / Practice until each smoke test below is green.

Protected vault stays zero-touch for both PRs: `src/inngest/woo-order.ts`, `src/app/api/webhooks/woocommerce/route.ts`, Clover/QBO sagas, `src/server/ledger/**`.

### PR 1 — Phase 0a–0d (cut at `0526d93`)

- [ ] Pre-check `GET https://hub.ccpatio.com/api/health` = `200`.
- [ ] **Before merging PR 1**, run `npx dotenv -e .env.local -- npx tsx scripts/ops/ensure-asset-studio-buckets.ts` so the private `photo-intake` bucket exists (50 MiB, 6 image MIMEs: JPEG/PNG/WebP/HEIC/HEIF/AVIF, 0 client policies).
- [ ] Confirm Vercel Production env: `CATALOG_PUBLISH_MODE=log`, `WOO_CATALOG_PUBLISH_MODE=log`, and set `FEDEX_SHIP_PROFILE_BASIS_MODE=legacy_double_pad`. Flip to `auto` only after shop physical crate measurement / scale verification.
- [ ] Apply `0094_woo_media_attachment_map.sql` in one transaction (`BEGIN; SET LOCAL lock_timeout = '3s'; SET LOCAL statement_timeout = '30s'; <file>; COMMIT;`) then `npm run db:drift:live`.
- [ ] Merge / deploy PR 1 and smoke-test `/api/health`, the Practice badge on WooCommerce Sync, one photo upload, and one FedEx LTL quote.

### PR 2 — Phase 1 (`phase2/01-lanes-auth-grants`, stacked on PR 1)

- [ ] Apply `0095_security_grants_and_staff_otp.sql` in one transaction (`BEGIN; SET LOCAL lock_timeout = '3s'; SET LOCAL statement_timeout = '30s'; <file>; COMMIT;`) then `npm run db:drift:live`, then verify `SELECT has_table_privilege('anon','public.hub_staff_members','SELECT');` returns `false`.
- [ ] Confirm Vercel Production env: `ENABLE_STANDALONE_EMAIL_OTP=off`, `GHL_ECOM_STATUS_ROUTING=log`. Verify `GHL_ECOM_CF_STATUS_MESSAGE=hzzyfjRFmLvuna74Smwe`. Any GHL workflow that still reads Contact-level `ecom_status_message` must be pointed at `opportunity.ecom_status_message` **before** flipping `GHL_ECOM_STATUS_ROUTING=live`.
- [ ] Merge / deploy PR 2. Smoke-test `/api/health` = `200`, embed staff OTP sign-in, the Katana freshness badge (`<= 195m` green), and `katana-catalog-bg` registration in Inngest.
- [ ] Then enable `ENABLE_STANDALONE_EMAIL_OTP=1` for the Rob / Mia / Kian pilot.

Rollback: `CATALOG_PUBLISH_MODE=log` / `WOO_CATALOG_PUBLISH_MODE=log`; `FEDEX_SHIP_PROFILE_BASIS_MODE=legacy_double_pad`; `GHL_ECOM_STATUS_ROUTING=log`; `ENABLE_STANDALONE_EMAIL_OTP=off`; `GHL_ECOM_SYNC_MODE=log`.

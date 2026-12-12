# CC Patio — Hub Intelligence + 3D PBR V2 Unified Master Plan

**Status:** READ-ONLY architectural audit → build plan (awaiting Rob sign-off)  
**Commit audited:** `462064269c399572b668cdc2104c7a91a14a2467` (`origin/main`)  
**Canonical storefront:** `https://www.ccpatio.com`  
**Canonical Hub:** `https://hub.ccpatio.com`  
**Audit date:** 2026-12-12  
**Attestation:** `0` Woo writes · `0` Hub Postgres writes · `0` edits to pre-existing repo files · Woo REST creds only from Hub `vendor_credentials` (`service_name=woocommerce_rest`) with hostname assert `www.ccpatio.com` · `sql.end()` on every probe

**Companion seed artifacts (Downloads, not in repo):**
- `ccpatio-41sku-live-cert-2026-12-12.md` — Day-1 Sentinel seed (30 photo pairs, `#28191` backdrop suspect, mobile 3D race)
- `ccpatio-final-buynow-roster-and-missing-3d-2026-12-11.md` — 41 Buy Now roster + Hub GLB harvest note
- Existing parallel worktree `cursor/ai-copilot-pr1-cbac-0579` — CBAC foundation for Liz (do not merge blindly; wrap into PR #48)

---

## 0. Executive Verdict

| Pillar | Ready to build? | Blocker before PR #41 |
|---|---|---|
| **1 · Storefront Sentinel** | **YES** — Hub UI slot + cert seeds + `sharp`/`cheerio` exist | Local Drizzle 4-col drift; badge copy; GHL per-user identity for Accept audit |
| **2 · 3D PBR V2 + Before/After Studio** | **YES with toolchain installs** | Install `toktx` + `gltfpack`; Blender GPU already present |
| **3 · Liz Copilot** | **NO until auth handshake** | GHL iframe identity is shared-key + spoofable email today; Vercel AI SDK + LLM keys absent |

**Mia immediate value path:** PR #41 (schema sync) → PR #42 (Sentinel center-card + Tier-1 scanner) first. Do **not** wait on Blender/KTX or Liz.

---

## 1. Ground-Truth Readiness Scorecard

### 1.1 Storefront Catalog UI (exact paths)

| Surface | Path |
|---|---|
| GHL iframe entry | `src/app/embed/admin/master-catalog/page.tsx` (`dynamic=force-dynamic`, `maxDuration=60`) |
| Portal shell | `src/app/embed/admin/master-catalog/MasterCatalogClient.tsx` |
| Catalog UI | `src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx` — title **CC Patio · Storefront Catalog** |
| Top workspace tabs | `src/server/ecommerce/two-tab-portal.ts` → `Catalog` · `3D & Studio` · `Orders & Fulfillment` · `Sync & Health` |
| Catalog sub-tabs | `Products` · `Finishes & Add-Ons` · `Needs Review` · `Layout Preview` |
| Top-right chrome | `Stack Health` + `Activity Log & Undo` (`ActivityUndoDrawer.tsx`, `portal_audit_log`) |
| Website Families cards | `WebsiteFamilyCards.tsx` + `website-families.ts` |
| 3D studio today | `CadIntakeStudio.tsx` under `3D & Studio` → Upload Studio / Swatch Queue |
| Viewer route | `src/app/viewer/3d/[sku]/page.tsx` + `src/app/api/viewer/3d/[sku]/route.ts` |
| Plugin | `ccpatio-hub-shipping` **`v1.8.11`** (`HUB_SHIPPING_PLUGIN_VERSION`) — live PDP meta `1.8.11-zero-trust` |

**Website Families card layout (today):**
- **Left:** family title, `SIZE` / `CONFIGURATION` selects, variation summary + child SKU count
- **Right:** `+ Add Size / Arm / Left-Right`, `Sync Family to WooCommerce`
- **Center:** empty flex gap — **Sentinel center-card mounts here** (no layout rewrite)

### 1.2 Why the green pill says `Phase 1 (E-Commerce Buyable) (112)` / `BUY ONLINE · PHASE 1 · 112`

Ground truth from Hub + `buildWebsiteFamilyCards`:

| Metric | Count | Source |
|---|---:|---|
| Website Families (Phase 1) | **41** | `buildWebsiteFamilyCards` on `launch_phase='phase_1'` |
| Child FIN-* listing rows | **112** | `ecommerce_listings` active Phase 1 |
| Live Woo Buy Now parents (`category=626`) | **41** | Woo REST `x-wp-total: 41` |

**Root cause (code):**
- `LAUNCH_PHASE_SCOPE_LABELS.phase1_only = "Phase 1 (E-Commerce Buyable)"` in `launch-phase.ts`
- Pill appends `launchPhaseCounts.phase1` from `countLaunchPhases(listings)` — **counts child rows, not families**
- `STOREFRONT_COMMERCE_BADGE_LABELS.buy_online = "BUY ONLINE • PHASE 1"` also increments **per listing row** with a hero image

**Fix (PR #42 UI copy only — no data model change):**
- Scope toggle: `Phase 1 · 41 Families · 112 SKUs`
- Commerce legend: `BUY ONLINE · 41 Families` (or keep SKU count secondary: `41 Families · 112 purchasable SKUs`)
- Per-card subtitle already shows `{childCount} SKUs` — keep it

### 1.3 CRITICAL — GHL iframe identity / RBAC probe

**How Hub authenticates inside `app.gohighlevel.com/.../custom-menu-link/...` today:**

1. Shared location secret: `?key=` / `?access_key=` / `?embedKey=` validated against `GHL_EMBED_SECRET` (`src/lib/embed-auth.ts`).
2. Optional email merge field: `?email={{user.email}}` (also `ghlUserEmail` / `ghlUserId` via `embed-actor-params.ts`).
3. CHIPS cookie `ccpatio-embed-auth` + short-lived HMAC `embedToken` (`x-ccpatio-embed-token`) for Server Actions when third-party cookies die.
4. Allowlist: `canAccessEcommercePortal` / operator emails in `ecommerce-32-finish-roster.ts` (Mia, Kian, Alejandra, Paula, Rob, SuperAdmins). Partner emails ringfenced separately.
5. Hub Supabase sessions (`user_roles`) only when operator opens Hub outside pure GHL iframe.

**Verified gap (blocks Liz + Sentinel Accept audit):**

| Claim | Reality |
|---|---|
| Per-user GHL SSO identity cryptographically bound? | **NO** |
| `ghlUserId` / email on URL verified by GHL signature? | **NO** — plain query params; spoofable if secret URL leaks |
| Embed token carries GHL user email on pure iframe path? | **NO** — `mintEmbedSessionToken` only stamps identity when `hubSession && sessionEmail`; key-only GHL path mints **anonymous** embed token |
| Shared location-level session? | **YES** — anyone with the custom-menu-link URL + key can enter; email is optional soft allowlist |
| Activity Log actor | Uses `actor_email` / `actor_label` from client-supplied / session email — weak for forensic Accept/Fix |

**Required zero-friction handshake (design for PR #41/#48 — implement before Liz mutations):**

```
GHL custom menu URL (already supports merge fields):
  /embed/admin/master-catalog
    ?key=<GHL_EMBED_SECRET>
    &email={{user.email}}
    &ghlUserId={{user.id}}
    &ghlUserName={{user.name}}
    &iat={{timestamp}}          # optional
    &sig={{HMAC}}               # NEW — GHL workflow or Hub-minted via GHL Marketplace app

Hub SSR (resolveMasterCatalogEmbedAuth):
  1. Verify key (existing)
  2. Require email + ghlUserId (fail closed for Liz/Sentinel write paths)
  3. Verify sig = HMAC_SHA256(PIM_SESSION_SECRET, `${ghlUserId}|${email}|${iat}`)
     with ±5 min skew OR exchange one-time code via Hub /api/embed/ghl-handshake
  4. Map email → staff_profiles.role ∈ {exec_admin, cad_studio, showroom_cs}
  5. Mint embedToken claims: { email, ghlUserId, name, staffRole, exp }
  6. All Accept/Fix/Liz writes require verified claims — never trust body.actorEmail
```

Interim (PR #42 only): allow Sentinel **read/scan** on shared embed; gate **Accept / Suppress / Resolve** behind verified email claim or Hub Supabase session. Soft-prompt Mia/Rob to open Hub logged-in until handshake ships.

### 1.4 Database / Drizzle drift / workers / AI stack

| Check | Finding |
|---|---|
| Local `qa:schema-drift` | **FAIL** — 4 missing cols on `ecommerce_listings`: `is_active`, `storefront_disclaimer_html`, `storefront_install_pdf_url`, `storefront_faqs_json` (migration `0084` not applied to local test DB) |
| Live remote drift | **OK** — all `schema.ts` tables/columns present |
| Live Phase 1 rows | **112** active |
| `portal_audit_log` | Present — undo ledger (`undoable`, `before_state`, `after_state`, `batch_id`) |
| `finish_assets` table name | Actual table: **`ecommerce_finish_assets`** (not `finish_assets`) |
| Sentinel / Liz tables | **Absent** — to be created |
| Inngest | Installed `^4.18.1`; crons exist (`*/10` Woo reconciler, `0 6 * * *` health, `0 16 * * *` digest). Keys SET in `.env.local` |
| Upstash QStash | **Not installed / unset** — prefer Inngest for Sentinel schedules |
| Vercel Cron | No `crons` in `vercel.json` (regions `sfo1` only) — use Inngest cron `30 12 * * *` ≈ 5:30 AM MST |
| `sharp` | `^0.34.5` in **devDependencies only** — **must move to `dependencies`** for Vercel Tier-1 |
| `cheerio` | Present (HTML parse) |
| `three` | `^0.186.1` |
| Vercel AI SDK (`ai`, `@ai-sdk/*`) | **NOT installed** |
| LLM env keys | `OPENAI_*` / `GEMINI_*` / `ANTHROPIC_*` / `AI_GATEWAY_*` all **UNSET**; SEO assistant keys also UNSET |
| Existing AI stub | `src/server/pim/seo-assistant.ts` (OpenAI-compatible fetch) — not streaming Copilot |
| Parallel Liz work | Worktree branch `cursor/ai-copilot-pr1-cbac-0579` has CBAC packs/matrix — **fold into PR #48**, do not ship as parallel product |

### 1.5 Vercel / Next config

| Item | Value |
|---|---|
| Next.js | `16.3.2` (App Router) |
| React | `19.2.8` |
| `vercel.json` | framework nextjs, region `sfo1`, no function memory/timeout overrides |
| Route timeouts | Per-route `maxDuration` (master-catalog `60`, webhooks `60`, etc.) |
| Node (local probe) | `v24.15.0` — pin Vercel to **22.x** for Chromium/`sharp` predictability |
| Fluid Compute | Assume ON for Hub — **Sentinel Tier-2 browser function must be dedicated non-Fluid** with `@sparticuz/chromium` |

### 1.6 Windows 11 3D toolchain

| Binary | Status | Notes |
|---|---|---|
| Blender 5.1 | **PRESENT** | `C:\Program Files\Blender Foundation\Blender 5.1\blender.exe` (5.1.2) |
| Cycles devices | **CUDA + OPTIX** on `NVIDIA GeForce GTX 1660 Ti` (`use=True`); CPU present unused; `compute_device_type` reported `NONE` until Finisher v2 explicitly sets OPTIX/CUDA |
| `toktx` (KTX-Software) | **ABSENT** from PATH | Install: winget/`KTX-Software` MSI → add `bin` to PATH; verify `toktx --version` |
| `gltfpack` (meshoptimizer) | **ABSENT** from PATH | Install: download meshoptimizer release `gltfpack.exe` → PATH; verify `gltfpack` |
| Finisher v1 | `scripts/cad/hub-3d-finisher.py` + `src/server/cad/hub3dFinisher.ts` (PR #29) — live `_w3d_model_url` allowlisted under Supabase `cad-models/` |
| `@ccpatio/viewer-3d` | **Does not exist yet** — today Hub uses `@react-three/fiber` / `drei` ad hoc |

**Deterministic install commands (workstation):**
```powershell
# KTX-Software (toktx)
winget install --id KhronosGroup.KTX-Software -e
# meshoptimizer gltfpack — place gltfpack.exe on PATH, e.g.:
# https://github.com/zeux/meshoptimizer/releases → copy gltfpack.exe to C:\Tools\meshoptimizer\
[Environment]::SetEnvironmentVariable("Path", $env:Path + ";C:\Tools\meshoptimizer;C:\Program Files\KTX-Software\bin", "User")
toktx --version
gltfpack
& "C:\Program Files\Blender Foundation\Blender 5.1\blender.exe" --background --python-expr "import bpy; print(bpy.app.version_string)"
```

### 1.7 `ecommerce_finish_assets` (E-Commerce 32 + powders)

Table: `ecommerce_finish_assets` · Live e-com roster **32/32** rows present with `swatch_thumb_url` + `texture_2k_url` HTTP 200.

| Class | SKUs | Texture | Repeat notes |
|---|---|---|---|
| Powder (6 e-com) | `PWD-BLACK/WHITE/OIL-RUB-BRONZE/LITE-BEIGE/BONE/FANUC-GRAY` | 2048² studio | Solids → V2 `map=null` hex path OK |
| Sunbrella (16) | Canvas / Ritsy / Metamorphic / … / Precise Fawn / Kindle Silk (`FAB-KIN-SIL` DB display currently **Shelter White** — naming drift) | 2048² | Patterned: Cabana `7×7`, Ritsy `27×25.25`, Fawn/Kindle `8×8` |
| Ultraleather (4) | Beacon / Snowcap / Black Moor / Savanna | 2048² **synthetic_fallback** | Substrate `sub_ultraleather_pebble` |
| Dekton (6) | Aldem / Aura / Lumina / Strato / Edora↔Nilium label swap in DB | 2048² | Honed substrate `sub_dekton_honed` |
| Extra powder rows | `PWD-BRONZE`, `PWD-WILD-RICE` (placeholder) | — | Outside e-com 32 |
| Ironwood | **Not in finish_assets** | Add-on SKUs `ADDON-IRONWOOD-UPGRADE` / `FIN-ESY-MIS-ADDIRONWOOD` | Substrate `sub_ironwood_grain` still required for viewer |
| Tenjam Splash resins | **No finish_assets rows** | Product meshes only (Freelo splash OBJ) | Substrate `sub_rotomold_pe` |

Swatch thumbs: JPEG ~27–85 KB (practical ~512-class thumbs); DB stores `texture_width_px=2048` for albedos only — no explicit `512` column.

### 1.8 Elementor dual-gallery DOM (`/product/ocean-sofa/`)

GET-only HTML probe (`status 200`, ~2.9 MB Nitro HTML):

| Signal | Result |
|---|---|
| Hub build meta | `1.8.11-zero-trust` |
| `#ccpatio-mobile-3d-bridge-js` | Present |
| `elementor-hidden-desktop` | Present (mobile gallery branch) |
| `elementor-hidden-mobile` / tablet | Present (desktop gallery branch) |
| `woocommerce-product-gallery` class nodes | **21** (dual desktop/mobile trees duplicated) |
| Cert note | Mobile `390×844` first-paint can miss pill until gallery box non-zero — **ResizeObserver** in v1.8.12 |

**v1.8.12 mount contract:** observe active visible gallery (not `display:none` / zero box); `CLS=0`; keep lifestyle thumbs; `data-nitro-exclude="true"`; absolute WASM URLs; per-URL Nitro purge on REST push.

---

## 2. Complete 41-SKU Phase-1 Readiness Matrix

**Legend**
- **CAD tier A** = Harvested SketchUp/Collada/GLB already in Hub/Supabase (`model_3d_glb_url` and/or `cad-models/harvested|finished`)
- **CAD tier B** = Live `_w3d_model_url` OBJ plausibly 1:1 with that family’s primary size (filename/SKU aligned; not shared across distinct products)
- **CAD tier C** = **Stand-In OBJ** — shared `_w3d_model_url` across distinct products **OR** clear cross-size/cross-collection mesh (catalog vs mesh intent Δ ≫ ±1.5 in)

**Live facts (2026-12-12):** `_w3d_enabled=yes` on **41/41**; all live models are **`.obj`** (0 live `.glb` engines); Hub `model_3d_glb_url` present on **112/112** Phase-1 child rows (harvest/finished vault); `cad_asset_lineage_id` still **0** on Phase-1 rows.

### 2.1 Exact Stand-In OBJ list (C) — **7 SKUs**

| # | Woo ID | Family / SKU | Live `_w3d_model_url` basename | Why stand-in | Catalog vs mesh intent |
|---:|---|---|---|---|---|
| 1 | 30390 | Bravada Double Chaise `FIN-BRV-DOU-CHS-58X79` | `8-BRAVADA-single-chaise-lounge-1.obj` | Shared w/ Single (#27703) | Woo L 58 vs single 30 → **ΔL ≈ +28 in** |
| 2 | 8598 | Brooklyn Double Chaise `FIN-BRK-DOU-CHS-58X79` | `11-BROOKLYN-single-chaise-lounge-1.obj` | Shared w/ Single (#30439) | Woo L 58 vs single 38 → **ΔL ≈ +20 in** |
| 3 | 27816 | Ocean Double Chaise `FIN-OCN-DOU-CHS-58X79` | `21-OCEAN-single-chaise-lounge-1.obj` | Shared w/ Single (#30453) | Woo L 58 vs single 36 → **ΔL ≈ +22 in** |
| 4 | 30438 | Brooklyn Transitional Single `FIN-BRK-TRA-SGL-CHS-36X72` | `12-BROOKLYN-transitional-double-chaise-1.obj` | Shared w/ Double (#27748) | Woo L 36 vs double 48 → **ΔL ≈ −12 in** |
| 5 | 27813 | Ocean Loveseat `FIN-OCN-LOV-SOF-60X38` | `20-OCEAN-mini-loveseat-48-1.obj` | Shared w/ Mini (#30401) | Woo L 60 vs mini 48 → **ΔL ≈ +12 in** |
| 6 | 30467 | Milan T-Shaped Sofa `FIN-MLN-SOF-62X42` | `25-MILAN-double-sided-sofa-60-1.obj` | Shared w/ Double-Sided (#27849) | 62×42×22 vs 60×62×16 mesh intent |
| 7 | 27687 | Bravada Corner Chaise `FIN-BRV-COR-CHS-72X34-LS-PARENT` | `7-BROOKLYN-corner-chaise-72.obj` | **Cross-collection** Brooklyn mesh on Bravada | Geometry family mismatch (block Approve) |

**Shared URL groups observed:** 6 pairs (12 product endpoints) + 1 cross-collection filename stand-in (#7).

### 2.2 Watchlist (not auto-C, but Sentinel dim-lock must measure OBB)

| Woo ID | Family | Signal |
|---|---|---|
| 27660 | Bravada Armless Sofa | Parent uses `…armless-sofa-72-1.obj` while SKU stem `34X34` |
| 27836 | Milan Single-Sided Sofa | `…sofa-60-1.obj` on 72" parent |
| 27830 | Milan Ottoman | `…ottoman-42-x-34-1.obj` on `22X60` parent |
| 27902 | Ocean Coffee Table | `…56-x-28.obj` on `28X42` parent |
| 28191 | Taylor Chair | Filename `19-x-23` vs Woo dims `28×27×22`; **studio backdrop photo suspect** (`taylor-chair-img-3.jpg`) |

### 2.3 Full 41-family matrix (photos + CAD)

Photo flags seed from live cert 2026-12-12: **intra-dup 0** · **cross-SKU shared 63 edges / 30 pairs** · **CAD pixel suspect 1** (`#28191`) · archive **41/41**.

| Family (Website Families title) | Woo ID | Photo seed | CAD tier | Live model source | Hub GLB |
|---|---:|---|---|---|---|
| Bravada Armless Sofa | 27660 | cross-pair risk | B* watch | WP OBJ | Y |
| Bravada Club Chair | 9449 | cross-pair (coffee/club) | B | WP OBJ | Y |
| Bravada Coffee Table | 30852 | **high** shared SHA w/ chaise/club | B | Supabase finished OBJ | Y |
| Bravada Corner Chaise | 27687 | cross-pair | **C** | WP Brooklyn OBJ | Y |
| Bravada Corner Sofa | 27674 | — | B | WP OBJ | Y |
| Bravada Daybed | 27719 | — | B | WP OBJ | Y |
| Bravada Double Chaise | 30390 | shared att w/ Single | **C** | WP single OBJ | Y |
| Bravada Loveseat | 9455 | — | B | WP OBJ | Y |
| Bravada Ottoman | 28206 | — | B | WP OBJ | Y |
| Bravada Round Daybed | 30749 | — | B | WP OBJ | Y |
| Bravada Single Chaise | 27703 | donor mesh for Double | B (donor) | WP OBJ | Y |
| Bravada Sofa | 27650 | — | B | WP OBJ | Y |
| Bravada Swing | 28276 | — | B | WP OBJ | Y |
| Bravada Swivel Chair | 27630 | — | B | WP OBJ | Y |
| Brooklyn Double Chaise | 8598 | — | **C** | WP single OBJ | Y |
| Brooklyn Single Chaise | 30439 | donor | B (donor) | WP OBJ | Y |
| Brooklyn Transitional Double | 27748 | donor | B (donor) | WP OBJ | Y |
| Brooklyn Transitional Single | 30438 | — | **C** | WP double OBJ | Y |
| Dining Bench | 30777 | — | B | Supabase finished OBJ | Y |
| Fly Leg Bench | 28147 | — | B | WP OBJ | Y |
| Freelo Chair | 28325 | — | B | WP splash OBJ | Y |
| Lay'd Lounger | 28316 | — | B | WP OBJ | Y |
| Milan Club Chair | 27824 | — | B | WP OBJ | Y |
| Milan Double-Sided Sofa | 27849 | donor | B (donor) | WP OBJ | Y |
| Milan Ottoman | 27830 | watch dims | B* | WP OBJ | Y |
| Milan Single-Sided Sofa | 27836 | watch dims | B* | WP OBJ | Y |
| Milan T-Shaped Sofa | 30467 | shared SHA w/ Ocean coffee (cert) | **C** | WP double-sided OBJ | Y |
| Ocean Club Chair | 27787 | — | B | WP OBJ | Y |
| Ocean Coffee Table | 27902 | **high** shared / watch dims | B* | WP OBJ | Y |
| Ocean Double Chaise | 27816 | shared att w/ Single | **C** | WP single OBJ | Y |
| Ocean Loveseat | 27813 | shared att w/ Mini | **C** | WP mini OBJ | Y |
| Ocean Mini Loveseat | 30401 | donor | B (donor) | WP OBJ | Y |
| Ocean Ottoman | 28248 | shared hero set (cert) | B | WP OBJ | Y |
| Ocean Round Side Table | 27862 | — | B | WP OBJ | Y |
| Ocean Single Chaise | 30453 | donor | B (donor) | WP OBJ | Y |
| Ocean Sofa | 27796 | shared heroes w/ swivel/ottoman/coffee | B | WP OBJ | Y |
| Ocean Swivel Chair | 30812 | **high** shared heroes | B | WP OBJ | Y |
| Ripple Table | 28335 | — | A/B (Hub finished OBJ; Finisher v2 accent gate) | Supabase finished OBJ | Y |
| T Table | 27948 | — | B | WP OBJ | Y |
| Taylor Dining Chair | 28191 | **backdrop suspect** | B* | WP OBJ | Y |
| Two Shayz Loungers | 28326 | — | B | WP OBJ | Y |

\*Watchlist = run Gate A OBB before calling B “true 1:1”.

---

## 3. Three-Pillar Architecture (file-exact)

### 3.1 PILLAR 1 — Storefront Sentinel

#### Center-card UI (`WebsiteFamilyCards.tsx`)

Insert between left controls and right action cluster:

**Clean (`open_flags=0`):**
```
✓ Verified Live · {purchasable}/{variations} Purchasable · {n} Unique Photos · Mobile 3D · Swatches OK · Scanned {relative}
[↻ Scan]  [+ Comment]
```

**Attention (`open_flags≥1` or open comments):** bullet list with:
- `[✓ Accept]` → `sentinel_suppressions` fingerprint `sha256(family_id|check_code|artifact_sha256)` + `accepted_by` + optional reason → `portal_audit_log` undoable
- `[✎ Fix →]` deep-links:
  - Photos → Family Photo Drawer + highlight + Remove & Sync
  - Pricing → Aluminum MSRP variation table
  - Swatches → Finishes & Add-Ons
  - 3D → `3D & Studio` Before/After for SKU
- `[💬 Team Comment / ✓ Resolve]` → `family_comments`

#### Needs Review inbox

Reuse Catalog → `Needs Review` as Inbox Zero rollup:
- Filters: Photos · Pricing/Variations · 3D Visuals · Swatches/Cart · Team Comments
- Batch Accept for intentional collection lifestyle shares (writes suppressions)

#### Tier-1 Fast Scanner (`<3s` / 41 families on Vercel Node)

**Package:** `src/server/sentinel/tier1-scan.ts`  
**Deps:** `fetch`, Woo REST (DB creds), Hub Postgres, `sharp` dHash 64-bit, `cheerio`  
**Checks:** Al MSRP parity · `$0`/unpurchasable vars · intra dHash≤3 · cross-SKU shared hero/gallery · white-backdrop heuristic · swatch HTTP 200 + attachment integrity · `_w3d_enabled` + model/manifest HEAD · `/online-products/` 41/41 · seed Day-1 cert pairs

#### Tier-2 Deep Browser

| Path | Runtime | Job |
|---|---|---|
| Mobile `390×844` gallery + pillow cart math | Dedicated Vercel fn **non-Fluid** · `playwright-core` + `@sparticuz/chromium` · `maxDuration≥60` · bundle <50 MB | Inngest step |
| WebGL shader/pixel / VRAM | Workstation/CI GPU runner · signed upload to `sentinel_scan_runs` | Not on Fluid Node |

#### Triggers
1. `[↻ Scan Family]` / `[↻ Scan All 41 Buy Now]`
2. Inngest event **15s after** successful `Sync Family to WooCommerce`
3. Daily Inngest cron **`30 12 * * *`** (05:30 America/Denver)

---

### 3.2 PILLAR 2 — 3D PBR V2 + Before/After Studio

#### Decoupled substrate pipeline
- 8 shared `1024²` KTX2 UASTC+Zstd micro-substrates (names per brief)
- CIELAB gate: ΔL\*₉₅>14 or ΔC\*₉₅>6 → 0% albedo bump + shadow floor 0.03
- Albedos: 1024 mobile / 2048 desktop KTX2; solids `map=null`
- Sunbrella `MeshPhysicalMaterial`: sheen 0.78 / sheenRoughness 0.62 / sheenColor lerp

#### Finisher v2 (Blender 5.1)
- **Publish only** `cad-models/v2-candidates/<SKU>/<SKU>.<sha8>.glb` (`candidate_ready`)
- **Never** overwrite live `_w3d_model_url`
- Ripple `#28335` 3-tier sub-mesh classifier → `Fixed_Accent_Dark` `#18181A`; abort if unclassified ≥15%
- Cleanup order / sharp angles / UV0 inch / UV1 AO / `gltfpack -cc -kn -km -ke -vp 14 -vn 10 -vt 16` as specified
- Gate A: `scripts/cad/qa-assert-glb.py`
- Gate B: `tests/3d-qa/verify-glb-render.spec.ts`

#### `@ccpatio/viewer-3d`
New package: pure TS + Three.js · SubstrateCache clone · `aoMap.channel=1` · PMREM studio · contact shadow · iOS VRAM LRU · lazy `ARExporter.ts`

#### Hub `3D & Studio` Before/After
New sub-tab **Approval Studio**:
- Queue `1 of 41` · Left live OBJ legacy · Right v2 candidate · locked 60fps orbit · shared swatch/pillow bar · Desktop/Mobile toggle
- Stand-In Alarm blocks Approve on tier C / Gate A fail
- QR `?cc3d_preview=v2`
- Approve → `_ccpatio_3d_engine=hub_glb_v2` (keep `_w3d_model_url`)
- Revert `<3s` → clear engine meta + Sentinel refresh

#### Plugin `v1.8.12`
ResizeObserver gallery mount · suppress legacy W3D when `hub_glb_v2` / preview query · WAPF bridge · nitro-exclude · POSIX zip

---

### 3.3 PILLAR 3 — Liz Copilot

#### UX
- Header pill `Ask Liz` beside Stack Health / Activity Log
- Contextual Ask Liz on Sentinel bullets + Studio Gate failures
- Slide-over drawer (`src/components/liz/LizDrawer.tsx`) — does not cover family cards

#### Server RBAC (`ai` SDK `streamText` + `useChat`)
Resolve **verified** `staffRole` **before** tool registration:

| Role | People | Tools |
|---|---|---|
| `exec_admin` | Rob, Mia, Hamid, Kian | Full read (Sentinel, catalog, 3D QA, Woo/GHL orders, QBO/Clover summaries, Activity Log) + Confirm-gated writes |
| `cad_studio` | Alejandra | 3D/Gate/Finisher/finish specs/CAD notes only — **no** QBO/Clover/PII/price/Woo publish |
| `showroom_cs` | Christian, Heather, Paola | Spec/swatch/shipping quote `85260`/PDP health/order status — **no** ledgers/price mutations/credentials |

#### Guardrails
- Zero raw SQL — Zod tools → typed Hub services only
- Mutations require Confirm Action card or `confirmationToken`
- Audit: `actor: "<Name> via Liz"` in `portal_audit_log` + `liz_audit_events`
- Rate limit + token/cost telemetry per user

**Reuse:** CBAC packs from `cursor/ai-copilot-pr1-cbac-0579` as capability substrate; productize as Liz (not a second Copilot).

---

## 4. Database Migrations (additive only)

### 4.1 New tables (PR #41 / #42)

```sql
-- sentinel_scan_runs
id uuid PK,
trigger text CHECK (trigger IN ('manual_family','manual_all','post_sync','daily_cron')),
tier smallint CHECK (tier IN (1,2)),
scope jsonb not null,               -- { familyIds?: uuid[], allPhase1?: true }
started_at timestamptz not null,
finished_at timestamptz,
status text not null,               -- running|ok|failed
summary jsonb not null default '{}',
actor_email text,
actor_label text,
signed_artifact_url text            -- Tier-2 GPU runner uploads

-- sentinel_issues
id uuid PK,
scan_run_id uuid FK,
family_key text not null,
family_listing_id uuid,
check_code text not null,           -- PHOTO_CROSS_SHARE, MSRP_MISMATCH, STANDIN_MESH, ...
severity text not null,             -- info|warn|block
title text not null,
detail jsonb not null,
artifact_sha256 text not null,
fix_target text,                  -- photo_drawer|msrp_table|studio_ba|swatches
status text not null default 'open', -- open|accepted|resolved|suppressed
created_at timestamptz default now()

-- sentinel_suppressions
id uuid PK,
family_key text not null,
check_code text not null,
artifact_sha256 text not null,
accepted_by text not null,
accepted_at timestamptz default now(),
reason text,
UNIQUE(family_key, check_code, artifact_sha256)

-- family_comments
id uuid PK,
family_key text not null,
body text not null,
created_by text not null,
created_at timestamptz default now(),
resolved_at timestamptz,
resolved_by text

-- liz_audit_events
id uuid PK,
actor_email text not null,
actor_label text not null,
staff_role text not null,
tool_name text not null,
args_digest text not null,
confirmation_token text,
result_status text not null,
token_in int, token_out int, cost_usd numeric(10,6),
created_at timestamptz default now()
```

### 4.2 `ecommerce_listings` v2 candidate columns (PR #44)

```sql
ALTER TABLE ecommerce_listings
  ADD COLUMN IF NOT EXISTS model_3d_v2_candidate_url text,
  ADD COLUMN IF NOT EXISTS model_3d_v2_candidate_sha8 text,
  ADD COLUMN IF NOT EXISTS model_3d_v2_status text,          -- none|candidate_ready|approved|rejected
  ADD COLUMN IF NOT EXISTS model_3d_v2_gate_a jsonb,
  ADD COLUMN IF NOT EXISTS model_3d_v2_gate_b jsonb,
  ADD COLUMN IF NOT EXISTS model_3d_engine text,             -- legacy_obj|hub_glb_v2
  ADD COLUMN IF NOT EXISTS model_3d_standin boolean not null default false;
```

### 4.3 Staff role mapping (PR #41 or #48)

```sql
-- staff_profiles (or extend user_roles)
email text PK,
display_name text not null,
staff_role text not null CHECK (staff_role IN ('exec_admin','cad_studio','showroom_cs')),
ghl_user_id text,
active boolean not null default true
```

Seed: Rob/Mia/Hamid/Kian → `exec_admin`; Alejandra → `cad_studio`; Christian/Heather/Paola → `showroom_cs`.

---

## 5. Unified PR Roadmap (`PR #41` → `PR #49`) — LOCKED 2026-12-12

**Numbering collision resolved:** Red-Team brief PART V previously labeled finishes as `PR #43` and Finisher as `PR #44`. Canonical Hub sequence below **wins**. Companion brief: `docs/cc_patio_3d_pbr_configurator_architectural_brief.md`. Four production seams folded in: Sentinel automation precision · finish/substrate PBR registry · Finisher/viewer/studio gates · storefront plugin + Liz.

### PR #41 — Schema sync + Sentinel/Liz DDL + identity foundation ✅
- Native GHL OTP + `CHIPS` JWT / Sentinel DDL / sharp → dependencies

### PR #42 — Storefront Sentinel Center-Card + Tier-1 scanner + Needs Review inbox ✅
- Center-card · Needs Review · dHash / stand-in seed · Accept + Activity Log

### PR #43 — Sentinel Tier-2 Automation + `13 → 7` Stand-In Precision + Ghost WAPF Pillow Detector
- **Owner vs borrower precision:** when Phase-1 families share `_w3d_model_url`, compare Hub catalog `L×W×H` vs mesh/filename intent + collection/slug tokens (±1.5 in). Legitimate 1:1 mesh owners **PASS**; only the **7** confirmed borrowers stay Accept-locked (Bravada/Brooklyn/Ocean Double Chaises, Brooklyn Transitional Single, Ocean Loveseat, Milan T-Shaped Sofa, Bravada Corner Chaise).
- **Archive-grid false-positive fix:** trailing-slash + global slug dedupe + pagination-aware `/online-products/` (keep real missing-card/`404` fail-closed).
- **`duplicate_wapf_pillow_group`:** flag Hub Throw Pillow add-ons + legacy WAPF `"Pillow"`/`"Pillows"` field group; `[✎ Fix →]` deep-link.
- **Automation:** Inngest `sleep('15s')` after successful Sync Family → `runTier1FamilyScan`; daily cron **`30 12 * * *`** (5:30 AM MST).
- **MSRP diagnostic:** exact Hub vs Woo delta for `FIN-OCN-MIN-LOV-60X48` (read-only; Fix → variation pricing editor).
- **Gates:** `tests/pr43-sentinel-automation-and-precision.test.ts`; vitest · tsc · build; live 41-family scan proves Stand-Ins = **7**.

### PR #44 — Unified `ecommerce_finish_assets` (`Tenjam` + `Ironwood`) & 8 `UASTC` KTX2 PBR Substrates
- Additive columns: `material_family`, `substrate_id`, `target_slots`, `render_mode`, hex/repeat/KTX2/AR/CIELAB.
- Backfill **32** existing finishes; ingest Tenjam Splash (from live `#28325` Freelo / `#28335` Ripple WAPF) + `ACC-IRONWOOD-NAT`.
- Synthesize 8 seamless `1024²` normal/roughness substrates (`toktx --uastc 2 --zcmp 18`); `studio_showroom.hdr` (~38 KB warm travertine bounce).
- CIELAB frequency-separation gate; white albedo linear ceiling **0.84**; 1024/2048 KTX2 + 1024 JPEG AR; CORS immutable CDN.
- `src/lib/3d/materialPresets.ts` NeutralToneMapping presets.
- **Gates:** `tests/pr44-pbr-substrates-and-finishes.test.ts` (8 substrate + HDRI HTTP 200 CORS; 41-family finish coverage).

### PR #45 — Blender 5.1 Finisher v2.1 (OptiX / OIDN·CUDA fallback)
- `Fixed_Accent_Dark` 3-tier cavity; pinned-bottom `0.28"` cushion crown + `4mm` welt; canonical `Pillows_Square`/`Pillows_Lumbar` auto-anchor; OBB `U`=+X / $L_{max}$; Cycles `3.5mm` Bevel weld; 3-pass `UV1` RGB AO; OptiX `hero_poster.webp`; `gltfpack -vt 16`; Gate A → `cad-models/v2-candidates/`.

### PR #46 — `@ccpatio/viewer-3d` (Three.js `r170+`/`r187+`)
- `NeutralToneMapping` @ `1.06`; Studio Showroom vs Scottsdale Patio Sun (0-download toggle); `UV1` RGB AO `180ms` tween; 16/8-frame Halton Idle TAA → `0%` GPU; ≤48.2 MB iOS LRU; dynamic canvas `.usdz` Patio AR.

### PR #47 — Hub `3D & Studio` Before/After Approval Studio + Gates B/C
- Split-screen Before (.OBJ) vs After (PBR v2.1); Gate B `verify-glb-render.spec.ts`; Gate C `vision3dQaGate.ts` Gemini 2×2 contact-sheet Vision QA badge; Live Stage Pillow Preview Badge.

### PR #48 — `ccpatio-hub-shipping v1.8.12`
- ResizeObserver dual-gallery; `hero_poster.webp` zero-CLS; Added Pillow badge; `_w3d_enabled` interceptor; `data-nitro-exclude`; Wave 1–3 cutover.

### PR #49 — "Liz" Multimodal RBAC Copilot
- `@ai-sdk/google` `providerFactory.ts`; 5-min HMAC-SHA256 `actionProposalToken.ts`; `rehype-sanitize` drawer; role-isolated tools (`exec_admin` / `cad_studio` / `showroom_cs`).

---

## 6. Open Decisions — Rob Sign-Off Before PR #41

1. **GHL identity handshake:** Approve HMAC-signed menu URL (`email+ghlUserId+iat+sig`) vs building a small GHL Marketplace token exchange? (**Recommended:** HMAC menu URL first — zero friction, no GHL app review.)
2. **LLM provider for Liz:** OpenAI vs Anthropic vs Gemini vs Vercel AI Gateway? Keys currently **unset**; SEO assistant pattern favors OpenAI-compatible. (**Recommend:** Anthropic Claude via Vercel AI SDK for tool calling + prompt cache with CBAC packs.)
3. **Staff role roster:** Confirm Hamid/Kian = `exec_admin`; showroom trio emails; any PrimeView partner Liz access (**Recommend:** partners = no Liz / or read-only showroom pack).
4. **Toolchain installs on Rob’s workstation:** OK to install KTX-Software + `gltfpack` now? Blender 5.1 GPU already good.
5. **Sentinel Accept policy:** May Mia batch-accept intentional Ocean/Bravada lifestyle shares on Day 1 from the 30-pair cert list?
6. **Stand-in hard block:** Confirm the **7** C-list SKUs cannot be Approve&Publish until true SketchUp CAD lands (Corner Chaise Brooklyn mesh included).
7. **`sharp` production dependency:** Approve moving `sharp` from devDependencies → dependencies (required for Tier-1 on Vercel).
8. **Parallel AI PR:** Supersede/close draft AI Copilot PR1 as subsumed by Liz PR #48?
9. **Local DB:** Apply migration `0084` columns to local test Postgres before next `qa:lifecycle` (PR #41).
10. **FAB-KIN-SIL naming:** DB display `Shelter White` vs roster `Kindle Silk` — fix in finishes PR or leave?

---

## 7. Day-1 Sentinel Seed Checklist (from live cert)

Import as `sentinel_issues` with status `open` (or pre-suppressed where intentional):
- [ ] 30 cross-SKU shared photo pairs (63 edges; 39 exact SHA/attachment)
- [ ] `#28191` Taylor Chair `taylor-chair-img-3.jpg` white-backdrop suspect
- [ ] 7 stand-in mesh alarms (table 2.1)
- [ ] Mobile 3D ResizeObserver follow-up → tracked under PR #47 (not a Mia catalog defect)
- [ ] Intra-dup = 0 (no seed)
- [ ] Archive pagination 41/41 (green baseline)

---

## 8. Non-Goals / Hard Guards

- No live Woo `_w3d_model_url` overwrite by Finisher v2
- No `drizzle-kit push` against live
- No QStash requirement (Inngest only)
- No second Copilot brand alongside Liz
- No edits to dirty MTO/Clover/QBO ledger WIP
- Katana remains single live tenant
- Phase.lock for unrelated PR #31 must be cleared/replaced before implementation PRs land

---

## 9. Success Metrics

| Milestone | Metric |
|---|---|
| After PR #42 | Mia clears photo/pricing flags to Inbox Zero without spreadsheets |
| After PR #46 | ≥34/41 non-stand-in SKUs reviewable in Before/After; 7 stand-ins blocked |
| After PR #47 | Mobile 3D first-paint 41/41 without re-exec bridge |
| After PR #48 | Liz answers MSRP/swatch/3D questions with 0 hallucinated SKUs; cad_studio cannot invoke QBO tools |

---

*End of master plan — awaiting Rob approval to open PR #41.*

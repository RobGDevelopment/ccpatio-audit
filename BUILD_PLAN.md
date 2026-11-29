# BUILD_PLAN — `finishes-32-ready-resolve-ghost-conflicts-and-woo-pill`

**Base:** `HEAD` (`d328285`)  
**Mode:** edit (Track 2 locked)  
**Blast cap override:** true  
**Expected blast radius:** synced to the exact tracked dirty/new count before QCA (excludes `.cursor/aar.json`, `tolerance: 0`)  
**Target test:** `npx vitest run tests/finishes-32-ready-resolve-ghost-conflicts-and-woo-pill.test.ts`

## Intent

Strike K restores **32 / 32 `2048px Ready`** finishes (the previous strike parked 5 amber), proves every finish has its own photo/texture (no two finishes share a DSLR frame), clears the 6 stale pre-split `Needs Review` ghosts with a non-destructive **Keep Both**, relabels the misleading `Approved · Missing (1)` pill, fixes the stuck `Checking Woo…` badge, says `Install in WP Admin` for plugins that cannot be installed over REST, and quietly auto-refreshes a stale `Current Inventory` snapshot.

## Step-0 findings

### Media (all 16 `Fabrics/` DSLR frames opened + cross-checked against `finish_intake`, Storage and the live registry)

| Frame | What it visibly is | Owner |
|---|---|---|
| `PV205027.JPG` | rust/terracotta **Ritsy chenille-boucle** weave (identical weave to the teal Ritsy Rosemary `PV205066`) | `FAB-RIT-NEC` Ritsy Nectar (certified in `finish_intake`) — **not** flat Canvas Henna |
| `PV205019.JPG` | fine flat greige/cream canvas | `FAB-HER-PAP` Heritage Papyrus (certified in `finish_intake`; luminance far lighter than the tan Precise Fawn) |
| `PV205012.JPG` / `PV205081.JPG` | black/white shibori (Midori Stone) / bright white (Crush Snow) | off-roster — nothing to give Henna / Fawn |

Live registry (before): `FAB-CAN-HEN`+`FAB-RIT-NEC` both cite `PV205027`, `FAB-HER-PAP`+`FAB-PRE-FAW` both cite `PV205019` (distinct crops, same photo). 5 finishes (`FAB-BEA-ULT`, `FAB-SNO-CAP`, `FAB-BLA-MOO`, `FAB-SAV-ULT`, `PWD-FANUC-GRAY`) sit at `placeholder_lowres` (27/32 ready) with a flat 25 KB colour fill.

**Reference search:** no Ultraleather or Fanuc Gray frame exists in `HighRezImages/` (Fabrics 16, Dekton 6, PowderCoat 5), `processed/` (only the earlier synthetic placeholders), or Supabase Storage (`finishes/<SKU>/` holds ~25 KB flat fills). So the 7 finishes without a unique studio frame get a deterministic **Mill Reference** micro-texture.

### Mia ghosts

6 open `mia_resolution_items` — all 12 SKUs are distinct, active listings (`sku_a !== sku_b`, i.e. already split by migration `0067`): 3 barstool `-CNT`/`-BAR` pairs, `Moon Chair`/`Freelo`, `Laylo Lounger`/`Two Woosah`, `Armless Mini Loveseat`/`Mini Loveseat`. Option A/B on any of them would alias + archive a distinct product.

### Woo badge / WP plugin / Showroom

- `wooProbe` initialises to `probing`; the `tab === "sync"` effect re-fired `runWooProbe()` on every revisit and the awaited server action is queued behind other in-flight actions, so the green `Connected` badge could flip back to `Checking Woo…` and never settle (no timeout, no request guard).
- `TaxJar & APF` row returned `needs_fix` ("Amber Needs Auto-Fix") even though a `.zip` plugin cannot be installed over REST.
- `SalesStockView` only queued a background Katana sync on a manual click.

## Allowed paths (phase.lock)

`.cursor/phase.lock`, `.cursor/session-stamp.json`, `.cursor/aar.json`, `BUILD_PLAN.md`, `scripts/`, `src/app/`, `src/components/`, `src/lib/`, `src/server/`, `tests/`

## Live production guardrails

| Guard | Rule |
|-------|------|
| Env / deps | Do **not** edit `.env*` or `package.json`; leave `DOWNSTREAM_MUTATIONS=false` and all `*_LEDGER_MODE=log` untouched |
| SQL | Zero `DROP` / `TRUNCATE` SQL |
| DB scripts | Always `await closeDb()` + `process.exit(…)` |
| Mia conflicts | `keep_both` only: no `sku_aliases` rows, no price writes, no archives; undoable `portal_audit_log` entry per item |
| BOM-free JSON | `.cursor/phase.lock` + `.cursor/session-stamp.json` written via Node `fs.writeFileSync(..., "utf8")` |

## Workstreams

1. **WS1 — 32/32 `2048px Ready` + unique photos (P0)**
   - `scripts/ops/lib/mill-reference-textures.ts`: seeded pure renderers — `renderUltraleatherPebble` (jittered-Voronoi domed pebbles, upper-left light, per-pebble tone), `renderPowderCoatSpeckle` (orange-peel + grain + sparse specks), `renderSunbrellaCanvasWeave` (8 px plain weave → exactly 2 px at 512). Mean colour == roster hex; isotropic, no stripes/waves/borders.
   - `scripts/ops/remediate-32-finishes-and-ghost-conflicts.ts` (`--dry-run` / `--apply`): audits 32/32 with `detectPollutedSwatchFrame` + `detectSwatchEdgeBorderOrSliver` + `detectSyntheticWaveOrGradient`; renders 2048 (q92) + 512 (q90) for `FAB-BEA-ULT`, `FAB-SNO-CAP`, `FAB-BLA-MOO`, `FAB-SAV-ULT`, `PWD-FANUC-GRAY`, `FAB-CAN-HEN`, `FAB-PRE-FAW`; uploads (`upsert`, `cacheControl: "31536000"`); sets `texture_width_px = texture_height_px = 2048`, `quality_status = photoshoot_verified`, `source_type = synthetic_fallback` (Lightbox shows "Synthetic Reference"), `source_filename = "Mill Reference · Replace w/ Studio Photo"` (Ultraleather/Gray) or `"Mill Reference · Sunbrella Weave"` (Henna/Fawn). Aborts before any write unless the projected set has 32 distinct hashes and no shared DSLR frame.
2. **WS2 — Ghost conflicts + `Needs Price Review` (P0)**
   - `isGhostMiaConflict` (`mia-resolution.ts`): `sku_a !== sku_b` OR identical prices. Script resolves each open ghost with `resolved_choice = "keep_both"` only when both SKUs have an active listing.
   - `miaApprovedBadge` (`mia-resolution.ts`) + `EcommerceCertificationPortal.tsx`: build/crate/price complete + open conflict → **`Needs Price Review`** (click jumps to `Needs Review`); `MiaResolutionCards` shows `Resolved · Keep Both`.
3. **WS3 — Woo pill + WP plugin label (P1)**
   - `runWooProbe`: request counter, `try/catch/finally`, 10 000 ms client timeout, and the `sync` tab effect only probes while not already `ok`/in-flight; `Test Woo Connection` and `Save & Connect WooCommerce` remain the only explicit re-probes (save supersedes in-flight probes).
   - `woo-store-provisioner.ts`: new `install_in_wp_admin` status + pure `classifyTaxjarApfBridge`; row `TaxJar & APF Bridge Audit` (and the bridge-plugin row when the plugin is absent) → amber **`Install in WP Admin`** with the crisp upload/activate/TaxJar/QBO instruction. `ShippingTaxjarConsole.tsx` maps the new status.
4. **WS4 — Showroom stale snapshot (P2)**: `SalesStockView.tsx` one-shot `autoRefreshFiredRef` mount effect → `void queueBackgroundRefresh()` when `badge.shouldQueueBackgroundSync === true`.
5. **WS5 — Verification**: `tests/finishes-32-ready-resolve-ghost-conflicts-and-woo-pill.test.ts`, live `--apply` proof, Strike E/F/G/H/I/J suites, `tsc --noEmit`, `lint`, `qa:phase1-build`, BOM-free `phase.lock` / `session-stamp.json`, `emit.mjs` + `qca.mjs` → `CERTIFIED`.

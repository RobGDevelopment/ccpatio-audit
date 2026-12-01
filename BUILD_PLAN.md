# BUILD PLAN — ops-capabilities-and-photoreal-studio

| Field | Value |
| --- | --- |
| Program ID | `ops-capabilities-and-photoreal-studio` |
| Status | **Complete** — Gate 0 / A–F + G1–G5 certified (`expansion-discovery-certify` closes the program) |
| Foundation | Phases A–F of `institutional-ops-workspace-hardening` (ops IA, env/preflight, 3D/AR pipeline, FedEx + Will Call Phoenix, order ledger visibility, schemas/health/playbooks) |
| Binding truth | `FINAL_INTEGRATION_ROADMAP.md` (overrides legacy bans); blueprint remains binding where roadmap is silent |
| Stack ground truth | Next.js 16.3.2 · App Router · Drizzle · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Current phase.lock | `expansion-discovery-certify` (Phase G5) — explicit `allowed_files` only; `base_ref: HEAD` |
| Overall blast radius | High (operator UX + capability registry + photoreal viewer + factory cut/build staging). Data mutations stay fail-closed. |

---

## Intent

Expand daily operator UX and capabilities, fix confusing/contradictory copy, achieve real-world photorealism in the Hub 3D/AR viewer, give operators fail-closed checkmark toggles for shipping methods and optional features, generate staged cut lists / shop build plans from CAD meshes, and surface high-leverage codebase expansions—**without risking live catalog, storefront, Katana, or QBO (CC Patio Scottsdale LLC) data**.

Primary goals:

1. Expand daily operator UX and capabilities
2. Fix typos, contradictions, and AI-sounding copy
3. Achieve real-world photorealism in 3D/AR (advance React Three Fiber / Three.js—not a WordPress plugin)
4. Operator checkmark toggles for shipping/pickup methods and safe capability add-ons
5. Cut file & accurate shop build plan generation (staged for factory review only)
6. Surface codebase expansion opportunities and certify with `qa:lifecycle`

---

## Data Protection Charter (mandatory on every phase)

These rules are non-negotiable. Every phase must satisfy them before certification.

### Hard bans (never violate)

1. **No `drizzle-kit push`** against live/shared databases. Schema changes are **additive migrations only** (`drizzle-kit generate` → review SQL → `drizzle-kit migrate` when authorized).
2. **No DROP / wipe / truncate** of hub catalog, orders, ledger rows, or paid-order history. A ledger failure is **retried**, never rolled back by deleting a paid order.
3. **Katana is a single live tenant** — no sandbox. Any Katana write stays behind `DOWNSTREAM_MUTATIONS === "true"` and explicit pre-flight.
4. **Do not flip** `DOWNSTREAM_MUTATIONS`, `WOO_LEDGER_MODE`, `QBO_LEDGER_MODE`, `CLOVER_LEDGER_MODE`, or Path A/B sync modes as a side effect of UI work or capability checkboxes. Badge and lock them; never silently promote `log` → `live`.
5. **Preserve catalog ↔ order isolation**: product/gallery curation must not share mutation paths with order replay, Katana SO/MO push, or QBO posting.
6. **Forbidden architecture** (roadmap still forbids): V8 custom outbox, Redis CCR leases, `effect_claims`, Trigger.dev, DLQ UI `/api/admin/redrive`, JSONB BOM trees, visual field mappers, auto-Approve of catalog products from CAD.
7. **Cut files & shop build plans stay staged/drafted for factory review** (Factory Airlock / cut cards / BOM preview). Generated outputs from `.glb` / `.dae` must **not** silently mutate live Katana MRP recipes or auto-publish to WooCommerce.

### Protect-the-data procedure (run before any write-capable feature)

| Step | Action |
| --- | --- |
| P0 | Confirm target host badges (Staging vs Production Woo, Hub env, ledger modes) match operator intent. |
| P1 | Take a read-only snapshot for the blast radius (`catalog:backup-live` or equivalent scoped export) when the phase touches catalog SKUs, 3D assets, cut lists, or sync targets. |
| P2 | Dry-run / `log` mode first: pre-flight summary shows counts, SKUs, destinations; zero downstream writes. |
| P3 | Idempotency keys must already exist or be added **before** enabling retry/replay UI (event ID + Katana `order_no` + QBO `requestid`). |
| P4 | Plain-English errors only in operator UI — map Zod/SQL/API dumps through existing portal error helpers; never surface raw query text. |
| P5 | Certify with `npm run qa:lifecycle` (and the phase target test). Exit code 2 from QCA stays **DEFECT_REJECTED**. |

### Capability checkbox hard guardrail

Operator capability and shipping-method checkboxes control **enabled UI/routing within safe bounds only**. They never silently flip `DOWNSTREAM_MUTATIONS`, `WOO_LEDGER_MODE`, `QBO_LEDGER_MODE`, or `CLOVER_LEDGER_MODE` from `log` to `live`.

---

## Codebase grounding (plan vs repo)

| Brief / aspiration | Reality in repo | Plan consequence |
| --- | --- | --- |
| Foundation A–F certified | A–F of prior program shipped; this program owns G1–G5 | Gate 0 satisfied before G1 lock |
| Capability checkboxes | Shipping policy + `operator-capabilities.ts` registry pattern | Extend shipping policy + Sync UI checkboxes; fail-closed defaults |
| Photoreal viewer | R3F + HDRI + ContactShadows + ACES exist; materials largely hex-tint; no `frameloop="demand"`; finish maps not wired into viewer | Bind `ecommerce_finish_assets` PBR maps; studio controls; demand frameloop |
| Batch GLB matcher | Woo SKU matcher + `glb-mesh-inspect` exist; no multi-file GLB→SKU UI | New matcher reuses those modules |
| GHL userId fallback | Hold actor supports explicit showroom operator continuation | Never silent ghost; one-click Continue as Showroom Operator |
| Fly Ang / Half Ang naming | Half Back / Fly Leg stem collision historically in `sku-engine.ts` | Split stems + clarify display labels |
| Solana address | Hub SSOT is **312 S. Cedros Ave** | Keep 312; fix any contradictory copy |
| Cut list from mesh | DAE/GLB weldment parsers, hygiene confidence, airlock, cut cards, shop-drawing exist | Phase G4 reuses them; adds capability gate + `exact_cad` vs `glb_mesh_estimate` |

### Improvements this program adds beyond the source brief

1. Canonicalize material slot keys (`frame_finish` / `cushion_fabric` / `table_top` / `accent_accents`) with legacy aliases before PBR work.
2. Reuse finish asset vault (`texture_2k_url`, `normal_map_url`, `roughness_map_url`) instead of a WordPress plugin or parallel texture store.
3. Modular capability registry: each add-on declares `id`, `label`, `category`, `defaultEnabled`, dependencies, and `canActivate()` / `healthCheck()`.
4. Collapsible Edit Details drawer + summary strip; retire or remount dead `Product3dMediaDrawer` import.
5. Viewer empty-state contract instead of bare `notFound()` when GLB is missing.
6. Display-only title case for Woo customer names (search stays case-insensitive).
7. Plugin ZIP parity banner whenever shipping method checkboxes change.
8. White Glove remains Order Desk / `logistics_settings` until an explicit Woo rate ID is added—checkbox enables desk/dispatch UX only, not fake $0 freight.
9. Cut/build generation is airlock-staged only; prefer exact DAE when paired CAD exists.

---

## Program phases (execute in order)

Each phase needs its own `.cursor/phase.lock` with the listed `allowed_files` before implementation. Do not widen the lock mid-phase.

---

### Gate 0 — Close foundation Phase F

| Field | Value |
| --- | --- |
| Gate ID | `close-schemas-health-playbooks` |
| Intent | Certify Phase F of the prior program; clear or replace `.cursor/phase.lock` before expansion |
| Target test | Phase F target tests + `npm run qa:lifecycle` + QCA exit 0 |
| Blast radius | 0 (certification / lock handoff only) |

#### Outcomes

1. `schemas-health-playbooks` QCA-certified (exit 0 only; never elevate DEFECT_REJECTED).
2. `PROJECT_STATE.md` records foundation A–F complete and this program as active.
3. No G1+ implementation edits until Gate 0 is done.

#### Acceptance

- Raw `npm run qa:lifecycle` exit 0 for Phase F closeout.
- New phase.lock may be written for **G1** only after Gate 0.

---

### Phase G1 — `ops-copy-capability-toggles`

| Field | Value |
| --- | --- |
| Phase ID | `ops-copy-capability-toggles` |
| Wave | 1 — UX, copy & checkmark capability toggles |
| Intent | Clean typos/labels; fix swatch material-class mismatches; add shipping + optional capability checkboxes; Order Desk operator fallback; harvest preflight clarity |
| Target test | `npx vitest run tests/embed-copy-guard.test.ts tests/operator-capabilities.test.ts` (+ shipping policy / hold-actor fallback coverage) |
| Blast radius | 8 (UI + `vendor_credentials` JSON policy; **no** ledger mode flips) |

#### Outcomes

1. **Swatch material class consistency**: Powder Coat never renders cushion/fabric specs; Fabric / Dekton never mislabel class; fix `PowderCoat` chip → `Powder Coat`.
2. **Naming & action labels**: clarify Half Back vs Fly Leg (split `FLY-BST` stem collision); title-case customer display names; replace ambiguous harvest labels with `Preview Pull (Dry Run)` / `Queue Fill-Blank Pull` (plain English).
3. **Health & status alignment**: separate configured lane mode (`log` / `live`) from probe status; hide raw env var names behind expandable **Technical Details**.
4. **Shipping & pickup checkboxes** (extend `shipping-pickup-policy.ts` + Shipping Console):
   - FedEx LTL Curbside Freight (Residential / Liftgate)
   - Will Call — Factory Phoenix, AZ (85043)
   - Showroom Pickup — Scottsdale, AZ
   - Showroom Pickup — Solana Beach, CA (**312 S. Cedros Ave**)
   - White Glove / Inside Placement as **desk/dispatch capability** (not silent Woo $0 freight)
   - Changing methods shows whether Woo plugin ZIP regen/deploy is required; never silent $0 freight when dims missing
5. **Operator capability registry** — new `src/server/ecommerce/operator-capabilities.ts` (typed manifest + `vendor_credentials` persistence), Sync UI checkboxes, fail-closed defaults. Register at least:
   - `3d_viewer_studio_controls`
   - `batch_glb_auto_match`
   - `order_desk_operator_fallback`
   - `verbose_health_probe_details`
   - `cad_cut_list_and_build_plan` (**default OFF**; unlocks Phase G4 UI only)
6. **Order Desk / Showroom GHL fallback**: missing iframe `userId` → one-click **Continue as Showroom Operator** (never silent ghost).
7. **Safe pre-action scope preview** for Pull Copy / Photos & 3D from Woo: matching SKU counts, read-only vs write fields, protected assets/edits before Apply (unify with Phase B preflight patterns where practical).

#### Allowed files (proposed lock)

```
src/server/ecommerce/operator-capabilities.ts
src/server/ecommerce/shipping-pickup-policy.ts
src/server/ecommerce/storefront-swatches.ts
src/lib/sku-engine.ts
src/lib/intake-crop-math.ts
src/server/ghl/hold-actor.ts
src/lib/embed-actor-params.ts
src/app/embed/layout.tsx
src/app/embed/order-desk/**
src/app/embed/showroom/**
src/app/showroom/**
src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx
src/app/embed/admin/master-catalog/ecommerce/ExecutiveStackHealthStrip.tsx
src/app/embed/admin/master-catalog/ecommerce/IntakeMediaStudio.tsx
src/app/embed/admin/master-catalog/ecommerce/WooHarvestDiffModal.tsx
src/app/embed/admin/master-catalog/ecommerce/SystemHealthDrawer.tsx
src/app/embed/admin/master-catalog/actions.ts
src/components/shipping/ShippingTaxjarConsole.tsx
src/server/shipping/woo-checkout-quote.ts
src/server/shipping/woo-shipping-plugin-zip.ts
tests/embed-copy-guard.test.ts
tests/operator-capabilities.test.ts
tests/**/*shipping*
tests/**/*hold*
docs/sop/ENV_AND_PREFLIGHT.md
docs/sop/SHIPPING_AND_WILL_CALL.md
BUILD_PLAN.md
PROJECT_STATE.md
.cursor/phase.lock
```

#### Data protection

- Policy JSON in `vendor_credentials` only; no ledger env writes from checkboxes.
- Harvest Apply remains fill-empty / operator-lock respecting; dry-run before write.

#### Acceptance

- Operators can toggle shipping methods and optional capabilities without affecting ledger modes.
- Missing GHL userId no longer dead-ends without a clear CTA.
- Copy/swatch/health guards pass; `npm run qa:lifecycle` exit 0.

---

### Phase G2 — `drawer-glb-batch-ergonomics`

| Field | Value |
| --- | --- |
| Phase ID | `drawer-glb-batch-ergonomics` |
| Wave | 1 — continued |
| Intent | Streamlined Edit Details drawer + direct/batch GLB attach with SKU matching |
| Target test | Portal drawer + GLB batch unit tests; Playwright attach path on catalog grid |
| Blast radius | 7 (catalog UI + upload commit; **no** auto-Approve) |

#### Outcomes

1. **Edit Details drawer** (`PortalProductDrawer`): collapsible sections for Freight Packaging, 3D & Gallery Studio, Sub-Builder / Add-On Checkboxes, and Customer Description / copy; top summary strip (SKU, dimensions, 3D readiness, approval status); sticky save bar retained.
2. **Direct .GLB / .USDZ binding**: one-click Attach / Upload on rows showing 3D/AR not ready or `+ Stage Media / 3D`, with automatic SKU pre-fill.
3. **Batch .GLB Matcher**: preview filenames against matching SKUs and mesh bounds (`glb-mesh-inspect`) before commit; gated by `batch_glb_auto_match` when that capability is off.
4. Remount or formally retire unused `Product3dMediaDrawer` import so 3D entry points are single-path.

#### Allowed files (proposed lock)

```
src/app/embed/admin/master-catalog/ecommerce/PortalProductDrawer.tsx
src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx
src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx
src/app/embed/admin/master-catalog/ecommerce/Product3dMediaDrawer.tsx
src/app/embed/admin/master-catalog/ecommerce/IntakeMediaStudio.tsx
src/app/embed/admin/master-catalog/MasterCatalogClient.tsx
src/app/embed/admin/master-catalog/actions.ts
src/app/api/assets/commit-upload/route.ts
src/lib/intake/glb-mesh-inspect.ts
src/server/ecommerce/woo-sku-matcher.ts
src/server/ecommerce/operator-capabilities.ts
tests/**/*drawer*
tests/**/*glb*
tests/e2e/**
docs/sop/ADD_3D_MODEL.md
BUILD_PLAN.md
PROJECT_STATE.md
.cursor/phase.lock
```

#### Data protection

- Uploads write vault URLs + listing columns only after operator confirm; no Woo auto-publish from attach.
- Batch matcher is preview-then-commit; no silent overwrite of locked operator fields.

#### Acceptance

- Operator can manage media/dims without scrolling past every add-on toggle.
- Row attach and batch matcher work with SKU prefill/bounds preview.
- `npm run qa:lifecycle` exit 0.

---

### Phase G3 — `photoreal-viewer-pbr-studio`

| Field | Value |
| --- | --- |
| Phase ID | `photoreal-viewer-pbr-studio` |
| Wave | 2 — Photorealistic 3D viewer & automated asset prep |
| Intent | Advance Hub React Three Fiber / Three.js viewer to real-world PBR + studio controls (WordPress only embeds `/viewer/3d/[sku]?embed=1`) |
| Target test | Viewer/PBR unit tests; 3D e2e smoke; mesh/scale guards |
| Blast radius | 9 (viewer + finish binding + optional additive schema only if required) |

#### Outcomes

1. **Automated pre-flight & asset prep**: normalize incoming `.glb` / `.obj` (floor pivot y=0, real-world scale validation, paired `.USDZ` verify, map/tag mesh groups to four slots: Frame Powder Coat, Cushion Fabric, Tabletop Stone (Dekton), Accent / Welt). Reuse `obj-to-glb`, `glb-usdz-convert`, `woo-3d-asset-pipeline`.
2. **Canonical slot keys** with legacy aliases before material work (`frame_finish`, `cushion_fabric`, `table_top`, `accent_accents`).
3. **PBR per finish type** via finish asset maps (not hex-only tint):
   - Frame Powder Coat — satin/textured, controlled roughness, subtle clearcoat/metallic
   - Cushion Fabric — weave albedo + normal/bump + high roughness, metalness 0
   - Tabletop Stone (Dekton) — grain color + roughness + subtle bump/normal
   - Accent / Welt — dedicated contrast welting
4. **Studio & patio lighting + camera**: Environment HDRI + key/fill + ACESFilmicToneMapping + ContactShadows; lighting presets (Outdoor Patio, Showroom Studio, Soft Daylight); exposure / env rotation; camera presets (3/4, Front, Top / Detail, Reset **R**); Raw vs Studio PBR compare.
5. **Studio Controls bar** on `/viewer/3d/[sku]` gated by `3d_viewer_studio_controls`.
6. **On-demand rendering**: `frameloop="demand"` with `invalidate()` on camera/prop changes.
7. **Swatch→texture library**: map certified finishes to reusable PBR sets; viewer query params pass finish SKUs (not only hex).
8. **Viewer empty-state contract** when GLB missing (plain English + one CTA)—not a bare `notFound()` dead end.

#### Allowed files (proposed lock)

```
src/components/viewer/PhotorealisticProductViewer.tsx
src/components/viewer/PhotorealisticProductViewerLazy.tsx
src/app/viewer/3d/**
src/app/api/viewer/3d/**
src/server/ecommerce/woo-3d-asset-pipeline.ts
src/server/ecommerce/glb-usdz-convert.ts
src/server/ecommerce/obj-to-glb.ts
src/server/assets/finish-assets.ts
src/server/ecommerce/storefront-swatches.ts
src/server/ecommerce/operator-capabilities.ts
src/lib/intake/glb-mesh-inspect.ts
src/app/embed/admin/master-catalog/ecommerce/Product3dMediaDrawer.tsx
src/server/db/schema.ts
src/server/db/migrations/**
tests/**/*3d*
tests/**/*glb*
tests/**/*viewer*
tests/e2e/**
docs/sop/ADD_3D_MODEL.md
BUILD_PLAN.md
PROJECT_STATE.md
.cursor/phase.lock
```

#### Data protection

- Additive schema only if validation/binding columns are required; never delete prior GLB/USDZ until new pair verifies.
- No auto-Approve / auto-publish to Woo from CAD or 3D conversion.

#### Acceptance

- Finish switches update surfaces with real maps; studio controls and demand frameloop work.
- Preview 3D / AR remains one-click from catalog.
- `npm run qa:lifecycle` exit 0.

---

### Phase G4 — `cad-cut-list-and-build-plan`

| Field | Value |
| --- | --- |
| Phase ID | `cad-cut-list-and-build-plan` |
| Wave | 2/3 — Cut file & accurate build plan generation |
| Intent | Generate cut lists and shop build plans from `.glb` / paired `.dae`, with source-accuracy tags, **staged only** for factory review |
| Capability gate | `cad_cut_list_and_build_plan` in operator registry (fail-closed; default OFF) |
| Target test | Vitest: DAE/GLB extract + accuracy tags; Playwright: airlock / cut-card / BOM preview when enabled, blocked when disabled |
| Blast radius | 8 (factory BOM / cutlist libs + airlock UI; **no** live Katana/Woo mutation) |

#### Outcomes

1. **Operator capability toggle**: `cad_cut_list_and_build_plan` registered and enforced via `canActivate()` on generation routes/actions; checkbox never touches ledger/mutation env modes.
2. **Mesh-to-cut-list & build plan extraction** — reuse `glb-mesh-inspect.ts`, `parse-glb-weldment.ts`, `parse-dae-weldment.ts`, family templates / hygiene, and factory BOM airlock modules to extract bounds, tube segments, profiles, sub-assemblies and produce:
   - **Cut lists** — tube lengths, angles/cuts, profile/material tags, hardware / fabric / Dekton notes (existing `cut_list` JSON shapes where possible)
   - **Shop build plans** — fabrication steps, weld/assembly sequence, finishing notes (extend `shop-drawing.ts` / BOM preview; no parallel PDF stack)
3. **Source-accuracy & confidence tagging** on every generated line / plan section:
   - `exact_cad` — DAE weldment / stated component measurements
   - `glb_mesh_estimate` — GLB AABB / mesh heuristics
   - Map onto (or extend) hygiene confidence (`stated` / `inferred` / `low`) without losing the operator-facing distinction
4. **Review & output surfaces** — stage drafts only into:
   - `/admin/factory-airlock`
   - `/factory/cut-cards/[token]`
   - Factory BOM workbench / embed wizard preview
   - **Hard ban:** no silent write to live Katana MRP recipes; no auto-publish to Woo; no auto-Approve from CAD/GLB conversion
5. **Tests** — extractors + accuracy tags unit-covered; Playwright smoke for enabled vs disabled capability.

#### Allowed files (proposed lock)

```
src/server/ecommerce/operator-capabilities.ts
src/lib/intake/glb-mesh-inspect.ts
src/lib/sketchup-cutlist/**
src/server/factory-bom/**
src/app/admin/factory-airlock/**
src/app/factory/cut-cards/**
src/app/admin/factory-bom/**
src/app/embed/factory-bom/**
tests/**/*cut*
tests/**/*dae*
tests/**/*glb*weld*
tests/**/*airlock*
tests/e2e/**/*factory*
docs/sop/**
BUILD_PLAN.md
PROJECT_STATE.md
.cursor/phase.lock
```

#### Data protection

- Outputs are draft/staged; dual-approval / airlock release paths unchanged.
- Capability OFF → generation UI and server actions refuse.
- Prefer paired DAE for `exact_cad`; never present mesh estimates as verified factory lengths without the tag.

#### Acceptance

- Phoenix operators see verified vs estimated clearly on cut cards / airlock drafts.
- Enabling the capability is required before generation; live Katana/Woo remain untouched by mesh extract alone.
- `npm run qa:lifecycle` exit 0.

---

### Phase G5 — `expansion-discovery-certify`

| Field | Value |
| --- | --- |
| Phase ID | `expansion-discovery-certify` |
| Wave | 3 — Codebase expansion discovery & full certification |
| Intent | Audit remaining routes/components for safe add-ons; targeted tests; full program certification |
| Target test | `npx vitest run tests/embed-copy-guard.test.ts tests/operator-capabilities.test.ts tests/dae-weldment.test.ts tests/glb-weldment.test.ts` (+ `tsc`, lint, `qa:lifecycle`, QCA) |
| Blast radius | 12 (Order Desk handoff plumbing + catalog/shipping polish + docs/state/tests; fail-closed on mutations) |
| Status | **CERTIFIED** |

#### Discovery notes (G5)

| Area | Finding | Resolution in lock |
| --- | --- | --- |
| Order Desk missing `ghlUserId` | G1 helper existed; UI + loaders/actions did not thread `continueAsShowroomOperator` → dead-end error | Explicit **Continue as Showroom Operator** CTA in `OrderDeskPortal`; page/loader/actions/inventory pass the flag (no silent ghost) |
| Catalog variation/pricing | Empty Phase 1 grids were blank; expanded row lacked aluminum website clarity | `Phase1PortalViews` empty state + family/aluminum summary on expand |
| Shipping / TaxJar parity | Empty rate results looked unfinished; TaxJar/QBO boundary easy to miss | `ShippingTaxjarConsole` empty-rates guidance + TaxJar parity chip |
| Cut-list / CAD | G4 already stages airlock only; capability default OFF | No change; keep mesh estimates out of live Katana/Woo |
| Swatch→3D / viewer empty | G3 shipped finish maps + missing-GLB empty state | No additional lock edits required |

#### Outcomes

1. **Discovery checklist** (file-grounded expansions):
   - Swatch-to-3D texture library completeness (Studio → `/viewer/3d/[sku]`) — covered by G3
   - Customer / Quote / Order Desk handoff when embed params missing — **wired in G5**
   - Catalog variation & pricing clarity (families, sizes, arms, L/R, base pricing in grid + Edit Details) — **empty + expand polish in G5**
   - Shipping & TaxJar quote parity (`/api/shipping/quote`, `ShippingTaxjarConsole`, Woo plugin ZIP) — **parity copy + empty rates in G5**
   - Dead-end empty states / disabled buttons / raw error text across `/embed/admin/master-catalog`, `/embed/orders`, `/embed/order-desk`, `/viewer/3d/[sku]`
   - Cut-list capability gated end-to-end; no live Katana drift from mesh estimates — G4
2. Add targeted Vitest / Playwright coverage for gaps found; do not weaken tests to force pass.
3. Refresh playbooks / Training Hub links if new operator flows shipped.
4. Program-level Proof of Life: `npm run qa:lifecycle` exit 0; QCA CERTIFIED only on exit 0.

#### Allowed files (lock — explicit paths only)

```
.cursor/phase.lock
src/app/embed/order-desk/OrderDeskPortal.tsx
src/app/embed/order-desk/page.tsx
src/server/quotes/load-order-desk.ts
src/server/actions/order-desk.ts
src/server/actions/quote.ts
src/server/actions/inventory.ts
src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx
src/components/shipping/ShippingTaxjarConsole.tsx
BUILD_PLAN.md
PROJECT_STATE.md
tests/embed-copy-guard.test.ts
```

#### Data protection

- Audit and tests first; any fix follows prior phase data-protection rules.
- No mode flips; no redrive admin API; no CAD auto-Approve.

#### Acceptance

- Discovery notes folded into BUILD_PLAN / SOPs as needed.
- `npx tsc --noEmit`, `npm run lint`, and `npm run qa:lifecycle` exit 0.
- QCA: only exit 0 may be transcribed as CERTIFIED.

---

## Suggested execution order & dependencies

```text
Gate0 (close Phase F / schemas-health-playbooks)
  └─► G1 (copy + capability/shipping toggles incl. cad_cut_list_and_build_plan OFF
           + GHL fallback + harvest preflight)
       └─► G2 (drawer sections + GLB row/batch attach)
            └─► G3 (PBR viewer + studio + asset prep)
                 └─► G4 (cad-cut-list-and-build-plan — extract, tag accuracy, stage to airlock/cut-cards)
                      └─► G5 (discovery audit + vitest/Playwright + qa:lifecycle + QCA)
```

G3 and G4 may use separate branches/locks after G2 if needed; G4 still requires the G1 capability registry entry. G5 closes the program.

---

## Modular Capability Registry Pattern (program standard)

Every optional feature or add-on declares in `operator-capabilities.ts`:

| Field | Rule |
| --- | --- |
| `id` | Unique string (e.g. `cad_cut_list_and_build_plan`) |
| `label` / `category` | Operator-facing |
| `defaultEnabled` | Explicit boolean — never ambiguous strings |
| `dependencies` | Other capability ids or config keys |
| `canActivate()` / `healthCheck()` | Fail-closed if config missing or validation fails |

**Fail-closed isolation:** if an add-on lacks config, fails validation, or throws, only that capability degrades—core Hub, catalog, and order/shipping routes keep running (`tsc --noEmit`, lint, `qa:lifecycle` stay green).

**Add-on module template:** isolated module/component wired into the registry with a dedicated unit/E2E test before being checked on in production.

---

## Global acceptance (program complete)

The program may be called complete only when:

1. Gate 0 and each phase G1–G5 have a replaced `phase.lock`, implemented diff, and passing target tests.
2. Final message for each implementation phase includes **Proof of Life** raw `npm run qa:lifecycle` stdout with exit 0.
3. Data Protection Charter checks P0–P5 were executed for write-capable phases (G1–G4 as applicable).
4. Live catalog and paid orders remain intact; no unauthorized `live` ledger posts; no `drizzle-kit push`; cut/build outputs remain staged unless operators complete existing airlock release.

---

## Out of scope (explicit)

- Building a DLQ redrive admin API (`/api/admin/redrive`).
- Auto-approving catalog products from CAD/3D or auto-pushing mesh-derived cut lists to live Katana MRP.
- Relying on a WordPress plugin for photoreal materials/lighting inside the Hub viewer.
- Flipping production Woo / Katana / QBO to `live` as part of UX polish (cutover remains roadmap step 9 with $1 test + rollback criteria).
- Adding White Glove as a Woo checkout rate ID without an explicit follow-on phase and plugin ZIP change.

---

## How to start implementation

1. Complete **Gate 0**: certify/close Phase F; update `PROJECT_STATE.md`.
2. Write `.cursor/phase.lock` for **Phase G1** with the allowed_files list above (explicit paths; prefer no globs when locking).
3. Implement only Phase G1 → `npm run qa:lifecycle` → then advance the lock phase-by-phase through G5.

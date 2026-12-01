# BUILD PLAN — institutional-ops-workspace-hardening

| Field | Value |
| --- | --- |
| Program ID | `institutional-ops-workspace-hardening` |
| Status | **Phases A–E shipped** · Phase F (`schemas-health-playbooks`) **in progress** under `.cursor/phase.lock` |
| Binding truth | `FINAL_INTEGRATION_ROADMAP.md` (overrides legacy bans); blueprint remains binding where roadmap is silent |
| Stack ground truth | Next.js 16.3.2 · App Router · Drizzle · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Current phase.lock | `schemas-health-playbooks` — explicit `allowed_files` only (no globs); `base_ref: HEAD` |
| Overall blast radius | High (UI shell + env badges + 3D pipeline + shipping + ledger UX). Data mutations stay fail-closed. |

---

## Intent

Make the CC Patio middleware effortless for daily work while preserving every advanced capability, and raise reliability to institutional grade—**without risking live catalog, storefront, Katana, or QBO (CC Patio Scottsdale LLC) data**.

This plan covers four pillars plus an explicit **Data Protection Charter** that every phase must satisfy before certification.

---

## Data Protection Charter (mandatory on every phase)

These steps are additive to the user brief. They are non-negotiable.

### Hard bans (never violate)

1. **No `drizzle-kit push`** against live/shared databases. Schema changes are **additive migrations only** (`drizzle-kit generate` → review SQL → `drizzle-kit migrate` when authorized).
2. **No DROP / wipe / truncate** of hub catalog, orders, ledger rows, or paid-order history. A ledger failure is **retried**, never rolled back by deleting a paid order.
3. **Katana is a single live tenant** — no sandbox. Any Katana write stays behind `DOWNSTREAM_MUTATIONS === "true"` and explicit pre-flight.
4. **Do not flip** `DOWNSTREAM_MUTATIONS`, `WOO_LEDGER_MODE`, `QBO_LEDGER_MODE`, `CLOVER_LEDGER_MODE`, or Path A/B sync modes as a side effect of UI work. Badge and lock them; never silently promote `log` → `live`.
5. **Preserve catalog ↔ order isolation**: product/gallery curation must not share mutation paths with order replay, Katana SO/MO push, or QBO posting.
6. **Forbidden architecture** (roadmap still forbids): V8 custom outbox, Redis CCR leases, `effect_claims`, Trigger.dev, DLQ UI `/api/admin/redrive`, JSONB BOM trees, visual field mappers, auto-Approve of catalog products from CAD.

### Protect-the-data procedure (run before any write-capable feature)

| Step | Action |
| --- | --- |
| P0 | Confirm target host badges (Staging vs Production Woo, Hub env, ledger modes) match operator intent. |
| P1 | Take a read-only snapshot for the blast radius (`catalog:backup-live` or equivalent scoped export) when the phase touches catalog SKUs, 3D assets, or sync targets. |
| P2 | Dry-run / `log` mode first: pre-flight summary shows counts, SKUs, destinations; zero downstream writes. |
| P3 | Idempotency keys must already exist or be added **before** enabling retry/replay UI (event ID + Katana `order_no` + QBO `requestid`). |
| P4 | Plain-English errors only in operator UI — map Zod/SQL/API dumps through existing portal error helpers; never surface raw query text. |
| P5 | Certify with `npm run qa:lifecycle` (and the phase target test). Exit code 2 from QCA stays **DEFECT_REJECTED**. |

### Additional improvement steps this plan adds

- **Environment identity bar** on every embed shell (not only Sync tab).
- **Workspace IA**: four purpose-built views so daily ops never land inside system tools by accident.
- **Empty-state contract**: every zero-result surface explains *why* and offers one clear next action.
- **Pre-flight modal standard** for bulk sync, staging push, and order replay (affected count, destinations, mode, rollback note).
- **Factory Will Call (Phoenix)** as a first-class checkout rule alongside FedEx LTL, without breaking existing Scottsdale / Solana showroom pickup policies.
- **Operator playbooks** under `docs/sop/` for add-product, 3D upload, test order, failed sync — short and plain-English.
- **Regression gates** wired to existing `qa:lifecycle` / vitest / Playwright suites; new features get a named target test before phase lock.

---

## Program phases (execute in order)

Each phase needs its own `.cursor/phase.lock` with the listed `allowed_files` before implementation. Do not widen the lock mid-phase.

---

### Phase A — `ops-workspace-ia-empty-states`

| Field | Value |
| --- | --- |
| Phase ID | `ops-workspace-ia-empty-states` |
| Intent | Split the crowded Master Catalog / Certification Portal into purpose-built daily views; fix ambiguous empty states; make variation & 3D entry points obvious |
| Target test | `npx vitest run tests/embed-copy-guard.test.ts` + Playwright smoke for portal tabs (extend `tests/e2e` with empty-state + Preview 3D affordance checks) |
| Blast radius | 6 (UI shell / navigation only; **no** downstream writes) |

#### Outcomes

1. **Four primary views** (labels may map to existing routes; do not invent a second catalog stack):
   - **Catalog & Swatches** — product curation, finishes, variation add/remove (Single / Size / Arm / Left / Right).
   - **3D & AR Studio** — media/3D management with **Preview 3D / AR** on every 3D-enabled row and in the file manager (`Product3dMediaDrawer`, `IntakeMediaStudio`, grid cells).
   - **Orders & Fulfillment** — deep-link / shell entry to Live Orders + Order Desk; no catalog mutation controls.
   - **Sync & Health** — staging push, Woo probe, DLQ list, executive stack health, shipping tester — clearly marked “system tools.”
2. **Empty-state contract**: replace bare `0 items` / `0 opportunities` with copy that states whether a filter is active vs. nothing has synced, plus one-click **Clear filters** or **Open Sync & Health**.
3. Variation controls stay intuitive and consistent across portal drawer, family cards, and add-variant flows.

#### Allowed files (proposed lock)

```
src/app/embed/admin/master-catalog/**
src/app/embed/orders/**
src/app/embed/order-desk/**
src/app/embed/layout.tsx
src/server/ecommerce/two-tab-portal.ts
src/server/ecommerce/phase1-portal.ts
tests/e2e/**
tests/embed-copy-guard.test.ts
docs/sop/OPS_WORKSPACE_VIEWS.md
```

#### Data protection

- Read-only UI regrouping. No schema changes. No Woo/Katana/QBO calls beyond existing read probes already on Sync tab.
- Do not merge Orders tools into Catalog drawers.

#### Acceptance

- Operator can complete catalog edits without opening Sync & Health.
- Every listed empty state has plain-English cause + one CTA.
- Every row with a stored `.glb` (or 3D-ready flag) shows Preview 3D / AR without hunting nested menus.
- `npm run qa:lifecycle` exit 0.

---

### Phase B — `env-guardrails-preflight-rollback`

| Field | Value |
| --- | --- |
| Phase ID | `env-guardrails-preflight-rollback` |
| Intent | Eliminate host/environment mix-ups; badge Staging vs Production; lock sync/push targets; pre-flight + plain-English errors; keep catalog vs order isolation |
| Target test | `npx vitest run tests/ledger-mode.test.ts tests/woo-static-guards.test.ts tests/env.test.ts` + portal pre-flight unit coverage |
| Blast radius | 7 (env presentation + mutation gates; still fail-closed) |

#### Outcomes

1. **Persistent environment badge** on embed chrome: Hub env, Woo target host (Staging vs Production), `DOWNSTREAM_MUTATIONS`, and lane ledger modes (`WOO` / `QBO` / `CLOVER` as `log`|`live`).
2. **Sync/push target lock**: staging push and certified catalog push refuse to run when badge host ≠ selected destination; confirmation requires typing the environment name when destination is Production.
3. **Pre-flight summary modal** before bulk sync, staging push, and live order replay: counts, sample SKUs/order IDs, destinations, idempotency note (“retries will not create duplicates”), and rollback clarity (“ledger failures retry; paid orders are never deleted”).
4. **Error mapping**: quarantine / replay / sync failures surface portal-friendly messages (extend `portal-action-errors` pattern); raw DB/Zod dumps stay in server logs only.
5. Catalog mutation Server Actions remain unreachable from Orders views; order replay remains unreachable from Catalog editing surfaces except via Sync & Health / Quarantine.

#### Allowed files (proposed lock)

```
src/app/embed/layout.tsx
src/app/embed/admin/master-catalog/ecommerce/ExecutiveStackHealthStrip.tsx
src/app/embed/admin/master-catalog/ecommerce/SystemHealthDrawer.tsx
src/app/embed/admin/master-catalog/ecommerce/EcommerceCertificationPortal.tsx
src/app/embed/admin/master-catalog/actions.ts
src/server/ecommerce/executive-stack-health.ts
src/server/ecommerce/portal-action-errors.ts
src/server/ecommerce/woo-store-provisioner.ts
src/server/pipeline/ledger-mode.ts
src/components/shipping/ShippingTaxjarConsole.tsx
tests/ledger-mode.test.ts
tests/woo-static-guards.test.ts
tests/env.test.ts
tests/**/preflight*.test.ts
docs/sop/ENV_AND_PREFLIGHT.md
```

#### Data protection

- **No mode flips** in code paths that only badge or preflight.
- Preserve fail-closed defaults (`unset` → `log`, `DOWNSTREAM_MUTATIONS` unset → false).
- Pre-flight is advisory + hard-stop; it must not write “preview” rows that look like live syncs.

#### Acceptance

- Staging work cannot push to Production host without explicit typed confirmation.
- Replay/sync pre-flight shows affected set before any Inngest emit.
- Operator never sees raw SQL/Zod object dumps in the UI.
- `npm run qa:lifecycle` exit 0.

---

### Phase C — `3d-ar-pipeline-institutional`

| Field | Value |
| --- | --- |
| Phase ID | `3d-ar-pipeline-institutional` |
| Intent | Automate `.obj` → `.glb` → `.USDZ`, validate real-world scale and the four material slots, elevate studio lighting/materials for photoreal 360° |
| Target test | Vitest around `glb-usdz-convert`, `woo-3d-asset-pipeline`, mesh inspect / scale validation; Playwright Preview 3D open path |
| Blast radius | 8 (asset pipeline + vault URLs; additive columns only if required) |

#### Outcomes

1. **Conversion chain**: upload/discover `.obj` → convert to `.glb` → `convertGlbToUsdz` → store URLs/hashes (`model_3d_*` fields already on schema). Idempotent on SHA-256 (skip when unchanged and USDZ paired).
2. **Scale validation**: reject or warn when mesh bounds are not real-world plausible vs catalog display dims; never silently overwrite freight cube with display inches.
3. **Material slot mapping** (required labels): Frame Powder Coat, Cushion Fabric, Tabletop Stone (Dekton), Accent / Welt — reuse `woo-3d-asset-pipeline` slot merger; do not wipe existing slots on partial harvest.
4. **Studio presentation**: HDRI + tone mapping + contact shadows + high-res maps in viewer (`src/app/viewer/3d/**`, sandbox viewer) so 360° reads photoreal—not a second CAD stack (CAD remains `.dae` / existing intake).
5. **Preview 3D / AR** button wired from Catalog & Swatches and 3D Studio to the viewer route/API.

#### Allowed files (proposed lock)

```
src/server/ecommerce/woo-3d-asset-pipeline.ts
src/server/ecommerce/glb-usdz-convert.ts
src/lib/intake/glb-mesh-inspect.ts
src/app/viewer/3d/**
src/app/api/viewer/3d/**
src/app/embed/admin/master-catalog/ecommerce/Product3dMediaDrawer.tsx
src/app/embed/admin/master-catalog/ecommerce/IntakeMediaStudio.tsx
src/app/embed/admin/master-catalog/ecommerce/Phase1PortalViews.tsx
src/server/db/schema.ts
src/server/db/migrations/**
3d-sandbox/**
tests/**/*3d*
tests/**/*glb*
docs/sop/ADD_3D_MODEL.md
```

#### Data protection

- Additive schema only if new validation columns are required; no destructive migrations.
- Asset writes go to existing vault buckets; never delete prior GLB/USDZ until new pair verifies (keep previous URLs until commit).
- No auto-Approve / auto-publish to Woo from CAD or 3D conversion.

#### Acceptance

- Operator uploads OBJ (or GLB); system produces GLB+USDZ with slot map and scale check result.
- Preview 3D / AR opens from the product file manager in one click.
- `npm run qa:lifecycle` exit 0.

---

### Phase D — `shipping-willcall-fedex-rules`

| Field | Value |
| --- | --- |
| Phase ID | `shipping-willcall-fedex-rules` |
| Intent | Clean checkout rules: FedEx LTL + **Will Call — Factory Phoenix, Arizona** (zero-cost factory pickup), keeping tax/location handling consistent with TaxJar / Hub quote path |
| Target test | `npx vitest run tests/phase13-fedex-freight.test.ts` + shipping checkout quote / pickup policy tests |
| Blast radius | 7 (shipping plugin zip + Hub quote + policy; Woo plugin regen) |

#### Outcomes

1. **Will Call — Factory Phoenix, AZ** as an explicit `$0` method alongside FedEx freight (and without regressing Scottsdale / Solana Beach showroom pickup policy controls).
2. Hub quote path (`woo-checkout-quote`, FedEx freight helpers) and plugin zip (`woo-shipping-plugin-zip`) stay aligned: same origin (Phoenix factory / 85043), tax flags documented (pickup vs taxed freight).
3. Operator console shows which methods are enabled and which env (sandbox vs production FedEx path) is active.
4. Missing freight dims still surface via existing Executive stack / census — not silent $0 freight.

#### Allowed files (proposed lock)

```
src/lib/freight/fedex-freight.ts
src/server/shipping/**
src/server/ecommerce/shipping-pickup-policy.ts
src/app/embed/admin/master-catalog/actions.ts
src/components/shipping/**
tests/phase13-fedex-freight.test.ts
tests/**/*shipping*
docs/sop/SHIPPING_AND_WILL_CALL.md
```

#### Data protection

- Shipping policy updates are Hub-config only until Woo plugin zip is regenerated and deployed by an operator; document that deploy step in the SOP.
- Do not change TaxJar nexus or delete existing rate IDs without a migration note in the SOP.
- Keep ERP locks intact messaging (`DOWNSTREAM_MUTATIONS` / ledger modes) on the shipping console.

#### Acceptance

- Checkout can present FedEx quote + Will Call Factory Phoenix $0 with correct tax handling.
- Vitest freight suite + `npm run qa:lifecycle` exit 0.

---

### Phase E — `order-ledger-pipeline-visibility`

| Field | Value |
| --- | --- |
| Phase ID | `order-ledger-pipeline-visibility` |
| Intent | Every order leaves a clean, traceable record across E-Commerce Orders → Katana → QuickBooks Online (CC Patio Scottsdale LLC), with status, retry/replay, and audit clarity |
| Target test | `npx vitest run tests/woo-webhook-receiver.test.ts tests/woo-ingress-display-value.test.ts tests/phase15-katana-reverse-flow.test.ts tests/phase14-customer-deposit.test.ts` + orders embed e2e as applicable |
| Blast radius | 9 (ingress/saga UX + DLQ visibility; **no** new destructive compensations) |

#### Outcomes

1. **Status strip per order**: Woo / Hub ledger / Katana / QBO stages visible in Live Orders / Order Desk with plain-English states (including `ledger_staged_for_qbo`, quarantine, `SAGA_FAILED_REQUIRES_MANUAL_INTERVENTION`).
2. **Retry / replay** uses existing quarantine replay + idempotent Inngest paths; pre-flight from Phase B required before live replay.
3. **Audit surface**: DLQ rows (`dlq_events`) readable from Sync & Health with acknowledge/resolve actions already in portal actions — improve copy and link to order id; **do not** build forbidden `/api/admin/redrive` UI.
4. GHL e-com sync mode remains distinct from `WOO_LEDGER_MODE` / Path A (`ghl-ecom-sync-mode`).
5. Integer-cent money and QBO document types stay aligned with Deferred Revenue rules (roadmap § financial precision).

#### Allowed files (proposed lock)

```
src/app/embed/orders/**
src/app/embed/order-desk/**
src/app/api/embed/orders/**
src/server/woocommerce/**
src/server/ecommerce/ecom-fulfillment-actions.ts
src/server/pipeline/**
src/inngest/**
src/app/embed/admin/master-catalog/actions.ts
src/app/embed/admin/master-catalog/ecommerce/SystemHealthDrawer.tsx
tests/woo-webhook-receiver.test.ts
tests/woo-ingress-display-value.test.ts
tests/phase15-*.test.ts
tests/phase14-customer-deposit.test.ts
tests/e2e/**/*order*
docs/sop/GHL_ECOM_LIVE_ORDERS_SOP.md
docs/sop/FAILED_SYNC_PLAYBOOK.md
docs/sop/TEST_ORDER_PLAYBOOK.md
```

#### Data protection

- Compensation rules unchanged: **retry ledger leg; never delete a paid order**; delete MOs before SOs only pre-payment (roadmap).
- QBO posts only when `canPostToQbo` says live+live; UI must show when a retry would be dry-run only.
- Additive schema only if audit columns are missing; RLS preserved on sensitive token / webhook tables.

#### Acceptance

- Operator can see where an order is stuck and safely replay without duplicates.
- Failed sync playbook matches UI labels.
- `npm run qa:lifecycle` exit 0.

---

### Phase F — `schemas-health-playbooks`

| Field | Value |
| --- | --- |
| Phase ID | `schemas-health-playbooks` |
| Intent | Long-term maintainability: naming/schema consistency, automated health/regression, short operator playbooks; 3D viewer camera framing polish |
| Target test | `npx vitest run tests/embed-copy-guard.test.ts tests/intake-naming.test.ts` (+ `npm run typecheck`, `npm run lint`, `npm run qa:lifecycle`) |
| Blast radius | 9 (lock + viewer camera + Training Hub + runbooks + guards + plan/state) |

#### Outcomes

1. **Naming & schema standards** documented and enforced in guards: SKU mint patterns, finish/swatch fields, 3D asset field map, Woo meta keys — no one-off patches for new products.
2. **Health & regression**: keep `qa:lifecycle` green on every change; add any missing unit locks for Phases A–E; do not weaken tests to force pass.
3. **Playbooks** (plain English, one screen each):
   - Add a product
   - Upload 3D models
   - Run a test order
   - Handle a failed sync
   - Environment badge & pre-flight checklist
4. Cross-link from Training Hub / Sync & Health “Help” to these SOPs.
5. **3D viewer camera**: bounding-box fit, near/far, OrbitControls min/max + zoom sensitivity, **R** / Reset view on `/viewer/3d/[sku]`.

#### Allowed files (authorized lock — explicit paths only)

```
.cursor/phase.lock
src/components/viewer/PhotorealisticProductViewer.tsx
src/components/mission-control/TrainingHub.tsx
docs/IT_RUNBOOK.md
docs/MISSION_CONTROL_RUNBOOK.md
tests/embed-copy-guard.test.ts
tests/intake-naming.test.ts
BUILD_PLAN.md
PROJECT_STATE.md
```

#### Data protection

- Documentation, guards, and viewer framing only. No mode flips. No schema DDL.
- Refresh `PROJECT_STATE.md` if framework versions drift from `package.json`.

#### Acceptance

- New operator can follow playbooks without reading the blueprint.
- `npm run qa:lifecycle` exit 0.
- QCA: only exit 0 may be transcribed as CERTIFIED.

---

## Suggested execution order & dependencies

```text
A (IA + empty states + Preview 3D entry)
 └─► B (env badge + preflight + isolation)
      ├─► C (3D/AR pipeline institutional)     [uses A entry points]
      ├─► D (FedEx + Will Call Phoenix)        [uses B badges]
      └─► E (order ledger visibility/replay) [uses B preflight]
           └─► F (playbooks + schema guards + CI)
```

Parallelization: **C** and **D** may run in parallel after **B** if separate phase locks / branches are used. **E** should land after **B**. **F** closes the program.

---

## Global acceptance (program complete)

The program may be called complete only when:

1. Each phase A–F has a replaced `phase.lock`, implemented diff, and passing target tests.
2. Final message for each implementation phase includes **Proof of Life** raw `npm run qa:lifecycle` stdout with exit 0.
3. Data Protection Charter checks P0–P5 were executed for write-capable phases (B, C, D, E).
4. Live catalog and paid orders remain intact; no unauthorized `live` ledger posts; no `drizzle-kit push`.

---

## Out of scope (explicit)

- Building a DLQ redrive admin API (`/api/admin/redrive`).
- Auto-approving catalog products from CAD/3D.
- Replacing the CAD `.dae` intake with a second stack.
- Flipping production Woo / Katana / QBO to `live` as part of UI polish (cutover remains roadmap step 9 with $1 test + rollback criteria).

---

## How to start implementation

1. User approves this `BUILD_PLAN.md`.
2. Close or pause current `phase.lock` (`storefront-listing-modal-fix`) deliberately.
3. Write `.cursor/phase.lock` for **Phase A** with the allowed_files list above.
4. Implement only Phase A → `npm run qa:lifecycle` → then advance the lock phase-by-phase.

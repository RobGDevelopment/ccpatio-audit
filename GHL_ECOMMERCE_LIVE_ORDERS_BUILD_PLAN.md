# GHL E-Commerce Live Orders — Hybrid Build Plan

**Document:** `GHL_ECOMMERCE_LIVE_ORDERS_BUILD_PLAN.md`  
**Authoring phase:** `ghl-ecom-0-blueprint`  
**Intent:** Binding multi-packet blueprint for the hybrid GHL **E-Commerce Orders** 6-stage pipeline + Hub `/embed/orders` Live Orders iframe. This phase writes the blueprint only.  
**Allowed files this phase:** `.cursor/phase.lock`, `GHL_ECOMMERCE_LIVE_ORDERS_BUILD_PLAN.md`, `BUILD_PLAN.md`, `.cursor/session-stamp.json`  
**Target test this phase:** `npm run typecheck`  
**Expected blast radius this phase:** `4`  
**Binding architecture:** `FINAL_INTEGRATION_ROADMAP.md` (Path B) + `docs/MDM_MASTER_BLUEPRINT.md` §2.4 / §2.5. Do not implement the V8 transactional bus.  
**Stack (grounded):** Next.js `16.3.2` App Router, Drizzle, Supabase Auth, Postgres via `POSTGRES_URL`, Inngest, Tailwind 4. `PROJECT_STATE.md` matches `package.json`.

Director-approved refinements (2026-11-30): Solana Beach visibility with QBO isolation; GHL Contact dedupe / ownership preservation / quote-nurture suppression; in-cockpit Factory Delivery Team flip before dispatch.

Each packet below is one fresh lock via `node .cursor/skills/phase-lock/scripts/write-lock.mjs`, blast equal to the allow-list (or `override_blast_cap` when dirty-base carry-forward requires it), and `node .cursor/skills/qca/scripts/qca.mjs` as the only certification authority. Exit code 2 stays `DEFECT_REJECTED`.

---

## 0. What already exists

| Surface | Today |
|---|---|
| Embed shell | `src/app/embed/layout.tsx`, `src/lib/embed-auth.ts`, `EmbedSessionProvider`, `src/proxy.ts` GHL `frame-ancestors`. |
| Closest commercial iframe | `/embed/order-desk` — CPQ quoting only. **Not** Live Orders. |
| Path B Woo | `/api/webhooks/woocommerce` → `process-woocommerce-order`. Customer deposit ledger via `ledger-leg.ts`. **No GHL Contact/Opportunity upsert.** |
| Katana → hub (factory) | `katana-order-status.ts` + 4 `FACTORY_STAGES` on `order_intake` / `custom_build_jobs`. |
| GHL factory stage push | `ghl-factory-stage-push.ts` + `opportunity-stage.ts` on `GHL_FACTORY_PIPELINE_ID`. Echo-loop / disjoint guards. |
| Human finishes | Woo `line-specs` + `ecommerce-32-finish-roster` `displayName` + `sku_mappings.ghl_dropdown_value`. |
| ASC 606 builders | `asc606-handlers.ts` (`buildShipmentRecognitionEntry`). **Not** wired to a Mark Picked Up action. |
| Solana exclusion | `solana-beach-exclusion.ts` (`SOLANA_BEACH_EXCLUDED`, `solana_beach_separate_books`). |
| Carrier mode (quotes) | `FulfillmentCarrierMode` = `FEDEX_LTL` \| `FACTORY_DELIVERY_TEAM` in `src/types/freight.ts`. Live Orders adds pickup modes on the mirror. |
| GHL Conversations / SMS | Not used under `src/server/ghl` (notes/tasks/stages only). |

---

## 1. Shared invariants

Every packet inherits these. A packet that passes typecheck/lint/target test is still `DEFECT_REJECTED` when an auditor finds a violation in the diff.

1. **Lock before code.** Packet id = `phase_id`. `expected_blast_radius` equals the audited file count. `base_ref` is `HEAD` unless dirty-base carry-forward is explicit.
2. **Additive schema only.** No `drizzle-kit push`, no DROP/TRUNCATE, no wipe of hub or paid orders.
3. **Ledger failure retries.** Never roll back a paid Woo order.
4. **Pipeline separation.** E-Commerce Opportunities live only in `GHL_ECOM_PIPELINE_ID`. Never move or delete showroom/sales Opportunities. Factory reverse-sync (`GHL_FACTORY_PIPELINE_ID` / `GHL_STAGE_ID_*`) stays untouched.
5. **Echo-loop guard.** `GHL_ECOM_STAGE_ID_*` pairwise distinct and **disjoint** from `GHL_FACTORY_STAGE_IDS`, `GHL_WON_STAGE_IDS`, and `GHL_STAGE_ID_*`.
6. **Mode gates.** `GHL_ECOM_SYNC_MODE=log|live`. QBO recognition follows `WOO_LEDGER_MODE` / `QBO_LEDGER_MODE`.
7. **Solana Beach QBO isolation.** `fulfillment_mode === "SOLANA_BEACH_PICKUP"` may advance mirror + GHL to `delivered`, but **zero Arizona QBO writes**. Log `skipped: solana_beach_separate_books` / `SOLANA_BEACH_EXCLUDED`.
8. **CRM ownership.** Never overwrite an existing Contact's `assignedTo`, original `source`, or showroom/trade tags. Append only: `E-Commerce`, fulfillment tag, `Repeat Buyer` when warranted.
9. **Quote-nurture suppression.** Open showroom Opportunity stays open; Hub posts an internal Contact Note + tag `Online Checkout Completed`.
10. **No Katana UI.** Iframe never links raw Katana MRP; primary labels are human CPQ finishes.
11. **Embed actors.** View/search with embed session; Mark Picked Up requires confirm + audit with `ghlUserId` / `ghlUserEmail`.
12. **Money display.** New currency UI uses `.toFixed(2)` only.
13. **Certification.** `qca.mjs` is the only `CERTIFIED` authority.

---

## 2. Domain model

### 2.1 Hub projection — `ecommerce_order_mirrors`

Additive table (Packet 1):

| Column | Role |
|---|---|
| `woo_order_id` | Unique Woo order id (text) |
| `correlation_key` | Saga correlation → `saga_runs` |
| `ghl_contact_id` / `ghl_opportunity_id` | CRM mirror keys |
| `ecommerce_stage` | Closed 6-stage set (TS-enforced) |
| `promised_by` | Promised ship/pickup window end |
| `fulfillment_mode` | `SCOTTSDALE_PICKUP` \| `SOLANA_BEACH_PICKUP` \| `FEDEX_LTL` \| `FACTORY_DELIVERY_TEAM` |
| `tracking_or_bol` | FedEx PRO / BOL / delivery window text |
| `katana_so_id` / `katana_mo_ids` | Manufacturing refs |
| `mo_progress` | JSONB 4-step stepper snapshot |
| `line_snapshot` | JSONB human CPQ lines at sync time |
| `crm_context` | JSONB: assigned rep, VIP/Trade badges, swatch/sample tags, repeat-buyer flag |
| `ghl_stage_pushed` / `ghl_stage_pushed_at` | Last successful GHL stage |
| `needs_attention_at` | Set when SLA breached |
| timestamps | `created_at` / `updated_at` |

RLS enabled with no policies (deny-all Data API; app uses `POSTGRES_URL` owner).

### 2.2 Six GHL opportunity stages (Layer A)

| Hub `ecommerce_stage` | Trigger | Card intent |
|---|---|---|
| `order_paid` | Woo paid / deposit held | Unearned revenue |
| `queued_factory` | Katana MO created | Queued in Phoenix Factory |
| `in_production` | MO IN_PROGRESS | Welding / Powder / Upholstery (detail in iframe) |
| `qc_ready` | MO DONE → FG | QC & Ready for Dispatch |
| `dispatched` | FedEx PICKED_UP or Factory Delivery dispatched | GAAP recognize (ship modes) |
| `delivered` | Delivered or showroom picked up | Completed; GAAP for Scottsdale; Solana stage-only |

Card title: `WOO-#{id} — {name} (${total})`.  
Tags: `E-Commerce`, fulfillment mode, `Needs Attention` when `now > promised_by` and stage rank &lt; delivered.  
Deep link custom field: `https://hub.ccpatio.com/embed/orders?contactId={{contact.id}}`.

### 2.3 Four iframe stepper stages (Layer B)

1. Materials Allocated  
2. Frame Fabrication & Powder Coat  
3. Cushion Cut & Sew  
4. Final Assembly & QC  

Derived purely from Katana MO status (+ optional operation/recipe signals). Cached on `mo_progress`.

### 2.4 Env (document only in Packet 8; do not edit `.env*` in Packets 0–1)

- `GHL_ECOM_PIPELINE_ID`
- `GHL_ECOM_STAGE_ID_ORDER_PAID` … `_DELIVERED`
- `GHL_ECOM_SYNC_MODE=log|live`

---

## 3. Why hybrid (ops + reporting)

```mermaid
flowchart TB
  Woo[Woo order.paid] --> Hub[Hub saga_runs path_b_woo]
  Hub --> Katana[Katana SO or MO]
  Hub --> Mirror[ecommerce_order_mirrors]
  Mirror --> GhlOpp[GHL E-Commerce Opportunity]
  Katana --> Mirror
  Mirror --> Iframe["/embed/orders"]
  Iframe --> Pickup[Mark Picked Up]
  Pickup -->|Scottsdale or ship| Asc606[ASC 606 JE]
  Pickup -->|Solana Beach| SkipQbo["skipped solana_beach_separate_books"]
  Iframe --> Sms[GHL Conversations or workflow field]
  GhlOpp --> MiaKian[Mia or Kian pipeline scan]
  Iframe --> MiaKian
```

| Concern | Protection |
|---|---|
| Sales manager reporting | Dedicated E-Commerce pipeline; showroom quotes untouched |
| CSR relationship | Status SMS/email via GHL thread; no Hub-owned Twilio |
| No Katana login | Human CPQ + 4-step stepper |
| Solana books | Visible in iframe; excluded from Arizona QBO |
| Quote drip suppression | Note + `Online Checkout Completed` on open showroom opp |
| Factory Delivery flip | Pre-dispatch cockpit action → QBO Acct `321` / Class `826665` |

---

## 4. Packet sequence

### Packet `ghl-ecom-0-blueprint` (this document)

| | |
|---|---|
| Intent | Seal the hybrid architecture + director refinements. No application schema yet. |
| Target test | `npm run typecheck` |
| Blast | 4 |

Allowed files:

- `.cursor/phase.lock`
- `GHL_ECOMMERCE_LIVE_ORDERS_BUILD_PLAN.md`
- `BUILD_PLAN.md`
- `.cursor/session-stamp.json`

---

### Packet `ghl-ecom-1-schema-domain`

| | |
|---|---|
| Intent | Additive `ecommerce_order_mirrors` + pure domain mappers (stages, stepper, disjoint GHL ecom stage IDs, Solana mode representation). |
| Target test | `npx vitest run tests/ghl-ecom-order-stage-domain.test.ts` |
| Blast | allow-list size (`override_blast_cap` if dirty-base carry-forward) |

Allowed files (plus dirty-base carry of Packet 0 docs when uncommitted):

- `.cursor/phase.lock`
- `.cursor/session-stamp.json`
- `BUILD_PLAN.md`
- `GHL_ECOMMERCE_LIVE_ORDERS_BUILD_PLAN.md` (carry if dirty)
- `src/server/db/migrations/0069_ecommerce_order_mirrors.sql` — create
- `src/server/db/migrations/meta/_journal.json` — append tag
- `src/server/db/schema.ts` — table + exported types
- `src/server/ecommerce/ecom-order-stage.ts` — create (pure)
- `tests/ghl-ecom-order-stage-domain.test.ts` — create

Domain module must export:

- Closed `ECOMMERCE_STAGES` / `EcommerceStage` + `rankOfEcommerceStage` / `canAdvanceEcommerceStage` (monotonic).
- Closed `ECOM_FULFILLMENT_MODES` including `SOLANA_BEACH_PICKUP`.
- `deriveMoStepperProgress(...)` → 4 labeled steps + percent.
- `assertEcomStageConfigDisjoint(env)` — `GHL_ECOM_STAGE_ID_*` vs factory/won/`GHL_STAGE_ID_*`.
- `pickupRecognitionGate(mode)` — Solana → skip QBO with `solana_beach_separate_books`.

Do **not** modify `.env*` files.

QCA invariants:

- Migration is additive only (CREATE TABLE / INDEX / ENABLE RLS / REVOKE).
- Domain module has zero I/O and zero Katana/GHL HTTP imports.
- `SOLANA_BEACH_PICKUP` is a first-class fulfillment mode on the mirror type.

---

### Packet `ghl-ecom-2-woo-ghl-upsert`

| | |
|---|---|
| Intent | After Path B validation: resolve Contact by normalized email then E.164 phone; create only if missing; create/update E-Commerce Opportunity; persist mirror; set custom fields + deep link. Preserve `assignedTo` / `source` / showroom-trade tags. If open showroom Opportunity exists: Note `"Converted via Web Checkout WOO-#{id}"` + tag `Online Checkout Completed` — do not mutate that Opportunity. Append `E-Commerce`, fulfillment tag, `Repeat Buyer` when prior orders/opps exist. Capture swatch/sample tags into `crm_context`. |
| Target test | Vitest for dedupe resolution + ownership non-overwrite + quote-nurture note/tag plan (pure + mocked GHL). |
| Gate | `GHL_ECOM_SYNC_MODE` |

---

### Packet `ghl-ecom-3-stage-sync`

| | |
|---|---|
| Intent | Monotonic GHL stage PUT from `ecommerce_order_mirrors` only (never `order_intake` / Path A). SLA → `Needs Attention`. |
| Target test | Vitest monotonic push + disjoint env + skip when mode=`log`. |

---

### Packet `ghl-ecom-4-embed-shell-search`

| | |
|---|---|
| Intent | `/embed/orders` shell (order-desk auth pattern, not master-catalog executive allowlist). Instant search; Contact/Opportunity auto-filter; left-pane list with status pills. Menu URL: `embedKey` + actor merge fields + optional `contactId` / `wooOrderId` / `opportunityId`. |
| Target test | Vitest auth/param parsing + search filter fixtures; light embed smoke if present. |

---

### Packet `ghl-ecom-5-cockpit-lines-progress`

| | |
|---|---|
| Intent | Right pane: human CPQ line cards; 4-step MO stepper; surface `crm_context` VIP/Trade/swatch badges for finish mismatch checks. |
| Target test | Component/domain fixtures for line snapshot + stepper + crm badges. |

---

### Packet `ghl-ecom-6-fulfillment-pickup-gaap`

| | |
|---|---|
| Intent | Fulfillment card with live tracking/window. **Mark Picked Up at Scottsdale** → ASC 606 via existing builder + advance to `delivered`. **Solana Beach:** advance mirror + GHL only; log `skipped: solana_beach_separate_books`; **zero Arizona QBO writes**. Pre-dispatch **"Switch to Factory Delivery Team"** toggles `FEDEX_LTL` ↔ `FACTORY_DELIVERY_TEAM` (shipping cents preserved) so recognition posts to QBO Account `321` (`Factory Delivery Team Income`) with Class `826665`. Ship/dispatch recognition for FedEx / Factory Delivery. |
| Target test | Vitest: Scottsdale JE path, Solana skip path, carrier-mode flip → account `321` / class wiring. |

---

### Packet `ghl-ecom-7-ghl-status-message`

| | |
|---|---|
| Intent | "Send Status SMS/Email via GHL" composes live status + tracking into GHL Conversations when scoped; else Contact note + workflow custom field. Hub never owns Twilio. |
| Target test | Vitest compose + API/fallback branch. |

---

### Packet `ghl-ecom-8-ops-sop`

| | |
|---|---|
| Intent | SOP: create E-Commerce Orders pipeline + custom fields/tags; sidebar Custom Menu; deep-link formula; automations on stage change; sales-manager report definition; `.env.example` checklist only (no secrets). |
| Target test | `npm run typecheck` |

---

## 5. Explicit non-goals

- No merge of E-Commerce Opportunities into Produce Factory Order / factory reverse-sync pipeline.
- No Katana staff UI iframe or shared Katana credentials for Mia/Kian.
- No DLQ UI, `/api/admin/redrive`, V8 outbox, Trigger.dev, Redis CCR.
- No auto-Approve of catalog products from CAD.
- Order Desk, factory-bom, master-catalog, showroom stock embeds remain separate.
- Packets 0–1 do not edit `.env*` or call live GHL/Katana/QBO.

---

## 6. Acceptance

Director accepts this file. Implementation starts at Packet `ghl-ecom-1-schema-domain` after Packet 0 is `CERTIFIED`. Final product acceptance for the hybrid requires Packets 1–8 each `CERTIFIED` in order.

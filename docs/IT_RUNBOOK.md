# CC Patio MDM Hub — IT Runbook

**Audience:** Mid-level IT administrators  
**Owner:** Client IT (day-to-day) · React/Node developer (mapper/schema changes only)  
**Binding architecture:** [`MDM_MASTER_BLUEPRINT.md`](./MDM_MASTER_BLUEPRINT.md)

---

## 1. Architecture Summary

This application is a **Master Data Hub**, not an order processor.

| Stage | What happens |
|--------|----------------|
| SketchUp | CAD export posts a BOM draft to `/api/webhooks/sketchup` (HMAC-signed). |
| Quarantine | Operators enrich MSRP / SEO at `/admin/quarantine` and click **Approve**. |
| Fan-out | Approve queues an Inngest job (`publish-approved-product`) that creates/updates catalog items in **Katana**, **WooCommerce**, and **Clover**. |

**What this system does *not* do**

- It does **not** create sales orders, manufacturing orders, invoices, or deposits.
- Live storefront / POS / accounting **transactions** stay on **native vendor connectors** (see §5).
- Failed Zod validation on SketchUp ingest returns HTTP `400` and does **not** page developers — fix the CAD payload and re-export.

If something “didn’t sell” or “inventory is wrong,” look at Katana ↔ Woo / Clover / QBO connectors first — not this repo’s Approve button.

---

## 2. Secret Management & Key Rotation

### Where secrets live

| Environment | Where to edit |
|-------------|----------------|
| Production | **Vercel** → Project → Settings → Environment Variables |
| Database / Auth / Storage | **Supabase** Dashboard (project settings, API keys, Storage) |
| Local laptop | `.env.local` (never commit; copy from `.env.example`) |

After rotating a production secret in Vercel, **redeploy** (or restart) so the new value is loaded.

### Keys this hub uses

| Secret | Purpose | How to rotate |
|--------|---------|----------------|
| `KATANA_PERSONAL_ACCESS_TOKEN` (or legacy `KATANA_API_KEY`) | Katana catalog API | Katana → Settings → API → create new personal access token → update Vercel → revoke old token |
| `WOOCOMMERCE_URL` + `WOOCOMMERCE_CONSUMER_KEY` + `WOOCOMMERCE_CONSUMER_SECRET` | WooCommerce **catalog** REST (not order webhooks) | WooCommerce → WooCommerce → Settings → Advanced → REST API → Add key (Read/Write) → update Vercel → revoke old key |
| `CLOVER_API_TOKEN` + `CLOVER_MERCHANT_ID` | Clover inventory items | Clover Dashboard → API tokens / app credentials → issue new token → update Vercel → revoke old |
| `SKETCHUP_WEBHOOK_SECRET` | HMAC for header `X-CCPatio-Signature` | Generate a long random string → update Vercel **and** the SketchUp exporter config to the same value |
| `RESEND_API_KEY` + `OH_CRAP_ADMIN_EMAIL` | Ops alert email (“Oh-Crap”) | Resend dashboard → API keys → create/revoke; set `OH_CRAP_ADMIN_EMAIL` to the IT distribution list |
| `INNGEST_EVENT_KEY` / `INNGEST_SIGNING_KEY` | Durable jobs + cron | Inngest Cloud → app keys → rotate → update Vercel |
| `POSTGRES_URL` | Hub database (Drizzle) | Supabase → Database → connection string (prefer pooled URI for serverless) |
| `PIM_SESSION_SECRET` | Operator session cookies for `/admin/*` | Generate new random secret → update Vercel → operators must sign in again |

**Never** paste tokens into Slack, tickets, or this runbook. **Never** put secrets in `NEXT_PUBLIC_*` variables.

### Daily token check

Every day at **06:00** (server cron), Inngest runs **`system.health.ping`**. It performs a lightweight authenticated GET against Katana, WooCommerce, and Clover.

If any spoke returns **401** or **403**, Resend emails **`OH_CRAP_ADMIN_EMAIL`** naming which system’s token needs rotation. You do **not** need an Approve click for this alert.

---

## 3. Inngest DLQ & Retry Guide

This hub has **no custom dead-letter UI**. Partial failures (e.g. Katana OK, Clover 504) are visible in **Inngest Cloud**.

### Steps

1. Open [Inngest Cloud](https://app.inngest.com) and select the **ccpatio-middleware** (or your deployed) app.
2. Go to **Functions** (or **Runs**).
3. Find **`publish-approved-product`** (catalog Approve fan-out) or **`system.health.ping`** (daily token check).
4. Open a **failed** run. Read the step error (e.g. `Clover unauthorized (401)`, `HTTP 504`).
5. Fix the underlying cause first:
   - **401 / 403** → rotate the named token (§2), redeploy if needed.
   - **429 / 5xx** → often transient; wait, then retry.
6. Click **Retry** on that run (or the failed step, if offered).

### Why Retry is safe

Each spoke writes a `channel_sync` row. When status is already **`success`**, that spoke **no-ops** on Retry. A successful Katana publish will **not** create a second Katana product when only Clover is retried.

### Double-Approve protection

`publish-approved-product` allows only **one concurrent run per SKU**. Operators can click Approve twice; Inngest will not double-create catalogs for the same `globalSku` race.

---

## 4. Escalation Matrix

| Situation | Who owns it | Action |
|-----------|-------------|--------|
| Token expired / 401 / 403 Oh-Crap email | **IT** | Rotate key (§2), Retry Inngest run |
| Transient 429 / 502 / 504 on one spoke | **IT** | Wait / Retry in Inngest; if persistent, check vendor status page |
| SketchUp webhook `401` (bad signature) | **IT** | Align `SKETCHUP_WEBHOOK_SECRET` with the exporter |
| SketchUp webhook `400` with Zod field errors | **CAD / ops** | Fix export payload; re-send. No developer required |
| Approve blocked (MSRP required when Woo/Clover on) | **Ops** | Enter MSRP in Quarantine UI |
| Wrong price/SEO after Approve | **Ops** | Edit dictionary / commerce fields; ask for **republish** process if configured — do not hand-edit three systems forever |
| Katana / Woo / Clover **API shape** changed (e.g. Katana `v2`, new required fields) | **Hire React/Node developer** | Update `src/mappers/*.ts` and publish helpers; unit tests required |
| New database columns / BOM rules / Quarantine UI behavior | **Developer** | Schema + migrations + App Router changes |
| Need a custom “redrive” admin page or WordPress plugin | **Do not build** | Use Inngest Retry + native connectors |

**Rule of thumb:** If rotating a secret or clicking Retry fixes it, stay in IT. If code in `src/mappers/` must change, escalate to a developer.

---

## 5. Native Connector Checklist (outside this codebase)

Configure and monitor these **in the vendor products themselves**. This middleware does not own them.

| Integration | Purpose | IT action |
|-------------|---------|-----------|
| **Katana ↔ WooCommerce** (native) | Live **orders** and **inventory** sync | Enable/verify in Katana + Woo apps; do not re-build in this repo |
| **Katana ↔ QuickBooks Online** (native) | **COGS** / accounting | Enable/verify Katana↔QBO connector; invoice/COGS issues are not MDM bugs |
| **GoHighLevel Won → Katana SO** (native / Zapier / Make) | Showroom deals → factory sales orders | Map `FIN-*` only; never recipes/ops/master data. Hub `/api/webhooks/ghl` stays **410** — see §9 |
| Clover payments / deposits | Storefront / POS money movement | Clover + accounting tools — not Approve fan-out |

If a customer paid and the factory never saw the order, debug **native order connectors**, not `/admin/quarantine`.

---

## 6. Data Governance

### SKU policy

| Prefix | Meaning |
|--------|---------|
| `FIN-*` | Finished goods (sellable catalog roots) |
| `SA-*` | Sub-assemblies (welded / intermediate) |
| `RM-*` | Raw materials |

- Hub SKUs are minted on **Approve** and must stay unique.
- Do **not** invent colliding SKUs that clash with unmanaged legacy Katana codes (especially historical `BRA-*` style leftovers). Do not remap unmatched legacy SKUs in this hub.
- Dictionary edits for **already-approved** rows do not automatically fan out; fan-out is Approve → Inngest (or an explicit republish when provided).

### Supabase / Hub tables

- Hub tables (`sku_mappings`, `product_bom`, `product_intake`, `channel_sync`, etc.) are accessed by the **Next.js server** via `POSTGRES_URL` (Drizzle).
- **Do not** expose these hub tables on the public Supabase **Data API** (PostgREST) for anonymous or broad client access.
- Keep **RLS** enabled on exposed schemas; prefer server-only service role for privileged writes.
- Storage for product images may use Supabase Storage; the **service role key** is server-only — never ship it to the browser.

### Useful URLs (ops)

| Path | Use |
|------|-----|
| `/admin/quarantine` | Review drafts, Approve / Reject |
| `/admin/dictionary` | Edit approved catalog attributes (**Type** column = `item_type`) |
| `/api/health` | Liveness JSON: `{ status, db, inngest }` — **no secrets** |
| Inngest Cloud | Failed publishes, Retry, `system.health.ping` history |

---

## 7. Option A — Targeted Katana purge (preserve legacy BOMs)

**Goal:** Remove sandbox / Hub-sync ghosts without touching historically accurate BRA/OCE recipes.

### Protect list (never delete, never rewrite recipes)

| Prefix | Collection | Action |
|--------|------------|--------|
| `BRA-*` | Bravada | Preserve products + recipes |
| `OCE-*` / `OCN-*` | Ocean | Preserve |
| `BRO-*` | Legacy Katana | Preserve |
| `DBT-*` | Daybeds | Preserve |

Also preserve any SKU that is a **BOM / recipe child of a protected parent** (especially legacy `D-*` Dekton slabs consumed by Bravada). Default = **keep** `D-*`.

Do **not** bulk-wipe `FIN-*` / `SA-*` Hub finished goods.

### UI fallback (if API delete rejects Done orders)

1. **Sell** — delete only sandbox / QA sales orders (customer “Sandbox MTO Tester”, notes/SKUs with `QA-TEST` / `SANDBOX`). Do not mass-delete BRA history.
2. **Make** — same filter for manufacturing orders.
3. **Contacts** — delete test profiles only (`Sandbox MTO Tester`).
4. **Items → Products** — bulk-select only miscategorized Hub raw materials (`RM-*` metals / powder / Dekton) and `QA-TEST-*` / `SANDBOX-*` that sit in Products. Never select BRA/OCE/BRO/DBT.

### Script (preferred inventory + gated delete)

```bash
# Dry-run inventory CSV under tmp/
npm run katana:purge:targeted

# After reviewing CSV — sandbox SO/MO/customers only
npm run katana:purge:targeted:txns

# After reviewing CSV — miscategorized Products only
npm run katana:purge:targeted:products
```

Requires `KATANA_PERSONAL_ACCESS_TOKEN` (or `KATANA_API_KEY`). Optional Hub ID cleanup needs `POSTGRES_URL`.

### Hub reclassify + resync

1. Run DB migration `0025_rm_item_type_backfill` (forces `RM-*` → `raw_material`, clears stale product IDs).
2. In `/admin/dictionary`, confirm **Type** = `raw_material` for metals, powders, Dekton (`RM-MET-*`, `RM-PWD-*`, `RM-DKT-*`). Changing type to `raw_material` clears Hub Katana IDs so the next publish can `POST /materials`.
3. Re-approve / republish those SKUs. The unified writer maps `raw_material` → Katana **Materials** tab.

---

## 8. Katana labor rates (job costing)

Katana COGS formula: **(Setup Time + Run Time) × Resource Hourly Rate**.

Rates are set in **Katana → Settings → Resources**, not in this hub.

### Locked physical cells (do not invent new names)

Assign fully burdened $/hr (labor + overhead) on each cell that matches the Hub lock list:

| Resource | $/hr set? |
|----------|-----------|
| FAB POD A | ☐ |
| Sandblasting | ☐ |
| Powder Coating Booth | ☐ |
| Curing Oven | ☐ |
| Quality Control | ☐ |
| Assembly & Packaging | ☐ |
| Fabric Cutting | ☐ |
| Fabric Sewing | ☐ |
| Cushion Stuffing | ☐ |
| Dekton Fabrication | ☐ |

### Hub baseline times (not a single 15/45)

“Apply Aluminum Frame Routing” injects the lean **FAB POD A** track (Fabrication & Welding → Sandblast → Powder → Cure → QC → Pack). Shop Floor **Start/Stop** on the tablet overrides estimates with actual times for live job cost. No Hub code change required for rates or clocking.

---

## 9. GoHighLevel → Katana sales orders (native only)

After Katana is clean and Hub `RM-*` live under **Materials**:

| Rule | Detail |
|------|--------|
| Trigger | GHL Deal / Opportunity marked **Won** |
| Action | Native GHL automation / Zapier / Make → Katana `POST /sales_orders` |
| Line items | Map to locked Hub **`FIN-*`** SKUs only |
| Ban list | GHL must **never** call `/recipes`, `/bom_rows`, `/operations`, `/products`, or `/materials` |

**This MDM hub does not process GHL order webhooks.** `/api/webhooks/ghl` returns **410**. Do not re-register Inngest `syncGhlOpportunity`.

Suggested SO payload fields: customer identity, idempotency key, `sales_order_rows[]` with Katana `variant_id` (or resolvable `FIN-*` SKU). Prefer Katana’s native connector docs for the exact schema version you run.

---

## Quick reference — Oh-Crap email

1. Read which **spoke** failed (Katana / WooCommerce / Clover) or which **SKU** failed publish.
2. Rotate the named credential or fix the Quarantine row.
3. Retry the Inngest run.
4. Escalate to a developer only if Retry still fails with a **payload / schema** error after credentials are confirmed good.

---

## 10. Naming & schema standards (Phase F guards)

Use these conventions for every new product. Vitest locks them in `tests/intake-naming.test.ts`.

### SKU mint patterns

| Prefix | Use | Example |
|--------|-----|---------|
| `FIN-*` | Finished / storefront goods (Hub mint) | `FIN-FLY-LEF-ARM-SOF` |
| `FAB-*` | Fabric / cushion swatches | `FAB-CAB-CLA` |
| `PWD-*` | Powder coat finishes | `PWD-FANUC-GRAY` |
| `DEC-*` / Dekton roster | Tabletop stone swatches | roster `dekton` category |
| `JOB-{CLIENT}-{ITEM}(-Vn)` | Client / factory intake SKUs | `JOB-SMITH-CHAIR-V2` |
| `RM-*` / `SA-*` / `3P-*` | Raw materials / sub-assemblies / third-party | see §6 |

Reserved mint collisions: never mint finished goods under `RM-`, `PWD-`, `FAB-`, `ASM-`, `SA-`.

### Finish / swatch fields

| Surface | Hub category | Manifest key | Must not appear as |
|---------|--------------|--------------|--------------------|
| Cushion fabric | `fabric` | `fabric_sku` + `acf_fabric_swatches_json` | powder / Dekton copy |
| Frame powder | `powder` | `powder_sku` + `acf_powder_swatches_json` | fabric material type |
| Tabletop stone | `dekton` | `dekton_sku` + `acf_dekton_swatches_json` | fabric / powder labels |

`filterSwatchesBySurfaceProfile` keeps profiles honest (e.g. Frame-only products do not ship fabric JSON).

### 3D asset field map (`ecommerce_listings`)

| Field | Meaning |
|-------|---------|
| `model_3d_glb_url` | Source GLB (Hub + Android) |
| `model_3d_usdz_url` | Paired USDZ (iOS Quick Look) |
| `model_3d_poster_url` | Still / poster |
| `model_3d_material_slots` | Four slots: Frame Powder Coat, Cushion Fabric, Tabletop Stone (Dekton), Accent / Welt |

Viewer: `/viewer/3d/[sku]` — orbit, scroll zoom, **R** resets framing.

### Woo meta keys (Yardi / PrimeView W3D plugin)

| Meta key | Role |
|----------|------|
| `_w3d_enabled` | Plugin on/off |
| `_w3d_model_url` | Model URL (often `.obj` on live) |
| `_w3d_model_type` | Format hint |
| `_w3d_frame_material` | Frame mesh / material name |
| `_w3d_swatch_material` | Cushion / fabric binding |
| `_w3d_pillow_material` | Accent / welt binding |

Storefront ACF manifests: `acf_fabric_swatches_json`, `acf_powder_swatches_json`, `acf_dekton_swatches_json`.

---

## 11. Operator Playbooks (one screen each)

Cross-linked from **Training Hub** (`TrainingHub` → Hub Operator Playbooks) and **Sync & Health** Help. Prefer the dedicated SOP when one exists.

### Add a product

1. Open **Catalog & Swatches** (not Sync & Health).
2. Create / mint a `FIN-*` (or add Size / Arm / Left / Right variation on an existing family).
3. Fill MSRP, display dims, story, and surface profile.
4. Attach fabric / powder / Dekton swatches only for categories that match the surface profile.
5. Optional: upload 3D (see below) before promote.
6. Promote to Live E-Commerce only after pre-flight — Hub never auto-publishes from CAD.

### Upload 3D models

→ Full guide: [`docs/sop/ADD_3D_MODEL.md`](./sop/ADD_3D_MODEL.md)

Short path: product row → **+ Stage Media / 3D** → drop `.glb` → confirm four material slots → **Preview 3D / AR**. Press **R** (or Reset view) if zoom drifts into a wall/plane.

### Run a test order

→ [`docs/sop/TEST_ORDER_PLAYBOOK.md`](./sop/TEST_ORDER_PLAYBOOK.md)

Confirm the environment badge (Hub / Woo Staging|Production / ledger `log`|`live`) before checkout. Leave ledgers on **`log`** unless cutover is authorized.

### Handle a failed sync

→ [`docs/sop/FAILED_SYNC_PLAYBOOK.md`](./sop/FAILED_SYNC_PLAYBOOK.md)

Read the Order · Ledger strip → fix the cause → Phase B pre-flight replay. **Retries do not create duplicates. Paid orders are never deleted.** There is no `/api/admin/redrive`.

### Environment badge & pre-flight checklist

→ [`docs/sop/ENV_AND_PREFLIGHT.md`](./sop/ENV_AND_PREFLIGHT.md)

| Chip / state | Means |
|--------------|--------|
| `Woo · not configured` | No Woo host in env — **not** a ledger mode |
| `Woo ledger · log` / `live` | Configured lane mode (fail-closed unset → `log`) |
| Stack pill `Probe Failed` / `HTTP 500` | Live probe error — **not** “Not configured” |
| Pre-flight modal | Counts, sample SKUs/orders, destinations, idempotency + rollback notes |

Never flip `DOWNSTREAM_MUTATIONS` or `*_LEDGER_MODE` from the UI.

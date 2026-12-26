# CC Patio Hub — Architecture

**Authority:** `FINAL_INTEGRATION_ROADMAP.md` is supreme. `docs/MDM_MASTER_BLUEPRINT.md` governs catalog, PIM, Factory BOM, the GHL factory lane, and the commercial document lane where the roadmap does not speak.

## 1. Core Stack & Infrastructure

| Layer | Technology | Notes |
| :--- | :--- | :--- |
| Application | Next.js 16 (App Router), React 19, TypeScript (`strict: true`) | Deployed from repo root to Vercel (`sfo1`); path alias `@/*` -> `./src/*` |
| Database | PostgreSQL (Supabase) via `postgres` + `drizzle-orm` | Additive migrations only under `src/server/db/migrations/`; never run `drizzle-kit push` on shared DBs |
| Background Jobs | Inngest (`/api/inngest`) | Event-driven sagas, crons, concurrency controls, and DLQ handling (`dlq_events`) |
| Validation & UI | Zod, Tailwind CSS | Strict schema validation at webhook and server-action boundaries |
| Storage & Media | Supabase Storage | Server-generated paths, EXIF/XMP/IPTC stripping on public image commits |

## 2. System Topology & Source-of-Truth Matrix

```text
Shoppers ---> WordPress / WooCommerce (storefront, 3D viewer, shipping plugin)
                    |
                    | signed order + refund webhooks (Path B)
                    v
GHL (CRM) <---> Hub (Next.js + Inngest + Postgres) ---> QuickBooks Online (ledger)
                    |                    |
        Clover POS -+                    +---> Katana MRP (single live tenant)
                                         +---> FedEx LTL / Priority1 / White-glove zones
```

| Domain | System of Record | Writer Rule |
| :--- | :--- | :--- |
| Product identity, SKU, BOM | Hub (`sku_mappings`, `finished_goods_catalog`, `product_bom`) | Hub only; adjacency-list BOMs (never JSONB recipe trees) |
| Price per material SKU | Hub canonical price (`aluminum_msrp` / `steel_msrp`, `msrp`) | Multi-stage approval; Woo, Clover, Katana variants mirror Hub |
| Storefront copy & media | Hub (`ecommerce_listings`) | Hub push only; WP Admin edits are treated as drift |
| Physical stock & MOs | Katana MRP (location `98179` CC Manufacturing) | Single live tenant (no sandbox); Hub mirrors inventory and creates SO/MOs via gated paths |
| Web orders | WooCommerce | Path B ingress (`/api/webhooks/woocommerce`); Hub never deletes a paid order |
| Walk-in & counter POS | Clover | 3-way classification: web order paid in office, quote deposit, or cash-and-carry floor sale |
| Quotes & showroom holds | Hub (`quotes`, `quote_line_items`, `inventory_holds`) | GHL mirrors opportunity values; CRM mirrors are never read back as pricing authority |
| General ledger | QuickBooks Online (QBO) | Hub posts only when lane modes are `live`; failures retry under mutex/idempotency, never rolled back |
| Freight quotes & bookings | Carrier APIs + Hub (`logistics_profiles`, `logistics_settings`) | FedEx LTL, Priority1 fallback, and Phoenix/SoCal local zones |

## 3. Core Data Models (Drizzle)

- **Catalog & SSOT:** `sku_mappings` (`global_sku` PK, Katana numeric variant/material IDs, Woo product/variation IDs), `finished_goods_catalog`, `raw_materials_catalog`, `sku_aliases`, `product_bom`, `product_bom_draft`, `ecommerce_listings`.
- **Ingress & Reliability:** `incoming_webhooks` (idempotent webhook log), `quarantined_orders`, `saga_runs` (atomic claim & step state), `dlq_events`, `hub_notifications`, `portal_audit_log`.
- **Commercial Document & Holds:** `inventory_holds` (`HOLD-` Katana dummy SO reservations, 14-day TTL, advisory-locked creation), `quotes`, `quote_line_items`, `quote_revisions`, `clover_checkouts`.
- **Factory Airlock (CAD / Path A):** `custom_build_jobs`, `custom_build_job_items`, `factory_airlock_builds`, `factory_airlock_decisions` (`draft` -> `pending_manager` -> `approved` -> `pushed`).
- **Ledger & Reconciliation:** `katana_po_bills`, `katana_supplier_vendor_map`, `deposit_relief_entries`, `pos_receipts` (Clover + WooCommerce deposit/fee legs), `ledger_triage`, `qbo_auth_tokens`, `ecommerce_order_mirrors`.

All internal operational tables enable Row Level Security (RLS) with grants revoked from `anon` and `authenticated`; server code connects via `getDb()` over `POSTGRES_URL`.

## 4. Key Architectural Invariants

1. **Additive-Only Schema:** Never run `drizzle-kit push`, drop tables, or wipe production rows. New changes ship via additive migrations only.
2. **Single Live Katana Tenant:** Katana has no sandbox. Never invent dummy orders or delete real sales orders; `HOLD-*` showroom holds are the only deletable reservation documents, verified by `order_no` prefix, ledger match, zero delivered qty, and zero MOs before deletion.
3. **Never Delete a Paid Order; Retry, Do Not Roll Back:** Ledger and fulfillment sagas park or retry into `dlq_events` / `ledger_triage`. Paid orders and posted QBO documents are never deleted or voided by automated retries.
4. **Mode-Gated Mutations (`log` | `approve` | `live`):** Every outbound write lane (Woo order pipeline, catalog publish, QBO bill lane, deposit relief, GHL factory orders, GHL staff offboard, mobile order ops, alert retry) defaults to fail-closed (`log` or `off`) unless explicitly enabled.
5. **Commercial Document & Airlock Ownership:**
   - One open `quotes` row per `ghl_opportunity_id` while `draft` or `sent`. Optimistic locking via `version`. Swaps create the new `HOLD-` order before releasing the old hold.
   - Custom CAD builds at `/embed/factory-bom` submit into `factory_airlock_builds` (`pending_manager`); only an authenticated `Ops_Manager` or `SuperAdmin` on `/admin/factory-airlock` triggers `factory/airlock.approved` to release Katana SO/MOs.
   - Omnichannel Clover classification prevents double-posting when a web order is paid at the office counter by marking it settled via Clover on `QBO_CLOVER_CLEARING_ACCOUNT_ID`.
6. **Public Feeds & Storefront Bridge (`/api/feeds/*` & WP Plugin):**
   - Public feeds (`google-merchant.xml`, `llms.txt`, `llms-full.txt`, `jsonld/<woo-id>`) use explicit bounded projections (`PUBLIC_FEED_ROW_LIMIT`), zero internal cost/margin/inventory/Katana fields, and `noindex`/`no-store` unless `ALL_EO_MODE=live`.
   - WordPress plugin `ccpatio-hub-shipping` (v1.8.23) exposes read-only JSON-LD injection and `/llms.txt` proxying behind owner toggles plus live shipping quotes (`POST /api/shipping/quote`).
7. **Forbidden Legacy Patterns:** Do not introduce a custom outbox bus, Redis CCR leases, `effect_claims`, a DLQ mutation/redrive UI (`/api/admin/redrive`), JSONB BOM trees, visual field mappers, or auto-approve from CAD.

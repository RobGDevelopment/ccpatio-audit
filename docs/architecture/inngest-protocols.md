# Inngest Production Protocols (`ccpatio-middleware`)

Applies to `src/inngest/**`, `src/app/api/webhooks/**`, `src/app/api/inngest/**` and `src/server/inngest/**`.

Every Inngest function and event emitter in this repository MUST follow these non-negotiable production rules.

## 1. Priority Tiers (Never Let Background Work Starve Paying Customers)

- **Paying customer / order flows (`priority: { run: "100" }`):**
  `process-woocommerce-order`, `woo-ghl-ecom-upsert`, `push-ghl-ecom-stage`, and any future customer-facing checkout/fulfillment saga MUST set positive `priority: { run: "100" }`.
- **Standard operational / webhook flows (default `0`):**
  Order status syncs, PO receipt billing, Path A releases.
- **Background maintenance / self-heal / DLQ flows (`priority: { run: "-50" }` or `"-25"`):**
  `katana-catalog-reconcile`, `heal-katana-variant-sku` (`-50`), and `global-dlq-handler` (`-25`) MUST run at negative priority so background queues never starve the 5-step concurrency pool.

## 2. External API Pacing: Always `throttle`, NEVER `rateLimit`

- Use `throttle: { limit, period }` (queues excess runs cleanly) for external APIs (Katana, GoHighLevel, QuickBooks, WooCommerce).
- **NEVER** use `rateLimit` for external API calls — `rateLimit` silently drops excess events, which can drop paid orders or status updates.
- Every function that calls Katana MUST include `KATANA_TENANT_CONCURRENCY` (`{ scope: "env", key: '"katana-tenant"', limit: 1 }`) and wrap Katana calls in `runKatanaStep`.

## 3. Crons & Background Healers: Postgres Pre-Filtering + `singleton` + Windowed Dedupe

- **Pre-filter in Postgres before emitting events:** Do not emit fan-out events (such as `katana/variant.heal.requested`) for unmapped variants or recent Hub self-echoes. Check Postgres first and skip no-op deliveries before calling `inngest.send(...)`.
- **Overlap protection (`singleton`):** Add `singleton: { mode: "skip" }` on scheduled crons (e.g. `katana-catalog-reconcile`) and `singleton: { key: "event.data.<key>", mode: "skip" }` on per-entity healers (e.g. `heal-katana-variant-sku` keyed by `event.data.variantId`).
- **Deterministic windowed event IDs:** Background webhook healers MUST use a deterministic time-bucketed `id` (e.g. 15-minute window via `inngestEventId`), not a per-delivery random UUID, so duplicate deliveries collapse at ingestion.

## 4. Error Classification & Global DLQ Contract

- **4xx validation / permanent contract errors:** Throw `NonRetriableError` immediately (never waste retries on invalid payloads, bad SKUs, missing required fields, or 401/403/422 upstream rejections).
- **429 rate limits:** Throw `RetryAfterError` with an explicit backoff window.
- **Single alert authority:** Never add alerting `onFailure` hooks to transactional functions; `global-dlq-handler` (`inngest/function.failed`) is the sole DLQ recorder and alert router.
- **Zero unhandled DLQ failures:** `global-dlq-handler` MUST persist the `dlq_events` row first; if downstream alerting is unconfigured or fails, log `dlq-alert-undelivered` with a classified code and return cleanly (`alerted: false`) without throwing.

## 5. Order Correlation via Inngest `Sessions`

- Attach `meta: { sessions: { order_id: String(orderId) } }` on every order lifecycle event (`woo.order.validated`, `ghl/ecom_stage.push_requested`, and any downstream order stage/ledger event) so all runs for a customer order group automatically under Inngest **Sessions**.

## 6. Production-Only Inngest Keys & Local QA Isolation

- Production `INNGEST_SIGNING_KEY` (`signkey-prod-*`) and `INNGEST_EVENT_KEY` belong strictly to Vercel **Production** (never copy production keys into Preview, CI, or QA scripts).
- Local QA runners, Playwright harnesses, and webhook simulators MUST force `INNGEST_EVENT_KEY="local"` and `INNGEST_EVENT_API_BASE_URL="http://127.0.0.1:8288"` so synthetic tests never leak into Inngest Cloud.
- Rotate signing keys only via `INNGEST_SIGNING_KEY_FALLBACK` → swap `INNGEST_SIGNING_KEY` → redeploy & `PUT https://hub.ccpatio.com/api/inngest` → remove fallback & delete the retired key.

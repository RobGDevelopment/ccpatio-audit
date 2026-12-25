# Phase 6 cutover: structured data, llms.txt and Merchant feed

Plain-English steps for turning the Phase 6 feeds on. Nothing here is automatic.
No step needs a secret or an email address in this document.

## What ships in Phase 6

- The hub serves public feeds under `/api/feeds/*` only:
  - `/api/feeds/google-merchant.xml`
  - `/api/feeds/llms.txt` and `/api/feeds/llms-full.txt`
  - `/api/feeds/jsonld/<woo-product-id>`
- All feeds say "CC Patio" only and list furniture sizes (not crate sizes).
- Until `ALL_EO_MODE=live`, every feed answers with `no-store` and `noindex`.
- The attribution table (migration `0100`) is journaled but **not applied**. It is
  applied separately, after review. The staff Feeds card shows "Database upgrade
  pending" until then.

## Phase 7 update: WordPress plugin v1.8.23

Phase 6 left the plugin untouched. Phase 7 ships **ccpatio-hub-shipping v1.8.23**, which adds
two owner switches under WP Admin → WooCommerce → CC Patio Hub Sync. Both are **OFF** after
upload, so installing the zip changes nothing until a switch is ticked.

| Switch | What it does when ON |
| --- | --- |
| Hub Product Structured Data (JSON-LD) (`ccpatio_hub_jsonld_live`) | Product pages print one Hub product JSON-LD block in the page head (fetched from `/api/feeds/jsonld/<woo-product-id>`, 2.5 second timeout, cached 1 hour). Duplicate Product markup from WooCommerce, SASWP and Rank Math is hidden on that page only when the Hub block prints. If the hub is slow or down, nothing prints and the old markup stays. |
| Serve /llms.txt from the Hub (`ccpatio_hub_llms_proxy`) | The store answers `/llms.txt` and `/llms-full.txt` with the Hub feed (text/markdown, cached 1 hour) and passes on the hub robots header, so the feed stays `noindex` while `ALL_EO_MODE=log`. If the hub fails, WordPress answers as before. |

v1.8.23 also:

- Shows the Build & Ship lead time (for example "Built to order in 6–8 weeks") under the price on
  product pages, after the next Pull & Sync. Partner-brand pieces show "Ships in 20 business days".
- Applies each 3D swatch texture once per tap (no more 4x apply on one click). The live theme's own
  pending-texture queue keeps working; the guard only drops exact repeats in the same frame.

With the plugin switch available, Step 1 (SASWP) is still recommended so the page never depends on
the suppression filter, and Step 2 can use the plugin switch instead of an edge redirect.

## Step 1. Avoid duplicate structured data (SASWP)

Before any JSON-LD goes live on the storefront, turn off the overlapping product
and organization schema from the SEO/schema plugin (Schema & Structured Data for WP),
so a page never carries two competing Product blocks. Re-check one product page in
Google's Rich Results Test after the change.

## Step 2. Point `/llms.txt` at the hub feed

Preferred (v1.8.23): tick "Serve /llms.txt from the Hub" in the plugin settings. Otherwise, on the
storefront edge (Cloudflare) or in WordPress redirects, add:

| From (storefront) | To (hub) |
| --- | --- |
| `/llms.txt` | `/api/feeds/llms.txt` |
| `/llms-full.txt` | `/api/feeds/llms-full.txt` |

Use a proxied rewrite if available, otherwise a 302. Confirm the response is plain
text and says "CC Patio".

## Step 3. Merchant Center scheduled fetch

In Google Merchant Center add a scheduled fetch of
`/api/feeds/google-merchant.xml` on the hub host, once a day. Only do this after
`ALL_EO_MODE=live` (otherwise the feed is `noindex` / `no-store`). Check the
diagnostics card on `/m/apps` for the ready and excluded counts first.

## Step 4. Go live

1. Apply migrations `0100` and `0101` (lead-time rules) through the normal reviewed migration process.
2. Set `ALL_EO_MODE=live` in the hosting dashboard.
3. Upload plugin v1.8.23, run Pull & Sync, then tick the JSON-LD and llms.txt switches.
4. Watch the "Google & AI search" inbox filter in the staff sentinel for 24 hours.

## Rollback (about 5 minutes)

1. Set `ALL_EO_MODE=log`. Feeds go back to `no-store` / `noindex` immediately.
   Untick the two v1.8.23 plugin switches (the cached copies clear within 1 hour).
2. Remove the two storefront redirects from Step 2.
3. Pause the Merchant Center scheduled fetch.
4. Re-enable the schema plugin blocks turned off in Step 1 if they were needed.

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

## Deferred on purpose: the WordPress plugin

The WordPress shipping plugin was **not edited** in this phase (live 3D viewer guard).
That means:

- The plugin `wp_head` JSON-LD hook and the `ccpatio_hub_jsonld_live` switch are **deferred**.
- There is no root `/llms.txt` on the hub. Use the redirect rule below instead.
- The plugin version is unchanged.

## Step 1. Avoid duplicate structured data (SASWP)

Before any JSON-LD goes live on the storefront, turn off the overlapping product
and organization schema from the SEO/schema plugin (Schema & Structured Data for WP),
so a page never carries two competing Product blocks. Re-check one product page in
Google's Rich Results Test after the change.

## Step 2. Point `/llms.txt` at the hub feed

On the storefront edge (Cloudflare) or in WordPress redirects, add:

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

1. Apply migration `0100` through the normal reviewed migration process.
2. Set `ALL_EO_MODE=live` in the hosting dashboard.
3. Watch the "Google & AI search" inbox filter in the staff sentinel for 24 hours.

## Rollback (about 5 minutes)

1. Set `ALL_EO_MODE=log`. Feeds go back to `no-store` / `noindex` immediately.
2. Remove the two storefront redirects from Step 2.
3. Pause the Merchant Center scheduled fetch.
4. Re-enable the schema plugin blocks turned off in Step 1 if they were needed.

# BUILD PLAN — customer-product-documents

| Meta | Value |
|---|---|
| Phase ID | `customer-product-documents` |
| Mode | `edit` |
| Base | `HEAD` (dirty-base: session-stamp) |
| Target test | `npx vitest run tests/customer-product-documents.test.ts` |
| Expected blast | 16 (override) |

## Goals

1. Portal: upload customer-facing PDFs (mounting specs, FAQs/installation, care guides, other) and assign each to one or more products (optional tags/categories).
2. Schema: additive `ecommerce_customer_documents` + junction `ecommerce_customer_document_products`; sanitize portal action errors.
3. Storefront: expose only published, applicable docs on pull-feed / product payload with stable Hub download URLs (private bucket → signed redirect).
4. Vitest (attachment/filter/serialize) + `tsc --noEmit` + `npm run lint` exit 0.

## Non-goals / manual ops

- Live DB apply of migration `0071` (ops must run migrate against target DB).
- WordPress theme/plugin UI for rendering `_ccpatio_documents_json` (payload is ready; WP consumes on next importer pass).
- Migrating legacy PIM `product_assets` vault PDFs into the shared customer-doc library.

## Acceptance

- Admins can upload a PDF, set metadata, assign to specific SKUs, and toggle published.
- Unassigned / unpublished docs never appear on unrelated product feed rows.
- Download route serves only published documents via short-lived signed URL.
- Vitest / tsc / lint exit 0.

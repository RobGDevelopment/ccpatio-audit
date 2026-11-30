# BUILD PLAN — ghl-ecom-2-woo-ghl-upsert

| Meta | Value |
|---|---|
| Phase ID | `ghl-ecom-2-woo-ghl-upsert` |
| Mode | `edit` |
| Base | `HEAD` |
| Target test | `npx vitest run tests/ghl-ecom-woo-ghl-upsert.test.ts` |
| Deferred | Packets `ghl-ecom-3` … `ghl-ecom-8` (see `GHL_ECOMMERCE_LIVE_ORDERS_BUILD_PLAN.md`) |
| Gate | `GHL_ECOM_SYNC_MODE=log\|live` |

## Goals

1. Deterministic GHL Contact resolution (email → E.164 phone → create) with ownership preservation.
2. Non-destructive open showroom quote nurture (Contact note + `Online Checkout Completed`).
3. Idempotent E-Commerce Opportunity upsert in `GHL_ECOM_PIPELINE_ID` + `ecommerce_order_mirrors` persistence.
4. Sibling Inngest listener on Path B `woo.order.validated` (GHL failure retries; never rolls back paid Woo/QBO).

## Allowed files

See `.cursor/phase.lock` `allowed_files`. Sync `expected_blast_radius` to audited file count.

## Acceptance

- Target Vitest + `tsc --noEmit` + lint + `qa:phase1-build` exit 0
- QCA `"verdict": "CERTIFIED"` (`audit_exit: 0`)

# BUILD PLAN — ghl-ecom-1-schema-domain

| Meta | Value |
|---|---|
| Phase ID | `ghl-ecom-1-schema-domain` |
| Mode | `edit` |
| Base | `HEAD` |
| Target test | `npx vitest run tests/ghl-ecom-order-stage-domain.test.ts` |
| Deferred | Packets `ghl-ecom-2` … `ghl-ecom-8` (see `GHL_ECOMMERCE_LIVE_ORDERS_BUILD_PLAN.md`) |
| Dirty-base carry | Packet 0 blueprint docs still uncommitted |

## Goals

1. Additive `ecommerce_order_mirrors` migration + Drizzle table (incl. `SOLANA_BEACH_PICKUP`, `crm_context`).
2. Pure domain mappers: 6-stage monotonic ranks, 4-step MO stepper, disjoint `GHL_ECOM_STAGE_ID_*` guard, Solana pickup recognition gate.
3. Certify via Vitest + typecheck + lint + `qa:phase1-build` + QCA.

## Allowed files

See `.cursor/phase.lock` `allowed_files` (includes Packet 0 carry-forward). Sync `expected_blast_radius` to audited file count.

## Acceptance

- Target Vitest + `tsc --noEmit` + lint + `qa:phase1-build` exit 0
- QCA `"verdict": "CERTIFIED"` (`audit_exit: 0`)

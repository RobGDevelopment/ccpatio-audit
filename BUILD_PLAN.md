# BUILD PLAN — ghl-ecom-5-cockpit-lines-progress

| Meta | Value |
|---|---|
| Phase ID | `ghl-ecom-5-cockpit-lines-progress` |
| Mode | `edit` |
| Base | `HEAD` (dirty-base carry of certified `ghl-ecom-4-embed-shell-search`) |
| Target test | `npx vitest run tests/ghl-ecom-cockpit-lines-progress.test.ts` |
| Deferred | Packets `ghl-ecom-6` … `ghl-ecom-8` (see `GHL_ECOMMERCE_LIVE_ORDERS_BUILD_PLAN.md`) |

## Goals

1. Right-pane cockpit on `/embed/orders` from `ecommerce_order_mirrors`.
2. Human CPQ line cards via `line-specs` / `ecommerce-32-finish-roster` display names (never raw option hashes or Katana UI links).
3. 4-step Phoenix Factory MO stepper from `mo_progress` + `Needs Attention` when `needs_attention_at` is set.
4. Fulfillment / dispatch badges: `FEDEX_LTL` vs `FACTORY_DELIVERY_TEAM`, Scottsdale vs Solana Beach pickup.
5. Surface CRM VIP / Trade / swatch badges for finish mismatch checks.
6. Keep DB lookup in `live-orders-query.ts` (server-only); pure helpers stay client-safe.

## Allowed files

See `.cursor/phase.lock` `allowed_files`. Sync `expected_blast_radius` to audited file count.

## Acceptance

- Target Vitest + `tsc --noEmit` + lint + `qa:phase1-build` exit 0
- QCA `"verdict": "CERTIFIED"` (`audit_exit: 0`)

# BUILD PLAN — ghl-ecom-3-stage-sync

| Meta | Value |
|---|---|
| Phase ID | `ghl-ecom-3-stage-sync` |
| Mode | `edit` |
| Base | `HEAD` |
| Target test | `npx vitest run tests/ghl-ecom-stage-sync.test.ts` |
| Deferred | Packets `ghl-ecom-4` … `ghl-ecom-8` (see `GHL_ECOMMERCE_LIVE_ORDERS_BUILD_PLAN.md`) |
| Gate | `GHL_ECOM_SYNC_MODE=log\|live` |

## Goals

1. Monotonic GHL stage PUT driven exclusively by `ecommerce_order_mirrors` (never `order_intake` / Path A).
2. Disjoint `GHL_ECOM_STAGE_ID_*` vs factory/won/`GHL_STAGE_ID_*`; reject stage regressions.
3. Persist `mo_progress` (4-step stepper), Katana refs, tracking, and `ghl_stage_pushed*`.
4. `Needs Attention` when `now > promised_by` and stage rank &lt; `delivered` (GHL tag only in `live`).

## Allowed files

See `.cursor/phase.lock` `allowed_files`. Sync `expected_blast_radius` to audited file count.

## Acceptance

- Target Vitest + `tsc --noEmit` + lint + `qa:phase1-build` exit 0
- QCA `"verdict": "CERTIFIED"` (`audit_exit: 0`)

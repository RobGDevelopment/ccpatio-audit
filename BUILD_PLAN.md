# BUILD PLAN — strike-m1-wp-sync-fix-and-safe-data-hydration

| Meta | Value |
|---|---|
| Phase ID | `strike-m1-wp-sync-fix-and-safe-data-hydration` |
| Mode | `edit` |
| Base | `HEAD` |
| Target test | `npx vitest run tests/strike-m1-wp-sync-fix-and-safe-data-hydration.test.ts` |
| Deferred | Strike M2 bulk editor / AI copywriter / Vision / Supplier Copilot UI / PDP simulator |

## Goals

1. Unblock Yardi WordPress `Pull & Sync` via Hub Shipping plugin **v1.5.1** (chunked batches, PHP fatal armor, trash-SKU / Elementor parent adoption, resilient JS JSON parser).
2. Normalize Woo REST `baseUrl` to clean origin; keep pull-feed + push catalog flowing for finishes/products/galleries.
3. Safe fill-blank-only hydration of owned catalog data with ironclad Mia-work protection + `portal_audit_log.batch_id` undo.
4. Upgrade Sync-tab Woo harvest to Copy + Galleries + 3D + Slugs with Fill-Empty-Only locked ON and 1-click batch undo.

## Allowed files

See `.cursor/phase.lock` `allowed_files` (BOM-free). Tolerance `0` after final sync of `expected_blast_radius`.

## Acceptance

- Target Vitest + Strike K/L suites + `tsc` + lint + `qa:phase1-build` + `qa:lifecycle` exit 0
- QCA `"verdict": "CERTIFIED"` (`audit_exit: 0`)
- Pre-apply Mia snapshot + post-check zero overwrite of locked Mia fields

# BUILD PLAN — hotfix-wp-plugin-v153-never-parent-variations

| Meta | Value |
|---|---|
| Phase ID | `hotfix-wp-plugin-v153-never-parent-variations` |
| Mode | `edit` |
| Base | `HEAD` |
| Target test | `npx vitest run tests/strike-m1-wp-sync-fix-and-safe-data-hydration.test.ts` |
| Deferred | none |

## Goals

1. Exclude any `-PARENT` / synthetic grouping-shell SKU from pull-feed `variations[]` while keeping `parentSku` on the family.
2. WP plugin v1.5.3: never create/update `WC_Product_Variation` with a `-PARENT` SKU; auto-clean orphan `-PARENT` variations on Pull & Sync.
3. Bump zip/UI labels `1.5.2` → `1.5.3` and certify via Strike M1 vitest + QCA.

## Allowed files

See `.cursor/phase.lock` `allowed_files` (includes dirty-base carry-forward). Tolerance `0` after final sync of `expected_blast_radius` (=47).

## Acceptance

- Target Vitest + `tsc` + lint + `qa:phase1-build` exit 0
- QCA `"verdict": "CERTIFIED"` (`audit_exit: 0`)

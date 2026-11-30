# BUILD PLAN — dynamic-weight-recalc-and-ghl-qbo-order-sync

| Field | Value |
| --- | --- |
| Phase ID | `dynamic-weight-recalc-and-ghl-qbo-order-sync` |
| Intent | Dynamic freight weight recalculation on dimension change (locked-weight preserve + Recalculate button); GHL ecom pipeline bootstrap/inspect + QBO live-gate diagnosis for test order visibility |
| Target test | `npx vitest run tests/mia-catalog-lumbar-ironwood-ottoman-weight.test.ts tests/mia-full-merchandising-unlock.test.ts tests/woo-inbound-portal-preservation.test.ts tests/woo-ghl-qbo-order-sync-gates.test.ts` |
| Blast radius | 18 |

## Acceptance
- Portal drawer auto-recalculates shipping weight when build/packaging dims change and weight is unlocked.
- Locked weight (`operator_locked_fields` / manual edit) is preserved; **Recalculate from Dimensions** snaps back.
- Bootstrap maps live **E-Commerce Orders** 5-stage board + provisions Opportunity `GHL_ECOM_CF_*` under an E-Commerce Orders folder.
- Vitest target suites + `tsc --noEmit` + `npm run lint` exit 0.

# BUILD PLAN — packaging-catalog-addon-alignment

| Meta | Value |
|---|---|
| Phase ID | `packaging-catalog-addon-alignment` |
| Mode | `edit` |
| Base | `HEAD` (dirty-base: session-stamp) |
| Target test | `npx vitest run tests/catalog-save-ironwood-slide-addons.test.ts tests/mia-addons-woo-waf-and-db-stability.test.ts tests/woo-shipping-bridge-and-taxjar.test.ts tests/multi-item-packaging-and-addon-ship-alignment.test.ts` |
| Expected blast | 18 (override) |

## Goals

1. Deterministic multi-item package consolidation in `consolidatePallets`: combine when volume/height/weight/stackable allow; split when limits exceeded or non-stackable/oversized.
2. Keep build dims (`overallWidthIn` / Depth / Height) distinct from freight crate dims (`catalog_ship_profiles`).
3. Ironwood Accents ($100/arm) + Slide Table Upgrade: parcel builtins so LTL quote never invents seating/table fallback crates; per_arm feed + plugin arm-count pricing.
4. Journal migration `0070_ironwood_slide_table_addons` for drizzle migrate hygiene.
5. Targeted Vitest + `tsc --noEmit` + `npm run lint` exit 0.

## Non-goals / manual ops (do not fake in CI)

- Live DB apply of 0070 (ops must run migrate against target DB).
- WordPress Admin upload/activate of `ccpatio-hub-shipping.zip` v1.5.5.
- GHL pipeline stage IDs / `*_MODE=live` cutovers.
- Merging Order Desk one-skid packer with Woo N-pallet packer (document dual-packer contract only).

## Acceptance

- Multi-item carts consolidate or split per envelope + content weight cap + stackable.
- Ironwood / Slide Table resolve as parcel ride-along (no phantom LTL mass).
- Feed serializes per_arm as unit price; plugin multiplies by variation arm count.
- `_journal.json` includes 0070.
- Vitest / tsc / lint exit 0.

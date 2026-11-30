# BUILD PLAN — woo-wapf-display-value-quarantine-fix

| Field | Value |
| --- | --- |
| Phase ID | `woo-wapf-display-value-quarantine-fix` |
| Intent | Stop Zod quarantine when Woo/APF sends object `display_value` on `_wapf_meta`; replay script uses portal DB Woo host |
| Target test | `npx vitest run tests/woo-ingress-display-value.test.ts tests/woo-webhook-receiver.test.ts` |
| Blast radius | 8 |

## Acceptance
- `parseWooOrderWebhook` accepts `meta_data[].display_value` as string **or** nested object (JSON-stringified).
- Replay of orders `30360` / `30258` no longer fails Zod with `expected string, received object` after deploy.
- Vitest target suites + `tsc --noEmit` exit 0.

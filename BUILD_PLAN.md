# BUILD PLAN — hub-woo-smart-guidance-subtitle-sync

| Field | Value |
| --- | --- |
| Phase ID | `hub-woo-smart-guidance-subtitle-sync` |
| Status | **CERTIFIED** |
| Binding truth | `FINAL_INTEGRATION_ROADMAP.md` (supreme); Hub vs Woo UX + merchandising subtitle only |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Prior phases | `catalog-first-paint-skeleton` CERTIFIED · `sync-health-woo-finish-activity-ux` CERTIFIED · `photo-picker-hub-woo-diff-and-sync-status` CERTIFIED · `woo-size-variation-grouping-and-parent-sync` CERTIFIED (Phase O) · `optional-subheader` (migration 0073) |
| Current phase.lock | `hub-woo-smart-guidance-subtitle-sync` — explicit `allowed_files` only |
| Target test | `npx vitest run tests/hub-woo-smart-guidance-subtitle-sync.test.ts tests/optional-subheader-and-remove-qdr-cor.test.ts tests/woo-hub-full-field-matrix.test.ts` |
| Expected blast radius | 12 |

---

## Intent

1. **Smart Guidance** — Rule-based plain-English helper on every Hub vs Woo comparison section: Recommended Choice, Why, What happens if you pick the other option, and a always-visible reason when Use Woo / Use Hub is turned off. Zero developer jargon.
2. **Product Subtitle / Size Line** — Relabel Hub drawer field for `subheader_text`, keep it in the comparison modal (Hub recommended), and wire Hub → Woo surgical sync + website under-title line (`.price__changing-text` via `_ccpatio_subheader_text`).

---

## Guardrails

- No `drizzle-kit push` / no destructive migrations (column already exists via 0073)
- No silent flips of `DOWNSTREAM_MUTATIONS` / `ORDER_PIPELINE_MODE` / `*_LEDGER_MODE` / `GHL_FACTORY_ORDERS`
- `/backoffice` remains QBO read-only and locked to `rjg.cal@gmail.com` + AAL2
- Plain-English copy only in operator-facing Smart Guidance (no SSOT / ACF / JSON / GLB / API jargon)

---

## Allowed files

See `.cursor/phase.lock` `allowed_files`.

---

## Verification gate

1. `npx tsc --noEmit`
2. Target Vitest suites (above) exit 0
3. `npm run qa:lifecycle` exit 0

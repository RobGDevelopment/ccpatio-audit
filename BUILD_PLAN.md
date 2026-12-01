# BUILD PLAN — auto-dimension-sku-remint-and-variation-sync

| Field | Value |
| --- | --- |
| Phase ID | `auto-dimension-sku-remint-and-variation-sync` |
| Status | **CERTIFIED** — Edit Details dim→SKU remint · variation-aware Hub vs Woo · `qa:lifecycle` exit 0 · QCA `CERTIFIED` |
| Binding truth | `FINAL_INTEGRATION_ROADMAP.md` (overrides legacy bans); blueprint where roadmap is silent |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Current phase.lock | `auto-dimension-sku-remint-and-variation-sync` — explicit `allowed_files` only; `base_ref: HEAD` |
| Target test | `npx vitest run tests/auto-dimension-sku-remint-and-variation-sync.test.ts tests/measurement-aware-sku-normalizer.test.ts tests/metal-white-ux-undo-log-and-restore.test.ts tests/catalog-row-woo-diff-and-addon-editor.test.ts` |
| Expected blast radius | 15 |

---

## Intent

1. **Automatic Dimension-to-SKU Re-Minter & Alias History** — when width/depth/diameter change in Edit Details, suggest the canonical FIN-* (`FIN-OCN-TAB-30X12`) via measurement-aware / family stem helpers; 1-click Apply remints Hub SKU, records `sku_aliases` + `previous_skus`, and writes undoable `portal_audit_log`. Katana Factory Match searches current + prior aliases.
2. **Variation-Aware Woo Diff & Bidirectional Sync** — Hub vs Woo full-text modal (`max-w-6xl` / `w-[95vw]`) surfaces size variation adds/removes/changes; Keep Hub + Sync This Item pushes family via `pushSkuToWoo`; Accept Woo audits Woo variation snapshots without silent Hub price overwrites.
3. **Certify** — Vitest + `tsc` + lint + `qa:lifecycle` + QCA `CERTIFIED`.

---

## Data Protection Charter (mandatory)

1. **No `drizzle-kit push`**. No destructive migrations — remint uses existing `sku_aliases` + `sku_mappings.attributes.previous_skus` (no new table required).
2. **No silent flips** of `DOWNSTREAM_MUTATIONS`, `*_LEDGER_MODE`, or GHL e-com sync mode.
3. **Preserve Hub SSOT** pricing floors (e.g. `FIN-BRV-ARM-SOF-72X34` at `$2,880` steel / `$3,875` aluminum) — remint and variation sync never overwrite protected Hub prices unless the operator explicitly Accepts Woo on price.
4. Every SKU remint / alias / variation Accept Woo writes granular `before`/`after` to `portal_audit_log` for Activity Log & Undo.

---

## Certification gate

1. Phase `target_test` exit 0  
2. `npx tsc --noEmit`  
3. `npm run lint`  
4. `npm run qa:lifecycle` exit 0  
5. `node .cursor/skills/qca/scripts/qca.mjs` → JSON `verdict: CERTIFIED`

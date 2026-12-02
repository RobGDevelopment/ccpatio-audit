# BUILD PLAN — hub-ssot-item-audit-and-line-item-notepad

| Field | Value |
| --- | --- |
| Phase ID | `hub-ssot-item-audit-and-line-item-notepad` |
| Status | **CERTIFIED** — Phase N Line-Item QC Notepad + Hub SSOT item/finish/add-on verification; `qa:lifecycle` exit 0 · QCA `CERTIFIED` |
| Binding truth | `docs/cad_3d_bom_build_plan.md` invariants + add-on isolation; `FINAL_INTEGRATION_ROADMAP.md` (supreme); `docs/MDM_MASTER_BLUEPRINT.md` where the roadmap is silent |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Prior phase | `ssot-sku-name-remint-and-addon-visibility` — **CERTIFIED** (do not rebuild) |
| Current phase.lock | `hub-ssot-item-audit-and-line-item-notepad` — explicit `allowed_files` only; `base_ref` = `HEAD` |
| Target test | `npx vitest run tests/hub-ssot-item-audit-and-line-item-notepad.test.ts` |
| Expected blast radius | 18 |

---

## Intent

1. **Line-Item QC Notepad** — In-portal notes on product + finish drawers (author, timestamp, Open/Resolved) so Mia / Alejandra / Yardi / John can QC without Google Docs. Catalog list shows a subtle open-note indicator + filter. Persistence via existing `staff_notes` (`panel_location = line_item_qc`) with optional `sku_mappings.attributes.qc_open_count` stamp for list filters; `portal_audit_log` on add/resolve.
2. **Hub SSOT item/finish/add-on verification** — Editable display names, images/swatches, SKU remint/aliases, descriptions, option attributes for Entzo/Nilium, powder coats, Bravada Single Chaise (arm add-on), Mini Loveseat (no erroneous "Bar Height"), Corner Chaise (L/R facing + chaise sizing), Daybed (fly table & umbrella holder pricing/qty). Active/Inactive multi-select continues to suppress `ADD-PRO-COV` / `ADD-QDR-COR` while preserving Dekton-conditional add-ons.

---

## Guardrails

- No `drizzle-kit push` / no destructive migrations / zero schema changes (reuse `staff_notes` + attributes JSON)
- No silent flips of `DOWNSTREAM_MUTATIONS` / `WOO_LEDGER_MODE` / `QBO_LEDGER_MODE` / `CLOVER_LEDGER_MODE` / GHL e-com sync
- Hub SSOT floors (`FIN-BRV-ARM-SOF-72X34` @ `$2,880` / `$3,875`) unchanged
- CAD/3D/BOM remains a toggleable add-on (nullable core FKs)
- Phases L–M surfaces stay certified

---

## Allowed files

See `.cursor/phase.lock` `allowed_files`.

---

## Verification gate

1. `npx tsc --noEmit`
2. `npm run qa:schema-drift`
3. `npm run qa:lifecycle` (exit 0)
4. `node .cursor/skills/qca/scripts/qca.mjs` → `CERTIFIED`

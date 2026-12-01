# BUILD PLAN — cad-dae-matrix-and-cutlist-accuracy

| Field | Value |
| --- | --- |
| Phase ID | `cad-dae-matrix-and-cutlist-accuracy` |
| Status | **CERTIFIED** — COLLADA matrix · face-normal cutlist · stock snap · dimension write gate · `qa:lifecycle` exit 0 |
| Binding truth | `docs/CAD_3D_BOM_BUILD_PLAN.md` Phase A; `FINAL_INTEGRATION_ROADMAP.md` (overrides legacy bans) |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Current phase.lock | `cad-dae-matrix-and-cutlist-accuracy` — explicit `allowed_files` only; `base_ref` pinned to pre-phase HEAD |
| Target test | `npx vitest run tests/cad-dae-matrix-and-cutlist-accuracy.test.ts` |
| Expected blast radius | 10 |

---

## Intent

1. **Fix COLLADA row-major matrices** — translation at `m[3]/`m[7]`/`m[11]`; compose ancestor chains in float64; traverse `library_nodes` / `instance_node`; honor `unit` + `up_axis`; flag mirrored / non-uniform scale.
2. **Face-normal measurement + stock snap** — replace AABB/`roundHalf` with area-weighted `Σ area·n·nᵀ`; snap sections ±1/32 in against `STOCKED_SECTIONS` (preserve `0.75"` / `0.125"`); ordered classification with reason codes (no silent drops; no waterfall shells as cut sticks).
3. **Gate `extractCadDimensions`** — block unverified / mirrored / non-uniform / envelope-mismatched writes to `finished_goods_catalog.length/depth/height`; surface W/D swaps separately.
4. **Certify** — Vitest + `tsc` + lint + `qa:lifecycle` + QCA `CERTIFIED`.

---

## Data Protection Charter (mandatory)

1. **No `drizzle-kit push`**. No destructive migrations in this phase.
2. **No silent flips** of `DOWNSTREAM_MUTATIONS`, `WOO_LEDGER_MODE`, `QBO_LEDGER_MODE`, `CLOVER_LEDGER_MODE`, or GHL e-com sync mode.
3. **Preserve Hub SSOT** pricing floors (e.g. `FIN-BRV-ARM-SOF-72X34` at `$2,880` steel / `$3,875` aluminum) and certified portal capabilities.

---

## Certification gate

1. Phase `target_test` exit 0  
2. `npx tsc --noEmit`  
3. `npm run lint`  
4. `npm run qa:lifecycle` exit 0  
5. `node .cursor/skills/qca/scripts/qca.mjs` → JSON `verdict: CERTIFIED`

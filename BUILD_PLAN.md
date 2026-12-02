# BUILD PLAN — hotfix-roster-schema-drift-guard

| Field | Value |
| --- | --- |
| Phase ID | `hotfix-roster-schema-drift-guard` |
| Status | **CERTIFIED** — schema drift gate · structured roster load error · roster e2e that never skips · `qa:lifecycle` exit 0 |
| Binding truth | `FINAL_INTEGRATION_ROADMAP.md` (supreme); `docs/MDM_MASTER_BLUEPRINT.md` where the roadmap is silent |
| Stack ground truth | Next.js 16.3.2 · App Router · React 19.2.8 · Drizzle 0.45.2 · Supabase SSR · Inngest · Tailwind 4 (`PROJECT_STATE.md`) |
| Current phase.lock | `hotfix-roster-schema-drift-guard` — explicit `allowed_files` only; `base_ref` pinned to pre-phase HEAD (`e4ea2eb`) |
| Target test | `npx vitest run tests/hotfix-roster-schema-drift-guard.test.ts` |
| Expected blast radius | 11 |

---

## Why this phase exists

Two production incidents on 2026-12-01, same cause: `schema.ts` was deployed ahead of the live database.

1. **Migration `0079`** was applied with `.env.test.local` loaded first, so it went to the local test database, not live. `finished_goods_catalog.back_height` was missing in production and every roster load on `/embed/admin/master-catalog` returned HTTP 500. Operators saw "Could not load the E-Commerce roster: Minified React error #441". Fixed by applying `0079` to live at 15:07.
2. **Migration `0080`** was deployed in code at 15:48 before it was applied to live. The CAD intake queue failed until `0080` was applied to live at 15:56.

Neither was caught because the QA gauntlet runs against the local test database, which was itself 19 migrations behind, and the existing embed specs `test.skip` when the portal or a product row is missing.

Migrations `0076`, `0078`, `0079` and `0080` are not in the drizzle journal, so `db:migrate` never applies them. They are applied by hand, per database.

---

## Intent

1. **Schema drift gate** — `src/server/db/schema-drift.ts` (pure) and `scripts/qa/schema-drift-check.ts` compare every table and column in `schema.ts` with `information_schema.columns`, inside a read-only transaction. `--expect local|remote` is required and the script refuses when the resolved host is the other kind.
   - `npm run qa:schema-drift` — local test database; now the second step of `qa:lifecycle`.
   - `npm run db:drift:live` — live database (`.env.local` only); run before every production deploy.
2. **Readable roster error** — `loadInitialEcommerceBundleAction` wraps the roster bundle and returns `{ ok: false, code, error }` instead of throwing; the raw error is logged with `console.error`. `src/server/ecommerce/roster-load-error.ts` classifies missing column/table, expired session and connection failures, and maps anything the client still catches to plain language. The banner never shows a redacted React error code.
3. **Roster e2e that fails instead of skipping** — `tests/e2e/master-catalog-roster-load.spec.ts`: the portal must render, the roster action must answer 200, no error banner, no hydration error; and with the roster call forced to 500, the banner is readable and Retry recovers in place.
4. **Certify** — Vitest + `tsc` + lint + `qa:lifecycle` + QCA `CERTIFIED`.

---

## Allowed files

- `.cursor/phase.lock`
- `BUILD_PLAN.md`
- `PROJECT_STATE.md`
- `package.json`
- `scripts/qa/schema-drift-check.ts`
- `src/server/db/schema-drift.ts`
- `src/server/ecommerce/roster-load-error.ts`
- `src/app/embed/admin/master-catalog/actions.ts`
- `src/app/embed/admin/master-catalog/MasterCatalogClient.tsx`
- `tests/hotfix-roster-schema-drift-guard.test.ts`
- `tests/e2e/master-catalog-roster-load.spec.ts`

---

## Data Protection Charter (mandatory)

1. **No `drizzle-kit push`** and no schema change in this phase. The drift check is read-only.
2. **No silent flips** of `DOWNSTREAM_MUTATIONS`, `WOO_LEDGER_MODE`, `QBO_LEDGER_MODE`, `CLOVER_LEDGER_MODE`, or GHL e-com sync mode.
3. **Preserve Hub SSOT** pricing floors (e.g. `FIN-BRV-ARM-SOF-72X34` at `$2,880` steel / `$3,875` aluminum) and certified portal capabilities. The roster bundle query is unchanged; only its error path is wrapped.

---

## Deploy rule added by this phase

Before `npx vercel --prod`, run `npm run db:drift:live`. If it reports drift, apply the named migration to live first (`.env.local` alone, never layered with `.env.test.local`), then re-run it.

---

## Certification gate

1. Phase `target_test` exit 0  
2. `npx tsc --noEmit`  
3. `npm run lint`  
4. `npm run qa:lifecycle` exit 0  
5. `node .cursor/skills/qca/scripts/qca.mjs` → JSON `verdict: CERTIFIED`

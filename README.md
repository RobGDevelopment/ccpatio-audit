# CC Patio Hub

Next.js App Router middleware and Master Data Management (MDM) Hub for CC Patio operations, connecting GoHighLevel (CRM and quoting), Katana MRP (single live manufacturing tenant), WooCommerce (storefront and Path B checkout), QuickBooks Online (general ledger), Clover POS, and LTL freight rating.

## Repository Layout

| Path | Purpose |
| :--- | :--- |
| `src/` | Next.js App Router application, server domain modules, Inngest workers, Drizzle schema, and embed portals (deployed from repo root to Vercel) |
| `scripts/` | Database migrations, operational CLIs, audit probes, and QA utilities |
| `tests/` | Vitest unit/integration/static-guard suites and Playwright end-to-end specs |
| `docs/` | Architecture reference (`docs/ARCHITECTURE.md`), operations runbook (`docs/RUNBOOK.md`), and SOPs |

## Local Development

```bash
npm install
cp .env.example .env.local   # populate POSTGRES_URL, PIM_SESSION_SECRET, Supabase, and integration keys
npm run db:migrate
npm run dev:pim
```

### Verification Commands

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

## Vercel Deployment

The Next.js application lives at the repository root (`src/`, `package.json`, `next.config.ts`). Do **not** configure a Root Directory override in Vercel.

1. Confirm **Root Directory** is empty (repository root) and **Framework Preset** is **Next.js**.
2. Configure required environment variables in Production and Preview:
   - `POSTGRES_URL` (Supabase pooler connection string)
   - `PIM_SESSION_SECRET` (32+ character signing secret for session cookies)
   - `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
   - `NEXT_PUBLIC_APP_URL` (e.g., `https://hub.ccpatio.com`)
   - Integration secrets and mode flags (see `docs/RUNBOOK.md` for the full switch registry; operational write lanes default to `log` until cutover)
3. Apply additive database migrations against the direct database connection (`npm run db:migrate`) before deploying code that depends on new columns or tables. Never run `drizzle-kit push` against production.
4. Deploy from `main`. A healthy Vercel build takes 1–3 minutes and compiles routes including `/`, `/admin/dictionary`, `/admin/audit`, `/embed/*`, `/m/*`, and `/api/*`.

### Troubleshooting Vercel 404

If a deployment finishes in ~4 seconds and returns `404: NOT_FOUND`, Vercel is not building the Next.js root app. Clear **Root Directory** in Vercel Project Settings, confirm **Framework Preset** is **Next.js**, and trigger **Redeploy**.

## Further Documentation

- [Architecture & System Invariants](docs/ARCHITECTURE.md)
- [Operations Runbook & Switch Registry](docs/RUNBOOK.md)
- [Integration Roadmap](FINAL_INTEGRATION_ROADMAP.md)
- [Governance Policy](GOVERNANCE.md)
- [MDM Master Blueprint](docs/MDM_MASTER_BLUEPRINT.md)

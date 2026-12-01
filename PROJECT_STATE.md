# Project State Grounding

**Sequence Protocol:** Active execution follows `FINAL_INTEGRATION_ROADMAP.md` (supreme) and `docs/MDM_MASTER_BLUEPRINT.md` where the roadmap is silent. Program plan: `BUILD_PLAN.md` (`auto-dimension-sku-remint-and-variation-sync`).

**Stack:** Next.js 16.3.2 | App Router | React 19.2.8 | Drizzle ORM 0.45.2 | Supabase SSR | Inngest | Tailwind 4.

**Foundation (prior program):** `institutional-ops-workspace-hardening` Phases A–F — ops workspace IA · env guardrails / pre-flight · 3D/AR pipeline · FedEx + Will Call Phoenix · order ledger visibility · schemas/health/playbooks. G1–G5 of `ops-capabilities-and-photoreal-studio` certified. Prior catalog: `catalog-row-woo-diff-and-full-addon-editor` CERTIFIED (Hub vs Woo row sync + add-on 3D editor; migration 0076). `catalog-phase1-launch-filter-and-toggle` CERTIFIED (migration 0077).

**Active phase.lock:** `auto-dimension-sku-remint-and-variation-sync` — **CERTIFIED**. Edit Details auto-suggests FIN-* remint on dimension change with `sku_aliases` / `previous_skus` + portal audit undo; variation-aware Hub vs Woo full-text modal; Katana match searches prior aliases. No new destructive migration.

**Data protection (always on):** No `drizzle-kit push` against live. Additive migrations only. No silent flips of `DOWNSTREAM_MUTATIONS` / `*_LEDGER_MODE` / GHL e-com sync mode. Ledger failures retry; paid orders are never deleted. Katana is a single live tenant. Hub SSOT prices (e.g. `FIN-BRV-ARM-SOF-72X34`) never overwritten by Woo unless the operator explicitly Accepts Woo on that price field. Launch-phase seed never mutates prices, descriptions, or `mia_approved`. Dimension remint never overwrites Hub pricing floors.

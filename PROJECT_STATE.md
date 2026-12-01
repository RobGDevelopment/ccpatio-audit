# Project State Grounding

**Sequence Protocol:** Active execution follows `FINAL_INTEGRATION_ROADMAP.md` (supreme) and `docs/MDM_MASTER_BLUEPRINT.md` where the roadmap is silent. Program plan: `BUILD_PLAN.md` (`catalog-phase1-launch-filter-and-toggle`).

**Stack:** Next.js 16.3.2 | App Router | React 19.2.8 | Drizzle ORM 0.45.2 | Supabase SSR | Inngest | Tailwind 4.

**Foundation (prior program):** `institutional-ops-workspace-hardening` Phases A–F — ops workspace IA · env guardrails / pre-flight · 3D/AR pipeline · FedEx + Will Call Phoenix · order ledger visibility · schemas/health/playbooks. G1–G5 of `ops-capabilities-and-photoreal-studio` certified. Prior catalog: `catalog-row-woo-diff-and-full-addon-editor` CERTIFIED (Hub vs Woo row sync + add-on 3D editor; migration 0076).

**Active phase.lock:** `catalog-phase1-launch-filter-and-toggle` — **CERTIFIED**. Additive `ecommerce_listings.launch_phase`; seed Mia's exact 23 Initial Launch families (all size/L-R/single-double variants); Phase 1 Only filter + 1-click row toggle with portal audit undo; batch Woo scope respects Phase 1. Migration 0077 only.

**Data protection (always on):** No `drizzle-kit push` against live. Additive migrations only. No silent flips of `DOWNSTREAM_MUTATIONS` / `*_LEDGER_MODE` / GHL e-com sync mode. Ledger failures retry; paid orders are never deleted. Katana is a single live tenant. Hub SSOT prices (e.g. `FIN-BRV-ARM-SOF-72X34`) never overwritten by Woo unless the operator explicitly Accepts Woo on that price field. Launch-phase seed never mutates prices, descriptions, or `mia_approved`.

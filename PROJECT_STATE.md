# Project State Grounding

**Sequence Protocol:** Active execution follows `FINAL_INTEGRATION_ROADMAP.md` (supreme) and `docs/MDM_MASTER_BLUEPRINT.md` where the roadmap is silent. Program plan: `BUILD_PLAN.md` (`portal-ux-cleanup-na-and-build-specs`).

**Stack:** Next.js 16.3.2 | App Router | React 19.2.8 | Drizzle ORM 0.45.2 | Supabase SSR | Inngest | Tailwind 4.

**Foundation (prior program):** `institutional-ops-workspace-hardening` Phases A–F — ops workspace IA · env guardrails / pre-flight · 3D/AR pipeline · FedEx + Will Call Phoenix · order ledger visibility · schemas/health/playbooks. G1–G5 of `ops-capabilities-and-photoreal-studio` certified. Prior catalog: `catalog-row-woo-diff-and-full-addon-editor` CERTIFIED (Hub vs Woo row sync + add-on 3D editor; migration 0076). `catalog-phase1-launch-filter-and-toggle` CERTIFIED (migration 0077). `auto-dimension-sku-remint-and-variation-sync` CERTIFIED (dim→SKU remint + variation-aware Hub vs Woo). `sketchup-filename-sku-minter-and-staged-intake` CERTIFIED (migration 0078).

**Active phase.lock:** `portal-ux-cleanup-na-and-build-specs` — **CERTIFIED**. Portal IA declutter (Finish vs Add-On separation, collapsed readiness/advanced controls, filter chips + 1-click reset); N/A selectors for Pillow / Arm / SH / BH / Orientation; SH/BH fabrication specs mirrored into FGC + Katana BOM `build_specs`; additive migration `0079_portal_build_specs_na.sql`. Hub SSOT prices untouched.

**Data protection (always on):** No `drizzle-kit push` against live. Additive migrations only. No silent flips of `DOWNSTREAM_MUTATIONS` / `*_LEDGER_MODE` / GHL e-com sync mode. Ledger failures retry; paid orders are never deleted. Katana is a single live tenant. Hub SSOT prices (e.g. `FIN-BRV-ARM-SOF-72X34`) never overwritten by CAD upload/approval or Woo unless the operator explicitly Accepts Woo on that price field. Launch-phase seed never mutates prices, descriptions, or `mia_approved`.

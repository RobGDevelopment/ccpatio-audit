# Project State Grounding

**Sequence Protocol:** Active execution follows `FINAL_INTEGRATION_ROADMAP.md` (supreme) and `docs/MDM_MASTER_BLUEPRINT.md` where the roadmap is silent. Program plan: `BUILD_PLAN.md` (`cad-three-hash-lineage-and-stale-bom`). CAD program plan: `docs/CAD_3D_BOM_BUILD_PLAN.md`.

**Stack:** Next.js 16.3.2 | App Router | React 19.2.8 | Drizzle ORM 0.45.2 | Supabase SSR | Inngest | Tailwind 4.

**Foundation (prior program):** `institutional-ops-workspace-hardening` Phases A–F — ops workspace IA · env guardrails / pre-flight · 3D/AR pipeline · FedEx + Will Call Phoenix · order ledger visibility · schemas/health/playbooks. G1–G5 of `ops-capabilities-and-photoreal-studio` certified. Prior catalog: `catalog-row-woo-diff-and-full-addon-editor` CERTIFIED (Hub vs Woo row sync + add-on 3D editor; migration 0076). `catalog-phase1-launch-filter-and-toggle` CERTIFIED (migration 0077). `auto-dimension-sku-remint-and-variation-sync` CERTIFIED (dim→SKU remint + variation-aware Hub vs Woo). `sketchup-filename-sku-minter-and-staged-intake` CERTIFIED (migration 0078). `portal-ux-cleanup-na-and-build-specs` CERTIFIED (migration 0079; N/A selectors + SH/BH build specs). `cad-dae-matrix-and-cutlist-accuracy` CERTIFIED (Phase A COLLADA matrix + face-normal cutlist).

**Active phase.lock:** `cad-three-hash-lineage-and-stale-bom` — **CERTIFIED**. Additive migration `0080` (three-hash lineage columns + flat `cad_bom_lines`); per-SKU source SHA scope; digest-bound BOM approval; stale-BOM on dimension edits/remints without matching CAD; Katana push/readback digests audited. Hub SSOT prices untouched. CAD lineage FKs remain nullable (additive module).

**Data protection (always on):** No `drizzle-kit push` against live. Additive migrations only. No silent flips of `DOWNSTREAM_MUTATIONS` / `*_LEDGER_MODE` / GHL e-com sync mode. Ledger failures retry; paid orders are never deleted. Katana is a single live tenant. Hub SSOT prices (e.g. `FIN-BRV-ARM-SOF-72X34`) never overwritten by CAD upload/approval or Woo unless the operator explicitly Accepts Woo on that price field. Launch-phase seed never mutates prices, descriptions, or `mia_approved`.

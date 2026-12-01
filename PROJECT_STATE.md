# Project State Grounding

**Sequence Protocol:** Active execution follows `FINAL_INTEGRATION_ROADMAP.md` (supreme) and `docs/MDM_MASTER_BLUEPRINT.md` where the roadmap is silent. Program plan: `BUILD_PLAN.md` (`institutional-ops-workspace-hardening`).

**Stack:** Next.js 16.3.2 | App Router | React 19.2.8 | Drizzle ORM 0.45.2 | Supabase SSR | Inngest | Tailwind 4.

**Active phase.lock:** `schemas-health-playbooks` (Phase F) — naming/schema guards, 3D viewer camera framing, operator playbooks, Training Hub cross-links.

**Prior phases (A–E):** Ops workspace IA · env guardrails / pre-flight · 3D/AR pipeline · FedEx + Will Call Phoenix · order ledger visibility — see `BUILD_PLAN.md`.

**Data protection (always on):** No `drizzle-kit push` against live. Additive migrations only. No silent flips of `DOWNSTREAM_MUTATIONS` / `*_LEDGER_MODE` / GHL e-com sync mode. Ledger failures retry; paid orders are never deleted. Katana is a single live tenant.

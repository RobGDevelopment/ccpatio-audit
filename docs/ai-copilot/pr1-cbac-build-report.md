# PR1 CBAC Build Report

**Branch:** `cursor/ai-copilot-pr1-cbac-0579` @ `9b0b6ae` (based on `6c01ad2`; brief name `feat/ai-copilot-pr1-cbac` renamed for `cursor/*-0579` prefix)  
**Worktree:** `C:\Workspace\ccpatio-audit-ai-pr1`  
**Main checkout:** `C:\Workspace\ccpatio-audit` — porcelain **20 lines unchanged**  
**Draft PR:** https://github.com/RobGDevelopment/ccpatio-audit/pull/1 (`cursor/ai-copilot-pr1-cbac-0579` → `main`)

## Executive
Rob’s 5 Round-2 sign-offs implemented in an isolated worktree. Zero `package.json` / `src/server/db/schema.ts` edits. Migration `0082` staged only — **not** applied to live Postgres. No push to `origin/main`.

## Files added (13)

| Path |
|---|
| `src/server/db/migrations/0082_ai_copilot_cbac.sql` |
| `src/server/db/schema/ai-copilot.ts` |
| `src/lib/ai/db.ts` |
| `src/lib/ai/capabilities.ts` |
| `src/lib/ai/print-studio-specs.ts` |
| `src/lib/ai/design-template-modes.ts` |
| `src/lib/ai/rbac-policy.ts` |
| `src/lib/ai/usage-ledger.ts` |
| `src/lib/ai/staged-actions.ts` |
| `src/server/pipeline/ai-copilot-mode.ts` |
| `src/app/api/ai/admin/policies/route.ts` |
| `src/components/ai/AiAccessControlMatrix.tsx` |
| `tests/ai-copilot/pr1-cbac-and-guardrails.test.ts` |

## Verification

### `npx tsc --noEmit` (worktree)
Exit code **0** (clean).

### Vitest
```
✓ tests/ai-copilot/pr1-cbac-and-guardrails.test.ts (15 tests) 22ms
Test Files  1 passed (1)
Tests  15 passed (15)
```

Covered: external 403 hard-deny; Mia blocked from CFO/COGS/root; implication + Trade Net guard; Maker-Checker watermark / self-approval / peer forbid / Mia approve+edit / fallback root; 3-mode + SSOT 422; daily+monthly parallel reservation; prepress bleed / trifold / spine / saddle-stitch; `AI_COPILOT_MODE` default disabled.

### Main porcelain proof
`git -C C:\Workspace\ccpatio-audit status --porcelain` → **20** lines (same Clover/QBO WIP set). Worktree-only changes.

## Constraints honored
- Isolated worktree off `6c01ad2`
- No Upstash / no new npm deps
- No `citext` (text + lower/btrim CHECKs)
- Seeds: Rob + Hamid root_owner; Mia ai_super_admin
- Pack-stable tool lists in `capabilities.ts` (execute-time CBAC still hard-gates)

## Not done (by design for later PRs)
- Mount `AiAccessControlMatrix` into Sync & Health chrome (UI file shipped; portal mount can land with PR2 shell)
- Apply `0082` to prod
- Streaming / Anthropic SDK

# Round 2 — Staff Engineering Rebuttal & Consensus Matrix
## CBAC Checkbox Matrix · Postgres-Only Infra · Cache · FinOps · Tear Sheets

**Checkout:** `C:\Workspace\ccpatio-audit` · **Branch:** `main` · **HEAD:** `6c01ad2`  
**Mode:** 100% read-only forensics (repo porcelain unchanged)  
**Runtime:** Node `v24.22.3` · npm `11.14.1`  
**Store path:** `/cursor/stores/self/docs/round-2-cbac-architecture-debate.md`

---

## Executive Summary (verdicts + open sign-offs)

| Topic | Verdict |
|---|---|
| **1. CBAC + root_owner ceiling** | **SYNTHESIZE WITH MODIFICATION** — adopt Mia’s per-user checkbox matrix + 2-ring admin; keep capability *implication graph* + *frozen capability packs* for prompt-cache stability (do not naively omit bespoke tool JSON per user). |
| **2. Drop Upstash → Postgres** | **CONCEDE** — pure Postgres is correct for ~10 staff; HITL CAS + `ai_daily_usage` reservation pattern fits existing `getDb`/`getMutexDb` design. Upstash not required. |
| **3. Cut sync Haiku Lane A** | **SYNTHESIZE WITH MODIFICATION** — 0ms TS router for interactive chat; deterministic fuzzy SKU inside `search_catalog_ssot`; keep **optional Haiku structured extract only as an in-tool step** for multi-line PDF/email RFQs (not a pre-stream tax). |
| **4. QBO marketing firewall** | **CONCEDE** — kill subtype wildcards + regex; explicit `Account.Id` allowlist (`ai_qbo_marketing_account_allowlist`) editable only by `root_owner`. P&L rows already expose `accountId` in Hub normalizer. |
| **5. Tear sheet read vs GHL attach** | **CONCEDE** — PDF preview/download = `read_only` + ephemeral Storage signed URL; GHL attach/send = `staged_hitl`. |
| **6. npm peers + auth hygiene** | **SYNTHESIZE** — AI SDK peers OK on Node 24 / Zod 4 / React 19; lazy `user_id` bind OK with caveats; **do not revoke** `yardi@` email-SuperAdmin for Woo; **do** treat DB `SuperAdmin` on `johns@`/`yardifox@` as separate from AI hard-deny (optional portal hygiene, not a Woo blocker for yardi). |

### Open sign-offs needed from Rob (blockers before PR1 code)

1. Approve **CBAC capability catalog + implication graph** (especially root-only caps: `cfo.full_qbo_ledger_read`, `pricing.cogs_margin_read`, `ai_admin.root_owner`).
2. Approve **capability-pack caching strategy** (LLM may *see* pack-level tools; server CBAC is the hard gate) vs. strict per-user tool omission (worse FinOps).
3. Approve **Postgres-only** locks/usage (no Upstash) and daily/monthly default caps.
4. Approve building **root_owner QBO Account.Id picker** (metadata-only CoA query via existing `fetchQboChartOfAccounts`) before Mia marketing tools go live.
5. Confirm whether `yardifox@gmail.com` / `johns@primeview.com` should keep **portal** `user_roles.SuperAdmin` for Woo plumbing, or be demoted to partner — **AI hard-deny is independent either way**.

---

## Topic 1 — CBAC Checkbox Matrix + `root_owner` Ceiling

### Verdict: **SYNTHESIZE WITH MODIFICATION**

Rob’s product directive is right for a 8–12 person shop: coarse roles over/under-grant. Live DB already proves role reuse is dangerous (`johns@`, `yardi@`, `yardifox@` all hold `user_roles.SuperAdmin` at `6c01ad2` forensics). A decoupled **capability bitfield** with default-deny is the correct SSOT for AI.

#### What I concede
- Replace Round-1 5-tier role enum as the *primary* authorization unit with **atomic capabilities**.
- Presets (“Showroom Starter”, “Shop Starter”, …) are UI macros only — persisted state is the checkbox set.
- 2-ring admin: `ai_super_admin` (Mia) vs `root_owner` (Rob/Hamid) with hard code+DB denial so Mia cannot grant CFO/COGS/root.

#### Footguns (push back / harden)

**1. Multi-capability tool dependencies.**  
If Mia enables `quotes.rfq_stage` but leaves `catalog.retail_read` off, RFQ staging cannot resolve SKUs or show retail totals without silently elevating. Foolproof rule: **server-side implication graph** (not just UI hints):

| Capability | Requires (auto-implied or reject save) |
|---|---|
| `quotes.deterministic_calc` | `catalog.retail_read` |
| `quotes.rfq_stage` | `catalog.retail_read` + `quotes.deterministic_calc` |
| `tearsheet.trade_pdf` | `tearsheet.retail_pdf` + `pricing.trade_discount_read` |
| `ghl.commit_staged_writes` | at least one of `quotes.rfq_stage` \| `comms.draft_stage` \| `tearsheet.*` attach |
| `marketing.qbo_spend_attribution_read` | *(no retail imply)* but requires non-empty allowlist rows at execute time |
| `cfo.full_qbo_ledger_read` | **root_owner grant only**; implies nothing Mia-grantable |
| `pricing.cogs_margin_read` | **root_owner grant only** |

On matrix save: either auto-check prerequisites (recommended UX) or reject with field errors. Execute path re-validates implications (never trust UI).

**2. Privilege escalation.**  
`ai_admin.manage_team_permissions` must **not** allow writing root-only capabilities. Enforce in SQL CHECK / trigger **and** API: updates to `pricing.cogs_margin_read`, `cfo.full_qbo_ledger_read`, `is_root_owner` require actor.`is_root_owner = true`. Mia’s row cannot set her own root caps.

**3. Hard-deny externals.**  
Code denylist (`@primeview.com`, `yardifox@gmail.com`, `johns@primeview.com`, non-allowlisted domains) runs **before** matrix reads. Mia UI must not list them as toggleable principals (filter query). Even a hand-crafted SQL row stays inert if route gate denies.

#### Prompt-cache impact (critical)

Anthropic ephemeral caching is **prefix / block** based. Round-1 Breakpoint #2 cached one tool JSON per coarse role (~4 permutations). Naïve CBAC with 16 independent bits ⇒ up to \(2^{16}=65536\) tool-array shapes. Even with alphabetical tool ordering, **a single differing tool early in the serialized tools array breaks the remainder of that cache block**. Anthropic does **not** give you free “20-block fuzzy merge” across divergent tool sets in a way that restores ≥85% hits when every user has a unique omission set.

**Math (token-weighted, not request-weighted):**

- Breakpoint 1 constitution ≈ 2–3k tokens — **100% shared** if identical.
- Breakpoint 3 catalog digest ≈ 6–10k — **100% shared** (version key).
- Breakpoint 2 tools ≈ 4–8k — **only shared among identical capability fingerprints**.

If tools are 40% of prompt tokens and only 3/10 users share a fingerprint, Breakpoint-2 hit rate ≈ 30–50% of tool tokens. Overall cacheable share:

\[
0.60\times(B1+B3\ hits) + 0.40\times(B2\ hits) \approx 0.60(1.0) + 0.40(0.4) = 0.76
\]

→ **~76%**, below the 85% FinOps target, if bespoke omission is common.

**Superior layout (synthesis):**

1. Define **frozen capability packs** (6 max) with **alphabetically ordered, immutable tool arrays** used as Breakpoint #2 content. Examples: `pack.showroom`, `pack.shop`, `pack.ops_marketing`, `pack.exec_cfo`, `pack.ai_admin_ops`.
2. Map each user’s checkbox set → **smallest pack that covers enabled tools** (round-up), OR exact pack if Mia left the preset untouched.
3. **Register pack tools to the LLM** (stable cache).
4. **Execute-time CBAC** still denies any tool/capability the user lacks (returns structured `capability_denied`). Sensitive root-only tools (`query_executive_cfo_*`, COGS fields) are **never** placed in Mia-grantable packs — they only appear in `pack.exec_cfo` when `cfo.full_qbo_ledger_read` is true (tiny population; cache miss acceptable).

Security trade: LLM may *know of* a tool the user cannot run (for non-root packs). Mitigation: tool descriptions say “may return capability_denied”; never put CFO/COGS tools in non-exec packs; DTO firewall still strips fields.

**Alternative rejected:** one cached “all tools” block for everyone — maximizes cache but maximizes prompt-injection surface (model tries forbidden tools constantly). Packs are the middle path.

---

## Topic 2 — Drop Upstash; Postgres locks & usage

### Verdict: **CONCEDE**

External architect is correct for this repo’s scale and existing patterns.

### Repo evidence

`src/server/db/client.ts`:

- `getDb()` — `postgres(url, { prepare: false, max: POSTGRES_POOL_MAX \|\| 8, idle_timeout: 20 })` (L20–25).
- `getMutexDb()` — dedicated `max: 1` client for QBO mutex; prefers `POSTGRES_URL_TX` transaction pooler **6543** (L63–127). Explicit warning against session pooler 5432 exhausting clients.
- `prepare: false` required for Supavisor transaction mode.
- `src/server/db/advisory-lock.ts` already uses **Postgres advisory locks** on a dedicated connection for Katana — pattern proven in-tree.
- **Zero** `@upstash/*` in `package.json` / `src/`.

### Why Postgres is enough for 10 internal users

| Concern | Postgres design | Notes |
|---|---|---|
| HITL idempotent commit | `UPDATE ai_staged_actions SET status='committed', committed_at=now() WHERE id=$1 AND actor_user_id=$2 AND status='pending_approval' AND expires_at>now() AND payload_sha256=$3 RETURNING *` | Single-row CAS; 0 rows → 409. No Redis NX needed. |
| Daily/monthly spend | `ai_daily_usage` upsert | See reservation below |
| RPM | Fixed 60s window counter on same table or `ai_rpm_windows` | 10 users × bursts ≪ DB capacity |
| Catalog digest | SHA of roster+feed version in `ai_runtime_kv` or env/build hash | No pub/sub required; invalidate by writing new version row |

### Race window: parallel tabs before stream #1 settles

**Real hazard** if you only debit tokens *after* the Anthropic stream ends: five parallel chats can all pass a pre-check reading `spend_usd=0`.

**Fix (no Redis):** pre-stream **reservation** in one transaction:

```sql
INSERT INTO ai_daily_usage (user_id, usage_date, spend_usd, reserved_usd, request_count, last_request_at)
VALUES ($1, CURRENT_DATE, 0, $est, 1, now())
ON CONFLICT (user_id, usage_date) DO UPDATE
SET
  reserved_usd = ai_daily_usage.reserved_usd + EXCLUDED.reserved_usd,
  request_count = ai_daily_usage.request_count + 1,
  last_request_at = now()
WHERE ai_daily_usage.spend_usd + ai_daily_usage.reserved_usd + EXCLUDED.reserved_usd
      <= (SELECT daily_usd_cap FROM ai_actor_policies WHERE user_id = $1 AND is_enabled)
RETURNING *;
-- 0 rows => 429 budget exceeded
```

Post-stream reconciliation (short DB checkout — **do not hold pool connection across the Anthropic SSE**):

```sql
UPDATE ai_daily_usage
SET reserved_usd = GREATEST(0, reserved_usd - $est),
    spend_usd = spend_usd + $actual
WHERE user_id=$1 AND usage_date=CURRENT_DATE;
```

Serverless note: stream handlers must **release** the `postgres.js` connection before awaiting the model stream; only reserve/reconcile around short transactions. With `max: 8` and transaction pooler, 10 staff streaming is fine; do **not** pin session-pooler connections for AI.

**When Upstash would be justified later:** multi-region active-active Hub, or >100 concurrent AI users with sub-5ms RPM. Neither applies now.

---

## Topic 3 — Cut synchronous Haiku Lane-A pre-classifier

### Verdict: **SYNTHESIZE WITH MODIFICATION**

### Concede
A mandatory `<600ms` Haiku hop before every Sonnet stream is a latency tax and overstated FinOps driver. Prefer:

1. **0ms deterministic router** from: UI chip id, attachment MIME, `allow_haiku|sonnet|extended_thinking_vision`, active Hub workspace tab (`two-tab-portal.ts` Catalog / Orders / Sync).
2. **Fuzzy SKU resolution inside `search_catalog_ssot`** via TS/SQL — not a separate LLM call.

### Repo evidence on search quality
Existing search is mostly `ilike('%q%')` on SKU/name/category — e.g. `three-way-harvest-store.ts` L1351–1356. That **will not** alone resolve `"ocean mini loveseat in charcoal with granite cushions"` into `FIN-…` + `PWD-…` + fabric SKU.

**Deterministic scorer (proposed, still <15–25ms in-process):**
- Tokenize query; match against `ecommerce_listings.product_name`, `collection_label`, `global_sku`, finish `displayName`/`aliases` from `ECOMMERCE_32_FINISHES` (L64–111).
- Weight: exact SKU > collection+silhouette tokens > finish tokens; reject if top score < threshold; return candidates with confidence for the LLM to disambiguate **using the tool result**, not a pre-call.

### Push back — when Haiku is still warranted
Unstructured **15-line PDF / email RFQs** and messy designer markups: pure SQL cannot segment line items, quantities, and “TBD finish”. Keep Haiku (or Sonnet) **as an optional step inside** `parse_unstructured_rfq_to_staged_quote` after the user already started a streaming turn / uploaded a file — **not** as a global pre-classifier on every chat.

### Revised FinOps (more realistic)
Assume 10 users × **15** chats/day (not 40) × mix 60% Haiku-direct lookups / 35% Sonnet ops / 5% thinking/vision; 85%+ cache on B1+B3 and pack-stable B2:

| Line | Monthly |
|---|---|
| Interactive API (revised) | **~$60–120** |
| RFQ/vision/tear-sheet bursts | **~$20–40** |
| **Total** | **~$80–160** vs $250–300 seat spend |

Round-1 `$150–230` was conservative-high; sync Lane-A removal + pack caching is how we stay at the low end.

---

## Topic 4 — Close `OfficeGeneralAdministrativeExpenses` leak

### Verdict: **CONCEDE**

Round-1 subtype allow + regex deny was a footgun. Legal/CPA/HR/IT/travel can sit under G&A with non-matching names.

### Exact QBO mechanics in *this* repo

1. **Chart of Accounts (metadata, no balances):**  
   `fetchQboChartOfAccounts()` in `src/server/integrations/qbo/client.ts` L168–201 runs:
   `SELECT Id, Name, FullyQualifiedName, AccountType, AccountSubType, Active FROM Account WHERE Active = true MAXRESULTS 500`  
   → perfect source for a root_owner picker (Id + type/subtype only).

2. **P&L rows include Account IDs when Intuit sends them:**  
   `normalizeQboReport` / `flattenRows` in `reports.ts` L155–188 already reads `row.ColData[0].id` into `accountId`. Downstream backoffice (`proforma-engine.ts`, `anomalies.ts`) already consumes `accountId`.

3. **Firewall rule:**  
   After `fetchQboProfitAndLossByMonth`, **drop every row whose `accountId` ∉ `ai_qbo_marketing_account_allowlist`**. Rows with missing `accountId` → **drop** (fail-closed). Never filter by subtype or regex.

4. **Live CoA listing:** Not executed this round (token refresh can POST to Intuit OAuth — disallowed under read-only ringfence). Design the picker against `fetchQboChartOfAccounts` for PR3; Rob/Hamid click Expense/Advertising candidates once.

`arizona-gaap-accounts.ts` still has **no marketing expense keys** (only `merchantProcessingFees` as Expense) — confirms allowlist must be data-driven, not hardcoded GAAP seed.

---

## Topic 5 — Tear sheet preview vs GHL attach

### Verdict: **CONCEDE**

### Repo evidence
`generateTearSheetPdf` (`src/server/pim/tear-sheet.ts`):
- Returns `{ pdf: doc.output("datauristring"), omitted }` (L211) — a **base64 data URI**, not a Storage path.
- Already gates to `@ccpatio.com` session (L18–21).
- Pulls hero from `product-images` vault; renders via jsPDF + sharp.
- Typical single-SKU tear sheet: roughly **150KB–800KB** PDF (hero JPEG capped ~1600px @ q82) — fine for download, **bad** as JSONB in `ai_messages.parts`.

### Revised tool split
| Action | Mode | Storage |
|---|---|---|
| Generate + split-pane preview + download | `read_only` | Upload bytes to **ephemeral** prefix `ai-ephemeral/{userId}/{actionId}.pdf` (prefer dedicated bucket or `product-documents/ai-ephemeral/…`); return **signed URL** (e.g. 15–60 min). |
| Attach/send to GHL contact | `staged_hitl` | Commit copies/links durable artifact + GHL note/file API |

TTL cleanup: Inngest cron deletes `ai-ephemeral/**` older than 24h (Lane D style). Do **not** pollute permanent tear_sheet vault kinds in `asset-vault.ts` KIND_POLICY.

---

## Topic 6 — `npm view` + `auth.uid()` lazy bind + SuperAdmin hygiene

### Verdict: **SYNTHESIZE**

### Live `npm view` (read-only registry)

| Package | Latest | Engines | Peers vs Hub |
|---|---|---|---|
| `ai` | **7.1.3** | `node >=22` | `zod: ^3.25.76 \|\| ^4.1.8` → **OK** with `zod@^4.4.3` |
| `@ai-sdk/anthropic` | **4.0.118** | `node >=22` | same Zod peer → **OK** |
| `@ai-sdk/react` | **4.0.198** | `node >=22` | `react: ^18 \|\| ~19.0.1 \|\| ~19.1.2 \|\| ^19.2.1` → **OK** with `react@19.2.8` |
| Local/Vercel Node | **v24.22.3** | — | Satisfies `>=22` |

### Lazy `user_id = auth.uid()` binding
- Persist policies keyed by **email** (unique) with nullable `user_id`.
- On first authenticated AI request: if `email_confirmed_at` set and `user_id` null → bind `auth.uid()`.
- Caveats: email change in Supabase Auth won’t auto-migrate; bind is one-shot; concurrent first logins need `UPDATE … WHERE user_id IS NULL` CAS.
- Prefer Mia inviting by email before first login (`is_enabled=false` until she checks boxes).

### Revoking portal `SuperAdmin` — impact analysis

| Principal | How Woo/portal access works today | If `user_roles.SuperAdmin` revoked |
|---|---|---|
| `yardi@primeview.com` | `ECOMMERCE_PORTAL_SUPERADMIN_EMAILS` (roster L53–56) + `LAUNCHPAD_EXTERNAL_DEV_EMAILS`; `isPartnerSession` forced false via email list | **Woo/Master Catalog email path intact**. Safe for AI hard-deny without touching email list. |
| `johns@primeview.com` | `LAUNCHPAD_STOREFRONT_PARTNER_EMAILS`; also currently DB SuperAdmin | Falls back to **partner** path — still can use storefront catalog; loses SuperAdmin-only jumps. Likely **desirable**. |
| `yardifox@gmail.com` | DB SuperAdmin only (not hardcoded); may appear via `HUB_STOREFRONT_PARTNER_EMAILS` env | May **lose portal** unless env partner list includes them. Confirm with Rob before revoke. |
| Orphan `Ops_Manager` / `email null` | Broken row | Safe hygiene delete — no workflow. |

**Recommendation:** AI hard-deny is **code-level** and independent. Portal SuperAdmin cleanup is optional hygiene; **never remove `yardi@` from `ECOMMERCE_PORTAL_SUPERADMIN_EMAILS`** as part of AI work — that email list is Woo infrastructure, not AI RBAC. `canEditWooInfrastructureSecrets` only checks `partnerSession !== true` (roster L450–454), which yardi satisfies via the email SuperAdmin exclusion in `isPartnerSession`.

---

## Revised DDL (CBAC + allowlist + usage)

Hand-applied additive migration (e.g. `0082_ai_copilot_cbac.sql`) — **isolated module**, do not touch dirty `schema.ts` until Clover/QBO WIP merges.

```sql
-- Capability constants enforced in app; stored as jsonb string[] for flexibility.
-- Root-only capabilities may not be written unless actor.is_root_owner.

CREATE TABLE IF NOT EXISTS public.ai_actor_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email citext NOT NULL UNIQUE,
  user_id uuid UNIQUE REFERENCES auth.users(id),
  display_name text,
  is_enabled boolean NOT NULL DEFAULT false,
  is_ai_super_admin boolean NOT NULL DEFAULT false,
  is_root_owner boolean NOT NULL DEFAULT false,
  -- Atomic CBAC checkboxes (default empty = deny all)
  capabilities jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- FinOps / model lanes
  daily_usd_cap numeric(10,2) NOT NULL DEFAULT 2.00,
  monthly_usd_cap numeric(10,2) NOT NULL DEFAULT 40.00,
  allow_haiku boolean NOT NULL DEFAULT true,
  allow_sonnet boolean NOT NULL DEFAULT false,
  allow_extended_thinking_vision boolean NOT NULL DEFAULT false,
  -- Cache / UX: last preset applied (nullable); capabilities remain source of truth
  last_preset text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by_user_id uuid,
  CONSTRAINT ai_actor_capabilities_is_array CHECK (jsonb_typeof(capabilities) = 'array'),
  CONSTRAINT ai_actor_root_super_consistency CHECK (
    NOT (is_root_owner AND NOT is_ai_super_admin) -- root implies super-admin bit for UI
    OR is_root_owner = false
  )
);

CREATE TABLE IF NOT EXISTS public.ai_qbo_marketing_account_allowlist (
  qbo_account_id text PRIMARY KEY,              -- Intuit Account.Id
  account_name text NOT NULL,                   -- denormalized label for UI
  fully_qualified_name text,
  account_type text,
  account_subtype text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by_user_id uuid NOT NULL,             -- must be root_owner at write time
  note text
);

CREATE TABLE IF NOT EXISTS public.ai_daily_usage (
  user_id uuid NOT NULL REFERENCES auth.users(id),
  usage_date date NOT NULL,
  spend_usd numeric(12,4) NOT NULL DEFAULT 0,
  reserved_usd numeric(12,4) NOT NULL DEFAULT 0,
  request_count int NOT NULL DEFAULT 0,
  input_tokens bigint NOT NULL DEFAULT 0,
  output_tokens bigint NOT NULL DEFAULT 0,
  cache_read_tokens bigint NOT NULL DEFAULT 0,
  last_request_at timestamptz,
  PRIMARY KEY (user_id, usage_date)
);

CREATE TABLE IF NOT EXISTS public.ai_monthly_usage (
  user_id uuid NOT NULL REFERENCES auth.users(id),
  usage_month date NOT NULL, -- truncated to month start
  spend_usd numeric(12,4) NOT NULL DEFAULT 0,
  request_count int NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, usage_month)
);

-- Retain Round-1 conversation / staged / audit tables (unchanged intent):
-- ai_conversations, ai_messages, ai_staged_actions, ai_audit_events
-- HITL commit uses UPDATE…RETURNING CAS (no Redis).

CREATE TABLE IF NOT EXISTS public.ai_runtime_kv (
  key text PRIMARY KEY,           -- e.g. catalog_digest_sha
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
```

### Canonical capability strings (app enum)

```
catalog.retail_read
pricing.trade_discount_read          -- Mia-grantable
pricing.cogs_margin_read             -- ROOT ONLY
quotes.deterministic_calc
quotes.rfq_stage
comms.draft_stage
ghl.commit_staged_writes
tearsheet.retail_pdf                 -- read_only preview
tearsheet.trade_pdf
tearsheet.ghl_attach_stage           -- staged_hitl
marketing.copy_stage
marketing.qbo_spend_attribution_read
katana.queues_read
katana.po_eta_read
cad.certified_bom_cutsheet_read
logistics.vision_ltl_claim_stage
cfo.full_qbo_ledger_read             -- ROOT ONLY
ai_admin.manage_team_permissions     -- Mia
ai_admin.root_owner                  -- ROB/HAMID only (mirrors is_root_owner)
```

Hard-deny emails/domains remain in TypeScript constants (not overridable by matrix).

---

## Revised 4-PR Rollout (with `AiAccessControlMatrix.tsx`)

### PR 1 — Foundation: CBAC + hard-deny + Postgres usage + mode badge
- Isolated SQL `0082` + `schema/ai-copilot.ts` (no dirty `schema.ts` touch).
- `resolveAiActorContext` / capability helpers / implication graph.
- Code hard-deny for PrimeView / yardifox / johns.
- `AI_COPILOT_MODE` helper + embed badge.
- `AiAccessControlMatrix.tsx` under Sync & Health (or Admin) — Mia toggles; root-only columns disabled unless `is_root_owner`.
- Vitest: external 403; Mia cannot self-grant CFO/COGS; implication rules; HITL CAS without Redis.
- **Deps:** none required yet (policy unit tests pure). Optional: hold AI SDK until PR2 if `package.json` still dirty.

### PR 2 — Streaming engine + pack cache + showroom tools
- Add `ai@7.1.3`, `@ai-sdk/anthropic@4.0.118`, `@ai-sdk/react@4.0.198` (after WIP sequencing).
- 0ms router; tools: catalog search (deterministic fuzzy), quote math, RFQ stage, comms draft.
- `HubCopilotShell`; Breakpoints 1/2(pack)/3.
- Tear sheet **preview** read_only + ephemeral signed URL.

### PR 3 — Ops/Marketing power suite
- Root_owner QBO Account.Id picker → `ai_qbo_marketing_account_allowlist`.
- Attribution tool (allowlist filter only); Katana queues/PO; vision LTL claim; tear sheet **GHL attach** staged.
- Inngest ephemeral PDF GC + heavy packets.

### PR 4 — Executive CFO + inline triggers + FinOps widget
- `cfo.full_qbo_ledger_read` tools; governance/spend; contextual buttons in ProductDrawer / Orders / Sync.
- Land after Clover/QBO Phase-2 WIP merges.

---

## Consensus Matrix (one-liners)

1. **CBAC:** Adopt Mia checkboxes + root ceiling; **pack-stabilize** tool JSON for cache; server CBAC is law.  
2. **Postgres:** Concede — CAS + reserved_usd; no Upstash.  
3. **Lane A:** Concede sync Haiku tax; keep Haiku only inside fat RFQ/vision tools.  
4. **QBO:** Concede — Account.Id allowlist only; fail-closed on missing ids.  
5. **Tear sheets:** Concede — preview read_only / attach staged.  
6. **npm/auth:** Peers green on Node 24; AI deny ≠ Woo email-SuperAdmin; hygiene optional for johns/yardifox DB roles.

---

## Forensics seal

- Porcelain snapshot at start/end of this Round-2 pass: **identical 20 dirty/untracked WIP lines** (Clover/QBO Phase-2 cluster).  
- No repo files created/edited.  
- This document lives only in the Project agent store.

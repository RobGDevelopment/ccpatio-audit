-- 0082_ai_copilot_cbac.sql
-- Additive AI Copilot CBAC / Maker-Checker / Print Studio foundation.
-- STAGED IN BRANCH ONLY — do NOT apply to live production until after Mia's
-- www.ccpatio.com walkthrough and Clover/QBO Phase-2 WIP merges.
-- Hand-applied like 0076–0081 (not via drizzle journal).
-- Uses text + CHECK (email = lower(btrim(email))) — no citext extension.

BEGIN;

CREATE TABLE IF NOT EXISTS public.ai_actor_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE
    CHECK (email = lower(btrim(email))),
  user_id uuid UNIQUE,
  display_name text,
  is_enabled boolean NOT NULL DEFAULT false,
  is_ai_super_admin boolean NOT NULL DEFAULT false,
  is_root_owner boolean NOT NULL DEFAULT false,
  capabilities jsonb NOT NULL DEFAULT '[]'::jsonb,
  daily_usd_cap numeric(10,2) NOT NULL DEFAULT 2.00,
  monthly_usd_cap numeric(10,2) NOT NULL DEFAULT 40.00,
  allow_haiku boolean NOT NULL DEFAULT true,
  allow_sonnet boolean NOT NULL DEFAULT false,
  allow_extended_thinking_vision boolean NOT NULL DEFAULT false,
  can_approve_supervised_work boolean NOT NULL DEFAULT false,
  supervisor_email text
    CHECK (supervisor_email IS NULL OR supervisor_email = lower(btrim(supervisor_email))),
  fallback_supervisor_email text
    CHECK (
      fallback_supervisor_email IS NULL
      OR fallback_supervisor_email = lower(btrim(fallback_supervisor_email))
    ),
  signoff_gates jsonb NOT NULL DEFAULT '["signoff.public_marketing_and_print","signoff.digital_flipbook_publish","signoff.external_customer_comms_and_quotes","signoff.sensitive_pricing_or_terms"]'::jsonb,
  last_preset text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by_user_id uuid,
  CONSTRAINT ai_actor_capabilities_is_array CHECK (jsonb_typeof(capabilities) = 'array'),
  CONSTRAINT ai_actor_signoff_gates_is_array CHECK (jsonb_typeof(signoff_gates) = 'array'),
  CONSTRAINT ai_actor_root_implies_super CHECK (
    is_root_owner = false OR is_ai_super_admin = true
  )
);

CREATE TABLE IF NOT EXISTS public.ai_qbo_marketing_account_allowlist (
  qbo_account_id text PRIMARY KEY,
  account_name text NOT NULL,
  fully_qualified_name text,
  account_type text,
  account_subtype text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by_user_id uuid NOT NULL,
  note text
);

CREATE TABLE IF NOT EXISTS public.ai_daily_usage (
  user_id uuid NOT NULL,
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
  user_id uuid NOT NULL,
  usage_month date NOT NULL,
  spend_usd numeric(12,4) NOT NULL DEFAULT 0,
  reserved_usd numeric(12,4) NOT NULL DEFAULT 0,
  request_count int NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, usage_month)
);

CREATE TABLE IF NOT EXISTS public.ai_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid NOT NULL,
  actor_email text NOT NULL,
  actor_role text NOT NULL,
  title text,
  route_context text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ai_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES public.ai_conversations(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user','assistant','system','tool')),
  parts jsonb NOT NULL,
  model_lane text,
  thinking_summary text,
  input_tokens int,
  output_tokens int,
  cache_read_tokens int,
  cache_write_tokens int,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ai_staged_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid NOT NULL,
  actor_email text NOT NULL,
  actor_role text NOT NULL,
  action_type text NOT NULL,
  target_system text NOT NULL,
  payload_json jsonb NOT NULL,
  payload_sha256 text NOT NULL,
  human_diff_summary text NOT NULL,
  status text NOT NULL DEFAULT 'pending_self_approval'
    CHECK (status IN (
      'pending_self_approval',
      'pending_supervisor_signoff',
      'approved_for_release',
      'changes_requested',
      'committed',
      'rejected',
      'expired',
      'failed'
    )),
  requires_supervisor_signoff boolean NOT NULL DEFAULT true,
  signoff_gate text,
  assigned_supervisor_email text,
  fallback_supervisor_email text,
  watermark_locked boolean NOT NULL DEFAULT true,
  reviewed_by_user_id uuid,
  reviewed_by_email text,
  reviewed_at timestamptz,
  review_decision text,
  review_notes text,
  supervisor_payload_sha256 text,
  idempotency_key text UNIQUE,
  expires_at timestamptz NOT NULL,
  committed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ai_audit_events (
  id bigserial PRIMARY KEY,
  actor_user_id uuid,
  actor_email text,
  event_type text NOT NULL,
  detail jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ai_runtime_kv (
  key text PRIMARY KEY,
  value text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ai_print_format_presets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_key text NOT NULL DEFAULT 'ccpatio',
  name text NOT NULL,
  category text NOT NULL,
  width_in numeric(10,4) NOT NULL,
  height_in numeric(10,4) NOT NULL,
  bleed_json jsonb NOT NULL DEFAULT '{"kind":"uniform","inches":0.125}'::jsonb,
  safe_margin_in numeric(10,4) NOT NULL DEFAULT 0.25,
  binding text,
  paper_stock text,
  coating text,
  color_mode text NOT NULL DEFAULT '4/4',
  dpi_target int NOT NULL DEFAULT 300,
  fold_guides_json jsonb,
  notes text,
  created_by_email text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_key, name)
);

CREATE TABLE IF NOT EXISTS public.ai_collateral_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid NOT NULL,
  actor_email text NOT NULL,
  generation_mode text NOT NULL
    CHECK (generation_mode IN ('legacy_refresh','legacy_evolved','net_new_concepts')),
  format_preset_id text NOT NULL,
  pricing_mode text NOT NULL DEFAULT 'retail'
    CHECK (pricing_mode IN ('retail','trade')),
  lifecycle_status text NOT NULL DEFAULT 'draft_editing'
    CHECK (lifecycle_status IN (
      'draft_editing',
      'pending_supervisor_signoff',
      'approved_for_release',
      'changes_requested',
      'released'
    )),
  editable_creative_zones jsonb NOT NULL DEFAULT '{}'::jsonb,
  locked_ssot_fields jsonb NOT NULL,
  reference_upload_json jsonb,
  watermark_locked boolean NOT NULL DEFAULT true,
  staged_action_id uuid REFERENCES public.ai_staged_actions(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ai_actor_policies_user_id_idx
  ON public.ai_actor_policies (user_id);
CREATE INDEX IF NOT EXISTS ai_staged_actions_status_idx
  ON public.ai_staged_actions (status);
CREATE INDEX IF NOT EXISTS ai_collateral_drafts_actor_idx
  ON public.ai_collateral_drafts (actor_email);

-- Seed templates (Rob / Hamid / Mia). Safe to re-run (ON CONFLICT DO NOTHING).
INSERT INTO public.ai_actor_policies (
  email, display_name, is_enabled, is_ai_super_admin, is_root_owner,
  capabilities, daily_usd_cap, monthly_usd_cap,
  allow_haiku, allow_sonnet, allow_extended_thinking_vision,
  can_approve_supervised_work, supervisor_email, fallback_supervisor_email,
  signoff_gates
) VALUES
(
  'rjg.cal@gmail.com', 'Rob', true, true, true,
  '["ai_admin.approve_supervised_work","ai_admin.manage_team_permissions","ai_admin.root_owner","cad.certified_bom_cutsheet_read","catalog.retail_read","cfo.full_qbo_ledger_read","comms.draft_stage","ghl.commit_staged_writes","katana.po_eta_read","katana.queues_read","logistics.vision_ltl_claim_stage","marketing.copy_stage","marketing.qbo_spend_attribution_read","pricing.cogs_margin_read","pricing.trade_discount_read","quotes.deterministic_calc","quotes.rfq_stage","studio.business_cards_builder","studio.catalog_and_book_builder","studio.direct_mailers_stage","studio.export_prepress_package","studio.print_collateral_builder","studio.publish_digital_flipbook","studio.reference_design_upload","tearsheet.ghl_attach_stage","tearsheet.retail_pdf","tearsheet.trade_pdf"]'::jsonb,
  10.00, 200.00, true, true, true, true, NULL, NULL, '[]'::jsonb
),
(
  'hamid@ccpatio.com', 'Hamid Salari', true, true, true,
  '["ai_admin.approve_supervised_work","ai_admin.manage_team_permissions","ai_admin.root_owner","cad.certified_bom_cutsheet_read","catalog.retail_read","cfo.full_qbo_ledger_read","comms.draft_stage","ghl.commit_staged_writes","katana.po_eta_read","katana.queues_read","logistics.vision_ltl_claim_stage","marketing.copy_stage","marketing.qbo_spend_attribution_read","pricing.cogs_margin_read","pricing.trade_discount_read","quotes.deterministic_calc","quotes.rfq_stage","studio.business_cards_builder","studio.catalog_and_book_builder","studio.direct_mailers_stage","studio.export_prepress_package","studio.print_collateral_builder","studio.publish_digital_flipbook","studio.reference_design_upload","tearsheet.ghl_attach_stage","tearsheet.retail_pdf","tearsheet.trade_pdf"]'::jsonb,
  10.00, 200.00, true, true, true, true, NULL, NULL, '[]'::jsonb
),
(
  'mia@ccpatio.com', 'Mia', true, true, false,
  '["ai_admin.approve_supervised_work","ai_admin.manage_team_permissions","catalog.retail_read","comms.draft_stage","ghl.commit_staged_writes","katana.po_eta_read","katana.queues_read","logistics.vision_ltl_claim_stage","marketing.copy_stage","marketing.qbo_spend_attribution_read","pricing.trade_discount_read","quotes.deterministic_calc","quotes.rfq_stage","studio.business_cards_builder","studio.catalog_and_book_builder","studio.direct_mailers_stage","studio.export_prepress_package","studio.manage_custom_print_presets","studio.print_collateral_builder","studio.publish_digital_flipbook","studio.reference_design_upload","tearsheet.ghl_attach_stage","tearsheet.retail_pdf","tearsheet.trade_pdf"]'::jsonb,
  5.00, 100.00, true, true, true, true,
  'rjg.cal@gmail.com', 'hamid@ccpatio.com', '[]'::jsonb
)
ON CONFLICT (email) DO NOTHING;

COMMIT;

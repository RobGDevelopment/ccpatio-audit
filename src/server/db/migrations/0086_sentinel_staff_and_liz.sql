-- 0086_sentinel_staff_and_liz.sql
-- PR #41: Hub staff OTP roster + Storefront Sentinel + Liz audit DDL.
-- Additive only. Idempotent. RLS deny-all for Data API (app uses POSTGRES_URL owner).

CREATE TABLE IF NOT EXISTS hub_staff_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  email text NOT NULL,
  display_name text NOT NULL,
  phone text,
  ghl_user_id text,
  role text NOT NULL DEFAULT 'showroom_cs',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hub_staff_members_role_check
    CHECK (role IN ('exec_admin', 'cad_studio', 'showroom_cs'))
);

CREATE UNIQUE INDEX IF NOT EXISTS hub_staff_members_email_uidx
  ON hub_staff_members (lower(email));

CREATE INDEX IF NOT EXISTS hub_staff_members_ghl_user_id_idx
  ON hub_staff_members (ghl_user_id)
  WHERE ghl_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS hub_staff_members_active_role_idx
  ON hub_staff_members (is_active, role);

ALTER TABLE hub_staff_members ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS hub_staff_otp_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  staff_id uuid NOT NULL REFERENCES hub_staff_members(id) ON DELETE CASCADE,
  code_sha256 text NOT NULL,
  channel text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT hub_staff_otp_challenges_channel_check
    CHECK (channel IN ('Email', 'SMS', 'AdminPasskey')),
  CONSTRAINT hub_staff_otp_challenges_attempts_check
    CHECK (attempts >= 0 AND attempts <= 5)
);

CREATE INDEX IF NOT EXISTS hub_staff_otp_challenges_staff_id_idx
  ON hub_staff_otp_challenges (staff_id, created_at DESC);

CREATE INDEX IF NOT EXISTS hub_staff_otp_challenges_open_idx
  ON hub_staff_otp_challenges (staff_id, expires_at)
  WHERE consumed_at IS NULL;

ALTER TABLE hub_staff_otp_challenges ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS sentinel_scan_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  scope jsonb NOT NULL DEFAULT '{}'::jsonb,
  tier smallint NOT NULL DEFAULT 1,
  triggered_by text,
  started_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  summary_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'running',
  CONSTRAINT sentinel_scan_runs_tier_check CHECK (tier IN (1, 2)),
  CONSTRAINT sentinel_scan_runs_status_check
    CHECK (status IN ('running', 'ok', 'failed'))
);

CREATE INDEX IF NOT EXISTS sentinel_scan_runs_started_at_idx
  ON sentinel_scan_runs (started_at DESC);

ALTER TABLE sentinel_scan_runs ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS sentinel_issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  woo_product_id integer,
  family_sku text,
  check_code text NOT NULL,
  severity text NOT NULL DEFAULT 'warn',
  title text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  artifact_fingerprint text NOT NULL,
  fix_route_json jsonb,
  detected_in_run_id uuid REFERENCES sentinel_scan_runs(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'open',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sentinel_issues_severity_check
    CHECK (severity IN ('info', 'warn', 'block')),
  CONSTRAINT sentinel_issues_status_check
    CHECK (status IN ('open', 'accepted', 'resolved', 'suppressed'))
);

CREATE INDEX IF NOT EXISTS sentinel_issues_open_idx
  ON sentinel_issues (status, check_code)
  WHERE status = 'open';

CREATE INDEX IF NOT EXISTS sentinel_issues_woo_product_id_idx
  ON sentinel_issues (woo_product_id);

CREATE INDEX IF NOT EXISTS sentinel_issues_family_sku_idx
  ON sentinel_issues (family_sku);

CREATE INDEX IF NOT EXISTS sentinel_issues_run_id_idx
  ON sentinel_issues (detected_in_run_id);

CREATE INDEX IF NOT EXISTS sentinel_issues_fingerprint_idx
  ON sentinel_issues (woo_product_id, check_code, artifact_fingerprint);

ALTER TABLE sentinel_issues ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS sentinel_suppressions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  woo_product_id integer NOT NULL,
  check_code text NOT NULL,
  artifact_fingerprint text NOT NULL,
  reason text,
  accepted_by_email text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  activity_log_id uuid
);

CREATE UNIQUE INDEX IF NOT EXISTS sentinel_suppressions_active_uidx
  ON sentinel_suppressions (woo_product_id, check_code, artifact_fingerprint)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS sentinel_suppressions_accepted_by_idx
  ON sentinel_suppressions (accepted_by_email);

ALTER TABLE sentinel_suppressions ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS family_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  woo_product_id integer,
  family_sku text,
  author_name text NOT NULL,
  author_email text NOT NULL,
  body text NOT NULL,
  resolved_at timestamptz,
  resolved_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS family_comments_open_idx
  ON family_comments (woo_product_id, created_at DESC)
  WHERE resolved_at IS NULL;

CREATE INDEX IF NOT EXISTS family_comments_family_sku_idx
  ON family_comments (family_sku);

ALTER TABLE family_comments ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS liz_audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  actor_email text NOT NULL,
  actor_label text NOT NULL,
  staff_role text NOT NULL,
  tool_name text NOT NULL,
  args_digest text NOT NULL,
  confirmation_token text,
  result_status text NOT NULL,
  token_in integer,
  token_out integer,
  cost_usd numeric(10, 6),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS liz_audit_events_created_at_idx
  ON liz_audit_events (created_at DESC);

CREATE INDEX IF NOT EXISTS liz_audit_events_actor_email_idx
  ON liz_audit_events (actor_email);

ALTER TABLE liz_audit_events ENABLE ROW LEVEL SECURITY;

-- Seed Rob + Mia as exec_admin (idempotent; unique index is on lower(email)).
INSERT INTO hub_staff_members (email, display_name, role, is_active)
SELECT v.email, v.display_name, v.role, true
FROM (
  VALUES
    ('rjg.cal@gmail.com', 'Rob', 'exec_admin'),
    ('mia@ccpatio.com', 'Mia', 'exec_admin')
) AS v(email, display_name, role)
WHERE NOT EXISTS (
  SELECT 1 FROM hub_staff_members h WHERE lower(h.email) = lower(v.email)
);

UPDATE hub_staff_members
SET
  display_name = CASE lower(email)
    WHEN 'rjg.cal@gmail.com' THEN 'Rob'
    WHEN 'mia@ccpatio.com' THEN 'Mia'
    ELSE display_name
  END,
  role = 'exec_admin',
  is_active = true,
  updated_at = now()
WHERE lower(email) IN ('rjg.cal@gmail.com', 'mia@ccpatio.com');

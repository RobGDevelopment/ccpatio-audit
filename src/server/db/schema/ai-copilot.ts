/**
 * Isolated Drizzle schema for AI Copilot tables.
 * Do NOT import into src/server/db/schema.ts until Clover/QBO WIP merges.
 */
import {
  boolean,
  bigint,
  date,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
  bigserial,
} from "drizzle-orm/pg-core";

export const ai_actor_policies = pgTable("ai_actor_policies", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  user_id: uuid("user_id").unique(),
  display_name: text("display_name"),
  is_enabled: boolean("is_enabled").notNull().default(false),
  is_ai_super_admin: boolean("is_ai_super_admin").notNull().default(false),
  is_root_owner: boolean("is_root_owner").notNull().default(false),
  capabilities: jsonb("capabilities").$type<string[]>().notNull().default([]),
  daily_usd_cap: numeric("daily_usd_cap", { precision: 10, scale: 2 })
    .notNull()
    .default("2.00"),
  monthly_usd_cap: numeric("monthly_usd_cap", { precision: 10, scale: 2 })
    .notNull()
    .default("40.00"),
  allow_haiku: boolean("allow_haiku").notNull().default(true),
  allow_sonnet: boolean("allow_sonnet").notNull().default(false),
  allow_extended_thinking_vision: boolean("allow_extended_thinking_vision")
    .notNull()
    .default(false),
  can_approve_supervised_work: boolean("can_approve_supervised_work")
    .notNull()
    .default(false),
  supervisor_email: text("supervisor_email"),
  fallback_supervisor_email: text("fallback_supervisor_email"),
  signoff_gates: jsonb("signoff_gates").$type<string[]>().notNull(),
  last_preset: text("last_preset"),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  updated_by_user_id: uuid("updated_by_user_id"),
});

export const ai_qbo_marketing_account_allowlist = pgTable(
  "ai_qbo_marketing_account_allowlist",
  {
    qbo_account_id: text("qbo_account_id").primaryKey(),
    account_name: text("account_name").notNull(),
    fully_qualified_name: text("fully_qualified_name"),
    account_type: text("account_type"),
    account_subtype: text("account_subtype"),
    is_active: boolean("is_active").notNull().default(true),
    created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    created_by_user_id: uuid("created_by_user_id").notNull(),
    note: text("note"),
  },
);

export const ai_daily_usage = pgTable(
  "ai_daily_usage",
  {
    user_id: uuid("user_id").notNull(),
    usage_date: date("usage_date").notNull(),
    spend_usd: numeric("spend_usd", { precision: 12, scale: 4 }).notNull().default("0"),
    reserved_usd: numeric("reserved_usd", { precision: 12, scale: 4 })
      .notNull()
      .default("0"),
    request_count: integer("request_count").notNull().default(0),
    input_tokens: bigint("input_tokens", { mode: "number" }).notNull().default(0),
    output_tokens: bigint("output_tokens", { mode: "number" }).notNull().default(0),
    cache_read_tokens: bigint("cache_read_tokens", { mode: "number" })
      .notNull()
      .default(0),
    last_request_at: timestamp("last_request_at", { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.user_id, t.usage_date] })],
);

export const ai_monthly_usage = pgTable(
  "ai_monthly_usage",
  {
    user_id: uuid("user_id").notNull(),
    usage_month: date("usage_month").notNull(),
    spend_usd: numeric("spend_usd", { precision: 12, scale: 4 }).notNull().default("0"),
    reserved_usd: numeric("reserved_usd", { precision: 12, scale: 4 })
      .notNull()
      .default("0"),
    request_count: integer("request_count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.user_id, t.usage_month] })],
);

export const ai_conversations = pgTable("ai_conversations", {
  id: uuid("id").primaryKey().defaultRandom(),
  actor_user_id: uuid("actor_user_id").notNull(),
  actor_email: text("actor_email").notNull(),
  actor_role: text("actor_role").notNull(),
  title: text("title"),
  route_context: text("route_context"),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const ai_messages = pgTable("ai_messages", {
  id: uuid("id").primaryKey().defaultRandom(),
  conversation_id: uuid("conversation_id").notNull(),
  role: text("role").notNull(),
  parts: jsonb("parts").notNull(),
  model_lane: text("model_lane"),
  thinking_summary: text("thinking_summary"),
  input_tokens: integer("input_tokens"),
  output_tokens: integer("output_tokens"),
  cache_read_tokens: integer("cache_read_tokens"),
  cache_write_tokens: integer("cache_write_tokens"),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const ai_staged_actions = pgTable("ai_staged_actions", {
  id: uuid("id").primaryKey().defaultRandom(),
  actor_user_id: uuid("actor_user_id").notNull(),
  actor_email: text("actor_email").notNull(),
  actor_role: text("actor_role").notNull(),
  action_type: text("action_type").notNull(),
  target_system: text("target_system").notNull(),
  payload_json: jsonb("payload_json").notNull(),
  payload_sha256: text("payload_sha256").notNull(),
  human_diff_summary: text("human_diff_summary").notNull(),
  status: text("status").notNull().default("pending_self_approval"),
  requires_supervisor_signoff: boolean("requires_supervisor_signoff")
    .notNull()
    .default(true),
  signoff_gate: text("signoff_gate"),
  assigned_supervisor_email: text("assigned_supervisor_email"),
  fallback_supervisor_email: text("fallback_supervisor_email"),
  watermark_locked: boolean("watermark_locked").notNull().default(true),
  reviewed_by_user_id: uuid("reviewed_by_user_id"),
  reviewed_by_email: text("reviewed_by_email"),
  reviewed_at: timestamp("reviewed_at", { withTimezone: true }),
  review_decision: text("review_decision"),
  review_notes: text("review_notes"),
  supervisor_payload_sha256: text("supervisor_payload_sha256"),
  idempotency_key: text("idempotency_key").unique(),
  expires_at: timestamp("expires_at", { withTimezone: true }).notNull(),
  committed_at: timestamp("committed_at", { withTimezone: true }),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const ai_audit_events = pgTable("ai_audit_events", {
  id: bigserial({ mode: "number" }).primaryKey(),
  actor_user_id: uuid("actor_user_id"),
  actor_email: text("actor_email"),
  event_type: text("event_type").notNull(),
  detail: jsonb("detail").notNull(),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const ai_runtime_kv = pgTable("ai_runtime_kv", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const ai_print_format_presets = pgTable("ai_print_format_presets", {
  id: uuid("id").primaryKey().defaultRandom(),
  org_key: text("org_key").notNull().default("ccpatio"),
  name: text("name").notNull(),
  category: text("category").notNull(),
  width_in: numeric("width_in", { precision: 10, scale: 4 }).notNull(),
  height_in: numeric("height_in", { precision: 10, scale: 4 }).notNull(),
  bleed_json: jsonb("bleed_json").notNull(),
  safe_margin_in: numeric("safe_margin_in", { precision: 10, scale: 4 })
    .notNull()
    .default("0.25"),
  binding: text("binding"),
  paper_stock: text("paper_stock"),
  coating: text("coating"),
  color_mode: text("color_mode").notNull().default("4/4"),
  dpi_target: integer("dpi_target").notNull().default(300),
  fold_guides_json: jsonb("fold_guides_json"),
  notes: text("notes"),
  created_by_email: text("created_by_email"),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const ai_collateral_drafts = pgTable("ai_collateral_drafts", {
  id: uuid("id").primaryKey().defaultRandom(),
  actor_user_id: uuid("actor_user_id").notNull(),
  actor_email: text("actor_email").notNull(),
  generation_mode: text("generation_mode").notNull(),
  format_preset_id: text("format_preset_id").notNull(),
  pricing_mode: text("pricing_mode").notNull().default("retail"),
  lifecycle_status: text("lifecycle_status").notNull().default("draft_editing"),
  editable_creative_zones: jsonb("editable_creative_zones").notNull(),
  locked_ssot_fields: jsonb("locked_ssot_fields").notNull(),
  reference_upload_json: jsonb("reference_upload_json"),
  watermark_locked: boolean("watermark_locked").notNull().default(true),
  staged_action_id: uuid("staged_action_id"),
  created_at: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updated_at: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const aiCopilotSchema = {
  ai_actor_policies,
  ai_qbo_marketing_account_allowlist,
  ai_daily_usage,
  ai_monthly_usage,
  ai_conversations,
  ai_messages,
  ai_staged_actions,
  ai_audit_events,
  ai_runtime_kv,
  ai_print_format_presets,
  ai_collateral_drafts,
} as const;

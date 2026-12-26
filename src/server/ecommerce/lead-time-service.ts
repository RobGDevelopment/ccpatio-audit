/**
 * Phase 7 (Workstream 2) — Build & Ship lead-time rules, database part.
 *
 * Pre-migration safety (0101 not applied yet): a cached `LIMIT 0` probe, run outside any
 * transaction, classifies Postgres 42P01 / 42703 (`describeRosterLoadFailure` → `schema_drift`) as
 * `pending_migration`. Reads then fall back to the built-in defaults (never a 500) and writes answer
 * `pending_migration` (HTTP 503) without touching the database.
 *
 * Every SELECT is bounded. No external calls. Writes are a single idempotent upsert on the
 * `(scope_type, scope_key)` unique key, audited by the caller in `portal_audit_log`.
 */
import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { catalog_lead_time_rules } from "@/server/db/schema";
import { describeRosterLoadFailure } from "@/server/ecommerce/roster-load-error";
import {
  familyRuleSkuAmong,
  indexLeadTimeRules,
  isLeadTimeScopeType,
  resolveLeadTime,
  resolveLeadTimeOriginKind,
  wooLeadTimeMeta,
  type LeadTimeRule,
  type LeadTimeRuleIndex,
  type WooLeadTimeMeta,
} from "@/server/ecommerce/lead-time-rules-pure";

type Db = ReturnType<typeof getDb>;

export const LEAD_TIME_RULE_ROW_LIMIT = 2000;
export type LeadTimeTableState = "ready" | "pending_migration" | "unavailable";

const PENDING_RECHECK_MS = 30_000;
let probeCache: { state: "ready" | "pending_migration"; at: number } | null = null;

export function resetLeadTimeProbeCacheForTests(): void {
  probeCache = null;
}

/** True for Postgres undefined_table / undefined_column (directly or as a Drizzle cause). */
export function isLeadTimeSchemaDrift(error: unknown): boolean {
  return describeRosterLoadFailure(error).code === "schema_drift";
}

/** Cached `LIMIT 0` probe (outside any transaction). */
export async function probeLeadTimeTable(db: Db, now: number = Date.now()): Promise<LeadTimeTableState> {
  if (probeCache?.state === "ready") return "ready";
  if (probeCache?.state === "pending_migration" && now - probeCache.at < PENDING_RECHECK_MS) {
    return "pending_migration";
  }
  try {
    await db.select({ id: catalog_lead_time_rules.id }).from(catalog_lead_time_rules).limit(0);
    probeCache = { state: "ready", at: now };
    return "ready";
  } catch (error) {
    if (isLeadTimeSchemaDrift(error)) {
      probeCache = { state: "pending_migration", at: now };
      return "pending_migration";
    }
    return "unavailable";
  }
}

export type LoadedLeadTimeRules = {
  status: LeadTimeTableState;
  rules: LeadTimeRule[];
  index: LeadTimeRuleIndex;
};

const EMPTY: Omit<LoadedLeadTimeRules, "status"> = { rules: [], index: new Map() };

/** Rules (or an empty list = defaults only). Never throws. */
export async function loadLeadTimeRules(db?: Db): Promise<LoadedLeadTimeRules> {
  let conn: Db;
  try {
    conn = db ?? getDb();
  } catch {
    return { status: "unavailable", ...EMPTY };
  }
  const state = await probeLeadTimeTable(conn);
  if (state !== "ready") return { status: state, ...EMPTY };
  try {
    const rows = await conn
      .select({
        scopeType: catalog_lead_time_rules.scope_type,
        scopeKey: catalog_lead_time_rules.scope_key,
        minBusinessDays: catalog_lead_time_rules.min_business_days,
        maxBusinessDays: catalog_lead_time_rules.max_business_days,
        customerLabel: catalog_lead_time_rules.customer_label,
        syncToWoo: catalog_lead_time_rules.sync_to_woo,
        updatedByEmail: catalog_lead_time_rules.updated_by_email,
        updatedAt: catalog_lead_time_rules.updated_at,
      })
      .from(catalog_lead_time_rules)
      .orderBy(asc(catalog_lead_time_rules.scope_type), asc(catalog_lead_time_rules.scope_key))
      .limit(LEAD_TIME_RULE_ROW_LIMIT);
    const rules: LeadTimeRule[] = rows
      .filter((r) => isLeadTimeScopeType(r.scopeType))
      .map((r) => ({
        scopeType: r.scopeType,
        scopeKey: r.scopeKey,
        minBusinessDays: r.minBusinessDays,
        maxBusinessDays: r.maxBusinessDays,
        customerLabel: r.customerLabel,
        syncToWoo: r.syncToWoo,
        updatedByEmail: r.updatedByEmail,
        updatedAt: r.updatedAt ? r.updatedAt.toISOString() : null,
      }));
    return { status: "ready", rules, index: indexLeadTimeRules(rules) };
  } catch (error) {
    return { status: isLeadTimeSchemaDrift(error) ? "pending_migration" : "unavailable", ...EMPTY };
  }
}

export type UpsertLeadTimeRuleResult =
  | { ok: true; before: LeadTimeRule | null; after: LeadTimeRule }
  | { ok: false; status: "pending_migration" | "unavailable" };

/** Idempotent upsert on (scope_type, scope_key). Returns the previous row for the audit entry. */
export async function upsertLeadTimeRule(
  rule: LeadTimeRule,
  actorEmail: string | null,
  db?: Db,
): Promise<UpsertLeadTimeRuleResult> {
  let conn: Db;
  try {
    conn = db ?? getDb();
  } catch {
    return { ok: false, status: "unavailable" };
  }
  const state = await probeLeadTimeTable(conn);
  if (state !== "ready") return { ok: false, status: state };
  try {
    const [prev] = await conn
      .select({
        minBusinessDays: catalog_lead_time_rules.min_business_days,
        maxBusinessDays: catalog_lead_time_rules.max_business_days,
        customerLabel: catalog_lead_time_rules.customer_label,
        syncToWoo: catalog_lead_time_rules.sync_to_woo,
      })
      .from(catalog_lead_time_rules)
      .where(
        and(
          eq(catalog_lead_time_rules.scope_type, rule.scopeType),
          eq(catalog_lead_time_rules.scope_key, rule.scopeKey),
        ),
      )
      .limit(1);
    const now = new Date();
    await conn
      .insert(catalog_lead_time_rules)
      .values({
        scope_type: rule.scopeType,
        scope_key: rule.scopeKey,
        min_business_days: rule.minBusinessDays,
        max_business_days: rule.maxBusinessDays,
        customer_label: rule.customerLabel,
        sync_to_woo: rule.syncToWoo,
        updated_by_email: actorEmail,
        updated_at: now,
      })
      .onConflictDoUpdate({
        target: [catalog_lead_time_rules.scope_type, catalog_lead_time_rules.scope_key],
        set: {
          min_business_days: rule.minBusinessDays,
          max_business_days: rule.maxBusinessDays,
          customer_label: rule.customerLabel,
          sync_to_woo: rule.syncToWoo,
          updated_by_email: actorEmail,
          updated_at: now,
        },
      });
    return {
      ok: true,
      before: prev ? { scopeType: rule.scopeType, scopeKey: rule.scopeKey, ...prev } : null,
      after: { ...rule, updatedByEmail: actorEmail, updatedAt: now.toISOString() },
    };
  } catch (error) {
    return { ok: false, status: isLeadTimeSchemaDrift(error) ? "pending_migration" : "unavailable" };
  }
}

/**
 * Woo meta for one push (`_ccpatio_lead_time_label` / min / max handling days / origin kind).
 * Never throws: pre-0101 or any read problem resolves the built-in origin default.
 */
export async function resolveLeadTimeMetaForPush(
  input: {
    globalSku: string;
    familySku?: string | null;
    familyMemberSkus?: readonly string[];
    vendorName?: string | null;
    productOrigin?: string | null;
    productName?: string | null;
    collectionLabel?: string | null;
  },
  deps: { loadRules?: () => Promise<LoadedLeadTimeRules> } = {},
): Promise<WooLeadTimeMeta> {
  let index: LeadTimeRuleIndex = new Map();
  try {
    index = (await (deps.loadRules ?? (() => loadLeadTimeRules()))()).index;
  } catch {
    index = new Map();
  }
  const originKind = resolveLeadTimeOriginKind({
    globalSku: input.globalSku,
    vendorName: input.vendorName,
    productOrigin: input.productOrigin,
    productName: input.productName,
    collectionLabel: input.collectionLabel,
  });
  const members =
    input.familyMemberSkus && input.familyMemberSkus.length > 0
      ? input.familyMemberSkus
      : input.familySku
        ? [input.familySku]
        : [input.globalSku];
  const familySku = familyRuleSkuAmong(members, index) ?? input.familySku ?? null;
  return wooLeadTimeMeta(
    resolveLeadTime(
      { globalSku: input.globalSku, familySku, vendorName: input.vendorName ?? null, originKind },
      index,
    ),
  );
}

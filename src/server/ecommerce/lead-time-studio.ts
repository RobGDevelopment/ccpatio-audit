/**
 * Phase 7 (Workstream 1 + 2) — Lead-Time Studio and Tenjam brand unification, server core.
 *
 * Shared by the Server Actions (`master-catalog/lead-time-actions.ts`) and the route
 * (`/api/ecommerce/lead-times`). Every function returns `{ status, body }` with an HTTP status:
 *   401 no session · 403 not an internal catalog approver/admin (every PrimeView partner) ·
 *   400 bad input · 423 Practice (website publishing locked) · 503 `pending_migration` (0101 not
 *   applied) or the store is unreadable · 200 ok.
 *
 * Who may edit: a verified INTERNAL catalog approver (`canApproveCatalogProducts` AND not
 * `isPartnerSession`) or a Hub Admin / SuperAdmin (`canEditCatalogPrices`). Identity always comes
 * from the signed session (never a body field). Partners read lead times only.
 *
 * Saves are audited in `portal_audit_log` and bust the Woo pull-feed cache. The optional 1-click
 * website sync runs `assertCatalogWriteAllowed()` first (423 in Practice / log mode) and then the
 * existing `pushSkuToWoo` path with all of its approver / partner / price gates.
 */
import { actorDisplayName } from "@/lib/privacy/actor-display-name";
import { and, eq, ilike, inArray } from "drizzle-orm";
import { GHL_EMBED_PRINCIPAL_EMAIL } from "@/lib/pim-audit";
import { getDb } from "@/server/db/client";
import { third_party_sources } from "@/server/db/schema";
import { assertCatalogWriteAllowed, CATALOG_PRACTICE_MESSAGE } from "@/server/catalog/publish-guard";
import { canEditCatalogPrices } from "@/server/ecommerce/admin-price-guard";
import { canApproveCatalogProducts } from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  DEFAULT_LEAD_TIMES,
  LEAD_TIME_ORIGIN_LABELS,
  resolveLeadTime,
  resolveLeadTimeOriginKind,
  validateLeadTimeRuleInput,
  type LeadTimeRule,
  type LeadTimeRuleInput,
  type ResolvedLeadTime,
} from "@/server/ecommerce/lead-time-rules-pure";
import {
  loadLeadTimeRules,
  upsertLeadTimeRule,
  type LoadedLeadTimeRules,
  type UpsertLeadTimeRuleResult,
} from "@/server/ecommerce/lead-time-service";
import { isPartnerSession } from "@/server/ecommerce/partner-portal-access";
import {
  normalizePublicVendorBrandName,
  TENJAM_LEGACY_VENDOR_NAME,
  TENJAM_PUBLIC_BRAND,
} from "@/server/seo/public-vendor-brand";


export type LeadTimeActor = {
  email: string;
  name?: string | null;
  ghl_role?: string | null;
  /** Set by authenticated routes that already classified the caller as a partner (never cleared). */
  partner?: boolean;
} | null;

export type StudioResult<T = Record<string, unknown>> = { status: number; body: T };

export const LEAD_TIME_COPY = {
  unauthorized: "Sign in to view lead times.",
  readOnlyPartner: "Lead times are read-only for partner logins. A CC Patio catalog approver can change them.",
  readOnlyStaff: "Only a CC Patio catalog approver or Hub admin can change lead times.",
  pendingMigration:
    "Lead-time editing is not switched on yet (database update pending). The built-in defaults are in use.",
  unavailable: "Lead times could not be saved right now. Please try again in a few minutes.",
  saved: "Lead time saved. The website picks it up on the next sync.",
  syncNeedsSkus: "Choose a product to send to the website, or run Pull & Sync in WordPress.",
  vendorsNormalized: "Brand names updated.",
  syncFailed: "This product could not be sent to the website. Open it and use Sync Family to see what is missing.",
} as const;

export function leadTimeEditAccess(actor: LeadTimeActor): {
  canEdit: boolean;
  isAdmin: boolean;
  partner: boolean;
  reason: string | null;
} {
  if (!actor?.email) return { canEdit: false, isAdmin: false, partner: false, reason: LEAD_TIME_COPY.unauthorized };
  const email = actor.email.trim().toLowerCase();
  const partner = actor.partner === true || isPartnerSession({ email, ghl_role: actor.ghl_role ?? null });
  // The anonymous GHL iframe principal is never an editor.
  const embedSession = email === GHL_EMBED_PRINCIPAL_EMAIL;
  const approver =
    !partner &&
    canApproveCatalogProducts({ email, role: actor.ghl_role ?? null, embedSession, partnerSession: partner });
  const admin = canEditCatalogPrices({ email, role: actor.ghl_role ?? null, embedSession, partnerSession: partner });
  const canEdit = !partner && (approver || admin);
  return {
    canEdit,
    isAdmin: !partner && admin,
    partner,
    reason: canEdit ? null : partner ? LEAD_TIME_COPY.readOnlyPartner : LEAD_TIME_COPY.readOnlyStaff,
  };
}

export type LeadTimeStudioDeps = {
  loadRules?: () => Promise<LoadedLeadTimeRules>;
  /** Vendor (brand) of a SKU when the caller did not pass one; null when none / unreadable. */
  lookupVendor?: (globalSku: string) => Promise<string | null>;
  upsert?: (rule: LeadTimeRule, actorEmail: string | null) => Promise<UpsertLeadTimeRuleResult>;
  audit?: (entry: {
    actorEmail: string | null;
    actorName: string | null;
    summary: string;
    entitySku: string | null;
    before: Record<string, unknown>;
    after: Record<string, unknown>;
    actionType: string;
  }) => Promise<void>;
  bustCache?: () => Promise<void>;
  env?: Record<string, string | undefined>;
  pushSku?: (sku: string) => Promise<{ ok: boolean; practice?: boolean; error?: string }>;
  /**
   * Live-push allowlist check for the website sync: null when the push may proceed (caller on the
   * allowlist, or the target is a verified Staging host), otherwise the plain-English refusal.
   */
  livePushBlockReason?: () => Promise<string | null>;
  loadVendorRows?: () => Promise<VendorRow[]>;
};

async function defaultAudit(entry: Parameters<NonNullable<LeadTimeStudioDeps["audit"]>>[0]): Promise<void> {
  try {
    const { writePortalAuditEntry, resolvePortalActorLabel } = await import("@/server/ecommerce/portal-audit-log");
    await writePortalAuditEntry({
      actor: { email: entry.actorEmail, label: resolvePortalActorLabel(entry.actorEmail, entry.actorName) },
      actionType: entry.actionType,
      entityType: "product",
      entityId: entry.entitySku,
      entitySku: entry.entitySku,
      summary: entry.summary,
      beforeState: entry.before,
      afterState: entry.after,
      undoable: false,
    });
  } catch {
    // Audit table mid-migration in a sandbox must never fail a committed save.
  }
}

async function defaultBust(): Promise<void> {
  const { bustWooPullFeedCache } = await import("@/server/ecommerce/pull-feed-cache-bust");
  await bustWooPullFeedCache();
}

export type LeadTimeStudioView = {
  ok: true;
  tableStatus: LoadedLeadTimeRules["status"];
  canEdit: boolean;
  isAdmin: boolean;
  pendingVendorRenameCount: number | null;
  readOnlyReason: string | null;
  websiteMode: "live" | "practice";
  defaults: Array<{ originKind: keyof typeof DEFAULT_LEAD_TIMES; label: string } & (typeof DEFAULT_LEAD_TIMES)["in_house"]>;
  rules: LeadTimeRule[];
  notice: string | null;
};

/** Read view: defaults + stored rules. Any signed-in operator (partners read-only). */
export async function getLeadTimeStudioView(
  actor: LeadTimeActor,
  deps: LeadTimeStudioDeps = {},
): Promise<StudioResult<LeadTimeStudioView | { ok: false; error: string }>> {
  if (!actor?.email) return { status: 401, body: { ok: false, error: LEAD_TIME_COPY.unauthorized } };
  const access = leadTimeEditAccess(actor);
  const loaded = await (deps.loadRules ?? (() => loadLeadTimeRules()))();
  let pendingVendorRenameCount: number | null = null;
  if (access.isAdmin) {
    try {
      const rows = await (deps.loadVendorRows ?? defaultLoadVendorRows)();
      pendingVendorRenameCount = planVendorNameNormalization(rows).length;
    } catch {
      pendingVendorRenameCount = null;
    }
  }
  return {
    status: 200,
    body: {
      ok: true,
      tableStatus: loaded.status,
      canEdit: access.canEdit && loaded.status === "ready",
      isAdmin: access.isAdmin,
      pendingVendorRenameCount,
      readOnlyReason: access.reason ?? (loaded.status === "ready" ? null : LEAD_TIME_COPY.pendingMigration),
      websiteMode: assertCatalogWriteAllowed(deps.env).allowed ? "live" : "practice",
      defaults: (["in_house", "third_party"] as const).map((originKind) => ({
        originKind,
        label: LEAD_TIME_ORIGIN_LABELS[originKind],
        ...DEFAULT_LEAD_TIMES[originKind],
      })),
      // Partner views never see who edited a rule; staff see a display name (Phase 8, O-6: no emails).
      rules: loaded.rules.map((r) => ({
        ...r,
        updatedByEmail: null,
        updatedByName: access.partner ? null : actorDisplayName(r.updatedByEmail ?? null),
      })),
      notice: loaded.status === "ready" ? null : LEAD_TIME_COPY.pendingMigration,
    },
  };
}

async function defaultLookupVendor(globalSku: string): Promise<string | null> {
  const sku = globalSku.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9-]{1,79}$/.test(sku)) return null;
  const rows = await getDb()
    .select({ vendorName: third_party_sources.vendor_name })
    .from(third_party_sources)
    .where(eq(third_party_sources.global_sku, sku))
    .limit(1);
  return rows[0]?.vendorName ?? null;
}

/** Resolved lead time for one product (drawer read-out). */
export async function getLeadTimeForProduct(
  actor: LeadTimeActor,
  input: { globalSku: string; familySku?: string | null; vendorName?: string | null; productName?: string | null; collectionLabel?: string | null },
  deps: LeadTimeStudioDeps = {},
): Promise<StudioResult<{ ok: true; resolved: ResolvedLeadTime; canEdit: boolean; isAdmin: boolean; readOnlyReason: string | null } | { ok: false; error: string }>> {
  if (!actor?.email) return { status: 401, body: { ok: false, error: LEAD_TIME_COPY.unauthorized } };
  const access = leadTimeEditAccess(actor);
  const loaded = await (deps.loadRules ?? (() => loadLeadTimeRules()))();
  const vendorName =
    input.vendorName ?? (await (deps.lookupVendor ?? defaultLookupVendor)(input.globalSku).catch(() => null));
  const originKind = resolveLeadTimeOriginKind({
    globalSku: input.globalSku,
    vendorName,
    productName: input.productName,
    collectionLabel: input.collectionLabel,
  });
  return {
    status: 200,
    body: {
      ok: true,
      resolved: resolveLeadTime(
        { globalSku: input.globalSku, familySku: input.familySku ?? null, vendorName, originKind },
        loaded.index,
      ),
      canEdit: access.canEdit && loaded.status === "ready",
      isAdmin: access.isAdmin,
      readOnlyReason: access.reason ?? (loaded.status === "ready" ? null : LEAD_TIME_COPY.pendingMigration),
    },
  };
}

/** Save one rule (idempotent upsert). 401 / 403 / 400 / 503 pending_migration / 200. */
export async function saveLeadTimeRule(
  actor: LeadTimeActor,
  input: LeadTimeRuleInput,
  deps: LeadTimeStudioDeps = {},
): Promise<StudioResult<{ ok: true; rule: LeadTimeRule; message: string } | { ok: false; error: string; code?: string }>> {
  if (!actor?.email) return { status: 401, body: { ok: false, error: LEAD_TIME_COPY.unauthorized } };
  const access = leadTimeEditAccess(actor);
  if (!access.canEdit) return { status: 403, body: { ok: false, error: access.reason ?? LEAD_TIME_COPY.readOnlyStaff, code: "forbidden" } };
  const valid = validateLeadTimeRuleInput(input);
  if (!valid.ok) return { status: 400, body: { ok: false, error: valid.error, code: "invalid" } };
  const saved = await (deps.upsert ?? ((rule, email) => upsertLeadTimeRule(rule, email)))(valid.rule, actor.email);
  if (!saved.ok) {
    return saved.status === "pending_migration"
      ? { status: 503, body: { ok: false, error: LEAD_TIME_COPY.pendingMigration, code: "pending_migration" } }
      : { status: 503, body: { ok: false, error: LEAD_TIME_COPY.unavailable, code: "unavailable" } };
  }
  await (deps.audit ?? defaultAudit)({
    actorEmail: actor.email,
    actorName: actor.name ?? null,
    actionType: "catalog_lead_time_rule_saved",
    entitySku: valid.rule.scopeType === "global_sku" || valid.rule.scopeType === "family_sku" ? valid.rule.scopeKey : null,
    summary: `Set ${valid.rule.scopeType} ${valid.rule.scopeKey} lead time to ${valid.rule.minBusinessDays}–${valid.rule.maxBusinessDays} business days`,
    before: { rule: saved.before },
    after: { rule: { ...saved.after, updatedByEmail: undefined } },
  });
  await (deps.bustCache ?? defaultBust)().catch(() => undefined);
  return { status: 200, body: { ok: true, rule: saved.after, message: LEAD_TIME_COPY.saved } };
}

export const LEAD_TIME_SYNC_MAX_SKUS = 10;

/** 1-click website sync: Practice lock FIRST (423), then RBAC (403), then the normal push. */
export async function syncLeadTimesToWoo(
  actor: LeadTimeActor,
  input: { skus?: unknown },
  deps: LeadTimeStudioDeps = {},
): Promise<StudioResult> {
  if (!actor?.email) return { status: 401, body: { ok: false, error: LEAD_TIME_COPY.unauthorized } };
  const lock = assertCatalogWriteAllowed(deps.env);
  if (!lock.allowed) {
    return { status: 423, body: { ok: false, practice: true, reasons: lock.reasons, error: CATALOG_PRACTICE_MESSAGE } };
  }
  const access = leadTimeEditAccess(actor);
  if (!access.canEdit) return { status: 403, body: { ok: false, error: access.reason ?? LEAD_TIME_COPY.readOnlyStaff } };
  const liveBlock = deps.livePushBlockReason ? await deps.livePushBlockReason() : null;
  if (liveBlock) return { status: 403, body: { ok: false, error: liveBlock } };
  const skus = Array.isArray(input.skus)
    ? [...new Set(input.skus.filter((s): s is string => typeof s === "string").map((s) => s.trim().toUpperCase()).filter((s) => /^[A-Z0-9][A-Z0-9-]{1,79}$/.test(s)))]
    : [];
  if (skus.length === 0) return { status: 400, body: { ok: false, error: LEAD_TIME_COPY.syncNeedsSkus } };
  if (!deps.pushSku) return { status: 503, body: { ok: false, error: LEAD_TIME_COPY.unavailable } };
  const results: Array<{ sku: string; ok: boolean; error?: string }> = [];
  for (const sku of skus.slice(0, LEAD_TIME_SYNC_MAX_SKUS)) {
    const r = await deps.pushSku(sku);
    if (r.practice) {
      return { status: 423, body: { ok: false, practice: true, error: CATALOG_PRACTICE_MESSAGE } };
    }
    // Stage 4 QC: never echo the push path's raw error text (it can carry upstream error messages).
    results.push({ sku, ok: r.ok, ...(r.ok ? {} : { error: LEAD_TIME_COPY.syncFailed }) });
  }
  return { status: 200, body: { ok: results.every((r) => r.ok), results } };
}

/* -------------------------------------------------------------------------- */
/* Workstream 1 — Tenjam vendor-name unification (Hub data only)              */
/* -------------------------------------------------------------------------- */

export const VENDOR_NORMALIZE_ROW_LIMIT = 500;

export type VendorRow = { globalSku: string; vendorName: string };

/** Pure: which rows change ("Tenjam Baja Furniture" and every spacing / casing variant → "Tenjam"). */
export function planVendorNameNormalization(rows: readonly VendorRow[]): VendorRow[] {
  return rows.filter(
    (r) => normalizePublicVendorBrandName(r.vendorName) === TENJAM_PUBLIC_BRAND && r.vendorName !== TENJAM_PUBLIC_BRAND,
  );
}

export type VendorNormalizeDeps = {
  loadVendorRows?: () => Promise<VendorRow[]>;
  applyVendorName?: (skus: string[], vendorName: string) => Promise<number>;
  audit?: LeadTimeStudioDeps["audit"];
  bustCache?: () => Promise<void>;
};

async function defaultLoadVendorRows(): Promise<VendorRow[]> {
  return getDb()
    .select({ globalSku: third_party_sources.global_sku, vendorName: third_party_sources.vendor_name })
    .from(third_party_sources)
    .where(ilike(third_party_sources.vendor_name, "%tenjam%"))
    .limit(VENDOR_NORMALIZE_ROW_LIMIT);
}

async function defaultApplyVendorName(skus: string[], vendorName: string): Promise<number> {
  if (skus.length === 0) return 0;
  await getDb()
    .update(third_party_sources)
    .set({ vendor_name: vendorName, updated_at: new Date() })
    .where(and(inArray(third_party_sources.global_sku, skus), ilike(third_party_sources.vendor_name, "%tenjam%")));
  return skus.length;
}

/**
 * Idempotent: rewrites `third_party_sources.vendor_name` "Tenjam Baja Furniture" (and variants) to
 * "Tenjam". A second run changes nothing and writes no audit entry. Internal approvers / admins
 * only (403 for partners). No SQL migration carries this DML.
 */
export async function normalizeCatalogVendorNames(
  actor: LeadTimeActor,
  deps: VendorNormalizeDeps = {},
): Promise<StudioResult> {
  if (!actor?.email) return { status: 401, body: { ok: false, error: LEAD_TIME_COPY.unauthorized } };
  const access = leadTimeEditAccess(actor);
  if (!access.canEdit) return { status: 403, body: { ok: false, error: access.reason ?? LEAD_TIME_COPY.readOnlyStaff } };
  let rows: VendorRow[];
  try {
    rows = await (deps.loadVendorRows ?? defaultLoadVendorRows)();
  } catch {
    return { status: 503, body: { ok: false, error: LEAD_TIME_COPY.unavailable } };
  }
  const changes = planVendorNameNormalization(rows);
  if (changes.length === 0) {
    return { status: 200, body: { ok: true, changed: 0, message: LEAD_TIME_COPY.vendorsNormalized } };
  }
  const skus = changes.map((c) => c.globalSku);
  const changed = await (deps.applyVendorName ?? defaultApplyVendorName)(skus, TENJAM_PUBLIC_BRAND);
  await (deps.audit ?? defaultAudit)({
    actorEmail: actor.email,
    actorName: actor.name ?? null,
    actionType: "catalog_vendor_names_normalized",
    entitySku: null,
    summary: `Renamed ${changed} vendor row(s) from "${TENJAM_LEGACY_VENDOR_NAME}" to "${TENJAM_PUBLIC_BRAND}"`,
    before: { third_party_sources: changes.map((c) => ({ global_sku: c.globalSku, vendor_name: c.vendorName })) },
    after: { third_party_sources: changes.map((c) => ({ global_sku: c.globalSku, vendor_name: TENJAM_PUBLIC_BRAND })) },
  });
  await (deps.bustCache ?? defaultBust)().catch(() => undefined);
  return { status: 200, body: { ok: true, changed, message: LEAD_TIME_COPY.vendorsNormalized } };
}

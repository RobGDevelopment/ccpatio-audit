/**
 * Phase 2.6 leaf module: two-path staff access, feature-checkbox grants,
 * pre-0096 `42703` schema probe/fallbacks, and SuperAdmin invite services.
 *
 * Leaf-module contract (ADR-2c.3 item 8): MUST NOT import `staff-auth`,
 * `ghl-staff-sync`, or `m-route-auth`.
 */

import { createHash } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { isPartnerPrincipalForInternalRoutes } from "@/lib/internal-route-guard";
import { logStructured } from "@/lib/log/structured";
import { getDb } from "@/server/db/client";
import {
  hub_staff_members,
  liz_audit_events,
  type HubFeatureKey,
  type HubStaffDeactivatedReason,
  type HubStaffProvisionedSource,
} from "@/server/db/schema";
import {
  isInternalOffboardSuperAdmin,
  OFFBOARD_ROSTER_CAP,
  offboardProtectedEmails,
} from "@/server/staff/ghl-offboard-policy";
import { isHubStaffRole, normalizeStaffEmail, type HubStaffRole } from "@/server/staff/roles";

export type { HubFeatureKey, HubStaffDeactivatedReason, HubStaffProvisionedSource };

export const HUB_FEATURE_KEYS = [
  "products",
  "capture",
  "docs",
  "review",
  "orders_delivery",
  "feeds_sentinel",
] as const;

const ALL_FEATURES_SORTED: readonly HubFeatureKey[] = [...HUB_FEATURE_KEYS].sort();
const HUB_FEATURE_KEY_SET: ReadonlySet<string> = new Set(HUB_FEATURE_KEYS);

export type FeatureGateMode = "log" | "enforce";
export type StaffAccessSchemaState = "ready" | "pending_migration";
export type StaffAccessPath = "protected" | "ghl" | "superadmin_invite" | "unprovisioned";

export const ROLE_DEFAULT_FEATURES: Record<HubStaffRole, readonly HubFeatureKey[]> = {
  exec_admin: HUB_FEATURE_KEYS,
  cad_studio: ["products", "capture", "docs", "review", "feeds_sentinel"],
  showroom_cs: ["products", "capture", "docs", "review", "orders_delivery"],
};

/** Only the exact value "enforce" enforces Path 1 and legacy rows; invited rows are always enforced. */
export function featureGateMode(
  env: Record<string, string | undefined> = process.env,
): FeatureGateMode {
  return env.HUB_FEATURE_GATE_MODE?.trim() === "enforce" ? "enforce" : "log";
}

/** The 9 columns of 0086: every legacy read and `.returning()` uses exactly these. */
export const HUB_STAFF_CORE_COLUMNS = {
  id: hub_staff_members.id,
  email: hub_staff_members.email,
  display_name: hub_staff_members.display_name,
  phone: hub_staff_members.phone,
  ghl_user_id: hub_staff_members.ghl_user_id,
  role: hub_staff_members.role,
  is_active: hub_staff_members.is_active,
  created_at: hub_staff_members.created_at,
  updated_at: hub_staff_members.updated_at,
};

export interface HubStaffCoreRow {
  id: string;
  email: string;
  display_name: string;
  phone: string | null;
  ghl_user_id: string | null;
  role: HubStaffRole;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

/**
 * Postgres `undefined_column` (42703), directly or as a Drizzle `cause`.
 * Moved here from `staff-auth.ts` (re-exported there for backwards compatibility).
 */
export function isUndefinedColumnError(error: unknown): boolean {
  for (let e: unknown = error, depth = 0; e && depth < 4; depth += 1) {
    if ((e as { code?: unknown }).code === "42703") return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Masks the local part with asterisks (`*`, never dots/hyphens/underscores) so
 * rendered masked addresses cannot false-match standard `[a-z0-9._%+-]+@` leak scans.
 */
export function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!domain) return "***";
  const head = local.slice(0, 1) || "*";
  return `${head}***@${domain}`;
}

export interface StaffAccessRow {
  id: string;
  email: string;
  role: HubStaffRole;
  isActive: boolean;
  ghlUserId: string | null;
  featureGrants: HubFeatureKey[] | null;
  provisionedSource: HubStaffProvisionedSource | null;
  invitedByStaffId: string | null;
}

export interface EffectiveStaffAccess {
  features: HubFeatureKey[];
  wouldDeny: HubFeatureKey[];
  accessPath: StaffAccessPath;
  isSuperAdmin: boolean;
  schema: StaffAccessSchemaState;
}

export function normalizeFeatureGrants(raw: unknown): HubFeatureKey[] | null {
  if (raw === null || raw === undefined || !Array.isArray(raw)) return null;
  const seen = new Set<HubFeatureKey>();
  for (const item of raw) {
    if (typeof item === "string" && HUB_FEATURE_KEY_SET.has(item)) {
      seen.add(item as HubFeatureKey);
    }
  }
  return [...seen].sort();
}

const GENERAL_EMAIL_RE = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;
const CCPATIO_EMAIL_RE = /^[a-z0-9._%+-]+@ccpatio\.com$/;
const RESERVED_GHL_EMBED_EMAIL = "ghl-embed@ccpatio.com";

export function validateCcpatioInviteEmail(
  raw: string,
): { ok: true; email: string } | { ok: false; reason: "bad_email" | "not_ccpatio" | "reserved" | "partner" } {
  const email = normalizeStaffEmail(raw);
  if (!email || !GENERAL_EMAIL_RE.test(email) || email.includes("..")) {
    return { ok: false, reason: "bad_email" };
  }
  if (!CCPATIO_EMAIL_RE.test(email)) {
    return { ok: false, reason: "not_ccpatio" };
  }
  if (email === RESERVED_GHL_EMBED_EMAIL) {
    return { ok: false, reason: "reserved" };
  }
  if (isPartnerPrincipalForInternalRoutes({ email })) {
    return { ok: false, reason: "partner" };
  }
  return { ok: true, email };
}

/** Pure ADR-2c.1 resolver; first matching row wins. */
export function resolveEffectiveAccess(
  row: StaffAccessRow,
  ctx: {
    mode: FeatureGateMode;
    schema: StaffAccessSchemaState;
    protectedEmails: ReadonlySet<string>;
    isSuperAdmin: boolean;
  },
): EffectiveStaffAccess {
  if (!row.isActive) {
    return {
      features: [],
      wouldDeny: [],
      accessPath: "unprovisioned",
      isSuperAdmin: false,
      schema: ctx.schema,
    };
  }

  const email = normalizeStaffEmail(row.email) ?? "";

  // Row 2: Protected bootstrap Exec Admins and internal SuperAdmins.
  if (email && ctx.protectedEmails.has(email)) {
    return {
      features: [...ALL_FEATURES_SORTED],
      wouldDeny: [],
      accessPath: "protected",
      isSuperAdmin: ctx.isSuperAdmin,
      schema: ctx.schema,
    };
  }

  // Row 3: Path 1 — GoHighLevel-linked staff.
  if (Boolean(row.ghlUserId?.trim())) {
    const roleDefaults = ROLE_DEFAULT_FEATURES[row.role] ?? ROLE_DEFAULT_FEATURES.showroom_cs;
    const enforced =
      ctx.schema === "ready" && row.featureGrants !== null
        ? (normalizeFeatureGrants(row.featureGrants) ?? [])
        : [...roleDefaults].sort();

    if (ctx.schema === "pending_migration" || ctx.mode === "log") {
      return {
        features: [...ALL_FEATURES_SORTED],
        wouldDeny: ALL_FEATURES_SORTED.filter((f) => !enforced.includes(f)),
        accessPath: "ghl",
        isSuperAdmin: ctx.isSuperAdmin,
        schema: ctx.schema,
      };
    }

    return {
      features: enforced,
      wouldDeny: [],
      accessPath: "ghl",
      isSuperAdmin: ctx.isSuperAdmin,
      schema: ctx.schema,
    };
  }

  // Row 4: Path 2 — SuperAdmin-invited @ccpatio.com staff (always exact in both modes).
  if (
    ctx.schema === "ready" &&
    row.provisionedSource === "superadmin_invite" &&
    Boolean(row.invitedByStaffId?.trim()) &&
    CCPATIO_EMAIL_RE.test(email)
  ) {
    return {
      features: normalizeFeatureGrants(row.featureGrants) ?? [],
      wouldDeny: [],
      accessPath: "superadmin_invite",
      isSuperAdmin: false,
      schema: ctx.schema,
    };
  }

  // Row 5: Legacy unlinked row (not invited, not protected).
  if (ctx.schema === "pending_migration" || ctx.mode === "log") {
    return {
      features: [...ALL_FEATURES_SORTED],
      wouldDeny: [...ALL_FEATURES_SORTED],
      accessPath: "unprovisioned",
      isSuperAdmin: false,
      schema: ctx.schema,
    };
  }

  return {
    features: [],
    wouldDeny: [],
    accessPath: "unprovisioned",
    isSuperAdmin: false,
    schema: ctx.schema,
  };
}

export function deniedMobileTabs(
  features: readonly HubFeatureKey[],
): Array<"products" | "capture" | "orders"> {
  const has = new Set(features);
  const out: Array<"products" | "capture" | "orders"> = [];
  if (!has.has("products")) out.push("products");
  if (!has.has("capture")) out.push("capture");
  if (!has.has("orders_delivery")) out.push("orders");
  return out;
}

/* -------------------------------------------------------------------------- */
/* Schema probe (ADR-2c.3)                                                    */
/* -------------------------------------------------------------------------- */

const PENDING_MIGRATION_TTL_MS = 60_000;

type StaffDb = ReturnType<typeof getDb>;
type StaffDbExecutor = StaffDb | Parameters<Parameters<StaffDb["transaction"]>[0]>[0];

let schemaProbeCache = new WeakMap<object, { state: StaffAccessSchemaState; expiresAt: number }>();

export function resetStaffAccessSchemaStateCacheForTests(): void {
  schemaProbeCache = new WeakMap();
}

export async function staffAccessSchemaState(
  db: StaffDbExecutor = getDb(),
  opts: { nowMs?: number } = {},
): Promise<StaffAccessSchemaState> {
  const nowMs = opts.nowMs ?? Date.now();
  const key = db as object;
  const cached = schemaProbeCache.get(key);
  if (cached && nowMs < cached.expiresAt) return cached.state;

  try {
    await db
      .select({
        feature_grants: hub_staff_members.feature_grants,
        provisioned_source: hub_staff_members.provisioned_source,
        invited_by_staff_id: hub_staff_members.invited_by_staff_id,
        deactivated_reason: hub_staff_members.deactivated_reason,
        deactivated_at: hub_staff_members.deactivated_at,
      })
      .from(hub_staff_members)
      .limit(0);
    schemaProbeCache.set(key, { state: "ready", expiresAt: Number.POSITIVE_INFINITY });
    return "ready";
  } catch (error) {
    if (isUndefinedColumnError(error)) {
      schemaProbeCache.set(key, {
        state: "pending_migration",
        expiresAt: nowMs + PENDING_MIGRATION_TTL_MS,
      });
      return "pending_migration";
    }
    throw error;
  }
}

export async function insertHubStaffMember(
  db: StaffDbExecutor,
  values: {
    email: string;
    displayName: string;
    phone: string | null;
    ghlUserId: string | null;
    role: HubStaffRole;
    source: "bootstrap" | "ghl_sync";
  },
  state: StaffAccessSchemaState,
): Promise<void> {
  if (state === "ready") {
    await db.insert(hub_staff_members).values({
      email: values.email,
      display_name: values.displayName,
      phone: values.phone,
      ghl_user_id: values.ghlUserId,
      role: values.role,
      is_active: true,
      provisioned_source: values.source,
    });
    return;
  }
  await db.execute(sql`
    insert into hub_staff_members (email, display_name, phone, ghl_user_id, role, is_active)
    values (${values.email}, ${values.displayName}, ${values.phone}, ${values.ghlUserId}, ${values.role}, true)
  `);
}

/* -------------------------------------------------------------------------- */
/* Actor verification & access loading                                        */
/* -------------------------------------------------------------------------- */

export interface VerifiedSuperAdminActor {
  id: string;
  email: string;
  displayName: string;
  role: HubStaffRole;
}

export async function verifySuperAdminStaffId(
  staffId: string,
  deps: { db?: StaffDb } = {},
): Promise<VerifiedSuperAdminActor | null> {
  const cleanId = staffId?.trim() ?? "";
  if (!cleanId) return null;
  const db = deps.db ?? getDb();
  const rows = (await db
    .select({
      id: hub_staff_members.id,
      email: hub_staff_members.email,
      display_name: hub_staff_members.display_name,
      role: hub_staff_members.role,
      is_active: hub_staff_members.is_active,
    })
    .from(hub_staff_members)
    .where(and(eq(hub_staff_members.id, cleanId), eq(hub_staff_members.is_active, true)))
    .limit(1)) as Array<{
    id: string;
    email: string;
    display_name: string;
    role: string;
    is_active: boolean;
  }>;
  const row = rows[0];
  if (!row || !row.is_active) return null;
  if (!isInternalOffboardSuperAdmin(row.email)) return null;
  return {
    id: row.id,
    email: row.email.trim().toLowerCase(),
    displayName: row.display_name,
    role: isHubStaffRole(row.role) ? row.role : "showroom_cs",
  };
}

export async function loadStaffAccess(
  staffId: string,
  deps: {
    db?: StaffDb;
    schemaState?: () => Promise<StaffAccessSchemaState>;
    env?: Record<string, string | undefined>;
  } = {},
): Promise<{ status: "ok"; access: EffectiveStaffAccess } | { status: "unavailable" }> {
  const cleanId = staffId?.trim() ?? "";
  if (!cleanId) return { status: "unavailable" };

  const db = deps.db ?? getDb();
  let schema: StaffAccessSchemaState;
  try {
    schema = await (deps.schemaState ?? (() => staffAccessSchemaState(db)))();
  } catch {
    return { status: "unavailable" };
  }

  try {
    const mode = featureGateMode(deps.env ?? process.env);
    const protectedEmails = offboardProtectedEmails();

    if (schema === "pending_migration") {
      const rows = (await db
        .select(HUB_STAFF_CORE_COLUMNS)
        .from(hub_staff_members)
        .where(eq(hub_staff_members.id, cleanId))
        .limit(1)) as HubStaffCoreRow[];
      const row = rows[0];
      if (!row || !row.is_active) return { status: "unavailable" };
      const access = resolveEffectiveAccess(
        {
          id: row.id,
          email: row.email,
          role: isHubStaffRole(row.role) ? row.role : "showroom_cs",
          isActive: row.is_active,
          ghlUserId: row.ghl_user_id,
          featureGrants: null,
          provisionedSource: null,
          invitedByStaffId: null,
        },
        {
          mode,
          schema,
          protectedEmails,
          isSuperAdmin: isInternalOffboardSuperAdmin(row.email),
        },
      );
      return { status: "ok", access };
    }

    const rows = (await db
      .select({
        ...HUB_STAFF_CORE_COLUMNS,
        feature_grants: hub_staff_members.feature_grants,
        provisioned_source: hub_staff_members.provisioned_source,
        invited_by_staff_id: hub_staff_members.invited_by_staff_id,
      })
      .from(hub_staff_members)
      .where(eq(hub_staff_members.id, cleanId))
      .limit(1)) as Array<
      HubStaffCoreRow & {
        feature_grants: HubFeatureKey[] | null;
        provisioned_source: HubStaffProvisionedSource | null;
        invited_by_staff_id: string | null;
      }
    >;
    const row = rows[0];
    if (!row || !row.is_active) return { status: "unavailable" };
    const access = resolveEffectiveAccess(
      {
        id: row.id,
        email: row.email,
        role: isHubStaffRole(row.role) ? row.role : "showroom_cs",
        isActive: row.is_active,
        ghlUserId: row.ghl_user_id,
        featureGrants: normalizeFeatureGrants(row.feature_grants),
        provisionedSource: row.provisioned_source ?? "legacy",
        invitedByStaffId: row.invited_by_staff_id ?? null,
      },
      {
        mode,
        schema,
        protectedEmails,
        isSuperAdmin: isInternalOffboardSuperAdmin(row.email),
      },
    );
    return { status: "ok", access };
  } catch {
    return { status: "unavailable" };
  }
}

/* -------------------------------------------------------------------------- */
/* SuperAdmin roster list (masked emails only, LIMIT 501)                     */
/* -------------------------------------------------------------------------- */

export interface StaffAccessRosterItem {
  id: string;
  displayName: string;
  maskedEmail: string;
  role: HubStaffRole;
  isActive: boolean;
  ghlLinked: boolean;
  isProtected: boolean;
  accessPath: StaffAccessPath;
  featureGrants: HubFeatureKey[] | null;
  effectiveFeatures: HubFeatureKey[];
  deactivatedReason: HubStaffDeactivatedReason | null;
}

export type StaffAccessRosterResult =
  | { status: "ok"; schema: StaffAccessSchemaState; items: StaffAccessRosterItem[] }
  | { status: "roster_too_large"; schema: StaffAccessSchemaState };

export async function listStaffAccessRoster(
  deps: {
    db?: StaffDb;
    schemaState?: () => Promise<StaffAccessSchemaState>;
    env?: Record<string, string | undefined>;
  } = {},
): Promise<StaffAccessRosterResult> {
  const db = deps.db ?? getDb();
  const schema = await (deps.schemaState ?? (() => staffAccessSchemaState(db)))();
  const mode = featureGateMode(deps.env ?? process.env);
  const protectedEmails = offboardProtectedEmails();

  if (schema === "pending_migration") {
    const rows = (await db
      .select(HUB_STAFF_CORE_COLUMNS)
      .from(hub_staff_members)
      .orderBy(asc(hub_staff_members.display_name), asc(hub_staff_members.id))
      .limit(OFFBOARD_ROSTER_CAP + 1)) as HubStaffCoreRow[];
    if (rows.length > OFFBOARD_ROSTER_CAP) return { status: "roster_too_large", schema };

    return {
      status: "ok",
      schema,
      items: rows.map((row) => {
        const role: HubStaffRole = isHubStaffRole(row.role) ? row.role : "showroom_cs";
        const emailNorm = normalizeStaffEmail(row.email) ?? "";
        const isProtected = Boolean(emailNorm && protectedEmails.has(emailNorm));
        const accessPath: StaffAccessPath = isProtected
          ? "protected"
          : Boolean(row.ghl_user_id?.trim())
            ? "ghl"
            : "unprovisioned";
        const access = resolveEffectiveAccess(
          {
            id: row.id,
            email: row.email,
            role,
            isActive: row.is_active,
            ghlUserId: row.ghl_user_id,
            featureGrants: null,
            provisionedSource: null,
            invitedByStaffId: null,
          },
          { mode, schema, protectedEmails, isSuperAdmin: isInternalOffboardSuperAdmin(row.email) },
        );
        return {
          id: row.id,
          displayName: row.display_name,
          maskedEmail: maskEmail(row.email),
          role,
          isActive: row.is_active,
          ghlLinked: Boolean(row.ghl_user_id?.trim()),
          isProtected,
          accessPath,
          featureGrants: null,
          effectiveFeatures: access.features,
          deactivatedReason: null,
        };
      }),
    };
  }

  const rows = (await db
    .select({
      ...HUB_STAFF_CORE_COLUMNS,
      feature_grants: hub_staff_members.feature_grants,
      provisioned_source: hub_staff_members.provisioned_source,
      invited_by_staff_id: hub_staff_members.invited_by_staff_id,
      deactivated_reason: hub_staff_members.deactivated_reason,
      deactivated_at: hub_staff_members.deactivated_at,
    })
    .from(hub_staff_members)
    .orderBy(asc(hub_staff_members.display_name), asc(hub_staff_members.id))
    .limit(OFFBOARD_ROSTER_CAP + 1)) as Array<
    HubStaffCoreRow & {
      feature_grants: HubFeatureKey[] | null;
      provisioned_source: HubStaffProvisionedSource | null;
      invited_by_staff_id: string | null;
      deactivated_reason: HubStaffDeactivatedReason | null;
      deactivated_at: Date | null;
    }
  >;
  if (rows.length > OFFBOARD_ROSTER_CAP) return { status: "roster_too_large", schema };

  return {
    status: "ok",
    schema,
    items: rows.map((row) => {
      const role: HubStaffRole = isHubStaffRole(row.role) ? row.role : "showroom_cs";
      const emailNorm = normalizeStaffEmail(row.email) ?? "";
      const isProtected = Boolean(emailNorm && protectedEmails.has(emailNorm));
      const ghlLinked = Boolean(row.ghl_user_id?.trim());
      const grants = normalizeFeatureGrants(row.feature_grants);
      const accessPath: StaffAccessPath = isProtected
        ? "protected"
        : ghlLinked
          ? "ghl"
          : row.provisioned_source === "superadmin_invite" &&
              Boolean(row.invited_by_staff_id?.trim()) &&
              CCPATIO_EMAIL_RE.test(emailNorm)
            ? "superadmin_invite"
            : "unprovisioned";
      const access = resolveEffectiveAccess(
        {
          id: row.id,
          email: row.email,
          role,
          isActive: row.is_active,
          ghlUserId: row.ghl_user_id,
          featureGrants: grants,
          provisionedSource: row.provisioned_source ?? "legacy",
          invitedByStaffId: row.invited_by_staff_id ?? null,
        },
        { mode, schema, protectedEmails, isSuperAdmin: isInternalOffboardSuperAdmin(row.email) },
      );
      return {
        id: row.id,
        displayName: row.display_name,
        maskedEmail: maskEmail(row.email),
        role,
        isActive: row.is_active,
        ghlLinked,
        isProtected,
        accessPath,
        featureGrants: grants,
        effectiveFeatures: access.features,
        deactivatedReason: row.deactivated_reason ?? null,
      };
    }),
  };
}

/* -------------------------------------------------------------------------- */
/* SuperAdmin transactional writes + audit rows (ADR-2c.6)                    */
/* -------------------------------------------------------------------------- */

export type StaffAdminResult =
  | { ok: true; status: "invited" | "features_updated" | "deactivated" | "reactivated" }
  | {
      ok: false;
      status:
        | "pending_migration"
        | "not_superadmin"
        | "bad_email"
        | "bad_name"
        | "not_ccpatio"
        | "reserved"
        | "partner"
        | "already_in_highlevel"
        | "already_invited_inactive"
        | "already_invited"
        | "protected_target"
        | "self_target"
        | "no_features"
        | "not_found"
        | "roster_too_large";
    };

export interface StaffAdminDeps {
  db?: StaffDb;
  schemaState?: () => Promise<StaffAccessSchemaState>;
  now?: () => Date;
}

/**
 * Stage 4 R7: target-email refusals for edits and switch-off / switch-back-on.
 * - Partners and the reserved embed identity are never edited from People & Tools.
 * - An unlinked (no HighLevel id) row outside `@ccpatio.com` cannot gain tools or be
 *   re-activated here (Path 2 is `@ccpatio.com` only). HighLevel-linked staff keep Path 1.
 */
export function refusedStaffTargetReason(
  rawEmail: string,
  opts: { ghlLinked: boolean; grantsAccess: boolean },
): "partner" | "reserved" | "not_ccpatio" | null {
  const email = normalizeStaffEmail(rawEmail) ?? "";
  if (email === RESERVED_GHL_EMBED_EMAIL) return "reserved";
  if (!email || isPartnerPrincipalForInternalRoutes({ email })) return "partner";
  if (opts.grantsAccess && !opts.ghlLinked && !CCPATIO_EMAIL_RE.test(email)) return "not_ccpatio";
  return null;
}

function buildAuditDigest(
  targetStaffId: string,
  grants: readonly HubFeatureKey[] | null,
  isActive: boolean,
  reason: string | null,
): string {
  const sorted = grants ? [...grants].sort().join(",") : "";
  return createHash("sha256")
    .update(`${targetStaffId}\n${sorted}\n${isActive}\n${reason ?? ""}`, "utf8")
    .digest("hex");
}

export async function inviteCcpatioStaff(
  input: {
    actorStaffId: string;
    email: string;
    displayName: string;
    features: HubFeatureKey[];
  },
  deps: StaffAdminDeps = {},
): Promise<StaffAdminResult> {
  const db = deps.db ?? getDb();
  const schema = await (deps.schemaState ?? (() => staffAccessSchemaState(db)))();
  if (schema !== "ready") return { ok: false, status: "pending_migration" };

  const actor = await verifySuperAdminStaffId(input.actorStaffId, { db });
  if (!actor) return { ok: false, status: "not_superadmin" };

  const emailCheck = validateCcpatioInviteEmail(input.email);
  if (!emailCheck.ok) return { ok: false, status: emailCheck.reason };

  const cleanName = (input.displayName ?? "").trim();
  if (cleanName.length < 1 || cleanName.length > 80) {
    return { ok: false, status: "bad_name" };
  }

  // Safeguard C: refuse empty feature grant lists (no active 0-tool accounts).
  const normalized = normalizeFeatureGrants(input.features) ?? [];
  if (normalized.length === 0) return { ok: false, status: "no_features" };

  const protectedEmails = offboardProtectedEmails();
  if (protectedEmails.has(emailCheck.email)) {
    return { ok: false, status: "protected_target" };
  }

  const existingRows = (await db
    .select({
      id: hub_staff_members.id,
      email: hub_staff_members.email,
      ghl_user_id: hub_staff_members.ghl_user_id,
      is_active: hub_staff_members.is_active,
      provisioned_source: hub_staff_members.provisioned_source,
    })
    .from(hub_staff_members)
    .where(sql`lower(${hub_staff_members.email}) = ${emailCheck.email}`)
    .limit(1)) as Array<{
    id: string;
    email: string;
    ghl_user_id: string | null;
    is_active: boolean;
    provisioned_source: HubStaffProvisionedSource | null;
  }>;

  const existing = existingRows[0];
  const now = (deps.now ?? (() => new Date()))();

  if (existing) {
    if (existing.id === actor.id) return { ok: false, status: "self_target" };
    const existingEmail = normalizeStaffEmail(existing.email) ?? "";
    if (existingEmail && protectedEmails.has(existingEmail)) {
      return { ok: false, status: "protected_target" };
    }
    if (existing.ghl_user_id?.trim()) {
      return { ok: false, status: "already_in_highlevel" };
    }
    if (existing.provisioned_source === "superadmin_invite") {
      return {
        ok: false,
        status: existing.is_active ? "already_invited" : "already_invited_inactive",
      };
    }

    // Legacy unlinked row: convert in place inside one transaction.
    await db.transaction(async (tx) => {
      await tx
        .update(hub_staff_members)
        .set({
          display_name: cleanName,
          is_active: true,
          provisioned_source: "superadmin_invite",
          invited_by_staff_id: actor.id,
          feature_grants: normalized,
          deactivated_reason: null,
          deactivated_at: null,
          updated_at: now,
        })
        .where(eq(hub_staff_members.id, existing.id));

      await tx.insert(liz_audit_events).values({
        actor_email: actor.email,
        actor_label: actor.displayName,
        staff_role: actor.role,
        tool_name: "staff_invite",
        args_digest: buildAuditDigest(existing.id, normalized, true, null),
        confirmation_token: null,
        result_status: "invited",
      });
    });

    logStructured("info", "staff-access-admin", {
      action: "invite_converted",
      featureCount: normalized.length,
    });
    return { ok: true, status: "invited" };
  }

  await db.transaction(async (tx) => {
    const [inserted] = (await tx
      .insert(hub_staff_members)
      .values({
        email: emailCheck.email,
        display_name: cleanName,
        phone: null,
        ghl_user_id: null,
        role: "showroom_cs",
        is_active: true,
        feature_grants: normalized,
        provisioned_source: "superadmin_invite",
        invited_by_staff_id: actor.id,
      })
      .returning({ id: hub_staff_members.id })) as Array<{ id: string }>;

    const targetId = inserted?.id ?? "unknown";
    await tx.insert(liz_audit_events).values({
      actor_email: actor.email,
      actor_label: actor.displayName,
      staff_role: actor.role,
      tool_name: "staff_invite",
      args_digest: buildAuditDigest(targetId, normalized, true, null),
      confirmation_token: null,
      result_status: "invited",
    });
  });

  logStructured("info", "staff-access-admin", {
    action: "invite_created",
    featureCount: normalized.length,
  });
  return { ok: true, status: "invited" };
}

export async function updateStaffFeatureGrants(
  input: {
    actorStaffId: string;
    targetStaffId: string;
    features: HubFeatureKey[] | null;
  },
  deps: StaffAdminDeps = {},
): Promise<StaffAdminResult> {
  const db = deps.db ?? getDb();
  const schema = await (deps.schemaState ?? (() => staffAccessSchemaState(db)))();
  if (schema !== "ready") return { ok: false, status: "pending_migration" };

  const actor = await verifySuperAdminStaffId(input.actorStaffId, { db });
  if (!actor) return { ok: false, status: "not_superadmin" };

  const targetId = input.targetStaffId?.trim() ?? "";
  if (!targetId) return { ok: false, status: "not_found" };
  if (targetId === actor.id) return { ok: false, status: "self_target" };

  const rows = (await db
    .select({
      id: hub_staff_members.id,
      email: hub_staff_members.email,
      ghl_user_id: hub_staff_members.ghl_user_id,
      is_active: hub_staff_members.is_active,
      provisioned_source: hub_staff_members.provisioned_source,
    })
    .from(hub_staff_members)
    .where(eq(hub_staff_members.id, targetId))
    .limit(1)) as Array<{
    id: string;
    email: string;
    ghl_user_id: string | null;
    is_active: boolean;
    provisioned_source: HubStaffProvisionedSource | null;
  }>;

  const target = rows[0];
  if (!target) return { ok: false, status: "not_found" };

  const protectedEmails = offboardProtectedEmails();
  const targetEmail = normalizeStaffEmail(target.email) ?? "";
  if (targetEmail && protectedEmails.has(targetEmail)) {
    return { ok: false, status: "protected_target" };
  }
  const refusedEdit = refusedStaffTargetReason(target.email, {
    ghlLinked: Boolean(target.ghl_user_id?.trim()),
    grantsAccess: true,
  });
  if (refusedEdit) return { ok: false, status: refusedEdit };

  let nextGrants: HubFeatureKey[] | null;
  if (input.features === null) {
    // Only Path 1 (HighLevel-linked) rows may reset to role defaults (NULL).
    if (!target.ghl_user_id?.trim()) return { ok: false, status: "no_features" };
    nextGrants = null;
  } else {
    // Safeguard C: refuse empty arrays (no active 0-tool accounts).
    const normalized = normalizeFeatureGrants(input.features) ?? [];
    if (normalized.length === 0) return { ok: false, status: "no_features" };
    nextGrants = normalized;
  }

  const now = (deps.now ?? (() => new Date()))();
  await db.transaction(async (tx) => {
    await tx
      .update(hub_staff_members)
      .set({
        feature_grants: nextGrants,
        updated_at: now,
      })
      .where(eq(hub_staff_members.id, target.id));

    await tx.insert(liz_audit_events).values({
      actor_email: actor.email,
      actor_label: actor.displayName,
      staff_role: actor.role,
      tool_name: "staff_features_update",
      args_digest: buildAuditDigest(target.id, nextGrants, target.is_active, null),
      confirmation_token: null,
      result_status: `features:${nextGrants ? nextGrants.length : 0}`,
    });
  });

  logStructured("info", "staff-access-admin", {
    action: "features_updated",
    featureCount: nextGrants ? nextGrants.length : null,
  });
  return { ok: true, status: "features_updated" };
}

export async function setStaffActive(
  input: {
    actorStaffId: string;
    targetStaffId: string;
    active: boolean;
  },
  deps: StaffAdminDeps = {},
): Promise<StaffAdminResult> {
  const db = deps.db ?? getDb();
  const schema = await (deps.schemaState ?? (() => staffAccessSchemaState(db)))();
  if (schema !== "ready") return { ok: false, status: "pending_migration" };

  const actor = await verifySuperAdminStaffId(input.actorStaffId, { db });
  if (!actor) return { ok: false, status: "not_superadmin" };

  const targetId = input.targetStaffId?.trim() ?? "";
  if (!targetId) return { ok: false, status: "not_found" };
  if (targetId === actor.id) return { ok: false, status: "self_target" };

  const rows = (await db
    .select({
      id: hub_staff_members.id,
      email: hub_staff_members.email,
      ghl_user_id: hub_staff_members.ghl_user_id,
      feature_grants: hub_staff_members.feature_grants,
      is_active: hub_staff_members.is_active,
    })
    .from(hub_staff_members)
    .where(eq(hub_staff_members.id, targetId))
    .limit(1)) as Array<{
    id: string;
    email: string;
    ghl_user_id: string | null;
    feature_grants: HubFeatureKey[] | null;
    is_active: boolean;
  }>;

  const target = rows[0];
  if (!target) return { ok: false, status: "not_found" };

  const protectedEmails = offboardProtectedEmails();
  const targetEmail = normalizeStaffEmail(target.email) ?? "";
  if (targetEmail && protectedEmails.has(targetEmail)) {
    return { ok: false, status: "protected_target" };
  }
  const refusedToggle = refusedStaffTargetReason(target.email, {
    ghlLinked: Boolean(target.ghl_user_id?.trim()),
    grantsAccess: input.active,
  });
  if (refusedToggle) return { ok: false, status: refusedToggle };

  const now = (deps.now ?? (() => new Date()))();
  const reason: HubStaffDeactivatedReason | null = input.active ? null : "superadmin_disabled";
  const resultStatus = input.active ? "reactivated" : "deactivated";
  const toolName = input.active ? "staff_reactivate" : "staff_deactivate";

  await db.transaction(async (tx) => {
    await tx
      .update(hub_staff_members)
      .set({
        is_active: input.active,
        deactivated_reason: reason,
        deactivated_at: input.active ? null : now,
        updated_at: now,
      })
      .where(eq(hub_staff_members.id, target.id));

    await tx.insert(liz_audit_events).values({
      actor_email: actor.email,
      actor_label: actor.displayName,
      staff_role: actor.role,
      tool_name: toolName,
      args_digest: buildAuditDigest(
        target.id,
        normalizeFeatureGrants(target.feature_grants),
        input.active,
        reason,
      ),
      confirmation_token: null,
      result_status: resultStatus,
    });
  });

  logStructured("info", "staff-access-admin", {
    action: resultStatus,
  });
  return { ok: true, status: resultStatus };
}

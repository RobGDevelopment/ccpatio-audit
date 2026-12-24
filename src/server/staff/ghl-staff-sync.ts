/**
 * GoHighLevel staff roster sync + native OTP delivery (PR #41).
 * Uses CC Patio's existing GHL v2 Private Integration (`pit-`) token.
 * 0 Resend accounts — Email/SMS via POST /conversations/messages.
 */

import { createHash } from "node:crypto";
import { and, eq, inArray, isNotNull, notInArray, sql } from "drizzle-orm";
import { isPartnerPrincipalForInternalRoutes } from "@/lib/internal-route-guard";
import { logStructured } from "@/lib/log/structured";
import { getDb } from "@/server/db/client";
import { hub_staff_members, liz_audit_events } from "@/server/db/schema";
import {
  asGhlRecord,
  ghlGet,
  ghlPost,
  readGhlConfig,
  type GhlResult,
} from "@/server/ghl/private-api";
import {
  isInternalOffboardSuperAdmin,
  OFFBOARD_ROSTER_CAP,
  offboardProtectedEmails,
  offboardSyncMode,
  planGhlOffboard,
  type OffboardGhlSnapshot,
  type OffboardPlan,
  type OffboardRosterRow,
  type OffboardSyncMode,
} from "@/server/staff/ghl-offboard-policy";
import {
  buildStaffOtpEmailBody,
  buildStaffOtpSmsBody,
} from "@/server/staff/otp";
import {
  CCPATIO_GHL_LOCATION_ID,
  HUB_STAFF_BOOTSTRAP_CATALOG_APPROVERS,
  HUB_STAFF_BOOTSTRAP_EXEC_ADMINS,
  mapGhlUserRoleToHubRole,
  normalizeStaffEmail,
  type HubStaffRole,
} from "@/server/staff/roles";
import {
  HUB_STAFF_CORE_COLUMNS,
  insertHubStaffMember,
  staffAccessSchemaState,
  type HubStaffCoreRow,
  type HubStaffDeactivatedReason,
  type StaffAccessSchemaState,
} from "@/server/staff/staff-access";

export type GhlScopeProbe = {
  usersReadonly: "ok" | "denied" | "error" | "unconfigured";
  contactsWrite: "ok" | "denied" | "error" | "unconfigured";
  conversationsMessageWrite: "ok" | "denied" | "error" | "unconfigured";
  detail: Record<string, string>;
};

export type GhlStaffUser = {
  id: string;
  email: string;
  name: string;
  phone: string | null;
  role: HubStaffRole;
  ghlRole: string | null;
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function classifyGhlStatus(result: GhlResult): "ok" | "denied" | "error" {
  if (result.ok) return "ok";
  if (/403|401|scope|permission|forbidden/i.test(result.error)) return "denied";
  if (/returned 4\d\d/.test(result.error)) return "denied";
  return "error";
}

/**
 * Read-only probe of live GHL token scopes needed for staff OTP.
 * Does not mutate GHL. Safe to run during PR #41 verification.
 */
export async function probeGhlStaffAuthScopes(): Promise<GhlScopeProbe> {
  const config = readGhlConfig();
  if ("error" in config) {
    return {
      usersReadonly: "unconfigured",
      contactsWrite: "unconfigured",
      conversationsMessageWrite: "unconfigured",
      detail: { config: config.error },
    };
  }

  const locationId = config.locationId || CCPATIO_GHL_LOCATION_ID;
  const users = await ghlGet(`/users/?locationId=${encodeURIComponent(locationId)}`);
  const usersStatus = classifyGhlStatus(users);

  // Soft probe contacts: search for a non-customer internal tag query (GET is contacts.readonly).
  // contacts.write is inferred separately via a dry capability note — we avoid creating junk.
  // For write scopes we attempt a no-op-ish OPTIONS-style check by posting an empty invalid body
  // and classifying 401/403 as denied vs 400/422 as "scope present but validation failed" (= ok).
  const contactsProbe = await ghlPost("/contacts/", {
    locationId,
    // Intentionally incomplete — expect 400/422 if write scope is present.
  });
  let contactsWrite: GhlScopeProbe["contactsWrite"] = "error";
  if (contactsProbe.ok) {
    contactsWrite = "ok";
  } else if (/returned (400|422)/.test(contactsProbe.error)) {
    contactsWrite = "ok";
  } else if (/returned (401|403)/.test(contactsProbe.error) || /permission|scope|forbidden/i.test(contactsProbe.error)) {
    contactsWrite = "denied";
  } else {
    contactsWrite = classifyGhlStatus(contactsProbe);
  }

  // Incomplete payload with a synthetic contactId: 400/422 ⇒ scope present;
  // 401/403 ⇒ missing conversations/message.write; 404 alone is inconclusive.
  const msgProbe = await ghlPost("/conversations/messages", {
    type: "Email",
    contactId: "000000000000000000000000",
    locationId,
    subject: "scope-probe",
    message: "scope-probe",
  });
  let conversationsMessageWrite: GhlScopeProbe["conversationsMessageWrite"] = "error";
  if (msgProbe.ok) {
    conversationsMessageWrite = "ok";
  } else if (/returned (400|422)/.test(msgProbe.error)) {
    conversationsMessageWrite = "ok";
  } else if (/returned (401|403)/.test(msgProbe.error) || /permission|scope|forbidden/i.test(msgProbe.error)) {
    conversationsMessageWrite = "denied";
  } else if (/returned 404/.test(msgProbe.error)) {
    // Endpoint reachable shape mismatch / unknown contact — treat as denied for
    // fail-closed OTP until Rob confirms the Private Integration checkbox.
    conversationsMessageWrite = "denied";
  } else {
    conversationsMessageWrite = classifyGhlStatus(msgProbe);
  }

  return {
    usersReadonly: usersStatus,
    contactsWrite,
    conversationsMessageWrite,
    detail: {
      locationId,
      users: users.ok ? "ok" : users.error,
      contacts: contactsProbe.ok ? "ok" : contactsProbe.error,
      messages: msgProbe.ok ? "ok" : msgProbe.error,
    },
  };
}

export type GhlUsersMeta = {
  nextPage?: unknown;
  nextPageUrl?: unknown;
  total?: number | null;
  rawCount: number;
  [k: string]: unknown;
};

export type FetchGhlLocationUsersResult =
  | { ok: true; users: GhlStaffUser[]; meta: GhlUsersMeta }
  | { ok: false; error: string; scopeDenied?: boolean };

export interface OffboardOptions {
  mode: OffboardSyncMode;
  actor: { staffId: string; email: string; displayName: string; role: HubStaffRole };
  confirmLargeRemoval?: boolean;
}

export type SyncGhlUsersResult = {
  ok: boolean;
  imported: number;
  updated: number;
  error?: string;
  scopeDenied?: boolean;
  offboard?:
    | { mode: "log"; plan: OffboardPlan; wouldImport: number; wouldUpdate: number; writes: 0 }
    | { mode: "live"; plan: OffboardPlan; removed: number; auditRowWritten: boolean };
};

export type TeamAccessRefreshResult =
  | { ok: false; reason: "not_exec_admin" | "unauthenticated" }
  | { ok: true; result: SyncGhlUsersResult };

export type RefreshTeamAccessDeps = {
  db?: ReturnType<typeof getDb>;
  fetchUsers?: () => Promise<FetchGhlLocationUsersResult>;
  env?: Record<string, string | undefined>;
  schemaState?: StaffAccessSchemaState;
};

export async function fetchGhlLocationUsers(): Promise<FetchGhlLocationUsersResult> {
  const config = readGhlConfig();
  if ("error" in config) return { ok: false, error: config.error };

  const locationId = config.locationId || CCPATIO_GHL_LOCATION_ID;
  const result = await ghlGet(`/users/?locationId=${encodeURIComponent(locationId)}`);
  if (!result.ok) {
    const denied = /401|403|permission|scope|forbidden/i.test(result.error);
    return { ok: false, error: result.error, scopeDenied: denied };
  }

  const body = asGhlRecord(result.body);
  const rawMeta = asGhlRecord(body?.meta);
  const list = Array.isArray(body?.users)
    ? body!.users
    : Array.isArray(result.body)
      ? (result.body as unknown[])
      : [];

  const meta: GhlUsersMeta = {
    rawCount: list.length,
    nextPage: rawMeta?.nextPage ?? body?.nextPage,
    nextPageUrl: rawMeta?.nextPageUrl ?? body?.nextPageUrl,
    total:
      typeof rawMeta?.total === "number"
        ? rawMeta.total
        : typeof body?.total === "number"
          ? body.total
          : null,
  };
  for (const source of [body, rawMeta]) {
    if (!source) continue;
    for (const [k, v] of Object.entries(source)) {
      if (/^nextPage/i.test(k) && !(k in meta)) meta[k] = v;
    }
  }

  const users: GhlStaffUser[] = [];
  for (const item of list) {
    const row = asGhlRecord(item);
    if (!row) continue;
    const email = normalizeStaffEmail(text(row.email) || text(row.loginEmail));
    if (!email) continue;
    const id = text(row.id) || text(row.userId);
    if (!id) continue;
    const first = text(row.firstName) || text(row.first_name);
    const last = text(row.lastName) || text(row.last_name);
    const name =
      text(row.name) ||
      [first, last].filter(Boolean).join(" ").trim() ||
      email.split("@")[0] ||
      "Staff";
    const phone =
      text(row.phone) ||
      text(row.phoneNumber) ||
      text(row.mobile) ||
      null;
    const roles = asGhlRecord(row.roles);
    const ghlRole =
      text(row.type) ||
      text(row.role) ||
      text(roles?.role) ||
      text(roles?.type) ||
      null;
    users.push({
      id,
      email,
      name,
      phone: phone || null,
      role: mapGhlUserRoleToHubRole(ghlRole),
      ghlRole,
    });
  }
  return { ok: true, users, meta };
}

type StaffDb = ReturnType<typeof getDb>;
/** The pool or an open transaction (live Team Access writes run in one transaction). */
type StaffDbExecutor = StaffDb | Parameters<Parameters<StaffDb["transaction"]>[0]>[0];

export async function ensureBootstrapExecAdmins(
  db: StaffDbExecutor = getDb(),
  schemaState?: StaffAccessSchemaState,
): Promise<number> {
  const state = schemaState ?? (await staffAccessSchemaState(db));
  let upserted = 0;
  for (const seed of HUB_STAFF_BOOTSTRAP_EXEC_ADMINS) {
    const email = normalizeStaffEmail(seed.email);
    if (!email) continue;
    const existing = await db
      .select({ id: hub_staff_members.id, role: hub_staff_members.role })
      .from(hub_staff_members)
      .where(sql`lower(${hub_staff_members.email}) = ${email}`)
      .limit(1);
    if (existing[0]) {
      await db
        .update(hub_staff_members)
        .set(
          state === "ready"
            ? {
                display_name: seed.displayName,
                role: "exec_admin",
                is_active: true,
                deactivated_reason: null,
                deactivated_at: null,
                updated_at: new Date(),
              }
            : {
                display_name: seed.displayName,
                role: "exec_admin",
                is_active: true,
                updated_at: new Date(),
              },
        )
        .where(eq(hub_staff_members.id, existing[0].id));
    } else {
      await insertHubStaffMember(
        db,
        {
          email,
          displayName: seed.displayName,
          phone: null,
          ghlUserId: null,
          role: "exec_admin",
          source: "bootstrap",
        },
        state,
      );
    }
    upserted += 1;
  }
  return upserted;
}

/**
 * External partners (PrimeView agency accounts and any other non-CC Patio identity) are never
 * written to `hub_staff_members`. They keep the desktop Partner Portal; the staff roster, the
 * phone app and staff sign-in codes are CC Patio staff only (leadership decision, Phase 2 Stage 4).
 */
export function isExternalPartnerStaffEmail(email: string | null | undefined): boolean {
  return isPartnerPrincipalForInternalRoutes({ email });
}

/**
 * Insert-only roster seed for the named catalog approvers. Only internal CC Patio approvers are
 * seeded; external partner approvers are skipped (see `isExternalPartnerStaffEmail`).
 * Never updates an existing row, so a role an Exec Admin assigned is kept.
 */
export async function ensureBootstrapCatalogApprovers(
  db: StaffDbExecutor = getDb(),
  schemaState?: StaffAccessSchemaState,
): Promise<number> {
  const state = schemaState ?? (await staffAccessSchemaState(db));
  let inserted = 0;
  for (const seed of HUB_STAFF_BOOTSTRAP_CATALOG_APPROVERS) {
    const email = normalizeStaffEmail(seed.email);
    if (!email || isExternalPartnerStaffEmail(email)) continue;
    const existing = await db
      .select({ id: hub_staff_members.id })
      .from(hub_staff_members)
      .where(sql`lower(${hub_staff_members.email}) = ${email}`)
      .limit(1);
    if (existing[0]) continue;
    await insertHubStaffMember(
      db,
      {
        email,
        displayName: seed.displayName,
        phone: null,
        ghlUserId: null,
        role: "showroom_cs",
        source: "bootstrap",
      },
      state,
    );
    inserted += 1;
  }
  return inserted;
}

async function runStaffImportLoop(
  db: StaffDbExecutor,
  users: GhlStaffUser[],
  schemaState: StaffAccessSchemaState,
): Promise<{ imported: number; updated: number }> {
  let imported = 0;
  let updated = 0;
  const bootstrapEmails = new Set(
    HUB_STAFF_BOOTSTRAP_EXEC_ADMINS.map((s) => s.email.toLowerCase()),
  );

  for (const user of users) {
    // Never import or re-activate an external partner, even if they are a HighLevel user.
    if (isExternalPartnerStaffEmail(user.email)) continue;
    const forceExec = bootstrapEmails.has(user.email);

    if (schemaState === "pending_migration") {
      const existing = (await db
        .select(HUB_STAFF_CORE_COLUMNS)
        .from(hub_staff_members)
        .where(sql`lower(${hub_staff_members.email}) = ${user.email}`)
        .limit(1)) as HubStaffCoreRow[];

      if (existing[0]) {
        await db
          .update(hub_staff_members)
          .set({
            display_name: user.name || existing[0].display_name,
            phone: user.phone ?? existing[0].phone,
            ghl_user_id: user.id,
            // Preserve manually assigned Hub roles unless bootstrap exec.
            role: forceExec ? "exec_admin" : existing[0].role,
            is_active: true,
            updated_at: new Date(),
          })
          .where(eq(hub_staff_members.id, existing[0].id));
        updated += 1;
      } else {
        await insertHubStaffMember(
          db,
          {
            email: user.email,
            displayName: user.name,
            phone: user.phone,
            ghlUserId: user.id,
            role: forceExec ? "exec_admin" : user.role,
            source: "ghl_sync",
          },
          "pending_migration",
        );
        imported += 1;
      }
      continue;
    }

    // Schema is ready: project deactivated_reason, feature_grants, and provisioned_source so
    // ADR-2c.5 sticky `superadmin_disabled` stays inactive while updating GHL link/profile fields.
    const existing = (await db
      .select({
        ...HUB_STAFF_CORE_COLUMNS,
        deactivated_reason: hub_staff_members.deactivated_reason,
        feature_grants: hub_staff_members.feature_grants,
        provisioned_source: hub_staff_members.provisioned_source,
      })
      .from(hub_staff_members)
      .where(sql`lower(${hub_staff_members.email}) = ${user.email}`)
      .limit(1)) as Array<
      HubStaffCoreRow & {
        deactivated_reason: HubStaffDeactivatedReason | null;
        feature_grants: string[] | null;
        provisioned_source: string | null;
      }
    >;

    if (existing[0]) {
      const row = existing[0];
      const stickyDisabled =
        !row.is_active && row.deactivated_reason === "superadmin_disabled" && !forceExec;
      if (stickyDisabled) {
        // SuperAdmin disable outranks HighLevel sync: keep inactive and preserve reason/grants.
        await db
          .update(hub_staff_members)
          .set({
            display_name: user.name || row.display_name,
            phone: user.phone ?? row.phone,
            ghl_user_id: user.id,
            updated_at: new Date(),
          })
          .where(eq(hub_staff_members.id, row.id));
      } else {
        // Active, ghl_offboarded re-hire, legacy null-reason inactive, or bootstrap exec.
        // Preserves feature_grants and provisioned_source if an invited row is later linked.
        await db
          .update(hub_staff_members)
          .set({
            display_name: user.name || row.display_name,
            phone: user.phone ?? row.phone,
            ghl_user_id: user.id,
            role: forceExec ? "exec_admin" : row.role,
            is_active: true,
            deactivated_reason: null,
            deactivated_at: null,
            updated_at: new Date(),
          })
          .where(eq(hub_staff_members.id, row.id));
      }
      updated += 1;
    } else {
      await insertHubStaffMember(
        db,
        {
          email: user.email,
          displayName: user.name,
          phone: user.phone,
          ghlUserId: user.id,
          role: forceExec ? "exec_admin" : user.role,
          source: "ghl_sync",
        },
        "ready",
      );
      imported += 1;
    }
  }
  return { imported, updated };
}

function buildGhlSnapshot(fetched: FetchGhlLocationUsersResult): OffboardGhlSnapshot {
  if (!fetched.ok) {
    return { ok: false, users: [], rawCount: 0, meta: null };
  }
  return {
    ok: true,
    users: fetched.users.map((u) => ({ id: u.id, email: u.email })),
    rawCount: fetched.meta.rawCount,
    meta: fetched.meta,
  };
}

export async function syncGhlUsersIntoHubStaff(
  opts?: { offboard?: OffboardOptions },
  deps?: {
    db?: ReturnType<typeof getDb>;
    fetchUsers?: () => Promise<FetchGhlLocationUsersResult>;
    schemaState?: StaffAccessSchemaState;
  },
): Promise<SyncGhlUsersResult> {
  const db = deps?.db ?? getDb();
  const fetchUsers = deps?.fetchUsers ?? fetchGhlLocationUsers;

  // No-option path (desktop /api/auth/staff/sync-ghl-users): import-only + QC-2 partner skip.
  if (!opts?.offboard) {
    const schema = deps?.schemaState ?? (await staffAccessSchemaState(db));
    await ensureBootstrapExecAdmins(db, schema);
    const fetched = await fetchUsers();
    if (!fetched.ok) {
      return {
        ok: false,
        imported: 0,
        updated: 0,
        error: fetched.error,
        scopeDenied: fetched.scopeDenied,
      };
    }
    const { imported, updated } = await runStaffImportLoop(db, fetched.users, schema);
    return { ok: true, imported, updated };
  }

  const offboard = opts.offboard;
  const fetched = await fetchUsers();
  const roster = (await db
    .select({
      id: hub_staff_members.id,
      email: hub_staff_members.email,
      displayName: hub_staff_members.display_name,
      ghlUserId: hub_staff_members.ghl_user_id,
      isActive: hub_staff_members.is_active,
    })
    .from(hub_staff_members)
    .limit(OFFBOARD_ROSTER_CAP + 1)) as OffboardRosterRow[];

  const protectedEmails = offboardProtectedEmails();
  const actorIsSuperAdmin = isInternalOffboardSuperAdmin(offboard.actor.email);
  const confirmLargeRemoval = Boolean(offboard.confirmLargeRemoval);
  const plan = planGhlOffboard({
    ghl: buildGhlSnapshot(fetched),
    roster,
    protectedEmails,
    confirmLargeRemoval,
    actorIsSuperAdmin,
  });

  // Log mode (default): complete dry run, 0 DB writes total.
  if (offboard.mode !== "live") {
    let wouldImport = 0;
    let wouldUpdate = 0;
    if (fetched.ok) {
      const rosterEmails = new Set(
        roster
          .map((r) => normalizeStaffEmail(r.email))
          .filter((e): e is string => Boolean(e)),
      );
      for (const user of fetched.users) {
        if (isExternalPartnerStaffEmail(user.email)) continue;
        if (rosterEmails.has(user.email)) wouldUpdate += 1;
        else wouldImport += 1;
      }
    }
    logStructured("info", "team-access-refresh-dry-run", {
      planStatus: plan.status,
      abortReason: plan.status === "abort" ? plan.reason : undefined,
      candidateCount: plan.status === "ready" ? plan.candidates.length : plan.candidateCount,
      wouldImport,
      wouldUpdate,
    });
    return {
      ok: fetched.ok,
      imported: 0,
      updated: 0,
      ...(fetched.ok ? {} : { error: fetched.error, scopeDenied: fetched.scopeDenied }),
      offboard: { mode: "log", plan, wouldImport, wouldUpdate, writes: 0 },
    };
  }

  // Live mode: abort before ANY write if any circuit breaker trips.
  if (plan.status === "abort") {
    logStructured("warn", "team-access-refresh-aborted", {
      abortReason: plan.reason,
      activeGhlLinked: plan.activeGhlLinked,
      candidateCount: plan.candidateCount,
    });
    return {
      ok: fetched.ok,
      imported: 0,
      updated: 0,
      ...(fetched.ok ? {} : { error: fetched.error, scopeDenied: fetched.scopeDenied }),
      offboard: { mode: "live", plan, removed: 0, auditRowWritten: false },
    };
  }

  // Plan is ready (fetched.ok is guaranteed true by planGhlOffboard).
  if (!fetched.ok) {
    return {
      ok: false,
      imported: 0,
      updated: 0,
      error: fetched.error,
      scopeDenied: fetched.scopeDenied,
      offboard: {
        mode: "live",
        plan: {
          status: "abort",
          reason: "ghl_fetch_failed",
          activeGhlLinked: plan.activeGhlLinked,
          candidateCount: 0,
        },
        removed: 0,
        auditRowWritten: false,
      },
    };
  }

  // Resolve schema state BEFORE opening the transaction (ADR-2c.3 item 3).
  const schema = deps?.schemaState ?? (await staffAccessSchemaState(db));
  // One transaction: the import, the deactivation and its audit row land together or not at
  // all, so a mid-run failure really leaves "Nothing was changed" (the card's error message).
  const users = fetched.users;
  const { imported, updated, removed, auditRowWritten } = await db.transaction(async (tx) => {
    await ensureBootstrapExecAdmins(tx, schema);
    const counts = await runStaffImportLoop(tx, users, schema);

    if (plan.candidates.length === 0) {
      return { ...counts, removed: 0, auditRowWritten: false };
    }
    const now = new Date();
    const sortedIds = [...plan.candidates.map((c) => c.id)].sort();
    const argsDigest = createHash("sha256").update(sortedIds.join("\n"), "utf8").digest("hex");
    const protectedList = [...protectedEmails];
    const whereClause =
      protectedList.length > 0
        ? and(
            inArray(hub_staff_members.id, sortedIds),
            eq(hub_staff_members.is_active, true),
            isNotNull(hub_staff_members.ghl_user_id),
            notInArray(sql`lower(${hub_staff_members.email})`, protectedList),
          )
        : and(
            inArray(hub_staff_members.id, sortedIds),
            eq(hub_staff_members.is_active, true),
            isNotNull(hub_staff_members.ghl_user_id),
          );
    const updatedRows = (await tx
      .update(hub_staff_members)
      .set(
        schema === "ready"
          ? {
              is_active: false,
              deactivated_reason: "ghl_offboarded",
              deactivated_at: now,
              updated_at: now,
            }
          : { is_active: false, updated_at: now },
      )
      .where(whereClause)
      .returning({ id: hub_staff_members.id })) as Array<{ id: string }>;
    // Count only rows the UPDATE actually changed; never assume the planned count.
    const removedCount = Array.isArray(updatedRows) ? updatedRows.length : 0;

    await tx.insert(liz_audit_events).values({
      actor_email: offboard.actor.email.trim().toLowerCase(),
      actor_label: offboard.actor.displayName,
      staff_role: "exec_admin",
      tool_name: "team_access_refresh",
      args_digest: argsDigest,
      confirmation_token: confirmLargeRemoval && actorIsSuperAdmin ? "confirm_large_removal" : null,
      result_status: `offboarded:${removedCount}`,
    });
    return { ...counts, removed: removedCount, auditRowWritten: true };
  });

  logStructured("info", "team-access-refresh-complete", {
    imported,
    updated,
    removed,
    auditRowWritten,
  });

  return {
    ok: true,
    imported,
    updated,
    offboard: { mode: "live", plan, removed, auditRowWritten },
  };
}

/**
 * Exec-admin-only team access refresh orchestrator (ADR-2b.3).
 * Re-reads the actor's active role from the DB before reading HighLevel or touching the roster.
 * Never calls `probeGhlStaffAuthScopes()` (no outbound POSTs).
 */
export async function refreshTeamAccess(
  input: { staffId: string; confirmLargeRemoval: boolean },
  deps: RefreshTeamAccessDeps = {},
): Promise<TeamAccessRefreshResult> {
  const staffId = input.staffId?.trim() ?? "";
  if (!staffId) return { ok: false, reason: "unauthenticated" };

  const db = deps.db ?? getDb();
  const rows = (await db
    .select({
      id: hub_staff_members.id,
      email: hub_staff_members.email,
      displayName: hub_staff_members.display_name,
      role: hub_staff_members.role,
      isActive: hub_staff_members.is_active,
    })
    .from(hub_staff_members)
    .where(and(eq(hub_staff_members.id, staffId), eq(hub_staff_members.is_active, true)))
    .limit(1)) as Array<{
    id: string;
    email: string;
    displayName: string;
    role: string;
    isActive: boolean;
  }>;

  const actor = rows[0];
  if (!actor || !actor.isActive) return { ok: false, reason: "unauthenticated" };
  if (actor.role !== "exec_admin" || isExternalPartnerStaffEmail(actor.email)) {
    return { ok: false, reason: "not_exec_admin" };
  }

  const mode = offboardSyncMode(deps.env ?? process.env);
  const result = await syncGhlUsersIntoHubStaff(
    {
      offboard: {
        mode,
        actor: {
          staffId: actor.id,
          email: actor.email,
          displayName: actor.displayName,
          role: "exec_admin",
        },
        confirmLargeRemoval: Boolean(input.confirmLargeRemoval),
      },
    },
    { db, fetchUsers: deps.fetchUsers, schemaState: deps.schemaState },
  );
  return { ok: true, result };
}

/**
 * Find or upsert an internal GHL Contact tagged `internal-hub-staff` for OTP delivery.
 */
export async function upsertInternalStaffContact(input: {
  email: string;
  displayName: string;
  phone?: string | null;
}): Promise<{ ok: true; contactId: string } | { ok: false; error: string }> {
  const config = readGhlConfig();
  if ("error" in config) return { ok: false, error: config.error };
  const locationId = config.locationId || CCPATIO_GHL_LOCATION_ID;
  const email = normalizeStaffEmail(input.email);
  if (!email) return { ok: false, error: "Valid staff email is required." };

  const search = await ghlGet(
    `/contacts/?locationId=${encodeURIComponent(locationId)}&query=${encodeURIComponent(email)}&limit=20`,
  );
  if (search.ok) {
    const body = asGhlRecord(search.body);
    const contacts = Array.isArray(body?.contacts) ? body!.contacts : [];
    for (const item of contacts) {
      const row = asGhlRecord(item);
      const contactEmail = normalizeStaffEmail(text(row?.email));
      if (contactEmail === email && text(row?.id)) {
        return { ok: true, contactId: text(row?.id) };
      }
    }
  }

  const nameParts = input.displayName.trim().split(/\s+/);
  const firstName = nameParts[0] || "Staff";
  const lastName = nameParts.slice(1).join(" ") || "Internal";
  const created = await ghlPost("/contacts/", {
    locationId,
    email,
    firstName,
    lastName,
    name: input.displayName.trim() || email,
    phone: input.phone?.trim() || undefined,
    tags: ["internal-hub-staff"],
  });
  if (!created.ok) return { ok: false, error: created.error };
  const body = asGhlRecord(created.body);
  const contact = asGhlRecord(body?.contact) ?? body;
  const id = text(contact?.id);
  if (!id) return { ok: false, error: "GoHighLevel contact create returned no id." };
  return { ok: true, contactId: id };
}

export async function sendStaffOtpViaGhl(input: {
  contactId: string;
  email: string;
  displayName: string;
  code: string;
  channel: "Email" | "SMS";
  phone?: string | null;
}): Promise<{ ok: true; channel: "Email" | "SMS" } | { ok: false; error: string }> {
  const config = readGhlConfig();
  if ("error" in config) return { ok: false, error: config.error };

  if (input.channel === "SMS" && input.phone?.trim()) {
    const sms = await ghlPost("/conversations/messages", {
      type: "SMS",
      contactId: input.contactId,
      message: buildStaffOtpSmsBody(input.code),
    });
    if (sms.ok) return { ok: true, channel: "SMS" };
    // Fall through to Email if SMS fails.
  }

  const mail = buildStaffOtpEmailBody({
    displayName: input.displayName,
    code: input.code,
  });
  const emailResult = await ghlPost("/conversations/messages", {
    type: "Email",
    contactId: input.contactId,
    subject: mail.subject,
    html: mail.html,
    emailFrom: undefined,
    message: mail.text,
  });
  if (!emailResult.ok) return { ok: false, error: emailResult.error };
  return { ok: true, channel: "Email" };
}

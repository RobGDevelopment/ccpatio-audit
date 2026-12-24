/**
 * Phase 2.5 pure offboarding policy & circuit breakers (ADR-2b.2).
 * No DB, no network. Imports constants/guards only.
 */
import { isPartnerPrincipalForInternalRoutes } from "@/lib/internal-route-guard";
import { ECOMMERCE_PORTAL_SUPERADMIN_EMAILS } from "@/server/ecommerce/ecommerce-32-finish-roster";
import { HUB_STAFF_BOOTSTRAP_EXEC_ADMINS, normalizeStaffEmail } from "@/server/staff/roles";

export type OffboardSyncMode = "log" | "live";

export const OFFBOARD_MAX_REMOVAL_RATIO = 0.4;
/** Roster query uses LIMIT OFFBOARD_ROSTER_CAP + 1 to detect overflow. */
export const OFFBOARD_ROSTER_CAP = 500;
export const OFFBOARD_MIN_INTERNAL_GHL_USERS = 2;

/** Only the exact value "live" enables offboarding writes; anything else is a dry run. */
export function offboardSyncMode(
  env: Record<string, string | undefined> = process.env,
): OffboardSyncMode {
  return env.GHL_STAFF_OFFBOARD_SYNC_MODE?.trim() === "live" ? "live" : "log";
}

/** Lower-cased union of bootstrap Exec Admins and portal SuperAdmins (never auto-removed). */
export function offboardProtectedEmails(): ReadonlySet<string> {
  const out = new Set<string>();
  for (const seed of HUB_STAFF_BOOTSTRAP_EXEC_ADMINS) {
    const email = normalizeStaffEmail(seed.email);
    if (email) out.add(email);
  }
  for (const raw of ECOMMERCE_PORTAL_SUPERADMIN_EMAILS) {
    const email = normalizeStaffEmail(raw);
    if (email) out.add(email);
  }
  return out;
}

/** True only for an internal (non-partner) email on ECOMMERCE_PORTAL_SUPERADMIN_EMAILS. */
export function isInternalOffboardSuperAdmin(email: string | null | undefined): boolean {
  const clean = normalizeStaffEmail(email);
  if (!clean) return false;
  if (isPartnerPrincipalForInternalRoutes({ email: clean })) return false;
  return ECOMMERCE_PORTAL_SUPERADMIN_EMAILS.some((e) => normalizeStaffEmail(e) === clean);
}

export interface OffboardRosterRow {
  id: string;
  email: string;
  displayName: string;
  ghlUserId: string | null;
  isActive: boolean;
}

export interface OffboardGhlSnapshot {
  ok: boolean;
  users: Array<{ id: string; email: string }>;
  /** Raw list length before email/id filtering. */
  rawCount: number;
  meta: {
    nextPage?: unknown;
    nextPageUrl?: unknown;
    total?: number | null;
    [k: string]: unknown;
  } | null;
}

export type OffboardAbortReason =
  | "ghl_fetch_failed"
  | "ghl_empty"
  | "ghl_too_few_internal"
  | "ghl_paginated"
  | "roster_too_large"
  | "removal_ratio_exceeded";

export type OffboardPlan =
  | {
      status: "abort";
      reason: OffboardAbortReason;
      activeGhlLinked: number;
      candidateCount: number;
    }
  | {
      status: "ready";
      candidates: Array<{ id: string; displayName: string }>;
      activeGhlLinked: number;
      ratio: number;
    };

function hasPaginationMarker(
  meta: OffboardGhlSnapshot["meta"],
  rawCount: number,
): boolean {
  if (!meta) return false;
  for (const [key, value] of Object.entries(meta)) {
    if (!/^nextPage/i.test(key)) continue;
    if (value === null || value === undefined || value === false || value === 0) continue;
    if (typeof value === "string" && value.trim() === "") continue;
    return true;
  }
  if (typeof meta.total === "number" && Number.isFinite(meta.total) && meta.total > rawCount) {
    return true;
  }
  return false;
}

/**
 * Pure circuit-breaker planner for GoHighLevel staff offboarding.
 * Any safety stop returns `{ status: "abort", ... }` so the caller performs zero writes.
 */
export function planGhlOffboard(input: {
  ghl: OffboardGhlSnapshot;
  roster: OffboardRosterRow[];
  protectedEmails: ReadonlySet<string>;
  confirmLargeRemoval: boolean;
  actorIsSuperAdmin: boolean;
}): OffboardPlan {
  const activeGhlLinked = input.roster.filter(
    (r) => r.isActive && Boolean(r.ghlUserId?.trim()),
  ).length;

  if (!input.ghl.ok) {
    return { status: "abort", reason: "ghl_fetch_failed", activeGhlLinked, candidateCount: 0 };
  }
  if (input.ghl.users.length === 0 || input.ghl.rawCount <= 0) {
    return { status: "abort", reason: "ghl_empty", activeGhlLinked, candidateCount: 0 };
  }

  const ghlIds = new Set<string>();
  const ghlEmails = new Set<string>();
  const internalEmails = new Set<string>();
  for (const user of input.ghl.users) {
    const id = user.id.trim();
    if (id) ghlIds.add(id);
    const email = normalizeStaffEmail(user.email);
    if (email) {
      ghlEmails.add(email);
      if (email.endsWith("@ccpatio.com")) internalEmails.add(email);
    }
  }
  if (internalEmails.size < OFFBOARD_MIN_INTERNAL_GHL_USERS) {
    return {
      status: "abort",
      reason: "ghl_too_few_internal",
      activeGhlLinked,
      candidateCount: 0,
    };
  }
  if (hasPaginationMarker(input.ghl.meta, input.ghl.rawCount)) {
    return { status: "abort", reason: "ghl_paginated", activeGhlLinked, candidateCount: 0 };
  }
  if (input.roster.length > OFFBOARD_ROSTER_CAP) {
    return { status: "abort", reason: "roster_too_large", activeGhlLinked, candidateCount: 0 };
  }

  const protectedLower = new Set<string>();
  for (const e of input.protectedEmails) {
    const clean = normalizeStaffEmail(e);
    if (clean) protectedLower.add(clean);
  }

  const candidates = input.roster
    .filter((row) => {
      if (!row.isActive) return false;
      const linkId = row.ghlUserId?.trim() ?? "";
      if (!linkId) return false; // Manual Hub-only crew rows are excluded.
      const email = normalizeStaffEmail(row.email);
      if (email && protectedLower.has(email)) return false;
      const presentById = ghlIds.has(linkId);
      const presentByEmail = Boolean(email && ghlEmails.has(email));
      return !presentById && !presentByEmail;
    })
    .map((row) => ({ id: row.id, displayName: row.displayName }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName) || a.id.localeCompare(b.id));

  const ratio = activeGhlLinked > 0 ? candidates.length / activeGhlLinked : 0;
  // Exact check for > 0.40 without floating-point rounding drift.
  const exceedsRatio = candidates.length * 5 > activeGhlLinked * 2;
  if (exceedsRatio && !(input.confirmLargeRemoval && input.actorIsSuperAdmin)) {
    return {
      status: "abort",
      reason: "removal_ratio_exceeded",
      activeGhlLinked,
      candidateCount: candidates.length,
    };
  }

  return { status: "ready", candidates, activeGhlLinked, ratio };
}

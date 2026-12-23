/**
 * Hub staff OTP auth orchestration (PR #41).
 * Never trusts raw `?email=` for write RBAC — requires verified staff session cookie
 * or Admin Passkey fallback after embed key gate.
 */

import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { cookies, headers } from "next/headers";
import { getDb } from "@/server/db/client";
import {
  hub_staff_members,
  hub_staff_otp_challenges,
  type HubStaffMemberRow,
} from "@/server/db/schema";
import {
  generateStaffOtpCode,
  hashStaffOtpCode,
  isStaffOtpExpired,
  STAFF_OTP_MAX_ATTEMPTS,
  staffOtpExpiresAt,
  staffOtpMatches,
  verifyAdminPasskey,
} from "@/server/staff/otp";
import {
  ensureBootstrapCatalogApprovers,
  ensureBootstrapExecAdmins,
  sendStaffOtpViaGhl,
  upsertInternalStaffContact,
} from "@/server/staff/ghl-staff-sync";
import {
  HUB_STAFF_BOOTSTRAP_EXEC_ADMINS,
  isHubStaffRole,
  normalizeStaffEmail,
  STAFF_TOKEN_HEADER,
  staffRoleCanManageRoster,
  type HubStaffRole,
} from "@/server/staff/roles";
import {
  mintStaffSessionCookie,
  readCookieFromHeader,
  STAFF_SESSION_COOKIE,
  staffSessionCookieOptions,
  verifyStaffSessionCookie,
  type StaffSessionClaims,
} from "@/server/staff/session-cookie";

export type StaffPublicProfile = {
  staffId: string;
  email: string;
  displayName: string;
  role: HubStaffRole;
  phone: string | null;
  ghlUserId: string | null;
  isActive: boolean;
};

function toPublic(row: HubStaffMemberRow): StaffPublicProfile {
  return {
    staffId: row.id,
    email: row.email,
    displayName: row.display_name,
    role: (isHubStaffRole(row.role) ? row.role : "showroom_cs") as HubStaffRole,
    phone: row.phone,
    ghlUserId: row.ghl_user_id,
    isActive: row.is_active,
  };
}

export async function findStaffByEmail(
  emailRaw: string | null | undefined,
): Promise<HubStaffMemberRow | null> {
  const email = normalizeStaffEmail(emailRaw);
  if (!email) return null;
  const db = getDb();
  const rows = await db
    .select()
    .from(hub_staff_members)
    .where(sql`lower(${hub_staff_members.email}) = ${email}`)
    .limit(1);
  return rows[0] ?? null;
}

export async function listActiveStaffMembers(): Promise<StaffPublicProfile[]> {
  await ensureBootstrapExecAdmins();
  const db = getDb();
  const rows = await db
    .select()
    .from(hub_staff_members)
    .where(eq(hub_staff_members.is_active, true))
    .orderBy(hub_staff_members.display_name);
  return rows.map(toPublic);
}

export async function updateStaffRole(input: {
  staffId: string;
  role: HubStaffRole;
  actor: StaffSessionClaims;
}): Promise<{ ok: true; member: StaffPublicProfile } | { ok: false; error: string }> {
  if (!staffRoleCanManageRoster(input.actor.role)) {
    return { ok: false, error: "Only Exec Admins can assign staff roles." };
  }
  if (!isHubStaffRole(input.role)) {
    return { ok: false, error: "Invalid staff role." };
  }
  const db = getDb();
  const [updated] = await db
    .update(hub_staff_members)
    .set({ role: input.role, updated_at: new Date() })
    .where(eq(hub_staff_members.id, input.staffId))
    .returning();
  if (!updated) return { ok: false, error: "Staff member not found." };
  return { ok: true, member: toPublic(updated) };
}

/**
 * Staff identity for API routes: the `x-ccpatio-staff-token` header (cookieless
 * iPhone Safari / LeadConnector WebView) first, then the CHIPS cookie. An invalid
 * header never blocks a valid cookie.
 */
export async function resolveStaffSessionFromRequest(
  request: Request,
): Promise<StaffSessionClaims | null> {
  const headerToken = request.headers.get(STAFF_TOKEN_HEADER)?.trim() || null;
  if (headerToken) {
    const claims = await verifyStaffSessionCookie(headerToken);
    if (claims) return claims;
  }
  const token = readCookieFromHeader(
    request.headers.get("cookie"),
    STAFF_SESSION_COOKIE,
  );
  return verifyStaffSessionCookie(token);
}

/** A signed token alone is not enough: the roster row must still be active. */
async function staffClaimsStillActive(claims: StaffSessionClaims): Promise<boolean> {
  try {
    const db = getDb();
    const [row] = await db
      .select({ email: hub_staff_members.email, isActive: hub_staff_members.is_active })
      .from(hub_staff_members)
      .where(eq(hub_staff_members.id, claims.staffId))
      .limit(1);
    return Boolean(
      row?.isActive && row.email.trim().toLowerCase() === claims.email,
    );
  } catch {
    // Fail closed: a roster lookup error never elevates.
    return false;
  }
}

/**
 * Verified staff identity inside a Server Action / RSC: explicit token, then the
 * `x-ccpatio-staff-token` request header, then the CHIPS cookie. Each candidate
 * must carry a valid HMAC, be unexpired, and match an active roster row.
 */
export async function resolveVerifiedStaffFromRequestContext(
  explicitToken?: string | null,
): Promise<StaffSessionClaims | null> {
  const candidates: string[] = [];
  const push = (value: string | null | undefined) => {
    const clean = value?.trim();
    if (clean && !candidates.includes(clean)) candidates.push(clean);
  };
  push(explicitToken);
  try {
    push((await headers()).get(STAFF_TOKEN_HEADER));
  } catch {
    // outside a request scope
  }
  try {
    push((await cookies()).get(STAFF_SESSION_COOKIE)?.value);
  } catch {
    // outside a request scope
  }
  for (const token of candidates) {
    const claims = await verifyStaffSessionCookie(token);
    if (claims && (await staffClaimsStillActive(claims))) return claims;
  }
  return null;
}

export type ApproverSessionLike = {
  email: string;
  name: string;
  ghl_role?: string | null;
};

/**
 * Approval-only identity upgrade. When the resolved session cannot approve (the
 * anonymous `?key=` embed principal, an expired iframe token), a verified Staff
 * Sign-In identity that IS a named approver replaces it for this approval only.
 * Edits keep using the original session, so no other gate changes behaviour.
 */
export async function upgradeToVerifiedCatalogApprover<T extends ApproverSessionLike>(
  base: T | null,
  canApprove: (session: ApproverSessionLike) => boolean,
  explicitStaffToken?: string | null,
): Promise<T | ApproverSessionLike | null> {
  if (base && canApprove(base)) return base;
  const staff = await resolveVerifiedStaffFromRequestContext(explicitStaffToken);
  if (!staff) return base;
  const upgraded: ApproverSessionLike = {
    email: staff.email,
    name: staff.displayName,
    ghl_role: null,
  };
  return canApprove(upgraded) ? upgraded : base;
}

export async function requestStaffOtp(input: {
  email: string;
  preferredChannel?: "Email" | "SMS";
}): Promise<
  | {
      ok: true;
      challengeId: string;
      channel: "Email" | "SMS";
      expiresAt: string;
      maskedDestination: string;
    }
  | { ok: false; error: string; code?: string }
> {
  await ensureBootstrapExecAdmins();
  await ensureBootstrapCatalogApprovers().catch(() => 0);
  const email = normalizeStaffEmail(input.email);
  if (!email) return { ok: false, error: "A valid staff email is required.", code: "bad_email" };

  let staff = await findStaffByEmail(email);
  if (!staff) {
    // Auto-create inactive-denied path: only known roster or bootstrap may request OTP.
    return {
      ok: false,
      error: "That email is not on the Hub staff roster. Ask an Exec Admin to sync GHL users.",
      code: "not_on_roster",
    };
  }
  if (!staff.is_active) {
    return { ok: false, error: "This staff account is inactive.", code: "inactive" };
  }

  const contact = await upsertInternalStaffContact({
    email: staff.email,
    displayName: staff.display_name,
    phone: staff.phone,
  });
  if (!contact.ok) {
    return {
      ok: false,
      error: `Could not prepare GHL contact for OTP: ${contact.error}`,
      code: "ghl_contact",
    };
  }

  const code = generateStaffOtpCode();
  const preferSms =
    input.preferredChannel === "SMS" && Boolean(staff.phone?.trim());
  const sent = await sendStaffOtpViaGhl({
    contactId: contact.contactId,
    email: staff.email,
    displayName: staff.display_name,
    code,
    channel: preferSms ? "SMS" : "Email",
    phone: staff.phone,
  });
  if (!sent.ok) {
    return {
      ok: false,
      error: `GHL OTP delivery failed: ${sent.error}. Use Admin Passkey fallback if scopes are missing.`,
      code: "ghl_delivery",
    };
  }

  const db = getDb();
  const expiresAt = staffOtpExpiresAt();
  const [challenge] = await db
    .insert(hub_staff_otp_challenges)
    .values({
      staff_id: staff.id,
      code_sha256: hashStaffOtpCode(code),
      channel: sent.channel,
      expires_at: expiresAt,
      attempts: 0,
    })
    .returning({ id: hub_staff_otp_challenges.id });

  if (!challenge) {
    return { ok: false, error: "Failed to create OTP challenge.", code: "db" };
  }

  const maskedDestination =
    sent.channel === "SMS" && staff.phone
      ? `•••${staff.phone.replace(/\D/g, "").slice(-4)}`
      : maskEmail(staff.email);

  return {
    ok: true,
    challengeId: challenge.id,
    channel: sent.channel,
    expiresAt: expiresAt.toISOString(),
    maskedDestination,
  };
}

export async function verifyStaffOtp(input: {
  email: string;
  code: string;
  challengeId?: string | null;
}): Promise<
  | { ok: true; claims: StaffSessionClaims; cookieValue: string }
  | { ok: false; error: string; code?: string }
> {
  const email = normalizeStaffEmail(input.email);
  const code = (input.code ?? "").trim();
  if (!email || !/^\d{6}$/.test(code)) {
    return { ok: false, error: "Email and 6-digit code are required.", code: "bad_input" };
  }

  const staff = await findStaffByEmail(email);
  if (!staff || !staff.is_active) {
    return { ok: false, error: "Staff member not found or inactive.", code: "not_found" };
  }

  const db = getDb();
  const challenges = input.challengeId
    ? await db
        .select()
        .from(hub_staff_otp_challenges)
        .where(
          and(
            eq(hub_staff_otp_challenges.id, input.challengeId),
            eq(hub_staff_otp_challenges.staff_id, staff.id),
            isNull(hub_staff_otp_challenges.consumed_at),
          ),
        )
        .limit(1)
    : await db
        .select()
        .from(hub_staff_otp_challenges)
        .where(
          and(
            eq(hub_staff_otp_challenges.staff_id, staff.id),
            isNull(hub_staff_otp_challenges.consumed_at),
          ),
        )
        .orderBy(desc(hub_staff_otp_challenges.created_at))
        .limit(1);

  const challenge = challenges[0];
  if (!challenge) {
    return { ok: false, error: "No open OTP challenge. Request a new code.", code: "no_challenge" };
  }
  if (isStaffOtpExpired(challenge.expires_at)) {
    return { ok: false, error: "That code has expired. Request a new one.", code: "expired" };
  }
  if (challenge.attempts >= STAFF_OTP_MAX_ATTEMPTS) {
    return { ok: false, error: "Too many attempts. Request a new code.", code: "locked" };
  }

  if (!staffOtpMatches(code, challenge.code_sha256)) {
    await db
      .update(hub_staff_otp_challenges)
      .set({ attempts: challenge.attempts + 1 })
      .where(eq(hub_staff_otp_challenges.id, challenge.id));
    return { ok: false, error: "Incorrect code.", code: "mismatch" };
  }

  await db
    .update(hub_staff_otp_challenges)
    .set({ consumed_at: new Date(), attempts: challenge.attempts + 1 })
    .where(eq(hub_staff_otp_challenges.id, challenge.id));

  return mintSessionForStaff(staff);
}

/**
 * Admin Passkey fallback: verify STAFF_ADMIN_PASSKEY_SECRET (never GHL_EMBED_SECRET;
 * fails closed when unset) and mint exec_admin session
 * for bootstrap emails (Rob / Mia) even when GHL OTP scopes are not enabled.
 */
export async function verifyAdminPasskeyLogin(input: {
  email: string;
  passkey: string;
}): Promise<
  | { ok: true; claims: StaffSessionClaims; cookieValue: string }
  | { ok: false; error: string; code?: string }
> {
  const email = normalizeStaffEmail(input.email);
  if (!email) return { ok: false, error: "Email is required.", code: "bad_email" };

  const allowed = HUB_STAFF_BOOTSTRAP_EXEC_ADMINS.some(
    (s) => s.email.toLowerCase() === email,
  );
  if (!allowed) {
    return {
      ok: false,
      error: "Admin Passkey fallback is limited to Rob & Mia bootstrap accounts.",
      code: "not_bootstrap",
    };
  }

  if (!verifyAdminPasskey(input.passkey)) {
    return { ok: false, error: "Invalid Admin Passkey.", code: "bad_passkey" };
  }

  await ensureBootstrapExecAdmins();
  const staff = await findStaffByEmail(email);
  if (!staff) {
    return { ok: false, error: "Bootstrap staff row missing.", code: "db" };
  }
  return mintSessionForStaff(staff);
}

async function mintSessionForStaff(
  staff: HubStaffMemberRow,
): Promise<{ ok: true; claims: StaffSessionClaims; cookieValue: string }> {
  const role = (isHubStaffRole(staff.role) ? staff.role : "showroom_cs") as HubStaffRole;
  const claimsBase = {
    staffId: staff.id,
    email: staff.email.toLowerCase(),
    displayName: staff.display_name,
    role,
  };
  const cookieValue = await mintStaffSessionCookie(claimsBase);
  const claims = (await verifyStaffSessionCookie(cookieValue))!;
  return { ok: true, claims, cookieValue };
}

export function applyStaffSessionCookie(
  response: Response,
  cookieValue: string,
): void {
  const opts = staffSessionCookieOptions();
  const parts = [
    `${STAFF_SESSION_COOKIE}=${encodeURIComponent(cookieValue)}`,
    "HttpOnly",
    "Secure",
    "SameSite=None",
    "Partitioned",
    `Path=${opts.path}`,
    `Max-Age=${opts.maxAge}`,
  ];
  response.headers.append("Set-Cookie", parts.join("; "));
}

export function clearStaffSessionCookie(response: Response): void {
  response.headers.append(
    "Set-Cookie",
    [
      `${STAFF_SESSION_COOKIE}=`,
      "HttpOnly",
      "Secure",
      "SameSite=None",
      "Partitioned",
      "Path=/",
      "Max-Age=0",
    ].join("; "),
  );
}

function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!domain) return "•••";
  const head = local.slice(0, 1) || "•";
  return `${head}•••@${domain}`;
}

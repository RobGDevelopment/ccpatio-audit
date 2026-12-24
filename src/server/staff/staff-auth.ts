/**
 * Hub staff OTP auth orchestration (PR #41).
 * Never trusts raw `?email=` for write RBAC — requires verified staff session cookie
 * or Admin Passkey fallback after embed key gate.
 */

import { createHmac } from "node:crypto";
import { and, desc, eq, gte, isNull, sql } from "drizzle-orm";
import { cookies, headers } from "next/headers";
import { logStructured } from "@/lib/log/structured";
import { deriveDomainSeparatedHex, timingSafeEqualUtf8 } from "@/lib/secret-domains";
import { resolveOhCrapFromEmail } from "@/server/alerts/oh-crap";
import { getDb } from "@/server/db/client";
import { takeToken, type BucketDb } from "@/server/sre/token-bucket";
import {
  hub_staff_members,
  hub_staff_otp_challenges,
} from "@/server/db/schema";
import {
  HUB_STAFF_CORE_COLUMNS,
  isUndefinedColumnError,
  maskEmail,
  staffAccessSchemaState,
  type HubStaffCoreRow,
} from "@/server/staff/staff-access";

export { isUndefinedColumnError } from "@/server/staff/staff-access";
import {
  buildStaffOtpEmailBody,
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

function toPublic(row: HubStaffCoreRow): StaffPublicProfile {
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
): Promise<HubStaffCoreRow | null> {
  const email = normalizeStaffEmail(emailRaw);
  if (!email) return null;
  const db = getDb();
  const rows = (await db
    .select(HUB_STAFF_CORE_COLUMNS)
    .from(hub_staff_members)
    .where(sql`lower(${hub_staff_members.email}) = ${email}`)
    .limit(1)) as HubStaffCoreRow[];
  return rows[0] ?? null;
}

export async function listActiveStaffMembers(): Promise<StaffPublicProfile[]> {
  await ensureBootstrapExecAdmins();
  const db = getDb();
  const rows = (await db
    .select(HUB_STAFF_CORE_COLUMNS)
    .from(hub_staff_members)
    .where(eq(hub_staff_members.is_active, true))
    .orderBy(hub_staff_members.display_name)) as HubStaffCoreRow[];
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
  const schema = await staffAccessSchemaState(db);
  if (schema === "ready") {
    const existingRows = (await db
      .select({
        id: hub_staff_members.id,
        ghlUserId: hub_staff_members.ghl_user_id,
        provisionedSource: hub_staff_members.provisioned_source,
      })
      .from(hub_staff_members)
      .where(eq(hub_staff_members.id, input.staffId))
      .limit(1)) as Array<{
      id: string;
      ghlUserId: string | null;
      provisionedSource: string | null;
    }>;
    const existing = existingRows[0];
    if (!existing) return { ok: false, error: "Staff member not found." };
    if (!existing.ghlUserId?.trim() && existing.provisionedSource === "superadmin_invite") {
      return {
        ok: false,
        error: "Invited accounts are managed by a SuperAdmin under People & Tools.",
      };
    }
  }
  const [updated] = (await db
    .update(hub_staff_members)
    .set({ role: input.role, updated_at: new Date() })
    .where(eq(hub_staff_members.id, input.staffId))
    .returning(HUB_STAFF_CORE_COLUMNS)) as HubStaffCoreRow[];
  if (!updated) return { ok: false, error: "Staff member not found." };
  return { ok: true, member: toPublic(updated) };
}

/**
 * Staff identity for API routes: the `x-ccpatio-staff-token` header (cookieless
 * iPhone Safari / LeadConnector WebView) first, then the first-party cookie, then
 * the CHIPS cookie. Each candidate must pass HMAC + expiry AND an active roster
 * check (fail-closed); an invalid or revoked header never blocks a valid cookie.
 */
export async function resolveStaffSessionFromRequest(
  request: Request,
): Promise<StaffSessionClaims | null> {
  const candidates: string[] = [];
  const push = (value: string | null | undefined) => {
    const clean = value?.trim();
    if (clean && !candidates.includes(clean)) candidates.push(clean);
  };
  push(request.headers.get(STAFF_TOKEN_HEADER));
  const cookieHeader = request.headers.get("cookie");
  push(readCookieFromHeader(cookieHeader, STANDALONE_STAFF_SESSION_COOKIE));
  push(readCookieFromHeader(cookieHeader, STAFF_SESSION_COOKIE));

  for (const token of candidates) {
    const claims = await verifyStaffSessionCookie(token);
    if (claims && (await staffClaimsStillActive(claims))) return claims;
  }
  return null;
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
    const jar = await cookies();
    push(jar.get(STANDALONE_STAFF_SESSION_COOKIE)?.value);
    push(jar.get(STAFF_SESSION_COOKIE)?.value);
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
  const codeSha256 = hashStaffOtpCode(code);
  let challenge: { id: string } | undefined;
  try {
    [challenge] = await db
      .insert(hub_staff_otp_challenges)
      .values({
        staff_id: staff.id,
        code_sha256: codeSha256,
        channel: sent.channel,
        expires_at: expiresAt,
        attempts: 0,
      })
      .returning({ id: hub_staff_otp_challenges.id });
  } catch (error) {
    if (!isUndefinedColumnError(error)) throw error;
    // Pre-0095 database: Drizzle lists every modelled column (the 0095 ones as DEFAULT), so
    // fall back to the 0086 column set. Keeps the live GHL-embed sign-in working until 0095.
    logStructured("warn", "staff-otp-pre-0095-insert-fallback", {});
    const rows = (await db.execute(sql`
      insert into hub_staff_otp_challenges (staff_id, code_sha256, channel, expires_at, attempts)
      values (${staff.id}, ${codeSha256}, ${sent.channel}, ${expiresAt}, 0)
      returning id
    `)) as unknown as Array<{ id: string }>;
    challenge = rows[0];
  }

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
  // Legacy (GHL-embed) challenges only: a standalone keyed-digest challenge never verifies here.
  const challengeCols = {
    id: hub_staff_otp_challenges.id,
    code_sha256: hub_staff_otp_challenges.code_sha256,
    expires_at: hub_staff_otp_challenges.expires_at,
    attempts: hub_staff_otp_challenges.attempts,
  };
  const loadChallenges = (filterLegacyAlg: boolean) => {
    const legacyAlg = filterLegacyAlg
      ? eq(hub_staff_otp_challenges.code_digest_alg, "sha256")
      : undefined;
    return input.challengeId
      ? db
          .select(challengeCols)
          .from(hub_staff_otp_challenges)
          .where(
            and(
              eq(hub_staff_otp_challenges.id, input.challengeId),
              eq(hub_staff_otp_challenges.staff_id, staff.id),
              legacyAlg,
              isNull(hub_staff_otp_challenges.consumed_at),
            ),
          )
          .limit(1)
      : db
          .select(challengeCols)
          .from(hub_staff_otp_challenges)
          .where(
            and(
              eq(hub_staff_otp_challenges.staff_id, staff.id),
              legacyAlg,
              isNull(hub_staff_otp_challenges.consumed_at),
            ),
          )
          .orderBy(desc(hub_staff_otp_challenges.created_at))
          .limit(1);
  };
  let challenges: Awaited<ReturnType<typeof loadChallenges>>;
  try {
    challenges = await loadChallenges(true);
  } catch (error) {
    if (!isUndefinedColumnError(error)) throw error;
    // Pre-0095 database: no `code_digest_alg` column, so every row is a legacy sha256 row.
    logStructured("warn", "staff-otp-pre-0095-verify-fallback", {});
    challenges = await loadChallenges(false);
  }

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
  staff: HubStaffCoreRow,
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
  response.headers.append(
    "Set-Cookie",
    [`${STANDALONE_STAFF_SESSION_COOKIE}=`, "HttpOnly", "Secure", "SameSite=Lax", "Path=/", "Max-Age=0"].join(
      "; ",
    ),
  );
}

/* -------------------------------------------------------------------------- */
/* Phase 1: standalone staff e-mail OTP (`/api/auth/otp/request|verify`)       */
/* -------------------------------------------------------------------------- */
//
// For the Home-Screen app on hub.ccpatio.com, outside the GHL iframe. It never reads
// GHL_EMBED_SECRET: every key is HKDF-derived from PIM_SESSION_SECRET, and the feature is off
// unless ENABLE_STANDALONE_EMAIL_OTP=1.

/** First-party (not CHIPS) session cookie set by the standalone OTP verify. */
export const STANDALONE_STAFF_SESSION_COOKIE = "ccpatio_m_session";
export const STANDALONE_OTP_WINDOW_MS = 15 * 60 * 1000;
export const STANDALONE_OTP_MAX_PER_EMAIL = 3;
export const STANDALONE_OTP_MAX_PER_IP = 10;
/** Verify attempts per IP per window (each challenge also locks after 5 wrong codes). */
export const STANDALONE_OTP_MAX_VERIFY_PER_IP = 20;
export const STANDALONE_OTP_GENERIC_MESSAGE =
  "If that CC Patio staff email is active, a 6-digit code is on the way.";
export const STANDALONE_OTP_BAD_CODE_MESSAGE =
  "That code is not valid or has expired. Request a new one.";

type Env = Record<string, string | undefined>;

export function isStandaloneEmailOtpEnabled(env: Env = process.env): boolean {
  return env.ENABLE_STANDALONE_EMAIL_OTP?.trim() === "1";
}

export type StandaloneOtpProviderMode = "auto" | "resend" | "ghl";

/** `STAFF_OTP_EMAIL_PROVIDER`: `auto` (default, Resend then GHL), or force `resend` / `ghl`. */
export function resolveStandaloneOtpProviderMode(env: Env = process.env): StandaloneOtpProviderMode {
  const raw = env.STAFF_OTP_EMAIL_PROVIDER?.trim().toLowerCase();
  return raw === "resend" || raw === "ghl" ? raw : "auto";
}

/**
 * `/api/auth/otp/request` never answers faster than this, so a roster hit (DB write + mail
 * send) and a miss (one lookup) look the same from outside.
 */
export const STANDALONE_OTP_REQUEST_FLOOR_MS = 1_500;

export async function padToStandaloneOtpFloor(
  startedAtMs: number,
  deps: { now?: () => number; sleep?: (ms: number) => Promise<void>; floorMs?: number } = {},
): Promise<void> {
  const now = deps.now ?? Date.now;
  const floor = deps.floorMs ?? STANDALONE_OTP_REQUEST_FLOOR_MS;
  const remaining = floor - (now() - startedAtMs);
  if (remaining > 0) {
    await (deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(remaining);
  }
}

export type StandaloneOtpKeys = { codeKey: string; emailKey: string; ipKey: string };

/** HKDF subkeys of PIM_SESSION_SECRET, one per purpose. Null (fail closed) when unset. */
export function resolveStandaloneOtpKeys(env: Env = process.env): StandaloneOtpKeys | null {
  const master = env.PIM_SESSION_SECRET?.trim();
  if (!master) return null;
  return {
    codeKey: deriveDomainSeparatedHex(master, "ccpatio-standalone-otp-code-v1"),
    emailKey: deriveDomainSeparatedHex(master, "ccpatio-standalone-otp-email-v1"),
    ipKey: deriveDomainSeparatedHex(master, "ccpatio-standalone-otp-ip-v1"),
  };
}

function hmacHex(key: string, value: string): string {
  return createHmac("sha256", key).update(value, "utf8").digest("hex");
}

/** Keyed digest bound to the email, so a code is useless for any other account. */
export function standaloneOtpDigest(keys: StandaloneOtpKeys, email: string, code: string): string {
  return hmacHex(keys.codeKey, `${email.trim().toLowerCase()}:${code.trim()}`);
}

export function standaloneOtpDigestMatches(
  keys: StandaloneOtpKeys,
  email: string,
  code: string,
  stored: string,
): boolean {
  return timingSafeEqualUtf8(standaloneOtpDigest(keys, email, code), stored.trim().toLowerCase());
}

/** Client IP from the edge headers. Only its HMAC is ever stored or used as a key. */
export function readClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || request.headers.get("x-real-ip")?.trim() || "unknown";
}

export function standaloneOtpIpHmac(keys: StandaloneOtpKeys, ip: string): string {
  return hmacHex(keys.ipKey, ip.trim().toLowerCase());
}

type StandaloneMailer = (input: {
  to: string;
  subject: string;
  html: string;
  text: string;
}) => Promise<{ ok: true } | { ok: false; error: string }>;

/** Resend over raw fetch (same pattern as Oh-Crap). Never logs the code or the key. */
export function createResendStaffOtpMailer(
  env: Env = process.env,
  doFetch: typeof fetch = fetch,
): StandaloneMailer | null {
  const apiKey = env.RESEND_API_KEY?.trim();
  if (!apiKey) return null;
  const from = env.STAFF_OTP_FROM_EMAIL?.trim() || resolveOhCrapFromEmail(env);
  return async ({ to, subject, html, text }) => {
    try {
      const res = await doFetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from, to: [to], subject, html, text }),
        signal: AbortSignal.timeout(10_000),
      });
      return res.ok ? { ok: true } : { ok: false, error: `Resend returned ${res.status}` };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.name : "Resend request failed" };
    }
  };
}

export type StandaloneOtpDeps = {
  db?: ReturnType<typeof getDb>;
  env?: Env;
  now?: () => Date;
  /** Resend mailer; defaults to `createResendStaffOtpMailer(env)` (null when the key is unset). */
  resend?: StandaloneMailer | null;
  /** Server-side GHL fallback (Conversations Email via the private integration token). */
  ghlEmail?: (input: {
    email: string;
    displayName: string;
    phone: string | null;
    code: string;
  }) => Promise<{ ok: true } | { ok: false; error: string }>;
  takeIpToken?: (key: string, capacity: number) => Promise<boolean>;
};

async function defaultGhlEmail(input: {
  email: string;
  displayName: string;
  phone: string | null;
  code: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const contact = await upsertInternalStaffContact({
    email: input.email,
    displayName: input.displayName,
    phone: input.phone,
  });
  if (!contact.ok) return { ok: false, error: "GHL contact unavailable" };
  const sent = await sendStaffOtpViaGhl({
    contactId: contact.contactId,
    email: input.email,
    displayName: input.displayName,
    code: input.code,
    channel: "Email",
    phone: input.phone,
  });
  return sent.ok ? { ok: true } : { ok: false, error: "GHL delivery failed" };
}

function ipTokenTaker(db: ReturnType<typeof getDb>) {
  return async (key: string, capacity: number): Promise<boolean> => {
    try {
      const { taken } = await takeToken(db as unknown as BucketDb, key, {
        capacity,
        ratePerSec: capacity / (STANDALONE_OTP_WINDOW_MS / 1000),
      });
      return taken;
    } catch {
      // Fail closed: no limiter, no code.
      return false;
    }
  };
}

export type StandaloneOtpRequestOutcome =
  | "sent"
  | "disabled"
  | "not_configured"
  | "bad_email"
  | "ip_limited"
  | "email_limited"
  | "not_on_roster"
  | "delivery_failed"
  /** 0095 columns missing (code deployed before the migration). Logged as an error. */
  | "schema_pending";

/**
 * Issue a standalone e-mail code. The HTTP answer is the same generic 200 for every outcome
 * except `disabled` (404) and `not_configured` (503), so the route never reveals roster
 * membership, limits or delivery state.
 */
export async function requestStandaloneStaffOtp(
  input: { email: string; ip: string },
  deps: StandaloneOtpDeps = {},
): Promise<{ outcome: StandaloneOtpRequestOutcome; provider?: "resend" | "ghl" }> {
  const env = deps.env ?? process.env;
  if (!isStandaloneEmailOtpEnabled(env)) return { outcome: "disabled" };
  const keys = resolveStandaloneOtpKeys(env);
  if (!keys) return { outcome: "not_configured" };
  const email = normalizeStaffEmail(input.email);
  if (!email) return { outcome: "bad_email" };

  const db = deps.db ?? getDb();
  const now = (deps.now ?? (() => new Date()))();
  const takeIp = deps.takeIpToken ?? ipTokenTaker(db);
  const ipHmac = standaloneOtpIpHmac(keys, input.ip);
  if (!(await takeIp(`otp:req-ip:${ipHmac.slice(0, 32)}`, STANDALONE_OTP_MAX_PER_IP))) {
    logStructured("warn", "staff-otp-standalone-ip-limited", { ipRef: ipHmac.slice(0, 8) });
    return { outcome: "ip_limited" };
  }

  const staff = await findStaffByEmail(email);
  const emailRef = hmacHex(keys.emailKey, email).slice(0, 8);
  if (!staff || !staff.is_active) {
    logStructured("info", "staff-otp-standalone-unknown", { emailRef });
    return { outcome: "not_on_roster" };
  }

  const since = new Date(now.getTime() - STANDALONE_OTP_WINDOW_MS);
  const [recent] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(hub_staff_otp_challenges)
    .where(
      and(
        eq(hub_staff_otp_challenges.staff_id, staff.id),
        gte(hub_staff_otp_challenges.created_at, since),
      ),
    );
  if (Number(recent?.n ?? 0) >= STANDALONE_OTP_MAX_PER_EMAIL) {
    logStructured("warn", "staff-otp-standalone-email-limited", { emailRef });
    return { outcome: "email_limited" };
  }

  const code = generateStaffOtpCode();
  let challenge: { id: string } | undefined;
  try {
    [challenge] = await db
      .insert(hub_staff_otp_challenges)
      .values({
        staff_id: staff.id,
        code_sha256: standaloneOtpDigest(keys, email, code),
        code_digest_alg: "hkdf-hmac-sha256",
        channel: "Email",
        expires_at: staffOtpExpiresAt(now.getTime()),
        attempts: 0,
        request_ip_hmac: ipHmac,
      })
      .returning({ id: hub_staff_otp_challenges.id });
  } catch (error) {
    if (!isUndefinedColumnError(error)) throw error;
    // Still the generic 200 at the route: a roster-only 503 would leak membership.
    logStructured("error", "staff-otp-standalone-pre-0095", { emailRef });
    return { outcome: "schema_pending" };
  }
  if (!challenge) return { outcome: "delivery_failed" };

  const body = buildStaffOtpEmailBody({ displayName: staff.display_name, code });
  let provider: "resend" | "ghl" | null = null;
  const providerMode = resolveStandaloneOtpProviderMode(env);
  const resend =
    providerMode === "ghl"
      ? null
      : deps.resend === undefined
        ? createResendStaffOtpMailer(env)
        : deps.resend;
  if (resend) {
    const sent = await resend({ to: staff.email, subject: body.subject, html: body.html, text: body.text });
    if (sent.ok) provider = "resend";
    else logStructured("warn", "staff-otp-standalone-resend-failed", { emailRef, error: sent.error });
  }
  if (!provider && providerMode !== "resend") {
    const sent = await (deps.ghlEmail ?? defaultGhlEmail)({
      email: staff.email,
      displayName: staff.display_name,
      phone: staff.phone,
      code,
    });
    if (sent.ok) provider = "ghl";
    else logStructured("warn", "staff-otp-standalone-ghl-failed", { emailRef, error: sent.error });
  }

  if (!provider) {
    // Void the undeliverable challenge so it cannot be guessed against.
    await db
      .update(hub_staff_otp_challenges)
      .set({ consumed_at: now })
      .where(eq(hub_staff_otp_challenges.id, challenge.id));
    return { outcome: "delivery_failed" };
  }
  await db
    .update(hub_staff_otp_challenges)
    .set({ delivery_provider: provider })
    .where(eq(hub_staff_otp_challenges.id, challenge.id));
  logStructured("info", "staff-otp-standalone-sent", { emailRef, provider });
  return { outcome: "sent", provider };
}

export type StandaloneOtpVerifyResult =
  | { ok: true; claims: StaffSessionClaims; cookieValue: string }
  | { ok: false; status: 400 | 401 | 404 | 429 | 503; error: string };

export async function verifyStandaloneStaffOtp(
  input: { email: string; code: string; ip: string },
  deps: StandaloneOtpDeps = {},
): Promise<StandaloneOtpVerifyResult> {
  const env = deps.env ?? process.env;
  if (!isStandaloneEmailOtpEnabled(env)) return { ok: false, status: 404, error: "Not found." };
  const keys = resolveStandaloneOtpKeys(env);
  if (!keys) return { ok: false, status: 503, error: "Staff sign-in is not configured." };
  const email = normalizeStaffEmail(input.email);
  const code = (input.code ?? "").trim();
  if (!email || !/^\d{6}$/.test(code)) {
    return { ok: false, status: 400, error: "Email and 6-digit code are required." };
  }

  const db = deps.db ?? getDb();
  const now = (deps.now ?? (() => new Date()))();
  const takeIp = deps.takeIpToken ?? ipTokenTaker(db);
  const ipHmac = standaloneOtpIpHmac(keys, input.ip);
  if (!(await takeIp(`otp:verify-ip:${ipHmac.slice(0, 32)}`, STANDALONE_OTP_MAX_VERIFY_PER_IP))) {
    return { ok: false, status: 429, error: "Too many attempts. Wait 15 minutes and try again." };
  }

  const bad = { ok: false, status: 401, error: STANDALONE_OTP_BAD_CODE_MESSAGE } as const;
  const staff = await findStaffByEmail(email);
  if (!staff || !staff.is_active) return bad;

  let challenge:
    | { id: string; code_sha256: string; expires_at: Date; attempts: number }
    | undefined;
  try {
    [challenge] = await db
      .select({
        id: hub_staff_otp_challenges.id,
        code_sha256: hub_staff_otp_challenges.code_sha256,
        expires_at: hub_staff_otp_challenges.expires_at,
        attempts: hub_staff_otp_challenges.attempts,
      })
      .from(hub_staff_otp_challenges)
      .where(
        and(
          eq(hub_staff_otp_challenges.staff_id, staff.id),
          eq(hub_staff_otp_challenges.code_digest_alg, "hkdf-hmac-sha256"),
          isNull(hub_staff_otp_challenges.consumed_at),
        ),
      )
      .orderBy(desc(hub_staff_otp_challenges.created_at))
      .limit(1);
  } catch (error) {
    if (!isUndefinedColumnError(error)) throw error;
    logStructured("error", "staff-otp-standalone-pre-0095", {});
    return { ok: false, status: 503, error: "Staff sign-in is not configured." };
  }
  if (!challenge || isStaffOtpExpired(challenge.expires_at, now)) return bad;
  if (challenge.attempts >= STAFF_OTP_MAX_ATTEMPTS) {
    return { ok: false, status: 429, error: "Too many attempts. Request a new code." };
  }

  if (!standaloneOtpDigestMatches(keys, email, code, challenge.code_sha256)) {
    // Atomic, capped bump: parallel wrong guesses cannot lose increments, and the 0086
    // CHECK (attempts 0..5) can never be tripped into a 500.
    await db
      .update(hub_staff_otp_challenges)
      .set({
        attempts: sql`least(${hub_staff_otp_challenges.attempts} + 1, ${STAFF_OTP_MAX_ATTEMPTS})`,
      })
      .where(eq(hub_staff_otp_challenges.id, challenge.id));
    return bad;
  }

  // Single use: only the request that flips consumed_at from null wins a race.
  const [consumed] = await db
    .update(hub_staff_otp_challenges)
    .set({ consumed_at: now, attempts: challenge.attempts + 1 })
    .where(
      and(eq(hub_staff_otp_challenges.id, challenge.id), isNull(hub_staff_otp_challenges.consumed_at)),
    )
    .returning({ id: hub_staff_otp_challenges.id });
  if (!consumed) return bad;

  return mintSessionForStaff(staff);
}

/** `ccpatio_m_session`: first-party, so SameSite=Lax (not the iframe CHIPS cookie). */
export function applyStandaloneStaffSessionCookie(response: Response, cookieValue: string): void {
  const opts = staffSessionCookieOptions();
  response.headers.append(
    "Set-Cookie",
    [
      `${STANDALONE_STAFF_SESSION_COOKIE}=${encodeURIComponent(cookieValue)}`,
      "HttpOnly",
      "Secure",
      "SameSite=Lax",
      "Path=/",
      `Max-Age=${opts.maxAge}`,
    ].join("; "),
  );
}

/** Clears the first-party standalone session cookie. */
export function clearStandaloneStaffSessionCookie(response: Response): void {
  response.headers.append(
    "Set-Cookie",
    [
      `${STANDALONE_STAFF_SESSION_COOKIE}=`,
      "HttpOnly",
      "Secure",
      "SameSite=Lax",
      "Path=/",
      "Max-Age=0",
    ].join("; "),
  );
}

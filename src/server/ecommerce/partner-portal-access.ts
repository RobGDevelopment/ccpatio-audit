/**
 * Certified Partner Access Policy + Signed Check-In Gate for `/partner/primeview-handoff`.
 * Policy is persisted in `vendor_credentials` (`service_name = 'partner_portal_policy'`)
 * with `updated_by = null` (since `updated_by` is a UUID FK to `user_roles.id`).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  deriveDomainSeparatedHex,
  firstNonEmpty,
  SECRET_DOMAIN_PARTNER_CHECKIN,
} from "@/lib/secret-domains";
import { getDb } from "@/server/db/client";
import { vendor_credentials } from "@/server/db/schema";
import {
  ECOMMERCE_PORTAL_OPERATOR_EMAILS,
  ECOMMERCE_PORTAL_SUPERADMIN_EMAILS,
  isTrustedLivePushOperatorEmail,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import { isStorefrontPartnerEmail } from "@/lib/launchpad-rbac";

export const PARTNER_POLICY_SERVICE_NAME = "partner_portal_policy";
export const PARTNER_CHECKIN_COOKIE = "ccpatio-partner-checkin";
export const PARTNER_CHECKIN_TTL_SEC = 60 * 60 * 24 * 14; // 14 days

export type PartnerPortalPolicy = {
  enabled: boolean;
  allowedDomains: string[];
  allowedEmails: string[];
  updatedAt: string;
  updatedByEmail: string | null;
};

export const DEFAULT_PARTNER_PORTAL_POLICY: PartnerPortalPolicy = {
  enabled: true,
  allowedDomains: ["primeview.com", "ccpatio.com"],
  allowedEmails: [],
  updatedAt: "",
  updatedByEmail: null,
};

/**
 * External partner domains whose staff may always use the self-asserted
 * `/partner/primeview-handoff` check-in (with a valid handoff token). Identities
 * minted this way are strictly `partner_ecommerce`-scoped — see
 * `isPartnerSession` — so a SuperAdmin-roster address on these domains can
 * check in but never elevates through the handoff.
 */
export const PARTNER_HANDOFF_DOMAINS = ["primeview.com"] as const;

export function isPartnerHandoffDomainEmail(
  email: string | null | undefined,
): boolean {
  const clean = (email ?? "").trim().toLowerCase();
  const at = clean.lastIndexOf("@");
  if (at <= 0) return false;
  const domain = clean.slice(at + 1);
  return PARTNER_HANDOFF_DOMAINS.includes(
    domain as (typeof PARTNER_HANDOFF_DOMAINS)[number],
  );
}

let policyOverrideForTest: PartnerPortalPolicy | null = null;

export function setPartnerPortalPolicyOverrideForTest(
  policy: PartnerPortalPolicy | null,
): void {
  policyOverrideForTest = policy ? { ...policy } : null;
}

/**
 * Partner sessions are staging-only for live Woo pushes by default.
 *
 * Explicit `partner_ecommerce` role/token claims stay partner-scoped for
 * unknown emails (forged handoffs must not elevate). SuperAdmin allowlist
 * emails (including mia@ccpatio.com) elevate even when the GHL embed arrives
 * with `ghl_role === "partner_ecommerce"` so Mia never hits a 403.
 *
 * John's trusted aliases intentionally remain Partner for route ringfences.
 * Live (Production) pushes are gated separately by the live-push allowlist
 * (`isLiveCatalogPushAllowed` in `live-push-trust.ts`), not by clearing partner
 * scope here.
 */
export function isPartnerSession(
  session: { email?: string | null; ghl_role?: string | null } | null | undefined,
): boolean {
  if (!session?.email) return false;
  const email = session.email.trim().toLowerCase();
  if (session.ghl_role === "SuperAdmin") return false;
  // An explicit partner role claim on a partner-handoff-domain email ALWAYS
  // stays partner-scoped, even for SuperAdmin-roster emails: a self-asserted
  // yardi@primeview.com handoff check-in must never elevate. (Mia's GHL
  // partner_ecommerce embed is @ccpatio.com and keeps its exemption below.)
  if (
    session.ghl_role === "partner_ecommerce" &&
    isPartnerHandoffDomainEmail(email)
  ) {
    return true;
  }
  if (
    ECOMMERCE_PORTAL_SUPERADMIN_EMAILS.includes(
      email as (typeof ECOMMERCE_PORTAL_SUPERADMIN_EMAILS)[number],
    )
  ) {
    return false;
  }
  // Mia must never hit a 403 in the GHL partner_ecommerce embed.
  if (email === "mia@ccpatio.com") return false;
  // Unknown emails with an explicit partner role claim stay partner-scoped.
  if (session.ghl_role === "partner_ecommerce") return true;
  if (isStorefrontPartnerEmail(email)) return true;
  if (email === "ghl-embed@ccpatio.com" || email.endsWith("@ccpatio.com")) {
    return false;
  }
  return true;
}

/**
 * Trusted-roster classification for a session: on `ECOMMERCE_TRUSTED_LIVE_PUSH_EMAILS`
 * and not a self-asserted handoff claim. It does not by itself grant a live (Production)
 * push; that is the stricter live-push allowlist in `live-push-trust.ts`.
 *
 * Uniform rule: ANY `partner_ecommerce` claim on a partner-handoff-domain email
 * (yardi@, johns@, johnsamuel@primeview.com, …) is a self-asserted handoff
 * identity and is NEVER trusted — staging only.
 * Real Hub logins resolve first in `getPimSession` with their DB role (no
 * partner claim); Mia's @ccpatio.com GHL embed is unaffected.
 */
export function isTrustedLivePushSession(
  session: { email?: string | null; ghl_role?: string | null } | null | undefined,
): boolean {
  const email = (session?.email ?? "").trim().toLowerCase();
  if (!email || !isTrustedLivePushOperatorEmail(email)) return false;
  if (
    session?.ghl_role === "partner_ecommerce" &&
    isPartnerHandoffDomainEmail(email)
  ) {
    return false;
  }
  return true;
}

/**
 * Self-asserted handoff check-in must never mint tokens for internal staff /
 * SuperAdmin / @ccpatio.com principals. Treat check-in email as an audit label
 * scoped strictly to the partner role.
 */
export function isReservedInternalEmailForPartnerHandoff(
  email: string | null | undefined,
): boolean {
  const clean = (email ?? "").trim().toLowerCase();
  if (!clean || !clean.includes("@")) return true;
  // Partner-domain staff (incl. SuperAdmin-roster yardi@primeview.com) may
  // always check in; the minted identity is partner-scoped and cannot elevate.
  if (isPartnerHandoffDomainEmail(clean)) return false;
  if (
    ECOMMERCE_PORTAL_SUPERADMIN_EMAILS.includes(
      clean as (typeof ECOMMERCE_PORTAL_SUPERADMIN_EMAILS)[number],
    )
  ) {
    return true;
  }
  if (
    ECOMMERCE_PORTAL_OPERATOR_EMAILS.includes(
      clean as (typeof ECOMMERCE_PORTAL_OPERATOR_EMAILS)[number],
    )
  ) {
    return true;
  }
  if (clean === "ghl-embed@ccpatio.com" || clean.endsWith("@ccpatio.com")) {
    return true;
  }
  return false;
}

export function redactListingForPartner<
  T extends {
    baseCost: string | null;
    cost: string | null;
    thirdParty: {
      vendorName: string | null;
      vendorSku: string | null;
      wholesaleCost: string | null;
    } | null;
  },
>(listing: T): T {
  return {
    ...listing,
    baseCost: null,
    cost: null,
    thirdParty: listing.thirdParty
      ? {
          vendorName: null,
          vendorSku: null,
          wholesaleCost: null,
        }
      : null,
  };
}

export function normalizeDomainList(input: string[] | string): string[] {
  const parts = Array.isArray(input) ? input : String(input ?? "").split(/[\s,;]+/);
  const out = new Set<string>();
  for (const part of parts) {
    const clean = part.trim().toLowerCase().replace(/^@+/, "");
    if (!clean || !clean.includes(".") || /[\s/<>"']/.test(clean)) continue;
    out.add(clean);
  }
  return [...out];
}

export function normalizeEmailList(input: string[] | string): string[] {
  const parts = Array.isArray(input) ? input : String(input ?? "").split(/[\s,;]+/);
  const out = new Set<string>();
  for (const part of parts) {
    const clean = part.trim().toLowerCase();
    if (!clean || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) continue;
    out.add(clean);
  }
  return [...out];
}

export function isEmailAllowedByPartnerPolicy(
  email: string | null | undefined,
  policy: Pick<PartnerPortalPolicy, "allowedDomains" | "allowedEmails">,
): boolean {
  const clean = (email ?? "").trim().toLowerCase();
  if (!clean || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return false;
  const [, domain = ""] = clean.split("@");
  const allowedEmails = normalizeEmailList(policy.allowedEmails);
  if (allowedEmails.includes(clean)) return true;
  const allowedDomains = normalizeDomainList(policy.allowedDomains);
  return allowedDomains.includes(domain.toLowerCase());
}

function parsePolicyJson(raw: string | null | undefined): PartnerPortalPolicy {
  if (!raw?.trim()) return { ...DEFAULT_PARTNER_PORTAL_POLICY };
  try {
    const parsed = JSON.parse(raw) as Partial<PartnerPortalPolicy>;
    return {
      enabled: parsed.enabled !== false,
      allowedDomains:
        Array.isArray(parsed.allowedDomains) && parsed.allowedDomains.length > 0
          ? normalizeDomainList(parsed.allowedDomains)
          : [...DEFAULT_PARTNER_PORTAL_POLICY.allowedDomains],
      allowedEmails: Array.isArray(parsed.allowedEmails)
        ? normalizeEmailList(parsed.allowedEmails)
        : [],
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
      updatedByEmail:
        typeof parsed.updatedByEmail === "string" ? parsed.updatedByEmail : null,
    };
  } catch {
    // Fail-closed if stored policy JSON is corrupted.
    return { ...DEFAULT_PARTNER_PORTAL_POLICY, enabled: false };
  }
}

export async function loadPartnerPortalPolicy(opts?: {
  forceDb?: boolean;
}): Promise<PartnerPortalPolicy> {
  if (policyOverrideForTest !== null) {
    return { ...policyOverrideForTest };
  }
  if (
    !opts?.forceDb &&
    (!process.env.POSTGRES_URL?.trim() ||
      (process.env.VITEST === "true" && process.env.RUN_DB_TESTS !== "1"))
  ) {
    return { ...DEFAULT_PARTNER_PORTAL_POLICY };
  }
  try {
    const db = getDb();
    const [row] = await db
      .select({ encrypted_token: vendor_credentials.encrypted_token })
      .from(vendor_credentials)
      .where(eq(vendor_credentials.service_name, PARTNER_POLICY_SERVICE_NAME))
      .limit(1);
    return parsePolicyJson(row?.encrypted_token);
  } catch {
    // Fail-closed on DB errors so the Partner Link kill-switch can never fail open.
    return { ...DEFAULT_PARTNER_PORTAL_POLICY, enabled: false };
  }
}

export async function savePartnerPortalPolicy(input: {
  enabled: boolean;
  allowedDomains: string[] | string;
  allowedEmails: string[] | string;
  updatedByEmail?: string | null;
}): Promise<{ before: PartnerPortalPolicy; after: PartnerPortalPolicy }> {
  const before = await loadPartnerPortalPolicy();
  const after: PartnerPortalPolicy = {
    enabled: Boolean(input.enabled),
    allowedDomains: normalizeDomainList(input.allowedDomains),
    allowedEmails: normalizeEmailList(input.allowedEmails),
    updatedAt: new Date().toISOString(),
    updatedByEmail: input.updatedByEmail?.trim().toLowerCase() || null,
  };
  if (after.allowedDomains.length === 0 && after.allowedEmails.length === 0) {
    after.allowedDomains = [...DEFAULT_PARTNER_PORTAL_POLICY.allowedDomains];
  }
  const db = getDb();
  const payload = JSON.stringify(after);
  // updated_by is a nullable UUID FK to user_roles.id — NEVER write an email string into updated_by.
  await db
    .insert(vendor_credentials)
    .values({
      service_name: PARTNER_POLICY_SERVICE_NAME,
      encrypted_token: payload,
      updated_by: null,
    })
    .onConflictDoUpdate({
      target: vendor_credentials.service_name,
      set: {
        encrypted_token: payload,
        updated_by: null,
        updated_at: new Date(),
      },
    });
  return { before, after };
}

/**
 * Prefer PARTNER_CHECKIN_SECRET / PIM_SESSION_SECRET. Never reuse the raw
 * GHL URL embed key — derive a domain-separated subkey only as rotation fallback.
 */
export function resolvePartnerCheckInSecret(
  env: NodeJS.Dict<string> = process.env,
): string {
  const dedicated = firstNonEmpty(
    env.PARTNER_CHECKIN_SECRET,
    env.PIM_SESSION_SECRET,
  );
  if (dedicated) return dedicated;
  const pimMaster = firstNonEmpty(env.PIM_SESSION_SECRET);
  if (pimMaster) {
    return deriveDomainSeparatedHex(pimMaster, SECRET_DOMAIN_PARTNER_CHECKIN);
  }
  // Rotation read-fallback: HKDF from embed secret (never the raw key itself).
  const embed = firstNonEmpty(env.GHL_EMBED_SECRET);
  if (embed) {
    return deriveDomainSeparatedHex(embed, SECRET_DOMAIN_PARTNER_CHECKIN);
  }
  return "";
}

/** Secrets accepted while verifying check-in cookies during key rotation. */
export function resolvePartnerCheckInVerifySecrets(
  env: NodeJS.Dict<string> = process.env,
): string[] {
  const secrets: string[] = [];
  const push = (value: string) => {
    if (value && !secrets.includes(value)) secrets.push(value);
  };
  push(firstNonEmpty(env.PARTNER_CHECKIN_SECRET));
  push(firstNonEmpty(env.PIM_SESSION_SECRET));
  const embed = firstNonEmpty(env.GHL_EMBED_SECRET);
  if (embed) {
    push(deriveDomainSeparatedHex(embed, SECRET_DOMAIN_PARTNER_CHECKIN));
    // Legacy pre-domain-separation cookies signed with the raw embed secret.
    push(embed);
  }
  push(firstNonEmpty(env.PRIMEVIEW_HANDOFF_TOKEN));
  return secrets;
}

export type PartnerCheckInClaims = {
  email: string;
  name: string;
  iat: number;
  exp: number;
};

function signHmacHex(secret: string, data: string): string {
  return createHmac("sha256", secret).update(data).digest("hex");
}

function safeEqualHex(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

export function signPartnerCheckInCookie(
  identity: { email: string; name: string },
  secret: string = resolvePartnerCheckInSecret(),
  nowSec: number = Math.floor(Date.now() / 1000),
): string {
  if (!secret) {
    throw new Error("Partner check-in signing secret is not configured.");
  }
  const email = identity.email.trim().toLowerCase();
  if (isReservedInternalEmailForPartnerHandoff(email)) {
    throw new Error(
      "Reserved internal / SuperAdmin emails cannot be minted via partner check-in.",
    );
  }
  const claims: PartnerCheckInClaims = {
    email,
    name: identity.name.trim(),
    iat: nowSec,
    exp: nowSec + PARTNER_CHECKIN_TTL_SEC,
  };
  const body = Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
  const sig = signHmacHex(secret, `v1.${body}`);
  return `v1.${body}.${sig}`;
}

export function verifyPartnerCheckInCookie(
  raw: string | null | undefined,
  secret: string | string[] = resolvePartnerCheckInVerifySecrets(),
  nowSec: number = Math.floor(Date.now() / 1000),
): PartnerCheckInClaims | null {
  if (!raw) return null;
  const secrets = Array.isArray(secret) ? secret : [secret];
  const parts = raw.trim().split(".");
  if (parts.length !== 3) return null;
  const [ver, body, sig] = parts;
  if (ver !== "v1" || !body || !sig) return null;
  let matched = false;
  for (const candidate of secrets) {
    if (!candidate) continue;
    const expected = signHmacHex(candidate, `v1.${body}`);
    if (safeEqualHex(expected, sig)) {
      matched = true;
      break;
    }
  }
  if (!matched) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(body, "base64url").toString("utf8"),
    ) as Partial<PartnerCheckInClaims>;
    if (
      typeof parsed.email !== "string" ||
      !parsed.email.includes("@") ||
      typeof parsed.name !== "string" ||
      !parsed.name.trim() ||
      typeof parsed.exp !== "number" ||
      typeof parsed.iat !== "number" ||
      !Number.isFinite(parsed.exp) ||
      parsed.exp < nowSec
    ) {
      return null;
    }
    const email = parsed.email.trim().toLowerCase();
    // Refuse reserved internal principals even if a legacy cookie still verifies.
    if (isReservedInternalEmailForPartnerHandoff(email)) return null;
    return {
      email,
      name: parsed.name.trim(),
      iat: parsed.iat,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

export function partnerCheckInCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: PARTNER_CHECKIN_TTL_SEC,
  };
}

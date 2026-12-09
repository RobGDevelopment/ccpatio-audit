/**
 * Certified Partner Access Policy + Signed Check-In Gate for `/partner/primeview-handoff`.
 * Policy is persisted in `vendor_credentials` (`service_name = 'partner_portal_policy'`)
 * with `updated_by = null` (since `updated_by` is a UUID FK to `user_roles.id`).
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { vendor_credentials } from "@/server/db/schema";
import { ECOMMERCE_PORTAL_SUPERADMIN_EMAILS } from "@/server/ecommerce/ecommerce-32-finish-roster";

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

let policyOverrideForTest: PartnerPortalPolicy | null = null;

export function setPartnerPortalPolicyOverrideForTest(
  policy: PartnerPortalPolicy | null,
): void {
  policyOverrideForTest = policy ? { ...policy } : null;
}

/**
 * Partner sessions are staging-only for live Woo pushes by default.
 * SuperAdmin role OR ECOMMERCE_PORTAL_SUPERADMIN_EMAILS (Yardi included) are
 * never partners. John's storefront-partner aliases remain partners for route
 * ringfences, but pushSkuToWoo grants them live www via
 * isTrustedLivePushOperatorEmail.
 */
export function isPartnerSession(
  session: { email?: string | null; ghl_role?: string | null } | null | undefined,
): boolean {
  if (!session?.email) return false;
  const email = session.email.trim().toLowerCase();
  if (
    session.ghl_role === "SuperAdmin" ||
    ECOMMERCE_PORTAL_SUPERADMIN_EMAILS.includes(
      email as (typeof ECOMMERCE_PORTAL_SUPERADMIN_EMAILS)[number],
    )
  ) {
    return false;
  }
  if (session.ghl_role === "partner_ecommerce") return true;
  if (email === "ghl-embed@ccpatio.com" || email.endsWith("@ccpatio.com")) {
    return false;
  }
  return true;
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

export function resolvePartnerCheckInSecret(
  env: NodeJS.Dict<string> = process.env,
): string {
  return (
    (env.PARTNER_CHECKIN_SECRET || "").trim() ||
    (env.GHL_EMBED_SECRET || "").trim() ||
    (env.PRIMEVIEW_HANDOFF_TOKEN || "").trim() ||
    (env.SUPABASE_SERVICE_ROLE_KEY || "").trim() ||
    ""
  );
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
  const claims: PartnerCheckInClaims = {
    email: identity.email.trim().toLowerCase(),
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
  secret: string = resolvePartnerCheckInSecret(),
  nowSec: number = Math.floor(Date.now() / 1000),
): PartnerCheckInClaims | null {
  if (!raw || !secret) return null;
  const parts = raw.trim().split(".");
  if (parts.length !== 3) return null;
  const [ver, body, sig] = parts;
  if (ver !== "v1" || !body || !sig) return null;
  const expected = signHmacHex(secret, `v1.${body}`);
  if (!safeEqualHex(expected, sig)) return null;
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
    return {
      email: parsed.email.trim().toLowerCase(),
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

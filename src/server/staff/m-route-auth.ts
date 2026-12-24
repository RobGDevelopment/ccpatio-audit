/**
 * Phase 2 `/m` Layer 2 auth (docs/plans/FINAL_VERIFIED_BUILD_PLAN.md §2.5).
 *
 * The proxy (Layer 1) checks the HMAC + expiry and turns every external partner away with a
 * 403. Every `/m` page and `/api/m/*` handler calls `requireMobileStaff()` as well. It repeats
 * the partner check BEFORE any roster lookup (external partners are never on the staff roster,
 * so checking the roster first would wrongly send them to sign-in), then re-checks the roster
 * `is_active` + email (`resolveVerifiedStaffFromRequestContext`), so a revoked staff member
 * loses access on the next request even with a valid 30-day token.
 */
import { cookies, headers } from "next/headers";
import { EMBED_TOKEN_HEADER, verifyEmbedSessionToken } from "@/lib/embed-auth";
import { isPartnerPrincipalForInternalRoutes } from "@/lib/internal-route-guard";
import { canApproveCatalogProducts } from "@/server/ecommerce/ecommerce-32-finish-roster";
import { STAFF_TOKEN_HEADER, type HubStaffRole } from "@/server/staff/roles";
import { STAFF_SESSION_COOKIE, verifyStaffSessionCookie } from "@/server/staff/session-cookie";
import {
  resolveVerifiedStaffFromRequestContext,
  STANDALONE_STAFF_SESSION_COOKIE,
} from "@/server/staff/staff-auth";

export interface MobileStaffPrincipal {
  staffId: string;
  email: string;
  displayName: string;
  /** "exec_admin" | "cad_studio" | "showroom_cs" (roles.ts:5). */
  role: HubStaffRole;
  /** `canApproveCatalogProducts` on the VERIFIED identity. */
  canApproveCatalog: boolean;
}

export type MobileAuthResult =
  | { ok: true; staff: MobileStaffPrincipal }
  | { ok: false; status: 401; reason: "unauthenticated" | "staff_revoked" }
  | { ok: false; status: 403; reason: "partner_isolated" };

export type MobileAuthDeps = {
  /** Signed tokens found on the request (header, first-party cookie, CHIPS cookie). */
  readTokens?: () => Promise<string[]>;
  /** True when the request carries a verified, non-staff partner session (GHL embed token). */
  hasPartnerSession?: () => Promise<boolean>;
  verifyToken?: typeof verifyStaffSessionCookie;
  resolveVerified?: typeof resolveVerifiedStaffFromRequestContext;
};

async function readRequestTokens(): Promise<string[]> {
  const out: string[] = [];
  const push = (value: string | null | undefined) => {
    const clean = value?.trim();
    if (clean && !out.includes(clean)) out.push(clean);
  };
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
  return out;
}

/** Verified GHL embed / Partner Portal session whose identity is an external partner. */
async function readPartnerSession(): Promise<boolean> {
  let token: string | null = null;
  try {
    token = (await headers()).get(EMBED_TOKEN_HEADER)?.trim() || null;
  } catch {
    // outside a request scope
  }
  if (!token) {
    try {
      token = (await cookies()).get(EMBED_TOKEN_HEADER)?.value?.trim() || null;
    } catch {
      // outside a request scope
    }
  }
  if (!token) return false;
  const claims = await verifyEmbedSessionToken(token).catch(() => null);
  return Boolean(claims && isPartnerPrincipalForInternalRoutes({ email: claims.email, ghl_role: claims.role }));
}

/** True for an external partner identity. Partners never use `/m`. */
export function isMobilePartnerEmail(email: string | null | undefined): boolean {
  return isPartnerPrincipalForInternalRoutes({ email });
}

/** Pure: the principal view of verified (internal staff) claims. */
export function toMobileStaffPrincipal(claims: {
  staffId: string;
  email: string;
  displayName: string;
  role: HubStaffRole;
}): MobileStaffPrincipal {
  return {
    staffId: claims.staffId,
    email: claims.email,
    displayName: claims.displayName,
    role: claims.role,
    canApproveCatalog: canApproveCatalogProducts({
      email: claims.email,
      role: null,
      embedSession: false,
      partnerSession: false,
    }),
  };
}

/**
 * Verified `/m` staff, in the same order as the proxy:
 * - 403 `partner_isolated` for any external partner (a partner staff token, or no staff token
 *   plus a verified partner embed session). Decided before the roster, so it never becomes a
 *   sign-in bounce.
 * - 401 `unauthenticated` when no signed, unexpired staff token is present.
 * - 401 `staff_revoked` when the token is valid but the roster row is inactive or its email changed.
 *
 * `pathname` is kept for audit/log context; there is no per-path partner carve-out.
 */
export async function requireMobileStaff(
  pathname: string,
  opts: { explicitToken?: string | null } = {},
  deps: MobileAuthDeps = {},
): Promise<MobileAuthResult> {
  const verify = deps.verifyToken ?? verifyStaffSessionCookie;
  const tokens = [
    ...(opts.explicitToken?.trim() ? [opts.explicitToken.trim()] : []),
    ...(await (deps.readTokens ?? readRequestTokens)()),
  ];
  void pathname;
  let signed: Awaited<ReturnType<typeof verifyStaffSessionCookie>> = null;
  for (const token of tokens) {
    signed = await verify(token);
    if (signed) break;
  }
  if (signed && isMobilePartnerEmail(signed.email)) {
    return { ok: false, status: 403, reason: "partner_isolated" };
  }
  if (!signed) {
    if (await (deps.hasPartnerSession ?? readPartnerSession)()) {
      return { ok: false, status: 403, reason: "partner_isolated" };
    }
    return { ok: false, status: 401, reason: "unauthenticated" };
  }

  const claims = await (deps.resolveVerified ?? resolveVerifiedStaffFromRequestContext)(
    opts.explicitToken ?? null,
  );
  if (!claims) return { ok: false, status: 401, reason: "staff_revoked" };

  if (isMobilePartnerEmail(claims.email)) return { ok: false, status: 403, reason: "partner_isolated" };
  return { ok: true, staff: toMobileStaffPrincipal(claims) };
}

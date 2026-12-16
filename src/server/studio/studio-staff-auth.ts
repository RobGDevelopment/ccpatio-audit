/**
 * Phase 0 P0.2 — staff auth for Approval Studio, Liz Vision and 3D commit routes.
 *
 * These Route Handlers live outside the proxy's protected prefixes, so each one
 * authenticates itself. Accepted principals, strongest first:
 *   1. Hub Staff OTP session (`ccpatio_staff_session` cookie): always a named person.
 *   2. getPimSession(): Supabase user (DB role), e2e god-mode, or an embed token the
 *      PIM resolver already accepts.
 *   3. A signed embed session token: `x-ccpatio-embed-token` header, `?embedToken=`,
 *      or the mirrored non-httpOnly cookie of the same name. Tokens carry an email
 *      only when minted from a real Hub session (master-catalog-embed-auth), so a
 *      token email is a named identity.
 *   4. The `ccpatio-embed-auth` cookie: the synthetic `ghl-embed@ccpatio.com` principal.
 *
 * Partners are always 403. When `requireNamedIdentity` is true the synthetic principal
 * is refused with 403 `named_identity_required` (same rule as /api/sentinel/accept).
 */
import { NextResponse } from "next/server";
import {
  EMBED_AUTH_COOKIE,
  EMBED_TOKEN_HEADER,
  embedCookieIsValid,
  getEmbedSessionVerifySecrets,
  verifyEmbedSessionToken,
} from "@/lib/embed-auth";
import { isAuthorizedPortalOperatorSession } from "@/lib/internal-route-guard";
import {
  GHL_EMBED_PRINCIPAL_EMAIL,
  getPimSession,
  sessionFromEmbedClaims,
  type PimSession,
} from "@/lib/pim-audit";
import { isPartnerSession } from "@/server/ecommerce/partner-portal-access";
import { resolveStaffSessionFromRequest } from "@/server/staff/staff-auth";

export type StudioActorSource = "staff_otp" | "pim_session" | "embed_token" | "embed_cookie";

export type StudioActor = {
  email: string;
  label: string;
  source: StudioActorSource;
  /** False only for the synthetic GHL iframe principal. */
  named: boolean;
};

export type StudioAuthFailure = {
  ok: false;
  status: 401 | 403;
  error: "unauthenticated" | "partner_forbidden" | "staff_only" | "named_identity_required";
};

export type StudioAuthResult = { ok: true; actor: StudioActor } | StudioAuthFailure;

function readCookie(request: Request, name: string): string | undefined {
  const header = request.headers.get("cookie");
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() !== name) continue;
    const raw = part.slice(idx + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return undefined;
}

async function resolveTokenSession(
  request: Request,
): Promise<{ session: PimSession; source: StudioActorSource } | null> {
  const secrets = getEmbedSessionVerifySecrets();
  if (!secrets.length) return null;
  let queryToken: string | null = null;
  try {
    queryToken = new URL(request.url).searchParams.get("embedToken");
  } catch {
    queryToken = null;
  }
  const candidates = [
    request.headers.get(EMBED_TOKEN_HEADER),
    queryToken,
    readCookie(request, EMBED_TOKEN_HEADER) ?? null,
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const claims = await verifyEmbedSessionToken(candidate, secrets);
    if (claims) return { session: sessionFromEmbedClaims(claims), source: "embed_token" };
  }
  if (await embedCookieIsValid(readCookie(request, EMBED_AUTH_COOKIE), secrets)) {
    return {
      session: { email: GHL_EMBED_PRINCIPAL_EMAIL, name: "GHL Embed", ghl_role: "ghl_embed" },
      source: "embed_cookie",
    };
  }
  return null;
}

export async function authorizeStudioStaffRequest(
  request: Request,
  opts: { requireNamedIdentity: boolean },
): Promise<StudioAuthResult> {
  let staff: Awaited<ReturnType<typeof resolveStaffSessionFromRequest>> = null;
  try {
    staff = await resolveStaffSessionFromRequest(request);
  } catch {
    staff = null;
  }
  if (staff?.email) {
    const email = staff.email.trim().toLowerCase();
    if (isPartnerSession({ email, ghl_role: null })) {
      return { ok: false, status: 403, error: "partner_forbidden" };
    }
    return {
      ok: true,
      actor: {
        email,
        label: staff.displayName?.trim() || email,
        source: "staff_otp",
        named: true,
      },
    };
  }

  let resolved: { session: PimSession; source: StudioActorSource } | null = null;
  try {
    const session = await getPimSession();
    if (session?.email) resolved = { session, source: "pim_session" };
  } catch {
    resolved = null;
  }
  // getPimSession() checks the header / mirrored-cookie token BEFORE the iframe
  // cookie/key (pim-audit.ts:160-180), but an unnamed token, the iframe context
  // cookie, or its referer `?key=` fallback (pim-audit.ts:197-200) still yield the
  // synthetic principal. That must never shadow a named (or partner) token that this
  // request presents, e.g. via `?embedToken=`, which getPimSession does not read.
  const isSynthetic = (s: PimSession) =>
    s.email.trim().toLowerCase() === GHL_EMBED_PRINCIPAL_EMAIL;
  if (!resolved || isSynthetic(resolved.session)) {
    const fromToken = await resolveTokenSession(request);
    if (fromToken && (!resolved || !isSynthetic(fromToken.session))) {
      resolved = fromToken;
    }
  }
  if (!resolved) return { ok: false, status: 401, error: "unauthenticated" };

  const { session, source } = resolved;
  if (isPartnerSession(session)) {
    return { ok: false, status: 403, error: "partner_forbidden" };
  }
  if (!isAuthorizedPortalOperatorSession(session)) {
    return { ok: false, status: 403, error: "staff_only" };
  }
  const email = session.email.trim().toLowerCase();
  const named = email !== GHL_EMBED_PRINCIPAL_EMAIL;
  if (opts.requireNamedIdentity && !named) {
    return { ok: false, status: 403, error: "named_identity_required" };
  }
  return {
    ok: true,
    actor: { email, label: session.name?.trim() || email, source, named },
  };
}

export function studioAuthFailureResponse(failure: StudioAuthFailure): NextResponse {
  return NextResponse.json(
    { ok: false, error: failure.error, wooWrites: 0 },
    { status: failure.status },
  );
}

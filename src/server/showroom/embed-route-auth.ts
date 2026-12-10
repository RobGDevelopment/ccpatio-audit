/**
 * Dual embed auth for Route Handlers: accept `x-ccpatio-embed-token` header
 * OR `ccpatio-embed-auth` cookie (GHL often blocks third-party cookies).
 */
import {
  EMBED_AUTH_COOKIE,
  EMBED_TOKEN_HEADER,
  embedCookieIsValid,
  getEmbedSessionVerifySecrets,
  verifyEmbedSessionToken,
} from "@/lib/embed-auth";
import {
  isAuthorizedPortalOperatorSession,
  isPartnerRestrictedInternalPath,
} from "@/lib/internal-route-guard";
import { getPimSession, sessionFromEmbedClaims, type PimSession } from "@/lib/pim-audit";
import {
  isPartnerSession,
  loadPartnerPortalPolicy,
} from "@/server/ecommerce/partner-portal-access";

function cookieValue(request: Request, name: string): string | undefined {
  const cookieHeader = request.headers.get("cookie") ?? "";
  const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  if (!match?.[1]) return undefined;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

export type EmbedRouteAuth =
  | { ok: true; session: PimSession }
  | { ok: false };

/**
 * Resolve the verified embed/PIM session for a route handler.
 * Partner sessions are denied on partner-restricted internal paths and when
 * Partner Link Access is OFF.
 */
export async function resolveEmbedRouteSession(
  request: Request,
): Promise<EmbedRouteAuth> {
  const pathname = new URL(request.url).pathname;
  const session = await getPimSession();
  if (session) {
    if (!isPartnerSession(session)) return { ok: true, session };
    if (isPartnerRestrictedInternalPath(pathname)) return { ok: false };
    return (await loadPartnerPortalPolicy()).enabled
      ? { ok: true, session }
      : { ok: false };
  }

  const secrets = getEmbedSessionVerifySecrets();
  if (!secrets.length) return { ok: false };

  const headerToken =
    request.headers.get(EMBED_TOKEN_HEADER) ??
    new URL(request.url).searchParams.get("embedToken");
  const headerClaims = await verifyEmbedSessionToken(headerToken, secrets);
  if (headerClaims) {
    const s = sessionFromEmbedClaims(headerClaims);
    if (isPartnerSession(s)) {
      if (isPartnerRestrictedInternalPath(pathname)) return { ok: false };
      return (await loadPartnerPortalPolicy()).enabled
        ? { ok: true, session: s }
        : { ok: false };
    }
    return { ok: true, session: s };
  }

  // Client may mirror the HMAC session into a non-httpOnly cookie of the same header name.
  const mirrored = cookieValue(request, EMBED_TOKEN_HEADER);
  const mirroredClaims = await verifyEmbedSessionToken(mirrored, secrets);
  if (mirroredClaims) {
    const s = sessionFromEmbedClaims(mirroredClaims);
    if (isPartnerSession(s)) {
      if (isPartnerRestrictedInternalPath(pathname)) return { ok: false };
      return (await loadPartnerPortalPolicy()).enabled
        ? { ok: true, session: s }
        : { ok: false };
    }
    return { ok: true, session: s };
  }

  const cookieToken = cookieValue(request, EMBED_AUTH_COOKIE);
  if (await embedCookieIsValid(cookieToken, secrets)) {
    return {
      ok: true,
      session: {
        email: "ghl-embed@ccpatio.com",
        name: "GHL Embed",
        ghl_role: "ghl_embed",
      },
    };
  }

  return { ok: false };
}

export async function authorizeEmbedRequest(request: Request): Promise<boolean> {
  return (await resolveEmbedRouteSession(request)).ok;
}

/** Internal staff/admin only — Partners are hard-denied. */
export async function authorizeInternalEmbedOperatorRequest(
  request: Request,
): Promise<EmbedRouteAuth> {
  const resolved = await resolveEmbedRouteSession(request);
  if (!resolved.ok) return resolved;
  if (!isAuthorizedPortalOperatorSession(resolved.session)) {
    return { ok: false };
  }
  return resolved;
}

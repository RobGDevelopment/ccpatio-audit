import {
  EMBED_AUTH_COOKIE,
  EMBED_TOKEN_HEADER,
  embedCookieIsValid,
  extractEmbedTokenFromHeaders,
  getEmbedSessionVerifySecrets,
  verifyEmbedSessionToken,
} from "@/lib/embed-auth";
import { isStorefrontPartnerEmail } from "@/lib/launchpad-rbac";
import { getPimSession } from "@/lib/pim-audit";
import { authenticatePrimeviewHandoffToken } from "@/lib/primeview-handoff-auth";
import { canAccessEcommercePortal } from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  isPartnerSession,
  loadPartnerPortalPolicy,
} from "@/server/ecommerce/partner-portal-access";

export const PRIMEVIEW_PARTNER_TOKEN_HEADER = "x-primeview-partner-token";

export type AssetStudioActor = "ghl_admin" | "primeview_partner";

export type AssetStudioAuthResult =
  | { ok: true; actor: AssetStudioActor }
  | { ok: false; status: 401; reason: string };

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

/**
 * Dual-auth gate for Asset Studio APIs. Accepts EITHER:
 *  - GHL embed: `x-ccpatio-embed-token` header (HMAC session token) or `ccpatio-embed-auth` cookie
 *  - PrimeView partner: `x-primeview-partner-token` header, `?token=` query, or `token` in the JSON body
 * `bodyToken` lets a route pass the already-parsed body token (the body stream is single-use).
 * Failures are always 401 and never reveal which mechanism was close.
 */
export async function authenticateAssetStudioRequest(
  request: Request,
  opts: { bodyToken?: string | null } = {},
): Promise<AssetStudioAuthResult> {
  // Packet F2 P0-1: verify against the same session secrets proxy/layout/refresh-token
  // sign with (PIM_SESSION_SECRET or HKDF subkey) — never the raw `?key=` URL secret.
  const secret = getEmbedSessionVerifySecrets();
  if (secret.length > 0) {
    const headerToken = extractEmbedTokenFromHeaders((name) => request.headers.get(name));
    const headerClaims = headerToken ? await verifyEmbedSessionToken(headerToken, secret) : null;
    if (headerClaims) {
      if (isPartnerSession({ email: headerClaims.email, ghl_role: headerClaims.role })) {
        const policy = await loadPartnerPortalPolicy();
        if (!policy.enabled) {
          return {
            ok: false,
            status: 401,
            reason: "Partner Portal Access is currently paused by CC Patio.",
          };
        }
      }
      return { ok: true, actor: "ghl_admin" };
    }
    const cookieToken = readCookie(request, EMBED_AUTH_COOKIE);
    if (cookieToken && (await embedCookieIsValid(cookieToken, secret))) {
      return { ok: true, actor: "ghl_admin" };
    }
    // The embed provider also mirrors the signed session token into a cookie of the header's name.
    const sessionCookie = readCookie(request, EMBED_TOKEN_HEADER);
    const cookieClaims = sessionCookie
      ? await verifyEmbedSessionToken(sessionCookie, secret)
      : null;
    if (cookieClaims) {
      if (isPartnerSession({ email: cookieClaims.email, ghl_role: cookieClaims.role })) {
        const policy = await loadPartnerPortalPolicy();
        if (!policy.enabled) {
          return {
            ok: false,
            status: 401,
            reason: "Partner Portal Access is currently paused by CC Patio.",
          };
        }
      }
      return { ok: true, actor: "ghl_admin" };
    }
  }

  let queryToken: string | null = null;
  try {
    queryToken = new URL(request.url).searchParams.get("token");
  } catch {
    queryToken = null;
  }
  const partnerToken =
    request.headers.get(PRIMEVIEW_PARTNER_TOKEN_HEADER) ?? queryToken ?? opts.bodyToken ?? null;
  const partner = authenticatePrimeviewHandoffToken(partnerToken);
  if (partner.ok) {
    const policy = await loadPartnerPortalPolicy();
    if (!policy.enabled) {
      return {
        ok: false,
        status: 401,
        reason: "Partner Portal Access is currently paused by CC Patio.",
      };
    }
    return { ok: true, actor: "primeview_partner" };
  }

  try {
    const pimSession = await getPimSession();
    if (pimSession?.email) {
      if (isStorefrontPartnerEmail(pimSession.email)) {
        const policy = await loadPartnerPortalPolicy();
        if (!policy.enabled) {
          return {
            ok: false,
            status: 401,
            reason: "Partner Portal Access is currently paused by CC Patio.",
          };
        }
        return { ok: true, actor: "primeview_partner" };
      }
      if (
        canAccessEcommercePortal({
          email: pimSession.email,
          role: pimSession.ghl_role ?? null,
        })
      ) {
        return { ok: true, actor: "ghl_admin" };
      }
    }
  } catch {
    // No Next.js request cookie context (e.g. unit test direct Request).
  }

  return {
    ok: false,
    status: 401,
    reason: "Unauthorized: a valid GHL embed session or PrimeView partner token is required.",
  };
}

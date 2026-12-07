/**
 * Unified request authorization for `/api/ecommerce/woo-provision` and
 * `/api/ecommerce/woo-harvest-3d`.
 * Accepts:
 *  - Supabase / e2e godmode / PIM session (`getPimSession`)
 *  - Signed GHL embed OR Partner check-in `embedToken` (`x-ccpatio-embed-token`, `Authorization: Bearer`, `?embedToken=`, or cookie) — including `ghl-embed@ccpatio.com` and `@primeview.com` (`partner_ecommerce`)
 *  - PrimeView partner handoff token (`x-ccpatio-partner-token`, `x-primeview-partner-token`, `?token=`)
 *  - Signed `ccpatio-partner-checkin` cookie (when Partner Portal Access is active)
 */
import {
  EMBED_TOKEN_HEADER,
  extractEmbedTokenFromHeaders,
  getGhlEmbedSecret,
  verifyEmbedSessionToken,
} from "@/lib/embed-auth";
import { GHL_EMBED_PRINCIPAL_EMAIL, getPimSession, sessionFromEmbedClaims } from "@/lib/pim-audit";
import { authenticatePrimeviewHandoffToken } from "@/lib/primeview-handoff-auth";
import {
  isEmailAllowedByPartnerPolicy,
  isPartnerSession,
  loadPartnerPortalPolicy,
  PARTNER_CHECKIN_COOKIE,
  verifyPartnerCheckInCookie,
} from "@/server/ecommerce/partner-portal-access";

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

export async function authorizeEcommerceOperatorRequest(
  request: Request,
): Promise<{ ok: true; email: string; name: string; isPartner?: boolean } | { ok: false }> {
  let url: URL | null = null;
  try {
    url = new URL(request.url);
  } catch {
    url = null;
  }

  const queryEmbedToken = url?.searchParams.get("embedToken")?.trim() || null;
  const headerEmbedToken =
    extractEmbedTokenFromHeaders((n) => request.headers.get(n)) ??
    readCookie(request, EMBED_TOKEN_HEADER) ??
    null;
  const presentedEmbedToken = headerEmbedToken ?? queryEmbedToken;

  const secret = getGhlEmbedSecret();
  if (presentedEmbedToken && secret) {
    const claims = await verifyEmbedSessionToken(presentedEmbedToken, secret);
    if (claims) {
      const s = sessionFromEmbedClaims(claims);
      const partner = isPartnerSession(s);
      if (partner) {
        const policy = await loadPartnerPortalPolicy();
        if (!policy.enabled) return { ok: false };
      }
      return { ok: true, email: s.email, name: s.name, isPartner: partner };
    }
  }

  const pimSession = await getPimSession(queryEmbedToken);
  if (pimSession?.email) {
    return {
      ok: true,
      email: pimSession.email,
      name: pimSession.name || pimSession.email,
      isPartner: isPartnerSession(pimSession),
    };
  }

  const partnerToken =
    request.headers.get("x-ccpatio-partner-token") ||
    request.headers.get("x-primeview-partner-token") ||
    url?.searchParams.get("token") ||
    null;
  const partnerAuth = authenticatePrimeviewHandoffToken(partnerToken);
  if (partnerAuth.ok) {
    const policy = await loadPartnerPortalPolicy();
    if (!policy.enabled) return { ok: false };
    const checkin = verifyPartnerCheckInCookie(
      readCookie(request, PARTNER_CHECKIN_COOKIE),
    );
    if (checkin) {
      if (!isEmailAllowedByPartnerPolicy(checkin.email, policy)) {
        return { ok: false };
      }
      return { ok: true, email: checkin.email, name: checkin.name, isPartner: true };
    }
    return {
      ok: true,
      email: "partner@primeview.com",
      name: "PrimeView Partner",
      isPartner: true,
    };
  }

  const checkin = verifyPartnerCheckInCookie(
    readCookie(request, PARTNER_CHECKIN_COOKIE),
  );
  if (checkin) {
    const policy = await loadPartnerPortalPolicy();
    if (policy.enabled && isEmailAllowedByPartnerPolicy(checkin.email, policy)) {
      return { ok: true, email: checkin.email, name: checkin.name, isPartner: true };
    }
  }

  void GHL_EMBED_PRINCIPAL_EMAIL;
  return { ok: false };
}

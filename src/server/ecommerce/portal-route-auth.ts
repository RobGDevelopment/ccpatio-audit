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
  getEmbedSessionVerifySecrets,
  verifyEmbedSessionToken,
} from "@/lib/embed-auth";
import { getPimSession, isEmbedPrincipal, sessionFromEmbedClaims } from "@/lib/pim-audit";
import { authenticatePrimeviewHandoffToken } from "@/lib/primeview-handoff-auth";
import {
  isEmailAllowedByPartnerPolicy,
  isPartnerSession,
  isReservedInternalEmailForPartnerHandoff,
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

async function authorizePartnerIdentity(input: {
  email: string;
  name: string;
}): Promise<{ ok: true; email: string; name: string; isPartner: true } | { ok: false }> {
  if (isReservedInternalEmailForPartnerHandoff(input.email)) {
    return { ok: false };
  }
  const policy = await loadPartnerPortalPolicy();
  if (!policy.enabled) return { ok: false };
  if (!isEmailAllowedByPartnerPolicy(input.email, policy)) return { ok: false };
  return {
    ok: true,
    email: input.email,
    name: input.name,
    isPartner: true,
  };
}

export type EcommerceOperatorActor = {
  ok: true;
  email: string;
  name: string;
  isPartner?: boolean;
  /** Phase 5.1: role claim when known (embed / PIM session), for RBAC predicates. */
  role?: string | null;
  /** Phase 5.1: true for the anonymous GHL iframe principal. */
  embedSession?: boolean;
  /** Phase 5.1: the verified embed token, forwarded so server actions resolve the same session. */
  embedToken?: string | null;
};

export async function authorizeEcommerceOperatorRequest(
  request: Request,
): Promise<EcommerceOperatorActor | { ok: false }> {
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

  const sessionSecrets = getEmbedSessionVerifySecrets();
  if (presentedEmbedToken && sessionSecrets.length > 0) {
    const claims = await verifyEmbedSessionToken(presentedEmbedToken, sessionSecrets);
    if (claims) {
      const s = sessionFromEmbedClaims(claims);
      const partner = isPartnerSession(s);
      if (partner) {
        const p = await authorizePartnerIdentity({ email: s.email, name: s.name });
        return p.ok
          ? { ...p, role: s.ghl_role ?? null, embedSession: false, embedToken: presentedEmbedToken }
          : p;
      }
      return {
        ok: true,
        email: s.email,
        name: s.name,
        isPartner: false,
        role: s.ghl_role ?? null,
        embedSession: isEmbedPrincipal(s),
        embedToken: presentedEmbedToken,
      };
    }
  }

  const pimSession = await getPimSession(queryEmbedToken);
  if (pimSession?.email) {
    const partner = isPartnerSession(pimSession);
    if (partner) {
      // Kill-switch + allowlist already applied inside getPimSession for partners,
      // but re-assert so route auth never elevates a reserved email.
      const p = await authorizePartnerIdentity({
        email: pimSession.email,
        name: pimSession.name || pimSession.email,
      });
      return p.ok
        ? { ...p, role: pimSession.ghl_role ?? null, embedSession: false, embedToken: queryEmbedToken }
        : p;
    }
    return {
      ok: true,
      email: pimSession.email,
      name: pimSession.name || pimSession.email,
      isPartner: false,
      role: pimSession.ghl_role ?? null,
      embedSession: isEmbedPrincipal(pimSession),
      embedToken: queryEmbedToken,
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
    if (!checkin) {
      // Handoff bearer alone is not an identity — require verified check-in.
      return { ok: false };
    }
    return authorizePartnerIdentity({ email: checkin.email, name: checkin.name });
  }

  const checkin = verifyPartnerCheckInCookie(
    readCookie(request, PARTNER_CHECKIN_COOKIE),
  );
  if (checkin) {
    return authorizePartnerIdentity({ email: checkin.email, name: checkin.name });
  }

  return { ok: false };
}

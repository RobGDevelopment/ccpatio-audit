/**
 * POST /api/embed/refresh-token
 * Silent GHL embed session renewal: accepts a currently-valid
 * `x-ccpatio-embed-token` header OR `ccpatio-embed-auth` cookie and returns a
 * fresh 2-hour HMAC token so Mia never hits 401 after leaving GHL open.
 */
import { NextResponse } from "next/server";
import {
  EMBED_AUTH_COOKIE,
  EMBED_TOKEN_HEADER,
  EMBED_REFRESH_CHAIN_MAX_SEC,
  embedCookieIsValid,
  embedRefreshChainExpired,
  embedTokenChainOrigin,
  embedTokenTtlSeconds,
  getEmbedSessionSigningSecret,
  getEmbedSessionVerifySecrets,
  mintEmbedSessionToken,
  verifyEmbedSessionToken,
} from "@/lib/embed-auth";
import { isStorefrontPartnerEmail } from "@/lib/launchpad-rbac";
import {
  isEmailAllowedByPartnerPolicy,
  isPartnerSession,
  loadPartnerPortalPolicy,
} from "@/server/ecommerce/partner-portal-access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(request: Request) {
  const signingSecret = getEmbedSessionSigningSecret();
  const verifySecrets = getEmbedSessionVerifySecrets();
  if (!signingSecret || verifySecrets.length === 0) {
    return NextResponse.json(
      { error: "embed_secret_missing" },
      { status: 503 },
    );
  }

  const headerToken = request.headers.get(EMBED_TOKEN_HEADER);
  const cookieHeader = request.headers.get("cookie") ?? "";
  const readCookie = (name: string): string | undefined => {
    const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
    if (!match?.[1]) return undefined;
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return match[1];
    }
  };
  const authCookie = readCookie(EMBED_AUTH_COOKIE);
  const mirroredSessionCookie = readCookie(EMBED_TOKEN_HEADER);

  const headerClaims = await verifyEmbedSessionToken(
    headerToken,
    verifySecrets,
  );
  const mirroredClaims = headerClaims
    ? null
    : await verifyEmbedSessionToken(mirroredSessionCookie, verifySecrets);
  const claims = headerClaims ?? mirroredClaims;
  const cookieOk = claims
    ? false
    : Boolean(await embedCookieIsValid(authCookie, verifySecrets));
  if (!claims && !cookieOk) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  // P1-22: absolute cap on the silent-refresh chain. A presented token keeps
  // working until its own `exp`, but it can no longer mint a successor once the
  // chain is EMBED_REFRESH_CHAIN_MAX_SEC old; reopening the GHL tab re-handshakes.
  const nowSec = Math.floor(Date.now() / 1000);
  if (claims && embedRefreshChainExpired(claims, nowSec)) {
    return NextResponse.json(
      {
        error: "refresh_chain_expired",
        maxChainSeconds: EMBED_REFRESH_CHAIN_MAX_SEC,
      },
      { status: 401 },
    );
  }

  if (
    claims &&
    isPartnerSession({ email: claims.email, ghl_role: claims.role })
  ) {
    const policy = await loadPartnerPortalPolicy();
    if (!policy.enabled) {
      return NextResponse.json(
        { error: "partner_portal_paused" },
        { status: 403 },
      );
    }
    if (
      !isEmailAllowedByPartnerPolicy(claims.email, policy) &&
      !isStorefrontPartnerEmail(claims.email)
    ) {
      return NextResponse.json(
        { error: "partner_email_not_allowed" },
        { status: 403 },
      );
    }
  }

  const token = await mintEmbedSessionToken(
    signingSecret,
    nowSec,
    claims
      ? {
          email: claims.email,
          name: claims.name,
          role: claims.role,
          originIat: embedTokenChainOrigin(claims),
        }
      : { originIat: nowSec },
  );
  return NextResponse.json({
    ok: true,
    token,
    expiresIn: embedTokenTtlSeconds(),
    header: EMBED_TOKEN_HEADER,
  });
}

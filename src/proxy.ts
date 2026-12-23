import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import {
  E2E_GODMODE_COOKIE,
  getE2eGodModeSecret,
  verifyE2eGodModeCookie,
} from "@/lib/e2e-god-mode";
import {
  createSupabaseFetch,
  getSupabasePublishableKey,
  getSupabaseUrl,
} from "@/lib/supabase-env";
import {
  supabaseAuthCookieOptions,
  withEmbeddableAuthCookie,
} from "@/utils/supabase/auth-cookie";
import {
  EMBED_AUTH_COOKIE,
  EMBED_AUTH_HEADER,
  EMBED_CONTEXT_HEADER,
  EMBED_KEY_HEADER,
  EMBED_TOKEN_HEADER,
  embedAuthCookieOptions,
  embedAuthCookieValue,
  embedCookieIsValid,
  embedKeyFromSearchRecord,
  embedKeyIsValid,
  getEmbedSessionSigningSecret,
  getEmbedSessionVerifySecrets,
  getGhlEmbedSecret,
  mintEmbedSessionToken,
  verifyEmbedSessionToken,
} from "@/lib/embed-auth";
import {
  MissionControlUnauthorizedError,
  assertMissionControlGrant,
} from "@/server/mission-control/require-role";
import {
  evaluateLaunchpadRouteAccess,
  type LaunchpadModuleId,
} from "@/lib/launchpad-rbac";
import { LAUNCHPAD_MODULES } from "@/lib/launchpad-modules";
import {
  isBackofficeAllowedEmail,
  isBackofficePath,
} from "@/server/backoffice/access";
import {
  isPartnerPrincipalForInternalRoutes,
  isPartnerRestrictedInternalPath,
  isPartnerWoohubToolAccess,
  isPublicUnauthenticatedApiPath,
} from "@/lib/internal-route-guard";

const CANONICAL_HUB_ORIGIN = "https://hub.ccpatio.com";
const CANONICAL_REDIRECT_EXEMPT_PREFIXES = [
  "/api/inngest",
  "/api/webhooks",
  "/api/health",
  "/api/build-version",
  "/_next",
] as const;

const PUBLIC_PATHS = new Set(["/", "/api/health", "/api/build-version"]);
const STOCK_CHECKER_PATH = "/tools/stock-checker";
const LOGISTICS_PATH = "/admin/logistics";
const EMBED_PREFIX = "/embed";
const PROTECTED_PREFIXES = [
  "/admin",
  "/api/admin",
  "/showroom",
  "/embed",
  "/topology",
  "/presentation",
  "/mission-control",
  "/backoffice",
  "/api/backoffice",
];
const SUPER_ADMIN_PREFIXES = ["/mission-control", "/admin/keys"];
const BYPASS_PREFIXES = ["/api/inngest", "/api/webhooks"];
/** Hub routes that require launchpad allowlist (never applied to /embed/*). */
const LAUNCHPAD_GATED_PREFIXES = ["/admin", "/api/admin"];
const GHL_FRAME_ANCESTORS =
  "frame-ancestors 'self' https://app.gohighlevel.com https://*.gohighlevel.com https://*.leadconnectorhq.com https://*.highlevel.com https://*.msgsndr.com";

function isLaunchpadGatedPath(pathname: string): boolean {
  return LAUNCHPAD_GATED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

function deniedModuleLabel(moduleId: LaunchpadModuleId | null): string {
  if (!moduleId) return "module";
  const active = LAUNCHPAD_MODULES.find((m) => m.id === moduleId);
  return active?.title ?? moduleId;
}

function launchpadDenyResponse(
  request: NextRequest,
  pathname: string,
  reason: "unapproved" | "module_denied",
  moduleId: LaunchpadModuleId | null,
): NextResponse {
  if (reason === "module_denied") {
    // API surfaces stay hard 403; HTML navigations bounce to Unauthorized UI.
    if (pathname.startsWith("/api/")) {
      return applyFramePolicy(
        NextResponse.json(
          {
            ok: false,
            error: "forbidden",
            message: "Module access not assigned.",
            moduleId,
          },
          { status: 403 },
        ),
        pathname,
        request,
      );
    }
    const deniedUrl = request.nextUrl.clone();
    deniedUrl.pathname = "/";
    deniedUrl.search = "";
    deniedUrl.searchParams.set("denied", deniedModuleLabel(moduleId));
    return applyFramePolicy(NextResponse.redirect(deniedUrl), pathname, request);
  }

  const homeUrl = request.nextUrl.clone();
  homeUrl.pathname = "/";
  homeUrl.search = "";
  return applyFramePolicy(NextResponse.redirect(homeUrl), pathname, request);
}

function enforceLaunchpadGate(
  request: NextRequest,
  pathname: string,
  email: string | null | undefined,
  role: string | null | undefined,
): NextResponse | null {
  if (!isLaunchpadGatedPath(pathname) || isEmbedPath(pathname)) return null;
  const decision = evaluateLaunchpadRouteAccess({ pathname, email, role });
  if (decision.allowed || decision.reason === "ok") return null;
  return launchpadDenyResponse(request, pathname, decision.reason, decision.moduleId);
}

/** Real static file extensions served from `public/` (3D textures, HDRI, viewer JS…). */
const STATIC_ASSET_EXTENSION =
  /\.(?:svg|png|jpe?g|gif|webp|avif|ico|css|js|mjs|map|txt|xml|webmanifest|json|woff2?|ttf|otf|glb|gltf|bin|usdz|hdr|ktx2|wasm|mp4|webm)$/i;

/**
 * Proxy bypass for static assets only. Previously ANY dotted path skipped every
 * gate, so `/admin/dictionary/bom/X.png` or `/embed/admin/foo.json` reached a
 * protected route with no launchpad / partner checks. Now a dotted path is
 * exempt only when it has a real static extension AND sits outside every
 * protected or partner-restricted prefix.
 */
function isPublicAsset(pathname: string): boolean {
  if (pathname.startsWith("/_next") || pathname.startsWith("/favicon")) return true;
  if (!STATIC_ASSET_EXTENSION.test(pathname)) return false;
  return !isProtectedPath(pathname) && !isPartnerRestrictedInternalPath(pathname);
}

function isBypassedPath(pathname: string): boolean {
  return BYPASS_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function isEmbedPath(pathname: string): boolean {
  return pathname === EMBED_PREFIX || pathname.startsWith(`${EMBED_PREFIX}/`);
}

function isLogisticsPath(pathname: string): boolean {
  return pathname === LOGISTICS_PATH || pathname.startsWith(`${LOGISTICS_PATH}/`);
}

function isCutCardsPath(pathname: string): boolean {
  return pathname.startsWith("/factory/cut-cards");
}

function isMissionControlPath(pathname: string): boolean {
  return pathname === "/mission-control" || pathname.startsWith("/mission-control/");
}

function backofficeDenyResponse(
  request: NextRequest,
  pathname: string,
): NextResponse {
  if (pathname.startsWith("/api/")) {
    return applyFramePolicy(
      NextResponse.json(
        {
          ok: false,
          error: "forbidden",
          message: "Backoffice access is restricted.",
          reason: "email_denied",
        },
        { status: 403 },
      ),
      pathname,
      request,
    );
  }
  const deniedUrl = request.nextUrl.clone();
  deniedUrl.pathname = "/";
  deniedUrl.search = "";
  deniedUrl.searchParams.set("denied", "Backoffice");
  return applyFramePolicy(NextResponse.redirect(deniedUrl), pathname, request);
}

function partnerRestrictedDenyResponse(
  request: NextRequest,
  pathname: string,
): NextResponse {
  return applyFramePolicy(
    NextResponse.json(
      {
        ok: false,
        error: "forbidden",
        message: "Partner sessions cannot access this internal route.",
      },
      { status: 403 },
    ),
    pathname,
    request,
  );
}

function isGhlFrameablePath(pathname: string): boolean {
  if (isMissionControlPath(pathname)) return false;
  return isEmbedPath(pathname) || pathname === STOCK_CHECKER_PATH || isLogisticsPath(pathname);
}

/** Login redirect target. Only same-origin paths can inherit the embed allowlist. */
function frameableLoginTarget(request: NextRequest): boolean {
  const next = request.nextUrl.searchParams.get("next")?.trim() ?? "";
  if (!next.startsWith("/") || next.startsWith("//") || next.includes("\\") || next.includes("//")) {
    return false;
  }
  try {
    return isGhlFrameablePath(new URL(next, request.nextUrl.origin).pathname);
  } catch {
    return false;
  }
}

function isUnframeablePath(pathname: string): boolean {
  if (isLogisticsPath(pathname)) return false;
  return (
    pathname === "/" ||
    pathname === "/admin" ||
    pathname.startsWith("/admin/") ||
    isCutCardsPath(pathname) ||
    isMissionControlPath(pathname) ||
    isBackofficePath(pathname)
  );
}

function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

function requiresSuperAdmin(pathname: string): boolean {
  return SUPER_ADMIN_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

function applyFramePolicy(
  response: NextResponse,
  pathname: string,
  request: NextRequest,
): NextResponse {
  // GHL follows the unauthenticated redirect onto `/?next=/admin/logistics`.
  // That login document must use the embed allowlist or the iframe refuses to connect.
  if (isGhlFrameablePath(pathname) || (pathname === "/" && frameableLoginTarget(request))) {
    response.headers.set("Content-Security-Policy", GHL_FRAME_ANCESTORS);
    response.headers.delete("X-Frame-Options");
    response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  }
  if (isUnframeablePath(pathname)) {
    response.headers.set("Content-Security-Policy", "frame-ancestors 'none'");
    response.headers.set("X-Frame-Options", "DENY");
  }
  return response;
}

function embedKeyFromRequest(request: NextRequest): string | null {
  return embedKeyFromSearchRecord(request.nextUrl.searchParams);
}

function embedTokenFromRequest(request: NextRequest): string | null {
  const fromHeader = request.headers.get(EMBED_TOKEN_HEADER)?.trim() ?? "";
  if (fromHeader) return fromHeader;
  const fromCookie = request.cookies.get(EMBED_TOKEN_HEADER)?.value?.trim() ?? "";
  return fromCookie || null;
}

function requestHeadersFor(
  request: NextRequest,
  pathname: string,
  embedKey: string | null,
  embedToken: string | null = null,
): Headers {
  const headers = new Headers(request.headers);
  headers.delete(EMBED_AUTH_HEADER);
  headers.delete(EMBED_KEY_HEADER);
  if (isEmbedPath(pathname)) headers.set(EMBED_CONTEXT_HEADER, "1");
  else headers.delete(EMBED_CONTEXT_HEADER);
  if (embedKey) headers.set(EMBED_KEY_HEADER, embedKey);
  // Preserve an inbound HMAC session header on /api/* (and other non-embed paths).
  // Previously we deleted EMBED_TOKEN_HEADER whenever embedToken was null, which
  // stripped client-sent `x-ccpatio-embed-token` on refresh-token + inventory APIs
  // and forced 401 when GHL blocked third-party cookies.
  const inboundToken = request.headers.get(EMBED_TOKEN_HEADER)?.trim() || null;
  const nextToken = embedToken || inboundToken;
  if (nextToken) headers.set(EMBED_TOKEN_HEADER, nextToken);
  else headers.delete(EMBED_TOKEN_HEADER);
  return headers;
}

function continueWithRequest(requestHeaders: Headers): NextResponse {
  return NextResponse.next({
    request: { headers: requestHeaders },
  });
}

function isCanonicalRedirectExemptPath(pathname: string): boolean {
  return CANONICAL_REDIRECT_EXEMPT_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

function maybeRedirectVercelAppToCanonicalHub(
  request: NextRequest,
): NextResponse | null {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const rawHost =
    request.headers.get("x-forwarded-host") ||
    request.headers.get("host") ||
    request.nextUrl.host ||
    "";
  const host = rawHost.split(",")[0]?.trim().toLowerCase() ?? "";
  if (!host) return null;
  const hostname = host.startsWith("[")
    ? host.slice(1, host.indexOf("]"))
    : (host.split(":")[0] ?? "");
  if (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "hub.ccpatio.com"
  ) {
    return null;
  }
  if (!hostname.endsWith(".vercel.app")) return null;

  const { pathname, search } = request.nextUrl;
  if (isCanonicalRedirectExemptPath(pathname)) return null;

  return NextResponse.redirect(
    new URL(`${pathname}${search}`, CANONICAL_HUB_ORIGIN),
    308,
  );
}

export async function proxy(request: NextRequest) {
  const canonicalRedirect = maybeRedirectVercelAppToCanonicalHub(request);
  if (canonicalRedirect) {
    return canonicalRedirect;
  }

  const { pathname } = request.nextUrl;

  if (isPublicAsset(pathname) || isBypassedPath(pathname)) {
    return continueWithRequest(requestHeadersFor(request, pathname, null));
  }

  if (isCutCardsPath(pathname)) {
    return applyFramePolicy(continueWithRequest(requestHeadersFor(request, pathname, null)), pathname, request);
  }

  if (pathname === STOCK_CHECKER_PATH) {
    return applyFramePolicy(
      continueWithRequest(requestHeadersFor(request, pathname, null)),
      pathname,
      request,
    );
  }

  if (PUBLIC_PATHS.has(pathname) || isPublicUnauthenticatedApiPath(pathname)) {
    return applyFramePolicy(
      continueWithRequest(requestHeadersFor(request, pathname, null)),
      pathname,
      request,
    );
  }

  const partnerRestrictedPath = isPartnerRestrictedInternalPath(pathname);
  if (!isProtectedPath(pathname) && !partnerRestrictedPath) {
    return continueWithRequest(requestHeadersFor(request, pathname, null));
  }

  const embedKey =
    isEmbedPath(pathname) && !isMissionControlPath(pathname)
      ? embedKeyFromRequest(request)
      : null;
  const existingToken = embedTokenFromRequest(request);
  const secret = getGhlEmbedSecret();
  const sessionSecret = getEmbedSessionSigningSecret();
  const sessionVerifySecrets = getEmbedSessionVerifySecrets();
  const keyOk = embedKeyIsValid(embedKey, secret);
  let mintedToken: string | null = null;
  if (isEmbedPath(pathname) && keyOk && sessionSecret) {
    mintedToken = await mintEmbedSessionToken(sessionSecret);
  }
  const embedToken = mintedToken ?? existingToken;
  const requestHeaders = requestHeadersFor(request, pathname, embedKey, embedToken);
  const embedClaims = embedToken
    ? await verifyEmbedSessionToken(embedToken, sessionVerifySecrets)
    : null;
  if (
    partnerRestrictedPath &&
    embedClaims &&
    !isPartnerWoohubToolAccess(pathname, embedClaims.email) &&
    isPartnerPrincipalForInternalRoutes({
      email: embedClaims.email,
      ghl_role: embedClaims.role,
    })
  ) {
    return partnerRestrictedDenyResponse(request, pathname);
  }
  if (isEmbedPath(pathname)) {
    const response = continueWithRequest(requestHeaders);
    if (embedKey && keyOk && sessionSecret) {
      // Store HMAC cookie value (not the raw secret) with CHIPS attributes.
      const cookieValue = await embedAuthCookieValue(sessionSecret);
      response.cookies.set(EMBED_AUTH_COOKIE, cookieValue, embedAuthCookieOptions());
      if (mintedToken) {
        response.cookies.set(EMBED_TOKEN_HEADER, mintedToken, {
          ...embedAuthCookieOptions(),
          httpOnly: false, // client fetch / Server Action fallback header
        });
      }
    }
    return applyFramePolicy(response, pathname, request);
  }

  // Hub /admin/* keeps Supabase login + launchpad gating for non-partner embed tokens too.
  if (partnerRestrictedPath && embedClaims && !isLaunchpadGatedPath(pathname)) {
    return applyFramePolicy(continueWithRequest(requestHeaders), pathname, request);
  }

  const e2eToken =
    request.cookies.get(E2E_GODMODE_COOKIE)?.value ??
    request.headers.get("x-ccpatio-e2e-godmode");
  const e2e = await verifyE2eGodModeCookie(e2eToken, getE2eGodModeSecret());
  if (e2e && !isMissionControlPath(pathname)) {
    if (
      partnerRestrictedPath &&
      !isPartnerWoohubToolAccess(pathname, e2e.email) &&
      isPartnerPrincipalForInternalRoutes({ email: e2e.email })
    ) {
      return partnerRestrictedDenyResponse(request, pathname);
    }
    // God-mode never unlocks /backoffice unless the cookie email is the institutional principal.
    if (isBackofficePath(pathname) && !isBackofficeAllowedEmail(e2e.email)) {
      return backofficeDenyResponse(request, pathname);
    }
    // God-mode skips login only — module grants still follow the cookie email allowlist.
    const launchpadDenied = enforceLaunchpadGate(
      request,
      pathname,
      e2e.email,
      null,
    );
    if (launchpadDenied) return launchpadDenied;
    return applyFramePolicy(continueWithRequest(requestHeaders), pathname, request);
  }

  // Allow authenticated GHL Embed / Partner sessions onto /showroom without Supabase login.
  if (
    (pathname === "/showroom" || pathname.startsWith("/showroom/")) &&
    sessionVerifySecrets.length > 0
  ) {
    const authCookie = request.cookies.get(EMBED_AUTH_COOKIE)?.value;
    if (
      (existingToken &&
        (await verifyEmbedSessionToken(existingToken, sessionVerifySecrets))) ||
      (authCookie && (await embedCookieIsValid(authCookie, sessionVerifySecrets)))
    ) {
      return applyFramePolicy(continueWithRequest(requestHeaders), pathname, request);
    }
  }

  const supabaseUrl = getSupabaseUrl();
  const supabasePublishableKey = getSupabasePublishableKey();
  if (!supabaseUrl || !supabasePublishableKey) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/";
    loginUrl.searchParams.set("next", pathname);
    return applyFramePolicy(NextResponse.redirect(loginUrl), pathname, request);
  }

  let supabaseResponse = continueWithRequest(requestHeaders);

  const supabase = createServerClient(
    supabaseUrl,
    supabasePublishableKey,
    {
      cookieOptions: supabaseAuthCookieOptions,
      global: {
        fetch: createSupabaseFetch(supabasePublishableKey),
      },
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          supabaseResponse = continueWithRequest(requestHeaders);
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, withEmbeddableAuthCookie(options)),
          );
        },
      },
    },
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/";
    loginUrl.searchParams.set("next", pathname);
    return applyFramePolicy(NextResponse.redirect(loginUrl), pathname, request);
  }

  const { data: roleData, error: roleError } = await supabase
    .from("user_roles")
    .select("role")
    .eq("id", user.id)
    .single();
  const role = roleError || !roleData ? null : roleData.role;

  if (
    partnerRestrictedPath &&
    !isPartnerWoohubToolAccess(pathname, user.email) &&
    isPartnerPrincipalForInternalRoutes({
      email: user.email,
      ghl_role: role,
    })
  ) {
    return partnerRestrictedDenyResponse(request, pathname);
  }

  // Institutional backoffice: email allowlist only (AAL2 enforced in RSC/API).
  if (isBackofficePath(pathname) && !isBackofficeAllowedEmail(user.email)) {
    return backofficeDenyResponse(request, pathname);
  }

  if (requiresSuperAdmin(pathname)) {
    try {
      assertMissionControlGrant({
        email: user.email,
        role,
      });
    } catch (err) {
      if (!(err instanceof MissionControlUnauthorizedError)) throw err;
      const unauthorizedUrl = request.nextUrl.clone();
      unauthorizedUrl.pathname = "/";
      unauthorizedUrl.search = "";
      unauthorizedUrl.searchParams.set("denied", "Mission Control");
      return applyFramePolicy(NextResponse.redirect(unauthorizedUrl), pathname, request);
    }
  }

  const launchpadDenied = enforceLaunchpadGate(
    request,
    pathname,
    user.email,
    role,
  );
  if (launchpadDenied) return launchpadDenied;

  return applyFramePolicy(supabaseResponse, pathname, request);
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};

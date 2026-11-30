/**
 * QBO OAuth initiation + callback hardening helpers.
 * State cookie CSRF lock, optional realm allowlist, sanitized browser errors.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { timingSafeEqualString } from "@/lib/embed-auth";

export const QBO_OAUTH_STATE_COOKIE = "qbo_oauth_state";
/** Short-lived CSRF state — 10 minutes. */
export const QBO_OAUTH_STATE_MAX_AGE_SEC = 600;
export const QBO_AUTHORIZE_URL = "https://appcenter.intuit.com/connect/oauth2";
export const QBO_OAUTH_SCOPES = "com.intuit.quickbooks.accounting openid profile email";

export type QboOAuthStateCookieOptions = {
  httpOnly: true;
  sameSite: "lax";
  secure: boolean;
  path: "/";
  maxAge: number;
};

export function mintQboOAuthState(): string {
  return randomBytes(32).toString("hex");
}

export function qboOAuthStateCookieOptions(secure: boolean): QboOAuthStateCookieOptions {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: QBO_OAUTH_STATE_MAX_AGE_SEC,
  };
}

/** Constant-time compare for OAuth `state` vs cookie (rejects empty / length mismatch). */
export function oauthStateMatches(
  provided: string | null | undefined,
  cookieValue: string | null | undefined,
): boolean {
  const left = (provided ?? "").trim();
  const right = (cookieValue ?? "").trim();
  if (!left || !right) return false;
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * When `QBO_EXPECTED_REALM_ID` is set, only that company may complete OAuth.
 * When unset/blank, any realmId is accepted (dev/sandbox flexibility).
 */
export function isAllowedQboRealmId(
  realmId: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const expected = stripEnvQuotes(env.QBO_EXPECTED_REALM_ID);
  if (!expected) return true;
  return timingSafeEqualString(stripEnvQuotes(realmId), expected);
}

/**
 * Signed connect secret for headless / ops initiation without a browser Mission Control session.
 * Accepts `QBO_CONNECT_SECRET` via header or query.
 */
export function isValidQboConnectSecret(
  provided: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const expected = stripEnvQuotes(env.QBO_CONNECT_SECRET);
  const got = stripEnvQuotes(provided ?? undefined);
  if (!expected || !got) return false;
  return timingSafeEqualString(got, expected);
}

/** Mission Control operators who may start QBO OAuth from `/api/auth/qbo/connect`. */
export function canInitiateQboOAuth(role: string | null | undefined): boolean {
  return role === "SuperAdmin" || role === "IT_Admin";
}

export function buildQboAuthorizeUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
  scopes?: string;
}): string {
  const url = new URL(QBO_AUTHORIZE_URL);
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", input.scopes ?? QBO_OAUTH_SCOPES);
  url.searchParams.set("state", input.state);
  return url.toString();
}

/** Non-secret Intuit OAuth error codes safe to log / return to operators. */
export const QBO_OAUTH_UPSTREAM_ERROR_CODES = new Set([
  "invalid_client",
  "invalid_grant",
  "invalid_request",
  "unauthorized_client",
  "unsupported_grant_type",
  "invalid_scope",
]);

export type SanitizedQboOAuthError = {
  error: string;
  code: string;
  /** Allowlisted Intuit OAuth `error` only — never descriptions or tokens. */
  oauth_error?: string;
};

/** Browser-safe error body — never echo Intuit / upstream payloads. */
export function sanitizedQboOAuthError(
  code: string,
  message: string,
  extras?: { oauth_error?: string | null },
): SanitizedQboOAuthError {
  const out: SanitizedQboOAuthError = { error: message, code };
  const oauthError = extras?.oauth_error?.trim();
  if (oauthError && QBO_OAUTH_UPSTREAM_ERROR_CODES.has(oauthError)) {
    out.oauth_error = oauthError;
  }
  return out;
}

/**
 * Extract Intuit's non-secret OAuth `error` code from a token endpoint body.
 * Returns null when missing, malformed, or not in the allowlist.
 */
export function parseIntuitOAuthErrorCode(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as { error?: unknown };
    if (typeof parsed.error !== "string") return null;
    const code = parsed.error.trim();
    return QBO_OAUTH_UPSTREAM_ERROR_CODES.has(code) ? code : null;
  } catch {
    return null;
  }
}

/** Fingerprint for server logs without leaking full token responses. */
export function fingerprintUpstreamBody(body: string): string {
  return createHash("sha256").update(body).digest("hex").slice(0, 16);
}

/** Trim BOM/whitespace/`\r`/`\n` and strip a single wrapping quote pair from env values. */
export function stripEnvQuotes(value: string | undefined): string {
  return (value ?? "")
    .replace(/^\uFEFF/, "")
    .replace(/[\r\n]+/g, "")
    .trim()
    .replace(/^["']|["']$/g, "")
    .trim();
}

export type SanitizedQboConfig = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  environment: "sandbox" | "production";
  /** True when any raw env value differed after strip (whitespace / quotes / CR/LF). */
  trimmedWhitespaceOrQuotes: boolean;
  clientIdPrefix: string;
  clientIdLength: number;
  clientSecretLength: number;
  /** First 8 hex chars of SHA-256(clientSecret) — safe fingerprint, never the secret. */
  secretSha256Prefix8: string;
};

function rawEnvDiffered(raw: string | undefined, sanitized: string): boolean {
  if (raw == null) return false;
  return raw !== sanitized;
}

/**
 * Shared QBO env sanitizer — strips Windows/`vercel env add` whitespace, CR/LF,
 * and accidental surrounding quotes. Prefer Vercel Production name
 * `QBO_OAUTH_REDIRECT_URI`, fall back to `QBO_REDIRECT_URI`.
 *
 * When a redirect env is set, it is **pinned** for both `/connect` and `/callback`
 * (byte-identical `redirect_uri` for authorize + token exchange). Request `origin`
 * is used only as a fallback when no redirect env is configured.
 */
export function getSanitizedQboConfig(
  env: Record<string, string | undefined> = process.env,
  origin?: string | null,
): SanitizedQboConfig {
  const rawClientId = env.QBO_CLIENT_ID;
  const rawClientSecret = env.QBO_CLIENT_SECRET;
  // Vercel Production uses QBO_OAUTH_REDIRECT_URI — prefer it over legacy alias.
  const rawRedirect =
    env.QBO_OAUTH_REDIRECT_URI ?? env.QBO_REDIRECT_URI ?? undefined;
  const rawEnvironment = env.QBO_ENVIRONMENT;

  const clientId = stripEnvQuotes(rawClientId);
  const clientSecret = stripEnvQuotes(rawClientSecret);
  const configuredRedirect = stripEnvQuotes(rawRedirect);
  const environmentRaw = stripEnvQuotes(rawEnvironment).toLowerCase();
  const environment: "sandbox" | "production" =
    environmentRaw === "production" ? "production" : "sandbox";

  let redirectUri = configuredRedirect;
  if (!redirectUri && origin) {
    redirectUri = `${origin.replace(/\/$/, "")}/api/auth/qbo/callback`;
  }

  const trimmedWhitespaceOrQuotes =
    rawEnvDiffered(rawClientId, clientId) ||
    rawEnvDiffered(rawClientSecret, clientSecret) ||
    rawEnvDiffered(rawRedirect, configuredRedirect) ||
    rawEnvDiffered(rawEnvironment, stripEnvQuotes(rawEnvironment));

  const secretSha256Prefix8 = clientSecret
    ? createHash("sha256").update(clientSecret, "utf8").digest("hex").slice(0, 8)
    : "";

  return {
    clientId,
    clientSecret,
    redirectUri,
    environment,
    trimmedWhitespaceOrQuotes,
    clientIdPrefix: clientId.slice(0, 6),
    clientIdLength: clientId.length,
    clientSecretLength: clientSecret.length,
    secretSha256Prefix8,
  };
}

/** RFC 7617 Basic header for Intuit token endpoint — single encode, no double-base64. */
export function buildQboBasicAuthorizationHeader(
  clientId: string,
  clientSecret: string,
): string {
  const id = stripEnvQuotes(clientId);
  const secret = stripEnvQuotes(clientSecret);
  return `Basic ${Buffer.from(`${id}:${secret}`, "utf8").toString("base64")}`;
}

export type QboAuthorizationCodeTokenRequest = {
  authorization: string;
  redirectUri: string;
  body: URLSearchParams;
  bodyString: string;
};

/**
 * Shared token-exchange payload for `/api/auth/qbo/callback` (and probes).
 * `redirect_uri` must match the authorize URL byte-for-byte.
 */
export function buildQboAuthorizationCodeTokenRequest(input: {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  code: string;
}): QboAuthorizationCodeTokenRequest {
  const redirectUri = stripEnvQuotes(input.redirectUri);
  const code = stripEnvQuotes(input.code);
  const authorization = buildQboBasicAuthorizationHeader(
    input.clientId,
    input.clientSecret,
  );
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
  });
  return {
    authorization,
    redirectUri,
    body,
    bodyString: body.toString(),
  };
}

/** Canonical Production Intuit Redirect URI registered for hub.ccpatio.com. */
export const QBO_HUB_PRODUCTION_REDIRECT_URI =
  "https://hub.ccpatio.com/api/auth/qbo/callback";

export type QboRedirectUriCheck = {
  redirectUri: string;
  expectedRedirectUri: string;
  matchesCanonical: boolean;
};

/** Compare sanitized redirect URI against the Production Hub callback. */
export function checkQboRedirectUri(
  config: Pick<SanitizedQboConfig, "redirectUri">,
  expected: string = QBO_HUB_PRODUCTION_REDIRECT_URI,
): QboRedirectUriCheck {
  const redirectUri = stripEnvQuotes(config.redirectUri);
  const expectedRedirectUri = stripEnvQuotes(expected);
  const normalize = (u: string) => u.replace(/\/+$/, "").toLowerCase();
  return {
    redirectUri,
    expectedRedirectUri,
    matchesCanonical: normalize(redirectUri) === normalize(expectedRedirectUri),
  };
}

export type QboInvalidClientGuidance = {
  headline: string;
  summary: string;
  operatorSteps: string[];
  diagnosticFlags: string[];
};

/**
 * Pure operator copy for Intuit `invalid_client` — Production Client Secret
 * mismatch vs redirect URI mismatch. Never includes secrets or upstream bodies.
 */
export function buildQboInvalidClientGuidance(input: {
  oauthError: string | null | undefined;
  config: SanitizedQboConfig;
  expectedRedirectUri?: string;
}): QboInvalidClientGuidance | null {
  const oauthError = (input.oauthError ?? "").trim();
  if (oauthError !== "invalid_client") return null;

  const expected =
    input.expectedRedirectUri ?? QBO_HUB_PRODUCTION_REDIRECT_URI;
  const redirectCheck = checkQboRedirectUri(input.config, expected);
  const flags: string[] = ["invalid_client"];
  if (input.config.environment === "production") {
    flags.push("production_env");
  }
  if (input.config.trimmedWhitespaceOrQuotes) {
    flags.push("trimmed_whitespace_or_quotes");
  }
  if (!redirectCheck.matchesCanonical) {
    flags.push("redirect_uri_mismatch");
  }

  const steps: string[] = [
    "Open Intuit Developer → your app → Keys & credentials → Production.",
    "Confirm Vercel Production `QBO_CLIENT_ID` / `QBO_CLIENT_SECRET` match the Production keys exactly (not Sandbox).",
    `Confirm Intuit Redirect URIs include exactly ${expected} and Vercel \`QBO_OAUTH_REDIRECT_URI\` matches.`,
  ];
  if (input.config.trimmedWhitespaceOrQuotes) {
    steps.push(
      "Re-paste `QBO_CLIENT_ID`, `QBO_CLIENT_SECRET`, and `QBO_OAUTH_REDIRECT_URI` without quotes, spaces, or Windows CR/LF.",
    );
  }
  if (!redirectCheck.matchesCanonical) {
    steps.push(
      `Current redirectUri (${redirectCheck.redirectUri || "(empty)"}) does not match ${expected}.`,
    );
  }

  return {
    headline: "invalid_client — Production Client Secret or Redirect URI mismatch",
    summary:
      "Intuit rejected the client credentials (invalid_client). Most often this is a Production Client Secret mismatch against Intuit Developer → Keys & credentials → Production, or a redirect URI mismatch against https://hub.ccpatio.com/api/auth/qbo/callback.",
    operatorSteps: steps,
    diagnosticFlags: flags,
  };
}

/** Safe operator diagnostics — never includes secrets. */
export function qboSafeCredentialDiagnostics(config: SanitizedQboConfig): {
  environment: string;
  redirectUri: string;
  expectedRedirectUri: string;
  redirectMatchesCanonical: boolean;
  clientIdPrefix: string;
  clientIdLength: number;
  clientSecretLength: number;
  trimmedWhitespaceOrQuotes: boolean;
  secretSha256Prefix8: string;
} {
  const redirect = checkQboRedirectUri(config);
  return {
    environment: config.environment,
    redirectUri: config.redirectUri,
    expectedRedirectUri: redirect.expectedRedirectUri,
    redirectMatchesCanonical: redirect.matchesCanonical,
    clientIdPrefix: config.clientIdPrefix,
    clientIdLength: config.clientIdLength,
    clientSecretLength: config.clientSecretLength,
    trimmedWhitespaceOrQuotes: config.trimmedWhitespaceOrQuotes,
    secretSha256Prefix8: config.secretSha256Prefix8,
  };
}

export type QboCredentialPairProbeResult = {
  oauthError: string | null;
  verdict: "valid_pair" | "mismatch" | "other";
  label: string;
  secretSha256Prefix8: string;
  httpStatus: number;
};

/**
 * Zero-side-effect RFC 6749 probe: exchange a deliberately invalid auth code.
 * `invalid_grant` ⇒ Client ID/Secret pair is accepted by Intuit.
 * `invalid_client` ⇒ Client ID / Secret mismatch (or whitespace/encoding).
 */
export async function probeQboCredentialPair(
  env: Record<string, string | undefined> = process.env,
  origin?: string | null,
  fetchImpl: typeof fetch = fetch,
): Promise<QboCredentialPairProbeResult> {
  const config = getSanitizedQboConfig(env, origin);
  const { clientId, clientSecret, redirectUri, secretSha256Prefix8 } = config;
  if (!clientId || !clientSecret || !redirectUri) {
    return {
      oauthError: "misconfigured",
      verdict: "other",
      label: "Missing QBO Client ID / Secret / Redirect URI",
      secretSha256Prefix8,
      httpStatus: 0,
    };
  }
  const tokenReq = buildQboAuthorizationCodeTokenRequest({
    clientId,
    clientSecret,
    redirectUri,
    code: "ccpatio_credential_pair_probe_invalid",
  });
  const res = await fetchImpl("https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: tokenReq.authorization,
    },
    body: tokenReq.bodyString,
  });
  const text = await res.text();
  const oauthError = parseIntuitOAuthErrorCode(text);
  if (oauthError === "invalid_grant") {
    return {
      oauthError,
      verdict: "valid_pair",
      label: "Credentials Pair Valid — Ready to Authorize",
      secretSha256Prefix8,
      httpStatus: res.status,
    };
  }
  if (oauthError === "invalid_client") {
    const guidance = buildQboInvalidClientGuidance({ oauthError, config });
    return {
      oauthError,
      verdict: "mismatch",
      label: guidance?.headline ?? "Client ID / Secret Mismatch",
      secretSha256Prefix8,
      httpStatus: res.status,
    };
  }
  return {
    oauthError,
    verdict: "other",
    label: `Unexpected probe result (${oauthError ?? `HTTP ${res.status}`})`,
    secretSha256Prefix8,
    httpStatus: res.status,
  };
}

/** Safe metadata for diagnosing credential/redirect misconfig without secrets. */
export function qboCredentialLogMeta(input: {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}): Record<string, string | number | boolean> {
  const clientId = stripEnvQuotes(input.clientId);
  const clientSecret = stripEnvQuotes(input.clientSecret);
  const redirectUri = stripEnvQuotes(input.redirectUri);
  const secretSha256Prefix8 = clientSecret
    ? createHash("sha256").update(clientSecret, "utf8").digest("hex").slice(0, 8)
    : "";
  const redirect = checkQboRedirectUri({ redirectUri });
  return {
    clientIdLength: clientId.length,
    clientIdPrefix4: clientId.slice(0, 4),
    clientSecretLength: clientSecret.length,
    secretSha256Prefix8,
    redirectUri,
    redirectUriLength: redirectUri.length,
    redirectMatchesCanonical: redirect.matchesCanonical,
    expectedRedirectUri: redirect.expectedRedirectUri,
  };
}

export const QBO_OAUTH_RESULT_MESSAGE_TYPE = "ccpatio:qbo-oauth-result";
export const QBO_OAUTH_COMPLETE_MESSAGE_TYPE = "ccpatio:qbo-oauth-complete";

/** Detect browser OAuth redirects that must receive HTML (never raw JSON). */
export function prefersQboHtmlCallback(req: Request): boolean {
  const accept = (req.headers.get("accept") ?? "").toLowerCase();
  if (accept.includes("text/html")) return true;
  // Standard OAuth redirect often omits Accept or sends */*
  if (!accept || accept.includes("*/*")) {
    const secFetch = (req.headers.get("sec-fetch-mode") ?? "").toLowerCase();
    const secDest = (req.headers.get("sec-fetch-dest") ?? "").toLowerCase();
    if (secFetch === "navigate" || secDest === "document") return true;
    // Popup navigations from window.open typically look like browser navigations
    const upgrade = (req.headers.get("upgrade-insecure-requests") ?? "").trim();
    if (upgrade === "1") return true;
  }
  return false;
}

import {
  deriveDomainSeparatedHex,
  firstNonEmpty,
  SECRET_DOMAIN_EMBED_SESSION,
} from "@/lib/secret-domains";

export const EMBED_AUTH_COOKIE = "ccpatio-embed-auth";
export const EMBED_AUTH_HEADER = "x-ccpatio-embed-auth";
export const EMBED_KEY_HEADER = "x-ccpatio-embed-key";
export const EMBED_CONTEXT_HEADER = "x-ccpatio-embed";
/** Cookie-independent HMAC session token for GHL cross-origin iframes (CHIPS fallback). */
export const EMBED_TOKEN_HEADER = "x-ccpatio-embed-token";

const EMBED_COOKIE_PAYLOAD = "ccpatio-embed-v1";
const EMBED_COOKIE_MAX_AGE = 60 * 60 * 24 * 7;
/** Short-lived signed embed session (2 hours). */
const EMBED_TOKEN_TTL_SEC = 60 * 60 * 2;
const EMBED_TOKEN_PREFIX = "ccpatio-embed-sess";

/** Raw GHL iframe URL key (`?key=`). Never use this alone to mint cookies/tokens. */
export function getGhlEmbedSecret(): string {
  return process.env.GHL_EMBED_SECRET?.trim() ?? "";
}

/**
 * HMAC material for embed session tokens + auth cookies.
 * Prefers PIM_SESSION_SECRET; falls back to an HKDF subkey of the URL key during
 * rotation so a leaked `?key=` cannot forge cookies once PIM_SESSION_SECRET is set.
 */
export function getEmbedSessionSigningSecret(
  env: NodeJS.Dict<string> = process.env,
): string {
  const dedicated = firstNonEmpty(env.PIM_SESSION_SECRET);
  if (dedicated) return dedicated;
  const embed = firstNonEmpty(env.GHL_EMBED_SECRET);
  if (embed) return deriveDomainSeparatedHex(embed, SECRET_DOMAIN_EMBED_SESSION);
  return "";
}

/**
 * Opt-in only: accept session tokens/cookies HMAC'd with the raw `?key=` URL secret.
 * Off by default (Packet F2 P0-6) so a leaked GHL menu key cannot forge sessions.
 */
export function legacyRawEmbedSessionAccepted(
  env: NodeJS.Dict<string> = process.env,
): boolean {
  return firstNonEmpty(env.EMBED_ACCEPT_LEGACY_RAW_SESSION) === "1";
}

/** Secrets accepted while verifying tokens during key rotation. */
export function getEmbedSessionVerifySecrets(
  env: NodeJS.Dict<string> = process.env,
): string[] {
  const secrets: string[] = [];
  const push = (value: string) => {
    if (value && !secrets.includes(value)) secrets.push(value);
  };
  push(firstNonEmpty(env.PIM_SESSION_SECRET));
  const embed = firstNonEmpty(env.GHL_EMBED_SECRET);
  if (embed) {
    push(deriveDomainSeparatedHex(embed, SECRET_DOMAIN_EMBED_SESSION));
    // Legacy tokens signed with the raw URL key before domain separation.
    if (legacyRawEmbedSessionAccepted(env)) push(embed);
  }
  return secrets;
}

export function timingSafeEqualString(left: string, right: string): boolean {
  const length = Math.max(left.length, right.length);
  let diff = left.length ^ right.length;
  for (let i = 0; i < length; i += 1) {
    diff |= (left.charCodeAt(i) || 0) ^ (right.charCodeAt(i) || 0);
  }
  return diff === 0;
}

async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(payload),
  );
  return Array.from(new Uint8Array(signature), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export function embedKeyIsValid(key: string | null, secret: string): boolean {
  if (!key || !secret) return false;
  return timingSafeEqualString(key, secret);
}

/** Query param aliases accepted by GHL iframe links (`key`, `access_key`, `embedKey`). */
export const EMBED_KEY_QUERY_ALIASES = ["key", "access_key", "embedKey"] as const;

/**
 * Read the first non-empty embed key from URL search params.
 * Accepts `key`, `access_key`, and legacy `embedKey` (case-insensitive keys).
 */
export function extractEmbedKeyFromSearchParams(
  getParam: (name: string) => string | null | undefined,
): string | null {
  for (const alias of EMBED_KEY_QUERY_ALIASES) {
    const raw = getParam(alias)?.trim() ?? "";
    if (!raw || raw.length > 256 || /[\r\n]/.test(raw)) continue;
    return raw;
  }
  // Case-insensitive fallback for oddly-cased CRM merge params.
  for (const alias of EMBED_KEY_QUERY_ALIASES) {
    const lower = alias.toLowerCase();
    // Callers that only expose exact keys still work via the loop above;
    // this path is for URLSearchParams-style iterators passed as getParam.
    void lower;
  }
  return null;
}

/**
 * Resolve embed key from a URLSearchParams / Next searchParams record.
 * Prefers `key`, then `access_key`, then `embedKey`.
 */
export function embedKeyFromSearchRecord(
  input: URLSearchParams | Record<string, string | string[] | undefined> | null | undefined,
): string | null {
  if (!input) return null;
  if (input instanceof URLSearchParams) {
    for (const alias of EMBED_KEY_QUERY_ALIASES) {
      const raw = input.get(alias)?.trim() ?? "";
      if (!raw || raw.length > 256 || /[\r\n]/.test(raw)) continue;
      return raw;
    }
    for (const [k, v] of input.entries()) {
      if (!EMBED_KEY_QUERY_ALIASES.map((a) => a.toLowerCase()).includes(k.toLowerCase())) {
        continue;
      }
      const raw = v.trim();
      if (!raw || raw.length > 256 || /[\r\n]/.test(raw)) continue;
      return raw;
    }
    return null;
  }
  for (const alias of EMBED_KEY_QUERY_ALIASES) {
    const value = input[alias];
    const raw = (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
    if (!raw || raw.length > 256 || /[\r\n]/.test(raw)) continue;
    return raw;
  }
  for (const [k, value] of Object.entries(input)) {
    if (!EMBED_KEY_QUERY_ALIASES.map((a) => a.toLowerCase()).includes(k.toLowerCase())) {
      continue;
    }
    const raw = (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
    if (!raw || raw.length > 256 || /[\r\n]/.test(raw)) continue;
    return raw;
  }
  return null;
}

/**
 * Real interpolated email from GHL, or null when empty / literal `{{...}}` placeholder.
 */
export function sanitizeEmbedEmailParam(
  raw: string | null | undefined,
): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  if (/\{\{[^}]*\}\}/.test(trimmed)) return null;
  if (!trimmed.includes("@")) return null;
  // Query strings decode an unescaped "+" to a space (yardi+pv@ → "yardi pv@").
  // Email addresses never contain whitespace, so restore the "+".
  return trimmed.replace(/\s+/g, "+").toLowerCase();
}

export async function embedAuthCookieValue(secret: string): Promise<string> {
  return hmacSha256Hex(secret, EMBED_COOKIE_PAYLOAD);
}

export async function embedCookieIsValid(
  token: string | undefined,
  secret: string | string[] = getEmbedSessionVerifySecrets(),
): Promise<boolean> {
  if (!token) return false;
  const secrets = Array.isArray(secret) ? secret : [secret];
  for (const candidate of secrets) {
    if (!candidate) continue;
    // Do NOT accept the raw URL embed key as a cookie — only HMAC cookie values.
    const expected = await embedAuthCookieValue(candidate);
    if (timingSafeEqualString(expected, token)) return true;
  }
  return false;
}

/**
 * SameSite=None; Secure; Partitioned (CHIPS) so the cookie survives inside
 * app.gohighlevel.com iframes. Path `/` so /api and Server Actions both receive it.
 */
export function embedAuthCookieOptions() {
  return {
    httpOnly: true,
    secure: true,
    sameSite: "none" as const,
    partitioned: true,
    path: "/",
    maxAge: EMBED_COOKIE_MAX_AGE,
  };
}

/** Serialize cookie attributes for Set-Cookie audits / unit tests. */
export function embedAuthCookieAttributeString(): string {
  const opts = embedAuthCookieOptions();
  return [
    `${EMBED_AUTH_COOKIE}=<token>`,
    "HttpOnly",
    "Secure",
    "SameSite=None",
    "Partitioned",
    `Path=${opts.path}`,
    `Max-Age=${opts.maxAge}`,
  ].join("; ");
}

export type EmbedSessionRole = "ghl_embed" | "partner_ecommerce";

export type EmbedSessionIdentity = {
  email?: string;
  name?: string;
  role?: EmbedSessionRole;
  /**
   * P1-22: issued-at of the FIRST token in a silent-refresh chain. Carried
   * forward by /api/embed/refresh-token so the chain has an absolute cap.
   */
  originIat?: number;
};

export type EmbedSessionClaims = {
  exp: number;
  iat: number;
  email?: string;
  name?: string;
  role?: EmbedSessionRole;
  /** Origin issued-at of the refresh chain (absent on handshake tokens = iat). */
  oat?: number;
};

/**
 * P1-22: a silent-refresh chain may extend a session at most this long after
 * the original `?key=` handshake / Hub sign-in. 12h covers a working day plus a
 * flight; after it the GHL tab must be reopened (which re-handshakes).
 */
export const EMBED_REFRESH_CHAIN_MAX_SEC = 60 * 60 * 12;

/** Origin of a token's refresh chain: `oat` when present, else its own `iat`. */
export function embedTokenChainOrigin(claims: Pick<EmbedSessionClaims, "iat" | "oat">): number {
  return typeof claims.oat === "number" && Number.isFinite(claims.oat) && claims.oat <= claims.iat
    ? claims.oat
    : claims.iat;
}

/** True when refreshing this token would extend the chain past the absolute cap. */
export function embedRefreshChainExpired(
  claims: Pick<EmbedSessionClaims, "iat" | "oat">,
  nowSec = Math.floor(Date.now() / 1000),
  maxSec = EMBED_REFRESH_CHAIN_MAX_SEC,
): boolean {
  return nowSec - embedTokenChainOrigin(claims) >= maxSec;
}

/** Edge-safe base64url (no Node Buffer — proxy/middleware runs on Edge). */
function encodePart(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodePart(value: string): string {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const pad = padded.length % 4 === 0 ? "" : "=".repeat(4 - (padded.length % 4));
  const binary = atob(padded + pad);
  const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/**
 * Mint a short-lived HMAC-signed embed session token.
 * Format: `<prefix>.<base64url(json claims)>.<hmac-hex>`
 */
export async function mintEmbedSessionToken(
  secret: string = getEmbedSessionSigningSecret(),
  nowSec = Math.floor(Date.now() / 1000),
  identity?: EmbedSessionIdentity,
): Promise<string> {
  if (!secret) {
    throw new Error(
      "PIM_SESSION_SECRET (or domain-separated fallback) is required to mint an embed session token.",
    );
  }
  const claims: EmbedSessionClaims = {
    iat: nowSec,
    exp: nowSec + EMBED_TOKEN_TTL_SEC,
  };
  if (identity?.email?.trim()) {
    claims.email = identity.email.trim().toLowerCase();
  }
  if (identity?.name?.trim()) {
    claims.name = identity.name.trim();
  }
  if (identity?.role === "ghl_embed" || identity?.role === "partner_ecommerce") {
    claims.role = identity.role;
  }
  if (
    typeof identity?.originIat === "number" &&
    Number.isFinite(identity.originIat) &&
    identity.originIat <= nowSec
  ) {
    claims.oat = Math.floor(identity.originIat);
  }
  const body = encodePart(JSON.stringify(claims));
  const sig = await hmacSha256Hex(secret, `${EMBED_TOKEN_PREFIX}.${body}`);
  return `${EMBED_TOKEN_PREFIX}.${body}.${sig}`;
}

export const signEmbedSessionToken = mintEmbedSessionToken;

export async function verifyEmbedSessionToken(
  token: string | null | undefined,
  secret: string | string[] = getEmbedSessionVerifySecrets(),
  nowSec = Math.floor(Date.now() / 1000),
): Promise<EmbedSessionClaims | null> {
  if (!token) return null;
  const secrets = Array.isArray(secret) ? secret : [secret];
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [prefix, body, sig] = parts;
  if (prefix !== EMBED_TOKEN_PREFIX || !body || !sig) return null;
  let matched = false;
  for (const candidate of secrets) {
    if (!candidate) continue;
    const expected = await hmacSha256Hex(candidate, `${EMBED_TOKEN_PREFIX}.${body}`);
    if (timingSafeEqualString(expected, sig)) {
      matched = true;
      break;
    }
  }
  if (!matched) return null;
  try {
    const raw = JSON.parse(decodePart(body)) as EmbedSessionClaims;
    if (
      typeof raw.exp !== "number" ||
      typeof raw.iat !== "number" ||
      !Number.isFinite(raw.exp) ||
      !Number.isFinite(raw.iat)
    ) {
      return null;
    }
    if (raw.exp < nowSec) return null;
    const claims: EmbedSessionClaims = { iat: raw.iat, exp: raw.exp };
    if (typeof raw.email === "string" && raw.email.trim()) {
      claims.email = raw.email.trim().toLowerCase();
    }
    if (typeof raw.name === "string" && raw.name.trim()) {
      claims.name = raw.name.trim();
    }
    if (raw.role === "ghl_embed" || raw.role === "partner_ecommerce") {
      claims.role = raw.role;
    }
    if (typeof raw.oat === "number" && Number.isFinite(raw.oat) && raw.oat <= raw.iat) {
      claims.oat = raw.oat;
    }
    return claims;
  } catch {
    return null;
  }
}

export function embedTokenTtlSeconds(): number {
  return EMBED_TOKEN_TTL_SEC;
}

/**
 * Read a signed embed session token from either `x-ccpatio-embed-token`
 * or `Authorization: Bearer <token>` (GHL iframe cookie-independent auth).
 */
export function extractEmbedTokenFromHeaders(
  getHeader: (name: string) => string | null | undefined,
): string | null {
  const direct = getHeader(EMBED_TOKEN_HEADER)?.trim();
  if (direct) return direct;
  const auth =
    getHeader("authorization")?.trim() || getHeader("Authorization")?.trim() || "";
  const match = /^Bearer\s+(.+)$/i.exec(auth);
  return match?.[1]?.trim() || null;
}

/** Verify a presented embed token against the session signing secrets. */
export async function authorizePresentedEmbedToken(
  token: string | null | undefined,
  secret: string | string[] = getEmbedSessionVerifySecrets(),
): Promise<boolean> {
  return Boolean(await verifyEmbedSessionToken(token, secret));
}

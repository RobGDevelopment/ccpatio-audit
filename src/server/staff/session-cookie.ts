/**
 * 30-day iframe-safe CHIPS staff session cookie (`ccpatio_staff_session`).
 * HttpOnly; Secure; SameSite=None; Partitioned — survives GHL custom-menu iframes.
 */

import {
  deriveDomainSeparatedHex,
  firstNonEmpty,
  SECRET_DOMAIN_EMBED_SESSION,
} from "@/lib/secret-domains";
import { timingSafeEqualString } from "@/lib/embed-auth";
import type { HubStaffRole } from "@/server/staff/roles";
import { isHubStaffRole } from "@/server/staff/roles";

export const STAFF_SESSION_COOKIE = "ccpatio_staff_session";
export const STAFF_SESSION_MAX_AGE_SEC = 60 * 60 * 24 * 30; // 30 days
const STAFF_SESSION_PREFIX = "ccpatio-staff-sess";
const STAFF_SESSION_DOMAIN = "ccpatio-staff-session-hmac-v1";

export type StaffSessionClaims = {
  staffId: string;
  email: string;
  displayName: string;
  role: HubStaffRole;
  iat: number;
  exp: number;
};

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

/** Prefer PIM_SESSION_SECRET; fall back to domain-separated GHL embed secret. */
export function getStaffSessionSigningSecret(
  env: NodeJS.Dict<string> = process.env,
): string {
  const dedicated = firstNonEmpty(env.PIM_SESSION_SECRET);
  if (dedicated) {
    return deriveDomainSeparatedHex(dedicated, STAFF_SESSION_DOMAIN);
  }
  const embed = firstNonEmpty(env.GHL_EMBED_SECRET);
  if (embed) {
    return deriveDomainSeparatedHex(
      deriveDomainSeparatedHex(embed, SECRET_DOMAIN_EMBED_SESSION),
      STAFF_SESSION_DOMAIN,
    );
  }
  return "";
}

export function getStaffSessionVerifySecrets(
  env: NodeJS.Dict<string> = process.env,
): string[] {
  const secrets: string[] = [];
  const push = (value: string) => {
    if (value && !secrets.includes(value)) secrets.push(value);
  };
  push(getStaffSessionSigningSecret(env));
  return secrets;
}

export async function mintStaffSessionCookie(
  claims: Omit<StaffSessionClaims, "iat" | "exp">,
  nowSec = Math.floor(Date.now() / 1000),
  secret: string = getStaffSessionSigningSecret(),
): Promise<string> {
  if (!secret) {
    throw new Error("Staff session signing secret is not configured.");
  }
  const full: StaffSessionClaims = {
    staffId: claims.staffId,
    email: claims.email.trim().toLowerCase(),
    displayName: claims.displayName.trim(),
    role: claims.role,
    iat: nowSec,
    exp: nowSec + STAFF_SESSION_MAX_AGE_SEC,
  };
  const body = encodePart(JSON.stringify(full));
  const sig = await hmacSha256Hex(secret, `${STAFF_SESSION_PREFIX}.${body}`);
  return `${STAFF_SESSION_PREFIX}.${body}.${sig}`;
}

export async function verifyStaffSessionCookie(
  token: string | null | undefined,
  secret: string | string[] = getStaffSessionVerifySecrets(),
  nowSec = Math.floor(Date.now() / 1000),
): Promise<StaffSessionClaims | null> {
  if (!token) return null;
  const secrets = Array.isArray(secret) ? secret : [secret];
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [prefix, body, sig] = parts;
  if (prefix !== STAFF_SESSION_PREFIX || !body || !sig) return null;
  let matched = false;
  for (const candidate of secrets) {
    if (!candidate) continue;
    const expected = await hmacSha256Hex(candidate, `${STAFF_SESSION_PREFIX}.${body}`);
    if (timingSafeEqualString(expected, sig)) {
      matched = true;
      break;
    }
  }
  if (!matched) return null;
  try {
    const raw = JSON.parse(decodePart(body)) as Partial<StaffSessionClaims>;
    if (
      typeof raw.exp !== "number" ||
      typeof raw.iat !== "number" ||
      !Number.isFinite(raw.exp) ||
      !Number.isFinite(raw.iat) ||
      raw.exp < nowSec
    ) {
      return null;
    }
    if (
      typeof raw.staffId !== "string" ||
      typeof raw.email !== "string" ||
      typeof raw.displayName !== "string" ||
      !isHubStaffRole(raw.role)
    ) {
      return null;
    }
    return {
      staffId: raw.staffId,
      email: raw.email.trim().toLowerCase(),
      displayName: raw.displayName.trim(),
      role: raw.role,
      iat: raw.iat,
      exp: raw.exp,
    };
  } catch {
    return null;
  }
}

/** CHIPS cookie options for GHL iframes. */
export function staffSessionCookieOptions() {
  return {
    httpOnly: true,
    secure: true,
    sameSite: "none" as const,
    partitioned: true,
    path: "/",
    maxAge: STAFF_SESSION_MAX_AGE_SEC,
  };
}

export function staffSessionCookieAttributeString(): string {
  const opts = staffSessionCookieOptions();
  return [
    `${STAFF_SESSION_COOKIE}=<token>`,
    "HttpOnly",
    "Secure",
    "SameSite=None",
    "Partitioned",
    `Path=${opts.path}`,
    `Max-Age=${opts.maxAge}`,
  ].join("; ");
}

export function readCookieFromHeader(
  cookieHeader: string | null | undefined,
  name: string,
): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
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

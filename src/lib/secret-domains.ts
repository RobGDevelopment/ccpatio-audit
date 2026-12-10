/**
 * Domain-separated cryptographic material for Hub secrets.
 *
 * Dedicated env keys are preferred. When a dedicated key is absent during
 * rotation, callers may fall back to HKDF subkeys derived from a *different*
 * master — never reuse the raw GHL URL embed key (`GHL_EMBED_SECRET`) for
 * cookie HMAC, handoff minting, or vendor_credentials decryption.
 */
import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

export const SECRET_DOMAIN_EMBED_SESSION = "ccpatio-embed-session-hmac-v1";
export const SECRET_DOMAIN_PARTNER_CHECKIN = "ccpatio-partner-checkin-hmac-v1";
export const SECRET_DOMAIN_HANDOFF = "ccpatio-primeview-handoff-v1";
export const SECRET_DOMAIN_VENDOR_CREDS = "ccpatio-vendor-credentials-aes-v1";

export function deriveDomainSeparatedHex(
  master: string,
  purpose: string,
  length = 32,
): string {
  if (!master) return "";
  return Buffer.from(
    hkdfSync("sha256", master, "ccpatio-hub", purpose, length),
  ).toString("hex");
}

export function firstNonEmpty(...values: Array<string | null | undefined>): string {
  for (const value of values) {
    const clean = (value ?? "").trim();
    if (clean) return clean;
  }
  return "";
}

/** Constant-time compare for equal-length secrets; false when either is empty. */
export function timingSafeEqualUtf8(a: string, b: string): boolean {
  if (!a || !b) return false;
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/**
 * Legacy deterministic handoff material (pre-domain-separation). Kept only as a
 * *read* fallback during rotation — never preferred for minting.
 */
export function legacyHmacHex(master: string, purpose: string): string {
  if (!master) return "";
  return createHmac("sha256", master).update(purpose).digest("hex");
}

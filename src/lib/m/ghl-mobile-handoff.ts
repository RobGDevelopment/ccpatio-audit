/**
 * Phase 5 GoHighLevel mobile hand-off and phone link sanitizers.
 *
 * Server-only helper (imports `CCPATIO_GHL_LOCATION_ID` from `roles.ts`, so client
 * components MUST NOT import this module; compute links on the server and pass strings down).
 */
import { CCPATIO_GHL_LOCATION_ID } from "@/server/staff/roles";

const GHL_APP_ORIGIN = "https://app.gohighlevel.com";
const SAFE_GHL_ID_RE = /^[A-Za-z0-9_-]{6,64}$/;

export type GhlMobileHandoff = {
  locationId: string;
  appUrl: string;
  contactUrl: string | null;
  opportunityUrl: string | null;
  primaryUrl: string;
  telHref: string | null;
  smsHref: string | null;
};

/** Allow-list safe HighLevel record IDs (rejects slashes, query injection, template tokens). */
export function isSafeGhlRecordId(raw: string | null | undefined): raw is string {
  const clean = (raw ?? "").trim();
  if (!clean || /\{\{[^}]*\}\}/.test(clean)) return false;
  return SAFE_GHL_ID_RE.test(clean);
}

/**
 * Normalize a phone string to strict E.164 (`+` + 10..15 digits).
 * Rejects letters, control characters, extension injection, and non-phone strings.
 */
export function sanitizePhoneE164(raw: string | null | undefined): string | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  // Refuse unexpected punctuation or letters (only digits, leading +, spaces, hyphens, parens, dots).
  if (!/^\+?[\d\s().-]+$/.test(trimmed)) return null;
  const hasPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/\D/g, "");
  if (hasPlus) {
    if (digits.length < 10 || digits.length > 15) return null;
    return `+${digits}`;
  }
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  if (digits.length >= 10 && digits.length <= 15) return `+${digits}`;
  return null;
}

export function buildTelHref(raw: string | null | undefined): string | null {
  const e164 = sanitizePhoneE164(raw);
  return e164 ? `tel:${e164}` : null;
}

export function buildSmsHref(raw: string | null | undefined): string | null {
  const e164 = sanitizePhoneE164(raw);
  return e164 ? `sms:${e164}` : null;
}

/** Build validated HighLevel deep links scoped to the CC Patio location. */
export function buildGhlMobileHandoff(input: {
  contactId?: string | null;
  opportunityId?: string | null;
  phone?: string | null;
  locationId?: string | null;
}): GhlMobileHandoff {
  const locationId = isSafeGhlRecordId(input.locationId)
    ? input.locationId.trim()
    : CCPATIO_GHL_LOCATION_ID;
  const encodedLoc = encodeURIComponent(locationId);
  const appUrl = `${GHL_APP_ORIGIN}/v2/location/${encodedLoc}/dashboard`;
  const contactUrl = isSafeGhlRecordId(input.contactId)
    ? `${GHL_APP_ORIGIN}/v2/location/${encodedLoc}/contacts/detail/${encodeURIComponent(input.contactId.trim())}`
    : null;
  const opportunityUrl = isSafeGhlRecordId(input.opportunityId)
    ? `${GHL_APP_ORIGIN}/v2/location/${encodedLoc}/opportunities/list?opportunityId=${encodeURIComponent(input.opportunityId.trim())}`
    : null;

  return {
    locationId,
    appUrl,
    contactUrl,
    opportunityUrl,
    primaryUrl: opportunityUrl ?? contactUrl ?? appUrl,
    telHref: buildTelHref(input.phone),
    smsHref: buildSmsHref(input.phone),
  };
}

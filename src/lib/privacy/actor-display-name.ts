/**
 * Phase 8 (O-6) — staff email → display name, before data reaches the browser.
 *
 * Pure and client-safe. No email address is hard-coded here: a display name is derived from the
 * local part of the address itself ("first.last+tag" → "First"). Values without an "@" pass
 * through unchanged, so sentinel markers such as `ecommerce:disabled` keep working.
 *
 * This is display data only. Server-side authorization always reads the signed session, never a
 * value that has been through this module.
 */

/** Non-global on purpose for `.test()`; use {@link EMAIL_IN_TEXT_GLOBAL} to replace. */
export const EMAIL_IN_TEXT = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const EMAIL_IN_TEXT_GLOBAL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const WHOLE_EMAIL = /^\s*[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\s*$/;

/** Generic fallback when the local part has no usable name token. */
export const STAFF_DISPLAY_FALLBACK = "Staff";

function titleCase(token: string): string {
  return token.charAt(0).toUpperCase() + token.slice(1).toLowerCase();
}

/**
 * "mia.smith+qa@x.invalid" → "Mia"; "ops_team@x.invalid" → "Ops"; "7@x.invalid" → "Staff".
 * Only the first alphabetic token of the local part is used, so no surname or tag leaks.
 */
export function displayNameFromEmail(email: string): string {
  const local = String(email).trim().split("@")[0] ?? "";
  const token = local.split(/[^A-Za-z]+/).find((t) => t.length >= 2);
  return token ? titleCase(token) : STAFF_DISPLAY_FALLBACK;
}

/** Display name for an actor value: email → name, anything else unchanged, null stays null. */
export function actorDisplayName(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const text = String(raw);
  if (!text.includes("@")) return text;
  if (WHOLE_EMAIL.test(text)) return displayNameFromEmail(text);
  return maskEmailsInText(text);
}

/** Replaces every email address inside free text with its display name. */
export function maskEmailsInText(text: string): string {
  return String(text).replace(EMAIL_IN_TEXT_GLOBAL, (m) => displayNameFromEmail(m));
}

/** Number of email addresses in a text blob (HTML, JSON, logs). */
export function countEmailAddresses(text: string): number {
  return (String(text).match(EMAIL_IN_TEXT_GLOBAL) ?? []).length;
}

/**
 * Object keys that carry an actor identity (`certifiedBy`, `uploadedBy`, `created_by`,
 * `approvedBy`, `actorEmail`, `updated_by_email`, `author_email`, …).
 */
const ACTOR_KEY = /(?:by|email|author|actor|editor|owner|reviewer)(?:_?(?:email|name))?$/i;

export function isActorKey(key: string): boolean {
  return ACTOR_KEY.test(key);
}

/**
 * Deep copy with every email in an actor field mapped to a display name. Strings outside actor
 * fields are mapped only when the whole value is an email (so URLs such as `photo@2x` image names inside
 * a longer path are never rewritten). Dates and other class instances are kept as they are.
 */
export function scrubActorEmails<T>(value: T, depth = 0): T {
  if (depth > 12 || value == null) return value;
  if (typeof value === "string") {
    return (WHOLE_EMAIL.test(value) ? displayNameFromEmail(value) : value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((v) => scrubActorEmails(v, depth + 1)) as unknown as T;
  }
  if (typeof value !== "object") return value;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === "string" && isActorKey(k)) out[k] = actorDisplayName(v);
    else out[k] = scrubActorEmails(v, depth + 1);
  }
  return out as T;
}

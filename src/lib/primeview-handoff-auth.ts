import { timingSafeEqualString } from "@/lib/embed-auth";
import {
  deriveDomainSeparatedHex,
  firstNonEmpty,
  legacyHmacHex,
  SECRET_DOMAIN_HANDOFF,
} from "@/lib/secret-domains";

export const PRIMEVIEW_HANDOFF_TOKEN_PURPOSE = "primeview-phase1-handoff-v1";
export const PRODUCTION_WOO_WEBHOOK_URL =
  "https://hub.ccpatio.com/api/webhooks/woocommerce";

/**
 * Deterministic HKDF material from a signing master — NOT from the raw GHL
 * URL embed key. Kept for local/dev when PRIMEVIEW_HANDOFF_TOKEN is unset.
 */
export function derivePrimeviewHandoffTokenFromSigningSecret(
  signingSecret: string,
): string {
  if (!signingSecret) return "";
  return deriveDomainSeparatedHex(signingSecret, SECRET_DOMAIN_HANDOFF);
}

/**
 * @deprecated Legacy HMAC from GHL_EMBED_SECRET. Read-fallback only during rotation.
 */
export function derivePrimeviewHandoffTokenFromEmbedSecret(
  embedSecret: string = process.env.GHL_EMBED_SECRET?.trim() ?? "",
): string {
  if (!embedSecret) return "";
  return legacyHmacHex(embedSecret, PRIMEVIEW_HANDOFF_TOKEN_PURPOSE);
}

export function resolveExpectedPrimeviewHandoffToken(
  env: NodeJS.Dict<string> = process.env,
): string {
  const explicit = firstNonEmpty(
    env.PRIMEVIEW_HANDOFF_TOKEN,
    env.PRIMEVIEW_HANDOFF_SIGNING_SECRET,
  );
  if (explicit) {
    // PRIMEVIEW_HANDOFF_TOKEN is the bearer itself; SIGNING_SECRET derives one.
    if (firstNonEmpty(env.PRIMEVIEW_HANDOFF_TOKEN)) {
      return firstNonEmpty(env.PRIMEVIEW_HANDOFF_TOKEN);
    }
    return derivePrimeviewHandoffTokenFromSigningSecret(explicit);
  }
  // Domain-separated derivation from PIM_SESSION_SECRET (never raw URL key).
  const pim = firstNonEmpty(env.PIM_SESSION_SECRET);
  if (pim) return derivePrimeviewHandoffTokenFromSigningSecret(pim);
  // Legacy read-fallback only (rotation window).
  return derivePrimeviewHandoffTokenFromEmbedSecret(
    firstNonEmpty(env.GHL_EMBED_SECRET),
  );
}

export type PrimeviewHandoffAuthResult =
  | { ok: true; token: string }
  | { ok: false; status: 401 | 403; reason: string };

/**
 * Timing-safe partner-token gate for `/partner/primeview-handoff` and download APIs.
 * Missing token → 401. Present but invalid → 403.
 */
export function authenticatePrimeviewHandoffToken(
  token: string | null | undefined,
  env: NodeJS.Dict<string> = process.env,
): PrimeviewHandoffAuthResult {
  const provided = typeof token === "string" ? token.trim() : "";
  if (!provided) {
    return { ok: false, status: 401, reason: "Missing partner handoff token." };
  }
  const candidates: string[] = [];
  const push = (value: string) => {
    if (value && !candidates.includes(value)) candidates.push(value);
  };
  push(firstNonEmpty(env.PRIMEVIEW_HANDOFF_TOKEN));
  const signing = firstNonEmpty(env.PRIMEVIEW_HANDOFF_SIGNING_SECRET);
  if (signing) push(derivePrimeviewHandoffTokenFromSigningSecret(signing));
  const pim = firstNonEmpty(env.PIM_SESSION_SECRET);
  if (pim) push(derivePrimeviewHandoffTokenFromSigningSecret(pim));
  // Legacy rotation fallback.
  push(
    derivePrimeviewHandoffTokenFromEmbedSecret(
      firstNonEmpty(env.GHL_EMBED_SECRET),
    ),
  );

  if (!candidates.length) {
    return {
      ok: false,
      status: 403,
      reason: "PrimeView handoff token is not configured on the Hub.",
    };
  }
  for (const expected of candidates) {
    if (timingSafeEqualString(provided, expected)) {
      return { ok: true, token: provided };
    }
  }
  return { ok: false, status: 403, reason: "Invalid partner handoff token." };
}

export function buildPrimeviewHandoffPath(token?: string): string {
  const t = (token ?? resolveExpectedPrimeviewHandoffToken()).trim();
  if (!t) return "/partner/primeview-handoff";
  return `/partner/primeview-handoff?token=${encodeURIComponent(t)}`;
}

export function downloadUrlForArtifact(
  artifact: "csv" | "spec" | "swatches" | "finishes",
  token: string,
): string {
  return `/api/partner/primeview-handoff/download?artifact=${artifact}&token=${encodeURIComponent(token)}`;
}

import {
  BACKOFFICE_ALLOWED_EMAIL,
  type BackofficeAccessDecision,
} from "@/server/backoffice/types";

/** Case-insensitive exact match for the single institutional principal. */
export function normalizeEmail(email: string | null | undefined): string {
  return (email ?? "").trim().toLowerCase();
}

export function isBackofficeAllowedEmail(
  email: string | null | undefined,
): boolean {
  return normalizeEmail(email) === BACKOFFICE_ALLOWED_EMAIL;
}

/**
 * Pure access decision used by proxy, RSC, API routes, and Vitest.
 * Super-admins other than rjg.cal@gmail.com are explicitly denied.
 *
 * - `requireAal2: false` (page shell): email allowlist only; `needsMfa` signals step-up UI.
 * - `requireAal2: true` (APIs / data): email + AAL2 both required for `allowed: true`.
 */
export function evaluateBackofficeAccess(input: {
  email: string | null | undefined;
  aal: "aal1" | "aal2" | null;
  hasTotpFactor: boolean;
  requireAal2?: boolean;
}): BackofficeAccessDecision {
  const email = normalizeEmail(input.email);
  const aal = input.aal;
  const hasTotpFactor = Boolean(input.hasTotpFactor);
  const requireAal2 = input.requireAal2 === true;

  if (!email) {
    return {
      allowed: false,
      reason: "unauthenticated",
      email: null,
      aal,
      hasTotpFactor,
    };
  }

  if (!isBackofficeAllowedEmail(email)) {
    return {
      allowed: false,
      reason: "email_denied",
      email,
      aal,
      hasTotpFactor,
    };
  }

  const resolvedAal: "aal1" | "aal2" = aal === "aal2" ? "aal2" : "aal1";

  if (requireAal2 && resolvedAal !== "aal2") {
    return {
      allowed: false,
      reason: "aal_required",
      email,
      aal: resolvedAal,
      hasTotpFactor,
    };
  }

  return {
    allowed: true,
    email,
    aal: resolvedAal,
    needsMfa: resolvedAal !== "aal2",
    hasTotpFactor,
  };
}

/** Launchpad discreet link visibility — email only (AAL checked on /backoffice). */
export function shouldShowBackofficeLaunchpadLink(
  email: string | null | undefined,
): boolean {
  return isBackofficeAllowedEmail(email);
}

export function isBackofficePath(pathname: string): boolean {
  return (
    pathname === "/backoffice" ||
    pathname.startsWith("/backoffice/") ||
    pathname === "/api/backoffice" ||
    pathname.startsWith("/api/backoffice/")
  );
}

export function backofficeForbiddenPayload(reason: string) {
  return {
    ok: false as const,
    error: "forbidden",
    message: "Backoffice access is restricted.",
    reason,
  };
}

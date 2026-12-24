/**
 * Guards for internal-only pages (/showroom, /tools/stock-checker) and
 * local QA / sandbox API endpoints (/api/qa-test, /api/qa/*, /api/sandbox/*).
 */
import type { PimSession } from "@/lib/pim-audit";
import {
  canAccessLaunchpadModule,
  isStorefrontPartnerEmail,
  resolveLaunchpadAccess,
} from "@/lib/launchpad-rbac";
import {
  canAccessEcommercePortal,
  canAccessFullMasterCatalog,
} from "@/server/ecommerce/ecommerce-32-finish-roster";

const PARTNER_RESTRICTED_INTERNAL_PREFIXES = [
  // Phase 2 phone shell: staff only. Every external partner (PrimeView approvers included)
  // gets a 403 on /m and /api/m; partners keep the desktop Partner Portal (leadership, Stage 4).
  "/m",
  "/api/m",
  "/embed/orders",
  "/embed/order-desk",
  "/embed/dispatch",
  "/embed/factory-bom",
  "/showroom",
  "/api/ecommerce/audit-log",
  "/api/embed/orders",
  "/backoffice",
  "/api/backoffice",
  "/mission-control",
  "/admin",
  "/api/auth/qbo",
] as const;

export const PUBLIC_UNAUTHENTICATED_API_PATHS = [
  "/api/health",
  "/api/build-version",
] as const;

export function isPublicUnauthenticatedApiPath(pathname: string): boolean {
  const clean = `/${pathname.trim().replace(/^\/+|\/+$/g, "")}`.toLowerCase();
  return PUBLIC_UNAUTHENTICATED_API_PATHS.some((p) => clean === p);
}

export function isPartnerRestrictedInternalPath(pathname: string): boolean {
  const clean = `/${pathname.trim().replace(/^\/+|\/+$/g, "")}`.toLowerCase();
  if (isPublicUnauthenticatedApiPath(clean)) return false;
  return PARTNER_RESTRICTED_INTERNAL_PREFIXES.some(
    (prefix) => clean === prefix || clean.startsWith(`${prefix}/`),
  );
}

/** Hub WOOHUB pages a storefront partner may open when the launchpad grants WOOHUB. */
const PARTNER_WOOHUB_TOOL_PREFIXES = ["/admin/sync-shipping"] as const;

/**
 * True only for a WOOHUB tool page AND an email the launchpad allowlist grants
 * WOOHUB (e.g. Yardi). Lifts the partner ringfence for that page alone; the
 * Supabase login and launchpad module gate still run after it. Every other
 * partner-restricted path (/admin/*, /showroom, /backoffice, …) is unaffected.
 */
export function isPartnerWoohubToolAccess(
  pathname: string,
  email: string | null | undefined,
): boolean {
  const clean = `/${pathname.trim().replace(/^\/+|\/+$/g, "")}`.toLowerCase();
  const isTool = PARTNER_WOOHUB_TOOL_PREFIXES.some(
    (prefix) => clean === prefix || clean.startsWith(`${prefix}/`),
  );
  if (!isTool) return false;
  const access = resolveLaunchpadAccess({ email, role: null });
  return access.approved && canAccessLaunchpadModule(access, "woohub");
}

/** Re-exported so callers keep one import site; the pure implementation lives in `@/lib/m/m-copy` (client-safe). */
export { safeMobileNextTarget } from "@/lib/m/m-copy";

export function isPartnerPrincipalForInternalRoutes(
  session: { email?: string | null; ghl_role?: string | null } | null | undefined,
): boolean {
  if (!session?.email) return false;
  const email = session.email.trim().toLowerCase();
  // Partner role claim ALWAYS wins — forged yardi@/johns@ handoff tokens stay
  // partner-scoped on fulfillment / Factory BOM / admin routes.
  if (session.ghl_role === "partner_ecommerce") return true;
  // Storefront partners stay ringfenced even when also on the full-catalog
  // email list (yardi@primeview.com): catalog yes, Showroom/Orders/backoffice no.
  // Only an explicit DB SuperAdmin role row elevates (owner decision, PR #3).
  if (isStorefrontPartnerEmail(email) && session.ghl_role !== "SuperAdmin") {
    return true;
  }
  if (canAccessFullMasterCatalog({ email, role: session.ghl_role ?? null })) {
    return false;
  }
  return email !== "ghl-embed@ccpatio.com" && !email.endsWith("@ccpatio.com");
}

export function isLocalhostHost(rawHost: string | null | undefined): boolean {
  const host = (rawHost ?? "").split(",")[0]?.trim().toLowerCase() ?? "";
  if (!host) return false;
  const hostname = host.startsWith("[")
    ? host.slice(1, host.indexOf("]"))
    : host.split(":")[0] ?? "";
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "0.0.0.0"
  );
}

export function isLocalhostRequest(request: Request): boolean {
  const forwarded = request.headers.get("x-forwarded-host");
  const host = request.headers.get("host");
  if (forwarded && isLocalhostHost(forwarded)) return true;
  if (host && isLocalhostHost(host)) return true;
  try {
    const u = new URL(request.url);
    return isLocalhostHost(u.hostname);
  } catch {
    return false;
  }
}

export function isAuthorizedPortalOperatorSession(
  session: PimSession | null | undefined,
): boolean {
  if (!session?.email) return false;
  const email = session.email.trim().toLowerCase();
  // Deny partners before any SuperAdmin email short-circuit.
  if (isPartnerPrincipalForInternalRoutes(session)) return false;
  if (
    canAccessFullMasterCatalog({
      email,
      role: session.ghl_role ?? null,
    })
  ) {
    return true;
  }
  if (email === "ghl-embed@ccpatio.com") return true;
  if (email.endsWith("@ccpatio.com")) return true;
  return canAccessEcommercePortal({
    email,
    role: session.ghl_role ?? null,
    embedSession: false,
  });
}

export function shouldHideInternalLedgerPillsForEmbedTopBar(input: {
  supabaseEmail?: string | null;
  supabaseRole?: string | null;
  embedClaims?: { email?: string | null; role?: string | null } | null;
}): boolean {
  const email = (input.supabaseEmail ?? "").trim().toLowerCase();
  const role = (input.supabaseRole ?? "").trim();
  if (email) {
    return isPartnerPrincipalForInternalRoutes({
      email,
      ghl_role: role || null,
    });
  }
  if (role === "partner_ecommerce") return true;
  if (input.embedClaims?.role === "partner_ecommerce") return true;
  if (input.embedClaims?.email) {
    return isPartnerPrincipalForInternalRoutes({
      email: input.embedClaims.email,
      ghl_role: input.embedClaims.role ?? null,
    });
  }
  return false;
}

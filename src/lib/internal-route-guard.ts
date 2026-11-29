/**
 * Guards for internal-only pages (/showroom, /tools/stock-checker) and
 * local QA / sandbox API endpoints (/api/qa-test, /api/qa/*, /api/sandbox/*).
 */
import type { PimSession } from "@/lib/pim-audit";
import { canAccessEcommercePortal } from "@/server/ecommerce/ecommerce-32-finish-roster";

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
  if (email === "ghl-embed@ccpatio.com") return true;
  if (email.endsWith("@ccpatio.com")) return true;
  if (session.ghl_role === "partner_ecommerce") return true;
  return canAccessEcommercePortal({
    email,
    role: session.ghl_role ?? null,
    embedSession: false,
  });
}

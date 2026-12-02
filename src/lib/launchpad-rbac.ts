/**
 * CC Patio Executive Launchpad — strict email/role → module allowlist.
 * Pure helpers (no I/O). Fail-closed: unknown emails get zero modules.
 * Does not read or write ledger / DOWNSTREAM_MUTATIONS / e-com sync modes.
 */

export type ActiveLaunchpadModuleId =
  | "dictionary"
  | "raw-materials"
  | "logistics"
  | "sync-shipping";

/** Retired launchpad cards — hidden on `/`, still route-mapped for 403 / super-admin continuity. */
export type RetiredLaunchpadModuleId =
  | "order-triage"
  | "quarantine"
  | "factory-bom"
  | "audit"
  | "path-a"
  | "health";

export type LaunchpadModuleId = ActiveLaunchpadModuleId | RetiredLaunchpadModuleId;

export const ACTIVE_LAUNCHPAD_MODULE_IDS: readonly ActiveLaunchpadModuleId[] = [
  "dictionary",
  "raw-materials",
  "logistics",
  "sync-shipping",
] as const;

export const RETIRED_LAUNCHPAD_MODULE_IDS: readonly RetiredLaunchpadModuleId[] = [
  "order-triage",
  "quarantine",
  "factory-bom",
  "audit",
  "path-a",
  "health",
] as const;

const ALL_ACTIVE = [...ACTIVE_LAUNCHPAD_MODULE_IDS] as ActiveLaunchpadModuleId[];
const ALL_MODULES = [
  ...ACTIVE_LAUNCHPAD_MODULE_IDS,
  ...RETIRED_LAUNCHPAD_MODULE_IDS,
] as LaunchpadModuleId[];

/** Catalog / ops cards (no Sync & Shipping Bridge). */
const CATALOG_OPS_MODULES: readonly ActiveLaunchpadModuleId[] = [
  "dictionary",
  "raw-materials",
  "logistics",
] as const;

/** External Woo/shipping bridge operators (Yardi / PrimeView). */
const EXTERNAL_DEV_MODULES: readonly ActiveLaunchpadModuleId[] = [
  "sync-shipping",
] as const;

/**
 * Explicit hub allowlist. Only these emails (plus SuperAdmin / IT_Admin roles)
 * may use the Executive Launchpad. Any other authenticated email is unauthorized.
 */
export const LAUNCHPAD_SUPER_ADMIN_EMAILS = [
  "rjg.cal@gmail.com",
  "rob@ccpatio.com",
  "robert@ccpatio.com",
  /** Local Playwright / Vitest god-mode principal. */
  "godmode@ccpatio.com",
] as const;

export const LAUNCHPAD_CATALOG_OPS_EMAILS = [
  "mia@ccpatio.com",
  "john@ccpatio.com",
  "kian@ccpatio.com",
  "alejandra@ccpatio.com",
  "paula@ccpatio.com",
] as const;

export const LAUNCHPAD_EXTERNAL_DEV_EMAILS = [
  "yardi@primeview.com",
  "john@primeview.com",
] as const;

export type LaunchpadAccess = {
  email: string;
  approved: boolean;
  /** True when SuperAdmin / IT_Admin role or super-admin email. */
  isSuperAdmin: boolean;
  modules: readonly LaunchpadModuleId[];
};

function normalizeEmail(email: string | null | undefined): string {
  return (email ?? "").trim().toLowerCase();
}

function includesEmail(
  list: readonly string[],
  email: string,
): boolean {
  return list.includes(email);
}

export function isLaunchpadSuperAdminEmail(email: string | null | undefined): boolean {
  return includesEmail(LAUNCHPAD_SUPER_ADMIN_EMAILS, normalizeEmail(email));
}

export function isLaunchpadRoleSuperAdmin(role: string | null | undefined): boolean {
  const r = (role ?? "").trim();
  return r === "SuperAdmin" || r === "IT_Admin";
}

/**
 * Resolve launchpad approval + module grants for a signed-in email/role.
 * Fail-closed: empty/unknown email → unapproved, zero modules.
 */
export function resolveLaunchpadAccess(input: {
  email?: string | null;
  role?: string | null;
}): LaunchpadAccess {
  const email = normalizeEmail(input.email);
  const roleSuper = isLaunchpadRoleSuperAdmin(input.role);
  const emailSuper = isLaunchpadSuperAdminEmail(email);
  const isSuperAdmin = roleSuper || emailSuper;

  if (!email) {
    return { email: "", approved: false, isSuperAdmin: false, modules: [] };
  }

  if (isSuperAdmin) {
    return {
      email,
      approved: true,
      isSuperAdmin: true,
      modules: ALL_MODULES,
    };
  }

  if (includesEmail(LAUNCHPAD_CATALOG_OPS_EMAILS, email)) {
    return {
      email,
      approved: true,
      isSuperAdmin: false,
      modules: [...CATALOG_OPS_MODULES],
    };
  }

  if (includesEmail(LAUNCHPAD_EXTERNAL_DEV_EMAILS, email)) {
    return {
      email,
      approved: true,
      isSuperAdmin: false,
      modules: [...EXTERNAL_DEV_MODULES],
    };
  }

  return { email, approved: false, isSuperAdmin: false, modules: [] };
}

export function canAccessLaunchpadModule(
  access: LaunchpadAccess,
  moduleId: LaunchpadModuleId,
): boolean {
  if (!access.approved) return false;
  return access.modules.includes(moduleId);
}

export function listActiveModulesForAccess(
  access: LaunchpadAccess,
): ActiveLaunchpadModuleId[] {
  if (!access.approved) return [];
  return ACTIVE_LAUNCHPAD_MODULE_IDS.filter((id) => access.modules.includes(id));
}

/** Longest-prefix wins. Embed paths are never mapped (caller must skip). */
const MODULE_ROUTE_PREFIXES: ReadonlyArray<{
  prefix: string;
  moduleId: LaunchpadModuleId;
}> = [
  { prefix: "/admin/dictionary", moduleId: "dictionary" },
  { prefix: "/admin/raw-materials", moduleId: "raw-materials" },
  { prefix: "/admin/logistics", moduleId: "logistics" },
  { prefix: "/admin/sync-shipping", moduleId: "sync-shipping" },
  { prefix: "/admin/order-triage", moduleId: "order-triage" },
  { prefix: "/admin/quarantine", moduleId: "quarantine" },
  { prefix: "/admin/factory-bom", moduleId: "factory-bom" },
  { prefix: "/admin/factory-airlock", moduleId: "factory-bom" },
  { prefix: "/admin/audit", moduleId: "audit" },
  { prefix: "/admin/path-a", moduleId: "path-a" },
  { prefix: "/api/admin/shipping-plugin", moduleId: "sync-shipping" },
];

export function launchpadModuleForPath(
  pathname: string,
): LaunchpadModuleId | null {
  const path = (pathname || "").split("?")[0] || "";
  let best: { prefix: string; moduleId: LaunchpadModuleId } | null = null;
  for (const row of MODULE_ROUTE_PREFIXES) {
    if (path === row.prefix || path.startsWith(`${row.prefix}/`)) {
      if (!best || row.prefix.length > best.prefix.length) best = row;
    }
  }
  return best?.moduleId ?? null;
}

/**
 * Hub gate for protected non-embed paths.
 * - unapproved → deny (caller shows Unauthorized / redirects home)
 * - mapped module without grant → deny (403)
 * - unmapped path with approved user → allow
 */
export function evaluateLaunchpadRouteAccess(input: {
  pathname: string;
  email?: string | null;
  role?: string | null;
}): {
  access: LaunchpadAccess;
  moduleId: LaunchpadModuleId | null;
  allowed: boolean;
  reason: "ok" | "unapproved" | "module_denied";
} {
  const access = resolveLaunchpadAccess({
    email: input.email,
    role: input.role,
  });
  const moduleId = launchpadModuleForPath(input.pathname);

  if (!access.approved) {
    return { access, moduleId, allowed: false, reason: "unapproved" };
  }
  if (moduleId && !canAccessLaunchpadModule(access, moduleId)) {
    return { access, moduleId, allowed: false, reason: "module_denied" };
  }
  return { access, moduleId, allowed: true, reason: "ok" };
}

/** Super-admin active card count contract (exactly the 4 production modules). */
export function expectedSuperAdminActiveCardCount(): number {
  return ALL_ACTIVE.length;
}

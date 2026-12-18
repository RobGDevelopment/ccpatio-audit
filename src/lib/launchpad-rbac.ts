/**
 * CC Patio Executive Launchpad — strict email/role → module allowlist.
 * Pure helpers (no I/O). Fail-closed: unknown emails get zero modules.
 * Does not read or write ledger / DOWNSTREAM_MUTATIONS / e-com sync modes.
 */

/** Cards shown on `/` (exactly WOOHUB + GHLHUB). */
export type ActiveLaunchpadModuleId = "woohub" | "ghlhub";

/**
 * Production modules hidden from `/` cards but still route-mapped + grantable
 * so they can be re-enabled later without recreating RBAC.
 */
export type DeferredLaunchpadModuleId =
  | "dictionary"
  | "raw-materials"
  | "logistics";

/** Retired launchpad cards — hidden on `/`, still route-mapped for 403 / super-admin continuity. */
export type RetiredLaunchpadModuleId =
  | "order-triage"
  | "quarantine"
  | "factory-bom"
  | "audit"
  | "path-a"
  | "health";

export type LaunchpadModuleId =
  | ActiveLaunchpadModuleId
  | DeferredLaunchpadModuleId
  | RetiredLaunchpadModuleId;

export const ACTIVE_LAUNCHPAD_MODULE_IDS: readonly ActiveLaunchpadModuleId[] = [
  "woohub",
  "ghlhub",
] as const;

export const DEFERRED_LAUNCHPAD_MODULE_IDS: readonly DeferredLaunchpadModuleId[] =
  ["dictionary", "raw-materials", "logistics"] as const;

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
  ...DEFERRED_LAUNCHPAD_MODULE_IDS,
  ...RETIRED_LAUNCHPAD_MODULE_IDS,
] as LaunchpadModuleId[];

/** Deferred catalog/ops routes retained for deep links (hidden from `/` cards). */
const CATALOG_DEFERRED_MODULES: readonly DeferredLaunchpadModuleId[] = [
  "dictionary",
  "raw-materials",
  "logistics",
] as const;

/**
 * Catalog operators who also receive the GHLHUB card (matches ecommerce portal
 * merchandiser set; john@ stays deferred-only).
 */
export const LAUNCHPAD_GHLHUB_OPS_EMAILS = [
  "mia@ccpatio.com",
  "kian@ccpatio.com",
  "alejandra@ccpatio.com",
  "paula@ccpatio.com",
] as const;

/** External Woo/shipping bridge operators (Yardi / PrimeView) — WOOHUB only. */
const EXTERNAL_DEV_MODULES: readonly ActiveLaunchpadModuleId[] = [
  "woohub",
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
  "yardi+pv@primeview.com",
  "john@primeview.com",
] as const;

/**
 * Storefront Partner allowlist — scoped ONLY to the Storefront Master Catalog
 * & 3D/Asset Studio (`/embed/admin/master-catalog` + `/api/partner/primeview-handoff`).
 * NEVER grants `/backoffice`, financial/ledger endpoints, or mode-switch mutations.
 */
export const LAUNCHPAD_STOREFRONT_PARTNER_EMAILS = [
  "johns@primeview.com",
  // Yardi (PrimeView): WooCommerce + catalog data only; Hub internals stay locked.
  "yardi@primeview.com",
  "yardi+pv@primeview.com",
] as const;

/** Parse optional comma-separated `HUB_STOREFRONT_PARTNER_EMAILS` env var. */
export function storefrontPartnerEmailsFromEnv(
  env: NodeJS.Dict<string> = process.env,
): string[] {
  const raw = (env.HUB_STOREFRONT_PARTNER_EMAILS ?? "").trim();
  if (!raw) return [];
  const out = new Set<string>();
  for (const part of raw.split(/[\s,;]+/)) {
    const clean = part.trim().toLowerCase();
    if (clean && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) {
      out.add(clean);
    }
  }
  return [...out];
}

/** True when email is a configured Storefront Partner (static allowlist or env override). */
export function isStorefrontPartnerEmail(
  email: string | null | undefined,
  env: NodeJS.Dict<string> = process.env,
): boolean {
  const clean = normalizeEmail(email);
  if (!clean) return false;
  if (includesEmail(LAUNCHPAD_STOREFRONT_PARTNER_EMAILS, clean)) return true;
  return storefrontPartnerEmailsFromEnv(env).includes(clean);
}

/**
 * Self-serve Hub account creation gate on `hub.ccpatio.com`:
 * - Any `@ccpatio.com` email (module RBAC still decides cards vs Unauthorized)
 * - Any explicitly allowlisted Hub partner / external dev / super-admin email
 *   (including `HUB_STOREFRONT_PARTNER_EMAILS`).
 * Fail-closed: unallowlisted external emails are denied before touching Supabase Auth.
 */
export function canSelfRegisterHubEmail(
  email: string | null | undefined,
  env: NodeJS.Dict<string> = process.env,
): boolean {
  const clean = normalizeEmail(email);
  if (!clean || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return false;
  if (clean.endsWith("@ccpatio.com")) return true;
  if (isStorefrontPartnerEmail(clean, env)) return true;
  return (
    includesEmail(LAUNCHPAD_SUPER_ADMIN_EMAILS, clean) ||
    includesEmail(LAUNCHPAD_CATALOG_OPS_EMAILS, clean) ||
    includesEmail(LAUNCHPAD_EXTERNAL_DEV_EMAILS, clean)
  );
}

export type LaunchpadAccess = {
  email: string;
  approved: boolean;
  /** True when SuperAdmin / IT_Admin role or super-admin email. */
  isSuperAdmin: boolean;
  /** True when scoped Storefront Partner (`johns@primeview.com` or `HUB_STOREFRONT_PARTNER_EMAILS`). */
  isStorefrontPartner?: boolean;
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
    const modules: LaunchpadModuleId[] = [...CATALOG_DEFERRED_MODULES];
    if (includesEmail(LAUNCHPAD_GHLHUB_OPS_EMAILS, email)) {
      modules.push("ghlhub");
    }
    return {
      email,
      approved: true,
      isSuperAdmin: false,
      modules,
    };
  }

  if (includesEmail(LAUNCHPAD_EXTERNAL_DEV_EMAILS, email)) {
    const storefrontPartner = isStorefrontPartnerEmail(email);
    const modules: LaunchpadModuleId[] = storefrontPartner
      ? [...EXTERNAL_DEV_MODULES, "ghlhub"]
      : [...EXTERNAL_DEV_MODULES];
    return {
      email,
      approved: true,
      isSuperAdmin: false,
      isStorefrontPartner: storefrontPartner,
      modules,
    };
  }

  if (isStorefrontPartnerEmail(email)) {
    return {
      email,
      approved: true,
      isSuperAdmin: false,
      isStorefrontPartner: true,
      modules: ["ghlhub"],
    };
  }

  return {
    email,
    approved: false,
    isSuperAdmin: false,
    isStorefrontPartner: false,
    modules: [],
  };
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
  { prefix: "/admin/sync-shipping", moduleId: "woohub" },
  { prefix: "/admin/order-triage", moduleId: "order-triage" },
  { prefix: "/admin/quarantine", moduleId: "quarantine" },
  { prefix: "/admin/factory-bom", moduleId: "factory-bom" },
  { prefix: "/admin/factory-airlock", moduleId: "factory-bom" },
  { prefix: "/admin/audit", moduleId: "audit" },
  { prefix: "/admin/path-a", moduleId: "path-a" },
  { prefix: "/api/admin/shipping-plugin", moduleId: "woohub" },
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
 * Financial, backoffice, ledger, and system mode-switch paths that Storefront
 * Partners are ALWAYS explicitly blocked from accessing.
 */
const STOREFRONT_PARTNER_DENIED_PREFIXES = [
  "/backoffice",
  "/api/backoffice",
  "/mission-control",
  "/admin/keys",
  "/api/auth/qbo",
  "/api/embed/orders",
  "/embed/orders",
  "/embed/order-desk",
  "/embed/dispatch",
  "/embed/factory-bom",
  "/api/ecommerce/audit-log",
  "/api/webhooks/clover",
  "/api/webhooks/woocommerce",
] as const;

export function isStorefrontPartnerDeniedPath(pathname: string): boolean {
  const path = (pathname || "").split("?")[0]?.toLowerCase() || "";
  return STOREFRONT_PARTNER_DENIED_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );
}

/**
 * Hub gate for protected non-embed paths.
 * - unapproved → deny (caller shows Unauthorized / redirects home)
 * - Storefront Partner on backoffice / ledger / financial / mode-switch routes → deny (403)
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
  if (
    access.isStorefrontPartner &&
    !access.isSuperAdmin &&
    isStorefrontPartnerDeniedPath(input.pathname)
  ) {
    return { access, moduleId, allowed: false, reason: "module_denied" };
  }
  if (moduleId && !canAccessLaunchpadModule(access, moduleId)) {
    return { access, moduleId, allowed: false, reason: "module_denied" };
  }
  return { access, moduleId, allowed: true, reason: "ok" };
}

/** Super-admin active card count contract (exactly the 2 launchpad modules). */
export function expectedSuperAdminActiveCardCount(): number {
  return ALL_ACTIVE.length;
}

/**
 * Phase 0 P0.3 — who may approve a draft recipe or publish/sync it to Katana
 * (single live tenant, no sandbox). The role MUST be the DB `user_roles` role that
 * getPimSession() puts on Supabase sessions; email lists never grant it, and the
 * synthetic GHL iframe principal and storefront partners never qualify.
 */
export const KATANA_RECIPE_PUBLISHER_ROLES = ["SuperAdmin", "IT_Admin", "Ops_Manager"] as const;

export function canPublishKatanaRecipe(
  session: { email?: string | null; ghl_role?: string | null } | null | undefined,
): boolean {
  const email = normalizeEmail(session?.email);
  if (!email) return false;
  if (email === "ghl-embed@ccpatio.com") return false;
  if (isStorefrontPartnerEmail(email)) return false;
  const role = (session?.ghl_role ?? "").trim();
  return (KATANA_RECIPE_PUBLISHER_ROLES as readonly string[]).includes(role);
}

/**
 * Admin / SuperAdmin price-mutation guard for Hub catalog & PIM server actions.
 *
 * Owner override: pricing (`msrp`, `aluminum_msrp`, `steel_msrp`, `sale_price`,
 * `cost`, `base_cost`, `wholesale_cost`) is strictly Admin/SuperAdmin-only in Hub.
 * Anonymous callers, synthetic GHL embed principals (`ghl-embed@ccpatio.com`),
 * external partners (`partner_ecommerce`), and non-admin catalog merchandisers
 * MUST be blocked from mutating prices or costs.
 */

import { eq } from "drizzle-orm";
import {
  isLaunchpadRoleSuperAdmin,
  isLaunchpadSuperAdminEmail,
} from "@/lib/launchpad-rbac";
import {
  getPimSession,
  isEmbedPrincipal,
  type PimSession,
} from "@/lib/pim-audit";
import { isPartnerSession } from "@/server/ecommerce/partner-portal-access";
import { getDb } from "@/server/db/client";
import { user_roles } from "@/server/db/schema";
import { createClient } from "@/utils/supabase/server";

export const HUB_PRICE_AND_COST_COLUMNS = new Set<string>([
  "msrp",
  "cost",
  "aluminum_msrp",
  "steel_msrp",
  "sale_price",
  "base_cost",
  "wholesale_cost",
  "price_delta",
]);

export class AdminPriceGuardError extends Error {
  readonly code = "ADMIN_PRICE_EDIT_REQUIRED" as const;

  constructor(
    message = "Forbidden: Only Hub Admin / SuperAdmin may edit product pricing or costs.",
  ) {
    super(message);
    this.name = "AdminPriceGuardError";
  }
}

export type AdminPriceAccessInput = {
  email?: string | null;
  role?: string | null;
  embedSession?: boolean;
  partnerSession?: boolean;
};

/**
 * Pure RBAC predicate for catalog price/cost mutations.
 * Fail-closed: denies missing email, embed principal, partner sessions,
 * and non-admin operators.
 */
export function canEditCatalogPrices(input: AdminPriceAccessInput): boolean {
  if (input.embedSession || input.partnerSession) return false;
  const email = (input.email ?? "").trim().toLowerCase();
  if (!email || email === "ghl-embed@ccpatio.com" || email === "anonymous") {
    return false;
  }
  const role = (input.role ?? "").trim();
  if (isLaunchpadRoleSuperAdmin(role) || role === "Admin") {
    return true;
  }
  return isLaunchpadSuperAdminEmail(email);
}

/**
 * Normalize money strings/numbers for equality checks so non-admin saves that
 * re-submit an unchanged price are allowed while actual price edits are blocked.
 */
export function normalizeMoneyForCompare(
  raw: string | number | null | undefined,
): string | null {
  if (raw == null) return null;
  const cleaned = String(raw).replace(/[$,\s]/g, "").trim();
  if (!cleaned) return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return cleaned;
  return n.toFixed(2);
}

export function hasPriceValueChanged(
  before: string | number | null | undefined,
  after: string | number | null | undefined,
): boolean {
  return normalizeMoneyForCompare(before) !== normalizeMoneyForCompare(after);
}

/**
 * Decide whether a submitted `aluminumMsrp` is a real price change against the
 * stored `ecommerce_listings.aluminum_msrp`. A verbatim echo of the stored
 * string, or a value equal after money normalisation (`"4015"` vs `"4015.00"`),
 * is unchanged and must not be written.
 */
export function aluminumMsrpSubmission(
  stored: string | null | undefined,
  submitted: string | null | undefined,
): { changed: boolean; next: string | null } {
  const parsed = submitted ? Number(String(submitted).replace(/[^0-9.-]+/g, "")) : null;
  const next = parsed != null && Number.isFinite(parsed) ? parsed.toFixed(2) : null;
  const changed =
    hasPriceValueChanged(stored, next) &&
    String(submitted ?? "").trim() !== String(stored ?? "").trim();
  return { changed, next };
}

/**
 * R3 P1-3 / NEW P1-6 / Phase 5.1: Returns true only when `after` writes a dollar
 * add-on price that `before` did not hold:
 *  - a newly added SKU arrives with a non-null `priceOverride`, or
 *  - an SKU present in both lists has its `priceOverride` value changed
 *    (including clearing an existing override back to the catalog default).
 *
 * Removing an add-on, disabling it (`enabled: false`), re-ordering it
 * (`position`) or echoing an unchanged override is NOT a price mutation, so
 * partner merchandisers can curate add-ons without tripping the admin guard.
 */
export function hasAddonPriceOverrideMutation(
  before: ReadonlyArray<{ addonSku: string; priceOverride?: number | null }>,
  after: ReadonlyArray<{ addonSku: string; priceOverride?: number | null }>,
): boolean {
  const beforeMap = new Map<string, number | null>();
  for (const e of before) {
    beforeMap.set(e.addonSku.trim().toUpperCase(), e.priceOverride ?? null);
  }
  for (const e of after) {
    const sku = e.addonSku.trim().toUpperCase();
    const next = e.priceOverride ?? null;
    if (!beforeMap.has(sku)) {
      if (normalizeMoneyForCompare(next) !== null) return true;
      continue;
    }
    if (hasPriceValueChanged(beforeMap.get(sku) ?? null, next)) {
      return true;
    }
  }
  return false;
}

async function resolveDbRoleForAuthenticatedUser(
  sessionEmail: string,
): Promise<string | null> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user?.id) return null;
    if (
      (user.email ?? "").trim().toLowerCase() !==
      sessionEmail.trim().toLowerCase()
    ) {
      return null;
    }
    const db = getDb();
    const [row] = await db
      .select({ role: user_roles.role })
      .from(user_roles)
      .where(eq(user_roles.id, user.id))
      .limit(1);
    return row?.role ?? null;
  } catch {
    return null;
  }
}

/**
 * Enforce Admin / SuperAdmin authentication before any Hub price or cost mutation.
 * Throws `AdminPriceGuardError` on denial.
 */
export async function requireAdminPriceEditAccess(
  embedToken?: string | null,
): Promise<PimSession> {
  const session = await getPimSession(embedToken);
  if (!session) {
    throw new AdminPriceGuardError(
      "Unauthorized: Admin / SuperAdmin session required to edit product pricing or costs.",
    );
  }
  const embedSession = isEmbedPrincipal(session);
  const partnerSession = isPartnerSession(session);
  if (embedSession || partnerSession) {
    throw new AdminPriceGuardError();
  }

  let role: string | null = session.ghl_role ?? null;
  if (!canEditCatalogPrices({ email: session.email, role, embedSession, partnerSession })) {
    role = (await resolveDbRoleForAuthenticatedUser(session.email)) ?? role;
  }

  if (
    !canEditCatalogPrices({
      email: session.email,
      role,
      embedSession,
      partnerSession,
    })
  ) {
    throw new AdminPriceGuardError();
  }
  return session;
}

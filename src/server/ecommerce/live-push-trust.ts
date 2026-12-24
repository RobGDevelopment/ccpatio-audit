/**
 * Phase 5.1 Stage 4 (R1): who may push approved catalog updates to the LIVE
 * WooCommerce store from the Desktop Master Catalog.
 *
 * Partner sessions are Staging-only by default (`isPartnerSession`). A partner
 * session is trusted for a live push when it is:
 *  1. already on the trusted live-push rule (`isTrustedLivePushSession`), or
 *  2. a verified named catalog approver (`canApproveCatalogProducts`: one of the
 *     5 `ECOMMERCE_CATALOG_APPROVER_EMAILS`, never the anonymous embed principal
 *     and never a self-asserted `partner_ecommerce` handoff claim), or
 *  3. upgraded by a verified Staff Sign-In token (HMAC + expiry + active roster
 *     row) that belongs to one of those named approvers — the same upgrade the
 *     product-approval actions already use (`upgradeToVerifiedCatalogApprover`).
 *
 * The identity always comes from a signed session; nothing here reads a request
 * body or a URL `?email=`. `assertCatalogWriteAllowed()` still runs first at every
 * entry point (423 / Practice), and price edits stay on `canEditCatalogPrices`.
 */
import { getPimSession, isEmbedPrincipal } from "@/lib/pim-audit";
import { canApproveCatalogProducts } from "@/server/ecommerce/ecommerce-32-finish-roster";
import {
  isPartnerSession,
  isTrustedLivePushSession,
} from "@/server/ecommerce/partner-portal-access";
import { upgradeToVerifiedCatalogApprover } from "@/server/staff/staff-auth";

export type LivePushSessionLike = {
  email: string;
  name?: string;
  ghl_role?: string | null;
};

/** Named-approver check with the session's own partner / embed classification. */
export function sessionCanApproveCatalog(session: LivePushSessionLike): boolean {
  return canApproveCatalogProducts({
    email: session.email,
    role: session.ghl_role ?? null,
    embedSession: isEmbedPrincipal({
      email: session.email,
      name: session.name ?? session.email,
      ghl_role: session.ghl_role ?? null,
    }),
    partnerSession: isPartnerSession(session),
  });
}

/** Pure part of the rule (cases 1 and 2 above). */
export function isLiveCatalogPushTrustedSession(
  session: LivePushSessionLike | null | undefined,
): boolean {
  if (!session?.email) return false;
  return isTrustedLivePushSession(session) || sessionCanApproveCatalog(session);
}

/**
 * Full rule (cases 1–3). Returns `via: "staff_sign_in"` when a verified Staff
 * Sign-In approver lifted an otherwise Staging-only partner session.
 */
export async function resolveLiveCatalogPushTrust(
  session: LivePushSessionLike | null | undefined,
): Promise<{ trusted: boolean; via: "session" | "staff_sign_in" | null }> {
  if (!session?.email) return { trusted: false, via: null };
  if (isLiveCatalogPushTrustedSession(session)) return { trusted: true, via: "session" };
  try {
    const base = {
      email: session.email,
      name: session.name ?? session.email,
      ghl_role: session.ghl_role ?? null,
    };
    const upgraded = await upgradeToVerifiedCatalogApprover(base, sessionCanApproveCatalog);
    // The helper returns `base` itself unless a verified Staff Sign-In approver replaced it.
    if (upgraded && upgraded !== base && sessionCanApproveCatalog(upgraded)) {
      return { trusted: true, via: "staff_sign_in" };
    }
  } catch {
    // Fail closed: a staff-token / roster lookup error never elevates.
  }
  return { trusted: false, via: null };
}

/**
 * Route-level check for `POST /api/ecommerce/woo-sync`: resolves the same session
 * the push itself resolves (`getPimSession`, Hub login first, then the verified
 * embed token) and reports whether it is a partner and whether it may push live.
 */
export async function resolveLiveCatalogPushActor(embedToken: string | null | undefined): Promise<{
  partner: boolean;
  trusted: boolean;
  via: "session" | "staff_sign_in" | null;
}> {
  const session = await getPimSession(embedToken ?? undefined);
  if (!session) return { partner: false, trusted: false, via: null };
  if (!isPartnerSession(session)) return { partner: false, trusted: true, via: "session" };
  const trust = await resolveLiveCatalogPushTrust(session);
  return { partner: true, ...trust };
}

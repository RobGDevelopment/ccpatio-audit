/**
 * Who may push catalog changes to the LIVE (Production) WooCommerce store.
 *
 * One rule for every Production write entry point: the signed session's email must be on the
 * live-push allowlist. By default that is Rob, Mia and Yardi, derived from the SuperAdmin roster
 * (`ECOMMERCE_PORTAL_SUPERADMIN_EMAILS`) plus any plus-addressed alias of one of those mailboxes
 * that already sits on `ECOMMERCE_TRUSTED_LIVE_PUSH_EMAILS`. `LIVE_CATALOG_PUSH_ALLOWLIST` (comma
 * separated) replaces the default only when it holds at least one well-formed address; a blank or
 * malformed value falls back to the default and can never mean "everyone". The value is never
 * logged.
 *
 * Identity only ever comes from a signed session (`getPimSession`: a Hub login or HMAC embed-token
 * claims) or a verified Staff Sign-In token (HMAC + expiry + active roster row). It never comes from
 * a request body, a URL `?email=` hint or a header claim. Refused for Production whatever the list
 * says: the anonymous GHL iframe principal (`?key=` handshake) and every `partner_ecommerce` claim
 * (partner handoff links and partner catalog tokens stay Staging-only).
 *
 * Entry points run `assertCatalogWriteAllowed()` first (423 / Practice), then this rule, then any
 * Woo I/O. A refused caller may still write to a verified Staging host; price edits stay on
 * `canEditCatalogPrices`.
 */
import { PARTNER_LIVE_PUSH_DENIED_MESSAGE } from "@/lib/partner-live-push-message";
import { GHL_EMBED_PRINCIPAL_EMAIL, getPimSession, isEmbedPrincipal } from "@/lib/pim-audit";
import {
  canApproveCatalogProducts,
  ECOMMERCE_PORTAL_SUPERADMIN_EMAILS,
  ECOMMERCE_TRUSTED_LIVE_PUSH_EMAILS,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import { isPartnerSession } from "@/server/ecommerce/partner-portal-access";
import { partnerWooWriteBlockReason, type WooTargetEnvironment } from "@/server/pipeline/ledger-mode";
import { upgradeToVerifiedCatalogApprover } from "@/server/staff/staff-auth";

export type LivePushSessionLike = {
  email: string;
  name?: string;
  ghl_role?: string | null;
};

/** Optional override; never set by the Hub itself. */
export const LIVE_CATALOG_PUSH_ALLOWLIST_ENV = "LIVE_CATALOG_PUSH_ALLOWLIST";

export const LIVE_PUSH_ALLOWLIST_DENIED_MESSAGE =
  "Live website pushes are limited to Rob, Mia and Yardi. Your change is saved in the Hub; ask one of them to push it live, or push to Staging.";

export const LIVE_PUSH_CUSTOM_LIST_DENIED_MESSAGE =
  "Live website pushes are limited to the approved live-push list. Your change is saved in the Hub; ask an approved operator to push it live, or push to Staging.";

export const LIVE_PUSH_STAFF_SIGN_IN_MESSAGE =
  "This shared GHL window is not signed in as a named person, so it cannot push to the live website. Tap Staff Sign-In and sign in as Rob, Mia or Yardi to push live, or push to Staging.";

const WELL_FORMED_EMAIL = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;

function normalizeEmail(raw: string | null | undefined): string {
  return (raw ?? "").trim().toLowerCase();
}

/** Rob, Mia and Yardi: the SuperAdmin roster plus plus-aliases of those mailboxes on the trusted roster. */
export function defaultLiveCatalogPushAllowlist(): readonly string[] {
  const superAdmins = ECOMMERCE_PORTAL_SUPERADMIN_EMAILS.map((e) => normalizeEmail(e));
  const plusAliases = ECOMMERCE_TRUSTED_LIVE_PUSH_EMAILS.map((e) => normalizeEmail(e)).filter((e) => {
    const at = e.lastIndexOf("@");
    if (at <= 0) return false;
    const local = e.slice(0, at);
    const plus = local.indexOf("+");
    return plus > 0 && superAdmins.includes(`${local.slice(0, plus)}${e.slice(at)}`);
  });
  return [...new Set([...superAdmins, ...plusAliases])];
}

/**
 * Parses the override. Returns null (use the default) unless at least one entry survives:
 * entries are trimmed, lowercased, blanks dropped and each must be a single well-formed address.
 */
export function parseLiveCatalogPushAllowlist(raw: string | null | undefined): string[] | null {
  if (typeof raw !== "string") return null;
  const entries = raw
    .split(",")
    .map((part) => normalizeEmail(part))
    .filter((part) => part.length > 0 && WELL_FORMED_EMAIL.test(part));
  return entries.length > 0 ? [...new Set(entries)] : null;
}

export function resolveLiveCatalogPushAllowlist(
  env: NodeJS.Dict<string> = process.env,
): ReadonlySet<string> {
  return new Set(
    parseLiveCatalogPushAllowlist(env[LIVE_CATALOG_PUSH_ALLOWLIST_ENV]) ?? defaultLiveCatalogPushAllowlist(),
  );
}

/** The single live-push rule for an already verified session (no Staff Sign-In lookup). */
export function isLiveCatalogPushAllowed(
  session: { email?: string | null; ghl_role?: string | null } | null | undefined,
  env: NodeJS.Dict<string> = process.env,
): boolean {
  const email = normalizeEmail(session?.email);
  if (!email || email === GHL_EMBED_PRINCIPAL_EMAIL) return false;
  if ((session?.ghl_role ?? "").trim() === "partner_ecommerce") return false;
  return resolveLiveCatalogPushAllowlist(env).has(email);
}

/** Named-approver check with the session's own partner / embed classification (approvals, not pushes). */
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

export type LiveCatalogPushAccess = {
  allowed: boolean;
  via: "session" | "staff_sign_in" | null;
  /**
   * Set (true) only on a denial where the anonymous GHL window carries a verified Staff Sign-In
   * for a named person who is not on the list, so the refusal names the list instead of asking
   * them to sign in again.
   */
  namedStaffSignIn?: true;
};

/** A verified, named person (not the anonymous embed principal and not a partner claim). */
function isNamedIdentity(s: { email?: string | null; ghl_role?: string | null }): boolean {
  const email = normalizeEmail(s.email);
  return Boolean(email) && email !== GHL_EMBED_PRINCIPAL_EMAIL && (s.ghl_role ?? "").trim() !== "partner_ecommerce";
}

/**
 * The rule plus the verified Staff Sign-In upgrade, so Rob, Mia and Yardi can push from inside
 * the GHL iframe: the iframe's own session is the anonymous principal, the Staff Sign-In token
 * names the person. Any lookup error fails closed.
 */
export async function resolveLiveCatalogPushAccess(
  session: LivePushSessionLike | null | undefined,
): Promise<LiveCatalogPushAccess> {
  if (!session?.email) return { allowed: false, via: null };
  if (isLiveCatalogPushAllowed(session)) return { allowed: true, via: "session" };
  try {
    const base = {
      email: session.email,
      name: session.name ?? session.email,
      ghl_role: session.ghl_role ?? null,
    };
    const upgraded = await upgradeToVerifiedCatalogApprover(base, (s) => isLiveCatalogPushAllowed(s));
    // The helper returns `base` itself unless a verified Staff Sign-In identity replaced it.
    if (upgraded && upgraded !== base && isLiveCatalogPushAllowed(upgraded)) {
      return { allowed: true, via: "staff_sign_in" };
    }
    if (!isNamedIdentity(base)) {
      // Only to word the refusal: is a named person (off the list) signed in to this window?
      const named = await upgradeToVerifiedCatalogApprover(base, isNamedIdentity);
      if (named && named !== base && isNamedIdentity(named)) {
        return { allowed: false, via: null, namedStaffSignIn: true };
      }
    }
  } catch {
    // Fail closed: a staff-token / roster lookup error never grants a live push.
  }
  return { allowed: false, via: null };
}

/** Plain-English refusal shown when a Production push is denied. */
export function liveCatalogPushDeniedMessage(
  session: { email?: string | null; ghl_role?: string | null } | null | undefined,
  opts: { partner?: boolean; access?: LiveCatalogPushAccess } = {},
  env: NodeJS.Dict<string> = process.env,
): string {
  const email = normalizeEmail(session?.email);
  if ((session?.ghl_role ?? "").trim() === "partner_ecommerce" || (opts.partner === true && !email)) {
    return PARTNER_LIVE_PUSH_DENIED_MESSAGE;
  }
  if ((!email || email === GHL_EMBED_PRINCIPAL_EMAIL) && opts.access?.namedStaffSignIn !== true) {
    return LIVE_PUSH_STAFF_SIGN_IN_MESSAGE;
  }
  return parseLiveCatalogPushAllowlist(env[LIVE_CATALOG_PUSH_ALLOWLIST_ENV])
    ? LIVE_PUSH_CUSTOM_LIST_DENIED_MESSAGE
    : LIVE_PUSH_ALLOWLIST_DENIED_MESSAGE;
}

/**
 * Refusal for approving a quarantined product with "Sync to WooCommerce" ticked: that approval
 * publishes to the live website, so nothing is saved and the operator is told how to proceed.
 */
export function liveCatalogApprovalSyncDeniedMessage(env: NodeJS.Dict<string> = process.env): string {
  const who = parseLiveCatalogPushAllowlist(env[LIVE_CATALOG_PUSH_ALLOWLIST_ENV])
    ? "the approved live-push list"
    : "Rob, Mia and Yardi";
  return `This product was not approved. Approving with Sync to WooCommerce publishes it to the live website, and live website pushes are limited to ${who}. Untick Sync to WooCommerce to approve it in the Hub only, or ask an approved operator to approve it.`;
}

/**
 * Pure check for a write that runs without a request (the approved-product publish lane):
 * the recorded approver is on the list, or the host the write reaches is a verified Staging host.
 */
export function isLiveCatalogWriteAllowedFor(
  approver: { email?: string | null; ghl_role?: string | null } | null | undefined,
  targetHost: string | null | undefined,
  env: NodeJS.Dict<string> = process.env,
): boolean {
  if (isLiveCatalogPushAllowed(approver, env)) return true;
  return partnerWooWriteBlockReason({ activeHost: targetHost, requireVerifiedStaging: true }) === null;
}

/** Active Woo store host after the DB credential override is applied, or null when unconfigured. */
export async function resolveActiveWooHost(): Promise<string | null> {
  try {
    const { hydrateWooConnectionFromDb } = await import("@/server/woocommerce/woo-credentials-store");
    await hydrateWooConnectionFromDb().catch(() => undefined);
  } catch {
    // soft — resolveWooConnection still reads env
  }
  const { resolveWooConnection } = await import("@/server/woocommerce/woo-catalog-sync");
  const conn = resolveWooConnection();
  return conn.configured ? conn.host : null;
}

/**
 * Null when the push may proceed: the caller is on the allowlist, or the target is a verified
 * Staging host. Otherwise the plain-English refusal. Production and unverified hosts both refuse.
 */
export async function liveCatalogPushBlockReason(
  session: LivePushSessionLike | null | undefined,
  opts: {
    targetHost?: string | null;
    /** Every host the write may reach; each must be a verified Staging host. Overrides targetHost. */
    targetHosts?: readonly (string | null)[];
    selectedDestination?: WooTargetEnvironment | string | null;
    partner?: boolean;
    /** Already-resolved access for this session, to skip a second Staff Sign-In lookup. */
    access?: LiveCatalogPushAccess;
  } = {},
): Promise<string | null> {
  const access = opts.access ?? (await resolveLiveCatalogPushAccess(session));
  if (access.allowed) return null;
  const targetHosts =
    opts.targetHosts ?? [opts.targetHost !== undefined ? opts.targetHost : await resolveActiveWooHost()];
  const blocked =
    targetHosts.length === 0 ||
    targetHosts.some((activeHost) =>
      partnerWooWriteBlockReason({
        activeHost,
        selectedDestination: opts.selectedDestination ?? null,
        requireVerifiedStaging: true,
      }),
    );
  return blocked ? liveCatalogPushDeniedMessage(session, { partner: opts.partner, access }) : null;
}

/**
 * Route-level resolution for HTTP entry points: the same signed session the push itself resolves
 * (`getPimSession`, Hub login first, then the verified embed token) and its live-push access.
 */
export async function resolveLiveCatalogPushActor(embedToken: string | null | undefined): Promise<{
  session: LivePushSessionLike | null;
  partner: boolean;
  allowed: boolean;
  via: LiveCatalogPushAccess["via"];
  namedStaffSignIn?: true;
}> {
  const session = await getPimSession(embedToken ?? undefined);
  if (!session) return { session: null, partner: false, allowed: false, via: null };
  const access = await resolveLiveCatalogPushAccess(session);
  return { session, partner: isPartnerSession(session), ...access };
}

import { desc, eq } from "drizzle-orm";
import { cookies, headers } from "next/headers";
import { getDb } from "@/server/db/client";
import { pim_audit_log, pim_operators, user_roles } from "@/server/db/schema";
import { createClient } from "@/utils/supabase/server";
import {
  E2E_GODMODE_COOKIE,
  getE2eGodModeSecret,
  verifyE2eGodModeCookie,
} from "@/lib/e2e-god-mode";
import {
  EMBED_AUTH_COOKIE,
  EMBED_CONTEXT_HEADER,
  EMBED_KEY_HEADER,
  EMBED_TOKEN_HEADER,
  type EmbedSessionClaims,
  embedCookieIsValid,
  embedKeyIsValid,
  getEmbedSessionVerifySecrets,
  getGhlEmbedSecret,
  verifyEmbedSessionToken,
} from "@/lib/embed-auth";
import {
  isPartnerSession,
  loadPartnerPortalPolicy,
} from "@/server/ecommerce/partner-portal-access";

/** Inline so unit mocks of `@/lib/embed-auth` need not re-export helpers. */
function embedTokenFromRequestHeaders(
  getHeader: ((name: string) => string | null | undefined) | null | undefined,
): string | null {
  if (!getHeader) return null;
  const direct = getHeader(EMBED_TOKEN_HEADER)?.trim();
  if (direct) return direct;
  const auth = getHeader("authorization")?.trim() || getHeader("Authorization")?.trim() || "";
  const match = /^Bearer\s+(.+)$/i.exec(auth);
  return match?.[1]?.trim() || null;
}

/** Synthetic principal for a valid GHL iframe. It is not a salesperson name. */
export const GHL_EMBED_PRINCIPAL_EMAIL = "ghl-embed@ccpatio.com";

export type PimSession = {
  email: string;
  name: string;
  /**
   * Optional GHL role stub (M4). Currently unpopulated until future GHL SSO phase.
   * Must come from a verified GHL identity, never from a request header, query string, or unsigned cookie.
   */
  ghl_role?: string | null;
};

/** True only for the synthetic iframe principal (never for a human operator). */
export function isEmbedPrincipal(session: PimSession | null | undefined): boolean {
  return !!session && session.email === GHL_EMBED_PRINCIPAL_EMAIL;
}

export function sessionFromEmbedClaims(claims: EmbedSessionClaims): PimSession {
  const email = claims.email?.trim().toLowerCase();
  if (email) {
    return {
      email,
      name: claims.name?.trim() || email,
      ghl_role: claims.role ?? null,
    };
  }
  return {
    email: GHL_EMBED_PRINCIPAL_EMAIL,
    name: "GHL Embed",
    ghl_role: claims.role ?? "ghl_embed",
  };
}

/**
 * Resolution order (a real person always outranks the synthetic iframe principal):
 *   1. signed e2e god-mode cookie (test harness only)
 *   2. a valid Supabase Auth user (`supabase.auth.getUser()`), even inside the GHL iframe
 *   3. explicit embed token argument (Server Action callers that received it from the client)
 *   4. x-ccpatio-embed-token / Authorization Bearer header / embed cookie / embed key context
 *   5. referer query-string fallback (?embedToken= / ?key=)
 */
export async function getPimSession(
  explicitEmbedToken?: string | null,
): Promise<PimSession | null> {
  let jar: Awaited<ReturnType<typeof cookies>> | null = null;
  let hdrs: Awaited<ReturnType<typeof headers>> | null = null;
  try {
    jar = await cookies();
    hdrs = await headers();
    const e2e = await verifyE2eGodModeCookie(
      jar.get(E2E_GODMODE_COOKIE)?.value ?? hdrs.get("x-ccpatio-e2e-godmode"),
      getE2eGodModeSecret(),
    );
    if (e2e) {
      return { email: e2e.email, name: e2e.email };
    }
  } catch {
    // outside a request scope: fall through to Supabase Auth
  }

  const gatePartner = async (s: PimSession): Promise<PimSession | null> => {
    if (!isPartnerSession(s)) return s;
    const policy = await loadPartnerPortalPolicy();
    return policy.enabled ? s : null;
  };

  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (user && user.email) {
      // Require confirmed email on Supabase user sessions (P1-16).
      if (!user.email_confirmed_at) {
        // Unconfirmed accounts never elevate — fall through to embed paths.
      } else {
        // Native Hub sessions must carry DB role (SuperAdmin/IT_Admin/…) so
        // merchandising + live-push gates see the same authority as GHL embeds.
        let role: string | null = null;
        try {
          const db = getDb();
          const [row] = await db
            .select({ role: user_roles.role })
            .from(user_roles)
            .where(eq(user_roles.id, user.id))
            .limit(1);
          role = row?.role ?? null;
        } catch {
          // Soft-fail: role lookup must never block an otherwise valid auth session.
        }
        if (!role) {
          const metaRole = (user.app_metadata as { role?: unknown } | undefined)?.role;
          role = typeof metaRole === "string" && metaRole.trim() ? metaRole.trim() : null;
        }
        // Partner Link Access kill-switch applies to Supabase Partner sessions too.
        return await gatePartner({
          email: user.email,
          name: user.email,
          ghl_role: role,
        });
      }
    }
  } catch {
    // no/invalid Supabase session: the embed principal may still apply
  }

  try {
    const urlKey = getGhlEmbedSecret();
    const sessionSecrets = getEmbedSessionVerifySecrets();

    // Explicit embed token passed by the Server Action caller (from client context).
    if (explicitEmbedToken) {
      const explicitClaims = await verifyEmbedSessionToken(
        explicitEmbedToken,
        sessionSecrets,
      );
      if (explicitClaims) {
        return await gatePartner(sessionFromEmbedClaims(explicitClaims));
      }
    }

    // Cookie-independent HMAC token works even when third-party cookies are blocked.
    // Accept x-ccpatio-embed-token OR Authorization: Bearer <token>.
    const embedToken =
      embedTokenFromRequestHeaders((n) => hdrs?.get(n) ?? null) ??
      jar?.get(EMBED_TOKEN_HEADER)?.value ??
      null;
    const headerClaims = await verifyEmbedSessionToken(embedToken, sessionSecrets);
    if (headerClaims) {
      return await gatePartner(sessionFromEmbedClaims(headerClaims));
    }

    if (jar && hdrs && hdrs.get(EMBED_CONTEXT_HEADER) === "1") {
      const presented =
        hdrs.get(EMBED_KEY_HEADER) ?? jar.get(EMBED_AUTH_COOKIE)?.value ?? null;
      if (
        embedKeyIsValid(presented, urlKey) ||
        (await embedCookieIsValid(presented ?? undefined, sessionSecrets))
      ) {
        return { email: GHL_EMBED_PRINCIPAL_EMAIL, name: "GHL Embed" };
      }
    }

    // Referer query-string fallback: ?embedToken= (verify via HMAC) or ?key= (embed key).
    const referer = hdrs?.get("referer");
    if (referer) {
      try {
        const refUrl = new URL(referer);
        const refEmbedToken = refUrl.searchParams.get("embedToken");
        if (refEmbedToken) {
          const refClaims = await verifyEmbedSessionToken(
            refEmbedToken,
            sessionSecrets,
          );
          if (refClaims) {
            return await gatePartner(sessionFromEmbedClaims(refClaims));
          }
        }
        const refKey = refUrl.searchParams.get("key");
        if (refKey && embedKeyIsValid(refKey, urlKey)) {
          return { email: GHL_EMBED_PRINCIPAL_EMAIL, name: "GHL Embed" };
        }
      } catch {
        // malformed referer URL — ignore
      }
    }
  } catch {
    return null;
  }
  return null;
}

export async function resolvePimOperator(
  clientLabel?: string,
  embedToken?: string | null,
): Promise<{
  email: string;
  label: string;
}> {
  const session = await getPimSession(embedToken);
  if (session) {
    return { email: session.email, label: session.email };
  }
  const fallback = clientLabel?.trim() || "anonymous";
  return { email: fallback, label: fallback };
}

export async function logPimAudit(input: {
  operatorEmail: string;
  operatorName?: string | null;
  globalSku?: string | null;
  action: string;
  field?: string | null;
  oldValue?: string | null;
  newValue?: string | null;
}): Promise<void> {
  try {
    const db = getDb();
    await db.insert(pim_audit_log).values({
      operator_email: input.operatorEmail,
      operator_name: input.operatorName ?? null,
      global_sku: input.globalSku ?? null,
      action: input.action,
      field: input.field ?? null,
      old_value: truncate(input.oldValue),
      new_value: truncate(input.newValue),
    });
    await db
      .update(pim_operators)
      .set({ last_seen_at: new Date() })
      .where(eq(pim_operators.email, input.operatorEmail));
  } catch {
    // audit is best-effort — never block saves
  }
}

function truncate(value: string | null | undefined, max = 500): string | null {
  if (value == null) return null;
  const s = String(value);
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

export type AuditLogRow = {
  id: string;
  operatorEmail: string;
  operatorName: string | null;
  globalSku: string | null;
  action: string;
  field: string | null;
  oldValue: string | null;
  newValue: string | null;
  createdAt: string;
};

export async function fetchRecentAuditLog(limit = 200): Promise<AuditLogRow[]> {
  const db = getDb();
  const rows = await db
    .select()
    .from(pim_audit_log)
    .orderBy(desc(pim_audit_log.created_at))
    .limit(limit);
  return rows.map((r) => ({
    id: r.id,
    operatorEmail: r.operator_email,
    operatorName: r.operator_name,
    globalSku: r.global_sku,
    action: r.action,
    field: r.field,
    oldValue: r.old_value,
    newValue: r.new_value,
    createdAt: r.created_at.toISOString(),
  }));
}

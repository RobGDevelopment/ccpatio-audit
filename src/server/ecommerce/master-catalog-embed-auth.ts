/**
 * SSR auth gate for `/embed/admin/master-catalog`.
 * Mints embed tokens for valid GHL `?key=` / `?access_key=` / `?embedKey=`
 * and enforces the executive email allowlist when a real email is present.
 *
 * Authenticated Hub (Supabase / god-mode) sessions with launchpad `ghlhub`
 * grant may enter without an embed key. External GHL iframes still require
 * `GHL_EMBED_SECRET` / minted `ccpatio-embed-auth` — this path does not
 * weaken iframe isolation.
 */

import {
  canAccessEcommercePortal,
  canAccessFullMasterCatalog,
} from "@/server/ecommerce/ecommerce-32-finish-roster";
import { canEditCatalogPrices } from "@/server/ecommerce/admin-price-guard";
import { headers } from "next/headers";
import {
  EMBED_TOKEN_HEADER,
  embedAuthCookieValue,
  embedKeyFromSearchRecord,
  embedKeyIsValid,
  extractEmbedTokenFromHeaders,
  getGhlEmbedSecret,
  mintEmbedSessionToken,
  sanitizeEmbedEmailParam,
  verifyEmbedSessionToken,
} from "@/lib/embed-auth";
import { readActorFromSearchRecord } from "@/lib/embed-actor-params";
import {
  canAccessLaunchpadModule,
  isStorefrontPartnerEmail,
  resolveLaunchpadAccess,
} from "@/lib/launchpad-rbac";
import { getPimSession, isEmbedPrincipal } from "@/lib/pim-audit";
import { createClient } from "@/utils/supabase/server";

export type MasterCatalogAuthOk = {
  ok: true;
  embedToken: string | null;
  email: string | null;
  canAccess: boolean;
  canFullCatalog: boolean;
  canEditPrices: boolean;
  embedAuthCookie: string | null;
};

export type MasterCatalogAuthDenied = {
  ok: false;
  reason: "missing_key" | "email_denied";
  message: string;
  setupUrl: string;
};

export type MasterCatalogAuthResult = MasterCatalogAuthOk | MasterCatalogAuthDenied;

const SETUP_HINT =
  "/embed/admin/master-catalog?key=<GHL_EMBED_SECRET>&email={{user.email}}";

async function resolveHubRoleForEmail(
  email: string | null | undefined,
): Promise<string | null> {
  if (!email) return null;
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user?.id) return null;
    if ((user.email ?? "").trim().toLowerCase() !== email.trim().toLowerCase()) {
      return null;
    }
    const { data: roleData } = await supabase
      .from("user_roles")
      .select("role")
      .eq("id", user.id)
      .single();
    return roleData?.role ?? null;
  } catch {
    return null;
  }
}

export async function resolveMasterCatalogEmbedAuth(
  searchParams: Record<string, string | string[] | undefined>,
): Promise<MasterCatalogAuthResult> {
  const secret = getGhlEmbedSecret();
  const presentedKey = embedKeyFromSearchRecord(searchParams);
  const keyOk = embedKeyIsValid(presentedKey, secret);

  const actor = readActorFromSearchRecord(searchParams);
  const emailRaw =
    sanitizeEmbedEmailParam(actor.ghlUserEmail) ??
    sanitizeEmbedEmailParam(
      typeof searchParams.email === "string"
        ? searchParams.email
        : Array.isArray(searchParams.email)
          ? searchParams.email[0]
          : null,
    );

  const session = await getPimSession();
  const hubSession = Boolean(session && !isEmbedPrincipal(session));
  const embedSession = isEmbedPrincipal(session) || keyOk;

  const sessionEmail = session?.email ?? null;
  const role = hubSession ? await resolveHubRoleForEmail(sessionEmail) : null;

  if (!keyOk && !session) {
    return {
      ok: false,
      reason: "missing_key",
      message: "Missing or invalid GHL embed key (?key=...)",
      setupUrl: SETUP_HINT,
    };
  }

  // When a real interpolated email is present, enforce the executive allowlist.
  if (emailRaw) {
    const allowed = canAccessEcommercePortal({
      email: emailRaw,
      role: null,
      embedSession: false,
    });
    if (!allowed) {
      return {
        ok: false,
        reason: "email_denied",
        message:
          "Limited to Mia, Kian, Alejandra, Paula, Rob (rjg.cal@gmail.com), SuperAdmin, and authorized executive GHL embed sessions.",
        setupUrl: SETUP_HINT,
      };
    }
  }

  const effectiveEmail = emailRaw ?? sessionEmail;
  const portalOk = canAccessEcommercePortal({
    email: effectiveEmail,
    role,
    embedSession,
  });
  const hubGhlhubOk =
    hubSession &&
    canAccessLaunchpadModule(
      resolveLaunchpadAccess({ email: sessionEmail, role }),
      "ghlhub",
    );
  const canAccess = portalOk || hubGhlhubOk;
  if (!canAccess) {
    return {
      ok: false,
      reason: "email_denied",
      message:
        "Limited to Mia, Kian, Alejandra, Paula, Rob (rjg.cal@gmail.com), SuperAdmin, and authorized executive GHL embed sessions.",
      setupUrl: SETUP_HINT,
    };
  }

  const hdrs = await headers();
  const existingToken =
    extractEmbedTokenFromHeaders((n) => hdrs.get(n)) ??
    hdrs.get(EMBED_TOKEN_HEADER);
  const storefrontPartner = isStorefrontPartnerEmail(effectiveEmail);
  let embedToken: string | null = null;
  if (existingToken && (await verifyEmbedSessionToken(existingToken, secret))) {
    embedToken = existingToken;
  } else if (secret) {
    // Stamp Hub operator identity onto the minted embed token so Server Actions
    // keep a stable principal inside the portal without exposing GHL_EMBED_SECRET.
    embedToken = await mintEmbedSessionToken(
      secret,
      Math.floor(Date.now() / 1000),
      hubSession && sessionEmail
        ? {
            email: sessionEmail,
            name: session?.name ?? sessionEmail,
            ...(storefrontPartner ? { role: "partner_ecommerce" as const } : {}),
          }
        : undefined,
    );
  }

  if (!embedToken && !session) {
    return {
      ok: false,
      reason: "missing_key",
      message: "Missing or invalid GHL embed key (?key=...)",
      setupUrl: SETUP_HINT,
    };
  }

  const embedAuthCookie = secret ? await embedAuthCookieValue(secret) : null;

  const canEditPrices = canEditCatalogPrices({
    email: hubSession ? sessionEmail : null,
    role,
    embedSession: !hubSession || keyOk,
    partnerSession: storefrontPartner,
  });

  return {
    ok: true,
    embedToken,
    email: effectiveEmail,
    canAccess: true,
    canFullCatalog: storefrontPartner
      ? false
      : canAccessFullMasterCatalog({
          email: effectiveEmail,
          role,
        }),
    canEditPrices,
    embedAuthCookie,
  };
}

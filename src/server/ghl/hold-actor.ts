import { GHL_EMBED_PRINCIPAL_EMAIL, getPimSession } from "@/lib/pim-audit";
import { createClient } from "@/utils/supabase/server";
import { asGhlRecord, ghlGet } from "./private-api";
import { headers } from "next/headers";
import { EMBED_CONTEXT_HEADER } from "@/lib/embed-auth";
import { formatCustomerDisplayName } from "@/lib/sku-engine";
import {
  canActivate,
  isCapabilityEnabled,
  loadOperatorCapabilities,
  type OperatorCapabilitiesPolicy,
} from "@/server/ecommerce/operator-capabilities";

export type HoldActor = {
  ghlUserId: string;
  ghlUserName: string;
  ghlUserEmail: string | null;
  /** True when the actor opted into Continue as Showroom Operator. */
  showroomOperatorFallback?: boolean;
};

export type HoldOpportunity = {
  id: string;
  name: string;
  contactId: string;
  status: "open" | "won";
};

/** Stable synthetic id for explicit showroom-operator fallback (opt-in only). */
export const SHOWROOM_OPERATOR_ACTOR_ID = "showroom-operator";
export const SHOWROOM_OPERATOR_DISPLAY_NAME = "Showroom Operator";
export const CONTINUE_AS_SHOWROOM_OPERATOR_LABEL = "Continue as Showroom Operator";
export const MISSING_GHL_USER_ID_ERROR =
  "This embed link has no GoHighLevel user id.";
export const SHOWROOM_OPERATOR_FALLBACK_REQUIRED_ERROR =
  "This embed link has no GoHighLevel user id. Choose Continue as Showroom Operator to proceed, or open Order Desk from a GHL menu link that includes your user id.";

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function unwrap(body: unknown, key: string): Record<string, unknown> | null {
  const record = asGhlRecord(body);
  if (!record) return null;
  const nested = asGhlRecord(record[key]);
  if (nested) return nested;
  return record;
}

function userInLocation(user: Record<string, unknown>, locationId: string): boolean {
  if (text(user.locationId) === locationId) return true;
  const roles = asGhlRecord(user.roles);
  const roleIds = roles?.locationIds;
  if (Array.isArray(roleIds) && roleIds.some((id) => String(id) === locationId)) {
    return true;
  }
  const permissions = asGhlRecord(user.permissions);
  const locations = permissions?.locations;
  if (Array.isArray(locations) && locations.some((id) => String(id) === locationId)) {
    return true;
  }
  return false;
}

function displayName(user: Record<string, unknown>): string {
  const name = text(user.name);
  if (name) return formatCustomerDisplayName(name);
  return formatCustomerDisplayName(
    `${text(user.firstName)} ${text(user.lastName)}`.trim(),
  );
}

async function directActorId(email: string): Promise<string> {
  try {
    const supabase = await createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (user?.id) return user.id;
  } catch {
    // God-mode cookies have no Supabase user. The email stays the stable id.
  }
  return email;
}

export function showroomOperatorFallbackAllowed(
  policy?: OperatorCapabilitiesPolicy | null,
): boolean {
  if (!policy) return false;
  return isCapabilityEnabled("order_desk_operator_fallback", policy);
}

/**
 * Salesperson stored on the hold. Embed callers are named by the Users API.
 * A display name in the request is never accepted.
 *
 * Missing iframe `ghlUserId` never auto-assigns a fallback salesperson.
 * Callers may pass `continueAsShowroomOperator: true` (and have the
 * `order_desk_operator_fallback` capability enabled) for an explicit path.
 */
export async function resolveHoldActor(input: {
  ghlUserId?: string | null;
  ghlUserEmail?: string | null;
  continueAsShowroomOperator?: boolean | null;
  capabilitiesPolicy?: OperatorCapabilitiesPolicy | null;
  /** Explicit iframe HMAC token — required when third-party cookies are blocked. */
  embedToken?: string | null;
}): Promise<{ ok: true } & HoldActor | { ok: false; error: string; cta?: string }> {
  const session = await getPimSession(input.embedToken);
  if (!session) return { ok: false, error: "Sign in to place a hold." };

  const userId = input.ghlUserId?.trim() ?? "";
  let isEmbed = false;
  try {
    const hdrs = await headers();
    if (hdrs.get(EMBED_CONTEXT_HEADER) === "1") {
      isEmbed = true;
    }
  } catch {
    // outside request scope
  }

  if (session.email !== GHL_EMBED_PRINCIPAL_EMAIL && !(isEmbed && userId)) {
    return {
      ok: true,
      ghlUserId: await directActorId(session.email),
      ghlUserName: formatCustomerDisplayName(session.name.trim() || session.email),
      ghlUserEmail: session.email,
    };
  }

  if (!userId) {
    const wantsFallback = input.continueAsShowroomOperator === true;
    if (!wantsFallback) {
      return {
        ok: false,
        error: SHOWROOM_OPERATOR_FALLBACK_REQUIRED_ERROR,
        cta: CONTINUE_AS_SHOWROOM_OPERATOR_LABEL,
      };
    }

    const policy =
      input.capabilitiesPolicy ?? (await loadOperatorCapabilities());
    const gate = canActivate("order_desk_operator_fallback", policy);
    if (!gate.ok) {
      return {
        ok: false,
        error:
          "Continue as Showroom Operator is turned off. Enable Order Desk Showroom Operator Fallback in Sync & Health, or open Order Desk from a GHL menu link that includes your user id.",
        cta: CONTINUE_AS_SHOWROOM_OPERATOR_LABEL,
      };
    }

    return {
      ok: true,
      ghlUserId: SHOWROOM_OPERATOR_ACTOR_ID,
      ghlUserName: SHOWROOM_OPERATOR_DISPLAY_NAME,
      ghlUserEmail: session.email === GHL_EMBED_PRINCIPAL_EMAIL ? null : session.email,
      showroomOperatorFallback: true,
    };
  }

  const loaded = await ghlGet(`/users/${encodeURIComponent(userId)}`);
  if (!loaded.ok) {
    return { ok: false, error: "GoHighLevel could not confirm this salesperson." };
  }
  const user = unwrap(loaded.body, "user");
  const returnedId = user ? text(user.id) : "";
  if (!user || (returnedId && returnedId !== userId)) {
    return { ok: false, error: "GoHighLevel could not confirm this salesperson." };
  }
  if (!userInLocation(user, loaded.locationId)) {
    return { ok: false, error: "That salesperson is not in this location." };
  }

  const email = text(user.email);
  const hint = input.ghlUserEmail?.trim().toLowerCase() ?? "";
  if (hint && email.toLowerCase() !== hint) {
    return { ok: false, error: "GoHighLevel user email does not match this embed link." };
  }
  const name = displayName(user);
  if (!name) {
    return { ok: false, error: "GoHighLevel did not return a salesperson name." };
  }

  return {
    ok: true,
    ghlUserId: userId,
    ghlUserName: name,
    ghlUserEmail: email || null,
  };
}

/** Re-fetch the opportunity. Lost and abandoned cannot take a hold. */
export async function fetchHoldOpportunity(
  opportunityId: string,
): Promise<{ ok: true } & HoldOpportunity | { ok: false; error: string }> {
  const id = opportunityId.trim();
  if (!id) return { ok: false, error: "Opportunity id is required." };

  const loaded = await ghlGet(`/opportunities/${encodeURIComponent(id)}`);
  if (!loaded.ok) {
    return { ok: false, error: "GoHighLevel could not load that opportunity." };
  }
  const opportunity = unwrap(loaded.body, "opportunity");
  if (!opportunity) {
    return { ok: false, error: "GoHighLevel could not load that opportunity." };
  }

  const returnedId = text(opportunity.id);
  if (returnedId && returnedId !== id) {
    return { ok: false, error: "GoHighLevel returned a different opportunity." };
  }
  const locationId = text(opportunity.locationId);
  if (locationId && locationId !== loaded.locationId) {
    return { ok: false, error: "That opportunity is in a different location." };
  }

  const status = text(opportunity.status).toLowerCase();
  if (status === "lost" || status === "abandoned") {
    return { ok: false, error: "That opportunity is lost or abandoned." };
  }
  if (status !== "open" && status !== "won") {
    return { ok: false, error: "That opportunity cannot take a hold." };
  }

  const contactId = text(opportunity.contactId);
  const name = text(opportunity.name);
  if (!contactId) return { ok: false, error: "That opportunity has no contact." };
  if (!name) return { ok: false, error: "That opportunity has no name." };

  return {
    ok: true,
    id: returnedId || id,
    name: formatCustomerDisplayName(name),
    contactId,
    status,
  };
}

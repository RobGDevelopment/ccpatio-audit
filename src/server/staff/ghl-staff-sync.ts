/**
 * GoHighLevel staff roster sync + native OTP delivery (PR #41).
 * Uses CC Patio's existing GHL v2 Private Integration (`pit-`) token.
 * 0 Resend accounts — Email/SMS via POST /conversations/messages.
 */

import { eq, sql } from "drizzle-orm";
import { isPartnerPrincipalForInternalRoutes } from "@/lib/internal-route-guard";
import { getDb } from "@/server/db/client";
import { hub_staff_members } from "@/server/db/schema";
import {
  asGhlRecord,
  ghlGet,
  ghlPost,
  readGhlConfig,
  type GhlResult,
} from "@/server/ghl/private-api";
import {
  buildStaffOtpEmailBody,
  buildStaffOtpSmsBody,
} from "@/server/staff/otp";
import {
  CCPATIO_GHL_LOCATION_ID,
  HUB_STAFF_BOOTSTRAP_CATALOG_APPROVERS,
  HUB_STAFF_BOOTSTRAP_EXEC_ADMINS,
  mapGhlUserRoleToHubRole,
  normalizeStaffEmail,
  type HubStaffRole,
} from "@/server/staff/roles";

export type GhlScopeProbe = {
  usersReadonly: "ok" | "denied" | "error" | "unconfigured";
  contactsWrite: "ok" | "denied" | "error" | "unconfigured";
  conversationsMessageWrite: "ok" | "denied" | "error" | "unconfigured";
  detail: Record<string, string>;
};

export type GhlStaffUser = {
  id: string;
  email: string;
  name: string;
  phone: string | null;
  role: HubStaffRole;
  ghlRole: string | null;
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function classifyGhlStatus(result: GhlResult): "ok" | "denied" | "error" {
  if (result.ok) return "ok";
  if (/403|401|scope|permission|forbidden/i.test(result.error)) return "denied";
  if (/returned 4\d\d/.test(result.error)) return "denied";
  return "error";
}

/**
 * Read-only probe of live GHL token scopes needed for staff OTP.
 * Does not mutate GHL. Safe to run during PR #41 verification.
 */
export async function probeGhlStaffAuthScopes(): Promise<GhlScopeProbe> {
  const config = readGhlConfig();
  if ("error" in config) {
    return {
      usersReadonly: "unconfigured",
      contactsWrite: "unconfigured",
      conversationsMessageWrite: "unconfigured",
      detail: { config: config.error },
    };
  }

  const locationId = config.locationId || CCPATIO_GHL_LOCATION_ID;
  const users = await ghlGet(`/users/?locationId=${encodeURIComponent(locationId)}`);
  const usersStatus = classifyGhlStatus(users);

  // Soft probe contacts: search for a non-customer internal tag query (GET is contacts.readonly).
  // contacts.write is inferred separately via a dry capability note — we avoid creating junk.
  // For write scopes we attempt a no-op-ish OPTIONS-style check by posting an empty invalid body
  // and classifying 401/403 as denied vs 400/422 as "scope present but validation failed" (= ok).
  const contactsProbe = await ghlPost("/contacts/", {
    locationId,
    // Intentionally incomplete — expect 400/422 if write scope is present.
  });
  let contactsWrite: GhlScopeProbe["contactsWrite"] = "error";
  if (contactsProbe.ok) {
    contactsWrite = "ok";
  } else if (/returned (400|422)/.test(contactsProbe.error)) {
    contactsWrite = "ok";
  } else if (/returned (401|403)/.test(contactsProbe.error) || /permission|scope|forbidden/i.test(contactsProbe.error)) {
    contactsWrite = "denied";
  } else {
    contactsWrite = classifyGhlStatus(contactsProbe);
  }

  // Incomplete payload with a synthetic contactId: 400/422 ⇒ scope present;
  // 401/403 ⇒ missing conversations/message.write; 404 alone is inconclusive.
  const msgProbe = await ghlPost("/conversations/messages", {
    type: "Email",
    contactId: "000000000000000000000000",
    locationId,
    subject: "scope-probe",
    message: "scope-probe",
  });
  let conversationsMessageWrite: GhlScopeProbe["conversationsMessageWrite"] = "error";
  if (msgProbe.ok) {
    conversationsMessageWrite = "ok";
  } else if (/returned (400|422)/.test(msgProbe.error)) {
    conversationsMessageWrite = "ok";
  } else if (/returned (401|403)/.test(msgProbe.error) || /permission|scope|forbidden/i.test(msgProbe.error)) {
    conversationsMessageWrite = "denied";
  } else if (/returned 404/.test(msgProbe.error)) {
    // Endpoint reachable shape mismatch / unknown contact — treat as denied for
    // fail-closed OTP until Rob confirms the Private Integration checkbox.
    conversationsMessageWrite = "denied";
  } else {
    conversationsMessageWrite = classifyGhlStatus(msgProbe);
  }

  return {
    usersReadonly: usersStatus,
    contactsWrite,
    conversationsMessageWrite,
    detail: {
      locationId,
      users: users.ok ? "ok" : users.error,
      contacts: contactsProbe.ok ? "ok" : contactsProbe.error,
      messages: msgProbe.ok ? "ok" : msgProbe.error,
    },
  };
}

export async function fetchGhlLocationUsers(): Promise<
  { ok: true; users: GhlStaffUser[] } | { ok: false; error: string; scopeDenied?: boolean }
> {
  const config = readGhlConfig();
  if ("error" in config) return { ok: false, error: config.error };

  const locationId = config.locationId || CCPATIO_GHL_LOCATION_ID;
  const result = await ghlGet(`/users/?locationId=${encodeURIComponent(locationId)}`);
  if (!result.ok) {
    const denied = /401|403|permission|scope|forbidden/i.test(result.error);
    return { ok: false, error: result.error, scopeDenied: denied };
  }

  const body = asGhlRecord(result.body);
  const list = Array.isArray(body?.users)
    ? body!.users
    : Array.isArray(result.body)
      ? (result.body as unknown[])
      : [];

  const users: GhlStaffUser[] = [];
  for (const item of list) {
    const row = asGhlRecord(item);
    if (!row) continue;
    const email = normalizeStaffEmail(text(row.email) || text(row.loginEmail));
    if (!email) continue;
    const id = text(row.id) || text(row.userId);
    if (!id) continue;
    const first = text(row.firstName) || text(row.first_name);
    const last = text(row.lastName) || text(row.last_name);
    const name =
      text(row.name) ||
      [first, last].filter(Boolean).join(" ").trim() ||
      email.split("@")[0] ||
      "Staff";
    const phone =
      text(row.phone) ||
      text(row.phoneNumber) ||
      text(row.mobile) ||
      null;
    const roles = asGhlRecord(row.roles);
    const ghlRole =
      text(row.type) ||
      text(row.role) ||
      text(roles?.role) ||
      text(roles?.type) ||
      null;
    users.push({
      id,
      email,
      name,
      phone: phone || null,
      role: mapGhlUserRoleToHubRole(ghlRole),
      ghlRole,
    });
  }
  return { ok: true, users };
}

export async function ensureBootstrapExecAdmins(): Promise<number> {
  const db = getDb();
  let upserted = 0;
  for (const seed of HUB_STAFF_BOOTSTRAP_EXEC_ADMINS) {
    const email = normalizeStaffEmail(seed.email);
    if (!email) continue;
    const existing = await db
      .select({ id: hub_staff_members.id, role: hub_staff_members.role })
      .from(hub_staff_members)
      .where(sql`lower(${hub_staff_members.email}) = ${email}`)
      .limit(1);
    if (existing[0]) {
      await db
        .update(hub_staff_members)
        .set({
          display_name: seed.displayName,
          role: "exec_admin",
          is_active: true,
          updated_at: new Date(),
        })
        .where(eq(hub_staff_members.id, existing[0].id));
    } else {
      await db.insert(hub_staff_members).values({
        email,
        display_name: seed.displayName,
        role: "exec_admin",
        is_active: true,
      });
    }
    upserted += 1;
  }
  return upserted;
}

/**
 * External partners (PrimeView agency accounts and any other non-CC Patio identity) are never
 * written to `hub_staff_members`. They keep the desktop Partner Portal; the staff roster, the
 * phone app and staff sign-in codes are CC Patio staff only (leadership decision, Phase 2 Stage 4).
 */
export function isExternalPartnerStaffEmail(email: string | null | undefined): boolean {
  return isPartnerPrincipalForInternalRoutes({ email });
}

/**
 * Insert-only roster seed for the named catalog approvers. Only internal CC Patio approvers are
 * seeded; external partner approvers are skipped (see `isExternalPartnerStaffEmail`).
 * Never updates an existing row, so a role an Exec Admin assigned is kept.
 */
export async function ensureBootstrapCatalogApprovers(): Promise<number> {
  const db = getDb();
  let inserted = 0;
  for (const seed of HUB_STAFF_BOOTSTRAP_CATALOG_APPROVERS) {
    const email = normalizeStaffEmail(seed.email);
    if (!email || isExternalPartnerStaffEmail(email)) continue;
    const existing = await db
      .select({ id: hub_staff_members.id })
      .from(hub_staff_members)
      .where(sql`lower(${hub_staff_members.email}) = ${email}`)
      .limit(1);
    if (existing[0]) continue;
    await db.insert(hub_staff_members).values({
      email,
      display_name: seed.displayName,
      role: "showroom_cs",
      is_active: true,
    });
    inserted += 1;
  }
  return inserted;
}

export async function syncGhlUsersIntoHubStaff(): Promise<{
  ok: boolean;
  imported: number;
  updated: number;
  error?: string;
  scopeDenied?: boolean;
}> {
  await ensureBootstrapExecAdmins();
  const fetched = await fetchGhlLocationUsers();
  if (!fetched.ok) {
    return {
      ok: false,
      imported: 0,
      updated: 0,
      error: fetched.error,
      scopeDenied: fetched.scopeDenied,
    };
  }

  const db = getDb();
  let imported = 0;
  let updated = 0;
  const bootstrapEmails = new Set(
    HUB_STAFF_BOOTSTRAP_EXEC_ADMINS.map((s) => s.email.toLowerCase()),
  );

  for (const user of fetched.users) {
    // Never import or re-activate an external partner, even if they are a HighLevel user.
    if (isExternalPartnerStaffEmail(user.email)) continue;
    const existing = await db
      .select()
      .from(hub_staff_members)
      .where(sql`lower(${hub_staff_members.email}) = ${user.email}`)
      .limit(1);

    const forceExec = bootstrapEmails.has(user.email);
    if (existing[0]) {
      await db
        .update(hub_staff_members)
        .set({
          display_name: user.name || existing[0].display_name,
          phone: user.phone ?? existing[0].phone,
          ghl_user_id: user.id,
          // Preserve manually assigned Hub roles unless bootstrap exec.
          role: forceExec ? "exec_admin" : existing[0].role,
          is_active: true,
          updated_at: new Date(),
        })
        .where(eq(hub_staff_members.id, existing[0].id));
      updated += 1;
    } else {
      await db.insert(hub_staff_members).values({
        email: user.email,
        display_name: user.name,
        phone: user.phone,
        ghl_user_id: user.id,
        role: forceExec ? "exec_admin" : user.role,
        is_active: true,
      });
      imported += 1;
    }
  }

  return { ok: true, imported, updated };
}

/**
 * Find or upsert an internal GHL Contact tagged `internal-hub-staff` for OTP delivery.
 */
export async function upsertInternalStaffContact(input: {
  email: string;
  displayName: string;
  phone?: string | null;
}): Promise<{ ok: true; contactId: string } | { ok: false; error: string }> {
  const config = readGhlConfig();
  if ("error" in config) return { ok: false, error: config.error };
  const locationId = config.locationId || CCPATIO_GHL_LOCATION_ID;
  const email = normalizeStaffEmail(input.email);
  if (!email) return { ok: false, error: "Valid staff email is required." };

  const search = await ghlGet(
    `/contacts/?locationId=${encodeURIComponent(locationId)}&query=${encodeURIComponent(email)}&limit=20`,
  );
  if (search.ok) {
    const body = asGhlRecord(search.body);
    const contacts = Array.isArray(body?.contacts) ? body!.contacts : [];
    for (const item of contacts) {
      const row = asGhlRecord(item);
      const contactEmail = normalizeStaffEmail(text(row?.email));
      if (contactEmail === email && text(row?.id)) {
        return { ok: true, contactId: text(row?.id) };
      }
    }
  }

  const nameParts = input.displayName.trim().split(/\s+/);
  const firstName = nameParts[0] || "Staff";
  const lastName = nameParts.slice(1).join(" ") || "Internal";
  const created = await ghlPost("/contacts/", {
    locationId,
    email,
    firstName,
    lastName,
    name: input.displayName.trim() || email,
    phone: input.phone?.trim() || undefined,
    tags: ["internal-hub-staff"],
  });
  if (!created.ok) return { ok: false, error: created.error };
  const body = asGhlRecord(created.body);
  const contact = asGhlRecord(body?.contact) ?? body;
  const id = text(contact?.id);
  if (!id) return { ok: false, error: "GoHighLevel contact create returned no id." };
  return { ok: true, contactId: id };
}

export async function sendStaffOtpViaGhl(input: {
  contactId: string;
  email: string;
  displayName: string;
  code: string;
  channel: "Email" | "SMS";
  phone?: string | null;
}): Promise<{ ok: true; channel: "Email" | "SMS" } | { ok: false; error: string }> {
  const config = readGhlConfig();
  if ("error" in config) return { ok: false, error: config.error };

  if (input.channel === "SMS" && input.phone?.trim()) {
    const sms = await ghlPost("/conversations/messages", {
      type: "SMS",
      contactId: input.contactId,
      message: buildStaffOtpSmsBody(input.code),
    });
    if (sms.ok) return { ok: true, channel: "SMS" };
    // Fall through to Email if SMS fails.
  }

  const mail = buildStaffOtpEmailBody({
    displayName: input.displayName,
    code: input.code,
  });
  const emailResult = await ghlPost("/conversations/messages", {
    type: "Email",
    contactId: input.contactId,
    subject: mail.subject,
    html: mail.html,
    emailFrom: undefined,
    message: mail.text,
  });
  if (!emailResult.ok) return { ok: false, error: emailResult.error };
  return { ok: true, channel: "Email" };
}

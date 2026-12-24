/**
 * Packet ghl-ecom-7 — Live Orders status SMS/Email via GHL.
 *
 * Hub never owns Twilio. Prefer Conversations when a conversation/contact is
 * scoped; otherwise Contact note + the Opportunity status custom field (Phase 1:
 * the field is model=opportunity, gated by GHL_ECOM_STATUS_ROUTING). Mutating calls are
 * gated by `GHL_ECOM_SYNC_MODE` (fail-closed to log). Never overwrite
 * Contact assignedTo / source / tags.
 */

import { logStructured } from "@/lib/log/structured";
import {
  ecommerceStageLabel,
  fulfillmentModeLabel,
} from "@/server/ecommerce/live-orders-lookup";
import {
  isEcommerceStage,
  isEcomFulfillmentMode,
  type EcommerceStage,
  type EcomFulfillmentMode,
} from "@/server/ecommerce/ecom-order-stage";
import {
  asGhlRecord,
  ghlGet,
  ghlPost,
  ghlPut,
  readGhlConfig,
  type GhlResult,
} from "@/server/ghl/private-api";
import {
  canMutateGhlEcom,
  getGhlEcomSyncMode,
  type GhlEcomSyncMode,
} from "@/server/pipeline/ghl-ecom-sync-mode";
import { records } from "@/server/ghl/parse";
import {
  findExistingEcomOpportunity,
  opportunityStatusFieldUnchanged,
  parseOpportunity,
  planEcomStatusMessageField,
  readGhlOpportunityCustomFieldValue,
  withGhlRateLimitPause,
  type GhlOpportunityRecord,
} from "@/server/ghl/ecom-order-upsert";

/** Workflow custom field for latest status blob (env checklist in Packet 8). */
export const GHL_ECOM_CF_STATUS_MESSAGE_ENV = "GHL_ECOM_CF_STATUS_MESSAGE" as const;

export type StatusMessageChannel = "sms" | "email" | "auto";

export type ComposeStatusMessageInput = {
  wooOrderId: string;
  ecommerceStage: string;
  fulfillmentMode: string;
  trackingOrBol?: string | null;
  customerName?: string | null;
  promisedByIso?: string | null;
};

export type ComposedStatusMessage = {
  subject: string;
  body: string;
  plainText: string;
  stageLabel: string;
  fulfillmentLabel: string;
};

export function composeEcomStatusMessage(
  input: ComposeStatusMessageInput,
): ComposedStatusMessage {
  const woo = String(input.wooOrderId ?? "").trim() || "unknown";
  const stage = isEcommerceStage(input.ecommerceStage)
    ? (input.ecommerceStage as EcommerceStage)
    : null;
  const mode = isEcomFulfillmentMode(input.fulfillmentMode)
    ? (input.fulfillmentMode as EcomFulfillmentMode)
    : null;
  const stageLabel = stage ? ecommerceStageLabel(stage) : "In progress";
  const fulfillmentLabel = mode ? fulfillmentModeLabel(mode) : "Fulfillment";
  const name = (input.customerName ?? "").trim() || "there";
  const tracking = (input.trackingOrBol ?? "").trim();

  const lines = [
    `Hi ${name},`,
    "",
    `Update on your CC Patio order WOO-#${woo}:`,
    `Status: ${stageLabel}`,
    `Fulfillment: ${fulfillmentLabel}`,
  ];
  if (tracking) {
    lines.push(`Tracking / window: ${tracking}`);
  }
  if (input.promisedByIso) {
    const d = new Date(input.promisedByIso);
    if (!Number.isNaN(d.getTime())) {
      lines.push(`Promised by: ${d.toLocaleDateString("en-US")}`);
    }
  }
  lines.push("", "Reply to this thread if you have questions.", "— CC Patio");

  const plainText = lines.join("\n");
  return {
    subject: `WOO-#${woo} — ${stageLabel}`,
    body: plainText,
    plainText,
    stageLabel,
    fulfillmentLabel,
  };
}

export type StatusMessageRoutePlan =
  | {
      route: "conversations";
      reason: "conversation_scoped" | "contact_sms_capable";
    }
  | {
      route: "note_and_custom_field";
      reason: "no_conversation_scope" | "conversations_unavailable";
    };

/**
 * Pure router: Conversations when conversationId present or channel=sms/email
 * with contactId; else note + workflow CF fallback.
 */
export function planStatusMessageRoute(input: {
  contactId?: string | null;
  conversationId?: string | null;
  channel?: StatusMessageChannel | null;
}): StatusMessageRoutePlan {
  if (input.conversationId?.trim()) {
    return { route: "conversations", reason: "conversation_scoped" };
  }
  if (input.contactId?.trim() && (input.channel === "sms" || input.channel === "email")) {
    return { route: "conversations", reason: "contact_sms_capable" };
  }
  return { route: "note_and_custom_field", reason: "no_conversation_scope" };
}

export type StatusMessageHttp = {
  get: typeof ghlGet;
  post: typeof ghlPost;
  put: typeof ghlPut;
};

export type SendEcomStatusMessageInput = {
  wooOrderId: string;
  contactId: string;
  /** E-Commerce Opportunity (mirror `ghl_opportunity_id`): target of the status custom field. */
  opportunityId?: string | null;
  /**
   * Server-trusted contact (mirror `ghl_contact_id`) that scopes the null-mirror Opportunity
   * search. Never the request body's contactId. Null/empty → `no_opportunity` with zero lookups.
   */
  opportunityLookupContactId?: string | null;
  conversationId?: string | null;
  channel?: StatusMessageChannel;
  ecommerceStage: string;
  fulfillmentMode: string;
  trackingOrBol?: string | null;
  customerName?: string | null;
  promisedByIso?: string | null;
  /** Embed actor audit (required for live send from cockpit). */
  ghlUserId?: string | null;
  ghlUserEmail?: string | null;
  confirmed?: boolean;
};

export type SendEcomStatusMessageResult = {
  ok: true;
  mode: GhlEcomSyncMode;
  dryRun: boolean;
  route: StatusMessageRoutePlan["route"];
  routeReason: StatusMessageRoutePlan["reason"];
  composed: ComposedStatusMessage;
  conversationMessageId?: string | null;
  notePosted: boolean;
  customFieldUpdated: boolean;
  /** Why the Opportunity status field was not written (null when written or not attempted). */
  customFieldSkipReason?: StatusCustomFieldSkipReason | null;
};

function statusMessageFieldId(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const raw = env[GHL_ECOM_CF_STATUS_MESSAGE_ENV]?.trim() ?? "";
  return raw.length > 0 ? raw : null;
}

async function postConversationMessage(
  http: StatusMessageHttp,
  input: {
    contactId: string;
    conversationId?: string | null;
    channel: StatusMessageChannel;
    message: string;
    subject: string;
    locationId?: string | null;
  },
): Promise<GhlResult & { messageId?: string | null }> {
  const type =
    input.channel === "email" ? "Email" : input.channel === "sms" ? "SMS" : "SMS";

  const payload: Record<string, unknown> = {
    type,
    contactId: input.contactId,
    message: input.message,
  };
  if (input.conversationId?.trim()) {
    payload.conversationId = input.conversationId.trim();
  }
  if (type === "Email") {
    payload.subject = input.subject;
    payload.html = input.message.replace(/\n/g, "<br/>");
  }
  if (input.locationId?.trim()) {
    payload.locationId = input.locationId.trim();
  }

  const res = await http.post("/conversations/messages", payload);
  if (!res.ok) return res;
  const root = asGhlRecord(res.body);
  const messageId =
    (typeof root?.messageId === "string" && root.messageId) ||
    (typeof root?.id === "string" && root.id) ||
    null;
  return { ...res, messageId };
}

async function postContactNote(
  http: StatusMessageHttp,
  contactId: string,
  body: string,
): Promise<GhlResult> {
  const id = contactId.trim();
  if (!id) return { ok: false, error: "Contact id is required." };
  return http.post(`/contacts/${encodeURIComponent(id)}/notes`, { body });
}

/**
 * Update ONLY the status-message custom field on the E-Commerce OPPORTUNITY. Refuses ownership keys.
 *
 * Read-only GHL check (2026-12-23, `GET /locations/{id}/customFields?model=all`):
 * `hzzyfjRFmLvuna74Smwe` "Ecom Status Message" is `model: "opportunity"`
 * (`opportunity.ecom_status_message`). The old `PUT /contacts/{id}` sent an Opportunity field id to
 * a Contact, which GHL does not store. `field_value` stays (pinned Version 2021-07-28).
 */
async function putStatusCustomField(
  http: StatusMessageHttp,
  opportunityId: string,
  field: { id: string; field_value: string },
): Promise<GhlResult> {
  const id = opportunityId.trim();
  if (!id) return { ok: false, error: "Opportunity id is required." };
  // Defense: never send assignedTo / source / tags / stage on this PUT.
  const patch = { customFields: [field] };
  return http.put(`/opportunities/${encodeURIComponent(id)}`, patch);
}

export type StatusCustomFieldSkipReason =
  | "routing_log"
  | "field_unset"
  | "no_message"
  | "no_opportunity"
  | "unchanged"
  /** Opportunity search / GET failed after the note was delivered (logged, never thrown). */
  | "lookup_failed"
  /** PUT /opportunities/{id} failed after the note was delivered (logged, never thrown). */
  | "write_failed";

export type SendEcomStatusMessageDeps = {
  http?: StatusMessageHttp;
  getMode?: () => GhlEcomSyncMode;
  env?: Record<string, string | undefined>;
  /** Injectable location id (defaults to `readGhlConfig().locationId`). */
  locationId?: string | null;
  /** Injectable sleep for the X-RateLimit-Remaining <= 3 pause (tests stay instant). */
  sleep?: (ms: number) => Promise<void>;
  /** Known Opportunity status text, when the caller already loaded the Opportunity. */
  currentStatusText?: string | null;
  /** Test hook: override the composed status blob (production uses `composeEcomStatusMessage`). */
  compose?: (input: ComposeStatusMessageInput) => ComposedStatusMessage;
};

function resolveLocationId(
  deps: SendEcomStatusMessageDeps,
): string | null {
  const injected = deps.locationId?.trim() ?? "";
  if (injected) return injected;
  const config = readGhlConfig();
  if ("error" in config) return null;
  return config.locationId;
}

function unwrapOpportunityBody(body: unknown): GhlOpportunityRecord | null {
  const root = asGhlRecord(body);
  const nested = asGhlRecord(root?.opportunity) ?? root;
  return nested ? parseOpportunity(nested) : null;
}

async function searchContactOpportunities(
  http: StatusMessageHttp,
  locationId: string,
  contactId: string,
  openOnly: boolean,
): Promise<GhlOpportunityRecord[]> {
  const status = openOnly ? "&status=open" : "";
  const path =
    `/opportunities/search?location_id=${encodeURIComponent(locationId)}` +
    `&contact_id=${encodeURIComponent(contactId)}&limit=50${status}`;
  const res = await http.get(path);
  if (!res.ok) throw new Error(res.error);
  return records(res.body, "opportunities")
    .map(parseOpportunity)
    .filter((o): o is GhlOpportunityRecord => o !== null);
}

/**
 * Live-routing fallback when the order mirror has no `ghl_opportunity_id`.
 * Uses the shared exact `WOO-#` boundary matcher (`WOO-#123` never matches `WOO-#1234`).
 */
async function resolveOpportunityByExactWooToken(input: {
  http: StatusMessageHttp;
  contactId: string;
  wooOrderId: string;
  locationId: string;
  pipelineId: string;
}): Promise<GhlOpportunityRecord | null> {
  const open = await searchContactOpportunities(
    input.http,
    input.locationId,
    input.contactId,
    true,
  );
  const openHit = findExistingEcomOpportunity(open, input.pipelineId, input.wooOrderId);
  if (openHit) return openHit;
  const all = await searchContactOpportunities(
    input.http,
    input.locationId,
    input.contactId,
    false,
  );
  return findExistingEcomOpportunity(all, input.pipelineId, input.wooOrderId);
}

async function loadOpportunityById(
  http: StatusMessageHttp,
  opportunityId: string,
): Promise<GhlOpportunityRecord | null> {
  const id = opportunityId.trim();
  if (!id) return null;
  const res = await http.get(`/opportunities/${encodeURIComponent(id)}`);
  if (!res?.ok) return null;
  return unwrapOpportunityBody(res.body);
}

/**
 * Compose + deliver status update. Log mode returns dry-run plan with zero GHL writes.
 */
export async function sendEcomStatusMessage(
  input: SendEcomStatusMessageInput,
  deps: SendEcomStatusMessageDeps = {},
): Promise<SendEcomStatusMessageResult | { ok: false; error: string }> {
  const contactId = String(input.contactId ?? "").trim();
  if (!contactId) {
    return { ok: false, error: "contactId is required." };
  }
  if (input.confirmed === false) {
    return { ok: false, error: "confirm_required" };
  }

  const mode = (deps.getMode ?? getGhlEcomSyncMode)();
  const mutate = canMutateGhlEcom(mode);
  const env = deps.env ?? process.env;
  const http = withGhlRateLimitPause(
    deps.http ?? { get: ghlGet, post: ghlPost, put: ghlPut },
    deps.sleep,
  );

  const composed = (deps.compose ?? composeEcomStatusMessage)({
    wooOrderId: input.wooOrderId,
    ecommerceStage: input.ecommerceStage,
    fulfillmentMode: input.fulfillmentMode,
    trackingOrBol: input.trackingOrBol,
    customerName: input.customerName,
    promisedByIso: input.promisedByIso,
  });

  const routePlan = planStatusMessageRoute({
    contactId,
    conversationId: input.conversationId,
    channel: input.channel ?? "auto",
  });

  if (!mutate) {
    logStructured("info", "ghl-ecom-status-message-dry-run", {
      wooOrderId: input.wooOrderId,
      contactId,
      route: routePlan.route,
      routeReason: routePlan.reason,
      subject: composed.subject,
      bodyLength: composed.plainText.length,
      ghlUserId: input.ghlUserId ?? null,
      ghlUserEmail: input.ghlUserEmail ?? null,
    });
    return {
      ok: true,
      mode,
      dryRun: true,
      route: routePlan.route,
      routeReason: routePlan.reason,
      composed,
      conversationMessageId: null,
      notePosted: false,
      customFieldUpdated: false,
    };
  }

  let conversationMessageId: string | null = null;
  let notePosted = false;
  let customFieldUpdated = false;
  let customFieldSkipReason: StatusCustomFieldSkipReason | null = null;
  let effectiveRoute = routePlan.route;
  let effectiveReason = routePlan.reason;

  if (routePlan.route === "conversations") {
    const channel: StatusMessageChannel =
      input.channel === "email" || input.channel === "sms" ? input.channel : "sms";
    let locationId = deps.locationId ?? null;
    if (!locationId) {
      const config = readGhlConfig();
      if (!("error" in config)) locationId = config.locationId;
    }
    const sent = await postConversationMessage(http, {
      contactId,
      conversationId: input.conversationId,
      channel,
      message: composed.plainText,
      subject: composed.subject,
      locationId,
    });
    if (!sent.ok) {
      // Fallback to note + CF — do not throw ownership overwrites; do not fail Woo/QBO.
      logStructured("warn", "ghl-ecom-status-message-conversations-fallback", {
        wooOrderId: input.wooOrderId,
        contactId,
        error: sent.error,
      });
      effectiveRoute = "note_and_custom_field";
      effectiveReason = "conversations_unavailable";
    } else {
      conversationMessageId = sent.messageId ?? null;
    }
  }

  if (effectiveRoute === "note_and_custom_field") {
    const noteBody = `[Live Orders status]\n${composed.plainText}`;
    const note = await postContactNote(http, contactId, noteBody);
    if (!note.ok) {
      throw new Error(note.error);
    }
    notePosted = true;

    // Opportunity field, behind the same GHL_ECOM_STATUS_ROUTING sub-flag (default log) as the
    // paid-order upsert, so both writers of this field flip together. routing_log returns first:
    // no extra GHL lookup, and never a PUT /contacts/{id} custom-field write.
    const plan = planEcomStatusMessageField({ env, message: composed.plainText });
    if (!plan.write) {
      customFieldSkipReason = plan.reason;
      logStructured("info", "ghl-ecom-status-message-cf-skipped", {
        wooOrderId: input.wooOrderId,
        model: "opportunity",
        reason: customFieldSkipReason,
        fieldConfigured: Boolean(statusMessageFieldId(env)),
      });
    } else {
      // Fault isolation: the note above is already delivered. A failed Opportunity lookup or PUT
      // is logged and reported as a skip reason, never thrown (a 500 here would invite a staff
      // retry that posts a duplicate customer note).
      let opportunityId = String(input.opportunityId ?? "").trim();
      let stage: "lookup" | "write" = "lookup";
      try {
        let loaded: GhlOpportunityRecord | null = null;
        const knownStatus = deps.currentStatusText;
        if (!opportunityId) {
          const lookupContactId = String(input.opportunityLookupContactId ?? "").trim();
          const locationId = lookupContactId ? resolveLocationId(deps) : null;
          if (lookupContactId && locationId) {
            loaded = await resolveOpportunityByExactWooToken({
              http,
              contactId: lookupContactId,
              wooOrderId: String(input.wooOrderId ?? "").trim(),
              locationId,
              pipelineId: env.GHL_ECOM_PIPELINE_ID?.trim() ?? "",
            });
            opportunityId = loaded?.id ?? "";
          }
        } else if (knownStatus == null) {
          loaded = await loadOpportunityById(http, opportunityId);
        }
        if (!opportunityId) {
          customFieldSkipReason = "no_opportunity";
          logStructured("info", "ghl-ecom-status-message-cf-skipped", {
            wooOrderId: input.wooOrderId,
            model: "opportunity",
            reason: customFieldSkipReason,
            fieldConfigured: Boolean(statusMessageFieldId(env)),
          });
        } else {
          const current =
            knownStatus != null
              ? knownStatus
              : loaded
                ? readGhlOpportunityCustomFieldValue(loaded, plan.field.id)
                : null;
          if (opportunityStatusFieldUnchanged(current, plan.field.field_value)) {
            customFieldSkipReason = "unchanged";
            logStructured("info", "ghl-ecom-status-message-cf-skipped", {
              wooOrderId: input.wooOrderId,
              model: "opportunity",
              reason: customFieldSkipReason,
              fieldConfigured: true,
            });
          } else {
            stage = "write";
            const cf = await putStatusCustomField(http, opportunityId, plan.field);
            if (!cf.ok) {
              throw new Error(cf.error);
            }
            customFieldUpdated = true;
          }
        }
      } catch (error: unknown) {
        customFieldUpdated = false;
        customFieldSkipReason = stage === "write" ? "write_failed" : "lookup_failed";
        logStructured("warn", "ghl-ecom-status-message-cf-failed", {
          wooOrderId: input.wooOrderId,
          opportunityId: opportunityId || null,
          model: "opportunity",
          reason: customFieldSkipReason,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  logStructured("info", "ghl-ecom-status-message-sent", {
    wooOrderId: input.wooOrderId,
    contactId,
    route: effectiveRoute,
    routeReason: effectiveReason,
    notePosted,
    customFieldUpdated,
    customFieldSkipReason,
    conversationMessageId,
    ghlUserId: input.ghlUserId ?? null,
    ghlUserEmail: input.ghlUserEmail ?? null,
  });

  return {
    ok: true,
    mode,
    dryRun: false,
    route: effectiveRoute,
    routeReason: effectiveReason,
    composed,
    conversationMessageId,
    notePosted,
    customFieldUpdated,
    customFieldSkipReason,
  };
}

/** Source-level guard helper for tests. */
export function statusMessagePatchTouchesOwnership(
  patch: Record<string, unknown>,
): boolean {
  return "assignedTo" in patch || "source" in patch || "tags" in patch;
}

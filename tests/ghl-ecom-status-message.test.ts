/**
 * Packet ghl-ecom-7 — GHL status message compose + Conversations / note+CF fallback.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  composeEcomStatusMessage,
  planStatusMessageRoute,
  sendEcomStatusMessage,
  statusMessagePatchTouchesOwnership,
  GHL_ECOM_CF_STATUS_MESSAGE_ENV,
} from "@/server/ghl/ecom-status-message";
import {
  canMutateGhlEcom,
  getGhlEcomSyncMode,
} from "@/server/pipeline/ghl-ecom-sync-mode";

function read(rel: string): string {
  return readFileSync(join(process.cwd(), rel), "utf8");
}

describe("GHL_ECOM_SYNC_MODE gate", () => {
  it("fails closed to log", () => {
    expect(getGhlEcomSyncMode({})).toBe("log");
    expect(canMutateGhlEcom("log")).toBe(false);
    expect(canMutateGhlEcom("live")).toBe(true);
  });
});

describe("composeEcomStatusMessage", () => {
  it("includes stage, fulfillment, and tracking", () => {
    const msg = composeEcomStatusMessage({
      wooOrderId: "9007",
      ecommerceStage: "dispatched",
      fulfillmentMode: "FEDEX_LTL",
      trackingOrBol: "PRO 555",
      customerName: "Jordan",
    });
    expect(msg.subject).toBe("WOO-#9007 — Dispatched");
    expect(msg.plainText).toContain("Status: Dispatched");
    expect(msg.plainText).toContain("Fulfillment: FedEx LTL");
    expect(msg.plainText).toContain("Tracking / window: PRO 555");
    expect(msg.plainText).toContain("Hi Jordan");
  });
});

describe("planStatusMessageRoute", () => {
  it("prefers Conversations when conversationId is scoped", () => {
    expect(
      planStatusMessageRoute({
        contactId: "c1",
        conversationId: "conv-1",
      }),
    ).toEqual({ route: "conversations", reason: "conversation_scoped" });
  });

  it("uses Conversations for explicit sms/email channel", () => {
    expect(
      planStatusMessageRoute({ contactId: "c1", channel: "sms" }),
    ).toEqual({ route: "conversations", reason: "contact_sms_capable" });
  });

  it("falls back to note + custom field without conversation scope", () => {
    expect(planStatusMessageRoute({ contactId: "c1", channel: "auto" })).toEqual({
      route: "note_and_custom_field",
      reason: "no_conversation_scope",
    });
  });
});

describe("sendEcomStatusMessage", () => {
  it("dry-runs in log mode with zero GHL HTTP", async () => {
    const post = vi.fn();
    const put = vi.fn();
    const result = await sendEcomStatusMessage(
      {
        wooOrderId: "9007",
        contactId: "contact-1",
        ecommerceStage: "qc_ready",
        fulfillmentMode: "SCOTTSDALE_PICKUP",
        trackingOrBol: null,
        confirmed: true,
      },
      {
        getMode: () => "log",
        http: { get: vi.fn(), post, put },
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.dryRun).toBe(true);
    expect(result.route).toBe("note_and_custom_field");
    expect(post).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it("posts Conversations message in live mode when conversation scoped", async () => {
    const post = vi.fn(async () => ({
      ok: true as const,
      body: { messageId: "msg-1" },
      locationId: "loc-1",
    }));
    const put = vi.fn();
    const result = await sendEcomStatusMessage(
      {
        wooOrderId: "9007",
        contactId: "contact-1",
        conversationId: "conv-9",
        channel: "sms",
        ecommerceStage: "dispatched",
        fulfillmentMode: "FEDEX_LTL",
        trackingOrBol: "PRO 1",
        confirmed: true,
        ghlUserId: "user-1",
      },
      {
        getMode: () => "live",
        http: { get: vi.fn(), post, put },
        env: {},
        locationId: "loc-1",
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.dryRun).toBe(false);
    expect(result.route).toBe("conversations");
    expect(result.conversationMessageId).toBe("msg-1");
    expect(post).toHaveBeenCalledWith(
      "/conversations/messages",
      expect.objectContaining({
        type: "SMS",
        contactId: "contact-1",
        conversationId: "conv-9",
      }),
    );
    expect(put).not.toHaveBeenCalled();
  });

  it("falls back to note + CF when Conversations fails", async () => {
    const post = vi.fn(async (path: string) => {
      if (path === "/conversations/messages") {
        return { ok: false as const, error: "conversations down" };
      }
      return { ok: true as const, body: {}, locationId: "loc-1" };
    });
    const put = vi.fn(async () => ({
      ok: true as const,
      body: {},
      locationId: "loc-1",
    }));
    const result = await sendEcomStatusMessage(
      {
        wooOrderId: "9007",
        contactId: "contact-1",
        opportunityId: "opp-9007",
        conversationId: "conv-9",
        channel: "sms",
        ecommerceStage: "delivered",
        fulfillmentMode: "FACTORY_DELIVERY_TEAM",
        confirmed: true,
      },
      {
        getMode: () => "live",
        http: { get: vi.fn(), post, put },
        env: { [GHL_ECOM_CF_STATUS_MESSAGE_ENV]: "cf-status-1", GHL_ECOM_STATUS_ROUTING: "live" },
        locationId: "loc-1",
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.route).toBe("note_and_custom_field");
    expect(result.routeReason).toBe("conversations_unavailable");
    expect(result.notePosted).toBe(true);
    expect(result.customFieldUpdated).toBe(true);
    expect(post).toHaveBeenCalledWith(
      "/contacts/contact-1/notes",
      expect.objectContaining({ body: expect.stringContaining("Live Orders status") }),
    );
    const putArgs = put.mock.calls[0] as unknown as [string, Record<string, unknown>];
    // Phase 1: the field is model=opportunity, so the PUT targets the Opportunity, never the Contact.
    expect(putArgs[0]).toBe("/opportunities/opp-9007");
    const putPayload = putArgs[1];
    expect(Object.keys(putPayload)).toEqual(["customFields"]);
    const customFields = putPayload.customFields as Array<{ id: string; field_value: string }> | undefined;
    expect(customFields?.[0]?.id).toBe("cf-status-1");
    expect(customFields?.[0]?.field_value).toContain("WOO-#9007");
    expect(statusMessagePatchTouchesOwnership(putPayload)).toBe(false);
    expect(result.customFieldSkipReason).toBeNull();
  });

  it.each([
    ["routing_log", { [GHL_ECOM_CF_STATUS_MESSAGE_ENV]: "cf-status-1" }, "opp-1"],
    ["field_unset", { GHL_ECOM_STATUS_ROUTING: "live" }, "opp-1"],
    ["no_opportunity", { [GHL_ECOM_CF_STATUS_MESSAGE_ENV]: "cf-status-1", GHL_ECOM_STATUS_ROUTING: "live" }, null],
  ] as const)("skips the Opportunity field write (%s) but still posts the note", async (reason, env, opportunityId) => {
    const post = vi.fn(async () => ({ ok: true as const, body: {}, locationId: "loc-1" }));
    const put = vi.fn(async () => ({ ok: true as const, body: {}, locationId: "loc-1" }));
    const result = await sendEcomStatusMessage(
      {
        wooOrderId: "9008",
        contactId: "contact-1",
        opportunityId,
        ecommerceStage: "delivered",
        fulfillmentMode: "FACTORY_DELIVERY_TEAM",
        confirmed: true,
      },
      { getMode: () => "live", http: { get: vi.fn(), post, put }, env: { ...env }, locationId: "loc-1" },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.notePosted).toBe(true);
    expect(result.customFieldUpdated).toBe(false);
    expect(result.customFieldSkipReason).toBe(reason);
    expect(put).not.toHaveBeenCalled();
  });

  it("never PUTs a custom field onto /contacts/{id}", () => {
    const mod = read("src/server/ghl/ecom-status-message.ts");
    expect(mod).not.toMatch(/http\.put\(`\/contacts\//);
    expect(mod).toContain("http.put(`/opportunities/${encodeURIComponent(id)}`");
    const api = read("src/app/api/embed/orders/status-message/route.ts");
    expect(api).toContain("opportunityId: String(mirror.ghl_opportunity_id");
  });

  it("never includes ownership keys in CF patch helper", () => {
    expect(statusMessagePatchTouchesOwnership({ assignedTo: "x" })).toBe(true);
    expect(statusMessagePatchTouchesOwnership({ source: "web" })).toBe(true);
    expect(statusMessagePatchTouchesOwnership({ tags: ["a"] })).toBe(true);
    expect(
      statusMessagePatchTouchesOwnership({
        customFields: [{ id: "cf", field_value: "ok" }],
      }),
    ).toBe(false);
  });
});

describe("source guards", () => {
  it("wires cockpit CTA and API without Twilio ownership", () => {
    const mod = read("src/server/ghl/ecom-status-message.ts");
    const api = read("src/app/api/embed/orders/status-message/route.ts");
    const cockpit = read("src/app/embed/orders/LiveOrdersCockpit.tsx");
    expect(mod).toContain("Hub never owns Twilio");
    expect(mod).toContain("/conversations/messages");
    expect(mod).toContain("assignedTo");
    expect(mod).toContain("GHL_ECOM_SYNC_MODE");
    expect(api).toContain("sendEcomStatusMessage");
    expect(cockpit).toContain("send-status-message-btn");
    expect(cockpit).toContain("Send Status SMS/Email via GHL");
    expect(mod).not.toContain("twilio");
    expect(api).not.toContain("twilio");
  });
});

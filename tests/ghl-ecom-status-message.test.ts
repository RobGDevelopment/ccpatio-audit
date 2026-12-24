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
import { GHL_RATE_LIMIT_PAUSE_MS } from "@/server/ghl/ecom-order-upsert";
import { planEcomStatusMessageField } from "@/server/ghl/ecom-order-upsert";

const ok = (body: unknown = {}, extra: Record<string, unknown> = {}) => ({
  ok: true as const,
  body,
  locationId: "loc-1",
  ...extra,
});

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
    const get = vi.fn(async () =>
      ok({ opportunity: { id: "opp-9007", name: "WOO-#9007 — Pat", customFields: [] } }),
    );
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
        http: { get, post, put },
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
    const get = vi.fn(async () => ok({ opportunities: [] }));
    const result = await sendEcomStatusMessage(
      {
        wooOrderId: "9008",
        contactId: "contact-1",
        opportunityId,
        ecommerceStage: "delivered",
        fulfillmentMode: "FACTORY_DELIVERY_TEAM",
        confirmed: true,
      },
      { getMode: () => "live", http: { get, post, put }, env: { ...env }, locationId: "loc-1" },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.notePosted).toBe(true);
    expect(result.customFieldUpdated).toBe(false);
    expect(result.customFieldSkipReason).toBe(reason);
    expect(put).not.toHaveBeenCalled();
    if (reason === "routing_log" || reason === "field_unset") {
      expect(get).not.toHaveBeenCalled();
    }
  });

  it("records no_message and never looks up an Opportunity when the composed text is blank", async () => {
    expect(
      planEcomStatusMessageField({
        env: { GHL_ECOM_STATUS_ROUTING: "live", [GHL_ECOM_CF_STATUS_MESSAGE_ENV]: "cf-status-1" },
        message: "   ",
      }),
    ).toEqual({ write: false, reason: "no_message" });
    const post = vi.fn(async () => ok());
    const put = vi.fn(async () => ok());
    const get = vi.fn(async () => ok({ opportunities: [] }));
    const result = await sendEcomStatusMessage(
      {
        wooOrderId: "9008",
        contactId: "contact-1",
        opportunityId: null,
        ecommerceStage: "delivered",
        fulfillmentMode: "FACTORY_DELIVERY_TEAM",
        confirmed: true,
      },
      {
        getMode: () => "live",
        http: { get, post, put },
        env: { [GHL_ECOM_CF_STATUS_MESSAGE_ENV]: "cf-status-1", GHL_ECOM_STATUS_ROUTING: "live" },
        locationId: "loc-1",
        compose: () => ({
          subject: "",
          body: "   ",
          plainText: "   ",
          stageLabel: "Delivered",
          fulfillmentLabel: "Factory Delivery",
        }),
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.customFieldSkipReason).toBe("no_message");
    expect(put).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });

  it("routing_log with a null mirror opportunity short-circuits with zero GHL opportunity lookups", async () => {
    const post = vi.fn(async () => ok());
    const put = vi.fn(async () => ok());
    const get = vi.fn(async () => ok({ opportunities: [{ id: "opp-123", name: "WOO-#123 — A" }] }));
    const result = await sendEcomStatusMessage(
      {
        wooOrderId: "123",
        contactId: "contact-1",
        opportunityId: null,
        ecommerceStage: "delivered",
        fulfillmentMode: "FACTORY_DELIVERY_TEAM",
        confirmed: true,
      },
      {
        getMode: () => "live",
        http: { get, post, put },
        env: { [GHL_ECOM_CF_STATUS_MESSAGE_ENV]: "cf-status-1" },
        locationId: "loc-1",
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.customFieldSkipReason).toBe("routing_log");
    expect(get).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it("null-mirror live routing resolves WOO-#123 and rejects WOO-#1234", async () => {
    const post = vi.fn(async () => ok());
    const put = vi.fn(async (_path: string, _body: unknown) => ok());
    const get = vi.fn(async (path: string) => {
      if (path.includes("/opportunities/search")) {
        return ok({
          opportunities: [
            { id: "opp-1234", name: "WOO-#1234 — Longer", pipelineId: "pipe-ecom" },
            { id: "opp-123", name: "WOO-#123 — Exact", pipelineId: "pipe-ecom" },
          ],
        });
      }
      return ok({ opportunity: { id: "opp-123", name: "WOO-#123 — Exact", customFields: [] } });
    });
    const result = await sendEcomStatusMessage(
      {
        wooOrderId: "123",
        contactId: "contact-1",
        opportunityId: null,
        opportunityLookupContactId: "contact-1",
        ecommerceStage: "delivered",
        fulfillmentMode: "FACTORY_DELIVERY_TEAM",
        confirmed: true,
      },
      {
        getMode: () => "live",
        http: { get, post, put },
        env: {
          [GHL_ECOM_CF_STATUS_MESSAGE_ENV]: "cf-status-1",
          GHL_ECOM_STATUS_ROUTING: "live",
          GHL_ECOM_PIPELINE_ID: "pipe-ecom",
        },
        locationId: "loc-1",
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.customFieldUpdated).toBe(true);
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0]?.[0]).toBe("/opportunities/opp-123");
    expect(put.mock.calls.some((call) => String(call[0] ?? "").startsWith("/contacts/"))).toBe(false);
    const searchPaths = get.mock.calls.map((c) => String(c[0])).filter((p) => p.includes("/opportunities/search"));
    expect(searchPaths.length).toBeGreaterThan(0);
    for (const p of searchPaths) {
      expect(p).toContain("location_id=loc-1");
      expect(p).toContain("contact_id=contact-1");
      expect(p).toContain("limit=50");
    }
  });

  it("null-mirror fallback is scoped by the mirror contact, never the request-body contact", async () => {
    const post = vi.fn(async () => ok());
    const put = vi.fn(async (_path: string, _body: unknown) => ok());
    const get = vi.fn(async (_path: string) =>
      ok({ opportunities: [{ id: "opp-123", name: "WOO-#123 — Exact", pipelineId: "pipe-ecom" }] }),
    );
    const env = {
      [GHL_ECOM_CF_STATUS_MESSAGE_ENV]: "cf-status-1",
      GHL_ECOM_STATUS_ROUTING: "live",
      GHL_ECOM_PIPELINE_ID: "pipe-ecom",
    };
    const base = {
      wooOrderId: "123",
      contactId: "body-contact",
      opportunityId: null,
      ecommerceStage: "delivered",
      fulfillmentMode: "FACTORY_DELIVERY_TEAM",
      confirmed: true,
    };
    const scoped = await sendEcomStatusMessage(
      { ...base, opportunityLookupContactId: "mirror-contact" },
      { getMode: () => "live", http: { get, post, put }, env, locationId: "loc-1" },
    );
    expect(scoped.ok).toBe(true);
    const paths = get.mock.calls.map((c) => String(c[0]));
    expect(paths.every((p) => p.includes("contact_id=mirror-contact"))).toBe(true);
    expect(paths.some((p) => p.includes("body-contact"))).toBe(false);
    // The note still goes to the delivery contact.
    expect(post).toHaveBeenCalledWith("/contacts/body-contact/notes", expect.anything());

    get.mockClear();
    put.mockClear();
    const unscoped = await sendEcomStatusMessage(
      { ...base, opportunityLookupContactId: null },
      { getMode: () => "live", http: { get, post, put }, env, locationId: "loc-1" },
    );
    expect(unscoped.ok).toBe(true);
    if (!unscoped.ok) return;
    expect(unscoped.customFieldSkipReason).toBe("no_opportunity");
    expect(get).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it("skips an unchanged status from a search payload that uses fieldValueString", async () => {
    const composed = composeEcomStatusMessage({
      wooOrderId: "123",
      ecommerceStage: "delivered",
      fulfillmentMode: "FACTORY_DELIVERY_TEAM",
    });
    const post = vi.fn(async () => ok());
    const put = vi.fn(async () => ok());
    const get = vi.fn(async () =>
      ok({
        opportunities: [
          {
            id: "opp-123",
            name: "WOO-#123 — Exact",
            pipelineId: "pipe-ecom",
            customFields: [{ id: "cf-status-1", fieldValueString: `  ${composed.plainText}  ` }],
          },
        ],
      }),
    );
    const result = await sendEcomStatusMessage(
      {
        wooOrderId: "123",
        contactId: "contact-1",
        opportunityId: null,
        opportunityLookupContactId: "contact-1",
        ecommerceStage: "delivered",
        fulfillmentMode: "FACTORY_DELIVERY_TEAM",
        confirmed: true,
      },
      {
        getMode: () => "live",
        http: { get, post, put },
        env: {
          [GHL_ECOM_CF_STATUS_MESSAGE_ENV]: "cf-status-1",
          GHL_ECOM_STATUS_ROUTING: "live",
          GHL_ECOM_PIPELINE_ID: "pipe-ecom",
        },
        locationId: "loc-1",
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.customFieldSkipReason).toBe("unchanged");
    expect(put).not.toHaveBeenCalled();
  });

  it("skips an unchanged status from GET /opportunities/{id} (mirror id) that uses fieldValueString", async () => {
    const composed = composeEcomStatusMessage({
      wooOrderId: "9011",
      ecommerceStage: "delivered",
      fulfillmentMode: "FACTORY_DELIVERY_TEAM",
    });
    const post = vi.fn(async () => ok());
    const put = vi.fn(async () => ok());
    const get = vi.fn(async (_path: string) =>
      ok({
        opportunity: {
          id: "opp-9011",
          name: "WOO-#9011 — Pat",
          customFields: [{ id: "cf-status-1", fieldValueString: composed.plainText }],
        },
      }),
    );
    const result = await sendEcomStatusMessage(
      {
        wooOrderId: "9011",
        contactId: "contact-1",
        opportunityId: "opp-9011",
        ecommerceStage: "delivered",
        fulfillmentMode: "FACTORY_DELIVERY_TEAM",
        confirmed: true,
      },
      {
        getMode: () => "live",
        http: { get, post, put },
        env: { [GHL_ECOM_CF_STATUS_MESSAGE_ENV]: "cf-status-1", GHL_ECOM_STATUS_ROUTING: "live" },
        locationId: "loc-1",
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(get.mock.calls[0]?.[0]).toBe("/opportunities/opp-9011");
    expect(result.customFieldSkipReason).toBe("unchanged");
    expect(put).not.toHaveBeenCalled();
  });

  it("a failed Opportunity search is lookup_failed: note delivered, no throw, zero PUTs", async () => {
    const post = vi.fn(async () => ok());
    const put = vi.fn(async () => ok());
    const get = vi.fn(async () => ({ ok: false as const, error: "GHL 502" }));
    const result = await sendEcomStatusMessage(
      {
        wooOrderId: "123",
        contactId: "contact-1",
        opportunityId: null,
        opportunityLookupContactId: "contact-1",
        ecommerceStage: "delivered",
        fulfillmentMode: "FACTORY_DELIVERY_TEAM",
        confirmed: true,
      },
      {
        getMode: () => "live",
        http: { get, post, put },
        env: { [GHL_ECOM_CF_STATUS_MESSAGE_ENV]: "cf-status-1", GHL_ECOM_STATUS_ROUTING: "live" },
        locationId: "loc-1",
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.notePosted).toBe(true);
    expect(result.customFieldUpdated).toBe(false);
    expect(result.customFieldSkipReason).toBe("lookup_failed");
    expect(put).not.toHaveBeenCalled();
  });

  it("a failed PUT /opportunities/{id} is write_failed: note delivered, no throw", async () => {
    const post = vi.fn(async () => ok());
    const put = vi.fn(async (_path: string, _body: unknown) => ({ ok: false as const, error: "GHL 422" }));
    const get = vi.fn(async () =>
      ok({ opportunity: { id: "opp-9012", name: "WOO-#9012 — Pat", customFields: [] } }),
    );
    const result = await sendEcomStatusMessage(
      {
        wooOrderId: "9012",
        contactId: "contact-1",
        opportunityId: "opp-9012",
        ecommerceStage: "delivered",
        fulfillmentMode: "FACTORY_DELIVERY_TEAM",
        confirmed: true,
      },
      {
        getMode: () => "live",
        http: { get, post, put },
        env: { [GHL_ECOM_CF_STATUS_MESSAGE_ENV]: "cf-status-1", GHL_ECOM_STATUS_ROUTING: "live" },
        locationId: "loc-1",
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.notePosted).toBe(true);
    expect(result.customFieldUpdated).toBe(false);
    expect(result.customFieldSkipReason).toBe("write_failed");
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls.some((call) => String(call[0] ?? "").startsWith("/contacts/"))).toBe(false);
  });

  it("a failed Contact Note still throws (nothing was delivered) and never reaches the Opportunity", async () => {
    const post = vi.fn(async () => ({ ok: false as const, error: "note down" }));
    const put = vi.fn(async () => ok());
    const get = vi.fn(async () => ok({ opportunities: [] }));
    await expect(
      sendEcomStatusMessage(
        {
          wooOrderId: "9013",
          contactId: "contact-1",
          opportunityId: "opp-9013",
          ecommerceStage: "delivered",
          fulfillmentMode: "FACTORY_DELIVERY_TEAM",
          confirmed: true,
        },
        {
          getMode: () => "live",
          http: { get, post, put },
          env: { [GHL_ECOM_CF_STATUS_MESSAGE_ENV]: "cf-status-1", GHL_ECOM_STATUS_ROUTING: "live" },
          locationId: "loc-1",
        },
      ),
    ).rejects.toThrow("note down");
    expect(get).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });

  it("never sleeps when responses omit X-RateLimit-Remaining", async () => {
    const sleeps: number[] = [];
    const post = vi.fn(async () => ok());
    const put = vi.fn(async () => ok());
    const get = vi.fn(async () =>
      ok({ opportunity: { id: "opp-9014", name: "WOO-#9014 — Pat", customFields: [] } }),
    );
    const result = await sendEcomStatusMessage(
      {
        wooOrderId: "9014",
        contactId: "contact-1",
        opportunityId: "opp-9014",
        ecommerceStage: "delivered",
        fulfillmentMode: "FACTORY_DELIVERY_TEAM",
        confirmed: true,
      },
      {
        getMode: () => "live",
        http: { get, post, put },
        env: { [GHL_ECOM_CF_STATUS_MESSAGE_ENV]: "cf-status-1", GHL_ECOM_STATUS_ROUTING: "live" },
        locationId: "loc-1",
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.customFieldUpdated).toBe(true);
    expect(sleeps).toEqual([]);
  });

  it("skips PUT /opportunities/{id} when the Opportunity status text is unchanged", async () => {
    const composed = composeEcomStatusMessage({
      wooOrderId: "9009",
      ecommerceStage: "delivered",
      fulfillmentMode: "FACTORY_DELIVERY_TEAM",
    });
    const post = vi.fn(async () => ok());
    const put = vi.fn(async () => ok());
    const get = vi.fn(async () =>
      ok({
        opportunity: {
          id: "opp-9009",
          name: "WOO-#9009 — Pat",
          customFields: [{ id: "cf-status-1", fieldValue: composed.plainText }],
        },
      }),
    );
    const result = await sendEcomStatusMessage(
      {
        wooOrderId: "9009",
        contactId: "contact-1",
        opportunityId: "opp-9009",
        ecommerceStage: "delivered",
        fulfillmentMode: "FACTORY_DELIVERY_TEAM",
        confirmed: true,
      },
      {
        getMode: () => "live",
        http: { get, post, put },
        env: { [GHL_ECOM_CF_STATUS_MESSAGE_ENV]: "cf-status-1", GHL_ECOM_STATUS_ROUTING: "live" },
        locationId: "loc-1",
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.customFieldUpdated).toBe(false);
    expect(result.customFieldSkipReason).toBe("unchanged");
    expect(put).not.toHaveBeenCalled();
    expect(result.notePosted).toBe(true);
  });

  it("pauses 10s when GHL reports X-RateLimit-Remaining <= 3", async () => {
    const sleeps: number[] = [];
    const post = vi.fn(async () => ok({}, { rateLimitRemaining: 3 }));
    const put = vi.fn(async () => ok({}, { rateLimitRemaining: 50 }));
    const get = vi.fn(async () =>
      ok({ opportunity: { id: "opp-9010", name: "WOO-#9010 — Pat", customFields: [] } }),
    );
    const result = await sendEcomStatusMessage(
      {
        wooOrderId: "9010",
        contactId: "contact-1",
        opportunityId: "opp-9010",
        ecommerceStage: "delivered",
        fulfillmentMode: "FACTORY_DELIVERY_TEAM",
        confirmed: true,
      },
      {
        getMode: () => "live",
        http: { get, post, put },
        env: { [GHL_ECOM_CF_STATUS_MESSAGE_ENV]: "cf-status-1", GHL_ECOM_STATUS_ROUTING: "live" },
        locationId: "loc-1",
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.customFieldUpdated).toBe(true);
    expect(sleeps).toContain(GHL_RATE_LIMIT_PAUSE_MS);
    expect(GHL_RATE_LIMIT_PAUSE_MS).toBe(10_000);
  });

  it("never PUTs a custom field onto /contacts/{id}", () => {
    const mod = read("src/server/ghl/ecom-status-message.ts");
    expect(mod).not.toMatch(/http\.put\(`\/contacts\//);
    expect(mod).toContain("http.put(`/opportunities/${encodeURIComponent(id)}`");
    const api = read("src/app/api/embed/orders/status-message/route.ts");
    expect(api).toContain("opportunityId: String(mirror.ghl_opportunity_id");
    expect(api).toContain("mirror.woo_order_id");
    expect(api).not.toMatch(/body\.opportunityId/);
    expect(api).toContain("opportunityLookupContactId: String(mirror.ghl_contact_id");
    expect(api).not.toMatch(/opportunityLookupContactId:[^\n]*body\./);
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

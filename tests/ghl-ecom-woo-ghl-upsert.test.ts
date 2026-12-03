/**
 * Packet ghl-ecom-2 — Contact dedupe, ownership preservation, quote-nurture,
 * idempotent E-Commerce Opportunity upsert, and log/live mode gates.
 */
import { describe, expect, it, vi } from "vitest";
import {
  buildConvertedCheckoutNote,
  buildCrmContextFromContact,
  buildEcomHubDeepLink,
  buildEcomOpportunityTitle,
  detectFulfillmentModeFromWoo,
  findExistingEcomOpportunity,
  findOpenShowroomOpportunity,
  normalizeGhlEmail,
  normalizeGhlPhoneE164,
  planContactBlankFieldPatch,
  planContactTagsToAppend,
  planContactWritePayload,
  upsertWooPaidOrderToGhl,
  type GhlContactRecord,
  type GhlHttp,
  type GhlOpportunityRecord,
} from "@/server/ghl/ecom-order-upsert";
import {
  canMutateGhlEcom,
  getGhlEcomSyncMode,
} from "@/server/pipeline/ghl-ecom-sync-mode";
import type { WooOrderWebhook } from "@/server/woocommerce/ingress.schema";

function baseOrder(overrides: Partial<WooOrderWebhook> = {}): WooOrderWebhook {
  return {
    id: 9001,
    status: "processing",
    currency: "USD",
    total: "1840.50",
    billing: {
      first_name: "Alex",
      last_name: "Rivera",
      email: "Alex.Rivera@Example.com",
      phone: "(480) 555-1212",
    },
    shipping_lines: [
      {
        method_id: "ccpatio_pickup_scottsdale",
        method_title: "Scottsdale Showroom Pickup",
      },
    ],
    line_items: [
      {
        id: 1,
        name: "Bravada Club Chair",
        product_id: 10,
        quantity: 1,
        sku: "BRA-CLUB",
        meta_data: [
          { key: "powder_coat", value: "PWD-BLACK" },
          { key: "fabric_sku", value: "FAB-CAN-WHI" },
        ],
      },
    ],
    meta_data: [],
    ...overrides,
  } as WooOrderWebhook;
}

describe("GHL_ECOM_SYNC_MODE gate", () => {
  it("fails closed to log", () => {
    expect(getGhlEcomSyncMode({})).toBe("log");
    expect(getGhlEcomSyncMode({ GHL_ECOM_SYNC_MODE: "LOG" })).toBe("log");
    expect(getGhlEcomSyncMode({ GHL_ECOM_SYNC_MODE: "approve" })).toBe("log");
    expect(canMutateGhlEcom("log")).toBe(false);
  });

  it("enables live mutations only for live", () => {
    expect(getGhlEcomSyncMode({ GHL_ECOM_SYNC_MODE: "live" })).toBe("live");
    expect(canMutateGhlEcom("live")).toBe(true);
  });
});

describe("normalize email + E.164 phone", () => {
  it("normalizes email to lowercase trimmed", () => {
    expect(normalizeGhlEmail("  Foo@Bar.COM ")).toBe("foo@bar.com");
    expect(normalizeGhlEmail("not-an-email")).toBeNull();
    expect(normalizeGhlEmail("")).toBeNull();
  });

  it("normalizes US phones to +1 E.164", () => {
    expect(normalizeGhlPhoneE164("(480) 555-1212")).toBe("+14805551212");
    expect(normalizeGhlPhoneE164("4805551212")).toBe("+14805551212");
    expect(normalizeGhlPhoneE164("1-480-555-1212")).toBe("+14805551212");
    expect(normalizeGhlPhoneE164("+14805551212")).toBe("+14805551212");
    expect(normalizeGhlPhoneE164("555")).toBeNull();
  });
});

describe("ownership + tag append plan", () => {
  it("reuses existing contact without inventing overwrite of assignedTo/source", () => {
    const plan = planContactWritePayload({
      existing: {
        id: "c1",
        assignedTo: "rep-mia",
        source: "Showroom Walk-in",
        tags: ["Trade", "VIP"],
      },
      email: "a@b.com",
      phoneE164: "+14805551212",
      firstName: "Alex",
      lastName: "Rivera",
      name: "Alex Rivera",
    });
    expect(plan.action).toBe("reuse");
    expect(plan.contactId).toBe("c1");
    expect(plan.createPayload).toBeNull();
    expect(plan.preserveAssignedTo).toBe("rep-mia");
    expect(plan.preserveSource).toBe("Showroom Walk-in");
  });

  it("create payload omits assignedTo and source", () => {
    const plan = planContactWritePayload({
      existing: null,
      email: "a@b.com",
      phoneE164: "+14805551212",
      firstName: "Alex",
      lastName: "Rivera",
      name: "Alex Rivera",
    });
    expect(plan.action).toBe("create");
    expect(plan.createPayload).toBeTruthy();
    expect(plan.createPayload).not.toHaveProperty("assignedTo");
    expect(plan.createPayload).not.toHaveProperty("source");
  });

  it("fills only blank contact fields and never plans assignedTo/source", () => {
    const patch = planContactBlankFieldPatch({
      existing: {
        email: null,
        phone: "",
        firstName: "Alex",
        lastName: "",
        name: "Alex",
      },
      email: "alex.rivera@example.com",
      phoneE164: "+14805551212",
      firstName: "Alexander",
      lastName: "Rivera",
      name: "Alex Rivera",
    });
    expect(patch).toEqual({
      email: "alex.rivera@example.com",
      phone: "+14805551212",
      lastName: "Rivera",
    });
    expect(patch).not.toHaveProperty("firstName"); // already present
    expect(patch).not.toHaveProperty("name"); // already present ("Alex")
    expect(patch).not.toHaveProperty("assignedTo");
    expect(patch).not.toHaveProperty("source");
  });

  it("appends E-Commerce + fulfillment + Repeat Buyer without dropping existing tags", () => {
    const appended = planContactTagsToAppend({
      existingTags: ["Trade", "Showroom"],
      fulfillmentMode: "SCOTTSDALE_PICKUP",
      isRepeatBuyer: true,
    });
    expect(appended).toEqual([
      "E-Commerce",
      "Scottsdale Pickup",
      "Repeat Buyer",
    ]);
    expect(appended).not.toContain("Trade");
  });

  it("detects Trade / swatch / VIP into crm_context", () => {
    const ctx = buildCrmContextFromContact({
      assignedTo: "rep-kian",
      assignedToName: "Kian",
      source: "Trade Referral",
      tags: ["Trade", "Fabric Sample", "VIP", "E-Commerce"],
      isRepeatBuyer: true,
      openShowroomOpportunityId: "show-1",
    });
    expect(ctx.isTradeOrDesigner).toBe(true);
    expect(ctx.isVip).toBe(true);
    expect(ctx.isRepeatBuyer).toBe(true);
    expect(ctx.swatchTags).toEqual(["Fabric Sample"]);
    expect(ctx.assignedTo).toBe("rep-kian");
    expect(ctx.source).toBe("Trade Referral");
    expect(ctx.openShowroomOpportunityId).toBe("show-1");
  });
});

describe("showroom quote nurture (non-destructive)", () => {
  it("builds conversion note with WOO id and money", () => {
    expect(buildConvertedCheckoutNote({ wooOrderId: 9001, total: "1840.5" })).toBe(
      "Converted via Web Checkout WOO-#9001 — $1840.50",
    );
  });

  it("finds open showroom opp outside ecom pipeline; ignores ecom opp", () => {
    const opps: GhlOpportunityRecord[] = [
      {
        id: "ecom-1",
        name: "WOO-#9001 — Alex ($1840.50)",
        status: "open",
        pipelineId: "pipe-ecom",
        pipelineStageId: "stage-paid",
        contactId: "c1",
        assignedTo: "rep-mia",
      },
      {
        id: "show-1",
        name: "Showroom Quote — Rivera",
        status: "open",
        pipelineId: "pipe-showroom",
        pipelineStageId: "stage-quote",
        contactId: "c1",
        assignedTo: "rep-mia",
      },
    ];
    expect(findOpenShowroomOpportunity(opps, "pipe-ecom")?.id).toBe("show-1");
    expect(findExistingEcomOpportunity(opps, "pipe-ecom", 9001)?.id).toBe("ecom-1");
  });
});

describe("opportunity title + deep link + fulfillment detect", () => {
  it("titles WOO-#{id} — name ($total)", () => {
    expect(
      buildEcomOpportunityTitle({
        wooOrderId: 42,
        customerName: "Alex Rivera",
        total: "99.9",
      }),
    ).toBe("WOO-#42 — Alex Rivera ($99.90)");
  });

  it("builds hub deep link", () => {
    expect(buildEcomHubDeepLink("abc 123")).toBe(
      "https://hub.ccpatio.com/embed/orders?contactId=abc%20123",
    );
  });

  it("detects Scottsdale / Solana / FedEx LTL / Factory Delivery / Will Call Phoenix", () => {
    expect(
      detectFulfillmentModeFromWoo({
        shipping_lines: [{ method_id: "ccpatio_pickup_scottsdale" }],
      }),
    ).toBe("SCOTTSDALE_PICKUP");
    expect(
      detectFulfillmentModeFromWoo({
        shipping_lines: [{ method_title: "Solana Beach Pickup" }],
      }),
    ).toBe("SOLANA_BEACH_PICKUP");
    expect(
      detectFulfillmentModeFromWoo({
        shipping_lines: [{ method_id: "ccpatio_fedex_ltl_curbside" }],
      }),
    ).toBe("FEDEX_LTL");
    expect(
      detectFulfillmentModeFromWoo({
        shipping_lines: [{ method_title: "Factory Delivery Team" }],
      }),
    ).toBe("FACTORY_DELIVERY_TEAM");
    expect(
      detectFulfillmentModeFromWoo({
        shipping_lines: [{ method_id: "ccpatio_willcall_factory_phoenix" }],
      }),
    ).toBe("FACTORY_WILL_CALL_PHOENIX");
    expect(
      planContactTagsToAppend({
        existingTags: [],
        fulfillmentMode: "FACTORY_DELIVERY_TEAM",
        isRepeatBuyer: false,
      }),
    ).toContain("Factory Delivery");
    expect(
      planContactTagsToAppend({
        existingTags: [],
        fulfillmentMode: "FACTORY_WILL_CALL_PHOENIX",
        isRepeatBuyer: false,
      }),
    ).toContain("Factory Will Call Phoenix");
  });
});

describe("upsertWooPaidOrderToGhl orchestration", () => {
  function mockDb(mirrorId = "mirror-1") {
    const returning = vi.fn().mockResolvedValue([{ id: mirrorId }]);
    const onConflictDoUpdate = vi.fn().mockReturnValue({ returning });
    const values = vi.fn().mockReturnValue({ onConflictDoUpdate });
    const insert = vi.fn().mockReturnValue({ values });
    const selectLimit = vi.fn().mockResolvedValue([]);
    const where = vi.fn().mockReturnValue({ limit: selectLimit });
    const from = vi.fn().mockReturnValue({ where });
    const select = vi.fn().mockReturnValue({ from });
    return { insert, select, _returning: returning } as unknown as NonNullable<
      Parameters<typeof upsertWooPaidOrderToGhl>[1]
    >["db"];
  }

  function mockHttp(handlers: {
    get?: (path: string) => Promise<{ ok: true; body: unknown; locationId: string } | { ok: false; error: string }>;
    post?: (path: string, body: unknown) => Promise<{ ok: true; body: unknown; locationId: string } | { ok: false; error: string }>;
    put?: (path: string, body: unknown) => Promise<{ ok: true; body: unknown; locationId: string } | { ok: false; error: string }>;
  }): GhlHttp & { calls: { get: string[]; post: string[]; put: string[] } } {
    const calls = { get: [] as string[], post: [] as string[], put: [] as string[] };
    return {
      calls,
      get: async (path: string) => {
        calls.get.push(path);
        return (
          handlers.get?.(path) ?? {
            ok: true as const,
            body: { contacts: [], opportunities: [] },
            locationId: "loc-1",
          }
        );
      },
      post: async (path: string, body: unknown) => {
        calls.post.push(path);
        return (
          handlers.post?.(path, body) ?? {
            ok: true as const,
            body: {},
            locationId: "loc-1",
          }
        );
      },
      put: async (path: string, body: unknown) => {
        calls.put.push(path);
        return (
          handlers.put?.(path, body) ?? {
            ok: true as const,
            body: {},
            locationId: "loc-1",
          }
        );
      },
    };
  }

  const existingContact: GhlContactRecord = {
    id: "contact-mia",
    email: "alex.rivera@example.com",
    phone: "+14805551212",
    assignedTo: "rep-mia",
    assignedToName: "Mia",
    source: "Showroom Walk-in",
    tags: ["Trade", "Showroom"],
    firstName: "Alex",
    lastName: "Rivera",
    name: "Alex Rivera",
  };

  it("log mode builds payload + mirror without mutating GHL", async () => {
    const http = mockHttp({});
    const db = mockDb();
    const result = await upsertWooPaidOrderToGhl(baseOrder(), {
      db,
      http,
      getMode: () => "log",
      env: {
        GHL_PRIVATE_INTEGRATION_TOKEN: "tok",
        GHL_LOCATION_ID: "loc-1",
        GHL_ECOM_PIPELINE_ID: "pipe-ecom",
        GHL_ECOM_STAGE_ID_ORDER_PAID: "stage-paid",
      },
    });
    expect(result.dryRun).toBe(true);
    expect(result.mode).toBe("log");
    expect(result.fulfillmentMode).toBe("SCOTTSDALE_PICKUP");
    expect(result.payload.opportunityTitle).toContain("WOO-#9001");
    expect(result.payload.tagsToAppend).toContain("E-Commerce");
    expect(result.payload.lineSnapshot.lines[0]?.finishes?.powder_coat).toBe("Black");
    expect(result.payload.lineSnapshot.lines[0]?.finishes?.fabric).toBe("Canvas White");
    expect(result.ghlContactId).toBeNull();
    expect(result.ghlOpportunityId).toBeNull();
    expect(http.calls.get).toHaveLength(0);
    expect(http.calls.post).toHaveLength(0);
    expect(http.calls.put).toHaveLength(0);
    expect(result.mirrorId).toBe("mirror-1");
  });

  it("live mode matches by email, preserves assignedTo, closes showroom quote non-destructively, upserts ecom opp", async () => {
    vi.stubEnv("GHL_PRIVATE_INTEGRATION_TOKEN", "tok");
    vi.stubEnv("GHL_LOCATION_ID", "loc-1");

    const showroomOpp: GhlOpportunityRecord = {
      id: "show-open",
      name: "Showroom Quote",
      status: "open",
      pipelineId: "pipe-showroom",
      pipelineStageId: "q1",
      contactId: existingContact.id,
      assignedTo: "rep-mia",
    };

    const http = mockHttp({
      get: async (path) => {
        if (path.includes("/contacts/?") && path.includes("alex.rivera")) {
          return {
            ok: true,
            body: { contacts: [existingContact] },
            locationId: "loc-1",
          };
        }
        if (path.includes("/opportunities/search") && path.includes("status=open")) {
          return {
            ok: true,
            body: { opportunities: [showroomOpp] },
            locationId: "loc-1",
          };
        }
        if (path.includes("/opportunities/search")) {
          return {
            ok: true,
            body: { opportunities: [showroomOpp] },
            locationId: "loc-1",
          };
        }
        return { ok: true, body: {}, locationId: "loc-1" };
      },
      post: async (path, body) => {
        if (path.endsWith("/tags")) {
          expect(body).toMatchObject({
            tags: expect.arrayContaining([
              "E-Commerce",
              "Scottsdale Pickup",
              "Online Checkout Completed",
            ]),
          });
          return { ok: true, body: {}, locationId: "loc-1" };
        }
        if (path.includes("/notes")) {
          expect(body).toMatchObject({
            body: expect.stringContaining("Converted via Web Checkout WOO-#9001"),
          });
          return { ok: true, body: {}, locationId: "loc-1" };
        }
        if (path === "/opportunities/") {
          const payload = body as Record<string, unknown>;
          expect(payload.pipelineId).toBe("pipe-ecom");
          expect(payload.pipelineStageId).toBe("stage-paid");
          expect(payload.assignedTo).toBe("rep-mia");
          expect(payload.name).toContain("WOO-#9001");
          // Must not mutate showroom opportunity (no PUT to show-open).
          return {
            ok: true,
            body: { opportunity: { id: "ecom-new" } },
            locationId: "loc-1",
          };
        }
        return { ok: true, body: {}, locationId: "loc-1" };
      },
    });

    const result = await upsertWooPaidOrderToGhl(baseOrder(), {
      db: mockDb("mirror-live"),
      http,
      getMode: () => "live",
      env: {
        GHL_PRIVATE_INTEGRATION_TOKEN: "tok",
        GHL_LOCATION_ID: "loc-1",
        GHL_ECOM_PIPELINE_ID: "pipe-ecom",
        GHL_ECOM_STAGE_ID_ORDER_PAID: "stage-paid",
        GHL_ECOM_CF_HUB_DEEP_LINK: "cf-deeplink",
        GHL_ECOM_CF_LAST_ORDER_NUMBER: "cf-last-order",
        GHL_ECOM_CF_BUILD_STAGE: "cf-build-stage",
      },
      countPriorOrdersForContact: async () => 0,
    });

    expect(result.dryRun).toBe(false);
    expect(result.contactAction).toBe("reuse");
    expect(result.ghlContactId).toBe("contact-mia");
    expect(result.ghlOpportunityId).toBe("ecom-new");
    expect(result.quoteNurture.openShowroomOpportunityId).toBe("show-open");
    expect(result.quoteNurture.tagApplied).toBe(true);
    expect(result.payload.crmContext.assignedTo).toBe("rep-mia");
    expect(result.payload.crmContext.source).toBe("Showroom Walk-in");
    expect(result.payload.crmContext.isTradeOrDesigner).toBe(true);
    expect(http.calls.put).toHaveLength(0); // create path, no overwrite PUT of showroom
    expect(http.calls.post.some((p) => p.includes("/notes"))).toBe(true);
    expect(http.calls.post.some((p) => p === "/opportunities/")).toBe(true);
    // No delete or mutation of showroom opportunity id.
    expect(http.calls.put.every((p) => !p.includes("show-open"))).toBe(true);

    vi.unstubAllEnvs();
  });

  it("live mode falls back to E.164 phone match when email misses", async () => {
    vi.stubEnv("GHL_PRIVATE_INTEGRATION_TOKEN", "tok");
    vi.stubEnv("GHL_LOCATION_ID", "loc-1");

    const phoneContact: GhlContactRecord = {
      ...existingContact,
      id: "contact-phone",
      email: "other@example.com",
      phone: "480-555-1212",
      tags: [],
      assignedTo: "rep-kian",
      assignedToName: "Kian",
      source: "Phone Lead",
    };

    const http = mockHttp({
      get: async (path) => {
        if (path.includes("/contacts/?") && path.includes("alex.rivera")) {
          return { ok: true, body: { contacts: [] }, locationId: "loc-1" };
        }
        if (path.includes("/contacts/?") && path.includes("14805551212")) {
          return {
            ok: true,
            body: { contacts: [phoneContact] },
            locationId: "loc-1",
          };
        }
        if (path.includes("/opportunities/search")) {
          return { ok: true, body: { opportunities: [] }, locationId: "loc-1" };
        }
        return { ok: true, body: {}, locationId: "loc-1" };
      },
      post: async (path) => {
        if (path === "/opportunities/") {
          return {
            ok: true,
            body: { opportunity: { id: "ecom-phone" } },
            locationId: "loc-1",
          };
        }
        return { ok: true, body: {}, locationId: "loc-1" };
      },
    });

    const result = await upsertWooPaidOrderToGhl(baseOrder(), {
      db: mockDb(),
      http,
      getMode: () => "live",
      env: {
        GHL_PRIVATE_INTEGRATION_TOKEN: "tok",
        GHL_LOCATION_ID: "loc-1",
        GHL_ECOM_PIPELINE_ID: "pipe-ecom",
        GHL_ECOM_STAGE_ID_ORDER_PAID: "stage-paid",
      },
      countPriorOrdersForContact: async () => 2,
    });

    expect(result.contactAction).toBe("reuse");
    expect(result.ghlContactId).toBe("contact-phone");
    expect(result.payload.crmContext.assignedTo).toBe("rep-kian");
    expect(result.payload.crmContext.isRepeatBuyer).toBe(true);
    expect(result.payload.tagsToAppend).toContain("Repeat Buyer");
    expect(result.ghlOpportunityId).toBe("ecom-phone");

    vi.unstubAllEnvs();
  });

  it("live mode idempotently updates existing ecom opportunity", async () => {
    vi.stubEnv("GHL_PRIVATE_INTEGRATION_TOKEN", "tok");
    vi.stubEnv("GHL_LOCATION_ID", "loc-1");

    const ecomOpp: GhlOpportunityRecord = {
      id: "ecom-existing",
      name: "WOO-#9001 — Alex Rivera ($1840.50)",
      status: "open",
      pipelineId: "pipe-ecom",
      pipelineStageId: "stage-paid",
      contactId: existingContact.id,
      assignedTo: "rep-mia",
    };

    const http = mockHttp({
      get: async (path) => {
        if (path.includes("/contacts/?")) {
          return {
            ok: true,
            body: { contacts: [existingContact] },
            locationId: "loc-1",
          };
        }
        if (path.includes("/opportunities/search")) {
          return {
            ok: true,
            body: { opportunities: [ecomOpp] },
            locationId: "loc-1",
          };
        }
        return { ok: true, body: {}, locationId: "loc-1" };
      },
      put: async (path, body) => {
        expect(path).toContain("ecom-existing");
        expect(body).toMatchObject({
          pipelineId: "pipe-ecom",
          assignedTo: "rep-mia",
        });
        return { ok: true, body: { opportunity: { id: "ecom-existing" } }, locationId: "loc-1" };
      },
    });

    const result = await upsertWooPaidOrderToGhl(baseOrder(), {
      db: mockDb(),
      http,
      getMode: () => "live",
      env: {
        GHL_PRIVATE_INTEGRATION_TOKEN: "tok",
        GHL_LOCATION_ID: "loc-1",
        GHL_ECOM_PIPELINE_ID: "pipe-ecom",
        GHL_ECOM_STAGE_ID_ORDER_PAID: "stage-paid",
      },
      countPriorOrdersForContact: async () => 0,
    });

    expect(result.ghlOpportunityId).toBe("ecom-existing");
    expect(http.calls.put.some((p) => p.includes("ecom-existing"))).toBe(true);
    expect(http.calls.post.some((p) => p === "/opportunities/")).toBe(false);

    vi.unstubAllEnvs();
  });
});
